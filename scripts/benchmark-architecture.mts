import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Parser from 'tree-sitter';
import type { WorkspaceArchitecture } from '@shishan/protocol/architecture';
import { describeWorkspace } from '../apps/cli/dist/architecture.js';
import { createShiShanServer } from '../apps/cli/dist/server.js';
import { checkArchitectureBudget } from './test-evidence.mts';

function emptyReads() {
  return { sourceReads: 0, sourceBytes: 0, metadataReads: 0, metadataBytes: 0 };
}

// Count successful readFile calls in this fixture, including duplicate reads.
// Stat calls, missing optional config files and OS disk traffic are separate.
function observeReads(root: string) {
  const original = fs.readFile;
  let reads = emptyReads();
  fs.readFile = new Proxy(original, {
    async apply(method, receiver, args) {
      const data = await Reflect.apply(method, receiver, args);
      const [file] = args;
      const path = file instanceof URL ? fileURLToPath(file) : String(file);
      if (resolve(path).startsWith(root + sep)) {
        if (path.endsWith('.ts')) {
          reads.sourceReads++;
          reads.sourceBytes += Buffer.byteLength(data);
        } else {
          reads.metadataReads++;
          reads.metadataBytes += Buffer.byteLength(data);
        }
      }
      return data;
    }
  });
  // The CLI and Core already imported readFile by name.
  syncBuiltinESMExports();
  return {
    take() {
      const result = reads;
      reads = emptyReads();
      return result;
    },
    restore() {
      fs.readFile = original;
      syncBuiltinESMExports();
    }
  };
}

type Reads = ReturnType<typeof emptyReads>;

