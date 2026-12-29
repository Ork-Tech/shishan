import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { onTestFinished } from 'vitest';

// Only synthetic, per-test fixtures. Never accept an existing checkout to clean.
export async function fixtureDirectory(prefix) {
  if (dirname(prefix) !== tmpdir()) throw Error('Expected a direct fixture under TMPDIR');
  const path = await mkdtemp(prefix);
  const original = await lstat(path, { bigint: true });
  const canonical = await realpath(path);
  onTestFinished(async ({ task }) => {
    if (task.result?.state !== 'pass') return;
    const current = await lstat(path, { bigint: true });
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino ||
        current.birthtimeNs !== original.birthtimeNs ||
        await realpath(path) !== canonical) throw Error('Fixture directory replaced: ' + path);
    // rm unlinks synthetic symlinks inside the fixture without following them.
    await rm(path, { recursive: true });
  });
  return path;
}
