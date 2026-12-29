import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  ARCHITECTURE_FILE,
  MAX_SOURCE_BYTES,
  MAX_GRAPH_BYTES,
  MAX_GRAPH_FILES as MAX_FILES,
  metadataPaths,
  buildArchitecture,
  createSourcePathFilter,
  discoverSourcePaths,
  loadConfig,
  type ProjectIndex
} from '@shishan/core';
import {
  changedPaths,
  validProjectPath,
  type Architecture,
  type Comparison,
  type FileChange,
  type Revision,
  type ScanGap,
  type WorkspaceArchitecture
} from '@shishan/protocol/architecture';

export class DirectoryChanged extends Error {}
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

function exceedsLimit(bytes: number, total: number, count: number) {
  if (bytes > MAX_SOURCE_BYTES) return 'too-large';
  if (count >= MAX_FILES || total + bytes > MAX_GRAPH_BYTES) return 'budget';
}

async function workspace(root: string, expected: string[] = [], index?: ProjectIndex): Promise<Architecture> {
  const canonical = await realpath(root);
  const live = index?.root === resolve(root) ? index : undefined;
  const paths = (live ? await live.sourcePaths() : await discoverSourcePaths(root, await loadConfig(root)))
    .filter(validProjectPath);
  const { contents, ...budget } = live?.graphMetadata() ??
    { contents: new Map<string, string>(), size: 0, count: 0 };
  const gaps = new Map<string, ScanGap['reason']>();
  const sources = new Set(paths);
  for (const path of expected) if (!sources.has(path)) gaps.set(path, 'missing');
  let { size, count } = budget;
  for (const path of live ? paths : [...metadataPaths(paths), ...paths]) {
    const skip = (reason: ScanGap['reason']) => {
      if (sources.has(path)) gaps.set(path, reason);
    };
    if (count >= MAX_FILES || size >= MAX_GRAPH_BYTES) {
      skip('budget');
      continue;
    }
    try {
      const absolute = resolve(canonical, path);
      if ((await realpath(absolute)) !== absolute) {
        if (live) throw new DirectoryChanged();
        skip('unreadable');
        continue;
      }
      const stat = await lstat(absolute, { bigint: true });
      const cached = live?.indexedSource(path, stat);
      if (live && !cached) throw new DirectoryChanged();
      const limit = exceedsLimit(Number(stat.size), size, count);
      if (!stat.isFile() || limit) {
        skip(limit ?? 'unreadable');
        continue;
      }
      if (cached) {
        if (cached.gap) skip(cached.gap);
        else if (cached.text !== undefined) contents.set(path, cached.text);
        else throw new DirectoryChanged();
        if (cached.gap !== 'unreadable') {
          size += Number(stat.size);
          count++;
        }
        continue;
      }
      const bytes = await readFile(absolute);
      const changed = exceedsLimit(bytes.length, size, count);
      size += bytes.length;
      count++;
      if (changed) skip(changed);
      else if (!isUtf8(bytes)) skip('binary');
      else contents.set(path, bytes.toString('utf8'));
    } catch (error) {
      if (error instanceof DirectoryChanged || (live && !live.file(path)?.contentHash.startsWith('analysis-failure:')))
        throw new DirectoryChanged();
      skip('unreadable');
    }
  }
  return live
    ? live.buildArchitecture(paths, contents, gaps)
    : buildArchitecture(paths, contents, undefined, gaps);
}

// @shishan function architecture-at-commit
// @summary 从指定提交批量读取普通文件，单独记录超限、无法读取和非 UTF-8 的源码。历史分析独立于工作区索引。
async function atCommit(root: string, sha: string, layout?: string): Promise<Architecture> {
  const accepts = await createSourcePathFilter(root, await loadConfig(root));
  const tree = (await git(root, ['ls-tree', '-rlz', sha, '--', '.'])).toString();
  const blobs = new Map<string, { id: string; size: number }>();
  const gaps = new Map<string, ScanGap['reason']>();
  for (const record of tree.split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/.exec(record);
    if (match && validProjectPath(match[3]))
      blobs.set(match[3], { id: match[1]!, size: Number(match[2]) });
    else if (record.startsWith('120000 ')) {
      const path = record.slice(record.indexOf('\t') + 1);
      if (validProjectPath(path) && accepts(path)) gaps.set(path, 'missing');
    }
  }
  const paths = [...blobs.keys()].filter(accepts).sort((a, b) => a.localeCompare(b));
  const queue: { id: string; path: string; size: number }[] = [];
  let total = 0;
  for (const path of [...metadataPaths(paths), ...paths]) {
    const blob = blobs.get(path);
    if (!blob) continue;
    const limit = exceedsLimit(blob.size, total, queue.length);
    if (limit) {
      if (accepts(path)) gaps.set(path, limit);
      continue;
    }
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
      const bytes = buffer.subarray(end + 1, end + 1 + size);
      if (isUtf8(bytes)) contents.set(path, bytes.toString('utf8'));
      else if (accepts(path)) gaps.set(path, 'binary');
      offset = end + 2 + size;
    }
  }
  return buildArchitecture(paths, contents, layout, gaps);
}

async function displayLayout(root: string) {
  try {
    const path = resolve(await realpath(root), ARCHITECTURE_FILE);
    if ((await realpath(path)) !== path) return;
    const stat = await lstat(path);
    if (stat.isFile() && stat.size <= MAX_SOURCE_BYTES) {
      const bytes = await readFile(path);
      if (bytes.length <= MAX_SOURCE_BYTES && isUtf8(bytes)) return bytes.toString('utf8');
    }
  } catch {
    /* Repositories without a layout use the source directories. */
  }
}

export async function describeWorkspace(root: string, index?: ProjectIndex): Promise<WorkspaceArchitecture> {
  const graph = await workspace(root, [], index);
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
// @summary 固定提交后对比文件和依赖。核对工作区时，只有 Git 记录删除或移走的旧路径才能从预期文件中排除。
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
  const deleted = new Set(
    changes.flatMap((change) =>
      change.previous ? [change.previous] : change.status === 'D' ? [change.path] : []
    )
  );
  const after =
    right.sha === left.sha
      ? before
      : right.sha
        ? await atCommit(root, right.sha, layout)
        : await workspace(
            root,
            before.modules.flatMap((m) => m.files).filter((p) => !deleted.has(p))
          );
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
