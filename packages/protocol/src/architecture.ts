import type { ProjectVersion } from './types.js';

// Shared by the Web reader, the offline preview and the MCP tools.
// Dependency direction is always importer -> imported module.
export interface ModuleInfo {
  id: string;
  name: string;
  packageName?: string;
  description?: string;
  files: string[];
  sections?: Record<string, string[]>;
}

export interface FunctionOutline {
  name: string;
  line: number;
  endLine: number;
  fingerprint: string;
}

export interface Link {
  from: string;
  to: string;
}
export interface Dependency extends Link {
  evidence: string[];
}
export interface ScanGap {
  path: string;
  reason:
    | 'too-large'
    | 'budget'
    | 'unreadable'
    | 'binary'
    | 'syntax-error'
    | 'parse-error'
    | 'unresolved'
    | 'missing'
    | 'skipped';
  /** Only this target is uncertain when a reference can be localized. */
  to?: string;
}
export interface EvidenceGap extends ScanGap {
  side: 'left' | 'right';
}
type Proposal = Link & { action: 'add' | 'remove' };
export type DependencyReview = Proposal & {
  evidence: string[];
  gaps: EvidenceGap[];
} & (
    | { status: 'observed'; observed: true; reason: 'added' | 'removed' }
    | {
        status: 'pending';
        observed: false;
        reason: 'still-present' | 'already-present' | 'absent-before' | 'absent-after';
      }
    | { status: 'unknown'; observed: false; reason: 'incomplete' }
  );
export interface Architecture {
  modules: ModuleInfo[];
  dependencies: Dependency[];
  skipped: string[];
  scan?: {
    complete: boolean;
    gaps: ScanGap[];
    unresolvedPackages?: { path: string; name: string }[];
  };
  summary?: string;
  outlines?: Record<string, FunctionOutline[]>;
  /** SHA-256 of the source bytes used for each outline. Absent on older graphs. */
  contentHashes?: Record<string, string>;
}
export interface Revision {
  name: string;
  sha: string | null;
}
export interface FileChange {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  previous?: string;
}
export interface Comparison {
  left: Revision;
  right: Revision;
  base: string | null;
  leftOnlyCommits: number | null;
  rightOnlyCommits: number | null;
  leftChanges: string[] | null;
  rightChanges: string[] | null;
  changes: FileChange[];
  before: Architecture;
  after: Architecture;
}
export interface WorkspaceArchitecture {
  graph: Architecture;
  /** Only provided by a live service after checking its index against the graph. */
  version?: ProjectVersion;
  branches: Revision[];
  head: Revision | null;
}
export interface ChangePlan {
  title: string;
  files: string[];
  base?: string;
  dependencies?: Proposal[];
}

// @shishan function module-boundary
// @summary 工作区按应用、包或服务分组，普通项目按顶层目录分组。src 下有独立子目录时保留第二级。
export function moduleId(path: string): string {
  const parts = path.split('/');
  if (parts.length < 2) return '.';
  const top = parts[0]!;
  return parts.length > 2 && ['apps', 'packages', 'services', 'libs', 'src'].includes(top)
    ? top + '/' + parts[1]
    : top;
}

export function validProjectPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !/[\\:\x00-\x1f]/.test(value) &&
    value.split('/').every((p) => !!p && !['.', '..', '.git'].includes(p))
  );
}

export function parseChangePlan(input: unknown): ChangePlan {
  if (!input || typeof input !== 'object') throw Error('Expected a plan object');
  const { title, files, base, dependencies } = input as ChangePlan;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 200 ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 500 ||
    !files.every(validProjectPath)
  ) {
    throw Error('Provide a title and 1–500 project-relative file paths');
  }
  if (
    base !== undefined &&
    (typeof base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base))
  )
    throw Error('Expected a full base commit hash');
  if (
    dependencies !== undefined &&
    (!Array.isArray(dependencies) ||
      dependencies.length > 100 ||
      dependencies.some(
        (link) =>
          !link ||
          !['add', 'remove'].includes(link.action) ||
          ![link.from, link.to].every((path) => path === '.' || validProjectPath(path)) ||
          link.from === link.to
      ))
  ) {
    throw Error('Expected dependency changes between two different module paths');
  }
  if (dependencies && new Set(dependencies.map(linkKey)).size !== dependencies.length)
    throw Error('List each dependency only once');
  return {
    title: title.trim(),
    files: [...new Set(files)],
    ...(base && { base }),
    ...(dependencies && {
      dependencies: dependencies.map(({ action, from, to }) => ({ action, from, to }))
    })
  };
}

export const linkKey = (link: Link) => link.from + '\0' + link.to;

