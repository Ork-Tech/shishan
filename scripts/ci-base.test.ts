import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const selector = resolve('scripts/ci-base.mts');
const verify = resolve('scripts/verify.mts');
const initial = { PUSH_BEFORE: '0'.repeat(40) };
const branch = { ...initial, GITHUB_REF: 'refs/heads/topic' };
const pr = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge', PUSH_AFTER: '' };
const remote = 'refs/remotes/origin/main';
type Event = Record<string, string | undefined>;

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), 'shishan-ci-base-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  // Keep the runner's Git settings, repository and event variables out of the fixture.
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(cwd, '.git', 'empty-config'),
    GIT_ALLOW_PROTOCOL: 'file'
  };
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args
    ], { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', '--object-format=sha1');
  git('commit', '--allow-empty', '-qm', 'first');
  const first = git('rev-parse', 'HEAD');
  const commit = (label: string, ...parents: string[]) =>
    git('commit-tree', 'HEAD^{tree}', '-m', label, ...parents.flatMap((sha) => ['-p', sha]));
  const run = (event: Event, root = cwd) => {
    const head = git('rev-parse', 'HEAD');
    return spawnSync(process.execPath, [selector], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: head, PUSH_AFTER: head, DEFAULT_BRANCH: 'main', ...event
      }
    });
  };
  const pin = (event: Event, expected: string) => {
    const result = run(event);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(expected + '\n');
    return result.stdout.trim();
  };
  const reject = (event: Event, root = cwd) => {
    const result = run(event, root);
    expect(result.status, JSON.stringify(event)).toBeGreaterThan(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/Cannot pin CI baseline: .+/);
  };
  return { cwd, env, git, first, commit, pin, reject };
}

it('keeps full verification for empty and docs-only push ranges', () => {
  const { cwd, env, git, first, pin } = repository();
  let before = first;
  for (const paths of [[], ['notes.md']]) {
    git('commit', '--allow-empty', '-qm', 'intermediate');
    if (paths.length) {
      writeFileSync(join(cwd, 'notes.md'), 'A note\n');
      git('add', 'notes.md');
    }
    git('commit', '--allow-empty', '-qm', 'tip');
    const head = git('rev-parse', 'HEAD');
    const base = pin({ PUSH_BEFORE: before }, before);
    const output = execFileSync(process.execPath, [verify, '--plan', '--full', '--base', base],
      { cwd, env, encoding: 'utf8' });
    const plan = JSON.parse(output.slice(0, output.indexOf('\n}') + 2));
    expect(plan).toMatchObject({
      base, head, paths, docs: paths, mode: 'full', browser: true, benchmark: true
    });
    expect(plan.tests.length).toBeGreaterThan(0);
    before = head;
  }
});

it('pins a force push to its actual before commit', () => {
  const { git, first, commit, pin } = repository();
  const before = commit('discarded tip', first);
  git('update-ref', 'HEAD', commit('replacement', first));
  expect(git('merge-base', before, 'HEAD')).toBe(first);
  pin({ PUSH_BEFORE: before, PR_BASE: first }, before);
});

it('uses the pull request base even for a synthetic merge', () => {
  const { git, first, commit, pin, reject } = repository();
  const base = commit('target', first);
  const topic = commit('topic', first);
  git('update-ref', 'HEAD', commit('merge', base, topic));
  const newer = commit('target advanced', base);
  git('update-ref', remote, newer);
  const event = { ...pr, PUSH_BEFORE: topic };
  pin({ ...event, PR_BASE: base }, base);
  reject(event);
  reject({ ...event, PR_BASE: initial.PUSH_BEFORE });
  reject({ ...event, PR_BASE: newer });
});

it('requires a unique root for the first default branch push', () => {
  const { git, first, commit, pin, reject } = repository();
  pin(initial, first);
  const tip = commit('second', first);
  git('update-ref', 'HEAD', tip);
  pin(initial, first);
  git('update-ref', 'HEAD', commit('join histories', tip, commit('other root')));
  reject(initial);
});

it('requires one merge base with the remote default branch for a new branch', () => {
  const { git, first, commit, pin, reject } = repository();
  const fork = commit('fork', first);
  const left = commit('left', fork);
  const right = commit('right', fork);
  git('update-ref', 'HEAD', left);
  reject(branch);
  git('update-ref', remote, commit('unrelated'));
  reject(branch);
  git('update-ref', remote, right);
  reject({ ...branch, DEFAULT_BRANCH: '' });
  pin(branch, fork);
  // Opposite parent orders create two equally good common ancestors.
  git('update-ref', 'HEAD', commit('left merge', left, right));
  git('update-ref', remote, commit('right merge', right, left));
  expect(git('merge-base', '--all', remote, 'HEAD').split('\n').sort()).toEqual([left, right].sort());
  reject(branch);
});

it('rejects missing, malformed or non-commit push baselines', () => {
  const { git, first, commit, reject } = repository();
  git('update-ref', 'HEAD', commit('tip', first));
  git('tag', '-am', 'annotated', 'release', first);
  reject({ PR_BASE: first });
  for (const before of [
    '', 'HEAD', first.slice(0, 8), '0'.repeat(39), 'a'.repeat(40),
    git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'refs/tags/release')
  ]) reject({ PUSH_BEFORE: before });
});

it('requires a branch push to match the event tip and the checkout', () => {
  const { git, first, commit, reject } = repository();
  const head = commit('checkout', first);
  const other = commit('other', first);
  git('update-ref', 'HEAD', head);
  reject({ PUSH_BEFORE: first, GITHUB_SHA: other, PUSH_AFTER: other });
  reject({ PUSH_BEFORE: head });
  for (const after of [undefined, initial.PUSH_BEFORE, other])
    reject({ PUSH_BEFORE: first, PUSH_AFTER: after });
  for (const ref of [undefined, 'refs/tags/release', 'refs/heads/bad..ref'])
    reject({ PUSH_BEFORE: first, GITHUB_REF: ref });
});

it('rejects a shallow checkout even if the previous tip is readable', () => {
  const { cwd, git, first, commit, reject } = repository();
  const before = commit('previous tip', first);
  git('update-ref', 'HEAD', commit('tip', before));
  git('clone', '-q', '--no-local', '--depth=2', '.', 'shallow');
  expect(git('-C', 'shallow', 'rev-parse', '--is-shallow-repository')).toBe('true');
  expect(git('-C', 'shallow', 'rev-parse', 'HEAD^')).toBe(before);
  reject({ PUSH_BEFORE: before }, join(cwd, 'shallow'));
  reject(initial, join(cwd, 'shallow'));
});
