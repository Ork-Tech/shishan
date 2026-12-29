import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, relative, resolve, sep } from 'node:path';
import type { measureArchitecture } from './benchmark-architecture.mts';

export function checkArchitectureBudget(
  report: Awaited<ReturnType<typeof measureArchitecture>>,
  run: string
) {
  const expected =
    'export function unrelated() { return 4; }\nexport function previous() { return 3; }\nexport const run = "' +
    run +
    '";';
  assert.equal(report.initial, 250, 'Expected 250 initial index parses');
  assert.deepEqual(
    report.requests.map((item) => item.stage),
    ['first', 'repeat', 'edited', 'renamed', 'metadata', 'invalid'],
    'Missing architecture request'
  );
  for (const item of report.requests) {
    assert.equal(item.rebuilt, 250, 'Missing independent full rebuild at ' + item.stage);
    assert.equal(item.live, 0, 'Repeated Tree-sitter parsing at ' + item.stage);
  }
  assert.equal(report.update, 1, 'A one-file update must parse only that file');
  for (const count of [report.renameParses, report.brokenParses])
    assert(
      Number.isInteger(count) && count >= 0 && count <= 1,
      'Missing or excessive additional index parses'
    );
  assert.equal(
    report.hash,
    createHash('sha256').update(expected).digest('hex'),
    'Stale architecture evidence'
  );
  // 249 fixed sources total 9,261 bytes. Count the changed source separately
  // because it carries this invocation's nonce. The package rename is equal-length.
  const edited = Buffer.byteLength(expected);
  const reads = (sourceReads = 0, sourceBytes = 0, metadataReads = 0) => ({
    sourceReads, sourceBytes, metadataReads, metadataBytes: metadataReads * 23
  });
  const full = (bytes: number) => reads(250, 9261 + bytes, 1);
  const stages = [
    [1, full(40), reads(), full(40)],
    [1, reads(), reads(), full(40)],
    [2, reads(1, edited), reads(), full(edited)],
    [3, reads(1, edited), reads(), full(edited)],
    [4, reads(), reads(0, 0, 1), full(edited)],
    [5, reads(1, 23), reads(), full(23)]
  ] as const;
  for (const [i, item] of report.requests.entries()) {
    const [generation, index, live, rebuilt] = stages[i]!;
    assert.equal(item.generation, generation, 'Wrong generation at ' + item.stage);
    assert.deepEqual(item.io, { index, live, rebuilt }, 'Unexpected file reads at ' + item.stage);
  }
  const marker = 'export const run = "' + run + '";';
  const digest = createHash('sha256').update(marker).digest('hex');
  // Replace four 34-byte files with two 40-byte relays and two 101-byte functions.
  const all = full(Buffer.byteLength(marker) - 4 * 34 + 2 * 40 + 2 * 101);
  const cases = [
    ['forwarded', all, ['app/m4.ts']],
    ['synced', reads(1, 101), []],
    ['stale', reads(1, 101), ['app/m4.ts']],
    ['redirected', reads(1, 40), ['app/m5.ts']],
    ['recovered', reads(1, 101), []]
  ] as const;
  assert.deepEqual(report.chain, cases.map(([stage, index, warnings], i) => ({
    stage, generation: i + 1, warnings, marker: digest,
    // 250 working files plus one pinned Git baseline on startup.
    parses: i === 0 ? 251 : 1, live: 0, rebuilt: 250,
    io: { index, live: reads(), rebuilt: all }
  })), 'Incomplete or inconsistent forwarding chain evidence');
}

