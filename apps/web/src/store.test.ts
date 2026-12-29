import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '@shishan/protocol';
import type {
  FileAnalysis,
  ProjectPatch,
  ProjectSnapshot
} from '@shishan/protocol';
import { applyProjectPatch, liveProject, stateFromSnapshot, type ProjectState } from './store.js';

function file(path: string, hash: string): FileAnalysis {
  return {
    path,
    language: 'typescript',
    contentHash: hash,
    functions: [],
    symbols: [],
    diagnostics: [],
    coverage: {
      totalFunctions: 0,
      narratedFunctions: 0,
      percent: 100,
      flowNodes: 0,
      details: 0
    },
    parseMode: 'full',
    syntaxError: false
  };
}

const metrics = {
  totalParseOperations: 2,
  fullParses: 2,
  incrementalParses: 0,
  skippedUnchangedFiles: 0,
  lastUpdate: {
    requestedPaths: ['a.ts', 'b.ts'],
    parsedPaths: ['a.ts', 'b.ts'],
    removedPaths: [],
    unchangedPaths: [],
    reusedFileCount: 0,
    durationMs: 2
  }
};

const coverage = {
  totalFunctions: 0,
  narratedFunctions: 0,
  percent: 100,
  flowNodes: 0,
  details: 0,
  files: 2,
  filesWithNarratives: 0
};

function snapshot(
  sessionId: string | undefined,
  generation: number,
  contents: Record<string, string>
): ProjectSnapshot {
  const files = Object.entries(contents).map(([path, hash]) => file(path, hash));
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId, generation, rootName: 'demo',
    projectNarrative: null, projectDiagnostics: [],
    files, coverage: { ...coverage, files: files.length }, metrics
  };
}

function delta(sessionId: string, generation: number): ProjectPatch {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId, generation, baseGeneration: generation - 1,
    projectNarrativeChanged: false,
    upsertFiles: [file('b.ts', 'b' + generation)],
    removedFiles: [], coverage, metrics
  };
}

function hashes(state: ProjectState) {
  return Object.fromEntries([...state.files].map(([path, analysis]) => [path, analysis.contentHash]));
}

describe('live project recovery', () => {
  const a1 = snapshot('A', 1, { 'a.ts': 'a1', 'removed.ts': 'r1' });
  const a3 = snapshot('A', 3, { 'a.ts': 'a2', 'b.ts': 'b3' });
  const b1 = snapshot('B', 1, { 'a.ts': 'b1', 'new.ts': 'new1' });
  const fail = (reason: unknown): never => { throw reason; };

  it('rejects generation 1 → 3 and obtains every file hash from a full snapshot', async () => {
    let state = stateFromSnapshot(a1);
    const third = delta('A', 3);
    expect(applyProjectPatch(state, third)).toBe(state);
    const snapshots = [a1, a3];
    const updates = liveProject(async () => snapshots.shift()!, (next) => { state = next; }, fail);
    await updates.start();
    await updates.patch(third);
    expect(state.generation).toBe(3);
    expect(hashes(state)).toEqual({ 'a.ts': 'a2', 'b.ts': 'b3' });
    await updates.patch(third);
    await updates.patch(delta('A', 4));
    expect(hashes(state)).toEqual({ 'a.ts': 'a2', 'b.ts': 'b4' });
  });

  it('replaces A3 with B1 and ignores a late A4 patch and a delayed snapshot', async () => {
    const states: ProjectState[] = [];
    let release!: (value: ProjectSnapshot) => void;
    const delayed = new Promise<ProjectSnapshot>((resolve) => { release = resolve; });
    const snapshots = [Promise.resolve(a3), delayed, Promise.resolve(b1)];
    const updates = liveProject(() => snapshots.shift()!, (next) => states.push(next), fail);
    await updates.start();
    const previousRead = updates.ready({ sessionId: 'A', generation: 5 });
    await updates.ready({ sessionId: 'B', generation: 1 });
    release(snapshot('A', 5, { 'retired.ts': 'old5' }));
    await previousRead;
    await updates.patch(delta('A', 4));
    await updates.heartbeat({ sessionId: 'A', generation: 5 });
    expect(states.map(({ sessionId, generation }) => [sessionId, generation])).toEqual([
      ['A', 3], ['B', 1]
    ]);
    expect(hashes(states[1]!)).toEqual({ 'a.ts': 'b1', 'new.ts': 'new1' });
  });

  it('requires matching session and base, including when the next generation looks contiguous', async () => {
    const state = stateFromSnapshot(a1);
    expect(applyProjectPatch(state, delta('B', 2))).toBe(state);
    expect(applyProjectPatch(state, { ...delta('A', 2), baseGeneration: undefined })).toBe(state);
    const wrongBase = { ...delta('A', 2), baseGeneration: 0 };
    expect(applyProjectPatch(state, wrongBase)).toBe(state);
    const states: ProjectState[] = [];
    const snapshots = [a1, snapshot('A', 2, { 'a.ts': 'a2' })];
    const updates = liveProject(async () => snapshots.shift()!, (next) => states.push(next), fail);
    await updates.start();
    await updates.patch(wrongBase);
    expect(hashes(states[1]!)).toEqual({ 'a.ts': 'a2' });
  });

  it('rechecks a snapshot overtaken by a patch while the initial request was in flight', async () => {
    const states: ProjectState[] = [];
    const snapshots = [a1, a3];
    const updates = liveProject(async () => snapshots.shift()!, (next) => states.push(next), fail);
    const pending = updates.start();
    updates.ready({ sessionId: 'A', generation: 1 });
    updates.patch(delta('A', 3));
    await pending;
    expect(states).toHaveLength(1);
    expect(hashes(states[0]!)).toEqual({ 'a.ts': 'a2', 'b.ts': 'b3' });
  });

  it('refreshes a legacy stream on reconnect even when the generation is unchanged', async () => {
    const states: ProjectState[] = [];
    const snapshots = [snapshot(undefined, 1, { 'a.ts': 'old' }), snapshot(undefined, 1, { 'b.ts': 'new' })];
    const updates = liveProject(async () => snapshots.shift()!, (next) => states.push(next), fail);
    await updates.start();
    await updates.ready({ generation: 1 });
    expect(hashes(states[1]!)).toEqual({ 'b.ts': 'new' });
  });
});

