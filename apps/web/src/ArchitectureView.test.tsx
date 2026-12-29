import { renderToStaticMarkup } from 'react-dom/server';
import type { Architecture, ChangePlan, Comparison } from '@shishan/protocol/architecture';
import { moduleStructure } from '@shishan/protocol/structure';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchitectureView, PlanStatus, readDirectory } from './ArchitectureView.js';
import { ModuleStructure } from './ModuleStructure.js';

const path = 'app/a.ts';
const link = { from: 'app', to: 'core' };
const plan: ChangePlan = {
  title: 'Remove import',
  files: [path],
  dependencies: [{ ...link, action: 'remove' }]
};
const absent: Architecture = {
  modules: [
    { id: 'app', name: 'App', files: [path] },
    { id: 'core', name: 'Core', files: ['core/b.ts'] }
  ],
  dependencies: [],
  skipped: [],
  scan: { complete: true, gaps: [] }
};
const present = { ...absent, dependencies: [{ ...link, evidence: [path] }] };
const oversized: Architecture = {
  ...absent,
  skipped: [path],
  scan: { complete: false, gaps: [{ path, reason: 'too-large' }] }
};
const result: Comparison = {
  left: { name: 'main', sha: 'a'.repeat(40) },
  right: { name: 'WORKTREE', sha: null },
  base: 'a'.repeat(40),
  leftOnlyCommits: null,
  rightOnlyCommits: null,
  leftChanges: [],
  rightChanges: [path],
  changes: [{ status: 'M', path }],
  before: present,
  after: oversized
};

describe('versioned workspace directory', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('labels the last verified directory while metadata changes without touching source files', () => {
    const version = { sessionId: 'current', generation: 4 };
    function render(generation: number) {
      return renderToStaticMarkup(
        <ArchitectureView
          sample={{ workspace: { graph: present, version, head: null, branches: [] } }}
          version={{ ...version, generation }}
          locale="zh-CN"
          route={{ page: 'architecture' }}
          depth={2}
          flows={[]}
          onStep={() => {}}
          update={() => {}}
        />
      );
    }
    expect(render(4)).not.toContain('上一版架构');
    const pending = render(5);
    expect(pending).toContain('上一版架构');
    expect(pending).toContain('data-session-id="current" data-generation="4"');
    expect(pending).not.toContain('data-generation="5"');
  });

  it('never re-labels a stale outline with the current index hash or old line number', () => {
    const oldHash = 'a'.repeat(64);
    const currentHash = 'b'.repeat(64);
    function render(hash: string, line: number) {
      const graph = {
        ...absent,
        contentHashes: { [path]: hash },
        outlines: { [path]: [{ name: 'previous', line, endLine: line, fingerprint: 'same' }] }
      };
      return renderToStaticMarkup(
        <ModuleStructure
          tree={moduleStructure(graph, { depth: 3 }).find((m) => m.id === 'app')!}
          contentHashes={graph.contentHashes}
          files={new Map([[path, { contentHash: currentHash }]])}
          readable={new Set([path])}
          onRead={() => {}}
          zh
        />
      );
    }
    const stale = render(oldHash, 1);
    expect(stale).toContain('data-content-hash="' + oldHash + '"');
    expect(stale).toContain('已变更');
    expect(stale).not.toContain('L1');
    const current = render(currentHash, 2);
    expect(current).toContain('data-content-hash="' + currentHash + '"');
    expect(current).toContain('L2');
    expect(current).not.toContain('已变更');
  });

  it('rejects late, mismatched and unversioned responses for a versioned directory', async () => {
    const version = { sessionId: 'current', generation: 3 };
    const read = (reply?: typeof version, signal = new AbortController().signal) => {
      vi.stubGlobal('fetch', async () => Response.json({ graph: absent, version: reply }));
      return readDirectory(version, signal);
    };
    await expect(read(version)).resolves.toMatchObject({ version });
    await expect(read({ ...version, sessionId: 'previous' })).rejects.toThrow(/versions differ/);
    await expect(read({ ...version, generation: 2 })).rejects.toThrow(/versions differ/);
    await expect(read()).rejects.toThrow(/versions differ/);
    const controller = new AbortController();
    const pending = read(version, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('dependency evidence in architecture review', () => {
  it('shows the skipped importer and reason separately from observed and pending changes', () => {
    const html = renderToStaticMarkup(<PlanStatus plan={plan} result={result} zh />);
    expect(html).toContain('证据不足的计划依赖变化');
    expect(html).toContain('app → core · 无法确认移除');
    expect(html).toContain('工作区 · app/a.ts · 超出单文件读取上限');
    expect(html).not.toContain('已观察到');
    expect(html).not.toContain('尚未观察到');
    expect(html).not.toContain('计划外的依赖变化');
  });

  it('keeps a real removal and a retained import in distinct groups', () => {
    const check = (after: Architecture) =>
      renderToStaticMarkup(<PlanStatus plan={plan} result={{ ...result, after }} zh />);
    expect(check(absent)).toContain('已观察到的计划依赖变化');
    expect(check(present)).toContain('尚未观察到的计划依赖变化');
    expect(check(present)).toContain('仍有导入');
  });

  it('identifies gaps in old baseline data even without planned dependencies', () => {
    const pair = { ...result, before: { ...oversized, scan: undefined }, after: present };
    const html = renderToStaticMarkup(
      <PlanStatus plan={{ ...plan, dependencies: [] }} result={pair} zh={false} />
    );
    expect(html).toContain('Insufficient evidence for other dependency changes');
    expect(html).toContain('Addition unconfirmed');
    expect(html).toContain('Base · app/a.ts · Skipped file');
    expect(html).not.toContain('Other dependency changes');
  });

  it('keeps uncertain changes out of the Git comparison legend and removal arrows', () => {
    const html = renderToStaticMarkup(
      <ArchitectureView
        sample={{
          workspace: { graph: oversized, head: result.left, branches: [] },
          branches: result
        }}
        locale="zh-CN"
        route={{ page: 'compare' }}
        depth={2}
        flows={[]}
        onStep={() => {}}
        update={() => {}}
      />
    );
    expect(html).toContain('证据不足的依赖变化');
    expect(html).toContain('工作区 · app/a.ts · 超出单文件读取上限');
    expect(html).not.toContain('<code class="remove">');
    expect(html).not.toContain('class="remove" stroke=');
  });
});
