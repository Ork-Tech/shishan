import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type {
  NarrativeNode,
  ProjectNarrativeFlow,
  ProjectNarrativeNode,
  SourceRange
} from '@shishan/protocol';
import { useI18n } from './i18n.js';
import { narrativeDetails, narrativeOutline, projectNodeRelations } from './narrative-levels.js';

type InspectorLevel = 'overview' | 'flow' | 'implementation';

interface ProjectNodeInspectorProps {
  flow: ProjectNarrativeFlow;
  node: ProjectNarrativeNode;
  narrative?: NarrativeNode;
  onClose(): void;
  onNavigate(id: string): void;
  onSelectSource(range: SourceRange): void;
  onOpenFunction(node: ProjectNarrativeNode): void;
}

const narrativeKindKeys = {
  function: 'narrative.kind.function',
  step: 'narrative.kind.step',
  branch: 'narrative.kind.branch',
  loop: 'narrative.kind.loop',
  call: 'narrative.kind.call',
  error: 'narrative.kind.error',
  async: 'narrative.kind.async'
} as const;

const inspectorLevelKeys = {
  overview: 'inspector.overview',
  flow: 'inspector.flow',
  implementation: 'inspector.implementation'
} as const;

// @shishan function project-node-inspector
// @summary 点开节点后可以沿连线跳到前后步骤，也可以查看当前函数已有的步骤、实现细节和源码。
// @input selected project flow, node, and optional bound function narrative
// @output interactive progressive-detail panel with source navigation
export function ProjectNodeInspector({
  flow,
  node,
  narrative,
  onClose,
  onNavigate,
  onSelectSource,
  onOpenFunction
}: ProjectNodeInspectorProps) {
  const { t } = useI18n();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [requestedLevel, setLevel] = useState<InspectorLevel>('overview');
  const outline = useMemo(() => (narrative ? narrativeOutline(narrative) : []), [narrative]);
  const details = useMemo(() => (narrative ? narrativeDetails(narrative) : []), [narrative]);
  const relations = useMemo(() => projectNodeRelations(flow, node.id), [flow, node.id]);
  const sourceRange = node.source?.range;
  const levels: InspectorLevel[] = ['overview'];
  if (outline.length > 1 || details.length > 0) levels.push('flow');
  if (details.length > 0) levels.push('implementation');
  const level = levels.includes(requestedLevel) ? requestedLevel : 'overview';

  useEffect(() => setLevel('overview'), [node.id]);
  useEffect(() => {
    closeButton.current?.focus();
  }, [node.id]);

  return (
    <aside
      className="project-node-inspector"
      aria-label={t('inspector.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <div>
          <h2>{node.label}</h2>
        </div>
        <button
          ref={closeButton}
          className="inspector-close"
          type="button"
          aria-label={t('inspector.close')}
          onClick={onClose}
        >
          ×
        </button>
      </header>

      {levels.length > 1 && (
        <div className="inspector-levels" role="tablist" aria-label={t('inspector.level')}>
          {levels.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={level === item}
              className={level === item ? 'active' : ''}
              onClick={() => setLevel(item)}
            >
              {t(inspectorLevelKeys[item])}
            </button>
          ))}
        </div>
      )}

      <div className="inspector-content">
        {level === 'overview' ? (
          <div className="inspector-overview">
            <p className="inspector-summary">{node.summary}</p>
            {node.source ? (
              <section>
                <h3>{t('inspector.boundSource')}</h3>
                <code>
                  {node.source.path}
                  {node.source.symbol ? ' · ' + node.source.symbol : ''}
                </code>
              </section>
            ) : null}
            <dl className="project-relations" aria-label={t('inspector.relationships')}>
              {(['incoming', 'outgoing'] as const).map(
                (direction) =>
                  relations[direction].length > 0 && (
                    <div key={direction}>
                      <dt>
                        {t(direction === 'incoming' ? 'inspector.incoming' : 'inspector.outgoing')}
                      </dt>
                      <dd>
                        {relations[direction].map(
                          ({ edge, node: related }) =>
                            related && (
                              <button
                                type="button"
                                key={edge.id}
                                onClick={() => onNavigate(related.id)}
                              >
                                {related.label}
                              </button>
                            )
                        )}
                      </dd>
                    </div>
                  )
              )}
            </dl>
          </div>
        ) : null}

        {level === 'flow' && (
          <section className="inspector-flow-list">
            {outline.map(({ node: item, depth }) => (
              <button
                type="button"
                key={item.id}
                style={{ '--outline-depth': depth } as CSSProperties}
                onClick={() => onSelectSource(item.source)}
              >
                <span>{t(narrativeKindKeys[item.kind])}</span>
                <strong>{item.name ?? item.localId}</strong>
                <small>{item.summary}</small>
              </button>
            ))}
          </section>
        )}

        {level === 'implementation' && (
          <section className="inspector-detail-list">
            {details.map(({ detail, parent }) => (
              <button type="button" key={detail.id} onClick={() => onSelectSource(detail.source)}>
                <span>{parent.name ?? parent.localId}</span>
                <strong>{detail.summary}</strong>
                <small>
                  L{detail.source.start.line + 1} ·{' '}
                  {t('details.coveredStatements', {
                    count: detail.coveredStatements
                  })}
                </small>
              </button>
            ))}
          </section>
        )}
      </div>

      {(sourceRange || narrative) && (
        <footer>
          {sourceRange ? (
            <button type="button" onClick={() => onSelectSource(sourceRange)}>
              {t('inspector.openSource')}
            </button>
          ) : null}
          {narrative ? (
            <button type="button" onClick={() => onOpenFunction(node)}>
              {t(narrative.children.length ? 'inspector.openFunction' : 'inspector.readFunction')}
            </button>
          ) : null}
        </footer>
      )}
    </aside>
  );
}