describe('project patch store', () => {
  it('replaces only changed file objects', () => {
    const snapshot: ProjectSnapshot = {
      protocolVersion: PROTOCOL_VERSION,
      generation: 1,
      rootName: 'demo',
      projectNarrative: null,
      projectDiagnostics: [],
      files: [file('a.ts', 'a1'), file('b.ts', 'b1')],
      coverage,
      metrics
    };
    const state = stateFromSnapshot(snapshot);
    const untouched = state.files.get('b.ts');
    const patch: ProjectPatch = {
      protocolVersion: PROTOCOL_VERSION,
      generation: 2,
      projectNarrativeChanged: false,
      upsertFiles: [file('a.ts', 'a2')],
      removedFiles: [],
      coverage,
      metrics: {
        ...metrics,
        incrementalParses: 1,
        lastUpdate: {
          ...metrics.lastUpdate,
          requestedPaths: ['a.ts'],
          parsedPaths: ['a.ts'],
          reusedFileCount: 1
        }
      }
    };

    const next = applyProjectPatch(state, patch);
    expect(next.files.get('a.ts')?.contentHash).toBe('a2');
    expect(next.files.get('b.ts')).toBe(untouched);
    expect(state.files.get('a.ts')?.contentHash).toBe('a1');
    expect(next.files).not.toBe(state.files);
  });

  it('removes deleted records without changing the previous page state', () => {
    const state = stateFromSnapshot({
      protocolVersion: PROTOCOL_VERSION, generation: 1, rootName: 'demo',
      projectNarrative: null, projectDiagnostics: [],
      files: [file('a.ts', 'a1'), file('b.ts', 'b1')], coverage, metrics
    });
    const next = applyProjectPatch(state, {
      protocolVersion: PROTOCOL_VERSION, generation: 2,
      projectNarrativeChanged: false, upsertFiles: [file('c.ts', 'c1')],
      removedFiles: ['a.ts'], coverage, metrics
    });
    expect([...next.files.keys()]).toEqual(['b.ts', 'c.ts']);
    expect([...state.files.keys()]).toEqual(['a.ts', 'b.ts']);
    expect(next.files.get('b.ts')).toBe(state.files.get('b.ts'));
  });

  it('ignores duplicate or out-of-order patches', () => {
    const state = stateFromSnapshot({
      protocolVersion: PROTOCOL_VERSION,
      generation: 3,
      rootName: 'demo',
      projectNarrative: null,
      projectDiagnostics: [],
      files: [file('a.ts', 'a3')],
      coverage: { ...coverage, files: 1 },
      metrics
    });
    const stale: ProjectPatch = {
      protocolVersion: PROTOCOL_VERSION,
      generation: 2,
      projectNarrativeChanged: false,
      upsertFiles: [file('a.ts', 'stale')],
      removedFiles: [],
      coverage: { ...coverage, files: 1 },
      metrics
    };

    expect(applyProjectPatch(state, stale)).toBe(state);
  });
});
