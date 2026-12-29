import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fg from 'fast-glob';
import ignore from 'ignore';
import micromatch from 'micromatch';
import {
  DEFAULT_CONFIG,
  PROTOCOL_VERSION,
  type ShiShanConfig
} from '@shishan/protocol';
import { languageForPath } from './language.js';

export const CONFIG_FILE = '.shishanrc.json';
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

function cloneDefaultConfig(): ShiShanConfig {
  return {
    protocol: PROTOCOL_VERSION,
    include: [...DEFAULT_CONFIG.include],
    exclude: [...DEFAULT_CONFIG.exclude],
    server: { ...DEFAULT_CONFIG.server }
  };
}

function patterns(input: unknown, fallback: string[]): string[] {
  if (input === undefined) return fallback;
  if (!Array.isArray(input)) throw Error('Expected a list of file patterns.');
  for (const pattern of input) {
    if (typeof pattern !== 'string' || !pattern.trim() ||
        pattern.split(/[\\/]/).includes('..') || /^(?:[A-Za-z]:|[\\/])/.test(pattern)) {
      throw Error('Expected project-relative file patterns.');
    }
    // Compile before replacing the effective filter, including in empty workspaces.
    micromatch.makeRe(pattern, { dot: true });
  }
  return input;
}

export function parseConfig(text?: string): ShiShanConfig {
  const fallback = cloneDefaultConfig();
  if (text === undefined) return fallback;
  const raw = JSON.parse(text) as Partial<ShiShanConfig>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected a JSON object.');
  return {
    protocol: PROTOCOL_VERSION,
    include: patterns(raw.include, fallback.include),
    exclude: patterns(raw.exclude, fallback.exclude),
    server: {
      host:
        typeof raw.server?.host === 'string'
          ? raw.server.host
          : fallback.server.host,
      port:
        Number.isInteger(raw.server?.port) &&
        Number(raw.server?.port) > 0 &&
        Number(raw.server?.port) < 65_536
          ? Number(raw.server?.port)
          : fallback.server.port
    }
  };
}

export async function loadConfig(root: string): Promise<ShiShanConfig> {
  try {
    return parseConfig(await readFile(join(root, CONFIG_FILE), 'utf8'));
  } catch (error) {
    const code =
      typeof error === 'object' && error && 'code' in error
        ? String(error.code)
        : '';
    if (code === 'ENOENT') {
      return cloneDefaultConfig();
    }
    throw new Error(
      'Could not read ' +
        CONFIG_FILE +
        ': ' +
        (error instanceof Error ? error.message : String(error))
    );
  }
}

export async function discoverSourcePaths(
  root: string,
  config: ShiShanConfig,
  filter?: (path: string) => boolean
): Promise<string[]> {
  const paths = await fg(config.include, {
    cwd: root,
    dot: true,
    onlyFiles: true,
    unique: true,
    followSymbolicLinks: false,
    ignore: config.exclude
  });

  const accepts = filter ?? await createSourcePathFilter(root, config);
  return paths
    .filter(accepts)
    .sort((left, right) => left.localeCompare(right));
}

export function isSupportedSourcePath(path: string): boolean {
  if (!languageForPath(path) || path.endsWith('.d.ts')) {
    return false;
  }
  const parts = path.replaceAll('\\', '/').split('/');
  return !parts.some((part) =>
    ['.git', 'node_modules', 'dist', 'build', '.shishan'].includes(part)
  );
}

export async function createSourcePathFilter(
  root: string,
  config: ShiShanConfig
): Promise<(path: string) => boolean> {
  let text: string | undefined;
  try {
    text = await readFile(join(root, '.gitignore'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return sourcePathFilter(config, text);
}

export function sourcePathFilter(config: ShiShanConfig, text?: string) {
  const gitignore = text === undefined ? undefined : ignore().add(text);
  return (path: string): boolean => {
    const normalized = path.replaceAll('\\', '/');
    return (
      isSupportedSourcePath(normalized) &&
      micromatch.isMatch(normalized, config.include, { dot: true }) &&
      !micromatch.isMatch(normalized, config.exclude, { dot: true }) &&
      !gitignore?.ignores(normalized)
    );
  };
}

export function defaultConfigJson(): string {
  return JSON.stringify(cloneDefaultConfig(), null, 2) + '\n';
}
