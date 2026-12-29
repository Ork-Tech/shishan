import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { candidate, selectChecks } from './verify.mts';

const scene = 'design/rive/analysis-status/scene.rml';
const config = 'design/rive/analysis-status/rive.yaml';
const ignore = 'design/rive/.gitignore';
const web = 'apps/web/src/reader.ts';
const inventory = ['apps/web/src/store.test.ts', 'scripts/verify.test.ts'];

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'shishan-verify-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args
  ], { cwd, encoding: 'utf8' }).trim();
  const write = (path: string, body: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), body);
  };
  function commit() {
    git('add', '-A');
    git('commit', '-qm', 'snapshot', '--allow-empty');
    return git('rev-parse', 'HEAD');
  }
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, 'verify.mts'), ...args], { cwd, encoding: 'utf8' });
  const plan = () => {
    const input = candidate(cwd, 'HEAD');
    return selectChecks(input.paths, inventory, false, input.removed, input.added, input.designCheck);
  };
  git('init', '-q');
  const base = commit();
  return { cwd, git, write, commit, run, plan, base };
}

it('checks only the two standalone design sources and keeps the local ignore rule conservative', () => {
  const { write, plan, run, commit } = fixture();
  write('scripts/verify.mts', "export const mode = 'design';");
  commit();
  write(scene, '<Rive/>\n');
  write(config, 'main: Artboard\n');
  expect(plan()).toMatchObject({ mode: 'design', design: [config, scene], unknown: [],
    browser: false, benchmark: false, tests: [] });
  const checked = run();
  expect(checked.status, checked.stderr).toBe(0);
  expect(checked.stdout).toContain('Skipped product tests');
  expect(checked.stdout).toContain('Completed automated checks: design');
  expect(run('--full').stderr).toContain('Missing development dependencies');
  write(config, 'main: Artboard  \n');
  expect(run().stderr).toContain('trailing whitespace');
  write(config, 'main: Artboard\n');
  write(ignore, '**/build/\n**/*.log\n');
  write('design/rive/analysis-status/build/preview.riv', 'output');
  expect(plan()).toMatchObject({ mode: 'full', rules: [ignore], unknown: [] });
  commit();
  write(ignore, '**/*.log\n');
  expect(plan()).toMatchObject({ mode: 'full', rules: [ignore],
    unknown: ['design/rive/analysis-status/build/preview.riv'] });
});

it('does not lose hidden design inputs, renamed sources or new assets', () => {
  const { write, plan, git, commit, cwd } = fixture();
  write(scene, 'input');
  write(config, 'main: Artboard');
  write(ignore, '*');
  expect(plan).toThrow(/Git ignores design inputs/);
  write(ignore, '**/build/\n');
  write(web, 'export const x = 1;');
  commit();
  git('mv', scene, 'apps/web/src/scene.ts');
  expect(plan()).toMatchObject({ mode: 'full', design: [scene], browser: true });
  git('mv', 'apps/web/src/scene.ts', scene);
  git('mv', web, 'design/rive/analysis-status/incoming.rml');
  expect(plan()).toMatchObject({ mode: 'full', browser: true,
    unknown: ['design/rive/analysis-status/incoming.rml'] });
  git('mv', 'design/rive/analysis-status/incoming.rml', web);
  const unknown = 'design/rive/analysis-status/other.rml';
  git('mv', scene, unknown);
  expect(plan()).toMatchObject({ mode: 'full', unknown: [unknown] });
  git('mv', unknown, scene);
  rmSync(join(cwd, scene));
  symlinkSync('rive.yaml', join(cwd, scene));
  expect(plan().mode).toBe('full');
  expect(candidate(cwd, 'HEAD').designCheck.unavailable).toEqual([scene]);
});

