import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Parser from 'tree-sitter';
import { describe, expect, it, vi } from 'vitest';
import { dependencyReviews } from '@shishan/protocol/architecture';
import { ARCHITECTURE_FILE, buildArchitecture, extractArchitecture } from './architecture.js';
import { ParserEngine } from './parser-engine.js';
import { ProjectIndex } from './project-index.js';

describe('architecture scan evidence', () => {
  it('keeps missing input, read limits, binary data and partial trees out of the graph', () => {
    const files = new Map([
      ['app/binary.ts', '\0'],
      ['app/partial.ts', 'import "../core/api.js"; function broken('],
      ['core/api.ts', 'export const value = 1;']
    ]);
    const graph = buildArchitecture(
      [...files.keys(), 'app/absent.ts', 'app/large.ts', 'app/last.ts'],
      files,
      undefined,
      new Map([
        ['app/link.ts', 'missing'],
        ['app/large.ts', 'too-large'],
        ['app/last.ts', 'budget']
      ])
    );
    expect(graph.dependencies).toEqual([]);
    expect(Object.keys(graph.outlines!)).toEqual(['core/api.ts']);
    expect(Object.keys(graph.contentHashes!)).toEqual(['app/partial.ts', 'core/api.ts']);
    expect(graph.scan?.complete).toBe(false);
    const gaps = [
      { path: 'app/link.ts', reason: 'missing' },
      { path: 'app/binary.ts', reason: 'binary' },
      { path: 'app/partial.ts', reason: 'syntax-error' },
      { path: 'app/absent.ts', reason: 'unreadable' },
      { path: 'app/large.ts', reason: 'too-large' },
      { path: 'app/last.ts', reason: 'budget' }
    ];
    expect(graph.scan?.gaps).toEqual(gaps);
    expect(graph.skipped).toEqual(gaps.map((gap) => gap.path));
  });

  it('localizes unresolved file imports without hiding functions or intact edges', () => {
    const files = new Map([
      ['app/load.ts', 'import "../core/api.js"; import "../ok/b.js"; export function load() {}'],
      ['app/load.cpp', '#include <vector>\n#include "../core/api.h"\n'],
      ['app/load.py', 'from core.api import load'],
      ['app/dynamic.js', 'export function read(path) { return import(path); }'],
      ['ok/b.ts', 'export const b = 1;']
    ]);
    const graph = buildArchitecture([...files.keys()], files);
    expect(graph.skipped).toEqual([]);
    expect(graph.outlines?.['app/load.ts']).toMatchObject([{ name: 'load' }]);
    expect(graph.dependencies).toEqual([{ from: 'app', to: 'ok', evidence: ['app/load.ts'] }]);
    expect(graph.scan?.gaps).toEqual([
      { path: 'app/load.ts', reason: 'unresolved', to: 'core' },
      { path: 'app/load.cpp', reason: 'unresolved', to: 'core' },
      { path: 'app/load.py', reason: 'unresolved', to: 'core' },
      { path: 'app/dynamic.js', reason: 'unresolved' }
    ]);
  });

  it('records package names for comparison without counting external imports as failures', () => {
    const paths = ['app/a.ts', 'packages/lib/api.ts'];
    const files = new Map([
      ['app/a.ts', 'import "@demo/lib/api"; import "external/foo"; import "external/bar";'],
      ['packages/lib/api.ts', 'export const value = 1;'],
      ['packages/lib/package.json', '{"name":"@demo/lib"}']
    ]);
    const graph = buildArchitecture(paths, files);
    expect(graph.modules[1]?.packageName).toBe('@demo/lib');
    expect(graph.dependencies).toEqual([
      { from: 'app', to: 'packages/lib', evidence: ['app/a.ts'] }
    ]);
    expect(graph.scan).toEqual({
      complete: true,
      gaps: [],
      unresolvedPackages: [{ path: 'app/a.ts', name: 'external' }]
    });
    files.delete('packages/lib/package.json');
    const after = buildArchitecture(paths, files);
    expect(after.scan?.unresolvedPackages).toContainEqual({ path: 'app/a.ts', name: '@demo/lib' });
    expect(dependencyReviews(graph, after)).toMatchObject([
      {
        action: 'remove',
        status: 'unknown',
        gaps: [{ path: 'app/a.ts', to: 'packages/lib', side: 'right', reason: 'unresolved' }]
      }
    ]);
  });
});