function evidenceIndex(graph: Architecture, other: Architecture, side: EvidenceGap['side']) {
  const skipped = new Set(graph.skipped);
  const gaps = new Map<string, EvidenceGap[]>();
  function record(gap: ScanGap) {
    const id = moduleId(gap.path);
    const list = gaps.get(id) ?? [];
    list.push({ ...gap, side });
    gaps.set(id, list);
  }
  for (const gap of graph.scan?.gaps ?? []) record(gap);
  // Older snapshots have only skipped paths and may contain edges from partial syntax trees.
  const explained = new Set(graph.scan?.gaps.map((gap) => gap.path));
  for (const path of skipped) if (!explained.has(path)) record({ path, reason: 'skipped' });
  const packages = new Map(other.modules.map((item) => [item.packageName, item.id]));
  for (const { name, path } of graph.scan?.unresolvedPackages ?? []) {
    const to = packages.get(name);
    if (to) record({ path, to, reason: 'unresolved' });
  }
  const links = new Map<string, Dependency>();
  for (const edge of graph.dependencies) {
    const evidence = edge.evidence.filter((path) => !skipped.has(path));
    if (evidence.length) links.set(linkKey(edge), { ...edge, evidence });
  }
  return { links, gaps };
}

// @shishan function verify-dependencies
// @summary 一处可信导入就能证明依赖存在。要确认依赖消失，还要核对引用方的其他文件，以及起点是否确有这条依赖。
function assess(before: Architecture, after: Architecture, proposals: Proposal[] = []) {
  const left = evidenceIndex(before, after, 'left');
  const right = evidenceIndex(after, before, 'right');
  function review({ from, to, action }: Proposal): DependencyReview {
    const edge = { from, to, action };
    const key = linkKey(edge);
    const add = action === 'add';
    const present = add ? right : left;
    const absent = add ? left : right;
    const counter = absent.links.get(key);
    if (counter)
      return {
        ...edge,
        status: 'pending',
        observed: false,
        evidence: counter.evidence,
        gaps: [],
        reason: add ? 'already-present' : 'still-present'
      };
    const evidence = present.links.get(key)?.evidence ?? [];
    const relevant = (index: typeof left) =>
      (index.gaps.get(from) ?? []).filter((gap) => !gap.to || gap.to === to);
    const gaps = evidence.length ? [] : relevant(present);
    if (!evidence.length && !gaps.length)
      return {
        ...edge,
        status: 'pending',
        observed: false,
        evidence,
        gaps,
        reason: add ? 'absent-after' : 'absent-before'
      };
    gaps.push(...relevant(absent));
    return gaps.length
      ? { ...edge, status: 'unknown', observed: false, reason: 'incomplete', evidence, gaps }
      : {
          ...edge,
          status: 'observed',
          observed: true,
          reason: add ? 'added' : 'removed',
          evidence,
          gaps
        };
  }
  const changes: DependencyReview[] = [];
  for (const [key, edge] of right.links)
    if (!left.links.has(key)) changes.push(review({ ...edge, action: 'add' }));
  for (const [key, edge] of left.links)
    if (!right.links.has(key)) changes.push(review({ ...edge, action: 'remove' }));
  return { changes, planned: proposals.map(review) };
}

export function dependencyReviews(before: Architecture, after: Architecture) {
  return assess(before, after).changes;
}

// Keep the original shape for consumers which treat every returned edit as confirmed.
function confirmed(reviews: DependencyReview[]) {
  return reviews
    .filter((edge) => edge.observed)
    .map(({ from, to, action, evidence }) => ({ from, to, action, evidence }));
}

export function dependencyChanges(before: Architecture, after: Architecture) {
  return confirmed(dependencyReviews(before, after));
}

// @shishan function estimate-module-impact
// @summary 从直接改动的模块逆向查找使用方，保留每一跳的依赖依据。环中的模块只访问一次，供复核的使用方与直接修改分开列出。
export function impact(graph: Architecture, files: string[], proposals: Link[] = []) {
  const direct = [...new Set([...files.map(moduleId), ...proposals.map((link) => link.from)])];
  const queue = [...direct];
  const seen = new Set(direct);
  const imports = new Map<string, Link[]>();
  for (const link of [...graph.dependencies, ...proposals]) {
    const list = imports.get(link.to) ?? [];
    list.push(link);
    imports.set(link.to, list);
  }
  const review: Link[] = [];
  for (const to of queue) {
    for (const { from } of imports.get(to) ?? []) {
      if (seen.has(from)) continue;
      seen.add(from);
      queue.push(from);
      review.push({ from, to });
    }
  }
  return { direct, review };
}

export function changedPaths(changes: FileChange[]) {
  return [
    ...new Set(
      changes.flatMap((change) =>
        change.previous ? [change.previous, change.path] : [change.path]
      )
    )
  ];
}

export function reviewPlan(plan: ChangePlan, comparison: Comparison) {
  if (plan.base && plan.base !== comparison.left.sha) throw Error('Base commit mismatch');
  const expected = new Set(plan.files);
  const actual = new Set(changedPaths(comparison.changes));
  const { changes, planned } = assess(comparison.before, comparison.after, plan.dependencies);
  const keys = new Set(planned.map((edge) => edge.action + linkKey(edge)));
  const other = changes.filter((edge) => !keys.has(edge.action + linkKey(edge)));
  return {
    touched: plan.files.filter((file) => actual.has(file)),
    pending: plan.files.filter((file) => !actual.has(file)),
    outside: [...actual].filter((file) => !expected.has(file)),
    dependencies: planned,
    outsideDependencies: confirmed(other),
    unknownDependencies: other.filter((edge) => edge.status === 'unknown')
  };
}
