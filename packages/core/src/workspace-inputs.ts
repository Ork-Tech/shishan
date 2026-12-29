import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import type { Diagnostic } from '@shishan/protocol';
import { moduleId, validProjectPath } from '@shishan/protocol/architecture';
import { ARCHITECTURE_FILE } from './architecture.js';
import { CONFIG_FILE, MAX_SOURCE_BYTES, discoverSourcePaths, parseConfig, sourcePathFilter } from './config.js';

const filters = [CONFIG_FILE, '.gitignore'];
export const MAX_GRAPH_BYTES = 24 * 1024 * 1024;
export const MAX_GRAPH_FILES = 3000;

export function isWorkspaceInput(path: string) {
  return filters.includes(path) || path === ARCHITECTURE_FILE || posix.basename(path) === 'package.json';
}

export function metadataPaths(paths: string[]) {
  return [...new Set([ARCHITECTURE_FILE,
    ...paths.map((file) => posix.join(moduleId(file), 'package.json'))])];
}

// For reusing bytes within this process only. The public identity is always the content hash.
export function fileStamp(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function inspect(root: string, path: string) {
  const absolute = resolve(root, path);
  try {
    const stat = await lstat(absolute, { bigint: true });
    if (!stat.isFile() || (await realpath(absolute)) !== absolute) return { stamp: 'unsupported' };
    return { stamp: fileStamp(stat), size: Number(stat.size) };
  } catch (error) {
    return { stamp: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
}

interface Input {
  stamp: string;
  key: string;
  text?: string;
  size?: number;
  problem?: string;
}

async function readInput(root: string, path: string, previous?: Input, available = MAX_SOURCE_BYTES): Promise<Input> {
  const { stamp, size } = await inspect(root, path);
  const unavailable = (problem: string) => ({ stamp, key: problem, problem });
  if (stamp === 'missing') return { stamp, key: stamp };
  if (size === undefined) return unavailable(stamp);
  if (size > MAX_SOURCE_BYTES) return unavailable('too large');
  if (size > available || available <= 0) return unavailable('budget exceeded');
  if (previous?.stamp === stamp && previous.size === size) return previous;
  try {
    const bytes = await readFile(resolve(root, path));
    if (bytes.length !== size || (await inspect(root, path)).stamp !== stamp)
      return { ...unavailable('changed while reading'), stamp: 'retry' };
    const key = createHash('sha256').update(bytes).digest('hex');
    if (!isUtf8(bytes) || bytes.includes(0)) return { stamp, key, size, problem: 'invalid text' };
    const text = bytes.toString('utf8');
    if (path !== '.gitignore') {
      try {
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
      } catch {
        return { stamp, key, size, problem: 'invalid JSON object' };
      }
    }
    return { stamp, key, size, text };
  } catch {
    return { ...unavailable('unreadable'), stamp: 'retry' };
  }
}

function issue(path: string, problem: string): Diagnostic {
  return {
    path, code: 'SHISHAN004', severity: 'warning',
    message: 'Could not use ' + path + ' (' + problem + ').',
    suggestion: filters.includes(path)
      ? 'The last valid file selection is active. Fix or remove the filter file.'
      : 'Using the source layout without this metadata. Check the file and save again.'
  };
}

// Owned by one live index. Never read metadata independently while rendering its graph.
export class WorkspaceInputs {
  readonly #root: string;
  #filters = new Map<string, Input>();
  #metadata = new Map<string, Input>();
  #filterIssue?: Diagnostic;
  config = parseConfig();
  accepts = sourcePathFilter(this.config);

  constructor(canonicalRoot: string) {
    this.#root = canonicalRoot;
  }

  async pending() {
    const paths: string[] = [];
    for (const [path, input] of [...this.#filters, ...this.#metadata]) {
      if ((await inspect(this.#root, path)).stamp !== input.stamp) paths.push(path);
    }
    return paths;
  }

  async refreshFilters(initial = false): Promise<{ paths?: string[] } | undefined> {
    const next = new Map<string, Input>();
    for (const path of filters) next.set(path, await readInput(this.#root, path, this.#filters.get(path)));
    const changed = filters.some((path) => next.get(path)!.key !== this.#filters.get(path)?.key);
    this.#filters = next;
    if (!changed) return;
    const problem = [...next].find(([, value]) => value.problem);
    try {
      if (problem) throw Error(problem[1].problem);
      const config = parseConfig(next.get(CONFIG_FILE)?.text);
      const accepts = sourcePathFilter(config, next.get('.gitignore')?.text);
      // A pattern can fail in discovery even when it is legal JSON. Publish only
      // after both the matcher and the actual directory walk accept the new scope.
      const paths = initial ? undefined : await discoverSourcePaths(this.#root, config, accepts);
      this.config = config;
      this.accepts = accepts;
      this.#filterIssue = undefined;
      return { paths };
    } catch (error) {
      const path = problem?.[0] ?? CONFIG_FILE;
      this.#filterIssue = issue(path, (error as Error).message);
      if (initial) throw Error(this.#filterIssue.message);
    }
    return {};
  }

  async refreshMetadata(sources: Iterable<string>) {
    const paths = [...sources].filter(validProjectPath).sort((a, b) => a.localeCompare(b));
    const next = new Map<string, Input>();
    let available = MAX_GRAPH_BYTES;
    let count = 0;
    for (const path of metadataPaths(paths)) {
      if (count >= MAX_GRAPH_FILES || available <= 0) break;
      const value = await readInput(this.#root, path, this.#metadata.get(path), available);
      next.set(path, value);
      if (value.size !== undefined) {
        available -= value.size;
        count++;
      }
    }
    const changed = [...new Set([...next.keys(), ...this.#metadata.keys()])].some((path) =>
      (next.get(path)?.key ?? 'missing') !== (this.#metadata.get(path)?.key ?? 'missing'));
    this.#metadata = next;
    return changed;
  }

  metadata() {
    const contents = new Map<string, string>();
    let size = 0;
    let count = 0;
    for (const [path, value] of this.#metadata) {
      if (value.text !== undefined) contents.set(path, value.text);
      if (value.size !== undefined) {
        size += value.size;
        count++;
      }
    }
    return { contents, size, count };
  }

  diagnostics() {
    const result = this.#filterIssue ? [this.#filterIssue] : [];
    for (const [path, input] of this.#metadata)
      if (input.problem) result.push(issue(path, input.problem));
    return result;
  }
}
