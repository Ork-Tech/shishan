import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

const checker = pathToFileURL(resolve('scripts/test-evidence.mts')).href;
const path = 'scripts/sample.test.ts';
const passed = { fullName: 'suite verifies the result', status: 'passed', duration: 17 };
const good = JSON.stringify({
  success: true, numTotalTests: 1, numPassedTests: 1,
  testResults: [{ name: path, assertionResults: [passed] }]
});

// Run the real npm command in a tiny fixture. Its only job is to supply the requested
// report bytes and exit code, without recursively starting the repository's tests.
function fixture(report?: string, exitCode = 0) {
  const cwd = mkdtempSync(join(tmpdir(), 'shishan-receipt-test-'));
  const directory = join(cwd, 'receipt');
  mkdirSync(directory);
  onTestFinished(({ task }) => {
    if (task.result?.state === 'pass') rmSync(cwd, { recursive: true, force: true });
  });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node emit.cjs' } }));
  writeFileSync(join(cwd, 'emit.cjs'), `
    const fs = require('node:fs');
    const flag = '--outputFile.json=';
    const target = process.argv.find((arg) => arg.startsWith(flag)).slice(flag.length);
    if (fs.existsSync('sample.json')) fs.copyFileSync('sample.json', target);
    process.exitCode = ${exitCode};
  `);
  if (report !== undefined) writeFileSync(join(cwd, 'sample.json'), report);
  const run = (focus = [path], candidate = 'candidate-1') => {
    const receipt = candidate ? JSON.stringify({ directory, candidate }) : 'undefined';
    const source = 'import { checkTests } from ' + JSON.stringify(checker) +
      '; checkTests(' + JSON.stringify(focus) + ', ' + receipt + ');';
    return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd, encoding: 'utf8',
      env: { PATH: process.env.PATH, TMPDIR: cwd, HOME: cwd, npm_config_offline: 'true',
        npm_config_cache: join(cwd, 'cache'), npm_config_update_notifier: 'false' }
    });
  };
  const read = (file: string) => JSON.parse(readFileSync(join(directory, file), 'utf8'));
  return { directory, run, read };
}

it('records compact passing cases without overwriting a previous receipt', () => {
  const { directory, run, read } = fixture(good);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(readdirSync(directory)).toEqual(['tests.json']);
  const saved = read('tests.json');
  expect(saved).toEqual({
    candidate: 'candidate-1', exitCode: 0, success: true, required: [path], files: 1,
    total: 1, passed: 1, failed: 0, skipped: 0, missing: [], errors: [],
    cases: [{ path, fullName: passed.fullName, status: 'passed' }]
  });
  expect(run([path], 'candidate-2').status).toBe(1);
  expect(read('tests.json')).toEqual(saved);
});

it('keeps the first failed assertion and reports skipped and missing cases', () => {
  const suite = 'scripts/round.test.ts';
  const first = { fullName: 'fails first', status: 'failed', failureMessages: ['expected 1'], duration: 9 };
  const assertions = [
    passed, { fullName: 'later', status: 'pending' }, first,
    { fullName: 'fails next', status: 'failed' }, { fullName: 'deferred', status: 'todo' },
    { fullName: 'excluded', status: 'skipped' }
  ];
  const raw = JSON.stringify({
    success: false, numTotalTests: assertions.length, numPassedTests: 1,
    testResults: [{ name: suite, assertionResults: assertions }]
  });
  const { directory, run, read } = fixture(raw, 1);
  expect(run([suite, path]).status).toBe(1);
  const summary = read('tests.json');
  expect(summary).toMatchObject({
    success: false, total: 6, passed: 1, failed: 2, skipped: 3,
    missing: [suite + ' > runs the local round recovery and retention controls', path],
    cases: assertions.map(({ fullName, status }) => ({ path: suite, fullName, status }))
  });
  expect(summary.errors).toContain('skipped: ' + suite + ' > excluded');
  const failure = read('first-failure.json');
  expect(failure).toMatchObject({
    candidate: 'candidate-1', path: suite, exitCode: 1, assertion: first, errors: summary.errors
  });
  expect(readFileSync(join(directory, failure.report), 'utf8')).toBe(raw);
});

it('preserves missing and damaged reports even when the runner exits successfully', () => {
  for (const raw of [undefined, '{"partial":', '{}']) {
    const { directory, run, read } = fixture(raw);
    expect(run().status).toBe(1);
    const summary = read('tests.json');
    expect(summary).toMatchObject({ success: false, exitCode: 0, cases: [], missing: [path] });
    const failure = read('first-failure.json');
    expect(failure.errors).toEqual(summary.errors);
    const original = join(directory, failure.report);
    expect(existsSync(dirname(original))).toBe(true);
    if (raw === undefined) {
      expect(existsSync(original)).toBe(false);
      expect(failure.errors[0]).toContain('Missing Vitest report');
    } else {
      expect(failure.errors[0]).toContain('Invalid Vitest report');
      expect(readFileSync(original, 'utf8')).toBe(raw);
    }
  }
});

it('rejects a failing command despite a green report with or without receipts', () => {
  const { run, read } = fixture(good, 1);
  expect(run([path], '').status).toBe(1);
  expect(run().status).toBe(1);
  expect(read('tests.json')).toMatchObject({ exitCode: 1, passed: 1, success: false });
});
