import type { NarrativeNode } from '@shishan/protocol';
import type { GraphPosition } from './graph-layout.js';

// @shishan function choose-node-title
// @summary 为流程节点选择简短标题：优先使用作者写的标签，否则摘取摘要开头；完整解释仍保留在详情中。
// @input 一个函数或步骤的叙事记录。
// @output 用于扫描流程的标题，不生成源码没有提供的解释。
export function narrativeTitle(node: NarrativeNode): string {
  const label = node.fields.label?.find((value) => value.trim());
  if (label) return label.trim();
  const summary = node.summary.trim();
  if (!summary) return node.name ?? node.localId;
  const first = summary.split(/[。！？\n]|(?<=[.!?])\s/)[0] ?? summary;
  const characters = Array.from(first);
  const limit = /[\p{Script=Han}]/u.test(first) ? 26 : 64;
  return characters.length > limit
    ? characters.slice(0, limit).join('').trimEnd() + '…'
    : first;
}

// @shishan function position-readable-flow
// @summary 小流程在可读字号下居中显示；长流程先显示入口，避免为了装下全部节点而把文字缩得过小。
// @input 节点位置、卡片尺寸和当前画布大小。
// @output 阅读视图的平移和缩放；查看全图是另一项由用户主动选择的操作。
export function readingViewport(
  positions: ReadonlyMap<string, GraphPosition>,
  entryId: string,
  nodeWidth: number,
  nodeHeight: number,
  width: number,
  height: number,
  direction: 'TB' | 'LR' = 'TB'
): { x: number; y: number; zoom: number } {
  const points = [...positions.values()];
  const entry = positions.get(entryId) ?? { x: 0, y: 0 };
  const left = Math.min(...points.map((point) => point.x), entry.x);
  const top = Math.min(...points.map((point) => point.y), entry.y);
  const right =
    Math.max(...points.map((point) => point.x), entry.x) + nodeWidth;
  const bottom =
    Math.max(...points.map((point) => point.y), entry.y) + nodeHeight;
  const fit = Math.min(
    (width - 64) / (right - left),
    (height - 128) / (bottom - top),
    1
  );
  if (fit >= 0.85) {
    return {
      x: (width - (right + left) * fit) / 2,
      y: (height - (bottom + top) * fit) / 2 + 12,
      zoom: fit
    };
  }
  const zoom = Math.max(0.6, Math.min(1, (width - 40) / nodeWidth));
  return {
    x:
      direction === 'LR'
        ? 32 - entry.x * zoom
        : width / 2 - (entry.x + nodeWidth / 2) * zoom,
    y:
      direction === 'LR'
        ? height / 2 - (entry.y + nodeHeight / 2) * zoom
        : 76 - entry.y * zoom,
    zoom
  };
}
