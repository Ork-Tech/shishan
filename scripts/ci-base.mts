import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const zero = '0'.repeat(40);

function git(...args: string[]) {
  return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function commit(value: string | undefined, source: string) {
  if (!value || !/^[0-9a-f]{40}$/.test(value) || value === zero)
    throw Error('Missing or ambiguous ' + source + '. Expected one full commit SHA.');
  if (git('cat-file', '-t', value) !== 'commit') throw Error(source + ' is not a commit.');
  return value;
}

// @shishan function pin-ci-base
// @summary Check the event checkout and use its actual comparison commit. Only a new branch push may derive a baseline from complete history.
// @output One local commit or an error before verification begins.
export function ciBase(env: NodeJS.ProcessEnv) {
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, DEFAULT_BRANCH: branch } = env;
  if (git('rev-parse', '--is-shallow-repository') !== 'false')
    throw Error('Shallow history. Check out the complete repository with fetch-depth: 0.');
  const head = commit(env.GITHUB_SHA, 'event SHA');
  if (git('rev-parse', '--verify', 'HEAD') !== head) throw Error('HEAD does not match GITHUB_SHA.');
  if (event === 'pull_request') {
    const base = commit(env.PR_BASE, 'pull request base');
    git('merge-base', '--is-ancestor', base, head);
    return base;
  }
  if (event !== 'push' || !ref?.startsWith('refs/heads/'))
    throw Error('Expected a branch push or pull request. Supply an explicit local --base for other refs.');
  git('check-ref-format', ref);
  if (env.PUSH_AFTER !== head) throw Error('Missing push tip or checkout differs from push after.');
  if (env.PUSH_BEFORE === head) throw Error('Push before and after are the same commit.');
  // A force push can replace a different history. Its exact before object is still required.
  if (env.PUSH_BEFORE !== zero) return commit(env.PUSH_BEFORE, 'push before');
  if (!branch) throw Error('Missing default branch for the initial push.');
  git('check-ref-format', 'refs/heads/' + branch);
  if (ref === 'refs/heads/' + branch)
    return commit(git('rev-list', '--max-parents=0', head), 'default branch root');
  return commit(
    git('merge-base', '--all', 'refs/remotes/origin/' + branch, head),
    'merge base with origin/' + branch
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(ciBase(process.env));
  } catch (error) {
    console.error('Cannot pin CI baseline:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
