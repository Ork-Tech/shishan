import {
  moduleId,
  type Architecture,
  type ChangePlan,
  type Comparison,
  type FileChange,
  type FunctionOutline,
  type ModuleInfo
} from './architecture.js';

export type StructureDepth = 2 | 3;
export type ChangeKind = 'added' | 'modified' | 'removed' | 'moved' | 'planned';
export type Counts = Record<ChangeKind, number>;
export interface Member extends Omit<FunctionOutline, 'fingerprint'> {
  change?: ChangeKind | 'ambiguous';
}
export interface TreeFile {
  path: string;
  change?: ChangeKind;
  previous?: string;
  movedTo?: string;
  members?: Member[];
}
export interface Section {
  id: string;
  name: string;
  counts: Counts;
  files: TreeFile[];
  children: Section[];
}
export interface ModuleTree extends Section {
  state?: 'added' | 'removed' | 'internal' | 'planned';
}

export function changeCount(counts: Counts) {
  return counts.added + counts.modified + counts.removed + counts.moved + counts.planned;
}
function groupNames(items: FunctionOutline[]) {
  const result = new Map<string, FunctionOutline[]>();
  for (const item of items) {
    const list = result.get(item.name) ?? [];
    list.push(item);
    result.set(item.name, list);
  }
  return result;
}

// Match names within the same scope. Line numbers are for navigation.
function members(before?: FunctionOutline[], after?: FunctionOutline[]): Member[] {
  const previous = groupNames(before ?? []);
  const current = groupNames(after ?? []);
  const result: Member[] = [];
  for (const { name, line, endLine, fingerprint } of after ?? []) {
    const old = previous.get(name) ?? [];
    const change = !before
      ? undefined
      : old.length > 1 || current.get(name)!.length > 1
        ? 'ambiguous'
        : !old.length
          ? 'added'
          : old[0]!.fingerprint !== fingerprint
            ? 'modified'
            : undefined;
    result.push({ name, line, endLine, change });
  }
  if (before && after)
    for (const { name, line, endLine } of before) {
      if (!current.has(name))
        result.push({
          name,
          line,
          endLine,
          change: previous.get(name)!.length > 1 ? 'ambiguous' : 'removed'
        });
    }
  return result;
}

function locations(mod: ModuleInfo, path: string, depth: StructureDepth) {
  const relative = mod.id === '.' ? path : path.slice(mod.id.length + 1);
  const dirs = relative.split('/').slice(0, -1);
  const rule = Object.entries(mod.sections ?? {}).find(([, paths]) =>
    paths.some((p) => (p.endsWith('/') ? relative.startsWith(p) : relative === p))
  );
  if (dirs[0] === 'src' && dirs.length > 1) dirs.shift();
  if (rule) return depth === 3 && dirs[0] && dirs[0] !== 'src' ? [rule[0], dirs[0]] : [rule[0]];
  return dirs.length ? dirs.slice(0, depth - 1) : ['.'];
}

function section(id: string, name: string): Section {
  return {
    id,
    name,
    counts: { added: 0, modified: 0, removed: 0, moved: 0, planned: 0 },
    files: [],
    children: []
  };
}

type Options = {
  depth: StructureDepth;
  comparison?: Comparison;
  plan?: ChangePlan;
  module?: string;
};

// @shishan function build-module-structure
// @summary 按相同规则给两个版本的路径分组，把内部变动逐层汇总。跨组移动的路径同时出现在原位置和新位置。
export function moduleStructure(graph: Architecture, options: Options): ModuleTree[] {
  const { comparison, plan, depth } = options;
  const prior = comparison?.before;
  const modules = new Map<string, ModuleInfo>();
  const paths = new Map<string, Set<string>>();
  const entries = new Map<string, TreeFile>();
  function add(path: string) {
    const key = moduleId(path);
    if (options.module && options.module !== key) return;
    const group = paths.get(key) ?? new Set<string>();
    group.add(path);
    paths.set(key, group);
  }
  for (const layer of [prior, graph]) {
    for (const mod of layer?.modules ?? []) {
      if (options.module && options.module !== mod.id) continue;
      modules.set(mod.id, { ...mod, sections: mod.sections ?? modules.get(mod.id)?.sections });
      for (const path of mod.files) add(path);
    }
  }
  for (const path of plan?.files ?? []) {
    const id = moduleId(path);
    if (!modules.has(id)) modules.set(id, { id, name: id, files: [] });
    entries.set(path, { path, change: 'planned' });
    add(path);
  }
  const statuses: Record<FileChange['status'], ChangeKind> = {
    A: 'added',
    M: 'modified',
    T: 'modified',
    D: 'removed',
    R: 'moved'
  };
  for (const { path, status, previous } of comparison?.changes ?? []) {
    if (modules.has(moduleId(path))) add(path);
    entries.set(path, { path, previous, change: statuses[status] });
    if (!previous) continue;
    const from = modules.get(moduleId(previous));
    if (!from) continue;
    const same =
      from.id === moduleId(path) &&
      locations(from, previous, depth).join('\0') === locations(from, path, depth).join('\0');
    if (same) paths.get(from.id)?.delete(previous);
    else {
      add(previous);
      entries.set(previous, { path: previous, change: 'moved', movedTo: path });
    }
  }
  const beforeIds = new Set(prior?.modules.map((m) => m.id));
  const afterIds = new Set(graph.modules.map((m) => m.id));
  const results: ModuleTree[] = [];
  const skipped = new Set([...(prior?.skipped ?? []), ...graph.skipped]);
  for (const [id, files] of paths) {
    const mod = modules.get(id)!;
    const root: ModuleTree = section(id, mod.name);
    const byId = new Map<string, Section>();
    for (const path of [...files].sort()) {
      const file: TreeFile = { ...entries.get(path), path };
      let current: Section = root;
      if (file.change) current.counts[file.change]++;
      for (const name of locations(mod, path, depth)) {
        const key = current.id + '/' + encodeURIComponent(name);
        let child = byId.get(key);
        if (!child) {
          child = section(key, name);
          current.children.push(child);
          byId.set(key, child);
        }
        if (file.change) child.counts[file.change]++;
        current = child;
      }
      current.files.push(file);
      if (depth === 3 && !file.movedTo) {
        const old = file.previous ?? path;
        const left = prior?.outlines?.[old];
        const right = graph.outlines?.[path];
        if (!skipped.has(old) && !skipped.has(path) && (left || right)) {
          file.members = members(
            file.change === 'added' ? [] : left,
            file.change === 'removed' ? [] : right
          );
        }
      }
    }
    if (comparison)
      root.state = !beforeIds.has(id)
        ? 'added'
        : !afterIds.has(id)
          ? 'removed'
          : changeCount(root.counts)
            ? 'internal'
            : undefined;
    else if (plan && changeCount(root.counts)) root.state = 'planned';
    results.push(root);
  }
  return results;
}

export function fileCount(node: Section): number {
  return node.files.length + node.children.reduce((n, child) => n + fileCount(child), 0);
}

export function compactStructure(node: ModuleTree): object {
  return {
    id: node.id,
    name: node.name,
    state: node.state,
    counts: node.counts,
    fileCount: fileCount(node),
    children: node.children.map(compactStructure)
  };
}
