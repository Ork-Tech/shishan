import { execFile, spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixtureDirectory } from '../../../scripts/fixture-directory.mjs';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));

const source = (value: number, summary = 'Return the configured value') =>
  [
    '// @shishan function read-value',
    '// @summary Read a stable numeric value',
    'export function readValue() {',
    '  // @shishan step return-value',
    '  // @summary ' + summary,
    '  return ' + value + ';',
    '}',
    ''
  ].join('\n');

async function initializeRepository(root: string, path = 'value.ts'): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: root });
  await execFileAsync('git', ['config', 'user.name', 'ShiShan Test'], {
    cwd: root
  });
  await execFileAsync('git', ['config', 'user.email', 'test@shishan.local'], {
    cwd: root
  });
  await execFileAsync('git', ['add', path], { cwd: root });
  await execFileAsync('git', ['commit', '-m', 'baseline'], { cwd: root });
}

function runCli(arguments_: readonly string[]): Promise<{
  code: number;
  stdout: string;
  stderr: string;
  message: string;
  signal?: NodeJS.Signals;
}> {
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    TMPDIR: process.env.TMPDIR
  };
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [cliPath, ...arguments_],
      { env: environment, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      resolvePromise({ code: 1, stdout, stderr, message: error.message });
    });
    child.on('close', (code, signal) => {
      resolvePromise({
        code: code ?? 1,
        stdout,
        stderr,
        message: '',
        ...(signal ? { signal } : {})
      });
    });
  });
}