// Retaining a test file alone does not retain its decisive counterexample.
const criticalCases = new Map([
  ['scripts/check-boundaries.test.ts', ['restricts the disposable fixture helper to the exact Node test import']],
  ['scripts/round.test.ts', ['runs the local round recovery and retention controls']],
  ['scripts/test-receipt.test.ts', [
    'records compact passing cases without overwriting a previous receipt',
    'keeps the first failed assertion and reports skipped and missing cases',
    'preserves missing and damaged reports even when the runner exits successfully',
    'rejects a failing command despite a green report with or without receipts'
  ]],
  ['scripts/ci-base.test.ts', [
    'keeps full verification for empty and docs-only push ranges',
    'pins a force push to its actual before commit',
    'uses the pull request base even for a synthetic merge',
    'requires a unique root for the first default branch push',
    'requires one merge base with the remote default branch for a new branch',
    'rejects missing, malformed or non-commit push baselines',
    'requires a branch push to match the event tip and the checkout',
    'rejects a shallow checkout even if the previous tip is readable'
  ]],
  ['scripts/verify-inputs.test.ts', [
    'checks only the two standalone design sources and keeps the local ignore rule conservative',
    'does not lose hidden design inputs, renamed sources or new assets',
    'combines design edits with code and finds consumers committed before the base',
    'escalates packaging scripts, joined paths and Web links without following them',
    'reviews blank patch context after staging and committing but rejects actual whitespace',
    'retains trailing-space checks under local Git preferences and reports disabled attributes',
    'passes both event fields and the pinned history to the full workflow command'
  ]],
  ['apps/cli/src/main.test.ts', [
    'checks a moved implementation when the old path forwards its export',
    'checks a wildcard re-export into an existing target',
    'checks a moved implementation forwarded by an import and local export',
    'checks a moved implementation forwarded through a public module',
    'requires review for ambiguous, cyclic or missing forwarding routes'
  ]],
  ['packages/core/src/freshness.test.ts', [
    'invalidates a forwarding chain on endpoint, intermediate and candidate changes',
    'resolves relative barrels by file and exported symbol including an unchanged intermediate',
    'follows nested stars without guessing from unrelated, shadowed or opaque exports',
    'merges star routes only for the same local declaration in the same module',
    'distinguishes a return to another symbol from a forwarding cycle',
    'bounds forwarding depth and fan-out and recovers after shortening the path'
  ]],
  ['apps/cli/src/server.test.ts', [
    'rejects stale source bytes before the watcher catches up and links the new outline to the index',
    'publishes package, layout and filter changes to existing and new readers without source edits',
    'keeps one generation for concurrent readers and rejects drift before manual updates'
  ]]
]);

// Moving these acceptance suites requires an explicit update here as well as in Git.
export const suites = {
  architecture: [
    'packages/protocol/src/architecture.test.ts',
    'packages/core/src/architecture.test.ts',
    'apps/cli/src/architecture.test.ts',
    'apps/web/src/ArchitectureView.test.tsx'
  ],
  reading: [
    'packages/core/src/project-index.test.ts',
    'apps/cli/src/server.test.ts',
    'apps/web/src/store.test.ts',
    'apps/web/src/SourcePanel.test.tsx',
    'apps/web/src/graph-reading.test.tsx',
    'packages/core/src/narrative-demo.test.ts'
  ],
  freshness: ['packages/core/src/freshness.test.ts', 'apps/cli/src/main.test.ts'],
  rules: [
    'scripts/round.test.ts',
    'scripts/test-receipt.test.ts',
    'scripts/check-boundaries.test.ts',
    'scripts/verify.test.ts',
    'scripts/verify-inputs.test.ts',
    'scripts/ci-base.test.ts',
    'scripts/browser-evidence.test.ts'
  ]
};

// Independent of Vitest's include filters, so narrowing discovery cannot silently drop a suite.
export function testFiles() {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      encoding: 'utf8'
    }
  )
    .split('\0')
    .filter((path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) && existsSync(path));
  return [...new Set([...files, ...Object.values(suites).flat()])].sort();
}

interface Assertion {
  fullName: string;
  status: string;
}

interface Report {
  success: boolean;
  numTotalTests: number;
  numPassedTests: number;
  testResults: {
    name: string;
    assertionResults: Assertion[];
  }[];
}

type Receipt = { directory: string; candidate: string };