describe('workspace architecture reuse', () => {
  it('matches a fresh graph when the watcher runs first or the directory reader runs first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shishan-architecture-index-'));
    const parse = vi.spyOn(Parser.prototype, 'parse');
    try {
      const files = new Map([
        ['demo.ts', '\ufeff// 中文 🌿\r\nexport function first() { return 1; }'],
        ['component.tsx', 'export function View() { return <span />; }'],
        ['broken.js', 'function bad('],
        ['read.py', 'def read():\n    return 42\n'],
        ['api.cpp', 'int value() { return 1; }']
      ]);
      const paths = [...files.keys()];
      for (const [path, text] of files) await writeFile(join(root, path), text);
      const index = await ProjectIndex.create(root);
      const snapshot = await index.initialize();
      const read = () => index.buildArchitecture(paths, files);
      parse.mockClear();
      const first = read();
      expect(first.contentHashes?.['demo.ts']).toBe(
        createHash('sha256').update(files.get('demo.ts')!).digest('hex')
      );
      expect(first.outlines?.['demo.ts']).toMatchObject([{ name: 'first', line: 2, endLine: 2 }]);
      expect(first.scan?.gaps).toEqual([{ path: 'broken.js', reason: 'syntax-error' }]);
      expect(read()).toEqual(first);
      expect(parse).not.toHaveBeenCalled();
      expect(first).toEqual(buildArchitecture(paths, files));
      expect(parse).toHaveBeenCalledTimes(paths.length);

      files.set('demo.ts', '// moved\n\nexport function second() { return 2; }');
      await writeFile(join(root, 'demo.ts'), files.get('demo.ts')!);
      parse.mockClear();
      const patch = await index.updatePaths(['demo.ts']);
      const second = read();
      expect(second.contentHashes?.['demo.ts']).toBe(patch.upsertFiles[0]?.contentHash);
      expect(second.outlines?.['demo.ts']).toMatchObject([{ name: 'second', line: 3 }]);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(second).toEqual(buildArchitecture(paths, files));

      files.set('broken.js', 'export function fixed() {}');
      await writeFile(join(root, 'broken.js'), files.get('broken.js')!);
      parse.mockClear();
      const ahead = read();
      expect(read()).toEqual(ahead);
      expect(index.version().generation).toBe(snapshot.generation + 1);
      expect(index.file('broken.js')?.contentHash).not.toBe(ahead.contentHashes?.['broken.js']);
      const caughtUp = await index.updatePaths(['broken.js']);
      expect(caughtUp.upsertFiles).toMatchObject([
        { path: 'broken.js', contentHash: ahead.contentHashes?.['broken.js'] }
      ]);
      expect(read()).toEqual(ahead);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(ahead).toEqual(buildArchitecture(paths, files));

      await writeFile(join(root, 'broken.js'), Buffer.from([0xff, 0x61]));
      const invalid = await index.updatePaths(['broken.js']);
      expect(invalid.upsertFiles).toMatchObject([{ diagnostics: [{ code: 'SHISHAN003' }] }]);
    } finally {
      parse.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('re-resolves cached imports against new package names, eligible paths and budgets', () => {
    const engine = new ParserEngine();
    const text = 'import "@demo/lib"; import "../data/item.js"; export function load() {}';
    const paths = ['app/read.ts', 'data/item.ts', 'packages/lib/api.ts'];
    const files = new Map([
      ['app/read.ts', text],
      ['data/item.ts', 'export const item = 1;'],
      ['packages/lib/api.ts', 'export const api = 1;'],
      ['packages/lib/package.json', '{"name":"@demo/lib"}']
    ]);
    const read = () => buildArchitecture(paths, files, undefined, undefined, engine);
    const first = read();
    expect(first.dependencies).toHaveLength(2);
    first.outlines!['app/read.ts']![0]!.name = 'mutated by a consumer';
    files.set('packages/lib/package.json', '{"name":"@demo/changed"}');
    files.set(ARCHITECTURE_FILE, '{"modules":{"app":{"name":"Display name"}}}');
    paths.splice(1, 1);
    const filtered = read();
    expect(filtered).toEqual(buildArchitecture(paths, files));
    expect(filtered.modules[0]?.name).toBe('Display name');
    expect(filtered.dependencies).toEqual([]);
    expect(filtered.scan?.gaps).toEqual([{ path: 'app/read.ts', reason: 'unresolved', to: 'data' }]);
    expect(filtered.scan?.unresolvedPackages).toEqual([{ path: 'app/read.ts', name: '@demo/lib' }]);

    files.delete('app/read.ts');
    const gaps = new Map([['app/read.ts', 'budget' as const]]);
    const limited = buildArchitecture(paths, files, undefined, gaps, engine);
    expect(limited).toEqual(buildArchitecture(paths, files, undefined, gaps));
    expect(limited.contentHashes?.['app/read.ts']).toBeUndefined();
    expect(limited.outlines?.['app/read.ts']).toBeUndefined();
    paths[0] = 'app/nested/read.ts';
    files.set(paths[0], text);
    const moved = read();
    expect(moved).toEqual(buildArchitecture(paths, files));
    expect(moved.scan?.gaps).toEqual([]);
    expect(moved.outlines?.['app/read.ts']).toBeUndefined();
  });

  it('reuses only the last scan for the same path, language, extractor and parser instance', () => {
    const engine = new ParserEngine();
    const extract = vi.fn(extractArchitecture);
    const read = () => engine.architectureReader(extract, true);
    const text = 'function test() {}';
    read()('a.ts', 'typescript', text);
    read()('a.ts', 'typescript', text);
    expect(extract).toHaveBeenCalledTimes(1);
    read()('a.ts', 'javascript', text);
    read()('b.ts', 'javascript', text);
    read()('a.ts', 'javascript', text);
    expect(extract).toHaveBeenCalledTimes(4);
    const revised = vi.fn(extractArchitecture);
    engine.architectureReader(revised, true)('a.ts', 'javascript', text);
    new ParserEngine().architectureReader(revised, true)('a.ts', 'javascript', text);
    expect(revised).toHaveBeenCalledTimes(2);
  });
});
