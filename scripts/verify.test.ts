import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { candidate, requireCurrent, selectChecks } from './verify.mts';
import { checkArchitectureBudget, evidenceErrors } from './test-evidence.mts';

const web = 'apps/web/src/graph-reading.test.tsx';
const gitReview = 'apps/cli/src/architecture.test.ts';
const inventory = [web, gitReview, 'scripts/verify.test.ts'];

it('distinguishes ordinary documentation, rule changes, unknown scope and explicit full runs', () => {
  expect(selectChecks([], inventory).mode).toBe('none');
  expect(selectChecks(['docs/protocol.md'], inventory)).toMatchObject({
    mode: 'docs',
    browser: false,
    tests: [],
    benchmark: false,
    unknown: []
  });
  for (const path of [
    'scripts/verify.mts',
    'packages/protocol/schema/shishan-ir.schema.json',
    '.github/workflows/ci.yml',
    'vitest.config.mts',
    '.gitignore',
    '.shishanrc.json',
    'package.json'
  ])
    expect(selectChecks([path], inventory)).toMatchObject({
      mode: 'full',
      browser: true,
      rules: [path],
      tests: inventory
    });
  expect(selectChecks(['apps/new/src/index.ts'], inventory)).toMatchObject({
    mode: 'full',
    unknown: ['apps/new/src/index.ts'],
    benchmark: true
  });
  expect(selectChecks([], inventory, true)).toMatchObject({ mode: 'full', tests: inventory });
  expect(selectChecks([], inventory, true).browser).toBe(true);
  expect(selectChecks(['apps/web/README.md'], inventory).browser).toBe(false);
});

it('routes dependency evidence, freshness, reader state, source and parser changes to real suites', () => {
  const select = (...paths: string[]) => selectChecks(paths, inventory);
  expect(select('apps/cli/src/mcp.ts').tests).toEqual(
    expect.arrayContaining([
      gitReview,
      'packages/protocol/src/architecture.test.ts',
      'apps/web/src/ArchitectureView.test.tsx'
    ])
  );
  for (const path of ['freshness', 'forward-resolution', 'function-exports']) {
    const plan = select('packages/core/src/' + path + '.ts');
    expect(plan.benchmark).toBe(true);
    expect(plan.tests).toContain('apps/cli/src/main.test.ts');
  }
  expect(select('apps/web/src/old.ts', 'apps/web/src/public.ts', 'apps/web/src/new.ts'))
    .toMatchObject({ mode: 'focused', benchmark: true, browser: true });
  expect(select('packages/core/src/freshness.ts').tests).toContain(
    'packages/core/src/freshness.test.ts'
  );
  for (const path of [
    'apps/web/src/store.ts',
    'apps/web/src/SourcePanel.tsx',
    'apps/web/src/ArchitectureView.tsx',
    'apps/web/src/ModuleStructure.tsx',
    'packages/core/src/architecture.ts',
    'packages/core/src/language.ts',
    'packages/core/src/config.ts',
    'packages/core/src/workspace-inputs.ts',
    'apps/cli/src/server.ts'
  ]) {
    expect(select(path)).toMatchObject({ mode: 'focused', browser: true, benchmark: true });
    expect(select(path).tests).toEqual(
      expect.arrayContaining([
        web,
        'apps/web/src/SourcePanel.test.tsx',
        'apps/cli/src/server.test.ts',
        'packages/core/src/project-index.test.ts',
        'apps/web/src/store.test.ts'
      ])
    );
  }
  expect(select('packages/core/src/parser-engine.ts', 'apps/web/src/i18n.tsx')).toMatchObject({
    mode: 'focused',
    benchmark: true,
    browser: true
  });
  expect(select('apps/web/src/old.ts', 'apps/web/src/existing.ts').tests)
    .toEqual(expect.arrayContaining(['packages/core/src/freshness.test.ts', 'apps/cli/src/main.test.ts']));
  expect(select('packages/core/src/workspace-inputs.ts').tests).toContain(gitReview);
  expect(select('packages/protocol/src/types.ts').mode).toBe('full');
});

