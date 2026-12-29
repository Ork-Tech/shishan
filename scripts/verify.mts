import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkArchitectureBudget, checkTests, suites, testFiles } from './test-evidence.mts';
import { checkWhitespace } from './check-whitespace.mts';
import { designIgnore, designSources, inspectDesign } from './design-inputs.mts';
import { checkReading, webEntry } from './browser-evidence.mts';

function git(root: string, ...args: string[]) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8' });
}

// Read the candidate, including untracked inputs. --no-renames keeps both endpoints.
export function candidate(root: string, ref: string) {
  const base = git(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const head = git(root, 'rev-parse', '--verify', 'HEAD').trim();
  const removed = new Set<string>();
  const added = new Set<string>();
  const changes = (...args: string[]) => {
    const fields = git(
      root,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-status',
      '-z',
      ...args,
      '--'
    )
      .split('\0')
      .filter(Boolean);
    const paths: string[] = [];
    for (let i = 0; i < fields.length; i += 2) {
      const path = fields[i + 1];
      if (!path) throw Error('Incomplete Git status');
      if (fields[i] === 'D') removed.add(path);
      if (fields[i] === 'A') added.add(path);
      paths.push(path);
    }
    return paths;
  };
  const untracked = git(root, 'ls-files', '--others', '--exclude-standard', '-z')
    .split('\0')
    .filter(Boolean);
  const staged = changes('--cached', 'HEAD');
  const unstaged = new Set(changes());
  const paths = [...new Set([...changes(base), ...staged, ...unstaged, ...untracked])].sort();
  const hash = createHash('sha256').update(JSON.stringify([base, head, process.version]));
  hash.update(
    git(root, 'diff', '--cached', '--no-abbrev', '--no-renames', '--raw', '-z', 'HEAD', '--')
  );
  for (const path of paths) {
    const file = root + '/' + path;
    const stat = lstatSync(file, { throwIfNoEntry: false });
    hash.update(JSON.stringify([path, stat?.mode, stat?.size]));
    if (stat?.isSymbolicLink()) hash.update(readlinkSync(file));
    else if (stat?.isFile()) hash.update(readFileSync(file));
    else if (stat) throw Error('Unknown input type: ' + path);
  }
  return {
    base,
    head,
    designCheck: inspectDesign(root, paths),
    paths,
    removed: [...removed].sort(),
    added: [...new Set([...added, ...untracked])].sort(),
    untracked,
    partiallyStaged: staged.filter((p) => unstaged.has(p)),
    id: hash.digest('hex')
  };
}

// @shishan function select-project-checks
// @summary 按两端路径合并回归。设计源文件只在没有产品引用时单独检查，忽略规则、CI 和未知输入保留全量。
export function selectChecks(
  paths: string[],
  inventory: string[],
  forceFull = false,
  removed: string[] = [],
  added: string[] = [],
  designCheck?: ReturnType<typeof inspectDesign>
) {
  const tests = new Set<string>();
  const rules: string[] = [];
  const unknown: string[] = [];
  const docs: string[] = [];
  const design: string[] = [];
  let full = forceFull || !!designCheck?.consumers.length || !!designCheck?.unavailable.length;
  let benchmark = false;
  const webChanged = paths.some(
    (path) =>
      /^apps\/web\/src\/.*\.(?:[cm]?[jt]sx?|css)$/.test(path) || path === 'apps/cli/src/main.ts'
  );
  const include = (files: string[]) => files.forEach((file) => tests.add(file));
  if (removed.some((path) => /\.[cm]?[jt]sx?$/.test(path))) include(suites.freshness);
  // A forwarded implementation can also move between two already tracked modules.
  const sources = paths.filter((path) => /\.[cm]?[jt]sx?$/.test(path));
  if (sources.length > 1 && sources.some((path) => !added.includes(path))) {
    include(suites.freshness);
    if (sources.length >= 3) benchmark = true;
  }
  for (const path of paths) {
    if (designSources.includes(path)) {
      design.push(path);
      if (removed.includes(path)) full = true;
    } else if (
      path === designIgnore || /(^|\/)\.gitattributes$/.test(path) ||
      /^(scripts\/|\.github\/|vitest\.config\.|\.gitignore$|\.shishanrc\.json$|AGENTS\.md$|ShiShan-.*细则\.md$)/.test(path) ||
      /^packages\/protocol\/schema\/.*\.schema\.json$/.test(path) ||
      /(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|vite\.config\.ts)$/.test(path)
    ) {
      rules.push(path);
      full = true;
    } else if (/\.md$/.test(path) || /^docs\/.*\.(png|jpg|svg|webp|patch|json)$/.test(path)) {
      docs.push(path);
    } else if (/^(fixtures|\.shishan)\//.test(path)) {
      full = true;
    } else if (
      /^(packages\/(core|protocol)|apps\/(cli|web))\/src\/.*\.([cm]?[jt]sx?|css)$/.test(path)
    ) {
      const owner = path.split('/').slice(0, 2).join('/') + '/';
      include(inventory.filter((name) => name.startsWith(owner)));
      if (/\.(test|spec)\./.test(path)) {
        rules.push(path);
        if (!inventory.includes(path)) full = true;
      }
      if (
        /\/(architecture|workspace-inputs|config|server|project-index|ArchitectureView|mcp|structure|ModuleDiagram|ModuleStructure)\./.test(path)
      )
        include(suites.architecture);
      if (/\/(freshness|function-exports|forward-resolution|project-index|analyzer|main)\./.test(path))
        include(suites.freshness);
      if (
        /\/(App|ArchitectureView|architecture|SourcePanel|server|store|project-index|analyzer|parser-engine|language|workspace-inputs|config|WorkspaceNav|ModuleStructure)\./.test(
          path
        )
      )
        include(suites.reading);
      if (
        /\/(architecture|ArchitectureView|ModuleStructure|SourcePanel|App|store|server|freshness|function-exports|forward-resolution|project-index|analyzer|parser-engine|language|workspace-inputs|config)\./.test(
          path
        )
      )
        benchmark = true;

      if (owner === 'packages/protocol/' || owner === 'packages/core/') {
        include(inventory.filter((name) => name.startsWith('apps/cli/')));
        if (owner === 'packages/protocol/') full = true;
      }
    } else {
      unknown.push(path);
      full = true;
    }
  }
  const code = paths.length > docs.length + design.length;
  return {
    mode: full ? 'full' : code ? 'focused' : design.length ? 'design' : docs.length ? 'docs' : 'none',
    design,
    rules,
    unknown,
    docs,
    tests: full ? inventory : [...tests].sort(),
    benchmark: full || benchmark,
    browser: full || webChanged || [...tests].some((name) => name.startsWith('apps/web/'))
  };
}

function run(command: string, ...args: string[]) {
  execute(command, args, process.env);
}

function execute(command: string, args: string[], env: NodeJS.ProcessEnv) {
  console.log('$', command, ...args);
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' ' + args.join(' ') + ' failed');
}

