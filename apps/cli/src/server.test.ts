import { createHash } from 'node:crypto';
import {
  mkdir,
  stat,
  symlink,
  utimes,
  unlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fixtureDirectory } from '../../../scripts/fixture-directory.mjs';
import { MAX_SOURCE_BYTES, PROJECT_NARRATIVE_FILE } from '@shishan/core';
import { validateProtocolPayload, type ProjectPatch, type ProjectSnapshot } from '@shishan/protocol';
import type { WorkspaceArchitecture } from '@shishan/protocol/architecture';
import { describeWorkspace } from './architecture.js';
import { createShiShanServer } from './server.js';

const source = [
  '// @shishan function greet',
  '// @summary Return a greeting',
  'export function greet() {',
  '  return "hello";',
  '}',
  ''
].join('\n');

function projectManifest(summary: string): string {
  return JSON.stringify({
    schemaVersion: 'shishan/project-v1',
    title: 'Greeting lifecycle',
    summary,
    entryFlow: 'greeting',
    flows: [
      {
        id: 'greeting',
        title: 'Greeting lifecycle',
        summary: 'Follow the greeting path.',
        nodes: [
          {
            id: 'greet-user',
            kind: 'entry',
            label: 'Greet user',
            summary: 'Return a greeting.',
            source: { path: 'greet.ts', symbol: 'greet' }
          }
        ],
        edges: []
      }
    ]
  });
}

