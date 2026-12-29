import type { FileAnalysis } from '@shishan/protocol';
import { forwardCandidates, functionExports } from './function-exports.js';

// Bounds apply per original exported name. A wide star fan-out needs a separate
// budget because every path could be short. Never accept the first partial result.
const MAX_HOPS = 32;
const MAX_EDGES = 256;

type Target = { kind: 'target'; file: FileAnalysis; name: string; local: string };
type Review = { kind: 'review'; paths: string[]; reason: string };
type Resolution = Target | Review | undefined;

function review(path: string, reason: string, paths = [path]): Review {
  return { kind: 'review', paths, reason: path + ': ' + reason };
}

// @shishan function resolve-forwarded-export
// @summary 从原路径的公开名称出发，每经过一次转发就按所在目录解析目标，并换成目标真正导出的名称。
// @output 唯一的实现、需复核的证据缺口，或没有转发此名称。缺失的候选也会记入后续更新范围。
export function resolveForward(
  modules: ReadonlyMap<string, FileAnalysis>,
  source: FileAnalysis,
  exported: string,
  inputs: Set<string>
): Resolution {
  const active = new Set<string>();
  let edges = 0;

  function visit(file: FileAnalysis, name: string, depth: number): Resolution {
    const path = file.path;
    const facts = functionExports.get(file);
    if (!facts || file.syntaxError) return review(path, 'Check the syntax and exports for ' + name + '.');
    const named = facts.names.has(name);
    const routes = facts.forwards.filter((edge) =>
      named ? edge.exported === name : !edge.exported && name !== 'default'
    );
    if (!routes.length) {
      // At the origin a local export has its own ordinary same-file comparison.
      if (!depth || !named) return;
      const local = facts.localNames.get(name);
      if (!local || facts.functions.get(name)?.length !== 1)
        return review(path, 'Cannot verify one exported function for ' + name + '.');
      return { kind: 'target', file, name, local };
    }
    if (named && (routes.length !== 1 || facts.functions.has(name)))
      return review(path, 'Ambiguous explicit export for ' + name + '.');
    if (depth >= MAX_HOPS) return review(path, 'Forwarding depth limit of ' + MAX_HOPS + ' reached.');
    edges += routes.length;
    if (edges > MAX_EDGES) return review(path, 'Forwarding edge limit of ' + MAX_EDGES + ' exceeded.');

    // The same file can legally appear twice under different exported names.
    const key = path + '\0' + name;
    active.add(key);
    try {
      let match: Target | undefined;
      for (const edge of routes) {
        const ref = edge.reference;
        const imported = edge.imported ?? name;
        if (!ref.startsWith('./') && !ref.startsWith('../'))
          return review(path, 'Cannot resolve ' + ref + ' as a static relative export for ' + name + '.');
        const targets: string[] = [];
        for (const candidate of forwardCandidates(path, ref)) {
          inputs.add(candidate);
          if (modules.has(candidate)) targets.push(candidate);
        }
        if (!targets.length) return review(path, 'Missing target ' + ref + ' for ' + name + '.');
        if (targets.length !== 1)
          return review(path, 'Ambiguous target ' + ref + ' for ' + name + ': ' + targets.join(', ') + '.', targets);
        const target = targets[0]!;
        if (active.has(target + '\0' + imported))
          return review(path, 'Forwarding cycle through ' + target + ' for ' + imported + '.');
        const result = visit(modules.get(target)!, imported, depth + 1);
        if (!result) {
          // A star can be unrelated. A named export promises that the symbol exists.
          if (edge.exported) return review(target, 'Missing export ' + imported + ' via ' + ref + '.');
          continue;
        }
        if (result.kind === 'review') return result;
        // Two star paths may expose distinct aliases of the very same declaration.
        if (match && (match.file !== result.file || match.local !== result.local))
          return review(path, 'Ambiguous star export for ' + name + ' via ' +
            routes.map((route) => route.reference).join(', ') + '.');
        match = result;
      }
      return match;
    } finally {
      active.delete(key);
    }
  }

  return visit(source, exported, 0);
}
