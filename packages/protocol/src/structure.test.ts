import { describe, expect, it } from 'vitest';
import type { Architecture, Comparison, FunctionOutline } from './architecture.js';
import { moduleStructure, compactStructure } from './structure.js';

const path = 'apps/web/src/editor/tools/format.ts';
const fresh = 'apps/web/src/editor/tools/copy.ts';
const moved = 'apps/web/src/sidebar/tools/format.ts';
function symbol(name: string, line: number, fingerprint = name): FunctionOutline {
  return { name, line, endLine: line + 2, fingerprint };
}
function graph(files: string[], outlines?: Architecture['outlines']): Architecture {
  return {
    modules: [{ id: 'apps/web', name: 'Web', files }],
    dependencies: [],
    skipped: [],
    outlines
  };
}
function pair(
  before: Architecture,
  after: Architecture,
  changes: Comparison['changes']
): Comparison {
  return {
    left: { name: 'A', sha: 'a' },
    right: { name: 'B', sha: 'b' },
    base: 'a',
    leftOnlyCommits: 0,
    rightOnlyCommits: 1,
    leftChanges: [],
    rightChanges: changes.map((c) => c.path),
    before,
    after,
    changes
  };
}

describe('module structure', () => {
  it('counts additions inside the parent and gives the optional third level its own path', () => {
    const after = graph([path, fresh], { [fresh]: [symbol('copy', 1)] });
    const comparison = pair(graph([path]), after, [{ status: 'A', path: fresh }]);
    const shallow = moduleStructure(after, { depth: 2, comparison });
    expect(shallow).toHaveLength(1);
    expect(shallow[0]).toMatchObject({
      state: 'internal',
      counts: { added: 1, modified: 0 },
      children: [{ name: 'editor', children: [] }]
    });
    expect(shallow[0]?.children[0]?.files[0]).not.toHaveProperty('members');
    const full = moduleStructure(after, { depth: 3, comparison })[0]!;
    expect(full.children[0]?.children[0]).toMatchObject({ name: 'tools', counts: { added: 1 } });
    expect(full.children[0]?.children[0]?.files[0]?.members).toMatchObject([
      { name: 'copy', change: 'added' }
    ]);
    expect(compactStructure(full)).toMatchObject({ fileCount: 2 });
  });

  it('identifies new and removed functions, ignores line shifts and flags ambiguous overloads', () => {
    const before = graph([path], {
      [path]: [
        symbol('run', 1),
        symbol('gone', 3),
        symbol('keep', 5),
        symbol('same', 6),
        symbol('same', 7)
      ]
    });
    const after = graph([path], {
      [path]: [
        symbol('run', 2, 'different'),
        symbol('keep', 7),
        symbol('newFn', 9),
        symbol('same', 12)
      ]
    });
    const comparison = pair(before, after, [{ path, status: 'M' }]);
    const tree = moduleStructure(after, { depth: 3, comparison })[0]!;
    const members = tree.children[0]?.children[0]?.files[0]?.members;
    expect(members?.map((m) => [m.name, m.change])).toEqual([
      ['run', 'modified'],
      ['keep', undefined],
      ['newFn', 'added'],
      ['same', 'ambiguous'],
      ['gone', 'removed']
    ]);
    expect(members?.[0]).not.toHaveProperty('fingerprint');
    after.skipped.push(path);
    expect(
      moduleStructure(after, { depth: 3, comparison })[0]?.children[0]?.children[0]?.files[0]
        ?.members
    ).toBeUndefined();
  });

  it('tracks a file on both sides of a move and only once inside a group', () => {
    const before = graph([path]);
    for (const target of [moved, fresh]) {
      const after = graph([target]);
      const comparison = pair(before, after, [{ path: target, previous: path, status: 'R' }]);
      const root = moduleStructure(after, { depth: 2, comparison })[0]!;
      expect(root.children.length).toBe(target === moved ? 2 : 1);
      expect(root.children.flatMap((g) => g.files)).toContainEqual({
        path: target,
        previous: path,
        change: 'moved'
      });
      if (target === moved)
        expect(root.children[0]?.files[0]).toMatchObject({ path, movedTo: moved });
    }
  });

  it('uses one grouping for both endpoints and keeps proposals separate from actual changes', () => {
    const after = graph([fresh]);
    after.modules[0]!.sections = { Edit: ['src/editor/'] };
    const comparison = pair(graph([path]), after, [
      { path, status: 'D' },
      { path: fresh, status: 'A' }
    ]);
    expect(moduleStructure(after, { depth: 2, comparison })[0]?.children).toMatchObject([
      { name: 'Edit', counts: { added: 1, removed: 1 } }
    ]);
    const plan = { title: 'Edit', files: [path] };
    expect(moduleStructure(after, { depth: 2, plan })[0]).toMatchObject({
      state: 'planned',
      counts: { added: 0, planned: 1 }
    });
  });
});
