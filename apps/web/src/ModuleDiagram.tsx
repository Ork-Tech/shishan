import Dagre from '@dagrejs/dagre';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { linkKey, type ModuleInfo, type Link } from '@shishan/protocol/architecture';
import { changeCount, type ModuleTree } from '@shishan/protocol/structure';

type Point = { x: number; y: number };

function connector(points: Point[]) {
  const [start, ...rest] = points;
  if (!start) return '';
  let path = 'M' + start.x + ',' + start.y;
  for (const [i, p] of rest.entries()) {
    const next = rest[i + 1];
    path += next
      ? ' Q' + p.x + ',' + p.y + ' ' + (p.x + next.x) / 2 + ',' + (p.y + next.y) / 2
      : ' L' + p.x + ',' + p.y;
  }
  return path;
}

function layout(modules: ModuleInfo[], links: Link[], available: number) {
  const narrow = available < 665;
  const width = narrow ? Math.max(92, Math.min(152, Math.floor((available - 56) / 2.5))) : 166;
  const height = 72;
  const graph = new Dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: narrow ? 'TB' : 'LR',
    ranksep: narrow ? 44 : 72,
    nodesep: narrow ? 9 : 34,
    edgesep: narrow ? 8 : 20,
    marginx: narrow ? 4 : 10,
    marginy: 16
  });
  // Use opaque keys even for paths such as "__proto__".
  const key = (id: string) => 'module:' + id;
  for (const node of modules) graph.setNode(key(node.id), { width, height });
  for (const edge of links) graph.setEdge(key(edge.from), key(edge.to), {});
  Dagre.layout(graph);
  return {
    width,
    height,
    bounds: graph.graph(),
    nodes: modules.map((node) => ({ ...node, ...graph.node(key(node.id)) })),
    edges: links.map((edge) => ({
      ...edge,
      d: connector(graph.edge(key(edge.from), key(edge.to)).points)
    }))
  };
}

interface Props {
  trees: Map<string, ModuleTree>;
  modules: ModuleInfo[];
  links: Link[];
  selected: string;
  onSelect(id: string): void;
  status(id: string): string;
  edits: (Link & { action: string })[];
  lang: 'en' | 'zh-CN';
}

// @shishan function architecture-diagram
// @summary 将导入方连向被引用的模块。大图先展示选中模块的相邻关系，所有模块仍可从下方列表进入。
export function ModuleDiagram({
  modules,
  links,
  selected,
  onSelect,
  status,
  edits,
  lang,
  trees
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(900);
  const prefix = useId();
  const zh = lang === 'zh-CN';
  useLayoutEffect(() => {
    const size = new ResizeObserver((entries) => {
      const width = entries[0]!.contentRect.width;
      if (width) setAvailable(width);
    });
    size.observe(panel.current!);
    return () => size.disconnect();
  }, []);
  const { diagram, extra, limited } = useMemo(() => {
    const limited = links.length > 32 || modules.length > 24;
    const shown = limited
      ? links.filter((l) => l.from === selected || l.to === selected).slice(0, 12)
      : links;
    const visible = new Set(shown.flatMap((l) => [l.from, l.to]));
    const placed = modules.filter((node) => visible.has(node.id));
    return {
      diagram: placed.length ? layout(placed, shown, available) : undefined,
      extra: modules.filter((m) => !visible.has(m.id)),
      limited
    };
  }, [modules, links, selected, available]);
  const styleOf = (edge: Link) =>
    edits.find((e) => linkKey(e) === linkKey(edge))?.action ??
    (edge.from === selected || edge.to === selected ? 'active' : 'plain');
  const label = (node: ModuleInfo) => {
    const item = trees.get(node.id);
    const count = item && changeCount(item.counts);
    const delta =
      item?.state === 'added'
        ? zh
          ? '新增模块'
          : 'New module'
        : item?.state === 'removed'
          ? zh
            ? '删除模块'
            : 'Removed module'
          : item?.state === 'planned'
            ? zh
              ? '计划涉及 ' + count + ' 个路径'
              : count + ' planned'
            : item?.state === 'internal'
              ? zh
                ? '内部变动 · ' + count
                : count + ' changed paths'
              : undefined;
    return (
      <>
        <strong>{node.name === node.id ? node.id.split('/').pop() : node.name}</strong>
        <small className={item?.state}>
          {delta ??
            (node.id === node.name || available < 420
              ? zh
                ? node.files.length + ' 个文件'
                : node.files.length + (node.files.length === 1 ? ' file' : ' files')
              : node.id)}
        </small>
      </>
    );
  };
  return (
    <div ref={panel} className="arch-map">
      {diagram && (
        <>
          <div className="arch-subheading">
            {limited
              ? zh
                ? '相邻依赖'
                : 'Adjacent imports'
              : zh
                ? '模块依赖'
                : 'Module dependencies'}
            <span>{zh ? '引用方 → 依赖项' : 'Importer → dependency'}</span>
          </div>
          <div className="arch-scroll">
            <div
              className="arch-canvas"
              style={{ width: diagram.bounds.width, height: diagram.bounds.height }}
            >
              <svg width={diagram.bounds.width} height={diagram.bounds.height} aria-hidden="true">
                <defs>
                  {['plain', 'active', 'add', 'remove'].map((kind) => (
                    <marker
                      id={prefix + kind}
                      key={kind}
                      viewBox="0 0 10 10"
                      markerWidth="7"
                      markerHeight="7"
                      refX="10"
                      refY="5"
                      orient="auto-start-reverse"
                    >
                      <path d="M0 0L10 5L0 10Z" className={kind} fill="currentColor" />
                    </marker>
                  ))}
                </defs>
                {diagram.edges.map((edge) => (
                  <path
                    key={linkKey(edge)}
                    d={edge.d}
                    className={styleOf(edge)}
                    stroke="currentColor"
                    strokeWidth="1.6"
                    fill="none"
                    markerEnd={'url(#' + prefix + styleOf(edge) + ')'}
                  />
                ))}
              </svg>
              {diagram.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className={'arch-node ' + status(node.id)}
                  title={node.id}
                  aria-pressed={selected === node.id}
                  style={{
                    left: node.x - diagram.width / 2,
                    top: node.y - diagram.height / 2,
                    width: diagram.width,
                    height: diagram.height
                  }}
                  onClick={() => onSelect(node.id)}
                >
                  {label(node)}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {extra.length > 0 && (
        <>
          <div className="arch-subheading">
            {diagram ? (zh ? '其他模块' : 'Other modules') : zh ? '模块' : 'Modules'}
          </div>
          <div className="arch-extra">
            {extra.map((node) => (
              <button
                key={node.id}
                type="button"
                className={'arch-node ' + status(node.id)}
                title={node.id}
                aria-pressed={selected === node.id}
                onClick={() => onSelect(node.id)}
              >
                {label(node)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