describe('ShiShan server', () => {
  it('publishes package, layout and filter changes to existing and new readers without source edits', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-inputs-'));
    const save = (path: string, text: string | Buffer) => writeFile(join(root, path), text);
    const pkg = 'core/package.json';
    const layout = '.shishan/architecture.json';
    const config = '.shishanrc.json';
    const ignore = '.gitignore';
    const target = 'core/library.ts';
    const label = (name: string) => JSON.stringify({ modules: { core: { name } } });
    const original = '{"name":"original"}';
    for (const path of ['app', 'core']) await mkdir(join(root, path));
    await save('app/main.ts', 'import "original";');
    await save(target, 'export function previous() { return 1; }');
    const server = await createShiShanServer({ root, watch: true, port: 0, freshnessBase: false });
    const stop = new AbortController();
    try {
      const url = await server.start();
      const get = async (path: string) => {
        const res = await fetch(url + '/api/' + path);
        expect(res.status, path).toBe(200);
        return res.json();
      };
      const stream = await fetch(url + '/api/events', {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(13_000)])
      });
      const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      async function receive(name: string) {
        while (!buffer.includes('\n\n')) {
          const next = await reader.read();
          if (next.done) throw Error('Missing ' + name);
          buffer += next.value;
        }
        const end = buffer.indexOf('\n\n');
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        expect(event.split('\n')[0]).toBe('event: ' + name);
        return JSON.parse(event.split('\ndata: ')[1]!);
      }
      let version = await receive('ready');
      const first = await get('architecture') as WorkspaceArchitecture;
      expect(first.version).toEqual(version);
      const files = new Map(Object.entries(first.graph.contentHashes!));
      const sourceUrl = url + '/api/source?path=' + target + '&version=' + files.get(target);
      const assertCurrent = async (problem?: string) => {
        const snapshot = await get('project') as ProjectSnapshot;
        const directory = await get('architecture') as WorkspaceArchitecture;
        expect(snapshot).toMatchObject(version);
        expect(directory.version).toEqual(version);
        expect(snapshot.projectDiagnostics.map((d) => [d.code, d.path]))
          .toEqual(problem ? [['SHISHAN004', problem]] : []);
        expect(Object.fromEntries(snapshot.files.map((f) => [f.path, f.contentHash])))
          .toEqual(Object.fromEntries(files));
        expect(directory.graph.contentHashes).toEqual(Object.fromEntries(files));
        // Also compare a cold read, unless invalid controls require the previous valid scope.
        if (problem !== config && problem !== ignore)
          expect(directory.graph).toEqual(JSON.parse(JSON.stringify((await describeWorkspace(root)).graph)));
        return directory.graph;
      };
      async function change(path: string, text?: string | Buffer, problem?: string) {
        if (text === undefined) await unlink(join(root, path));
        else await save(path, text);
        // Receive the actual watcher event before any HTTP read can reconcile the input.
        const patch = await receive('patch') as ProjectPatch;
        expect(validateProtocolPayload(patch).valid).toBe(true);
        expect(patch).toMatchObject({
          sessionId: version.sessionId,
          baseGeneration: version.generation,
          generation: version.generation + 1
        });
        expect(patch.metrics.lastUpdate.requestedPaths).toContain(path);
        for (const name of patch.removedFiles) files.delete(name);
        for (const file of patch.upsertFiles) files.set(file.path, file.contentHash);
        version = { sessionId: patch.sessionId, generation: patch.generation };
        return assertCurrent(problem);
      }

      expect(first.graph.dependencies).toEqual([]);
      expect((await change(pkg, original)).dependencies[0]?.to).toBe('core');
      expect((await change(pkg, '{"name":"renamed!"}')).dependencies).toEqual([]);
      expect((await change(pkg, '{', pkg)).modules[1]?.packageName).toBeUndefined();
      expect((await change(pkg, original)).dependencies).toHaveLength(1);
      expect((await change(pkg)).dependencies).toEqual([]);
      await mkdir(join(root, '.shishan'));
      expect((await change(layout, label('一'))).modules[1]?.name).toBe('一');
      expect((await change(layout, label('二'))).modules[1]?.name).toBe('二');
      expect((await change(layout, '{', layout)).modules[1]?.name).toBe('core');
      expect((await change(layout, label('恢复'))).modules[1]?.name).toBe('恢复');
      expect((await change(layout)).modules[1]?.name).toBe('core');
      expect(server.index.metrics().totalParseOperations).toBe(2);

      await change(ignore, 'core/\n');
      expect(files.has(target)).toBe(false);
      expect((await fetch(sourceUrl)).status).toBe(403);
      await change(ignore, Buffer.from([0xff]), ignore);
      expect(files.has(target)).toBe(false);
      await change(ignore, 'app/\n');
      expect([...files.keys()]).toEqual([target]);
      await change(ignore);
      expect(files.size).toBe(2);
      await change(config, '{"include":["app/**"]}');
      expect(files.has(target)).toBe(false);
      await change(config, '{', config);
      expect(files.has(target)).toBe(false);
      await change(config, JSON.stringify({ include: ['**/' + 'a'.repeat(65540)] }), config);
      expect(files.has(target)).toBe(false);
      await change(config, '{"exclude":["app/**"]}');
      expect([...files.keys()]).toEqual([target]);
      await change(config);
      expect(files.size).toBe(2);
      expect((await fetch(sourceUrl)).status).toBe(200);

      // A burst may produce one or several patches. Each observed generation must follow its base.
      await save(pkg, '{"name":"unused"}');
      await save(layout, label('中间'));
      await save(pkg, original);
      await save(layout, label('最终'));
      await vi.waitFor(async () => {
        const graph = (await get('architecture') as WorkspaceArchitecture).graph;
        expect(graph.modules[1]?.name).toBe('最终');
        expect(graph.dependencies[0]?.to).toBe('core');
      });
      const latest = server.index.version();
      while (version.generation < latest.generation) {
        const patch = await receive('patch');
        expect(patch).toMatchObject({ sessionId: version.sessionId,
          baseGeneration: version.generation, generation: version.generation + 1 });
        version = { sessionId: patch.sessionId, generation: patch.generation };
      }
      expect(await assertCurrent()).toEqual((await get('architecture') as WorkspaceArchitecture).graph);
      expect((await server.update([layout, pkg])).generation).toEqual(version.generation);
    } finally {
      stop.abort();
      await server.close();
    }
  });

  it('keeps one generation for concurrent readers and rejects drift before manual updates', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-drift-'));
    const name = 'demo.ts';
    const file = join(root, name);
    const old = 'export function previous() { return 1; }';
    await writeFile(file, old);
    const server = await createShiShanServer({ root, watch: false, freshnessBase: false });
    try {
      const graph = () => server.app.inject('/api/architecture');
      const first = (await graph()).json();
      await writeFile(join(root, 'package.json'), '{"name":"renamed"}');
      const current = await Promise.all(Array.from({ length: 5 }, graph));
      for (const response of current) {
        expect(response.json().version).toEqual({ ...first.version, generation: first.version.generation + 1 });
        expect(response.json().graph.modules[0].packageName).toBe('renamed');
        expect(response.json()).toEqual(current[0]!.json());
      }
      const stamp = await stat(file);
      await writeFile(file, old.replace('1', '2'));
      await utimes(file, stamp.atime, stamp.mtime);
      expect((await graph()).statusCode).toBe(409);
      await server.update([name]);
      const changed = (await graph()).json();
      expect(changed.graph.contentHashes[name]).not.toBe(first.graph.contentHashes[name]);
      await writeFile(file, Buffer.from([0xff]));
      expect((await graph()).statusCode).toBe(409);
      await server.update([name]);
      expect((await graph()).json().graph.scan.gaps).toContainEqual({ path: name, reason: 'binary' });
    } finally {
      await server.close();
    }
  });

  it('rejects stale source bytes before the watcher catches up and links the new outline to the index', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-source-version-'));
    const name = '移动 文件.ts';
    const path = join(root, name);
    const old = 'export function previous() { return "原版🌿"; }\r\n';
    const changed = 'export function unrelated() { return 4; }\r\n' + old;
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    await writeFile(path, old);
    const server = await createShiShanServer({ root, watch: false, freshnessBase: false });
    try {
      const graph = () => server.app.inject('/api/architecture');
      const read = (version: string) => server.app.inject('/api/source?path=' + encodeURIComponent(name) + '&version=' + version);
      const initial = (await graph()).json();
      expect(initial.version).toEqual(server.index.version());
      expect(initial.graph.contentHashes[name]).toBe(hash(old));
      expect(initial.graph.outlines[name][0].line).toBe(1);
      expect((await read('bad-version')).statusCode).toBe(400);
      expect((await read(hash(old))).body).toBe(old);
      await writeFile(path, changed);
      const stale = await read(hash(old));
      expect(stale.statusCode).toBe(409);
      expect(stale.body).not.toContain('unrelated');
      expect((await read(hash(changed))).statusCode).toBe(409);
      expect((await graph()).statusCode).toBe(409);
      const patch = await server.update([name]);
      expect(patch.upsertFiles[0]?.contentHash).toBe(hash(changed));
      const current = (await graph()).json();
      expect(current.version).toEqual(server.index.version());
      expect(current.graph.contentHashes[name]).toBe(hash(changed));
      const fn = current.graph.outlines[name][1];
      expect(fn).toMatchObject({ name: 'previous', line: 2, endLine: 2 });
      expect(server.index.file(name)?.symbols[1]?.source.start.line).toBe(fn.line - 1);
      const selected = await read(hash(changed));
      expect(selected.headers['x-shishan-content-hash']).toBe(hash(changed));
      expect(selected.headers['cache-control']).toBe('no-store');
      expect(selected.body).toBe(changed);
      expect((await read(hash(old))).statusCode).toBe(409);
      await writeFile(path, 'export function unrelated() { return 4; }');
      await server.update([name]);
      expect((await read(hash(changed))).statusCode).toBe(409);
      expect((await graph()).json().graph.outlines[name].map((f: {name:string}) => f.name)).toEqual(['unrelated']);
      await writeFile(path, 'x'.repeat(MAX_SOURCE_BYTES + 1));
      expect((await read(hash(changed))).statusCode).toBe(413);
      await unlink(path);
      expect((await graph()).statusCode).toBe(409);
      await server.update([name]);
      expect((await graph()).json().graph.modules).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('announces the snapshot session on the live stream and sends each patch with its base', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-live-'));
    await writeFile(join(root, 'greet.ts'), source);
    const server = await createShiShanServer({ root, watch: false, port: 0, freshnessBase: false });
    try {
      const url = await server.start();
      const project = await fetch(url + '/api/project');
      const { sessionId, generation } = await project.json() as { sessionId: string; generation: number };
      expect(project.headers.get('cache-control')).toBe('no-store');
      expect(sessionId).toBeTruthy();
      const events = await fetch(url + '/api/events', { signal: AbortSignal.timeout(5000) });
      const reader = events.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      async function receive(type: string) {
        while (!buffer.includes('\n\n')) {
          const chunk = await reader.read();
          if (chunk.done) throw Error('Missing SSE event ' + type);
          buffer += decoder.decode(chunk.value, { stream: true });
        }
        const end = buffer.indexOf('\n\n');
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        expect(message.split('\n')[0]).toBe('event: ' + type);
        return JSON.parse(message.split('\ndata: ')[1]!);
      }
      expect(await receive('ready')).toEqual({ sessionId, generation });
      await writeFile(join(root, 'greet.ts'), source.replace('hello', 'changed'));
      const patch = await server.update(['greet.ts']);
      expect(await receive('patch')).toMatchObject({
        sessionId, generation: generation + 1, baseGeneration: generation,
        upsertFiles: [{ path: 'greet.ts', contentHash: patch.upsertFiles[0]!.contentHash }]
      });
      await reader.cancel();
    } finally {
      await server.close();
    }
  });

  it('serves a schema-valid snapshot and protected source endpoint', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-server-'));
    await writeFile(join(root, 'greet.ts'), source);
    const server = await createShiShanServer({
      root,
      watch: false
    });

    const project = await server.app.inject({
      method: 'GET',
      url: '/api/project'
    });
    expect(project.statusCode).toBe(200);
    expect(validateProtocolPayload(project.json())).toMatchObject({
      valid: true
    });
    expect(project.headers['content-security-policy']).toContain(
      "default-src 'self'"
    );

    const sourceResponse = await server.app.inject({
      method: 'GET',
      url: '/api/source?path=greet.ts'
    });
    expect(sourceResponse.statusCode).toBe(200);
    expect(sourceResponse.body).toContain('Return a greeting');

    const traversal = await server.app.inject({
      method: 'GET',
      url: '/api/source?path=../../etc/passwd'
    });
    expect(traversal.statusCode).toBe(403);

    const hostileHost = await server.app.inject({
      method: 'GET',
      url: '/api/project',
      headers: { host: 'attacker.example' }
    });
    expect(hostileHost.statusCode).toBe(403);

    const hostileOrigin = await server.app.inject({
      method: 'GET',
      url: '/api/project',
      headers: { origin: 'https://attacker.example' }
    });
    expect(hostileOrigin.statusCode).toBe(403);
    await server.close();
  });

  it('returns only changed files in update patches', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-server-patch-'));
    await writeFile(join(root, 'a.ts'), source);
    await writeFile(join(root, 'b.ts'), source.replaceAll('greet', 'welcome'));
    const server = await createShiShanServer({
      root,
      watch: false
    });

    await writeFile(join(root, 'a.ts'), source.replace('hello', 'hi'));
    const patch = await server.update(['a.ts']);
    expect(patch.upsertFiles.map((file) => file.path)).toEqual(['a.ts']);
    expect(JSON.stringify(patch)).not.toContain('"path":"b.ts"');
    expect(patch.metrics.lastUpdate.reusedFileCount).toBe(1);
    await server.close();
  });

  it('watches and publishes project-level narrative changes without source edits', async () => {
    const root = await fixtureDirectory(join(tmpdir(), 'shishan-server-project-'));
    await writeFile(join(root, 'greet.ts'), source);
    await mkdir(join(root, '.shishan'));
    const server = await createShiShanServer({ root, watch: true });
    await writeFile(
      join(root, PROJECT_NARRATIVE_FILE),
      projectManifest('Explain how greetings are returned.')
    );

    await vi.waitFor(
      () => {
        expect(server.index.snapshot().projectNarrative?.entryFlow).toBe(
          'greeting'
        );
      },
      { timeout: 3_000, interval: 50 }
    );
    expect(server.index.snapshot().projectDiagnostics).toEqual([]);
    await server.close();
  });

  it.runIf(process.platform !== 'win32')(
    'rejects a source file replaced by an external symbolic link',
    async () => {
      const root = await fixtureDirectory(join(tmpdir(), 'shishan-server-link-'));
      const outside = await fixtureDirectory(join(tmpdir(), 'shishan-outside-'));
      const indexedPath = join(root, 'greet.ts');
      const outsidePath = join(outside, 'secret.ts');
      await writeFile(indexedPath, source);
      await writeFile(outsidePath, 'export const secret = "not-readable";\n');
      const server = await createShiShanServer({
        root,
        watch: false
      });

      await unlink(indexedPath);
      await symlink(outsidePath, indexedPath);
      const response = await server.app.inject({
        method: 'GET',
        url: '/api/source?path=greet.ts'
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        error: 'Symbolic-link sources are not allowed.'
      });
      await server.close();
    }
  );
});