function inspectTests(report: Report | undefined, required: string[]) {
  const errors: string[] = [];
  const missing: string[] = [];
  const files = new Set<string>();
  const cases: { path: string; fullName: string; status: string }[] = [];
  let firstFailure: { path: string; assertion: Assertion } | undefined;
  let passed = 0;
  let failed = 0;
  for (const result of report?.testResults ?? []) {
    const path = relative(process.cwd(), result.name).split(sep).join('/');
    files.add(path);
    for (const critical of criticalCases.get(path) ?? []) {
      if (!result.assertionResults.some((test) => test.fullName.endsWith(critical))) {
        missing.push(path + ' > ' + critical);
        errors.push('missing case: ' + path + ' > ' + critical);
      }
    }
    if (!result.assertionResults.length) errors.push('empty: ' + path);
    for (const test of result.assertionResults) {
      const { fullName, status } = test;
      cases.push({ path, fullName, status });
      if (status === 'passed') {
        passed++;
        continue;
      }
      if (status === 'failed') {
        failed++;
        firstFailure ??= { path, assertion: test };
      }
      errors.push(status + ': ' + path + ' > ' + fullName);
    }
  }
  for (const path of required) {
    if (files.has(path)) continue;
    missing.push(path);
    errors.push('missing: ' + path);
  }
  const total = report?.numTotalTests ?? 0;
  if (report && (!report.success || !passed || passed !== total || passed !== report.numPassedTests))
    errors.push('incomplete: ' + passed + '/' + total + ' tests passed');
  const skipped = cases.length - passed - failed;
  return {
    summary: { required, files: files.size, total, passed, failed, skipped, missing, errors, cases },
    firstFailure
  };
}

export function evidenceErrors(report: Report, required: string[]) {
  return inspectTests(report, required).summary.errors;
}

function readReport(path: string): Report {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw Error('Missing Vitest report. Check the build, npm ci and test discovery.');
  let report: Report;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw Error('Invalid Vitest report JSON.');
    throw error;
  }
  if (typeof report?.success !== 'boolean' || !Number.isSafeInteger(report.numTotalTests) ||
      !Number.isSafeInteger(report.numPassedTests) || !Array.isArray(report.testResults) ||
      report.testResults.some((file) => typeof file?.name !== 'string' || !file.name ||
        !Array.isArray(file.assertionResults) || file.assertionResults.some((test) =>
          typeof test?.fullName !== 'string' || !test.fullName || typeof test.status !== 'string')))
    throw Error('Invalid Vitest report structure.');
  return report;
}

function writeReceipt(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
}

// @shishan function verify-test-run
// @summary 核对本轮必测文件和逐例结果。按需保留候选回执，失败时保留原始报告及首个失败用例。
// @input focus 本轮指定的测试文件。省略时按 Git 清单和关键套件核对。
// @input receipt 本轮独占的证据目录和候选标识。
export function checkTests(focus?: string[], receipt?: Receipt) {
  const root = resolve(receipt?.directory ?? tmpdir());
  if (receipt && (!lstatSync(root).isDirectory() ||
      ['tests.json', 'first-failure.json'].some((file) => lstatSync(join(root, file), { throwIfNoEntry: false }))))
    throw Error('Expected a new test receipt directory: ' + root);
  const dir = mkdtempSync(join(root, 'shishan-vitest-'));
  const path = join(dir, 'report.json');
  let required: string[] = [];
  let report: Report | undefined;
  let exitCode: number | null = null;
  const problems: string[] = [];
  try {
    required = focus ?? testFiles();
    if (!required.length) throw Error('No required tests found. Check the test paths and Git inputs.');
    const result = spawnSync(
      'npm',
      [
        'test',
        '--',
        '--reporter=default',
        '--reporter=json',
        '--outputFile.json=' + path,
        ...(focus ?? [])
      ],
      { stdio: 'inherit' }
    );
    exitCode = result.status;
    if (result.error) problems.push(result.error.message);
    if (exitCode !== 0) problems.push('npm test exited with ' + (result.signal ?? exitCode));
    report = readReport(path);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }

  const { summary, firstFailure } = inspectTests(report, required);
  const errors = [...problems, ...summary.errors];
  const success = errors.length === 0;
  // @shishan branch retain-test-receipt
  // @summary 把逐例结果绑定到候选。首败保留 Vitest 原始断言，报告缺失时也能找到本轮目录和退出状态。
  if (receipt) {
    const run = { candidate: receipt.candidate, exitCode, errors };
    if (!success)
      writeReceipt(join(root, 'first-failure.json'), { ...run, ...firstFailure, report: relative(root, path) });
    writeReceipt(join(root, 'tests.json'), { ...summary, ...run, success });
  }
  if (!success)
    throw Error(['Vitest verification failed', ...errors, 'Retained test directory: ' + dir].join('\n'));
  // Only the validated, disposable report belongs to this call.
  unlinkSync(path);
  rmdirSync(dir);
  console.log('Verified ' + summary.files + ' files, ' + summary.passed + ' passed, 0 skipped.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) checkTests();
