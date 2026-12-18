import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ProjectNarrativeFlow, ProjectNarrativeNode } from '@shishan/protocol';
import './reader.css';

// @shishan function read-linear-flow
// @label 按连线排出阅读顺序
// @summary 从唯一的起点沿连线走到终点。遇到分支、环或断开的节点时保留关系图，避免让两条路径看起来像先后执行的步骤。
export function linearSteps(flow: ProjectNarrativeFlow) {
  if (flow.edges.length !== flow.nodes.length - 1) return;
  const nodes = new Map(flow.nodes.map((node) => [node.id, node]));
  const next = new Map(flow.edges.map((edge) => [edge.source, edge.target]));
  const targets = new Set(flow.edges.map((edge) => edge.target));
  if (next.size !== flow.edges.length || targets.size !== flow.edges.length) return;
  const steps: ProjectNarrativeNode[] = [];
  let node = flow.nodes.find((item) => !targets.has(item.id));
  while (node) {
    steps.push(node);
    nodes.delete(node.id);
    const id = next.get(node.id);
    node = id === undefined ? undefined : nodes.get(id);
  }
  return steps.length === flow.nodes.length ? steps : undefined;
}

interface ReaderProps {
  steps: ProjectNarrativeNode[];
  selected: string;
  onChange(id: string): void;
  renderExtra(node: ProjectNarrativeNode): ReactNode;
}

// @shishan function open-flow-step
// @label 原地展开步骤
// @summary 选中标题后，在这一步下面显示说明和可用操作。方向键沿流程移动，Esc 收起后焦点留在原来的标题上。
export function FlowReader({ steps, selected, onChange, renderExtra }: ReaderProps) {
  const list = useRef<HTMLOListElement>(null);
  const prefix = useId();
  useLayoutEffect(() => {
    const current = list.current?.querySelector<HTMLElement>('.step-open');
    if (!current) return;
    const viewport = current.closest('.reader-scroll');
    if (viewport && current.offsetHeight > viewport.clientHeight) {
      current.scrollIntoView({ block: 'start' });
    } else {
      current.scrollIntoView({ block: 'nearest' });
    }
  }, [selected]);
  return (
    <ol
      className="step-list"
      ref={list}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
        const target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        if (event.key === 'Escape' && selected) {
          list.current?.querySelector<HTMLButtonElement>('.step-open .step-title')?.focus();
          onChange('');
          event.preventDefault();
          return;
        }
        if (!target.matches('.step-title')) return;
        const index = Number(target.dataset.index);
        const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: steps.length - 1 }[
          event.key
        ];
        if (typeof to !== 'number') return;
        event.preventDefault();
        const step = steps[to];
        if (!step) return;
        list.current?.querySelectorAll<HTMLButtonElement>('.step-title')[to]?.focus();
        if (selected) onChange(step.id);
      }}
    >
      {steps.map((node, index) => {
        const open = node.id === selected;
        const id = prefix + '-' + index;
        return (
          <li key={node.id} className={open ? 'step-open' : ''}>
            <button
              type="button"
              className="step-title"
              data-index={index}
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              onClick={() => onChange(open ? '' : node.id)}
            >
              <span className="step-index" aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span>{node.label}</span>
              {!open && (
                <span className="step-peek" aria-hidden="true">
                  {node.summary}
                </span>
              )}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="m4 6 4 4 4-4"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {open && (
              <div className="step-body" id={id}>
                <p>{node.summary}</p>
                {renderExtra(node)}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
