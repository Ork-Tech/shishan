// Shared by the Web reader, the offline preview and the MCP tools.
// Dependency direction is always importer -> imported module.
export interface ModuleInfo {
  id: string;
  name: string;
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
export interface Architecture {
  modules: ModuleInfo[];
  dependencies: Dependency[];
  skipped: string[];
  summary?: string;
  outlines?: Record<string, FunctionOutline[]>;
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
  branches: Revision[];
  head: Revision | null;
}
export interface ChangePlan {
  title: string;
  files: string[];
  base?: string;
  dependencies?: (Link & { action: 'add' | 'remove' })[];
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

export function dependencyChanges(before: Architecture, after: Architecture) {
  const previous = new Set(before.dependencies.map(linkKey));
  const current = new Set(after.dependencies.map(linkKey));
  return [
    ...after.dependencies
      .filter((link) => !previous.has(linkKey(link)))
      .map((link) => ({ ...link, action: 'add' as const })),
    ...before.dependencies
      .filter((link) => !current.has(linkKey(link)))
      .map((link) => ({ ...link, action: 'remove' as const }))
  ];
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
  const observed = dependencyChanges(comparison.before, comparison.after);
  const keys = new Set(observed.map((edge) => edge.action + linkKey(edge)));
  const planned = new Set(plan.dependencies?.map((edge) => edge.action + linkKey(edge)));
  return {
    touched: plan.files.filter((file) => actual.has(file)),
    pending: plan.files.filter((file) => !actual.has(file)),
    outside: [...actual].filter((file) => !expected.has(file)),
    dependencies: (plan.dependencies ?? []).map((edge) => ({
      ...edge,
      observed: keys.has(edge.action + linkKey(edge))
    })),
    outsideDependencies: observed.filter((edge) => !planned.has(edge.action + linkKey(edge)))
  };
}
