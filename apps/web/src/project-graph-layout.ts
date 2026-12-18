import Dagre from '@dagrejs/dagre';
import type { ProjectNarrativeFlow } from '@shishan/protocol';
import type { GraphPosition } from './graph-layout.js';

export const PROJECT_NODE_WIDTH = 276;
export const PROJECT_NODE_HEIGHT = 104;
export type ProjectFlowDirection = 'LR' | 'TB';

// @shishan function layout-project-flow
// @summary 为项目流程的标题卡片安排位置，宽屏横向阅读，窄屏纵向阅读；解释在预览或详情中展开。
// @input bounded project narrative flow
// @output stable node positions for the interactive overview
export function layoutProjectFlow(
  flow: ProjectNarrativeFlow,
  direction: ProjectFlowDirection = 'LR'
): ReadonlyMap<string, GraphPosition> {
  const graph = new Dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: direction,
    ranksep: 92,
    nodesep: 54,
    marginx: 36,
    marginy: 36
  });

  for (const node of flow.nodes) {
    graph.setNode(node.id, {
      width: PROJECT_NODE_WIDTH,
      height: PROJECT_NODE_HEIGHT
    });
  }
  for (const edge of flow.edges) {
    const label = edge.label ?? '';
    const labelWidth = Array.from(label).reduce(
      (sum, character) => sum + (/[^\x00-\x7F]/.test(character) ? 13 : 7),
      24
    );
    graph.setEdge(edge.source, edge.target, { width: labelWidth, height: 24 });
  }
  Dagre.layout(graph);

  return new Map(
    flow.nodes.map((node) => {
      const position = graph.node(node.id) as { x: number; y: number };
      return [
        node.id,
        {
          x: position.x - PROJECT_NODE_WIDTH / 2,
          y: position.y - PROJECT_NODE_HEIGHT / 2
        }
      ];
    })
  );
}
