import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { fixtureDirectory } from '../../../scripts/fixture-directory.mjs';
import type { SupportedLanguage } from '@shishan/protocol';
import { compareNarrativeFreshness } from './freshness.js';
import { ParserEngine } from './parser-engine.js';
import { ProjectIndex } from './project-index.js';

const execFileAsync = promisify(execFile);

function typescriptSource(value: number, summary = 'Return the configured value') {
  return [
    '// @shishan function read-value',
    '// @summary Read a stable numeric value',
    'export function readValue() {',
    '  // An ordinary implementation comment.',
    '  // @shishan step return-value',
    '  // @summary ' + summary,
    '  return ' + value + ';',
    '}',
    ''
  ].join('\n');
}

function analyze(
  engine: ParserEngine,
  source: string,
  path = 'value.ts',
  language: SupportedLanguage = 'typescript'
) {
  return engine.analyze(path, language, source).analysis;
}

describe('narrative freshness', () => {
  it('flags implementation changes when the narrative is unchanged', () => {
    const engine = new ParserEngine();
    const baseline = analyze(engine, typescriptSource(1));
    const current = analyze(engine, typescriptSource(2));

    expect(compareNarrativeFreshness(current, baseline, 'HEAD')).toEqual([
      expect.objectContaining({
        code: 'SHISHAN501',
        severity: 'warning',
        annotationId: 'read-value'
      })
    ]);
  });

  it.each<
    [string, string, SupportedLanguage, string, string]
  >([
    [
      'Python',
      'value.py',
      'python',
      [
        '# @shishan function read-value',
        '# @summary Read a stable numeric value',
        'def read_value():',
        '    # @shishan step return-value',
        '    # @summary Return the configured value',
        '    return 1',
        ''
      ].join('\n'),
      'return 2'
    ],
    [
      'C++',
      'value.cpp',
      'cpp',
      [
        '// @shishan function read-value',
        '// @summary Read a stable numeric value',
        'int readValue() {',
        '  // @shishan step return-value',
        '  // @summary Return the configured value',
        '  return 1;',
        '}',
        ''
      ].join('\n'),
      'return 2;'
    ],
    [
      'JavaScript',
      'value.js',
      'javascript',
      typescriptSource(1),
      'return 2;'
    ],
    [
      'TypeScript',
      'value.ts',
      'typescript',
      typescriptSource(1),
      'return 2;'
    ],
    [
      'JSX',
      'value.jsx',
      'jsx',
      [
        '// @shishan function render-value',
        '// @summary Render a stable numeric value',
        'export function Value() {',
        '  // @shishan step return-value',
        '  // @summary Return the configured value element',
        '  return <span>{1}</span>;',
        '}',
        ''
      ].join('\n'),
      'return <span>{2}</span>;'
    ],
    [
      'TSX',
      'value.tsx',
      'tsx',
      [
        '// @shishan function render-value',
        '// @summary Render a stable numeric value',
        'export function Value(): JSX.Element {',
        '  // @shishan step return-value',
        '  // @summary Return the configured value element',
        '  return <span>{1}</span>;',
        '}',
        ''
      ].join('\n'),
      'return <span>{2}</span>;'
    ]
  ])(
    'detects unchanged narratives in %s',
    (_name, path, language, baselineSource, changedLine) => {
      const engine = new ParserEngine();
      const baseline = analyze(engine, baselineSource, path, language);
      const current = analyze(
        engine,
        baselineSource.replace(
          language === 'python'
            ? 'return 1'
            : language === 'jsx' || language === 'tsx'
              ? 'return <span>{1}</span>;'
              : 'return 1;',
          changedLine
        ),
        path,
        language
      );

      expect(compareNarrativeFreshness(current, baseline, 'HEAD')).toEqual([
        expect.objectContaining({ code: 'SHISHAN501' })
      ]);
    }
  );

  it('accepts a synchronized narrative update', () => {
    const engine = new ParserEngine();
    const baseline = analyze(engine, typescriptSource(1));
    const current = analyze(
      engine,
      typescriptSource(2, 'Return the recalculated configured value')
    );

    expect(compareNarrativeFreshness(current, baseline, 'HEAD')).toEqual([]);
  });

  it('ignores whitespace and ordinary comment-only changes', () => {
    const engine = new ParserEngine();
    const baseline = analyze(engine, typescriptSource(1));
    const current = analyze(
      engine,
      typescriptSource(1)
        .replace('ordinary implementation comment', 'reviewed comment')
        .replace('return 1;', 'return    1 ;')
    );

    expect(compareNarrativeFreshness(current, baseline, 'HEAD')).toEqual([]);
  });

  it('adds and clears Git freshness diagnostics with one-file updates', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-freshness-git-'));
    const path = join(root, 'value.ts');
    await writeFile(path, typescriptSource(1));
    await execFileAsync('git', ['init'], { cwd: root });
    await execFileAsync('git', ['config', 'user.name', 'ShiShan Test'], {
      cwd: root
    });
    await execFileAsync('git', ['config', 'user.email', 'test@shishan.local'], {
      cwd: root
    });
    await execFileAsync('git', ['add', 'value.ts'], { cwd: root });
    await execFileAsync('git', ['commit', '-m', 'baseline'], { cwd: root });

    await writeFile(path, typescriptSource(2));
    const index = await ProjectIndex.create(root, {
      freshness: { base: 'HEAD', required: true }
    });
    const initial = await index.initialize();
    expect(initial.files[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'SHISHAN501' })
      ])
    );

    await writeFile(
      path,
      typescriptSource(2, 'Return the recalculated configured value')
    );
    const patch = await index.updatePaths(['value.ts']);
    expect(patch.upsertFiles).toHaveLength(1);
    expect(patch.upsertFiles[0]?.diagnostics).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'SHISHAN501' })
      ])
    );
    expect(patch.metrics.lastUpdate.parsedPaths).toEqual(['value.ts']);
  });

  it('distinguishes invalid or ambiguous baselines from confirmed stale narratives', () => {
    const engine = new ParserEngine();
    const current = analyze(engine, typescriptSource(2), 'new.ts');
    const original = typescriptSource(1);
    for (const text of [
      original + 'function broken(',
      original + original.replace('readValue', 'anotherValue')
    ]) {
      const previous = analyze(engine, text, 'old.ts');
      expect(compareNarrativeFreshness(current, previous, 'HEAD:old.ts')).toMatchObject([
        { path: 'new.ts', code: 'SHISHAN502', severity: 'warning' }
      ]);
    }
  });
});

