import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import {
  ARCHITECTURE_FILE,
  MAX_SOURCE_BYTES,
  buildArchitecture,
  createSourcePathFilter,
  discoverSourcePaths,
  loadConfig
} from '@shishan/core';
import {
  changedPaths,
  moduleId,
  validProjectPath,
  type Architecture,
  type Comparison,
  type FileChange,
  type Revision,
  type WorkspaceArchitecture
} from '@shishan/protocol/architecture';

const MAX_GRAPH_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 3000;
const MAX_OUTPUT = 32 * 1024 * 1024;
const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function git(root: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((accept, reject) => {
    const child = execFile(
      'git',
      ['--no-optional-locks', '--no-replace-objects', ...args],
      {
        encoding: 'buffer',
        cwd: root,
        maxBuffer: MAX_OUTPUT,
        timeout: 20_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }
      },
      (error, data) => {
        if (error)
          reject(Error('Git ' + args[0] + ' failed. Check the revision and local repository.'));
        else accept(data);
      }
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

async function revision(root: string, name: string): Promise<Revision & { sha: string }> {
  if (
    !name ||
    name.length > 512 ||
    name.startsWith('-') ||
    /[\s:\x00-\x1f\\{}]/.test(name) ||
    name.includes('..')
  ) {
    throw Error('Expected a single branch or commit');
  }
  const sha = (await git(root, ['rev-parse', '--verify', '--end-of-options', name + '^{commit}']))
    .toString()
    .trim();
  if (!HASH.test(sha)) throw Error('Unknown commit');
  return { name, sha };
}

function metadataPaths(paths: string[]) {
  return [
    ...new Set([
      ARCHITECTURE_FILE,
      ...paths.map((file) => posix.join(moduleId(file), 'package.json'))
    ])
  ];
}

async function workspace(root: string): Promise<Architecture> {
  const canonical = await realpath(root);
  const paths = (await discoverSourcePaths(root, await loadConfig(root))).filter(validProjectPath);
  const contents = new Map<string, string>();
  let size = 0;
  for (const path of [...metadataPaths(paths), ...paths]) {
    if (contents.size >= MAX_FILES || size >= MAX_GRAPH_BYTES) break;
    try {
      const absolute = resolve(canonical, path);
      if ((await realpath(absolute)) !== absolute) continue;
      const stat = await lstat(absolute);
      if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES || size + stat.size > MAX_GRAPH_BYTES)
        continue;
      const bytes = await readFile(absolute);
      size += bytes.length;
      if (bytes.length <= MAX_SOURCE_BYTES && size <= MAX_GRAPH_BYTES)
        contents.set(path, bytes.toString());
    } catch {
      /* Missing metadata is optional. Unreadable source files are listed in skipped. */
    }
  }
  return buildArchitecture(paths, contents);
}

// @shishan function architecture-at-commit
// @summary 先获取指定提交的文件清单，再按对象哈希批量读取普通文件。两个版本分别解析，历史视图不会读到当前工作区的实现。
async function atCommit(root: string, sha: string, layout?: string): Promise<Architecture> {
  const accepts = await createSourcePathFilter(root, await loadConfig(root));
  const tree = (await git(root, ['ls-tree', '-rlz', sha, '--', '.'])).toString();
  const blobs = new Map<string, { id: string; size: number }>();
  for (const record of tree.split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/.exec(record);
    if (match && validProjectPath(match[3]))
      blobs.set(match[3], { id: match[1]!, size: Number(match[2]) });
  }
  const paths = [...blobs.keys()].filter(accepts).sort((a, b) => a.localeCompare(b));
  const queue: { id: string; path: string; size: number }[] = [];
  let total = 0;
  for (const path of [...metadataPaths(paths), ...paths]) {
    if (queue.length >= MAX_FILES) break;
    const blob = blobs.get(path);
    if (!blob || blob.size > MAX_SOURCE_BYTES || total + blob.size > MAX_GRAPH_BYTES) continue;
    queue.push({ path, ...blob });
    total += blob.size;
  }
  const contents = new Map<string, string>();
  if (queue.length) {
    const buffer = await git(
      root,
      ['cat-file', '--batch'],
      queue.map((item) => item.id + '\n').join('')
    );
    let offset = 0;
    for (const { path, id, size } of queue) {
      const end = buffer.indexOf(10, offset);
      if (
        end < 0 ||
        buffer.toString('ascii', offset, end) !== id + ' blob ' + size ||
        buffer[end + size + 1] !== 10
      )
        throw Error('Incomplete Git object data');
      contents.set(path, buffer.toString('utf8', end + 1, end + 1 + size));
      offset = end + 2 + size;
    }
  }
  return buildArchitecture(paths, contents, layout);
}

async function displayLayout(root: string) {
  try {
    const path = resolve(await realpath(root), ARCHITECTURE_FILE);
    if ((await realpath(path)) !== path) return;
    const stat = await lstat(path);
    if (stat.isFile() && stat.size <= MAX_SOURCE_BYTES) return await readFile(path, 'utf8');
  } catch {
    /* Repositories without a layout use the source directories. */
  }
}

export async function describeWorkspace(root: string): Promise<WorkspaceArchitecture> {
  const graph = await workspace(root);
  const head = await revision(root, 'HEAD').catch(() => null);
  if (!head) return { graph, head: null, branches: [] };
  const current = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).toString().trim();
  const refs = (
    await git(root, [
      'for-each-ref',
      '--format=%(objectname) %(refname:short)',
      'refs/heads/',
      'refs/remotes/'
    ])
  ).toString();
  const branches = refs
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, name] = line.split(' ');
      return { name: name!, sha: sha! };
    })
    .filter((ref) => !ref.name.endsWith('/HEAD'));
  return { graph, head: { ...head, name: current }, branches };
}