it('combines design edits with code and finds consumers committed before the base', () => {
  const { write, plan, commit, cwd } = fixture();
  write(web, 'export const x = 1;');
  write(scene, 'input');
  write(config, 'main: Artboard');
  commit();
  write(web, 'export const x = 2;');
  write(scene, 'updated');
  const mixed = plan();
  expect(mixed).toMatchObject({ mode: 'focused', browser: true, design: [scene] });
  expect(mixed.tests).toContain(inventory[0]);
  write(web, 'import "../../../design/rive/analysis-status/scene.rml?raw";');
  commit();
  write(config, 'main: Changed');
  expect(plan()).toMatchObject({ mode: 'full', browser: true, benchmark: true });
  expect(candidate(cwd, 'HEAD').designCheck.consumers).toEqual([web]);
  write(web, 'export const x = 3;');
  write('apps/web/package.json', '{"dependencies":{"@rive-app/canvas":"1.0.0"}}');
  commit();
  write(scene, 'another update');
  expect(candidate(cwd, 'HEAD').designCheck.consumers).toEqual(['apps/web/package.json']);
  expect(plan().mode).toBe('full');
});

it('escalates packaging scripts, joined paths and Web links without following them', () => {
  const { write, cwd, commit, plan } = fixture();
  write(scene, 'design');
  write(config, 'main: Artboard');
  write('build.mjs', 'readFile("design/rive/analysis-status/scene.rml");');
  write('tools/assets.mjs', 'copy("design/rive/analysis-status", "public");');
  write('apps/web/vite.config.ts', 'const publicDir = resolve(root, "design", "rive");');
  write('packages/demo/vite.config.ts', 'export default {publicDir:"../../design"};');
  symlinkSync('../../design/rive', join(cwd, 'apps/web/public'));
  commit();
  write(scene, 'changed');
  expect(candidate(cwd, 'HEAD').designCheck.consumers).toEqual([
    'apps/web/public', 'apps/web/vite.config.ts', 'build.mjs', 'packages/demo/vite.config.ts', 'tools/assets.mjs'
  ]);
  expect(plan().mode).toBe('full');
});

it('reviews blank patch context after staging and committing but rejects actual whitespace', () => {
  const { write, run, base, git, commit } = fixture();
  const file = 'docs/research/probe.patch';
  const valid = '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n \n';
  write(file, valid);
  for (const stage of [() => {}, () => git('add', file), commit]) {
    stage();
    const result = run('--base', base);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('REVIEW patch whitespace');
  }
  for (const broken of [valid.replace('+new', '+new '), ' \n' + valid, valid + ' \n', 'invalid\n \n']) {
    write(file, broken);
    expect(run('--base', base).status, broken).toBe(1);
  }
  // An unprefixed blank line already accounts for the last context line.
  // A single space after it is outside the hunk even when git accepts the patch.
  write(file, valid.slice(0, -2) + '\n \n');
  expect(run('--base', base).status).toBe(1);
  write(file, valid);
  write('note.md', 'bad  \n');
  git('add', 'note.md');
  expect(run('--base', base).status).toBe(1);
});

it('retains trailing-space checks under local Git preferences and reports disabled attributes', () => {
  const { git, write, run, plan } = fixture();
  git('config', 'core.whitespace', '-trailing-space,tab-in-indent');
  write('notes.md', 'extra space \n');
  expect(run().stderr).toContain('trailing whitespace');
  git('add', 'notes.md');
  expect(run().stderr).toContain('trailing whitespace');
  write('notes.md', '\tindented\n');
  expect(run().status).toBe(1);
  write('.gitattributes', 'notes.md -whitespace\n');
  expect(plan()).toMatchObject({ mode: 'full', rules: ['.gitattributes'] });
  expect(run().stderr).toContain('attributes disable whitespace checks for notes.md');
});

it('passes both event fields and the pinned history to the full workflow command', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = workflow.split('  incremental-benchmark:')[0]!;
  expect(job).toContain('fetch-depth: 0');
  expect(job).toContain('node-version: 24');
  for (const [name, field] of [
    ['PR_BASE', 'pull_request.base.sha'], ['PUSH_BEFORE', 'before'],
    ['PUSH_AFTER', 'after'], ['DEFAULT_BRANCH', 'repository.default_branch']
  ]) expect(job.split('\n').map((line) => line.trim())).toContain(name + ': ${{ github.event.' + field + ' }}');
  expect(job).toMatch(/\n +BASE=\$\(node scripts\/ci-base\.mts\)\n +echo "REVIEW_BASE=\$BASE" >> "\$GITHUB_ENV"/);
  expect(job).toMatch(/\n +run: npm run verify -- --full --base "\$REVIEW_BASE"\n/);
  expect(workflow).toContain('run: npm run benchmark:incremental -- --files=250');
});
