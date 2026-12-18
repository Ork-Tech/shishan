import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSnapshot } from '@shishan/protocol';
import { ProjectIndex } from './project-index.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let snapshot: ProjectSnapshot;

beforeAll(async () => {
  snapshot = await (await ProjectIndex.create(root)).initialize();
});

describe('ShiShan reader-first live-update demonstration', () => {
  it('resolves every implemented step to its exact narrated function', () => {
    expect(snapshot.projectDiagnostics).toEqual([]);
    const flow = snapshot.projectNarrative?.flows.find(item => item.id === 'code-narrative-pipeline');
    expect(snapshot.projectNarrative?.entryFlow).toBe(flow?.id);
    expect(flow?.nodes.map(node => [node.id, node.source?.symbol])).toEqual([
      ['annotated-source', undefined], ['collect-changes', 'schedule'],
      ['queue-analysis', 'flush'], ['incremental-index', '#updatePaths'],
      ['live-server', 'broadcast'], ['browser-store', 'applyProjectPatch'],
      ['function-story', 'SourcePanel']
    ]);
    for (const node of flow!.nodes.slice(1)) {
      const reference = node.source!;
      const file = snapshot.files.find(item => item.path === reference.path)!;
      expect(file.diagnostics.filter(item => item.severity !== 'info')).toEqual([]);
      const narrative = file.functions.find(item => item.id === reference.narrativeId);
      expect(narrative?.name).toBe(reference.symbol);
      expect(reference.range).toEqual(narrative?.source);
    }
  });

  it('attaches the batching reason to exactly the two statements it explains', async () => {
    const file = snapshot.files.find(item => item.path === 'apps/cli/src/server.ts')!;
    const flush = file.functions.find(item => item.name === 'flush')!;
    const detail = flush.details.find(item => item.localId === 'separate-update-batches')!;
    expect(detail.coveredStatements).toBe(2);
    const source = await readFile(new URL('../../../apps/cli/src/server.ts', import.meta.url), 'utf8');
    expect(source.split('\n').slice(detail.source.start.line, detail.source.end.line + 1).map(line => line.trim())).toEqual([
      'const paths = [...pending];', 'pending.clear();'
    ]);
    expect(flush.children.map(item => item.kind)).toEqual(['branch', 'step']);
  });

  it('preserves meaningful complex, simple and no-detail reading samples', () => {
    const server = snapshot.files.find(item => item.path === 'apps/cli/src/server.ts')!;
    const simple = server.functions.find(item => item.name === 'schedule')!;
    expect(simple.children).toEqual([]);
    expect(simple.details).toEqual([]);
    const broadcast = server.functions.find(item => item.name === 'broadcast')!;
    expect(broadcast.children.map(item => item.kind)).toEqual(['branch', 'call', 'loop']);
    expect(broadcast.details).toEqual([]);
    const index = snapshot.files.find(item => item.path === 'packages/core/src/project-index.ts')!;
    const complex = index.functions.find(item => item.name === '#updatePaths')!;
    const loop = complex.children.find(item => item.kind === 'loop')!;
    expect(loop.children.map(item => item.kind)).toEqual(expect.arrayContaining(['error', 'branch', 'async', 'call']));
    expect(complex.details).toHaveLength(1);
  });

  it('keeps version, removal and replacement decisions visible in the page update', () => {
    const file = snapshot.files.find(item => item.path === 'apps/web/src/store.ts')!;
    const narrative = file.functions.find(item => item.name === 'applyProjectPatch')!;
    expect(narrative.children.map(item => [item.localId, item.kind])).toEqual([
      ['ignore-old-update', 'branch'], ['remove-deleted-files', 'loop'],
      ['replace-changed-files', 'loop'], ['publish-page-state', 'step']
    ]);
    expect(narrative.details.map(item => [item.localId, item.coveredStatements])).toEqual([
      ['keep-previous-state', 1]
    ]);
  });
});