it('pins the base, includes both sides of a staged rename and detects stale untracked content', () => {
  const root = mkdtempSync(join(tmpdir(), 'shishan-input-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=test@example.invalid',
        ...args
      ],
      { cwd: root }
    );
  try {
    git('init', '-q');
    writeFileSync(join(root, 'old.ts'), 'export const value = 1;');
    git('add', '.');
    git('commit', '-qm', 'base');
    const clean = candidate(root, 'HEAD');
    writeFileSync(join(root, 'old.ts'), 'staged');
    git('add', 'old.ts');
    writeFileSync(join(root, 'old.ts'), 'export const value = 1;');
    const partial = candidate(root, 'HEAD');
    expect(partial.partiallyStaged).toEqual(['old.ts']);
    expect(partial.paths).toEqual(['old.ts']);
    expect(partial.id).not.toBe(clean.id);
    renameSync(join(root, 'old.ts'), join(root, '新 名.ts'));
    git('add', '-A');
    writeFileSync(join(root, '新 名.ts'), 'export const value = 2;');
    writeFileSync(join(root, 'note.md'), 'one');
    const start = candidate(root, 'HEAD');
    expect(start.paths).toEqual(['note.md', 'old.ts', '新 名.ts']);
    expect(start.removed).toEqual(['old.ts']);
    const inWeb = (path: string) => 'apps/web/src/' + path;
    const plan = selectChecks(start.paths.map(inWeb), inventory, false, start.removed.map(inWeb));
    expect(plan).toMatchObject({ mode: 'focused', browser: true });
    expect(plan.tests).toEqual(
      expect.arrayContaining([
        web,
        'packages/core/src/freshness.test.ts',
        'apps/cli/src/main.test.ts'
      ])
    );
    expect(candidate(root, start.base).id).toBe(start.id);
    writeFileSync(join(root, 'note.md'), 'two');
    expect(() => requireCurrent(start.id, candidate(root, 'HEAD').id)).toThrow(/Stale/);
    writeFileSync(join(root, 'old.ts'), 'export {value} from "./新 名.js";');
    git('add', '-A');
    const forwarded = candidate(root, 'HEAD');
    expect(forwarded.removed).toEqual([]);
    expect(forwarded.added).toEqual(['note.md', '新 名.ts']);
    const checks = selectChecks(
      forwarded.paths.map(inWeb),
      inventory,
      false,
      [],
      forwarded.added.map(inWeb)
    );
    expect(checks.tests).toEqual(
      expect.arrayContaining(['packages/core/src/freshness.test.ts', 'apps/cli/src/main.test.ts'])
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('runs only whitespace checks for new docs and distinguishes a missing environment', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'shishan-docs-'));
  const run = () =>
    spawnSync(process.execPath, [resolve('scripts/verify.mts')], { cwd, encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-qm',
        'base',
        '--allow-empty'
      ],
      { cwd }
    );
    writeFileSync(join(cwd, 'notes.md'), 'note  \n');
    expect(run().stderr).toContain('trailing whitespace');
    writeFileSync(join(cwd, 'notes.md'), 'note\n');
    expect(run().stdout).toContain('Completed automated checks: docs');
    const patch = join(cwd, 'example.patch');
    writeFileSync(patch, '+extra spaces  \n');
    expect(run().status).toBe(1);
    writeFileSync(patch, ' context\n \n+new line\n');
    expect(run().stderr).toContain('REVIEW patch whitespace');
    rmSync(patch);
    writeFileSync(join(cwd, 'unknown.js'), 'export {};');
    const failed = run();
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('UNKNOWN scope');
    expect(failed.stderr).toContain('npm ci');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('rejects incomplete Vitest reports even when the test process reports success', () => {
  const report = (status: string) => ({
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    testResults: [{ name: web, assertionResults: [{ fullName: 'reads code', status }] }]
  });
  expect(evidenceErrors(report('passed'), [web])).toEqual([]);
  expect(evidenceErrors(report('passed'), [web, gitReview])).toContain('missing: ' + gitReview);
  for (const status of ['pending', 'skipped', 'todo', 'failed']) {
    expect(evidenceErrors(report(status), [web])[0]).toContain(status + ': ' + web);
  }
  expect(evidenceErrors({ ...report('passed'), testResults: [] }, [])).not.toEqual([]);
  for (const name of [
    'apps/cli/src/main.test.ts', 'apps/cli/src/server.test.ts', 'packages/core/src/freshness.test.ts',
    'scripts/round.test.ts', 'scripts/test-receipt.test.ts', 'scripts/check-boundaries.test.ts'
  ]) {
    const partial = report('passed');
    partial.testResults[0]!.name = name;
    expect(evidenceErrors(partial, [name])[0]).toContain('missing case: ' + name);
  }
});

it('detects an old HTTP measurement, a missing rebuild and repeated parsing outside the index', () => {
  const reads = (sourceReads = 0, sourceBytes = 0, metadataReads = 0) => ({
    sourceReads, sourceBytes, metadataReads, metadataBytes: 23 * metadataReads
  });
  const report = {
    initial: 250,
    update: 1,
    renameParses: 1,
    brokenParses: 1,
    hash: createHash('sha256')
      .update(
        'export function unrelated() { return 4; }\nexport function previous() { return 3; }\nexport const run = "one";'
      )
      .digest('hex'),
    chain: ['forwarded', 'synced', 'stale', 'redirected', 'recovered'].map((stage, i) => ({
      stage, generation: i + 1, parses: i ? 1 : 251, live: 0, rebuilt: 250,
      warnings: [['app/m4.ts'], [], ['app/m4.ts'], ['app/m5.ts'], []][i]!,
      marker: createHash('sha256').update('export const run = "one";').digest('hex'),
      io: {
        index: i ? reads(1, i === 3 ? 40 : 101) : reads(250, 9432, 1),
        live: reads(), rebuilt: reads(250, 9432, 1)
      }
    })),
    requests: ['first', 'repeat', 'edited', 'renamed', 'metadata', 'invalid'].map((stage, i) => ({
      stage,
      generation: [1, 1, 2, 3, 4, 5][i]!,
      io: {
        index: [reads(250, 9301, 1), reads(), reads(1, 108), reads(1, 108), reads(), reads(1, 23)][i]!,
        live: stage === 'metadata' ? reads(0, 0, 1) : reads(),
        rebuilt: reads(250, [9301, 9301, 9369, 9369, 9369, 9284][i]!, 1)
      },
      live: 0,
      rebuilt: 250
    }))
  };
  checkArchitectureBudget(report, 'one');
  for (const damage of [
    (rows: typeof report.chain) => rows.pop(),
    (rows: typeof report.chain) => { rows[1]!.marker = 'old'; },
    (rows: typeof report.chain) => { rows[2]!.io.index.sourceReads++; },
    (rows: typeof report.chain) => { rows[3]!.warnings = ['app/m4.ts']; },
    (rows: typeof report.chain) => { rows[4]!.parses++; }
  ]) {
    const sample = structuredClone(report);
    damage(sample.chain);
    expect(() => checkArchitectureBudget(sample, 'one')).toThrow(/chain evidence/);
  }
  const metadata = report.requests[4]!;
  metadata.generation--;
  expect(() => checkArchitectureBudget(report, 'one')).toThrow(/generation/);
  metadata.generation++;
  for (const field of ['index', 'live', 'rebuilt'] as const) {
    const variant = structuredClone(report);
    variant.requests[1]!.io[field].sourceBytes++;
    expect(() => checkArchitectureBudget(variant, 'one')).toThrow(/file reads/);
  }
  const missing = structuredClone(report);
  Reflect.deleteProperty(missing.requests[4]!, 'io');
  expect(() => checkArchitectureBudget(missing, 'one')).toThrow(/file reads/);
  expect(() => checkArchitectureBudget(report, 'again')).toThrow(/Stale/);
  expect(() => checkArchitectureBudget({ ...report, update: 2 }, 'one')).toThrow(/one-file/);
  expect(() =>
    checkArchitectureBudget({ ...report, requests: report.requests.slice(1) }, 'one')
  ).toThrow(/Missing architecture/);
  report.requests[1]!.live = 250;
  expect(() => checkArchitectureBudget(report, 'one')).toThrow(/Repeated/);
  report.requests[1]!.live = 0;
  report.requests[2]!.rebuilt = 0;
  expect(() => checkArchitectureBudget(report, 'one')).toThrow(/full rebuild/);
});