async function fileChanges(root: string, left: string, right?: string) {
  const data = (
    await git(root, [
      'diff',
      '--relative',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--name-status',
      '-z',
      left,
      ...(right ? [right] : []),
      '--',
      '.'
    ])
  )
    .toString()
    .split('\0');
  const result: FileChange[] = [];
  for (let i = 0; i < data.length && data[i]; ) {
    const status = data[i++]![0] as FileChange['status'];
    if (!['A', 'M', 'D', 'T', 'R'].includes(status))
      throw Error('Resolve unmerged files before comparing');
    const previous = status === 'R' ? data[i++] : undefined;
    const path = data[i++];
    if (!path) throw Error('Incomplete Git file list');
    result.push({ status, path, ...(previous && { previous }) });
  }
  if (!right) {
    const untracked = (
      await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
    ).toString();
    for (const path of untracked.split('\0')) if (path) result.push({ status: 'A', path });
  }
  return result;
}

// @shishan function compare-architecture
// @label 核对两次提交的改动
// @summary 先把分支固定为提交，再对比文件和模块依赖。共同起点唯一时，分别列出两侧从起点到当前版本改动的文件。
// @note 右侧省略时读取工作区，包含 Git 未忽略的新文件。
export async function compareArchitecture(
  root: string,
  from: string,
  to?: string
): Promise<Comparison> {
  const left = await revision(root, from);
  const right = to === undefined ? { name: 'WORKTREE', sha: null } : await revision(root, to);
  const changes = await fileChanges(root, left.sha, right.sha ?? undefined);
  const layout = await displayLayout(root);
  const before = await atCommit(root, left.sha, layout);
  const after =
    right.sha === left.sha
      ? before
      : right.sha
        ? await atCommit(root, right.sha, layout)
        : await workspace(root);
  const pair = { left, right, changes, before, after };
  if (!right.sha)
    return {
      ...pair,
      base: left.sha,
      leftOnlyCommits: null,
      rightOnlyCommits: null,
      leftChanges: [],
      rightChanges: changedPaths(changes)
    };
  const bases = await git(root, ['merge-base', '--all', left.sha, right.sha])
    .then((buf) => buf.toString().trim().split('\n'))
    .catch(() => []);
  const base = bases.length === 1 && HASH.test(bases[0]!) ? bases[0]! : null;
  const counts = (
    await git(root, ['rev-list', '--left-right', '--count', left.sha + '...' + right.sha])
  )
    .toString()
    .trim()
    .split(/\s+/)
    .map(Number);
  // Keep both names when one side moves a file the other side edited in place.
  const changed = async (sha: string) =>
    base ? changedPaths(await fileChanges(root, base, sha)) : null;
  return {
    ...pair,
    base,
    leftOnlyCommits: counts[0]!,
    rightOnlyCommits: counts[1]!,
    leftChanges: await changed(left.sha),
    rightChanges: await changed(right.sha)
  };
}
