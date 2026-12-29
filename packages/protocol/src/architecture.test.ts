import { expect, it } from 'vitest';
import {
  dependencyChanges,
  dependencyReviews,
  reviewPlan,
  type Architecture,
  type Comparison
} from './architecture.js';

const path = 'app/a.ts';
const link = { from: 'app', to: 'core' };
const absent: Architecture = {
  modules: [{ id: 'app', name: 'app', files: [path] }],
  dependencies: [],
  skipped: []
};
const present: Architecture = { ...absent, dependencies: [{ ...link, evidence: [path] }] };
const partial: Architecture = { ...present, skipped: [path] };

function check(before: Architecture, after: Architecture, action: 'add' | 'remove') {
  const pair: Comparison = {
    before,
    after,
    left: { name: 'A', sha: 'a' },
    right: { name: 'B', sha: 'b' },
    base: 'a',
    changes: [],
    leftChanges: [],
    rightChanges: [],
    leftOnlyCommits: 0,
    rightOnlyCommits: 1
  };
  return reviewPlan(
    {
      title: 'Review',
      files: [path],
      dependencies: [{ ...link, action }]
    },
    pair
  ).dependencies[0];
}

it('reads legacy graphs and emits the original confirmed change shape', () => {
  expect(dependencyChanges(present, absent)).toEqual([
    { ...link, action: 'remove', evidence: [path] }
  ]);
  expect(dependencyChanges(absent, present)).toEqual([
    { ...link, action: 'add', evidence: [path] }
  ]);
  for (const [before, after, action] of [
    [partial, present, 'add'],
    [present, partial, 'remove']
  ] as const) {
    expect(dependencyChanges(before, after)).toEqual([]);
    expect(check(before, after, action)).toMatchObject({
      status: 'unknown',
      observed: false,
      gaps: [{ path, reason: 'skipped' }]
    });
  }
});

it('uses decisive contrary evidence even if the other side is incomplete', () => {
  expect(check(partial, present, 'remove')).toMatchObject({
    observed: false,
    reason: 'still-present'
  });
  expect(check(present, partial, 'add')).toMatchObject({
    observed: false,
    reason: 'already-present'
  });
  expect(check(absent, partial, 'remove')).toMatchObject({
    observed: false,
    reason: 'absent-before'
  });
  expect(check(partial, absent, 'add')).toMatchObject({ observed: false, reason: 'absent-after' });
  expect(check(partial, partial, 'remove')).toMatchObject({
    status: 'unknown',
    observed: false,
    gaps: [{ side: 'left' }, { side: 'right' }]
  });
});

it('limits localized resolution gaps to their target and keeps clear source evidence', () => {
  const graph: Architecture = {
    ...absent,
    scan: { complete: false, gaps: [{ path, to: 'other', reason: 'unresolved' }] }
  };
  expect(dependencyReviews(present, graph)).toMatchObject([{ status: 'observed', observed: true }]);
  const mixed = { ...partial, dependencies: [{ ...link, evidence: [path, 'app/b.ts'] }] };
  expect(check(present, mixed, 'remove')).toMatchObject({
    status: 'pending',
    observed: false,
    evidence: ['app/b.ts']
  });
});