describe('Git freshness across file moves', () => {
  const old = '旧 名.ts';
  const next = 'new.ts';
  const test = it.extend('repo', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-freshness-move-'));
    const git = async (...args: string[]) => {
      const options = [
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
        '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid'
      ];
      return (await execFileAsync('git', [...options, ...args], { cwd: root })).stdout;
    };
    const write = (name: string, text: string) => writeFile(join(root, name), text);
    await git('init', '-q');
    await write(old, typescriptSource(1));
    await git('add', old);
    await git('commit', '-qm', 'baseline');
    const create = () => ProjectIndex.create(root, { freshness: { required: true } });
    return { root, git, write, create };
  });

  test('refreshes both endpoints and changes diagnostics without reparsing unchanged bytes', async ({ repo }) => {
    const index = await repo.create();
    await index.initialize();
    await repo.git('mv', old, next);
    await repo.write(next, typescriptSource(2));
    const moved = await index.updatePaths([old]);
    expect(moved.removedFiles).toEqual([old]);
    expect(moved.metrics.lastUpdate.parsedPaths).toEqual([next]);
    expect(moved.upsertFiles).toMatchObject([
      { path: next, diagnostics: [{ code: 'SHISHAN501', range: { path: next } }] }
    ]);

    // The bytes stay identical. Only the Git evidence changes from R to D + untracked.
    await repo.git('restore', '--staged', old, next);
    const untracked = await index.updatePaths([old]);
    expect(untracked.metrics.lastUpdate.parsedPaths).toEqual([]);
    expect(untracked.upsertFiles).toMatchObject([
      { path: next, diagnostics: [{ code: 'SHISHAN502' }] }
    ]);
    await repo.git('add', '-A');
    const confirmed = await index.updatePaths([next]);
    expect(confirmed.metrics.lastUpdate.parsedPaths).toEqual([]);
    expect(confirmed.upsertFiles).toMatchObject([
      { path: next, diagnostics: [{ code: 'SHISHAN501' }] }
    ]);
    await repo.git('mv', next, old);
    await repo.write(old, typescriptSource(1));
    const restored = await index.updatePaths([next]);
    expect(restored.removedFiles).toEqual([next]);
    expect(restored.upsertFiles).toMatchObject([{ path: old, diagnostics: [] }]);
  });

  test('does not infer a rename from a shared local ID or block an unrelated new file', async ({ repo }) => {
    await rename(join(repo.root, old), join(repo.root, next));
    const changed = typescriptSource(2) + '// ' + 'different'.repeat(1000);
    await repo.write(next, changed);
    await repo.write('independent.ts', changed.replace('read-value', 'other-id'));
    for (const staged of [false, true]) {
      if (staged) await repo.git('add', '-A');
      const diff = await repo.git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
      expect(diff.split('\0')).toContain('D');
      expect(diff.split('\0').includes('A')).toBe(staged);
      const index = await repo.create();
      await index.initialize();
      expect(index.file(next)?.diagnostics).toMatchObject([
        { code: 'SHISHAN502', message: expect.stringContaining(old) }
      ]);
      expect(index.file('independent.ts')?.diagnostics).toEqual([]);
    }
  });

  test('does not run Git clean filters when checking a changed file', async ({ repo }) => {
    await repo.write('.gitattributes', '*.ts filter=fixture\n');
    await repo.git('config', 'filter.fixture.clean', 'touch filter-ran && cat');
    await repo.write(old, typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await expect(readFile(join(repo.root, 'filter-ran'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('also checks a modified untracked file recreated at a rename source', async ({ repo }) => {
    await repo.git('mv', old, next);
    await repo.write(old, typescriptSource(2));
    const diff = await repo.git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
    expect(diff.split('\0')).toEqual([expect.stringMatching(/^R\d+$/), old, next, '']);
    expect(await repo.git('ls-files', '--others', '-z')).toBe(old + '\0');
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toMatchObject([{ code: 'SHISHAN501', path: old }]);
    expect(index.file(next)?.diagnostics).toEqual([]);
  });

  test('reports equally plausible rename sources even if Git picked one', async ({ repo }) => {
    await repo.write('copy.ts', typescriptSource(1));
    await repo.git('add', 'copy.ts');
    await repo.git('commit', '-qm', 'duplicate original');
    await repo.git('mv', old, next);
    await repo.git('rm', '-q', 'copy.ts');
    await repo.write(next, typescriptSource(2));
    const diff = await repo.git('diff', '--find-renames', '--name-status', '-z', 'HEAD');
    expect(diff.split('\0')).toEqual(expect.arrayContaining(['D', expect.stringMatching(/^R\d+$/)]));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining('Identical rename sources') }
    ]);
  });

  test('follows only the forwarded symbol and refreshes both targets when an export changes', async ({ repo }) => {
    const index = await repo.create();
    await index.initialize();
    await repo.write(next, typescriptSource(2));
    await repo.write('other.ts', typescriptSource(2));
    await repo.write(old, 'export { readValue } from "./new.js";');
    await index.updatePaths([old]);
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN501', path: next, message: expect.stringContaining('HEAD:' + old) }
    ]);
    expect(index.file('other.ts')?.diagnostics).toEqual([]);
    await repo.git('add', '-A');
    await repo.write(old, 'export { readValue } from "./other.js";');
    const update = await index.updatePaths([old]);
    expect(update.metrics.lastUpdate.parsedPaths).toEqual([old]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file('other.ts')?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write(old, 'export { readValue } from "./new.js";');
    await repo.write(next, typescriptSource(2, 'Return 2'));
    await index.updatePaths([old, next]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file('other.ts')?.diagnostics).toEqual([]);
  });

  test('ignores comments, strings, type exports and unrelated local IDs', async ({ repo }) => {
    await repo.write(next, typescriptSource(2) + 'export const extra = 1;');
    await repo.write(old, [
      '// export { readValue } from "./new.js";',
      'const text = \'export { readValue } from "./new.js";\';',
      'export type { readValue } from "./new.js";',
      'export { extra } from "./new.js";'
    ].join('\n'));
    await repo.git('add', '-A');
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toEqual([]);
    expect(index.file(next)?.diagnostics).toEqual([]);
  });

  test('rechecks a missing or ambiguous forwarding target on a target-only event', async ({ repo }) => {
    const index = await repo.create();
    await index.initialize();
    await repo.write(old, 'export { readValue } from "./new.js";');
    await index.updatePaths([old]);
    expect(index.file(old)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining('./new.js') }
    ]);
    await repo.write(next, typescriptSource(2));
    await index.updatePaths([next]);
    expect(index.file(old)?.diagnostics).toEqual([]);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write('new.js', typescriptSource(2));
    await index.updatePaths(['new.js']);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN502' }]);
    await rm(join(repo.root, 'new.js'));
    await index.updatePaths(['new.js']);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
  });

  test('requests review when the forwarded function appears in a previously existing file', async ({ repo }) => {
    await repo.write(next, 'export const existing = 0;');
    await repo.git('add', next);
    await repo.git('commit', '-qm', 'existing target');
    await repo.write(old, 'export { readValue } from "./new.js";');
    await repo.write(next, typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining(next) }
    ]);
    expect(index.file(next)?.diagnostics).toEqual([]);
  });

  test('moves the warning between existing targets without reparsing their unchanged bodies', async ({ repo }) => {
    const existing = 'export const existing = 1;\n';
    const other = 'other.ts';
    for (const file of [next, other]) await repo.write(file, existing);
    await repo.git('add', '-A');
    await repo.git('commit', '-qm', 'two existing modules');
    const index = await repo.create();
    await index.initialize();
    for (const file of [next, other]) await repo.write(file, existing + typescriptSource(2));
    await repo.write(old, 'export * from "./new.js";');
    await index.updatePaths([next]);
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN501', message: expect.stringContaining('HEAD:' + old) }
    ]);
    expect(index.file(other)?.diagnostics).toEqual([]);
    await repo.write(old, 'export { readValue } from "./other.js";');
    const moved = await index.updatePaths([old]);
    expect(moved.metrics.lastUpdate.parsedPaths).toEqual([old]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file(other)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write(other, existing + typescriptSource(2, 'Return 2 now'));
    await index.updatePaths([other]);
    expect(index.file(other)?.diagnostics).toEqual([]);
    expect(index.file(old)?.diagnostics).toEqual([]);
  });

  test('keeps the target baseline when the exported name already existed there', async ({ repo }) => {
    await repo.write(next, typescriptSource(7));
    await repo.git('add', next);
    await repo.git('commit', '-qm', 'independent existing function');
    await repo.write(old, 'export * from "./new.js";');
    await repo.write(next, typescriptSource(7) + 'export const extra = 0;');
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file(old)?.diagnostics).toEqual([]);
    await repo.write(next, typescriptSource(8));
    await index.updatePaths([next]);
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN501', message: expect.stringContaining('HEAD:' + next) }
    ]);
  });

  test('does not transfer a baseline when the target export changes identity', async ({ repo }) => {
    await repo.write(next, 'export const x = 1, readValue = 3;');
    await repo.git('add', next);
    await repo.git('commit', '-qm', 'conflicting name in target');
    await repo.write(old, 'export * from "./new.js";');
    await repo.write(next, 'export const x = 1;\n' + typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining('HEAD:' + next) }
    ]);
    expect(index.file(next)?.diagnostics).toEqual([]);
  });

  test('follows only the re-exported value binding through local aliases', async ({ repo }) => {
    const alias = 'import { readValue as local } from "./new.js";';
    await repo.write(next, typescriptSource(2));
    await repo.write(old, 'export { local as readValue }; ' + alias);
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    for (const text of [
      alias + ' export { local as different };',
      alias + ' export type { local as readValue };',
      'import type { readValue } from "./new.js"; export { readValue };',
      'import { type readValue } from "./new.js"; export { readValue };',
      '// ' + alias + '\nconst text = "export { local as readValue };";'
    ]) {
      await repo.write(old, text);
      await index.updatePaths([old]);
      expect(index.file(next)?.diagnostics, text).toEqual([]);
      expect(index.file(old)?.diagnostics, text).toEqual([]);
    }
  });

  test('requires an unambiguous star export and respects explicit local overrides', async ({ repo }) => {
    const stars = 'export * from "./new.js"; export * from "./other.js";';
    await repo.write(old, stars);
    await repo.write(next, typescriptSource(2));
    await repo.write('other.ts', typescriptSource(3));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(old)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringMatching(/readValue.*new\.js.*other\.js/) }
    ]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file('other.ts')?.diagnostics).toEqual([]);
    await repo.write(old, typescriptSource(1) + stars);
    await index.updatePaths([old]);
    expect(index.file(old)?.diagnostics).toEqual([]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file('other.ts')?.diagnostics).toEqual([]);
  });

  test('requires a unique original and a matching exported function, not a private namesake', async ({ repo }) => {
    await repo.write('second.ts', typescriptSource(1));
    await repo.git('add', 'second.ts');
    await repo.git('commit', '-qm', 'two possible sources');
    const forward = 'export { readValue } from "./new.js";';
    await repo.write(old, forward);
    await repo.write('second.ts', forward);
    await repo.write(next, typescriptSource(2));
    await repo.git('add', '-A');
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining('second.ts') }
    ]);
    await repo.write('second.ts', typescriptSource(1));
    await repo.write(next, typescriptSource(2).replace('export function', 'function'));
    await index.updatePaths(['second.ts', next]);
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining('readValue') }
    ]);
    await repo.write(next, typescriptSource(2).replace('read-value', 'new-id'));
    await index.updatePaths([next]);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN502' }]);
  });

  test('invalidates a forwarding chain on endpoint, intermediate and candidate changes', async ({ repo }) => {
    const bridge = 'public.ts';
    const other = 'other.ts';
    const forward = (file: string) => 'export { readValue } from "./' + file + '.js";';
    await repo.write(old, forward('public'));
    await repo.write(bridge, forward('new'));
    await repo.write(next, typescriptSource(1));
    await repo.write(other, typescriptSource(9));
    const index = await repo.create();
    await index.initialize();
    const warnings = () => index.snapshot().files.flatMap((file) =>
      file.diagnostics.map((item) => [file.path, item.code]));
    const edit = async (file: string, text: string) => {
      await repo.write(file, text);
      const patch = await index.updatePaths([file]);
      expect(patch.metrics.lastUpdate.parsedPaths).toEqual([file]);
      expect(patch.metrics.lastUpdate.requestedPaths).toEqual([file]);
      return patch;
    };
    expect(warnings()).toEqual([]);
    await edit(next, typescriptSource(2));
    expect(warnings()).toEqual([[next, 'SHISHAN501']]);
    await edit(next, typescriptSource(2, 'Now return 2'));
    expect(warnings()).toEqual([]);
    await edit(next, typescriptSource(3));
    const redirect = await edit(bridge, forward('other'));
    expect(redirect.upsertFiles.map((file) => file.path).sort()).toEqual([next, other, bridge].sort());
    expect(warnings()).toEqual([[other, 'SHISHAN501']]);
    await edit(bridge, forward('missing'));
    expect(warnings()).toEqual([[bridge, 'SHISHAN502']]);
    await edit('missing.ts', typescriptSource(4));
    expect(warnings()).toEqual([['missing.ts', 'SHISHAN501']]);
    await edit('missing.js', typescriptSource(5));
    expect(warnings().every(([, code]) => code === 'SHISHAN502')).toBe(true);
    expect(warnings().length).toBeGreaterThan(0);
    await rm(join(repo.root, 'missing.js'));
    await index.updatePaths(['missing.js']);
    expect(warnings()).toEqual([['missing.ts', 'SHISHAN501']]);
    await rm(join(repo.root, 'missing.ts'));
    await index.updatePaths(['missing.ts']);
    expect(warnings()).toEqual([[bridge, 'SHISHAN502']]);
    await edit(bridge, forward('public'));
    expect(index.file(bridge)?.diagnostics[0]?.message).toMatch(/cycle/i);
    await edit(bridge, forward('new'));
    expect(warnings()).toEqual([[next, 'SHISHAN501']]);
    await edit(old, typescriptSource(1));
    expect(warnings()).toEqual([]);
  });

  test('resolves relative barrels by file and exported symbol including an unchanged intermediate', async ({ repo }) => {
    await mkdir(join(repo.root, 'api'));
    await repo.write('api/index.ts', 'export { readValue as exposed } from "../new.js";');
    await repo.write(next, 'export const unrelated = 0;\n');
    await repo.git('add', '-A');
    await repo.git('commit', '-qm', 'pre-existing barrel and destination');
    await repo.write(old, 'export { exposed as readValue } from "./api";');
    await repo.write(next, 'export const unrelated = 0;\n' + typescriptSource(2));
    await repo.write('api/new.ts', typescriptSource(7));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN501', message: expect.stringContaining('HEAD:' + old), range: { path: next } }
    ]);
    expect(index.file('api/new.ts')?.diagnostics).toEqual([]);
    expect(index.file('api/index.ts')?.diagnostics).toEqual([]);
    await repo.write('api/index.ts', 'export { exposed } from "../mid.js";');
    await repo.write('mid.ts', 'import { readValue as v } from "./new.js"; export { v as exposed };');
    await index.updatePaths(['api/index.ts', 'mid.ts']);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write(next, 'export const unrelated = 0;\n' + typescriptSource(2, 'Now return 2'));
    await index.updatePaths([next]);
    expect(index.snapshot().files.flatMap((file) => file.diagnostics)).toEqual([]);
  });

  test('follows nested stars without guessing from unrelated, shadowed or opaque exports', async ({ repo }) => {
    await repo.write(old, 'export * from "./public.js";');
    await repo.write('public.ts', 'export * from "./new.js"; export * from "./extra.js";');
    await repo.write(next, typescriptSource(2));
    await repo.write('extra.ts', 'export const other = 1;');
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write('extra.ts', typescriptSource(3));
    await index.updatePaths(['extra.ts']);
    expect(index.file('public.ts')?.diagnostics).toMatchObject([{ code: 'SHISHAN502' }]);
    expect(index.file(next)?.diagnostics).toEqual([]);
    await repo.write('public.ts', 'export * from "./extra.js"; export { readValue } from "./new.js";');
    await index.updatePaths(['public.ts']);
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    expect(index.file('extra.ts')?.diagnostics).toEqual([]);
    for (const code of [
      'export const readValue = (await import(target)).readValue;',
      'export { readValue } from "unresolved-alias";',
      'export * from "unknown-package";'
    ]) {
      await repo.write('public.ts', code);
      await index.updatePaths(['public.ts']);
      expect(index.file('public.ts')?.diagnostics, code).toMatchObject([{ code: 'SHISHAN502' }]);
      expect(index.file(next)?.diagnostics).toEqual([]);
      expect(index.file('extra.ts')?.diagnostics).toEqual([]);
    }
  });

  test('merges star routes only for the same local declaration in the same module', async ({ repo }) => {
    await repo.write(old, 'export * from "./public.js";');
    await repo.write('public.ts', 'export * from "./a.js"; export * from "./b.js";');
    await repo.write('a.ts', 'export { readValue } from "./new.js";');
    await repo.write('b.ts', 'export { alias as readValue } from "./new.js";');
    const alias = 'export { readValue as alias };';
    await repo.write(next, typescriptSource(2) + alias);
    const index = await repo.create();
    await index.initialize();
    const issues = () => index.snapshot().files.flatMap((file) => file.diagnostics);
    expect(issues()).toMatchObject([{ code: 'SHISHAN501', path: next }]);
    await repo.write(next, typescriptSource(2, 'Now return 2') + alias);
    await index.updatePaths([next]);
    expect(issues()).toEqual([]);
    await repo.write(next, typescriptSource(2) +
      typescriptSource(1).replace('read-value', 'other').replace('readValue', 'alias'));
    await index.updatePaths([next]);
    expect(issues()).toMatchObject([{ code: 'SHISHAN502', path: 'public.ts' }]);
  });

  test('distinguishes a return to another symbol from a forwarding cycle', async ({ repo }) => {
    await repo.write(old, 'export { readValue } from "./public.js"; export { readValue as final } from "./new.js";');
    await repo.write('public.ts', 'export { final as readValue } from "./' + old + '";');
    await repo.write(next, typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
    await repo.write('public.ts', 'export { readValue } from "./' + old + '";');
    await index.updatePaths(['public.ts']);
    expect(index.file(next)?.diagnostics).toEqual([]);
    expect(index.file('public.ts')?.diagnostics[0]?.message).toMatch(/cycle/i);
  });

  test('bounds forwarding depth and fan-out and recovers after shortening the path', async ({ repo }) => {
    const forward = (name: string) => 'export { readValue } from "./' + name + '.js";';
    await repo.write(old, forward('link1'));
    for (let i = 1; i <= 32; i++) await repo.write('link' + i + '.ts', forward('link' + (i + 1)));
    await repo.write('link33.ts', typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    const issues = () => index.snapshot().files.flatMap((file) => file.diagnostics);
    expect(issues()).toMatchObject([{ code: 'SHISHAN502', message: expect.stringMatching(/limit.*32/i) }]);
    await repo.write('link31.ts', forward('link33'));
    const patch = await index.updatePaths(['link31.ts']);
    expect(patch.metrics.lastUpdate.parsedPaths).toEqual(['link31.ts']);
    expect(issues()).toMatchObject([{ code: 'SHISHAN501', path: 'link33.ts' }]);
    await repo.write('empty.ts', 'export const extra = 0;');
    await repo.write('link1.ts', 'export * from "./empty.js";\n'.repeat(256) + 'export * from "./link33.js";');
    await index.updatePaths(['empty.ts', 'link1.ts']);
    expect(issues()).toMatchObject([{ code: 'SHISHAN502', message: expect.stringMatching(/limit.*256/i) }]);
  });

  test('does not certify an untracked addition when the deleted source is incomplete', async ({ repo }) => {
    await repo.write(old, 'function broken(');
    await repo.git('commit', '-qam', 'invalid baseline');
    await rm(join(repo.root, old));
    await repo.write(next, typescriptSource(2));
    const index = await repo.create();
    await index.initialize();
    expect(index.file(next)?.diagnostics).toMatchObject([
      { code: 'SHISHAN502', message: expect.stringContaining(old) }
    ]);
  });

  test('preserves reading when optional Git status is unavailable', async ({ repo }) => {
    const index = await ProjectIndex.create(repo.root, { freshness: {} });
    await index.initialize();
    await rename(join(repo.root, '.git'), join(repo.root, 'detached-git'));
    await repo.write(old, typescriptSource(2));
    const patch = await index.updatePaths([old]);
    expect(patch.upsertFiles).toMatchObject([
      { path: old, functions: [{ localId: 'read-value' }], diagnostics: [{ code: 'SHISHAN502' }] }
    ]);
    await rename(join(repo.root, 'detached-git'), join(repo.root, '.git'));
    await repo.write(next, typescriptSource(1));
    const recovered = await index.updatePaths([next]);
    expect(recovered.metrics.lastUpdate.parsedPaths).toEqual([next]);
    expect(index.file(old)?.diagnostics).toMatchObject([{ code: 'SHISHAN501' }]);
  });
});
