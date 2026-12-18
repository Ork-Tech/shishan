import { useEffect, useRef } from 'react';
import type { NarrativeNode, SourceRange } from '@shishan/protocol';
import { narrativeTitle } from './graph-reading.js';
import { useI18n, type MessageKey } from './i18n.js';

// @shishan function read-node-explanation
// @summary 固定显示用户选中的函数或步骤说明，补充输入输出等信息，并让实现细节直接定位到对应源码。
// @note 有实现细节的节点会列出每条说明覆盖的行。
export function NarrativeNodeInspector({
  node,
  onClose,
  onSelectSource
}: {
  node: NarrativeNode;
  onClose(): void;
  onSelectSource(range: SourceRange): void;
}) {
  const { t } = useI18n();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, [node.id]);
  return (
    <aside
      className="project-node-inspector narrative-node-inspector"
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
          <h2>{narrativeTitle(node)}</h2>
        </div>
        <button
          ref={close}
          className="inspector-close"
          type="button"
          onClick={onClose}
          aria-label={t('inspector.close')}
        >
          ×
        </button>
      </header>
      <NarrativeContent node={node} onSelectSource={onSelectSource} />
      <footer>
        <button type="button" onClick={() => onSelectSource(node.source)}>
          {t('inspector.openSource')}
        </button>
      </footer>
    </aside>
  );
}

export function NarrativeContent({
  node,
  onSelectSource,
  inline = false
}: {
  node: NarrativeNode;
  onSelectSource(range: SourceRange): void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const fields = ['input', 'output', 'condition', 'target', 'failure', 'resume', 'effect', 'note'];
  return (
    <div className="inspector-content">
      <p className="inspector-summary">{node.summary || t('summary.missing')}</p>
      <dl className="node-facts">
        {fields.flatMap((field) =>
          (node.fields[field] ?? []).map((value, index) => (
            <div key={field + index}>
              <dt>{t(('field.' + field) as MessageKey)}</dt>
              <dd>{value}</dd>
            </div>
          ))
        )}
      </dl>
      {node.details.length > 0 ? (
        <section className="inspector-detail-list">
          <h3>
            {t('inspector.implementation')} · {node.details.length}
          </h3>
          {node.details.map((detail) => (
            <button type="button" key={detail.id} onClick={() => onSelectSource(detail.source)}>
              <strong>{detail.summary}</strong>
              <small>
                L{detail.source.start.line + 1}–{detail.source.end.line + 1} ·{' '}
                {t('details.coveredStatements', {
                  count: detail.coveredStatements
                })}
              </small>
            </button>
          ))}
        </section>
      ) : null}
      {!inline && (
        <code className="node-source-reference">
          {node.source.path} · {node.name ?? node.localId}
        </code>
      )}
    </div>
  );
}