describe('ShiShan CLI freshness', () => {
  it('makes strict check fail until a changed implementation narrative is updated', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-freshness-'));
    const path = join(root, 'value.ts');
    await writeFile(path, source(1));
    await initializeRepository(root);
    await writeFile(path, source(2));

    expect(await runCli(['check', root, '--strict'])).toMatchObject({
      code: 1,
      stdout: expect.stringContaining('SHISHAN501')
    });

    await writeFile(path, source(2, 'Return the recalculated configured value'));
    const checked = await runCli(['check', root, '--strict']);
    expect(checked.code).toBe(0);
    expect(checked.stdout).toContain('0 errors, 0 warnings');
  });

  it('requires a value for an explicit Git baseline', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-base-'));
    const result = await runCli(['check', root, '--base']);
    expect(result.signal).toBeUndefined();
    expect(result).toMatchObject({
      code: 1,
      stderr: expect.stringContaining('--base requires a Git revision')
    });
  });

  it('checks Git-confirmed renames against the old file and locates warnings in the new file', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-rename-'));
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: root })).stdout;
    const check = () => runCli(['check', root, '--strict', '--base', 'HEAD']);
    const old = 'value.ts';
    const next = '新 名.ts';
    const original = source(1, '始终返回 1');
    const stale = source(2, '始终返回 1');
    await writeFile(join(root, old), original);
    await initializeRepository(root);
    await writeFile(join(root, old), stale);
    expect(await check()).toMatchObject({
      code: 1,
      stdout: expect.stringContaining('SHISHAN501 value.ts:1:')
    });
    await git('mv', old, next);
    for (const [text, code] of [
      [stale, 1],
      [original, 0],
      [source(2, '始终返回 2'), 0]
    ] as const) {
      await writeFile(join(root, next), text);
      const diff = await git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
      expect(diff.split('\0')).toEqual([expect.stringMatching(/^R\d+$/), old, next, '']);
      const before = await git('status', '--porcelain', '-z');
      const result = await check();
      expect(result.code, result.stdout + result.stderr).toBe(code);
      if (code === 1) {
        expect(result.stdout).toContain('SHISHAN501 ' + next + ':1:');
        expect(result.stdout).toContain('HEAD:' + old);
      } else {
        expect(result.stdout).toContain('0 errors, 0 warnings');
      }
      expect(await git('status', '--porcelain', '-z')).toBe(before);
      expect(await readFile(join(root, next), 'utf8')).toBe(text);
    }
  });

  it('fails strict mode for an unreadable baseline but accepts an independent addition', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-baseline-'));
    const check = () => runCli(['check', root, '--strict', '--base', 'HEAD']);
    await writeFile(join(root, 'value.ts'), source(1) + '\0');
    await initializeRepository(root);
    await writeFile(join(root, 'new.ts'), source(2));
    await execFileAsync('git', ['add', 'new.ts'], { cwd: root });
    await writeFile(join(root, 'value.ts'), source(2));
    const result = await check();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('SHISHAN502 value.ts');
    expect(result.stdout).not.toContain('SHISHAN501');
    expect(result.stdout).not.toContain('SHISHAN502 new.ts');
  });

  it('checks a moved implementation when the old path forwards its export', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-forward-'));
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: root })).stdout;
    const check = () => runCli(['check', root, '--strict', '--base', 'HEAD']);
    const old = 'value.ts';
    const moved = 'moved.ts';
    const forward = 'export { configuration } from "./moved.js";\n';
    const implementation = (value: number, described = 1) =>
      source(value, 'Return ' + described + ' now')
        .replace('read-value', 'configuration')
        .replace('readValue', 'configuration')
        .replace('Read a stable numeric value', 'Always return ' + described);
    await writeFile(join(root, old), implementation(1));
    await initializeRepository(root);
    await git('mv', old, moved);
    await writeFile(join(root, old), forward);
    await git('add', '-A');
    for (const [text, code] of [
      [implementation(1), 0],
      [implementation(2), 1],
      [implementation(2, 2), 0]
    ] as const) {
      await writeFile(join(root, moved), text);
      const diff = await git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
      expect(diff.split('\0')).toEqual(['A', moved, 'M', old, '']);
      const before = await git('status', '--porcelain', '-z');
      const result = await check();
      expect(result.code, result.stdout + result.stderr).toBe(code);
      if (code === 1) {
        expect(result.stdout).toContain('SHISHAN501 moved.ts:1:');
        expect(result.stdout).toContain('HEAD:value.ts');
      } else {
        expect(result.stdout).toContain('0 errors, 0 warnings');
      }
      expect(await git('status', '--porcelain', '-z')).toBe(before);
      expect(await readFile(join(root, old), 'utf8')).toBe(forward);
      expect(await readFile(join(root, moved), 'utf8')).toBe(text);
    }
  });

  async function checkForwarding(forward: string, target: string, existing = '') {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-forwarding-'));
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: root })).stdout;
    const write = (path: string, text: string) => writeFile(join(root, path), text);
    await write('value.ts', source(1, 'Return 1'));
    await initializeRepository(root);
    if (existing) {
      await write(target, existing);
      await git('add', target);
      await git('-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
        'commit', '-qm', 'existing target');
    }
    await write('value.ts', forward);
    for (const [value, described] of [[2, 1], [1, 1], [2, 2]] as const) {
      const text = existing + source(value, 'Return ' + described);
      await write(target, text);
      await git('add', '-A');
      const changes = await git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
      expect(changes.split('\0')).toEqual([existing ? 'M' : 'A', target, 'M', 'value.ts', '']);
      const before = await git('status', '--porcelain', '-z');
      const result = await runCli(['check', root, '--strict', '--base', 'HEAD']);
      expect(result.code, result.stdout + result.stderr).toBe(value === described ? 0 : 1);
      if (value !== described) {
        expect(result.stdout).toContain('SHISHAN501 ' + target + (existing ? ':2:' : ':1:'));
        expect(result.stdout).toContain('HEAD:value.ts');
        expect(result.stdout).toContain('0 errors, 1 warnings');
      } else expect(result.stdout).toContain('0 errors, 0 warnings');
      expect(await git('status', '--porcelain', '-z')).toBe(before);
      expect(await readFile(join(root, 'value.ts'), 'utf8')).toBe(forward);
      expect(await readFile(join(root, target), 'utf8')).toBe(text);
    }
  }

  it('checks a wildcard re-export into an existing target', async () => {
    await checkForwarding('export * from "./existing.js";', 'existing.ts', 'export const x = 1;\n');
  });

  it('checks a moved implementation forwarded by an import and local export', async () => {
    await checkForwarding('import { readValue } from "./moved.js"; export { readValue };', 'moved.ts');
  });

  async function forwardingChain() {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-cli-chain-'));
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: root })).stdout;
    const write = (path: string, text: string) => writeFile(join(root, path), text);
    await write('old.ts', source(1, 'Return 1'));
    await initializeRepository(root, 'old.ts');
    // The same export and narrative ID outside the route must not affect the verdict.
    await write('other.ts', source(3, 'Return 1'));
    return async (publicModule: string, text = source(2, 'Return 1'), binding = 'readValue') => {
      await write('old.ts', 'export { ' + binding + ' } from "./public.js";');
      await write('public.ts', publicModule);
      await write('moved.ts', text);
      await git('add', '-A');
      const diff = await git('diff', '--name-status', '-z', '--find-renames', 'HEAD');
      expect(diff.split('\0')).toEqual([
        'A', 'moved.ts', 'M', 'old.ts', 'A', 'other.ts', 'A', 'public.ts', ''
      ]);
      const before = await git('status', '--porcelain', '-z');
      const result = await runCli(['check', root, '--strict', '--base', 'HEAD']);
      expect(await git('status', '--porcelain', '-z')).toBe(before);
      expect(await readFile(join(root, 'moved.ts'), 'utf8')).toBe(text);
      return result;
    };
  }

  it('checks a moved implementation forwarded through a public module', async () => {
    const check = await forwardingChain();
    const direct = 'export { readValue } from "./moved.js";';
    const alias = 'import { readValue as local } from "./moved.js"; export { local as api };';
    for (const [route, binding] of [[direct, 'readValue'], [alias, 'api as readValue']] as const) {
      const result = await check(route, source(2, 'Return 1'), binding);
      expect(result.code, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toContain('SHISHAN501 moved.ts:1:');
      expect(result.stdout).toContain('HEAD:old.ts');
      expect(result.stdout).toContain('0 errors, 1 warnings');
    }
    for (const text of [source(1, 'Return 1'), source(2, 'Return 2')]) {
      const result = await check(direct, text);
      expect(result.code, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain('0 errors, 0 warnings');
    }
  });

  it('requires review for ambiguous, cyclic or missing forwarding routes', async () => {
    const check = await forwardingChain();
    for (const [route, reason] of [
      ['export * from "./moved.js"; export * from "./other.js";', /ambiguous/i],
      ['export { readValue } from "./old.js";', /cycle/i],
      ['export { readValue } from "./missing.js";', /missing\.js/]
    ] as const) {
      const result = await check(route);
      expect(result.code, route + result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toMatch(/SHISHAN502 .*public\.[jt]s/);
      expect(result.stdout).toContain('HEAD:old.ts');
      expect(result.stdout).toMatch(reason);
      expect(result.stdout).not.toContain('SHISHAN501');
    }
  });
});
