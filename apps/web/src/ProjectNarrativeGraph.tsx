import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance
} from '@xyflow/react';
import type {
  ProjectNarrativeEdge,
  ProjectNarrativeFlow,
  ProjectNarrativeNode
} from '@shishan/protocol';
import {
  PROJECT_NODE_WIDTH,
  PROJECT_NODE_HEIGHT,
  layoutProjectFlow
} from './project-graph-layout.js';
import { useI18n, type MessageKey } from './i18n.js';
import { GraphCard } from './GraphCard.js';
import { readingViewport } from './graph-reading.js';

interface ProjectNarrativeGraphProps {
  flow: ProjectNarrativeFlow;
  selectedNodeId?: string;
  onInspect(node: ProjectNarrativeNode): void;
}

interface ProjectCardProps {
  node: ProjectNarrativeNode;
  selected: boolean;
  onInspect(node: ProjectNarrativeNode): void;
}

const kindLabelKeys: Record<ProjectNarrativeNode['kind'], MessageKey> = {
  entry: 'node.kind.entry',
  module: 'node.kind.module',
  process: 'node.kind.process',
  decision: 'node.kind.decision',
  error: 'node.kind.error',
  output: 'node.kind.output',
  external: 'node.kind.external'
};

const NARROW_GRAPH_QUERY = '(max-width: 760px)';

function narrowProjectGraph(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia(NARROW_GRAPH_QUERY).matches
  );
}

function useNarrowProjectGraph(): boolean {
  const [narrow, setNarrow] = useState(narrowProjectGraph);

  useEffect(() => {
    const media = window.matchMedia(NARROW_GRAPH_QUERY);
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);

  return narrow;
}

function ProjectCard({ node, selected, onInspect }: ProjectCardProps) {
  const { t } = useI18n();
  return (
    <GraphCard
      title={node.label}
      summary={node.summary}
      kindLabel={t(kindLabelKeys[node.kind])}
      className={'project-card project-kind-' + node.kind}
      selected={selected}
      onInspect={() => onInspect(node)}
    />
  );
}

function edgeLabel(
  edge: ProjectNarrativeEdge,
  t: (key: MessageKey) => string
): string {
  if (edge.label) {
    return edge.label;
  }
  switch (edge.kind) {
    case 'true':
      return t('edge.yes');
    case 'false':
      return t('edge.no');
    case 'calls':
      return t('edge.calls');
    case 'error':
      return t('edge.failure');
    case 'data':
      return t('edge.data');
    default:
      return '';
  }
}

export const ProjectNarrativeGraph = memo(function ProjectNarrativeGraph({
  flow,
  selectedNodeId,
  onInspect
}: ProjectNarrativeGraphProps) {
  const { t } = useI18n();
  const narrow = useNarrowProjectGraph();
  const canvas = useRef<HTMLDivElement>(null);
  const graph = useRef<ReactFlowInstance | null>(null);
  const positions = useMemo(
    () => layoutProjectFlow(flow, narrow ? 'TB' : 'LR'),
    [flow, narrow]
  );
  const entryNode = useMemo(
    () =>
      flow.nodes.find(
        (node) => !flow.edges.some((edge) => edge.target === node.id)
      ) ?? flow.nodes[0],
    [flow.edges, flow.nodes]
  );
  const focusEntry = useCallback(
    (instance: ReactFlowInstance) => {
      graph.current = instance;
      if (!entryNode) {
        return;
      }
      const bounds = canvas.current?.getBoundingClientRect();
      if (!bounds) {
        return;
      }
      void instance.setViewport(
        readingViewport(
          positions,
          entryNode.id,
          PROJECT_NODE_WIDTH,
          PROJECT_NODE_HEIGHT,
          bounds.width,
          bounds.height,
          narrow ? 'TB' : 'LR'
        )
      );
    },
    [entryNode, narrow, positions]
  );
  const nodes = useMemo<Node[]>(
    () =>
      flow.nodes.map((item) => ({
        id: item.id,
        position: positions.get(item.id) ?? { x: 0, y: 0 },
        sourcePosition: narrow ? Position.Bottom : Position.Right,
        targetPosition: narrow ? Position.Top : Position.Left,
        focusable: false,
        style: {
          width: PROJECT_NODE_WIDTH,
          border: 'none',
          background: 'transparent',
          padding: 0
        },
        className: item.id === selectedNodeId ? 'project-node-selected' : '',
        data: {
          label: (
            <ProjectCard
              node={item}
              selected={item.id === selectedNodeId}
              onInspect={onInspect}
            />
          )
        }
      })),
    [flow.nodes, onInspect, positions, selectedNodeId, narrow]
  );
  const edges = useMemo<Edge[]>(
    () =>
      flow.edges.map((item) => ({
        id: item.id,
        source: item.source,
        target: item.target,
        label: edgeLabel(item, t),
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed },
        className: 'project-edge-' + item.kind,
        labelStyle: {
          fill: '#506058',
          fontSize: 13,
          fontWeight: 700
        },
        style: { strokeWidth: 2 }
      })),
    [flow.edges, t]
  );

  return (
    <div
      ref={canvas}
      className="project-graph-canvas"
      data-testid="project-narrative-graph"
      data-flow-id={flow.id}
      data-visible-nodes={flow.nodes.length}
    >
      <ReactFlow
        key={flow.id + (narrow ? ':narrow' : ':wide')}
        nodes={nodes}
        edges={edges}
        onInit={focusEntry}
        minZoom={0.12}
        maxZoom={1.6}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
      >
        <Background
          color="#ced9d1"
          gap={22}
          size={1}
          variant={BackgroundVariant.Dots}
        />
        {!narrow && flow.nodes.length > 8 ? (
          <MiniMap
            pannable
            zoomable
            nodeColor="#829b8a"
            maskColor="rgba(244, 247, 242, 0.82)"
          />
        ) : null}
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="graph-reading-tools">
        <button
          type="button"
          onClick={() => {
            if (graph.current) focusEntry(graph.current);
          }}
        >
          {t('graph.readable')}
        </button>
        <button
          type="button"
          onClick={() => {
            void graph.current?.fitView({
              padding: 0.15,
              minZoom: 0.08,
              maxZoom: 1
            });
          }}
        >
          {t('graph.fitAll')}
        </button>
      </div>
    </div>
  );
});