export function requireCurrent(expected: string, current: string) {
  if (expected !== current)
    throw Error('Stale evidence: candidate changed. Run npm run verify again.');
}

async function readInBrowser(root: string, full: boolean) {
  const run = randomUUID();
  execute('npm', ['run', full ? 'build' : 'build:web'], {
    ...process.env,
    SHISHAN_READING_RUN: run
  });
  const build = webEntry(root, run);
  const { runReading } = await import('./browser-reading.mts');
  const report = await runReading(root, run);
  assert.deepEqual(webEntry(root, run), build, 'Web build changed during browser verification');
  checkReading(report, build);
  return { run, ...report };
}

async function verify() {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'HEAD' },
      full: { type: 'boolean' },
      browser: { type: 'boolean' },
      plan: { type: 'boolean' },
      expect: { type: 'string' },
      receipt: { type: 'string' }
    }
  });
  const root = process.cwd();
  const input = candidate(root, values.base);
  if (values.browser && values.full)
    throw Error('Use either --browser alone or --full (includes browser).');
  const plan = values.browser
    ? { mode: 'browser', browser: true, rules: [], unknown: [], tests: [], benchmark: false }
    : selectChecks(input.paths, testFiles(), values.full, input.removed, input.added, input.designCheck);
  console.log(JSON.stringify({ ...input, ...plan }, null, 2));
  if (input.partiallyStaged.length)
    console.log('REVIEW: partially staged paths. Only the working tree will be tested.');
  if (plan.rules.length)
    console.log('REVIEW: inspect rule/test changes and replay a positive and a negative case.');
  if (input.designCheck.consumers.length || input.designCheck.unavailable.length)
    console.log('REVIEW: check design consumer references or unavailable sources before sign-off.');
  if (plan.unknown.length)
    console.log('UNKNOWN scope: full regression selected. Review these paths separately.');
  if (values.expect !== undefined) requireCurrent(values.expect, input.id);
  if (values.plan) return console.log('Plan only. No checks executed.');
  if (plan.mode === 'none')
    return console.log('No changes. No checks executed. Use --full or --base <ref>.');
  checkWhitespace(input.base, input.untracked, input.paths);
  let reading;
  let architecture;
  if (plan.mode === 'browser') {
    run('npm', 'run', 'build:packages');
    reading = await readInBrowser(root, false);
  } else if (plan.mode === 'design' || plan.mode === 'docs') {
    console.log('Skipped product tests, build, browser and benchmarks for ' + plan.mode + ' changes.');
  } else {
    if (!existsSync('node_modules/.bin/vitest') || !existsSync('node_modules/.bin/tsc'))
      throw Error('Missing development dependencies. Run npm ci in the ShiShan checkout.');
    run('npm', 'run', 'check:boundaries');
    checkTests(plan.mode === 'full' ? undefined : plan.tests,
      values.receipt ? { directory: values.receipt, candidate: input.id } : undefined);
    run('npm', 'run', 'typecheck');
    if (plan.browser) reading = await readInBrowser(root, plan.mode === 'full');
    if (plan.mode === 'full') {
      for (const fixture of ['polyglot', 'advanced'])
        run(
          'node',
          'apps/cli/dist/main.js',
          'check',
          'fixtures/' + fixture,
          '--strict',
          '--no-freshness'
        );
    }
    run('npm', 'run', 'shishan', '--', 'check', '.', '--strict', '--base', input.base);
    if (plan.benchmark) {
      run('npm', 'run', 'benchmark:incremental', '--', '--files=250');
      const { measureArchitecture } = await import('./benchmark-architecture.mts');
      const runId = randomUUID();
      const result = await measureArchitecture(runId);
      checkArchitectureBudget(result, runId);
      architecture = { run: runId, ...result };
    }
  }
  const final = candidate(root, values.base);
  requireCurrent(input.id, final.id);
  assert.deepEqual(final.designCheck, input.designCheck, 'Design input evidence changed.');
  if (input.paths.some((path) => designSources.includes(path) || path === designIgnore))
    console.log('Design scope checked. Rive compilation and rendering were not run.');
  if (plan.browser && !reading) throw Error('Missing required browser evidence.');
  if (plan.benchmark && !architecture) throw Error('Missing architecture benchmark evidence.');
  if (architecture)
    console.log('Architecture evidence:', JSON.stringify({ candidate: input.id, ...architecture }));
  if (reading)
    console.log('Browser evidence:', JSON.stringify({ candidate: input.id, ...reading }));
  if (values.receipt) {
    writeFileSync(join(values.receipt, 'verified.json'), JSON.stringify({
      candidate: input.id, base: input.base, head: input.head, plan, reading, architecture
    }) + '\n', { flag: 'wx', mode: 0o600 });
  }
  console.log('Completed automated checks:', plan.mode, input.id);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await verify();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
