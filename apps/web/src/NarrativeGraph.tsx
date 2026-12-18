import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance
} from '@xyflow/react';
import type {
  NarrativeEdge,
  NarrativeNode,
  SourceRange
} from '@shishan/protocol';
import {
  GRAPH_NODE_WIDTH,
  GRAPH_NODE_HEIGHT,
  MAX_GRAPH_NODES,
  layoutWithDagre,
  needsLargeGraphLayout,
  prepareGraph,
  resolveLargeGraphLayout,
  type GraphPosition
} from './graph-layout.js';
import { useI18n, type MessageKey } from './i18n.js';
import { GraphCard } from './GraphCard.js';
import { NarrativeNodeInspector } from './NarrativeNodeInspector.js';
import { narrativeTitle, readingViewport } from './graph-reading.js';

interface NarrativeGraphProps {
  narrative: NarrativeNode;
  onSelectSource(range: SourceRange): void;
}

interface NarrativeCardProps {
  narrative: NarrativeNode;
  selected: boolean;
  onInspect(node: NarrativeNode, trigger: HTMLButtonElement): void;
}

const kindLabelKeys: Record<NarrativeNode['kind'], MessageKey> = {
  function: 'narrative.kind.function',
  step: 'narrative.kind.step',
  branch: 'narrative.kind.branch',
  loop: 'narrative.kind.loop',
  call: 'narrative.kind.call',
  error: 'narrative.kind.error',
  async: 'narrative.kind.async'
};

function NarrativeCard({ narrative, selected, onInspect }: NarrativeCardProps) {
  const { t } = useI18n();
  return (
    <GraphCard
      title={narrativeTitle(narrative)}
      summary={narrative.summary}
      kindLabel={t(kindLabelKeys[narrative.kind])}
      className={'narrative-card kind-' + narrative.kind}
      selected={selected}
      onInspect={(trigger) => onInspect(narrative, trigger)}
    />
  );
}

function edgeLabel(
  kind: NarrativeEdge['kind'],
  t: (key: MessageKey) => string,
  label?: string
): string {
  if (label) {
    return label;
  }
  switch (kind) {
    case 'true':
      return t('edge.yes');
    case 'false':
      return t('edge.otherwise');
    case 'body':
      return t('edge.repeat');
    case 'exit':
      return t('edge.continue');
    default:
      return '';
  }
}

export const NarrativeGraph = memo(function NarrativeGraph({
  narrative,
  onSelectSource
}: NarrativeGraphProps) {
  const { t } = useI18n();
  const canvas = useRef<HTMLDivElement>(null);
  const graph = useRef<ReactFlowInstance | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const inspect = useCallback(
    (node: NarrativeNode, button: HTMLButtonElement) => {
      trigger.current = button;
      setSelectedId(node.id);
    },
    []
  );
  const close = useCallback(() => {
    setSelectedId('');
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const model = useMemo(() => prepareGraph(narrative), [narrative]);
  const fallbackPositions = useMemo(() => layoutWithDagre(model), [model]);
  const [largePositions, setLargePositions] = useState<
    ReadonlyMap<string, GraphPosition> | undefined
  >();
  const [layoutStatus, setLayoutStatus] = useState<
    'dagre' | 'loading' | 'elk' | 'fallback'
  >('dagre');

  useEffect(() => {
    let active = true;
    setLargePositions(undefined);
    if (!needsLargeGraphLayout(model)) {
      setLayoutStatus('dagre');
      return () => {
        active = false;
      };
    }

    setLayoutStatus('loading');
    void resolveLargeGraphLayout(model, async () => {
      const { layoutWithElk } = await import('./elk-layout.js');
      return layoutWithElk(model);
    }).then((result) => {
      if (active) {
        setLargePositions(result.positions);
        setLayoutStatus(result.engine);
      }
    });
    return () => {
      active = false;
    };
  }, [model]);

  const positions = largePositions ?? fallbackPositions;
  const selected = model.narratives.find((node) => node.id === selectedId);
  const focusEntry = useCallback(
    (instance: ReactFlowInstance) => {
      graph.current = instance;
      const bounds = canvas.current?.getBoundingClientRect();
      if (bounds)
        void instance.setViewport(
          readingViewport(
            positions,
            narrative.id,
            GRAPH_NODE_WIDTH,
            GRAPH_NODE_HEIGHT,
            bounds.width,
            bounds.height
          )
        );
    },
    [positions, narrative.id]
  );
  const nodes = useMemo<Node[]>(
    () =>
      model.narratives.map((item) => ({
        id: item.id,
        position: positions.get(item.id) ?? { x: 0, y: 0 },
        focusable: false,
        style: {
          width: GRAPH_NODE_WIDTH,
          border: 'none',
          background: 'transparent',
          padding: 0
        },
        data: {
          label: (
            <NarrativeCard
              narrative={item}
              selected={item.id === selectedId}
              onInspect={inspect}
            />
          )
        }
      })),
    [model.narratives, inspect, positions, selectedId]
  );
  const edges = useMemo<Edge[]>(
    () =>
      model.edges.map((item) => ({
        id: item.id,
        source: item.source,
        target: item.target,
        label: edgeLabel(
          item.kind,
          t,
          item.kind === 'next' &&
            item.label ===
              model.narratives.find((node) => node.id === item.source)?.fields
                .label?.[0]
            ? undefined
            : item.label
        ),
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed },
        className: 'edge-' + item.kind,
        labelStyle: {
          fill: '#54615b',
          fontSize: 13,
          fontWeight: 650
        },
        style: { strokeWidth: 1.8 }
      })),
    [model.edges, t]
  );

  return (
    <div
      ref={canvas}
      className="graph-canvas"
      data-testid="narrative-graph"
      data-layout-engine={layoutStatus}
      data-visible-nodes={model.narratives.length}
    >
      <ReactFlow
        key={narrative.id + ':' + layoutStatus}
        nodes={nodes}
        edges={edges}
        onInit={focusEntry}
        minZoom={0.08}
        maxZoom={1.5}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
      >
        <Background
          color="#d5ddd7"
          gap={22}
          size={1}
          variant={BackgroundVariant.Dots}
        />
        {model.narratives.length > 8 ? (
          <MiniMap
            pannable
            zoomable
            nodeColor="#a9b9af"
            maskColor="rgba(246, 248, 244, 0.82)"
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
      {selected ? (
        <NarrativeNodeInspector
          node={selected}
          onClose={close}
          onSelectSource={onSelectSource}
        />
      ) : null}
      {layoutStatus === 'loading' ? (
        <div className="graph-limit">{t('graph.optimizing')}</div>
      ) : null}
      {layoutStatus === 'fallback' ? (
        <div className="graph-limit">{t('graph.fallback')}</div>
      ) : null}
      {model.truncated ? (
        <div className="graph-limit graph-limit-truncated">
          {t('graph.truncated', { count: MAX_GRAPH_NODES })}
        </div>
      ) : null}
    </div>
  );
});