// @shishan function measure-architecture
// @summary 分开统计索引、真实 HTTP 请求和独立全量重建的解析与文件读取。逐次核对完整架构，再开启 Git 复验转发链上的单文件更新和旧目标诊断清理。
export async function measureArchitecture(run: string) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'shishan-architecture-'));
  const target = 'core/value.ts';
  const moved = 'core/moved.ts';
  const save = (path: string, text: string) => writeFile(join(root, path), text);
  const original = Parser.prototype.parse;
  const reads = observeReads(root);
  let parses = 0;
  const count = () => {
    const result = parses;
    parses = 0;
    return result;
  };
  let server: Awaited<ReturnType<typeof createShiShanServer>> | undefined;
  try {
    for (const folder of ['app', 'core']) await mkdir(join(root, folder));
    await save('core/package.json', '{"name":"example-core"}');
    await save(target, 'export function previous() { return 1; }');
    await save('app/main.ts', 'import "example-core";\nimport "../core/value.js";');
    for (let i = 2; i < 250; i++)
      await save('app/m' + i + '.ts', 'export function f' + i + '() { return ' + i + '; }');

    // Observe the parser itself. Index counters alone cannot see independent graph parses.
    Parser.prototype.parse = function (...args) {
      parses++;
      return original.apply(this, args);
    };
    server = await createShiShanServer({ root, port: 0, watch: false, freshnessBase: false });
    let url = await server.start();
    const initial = count();
    const requests: {
      stage: string;
      generation: number;
      live: number;
      rebuilt: number;
      io: { index: Reads; live: Reads; rebuilt: Reads };
    }[] = [];
    async function compare(stage: string, log = requests) {
      const index = reads.take();
      const response = await fetch(url + '/api/architecture', {
        signal: AbortSignal.timeout(15000)
      });
      assert.equal(response.status, 200, stage);
      const actual = (await response.json()) as WorkspaceArchitecture;
      const live = count();
      const liveReads = reads.take();
      assert.deepEqual(actual.version, server!.index.version());
      const complete = await describeWorkspace(root);
      const rebuilt = count();
      const io = { index, live: liveReads, rebuilt: reads.take() };
      // Compare the full wire representation, including gaps, positions, packages and edges.
      assert.deepEqual(actual.graph, JSON.parse(JSON.stringify(complete.graph)), stage);
      log.push({ stage, generation: actual.version.generation, live, rebuilt, io });
      return actual.graph;
    }
    const first = await compare('first');
    assert.equal(first.dependencies[0]?.to, 'core');
    await compare('repeat');
    await save(
      target,
      'export function unrelated() { return 4; }\nexport function previous() { return 3; }\nexport const run = "' +
        run +
        '";'
    );
    await server.update([target]);
    const update = count();
    const changed = await compare('edited');
    assert.equal(changed.outlines?.[target]?.find((fn) => fn.name === 'previous')?.line, 2);
    const hash = changed.contentHashes?.[target];
    await rename(join(root, target), join(root, moved));
    await server.update([target, moved]);
    const renameParses = count();
    const movedGraph = await compare('renamed');
    assert.equal(movedGraph.contentHashes?.[moved], hash);
    assert.equal(movedGraph.outlines?.[target], undefined);
    const previous = server.index.version();
    await save('core/package.json', '{"name":"renamed-core"}');
    const config = await compare('metadata');
    // No watcher or manual update: this request must discover the package rename.
    assert.deepEqual(server.index.version(), { ...previous, generation: previous.generation + 1 });
    assert.equal(config.dependencies.length, 0);
    assert(config.scan?.gaps.some((g) => g.path === 'app/main.ts' && g.reason === 'unresolved'));
    await save(moved, 'export function broken(');
    await server.update([moved]);
    const brokenParses = count();
    const invalid = await compare('invalid');
    assert(invalid.scan?.gaps.some((g) => g.path === moved && g.reason === 'syntax-error'));
    // Preserve all six no-Git controls. Start a separate Git session over the
    // same 250 slots and measure the pinned baseline parse separately from live edits.
    await server.close();
    server = undefined;
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args
    ], { cwd: root, encoding: 'utf8' });
    const origin = 'app/m2.ts';
    const relay = 'app/m3.ts';
    const left = 'app/m4.ts';
    const right = 'app/m5.ts';
    const route = (n: number) => 'export { configuration } from "./m' + n + '.js";';
    const implementation = (n: number, summary: number) =>
      '// @shishan function configuration\n// @summary Return ' + summary +
      '\nexport function configuration() { return ' + n + '; }';
    await save(moved, 'export const run = "' + run + '";');
    await save(origin, implementation(1, 1));
    git('init', '-q');
    git('add', '-A');
    git('rm', '-q', '--cached', relay, left, right);
    git('commit', '-qm', 'original function');
    await save(origin, route(3));
    await save(relay, route(4));
    await save(left, implementation(2, 1));
    await save(right, implementation(3, 1));
    git('add', '-A');
    assert.deepEqual(git('diff', '--name-status', '-z', '--find-renames', 'HEAD').split('\0'),
      ['M', origin, 'A', relay, 'A', left, 'A', right, '']);
    server = await createShiShanServer({
      root, port: 0, watch: false, freshnessBase: 'HEAD', freshnessRequired: true
    });
    url = await server.start();
    const chain: (typeof requests[number] & {
      parses: number; warnings: string[]; marker: string | undefined;
    })[] = [];
    const step = async (stage: string, path?: string, text?: string) => {
      if (path && text) {
        await save(path, text);
        const patch = await server!.update([path]);
        assert.deepEqual(patch.metrics.lastUpdate.parsedPaths, [path]);
      }
      const parses = count();
      const snapshot = server!.index.snapshot();
      const warnings = snapshot.files.flatMap((file) =>
        file.diagnostics.filter((item) => item.severity !== 'info').map((item) => {
          assert.equal(item.code, 'SHISHAN501');
          assert(item.message.includes('HEAD:' + origin));
          assert.equal(item.range?.path, file.path);
          return file.path;
        }));
      const log: typeof requests = [];
      const graph = await compare(stage, log);
      chain.push({ ...log[0]!, parses, warnings, marker: graph.contentHashes?.[moved] });
    };
    await step('forwarded');
    await step('synced', left, implementation(2, 2));
    // Freshness always compares with the pinned Git revision, not the previous edit.
    await step('stale', left, implementation(3, 1));
    await step('redirected', relay, route(5));
    await step('recovered', right, implementation(3, 3));
    return { initial, update, hash, renameParses, brokenParses, requests, chain };
  } finally {
    Parser.prototype.parse = original;
    reads.restore();
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const run = randomUUID();
  const evidence = await measureArchitecture(run);
  checkArchitectureBudget(evidence, run);
  console.log(JSON.stringify({ run, ...evidence }, null, 2));
}
