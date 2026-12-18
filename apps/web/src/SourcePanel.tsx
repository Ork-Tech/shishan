import { useEffect, useMemo, useRef, useState } from 'react';
import type { SourceRange } from '@shishan/protocol';
import { vscodeSourceUrl } from './editor-link.js';
import { useI18n } from './i18n.js';

interface SourcePanelProps {
  range?: SourceRange;
  wholeFile?: boolean;
  version?: string;
  staticSources?: Readonly<Record<string, string>>;
  staticMode?: boolean;
  onClose?(): void;
}

const MAX_VISIBLE_LINES = 240;

// @shishan function show-explained-source
// @summary 从架构进入文件时从头显示代码，从步骤进入时显示附近上下文并突出这条说明覆盖的行。
// @input range 用户选择的说明所绑定的文件与行范围。
// @output 带行号的源码片段，或未选择、未导出源码、加载失败等状态提示。
// @effect 在线模式从本地服务读取源码；静态模式只读取导出时包含的源码。
// @note 最多展示 240 行并提示截断；在线模式提供返回 VS Code 的链接，也可以关闭源码回到叙事。
export function SourcePanel({
  range,
  version,
  wholeFile = false,
  staticSources,
  staticMode = false,
  onClose
}: SourcePanelProps) {
  const { t } = useI18n();
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!range) {
      setSource('');
      setError('');
      return;
    }
    const controller = new AbortController();
    setSource('');
    setError('');
    if (staticMode) {
      const staticSource = staticSources?.[range.path];
      if (staticSource === undefined) {
        setError(t('source.notIncluded'));
      } else {
        setSource(staticSource);
      }
      return;
    }
    fetch('/api/source?path=' + encodeURIComponent(range.path), {
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(t('source.loadFailed', { status: response.status }));
        }
        return response.text();
      })
      .then(setSource)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => controller.abort();
  }, [range?.path, staticMode, staticSources, t, version]);

  const visible = useMemo(() => {
    if (!range || !source) {
      return { lines: [], truncated: false };
    }
    const lines = source.split(/\r?\n/);
    const first = Math.max(0, range.start.line - 5);
    const requestedLast = wholeFile ? lines.length - 1 : Math.min(lines.length - 1, range.end.line + 5);
    const last = Math.min(requestedLast, first + MAX_VISIBLE_LINES - 1);
    return {
      lines: lines.slice(first, last + 1).map((text, offset) => ({
        number: first + offset,
        text,
        selected:
          !wholeFile && first + offset >= range.start.line && first + offset <= range.end.line
      })),
      truncated: last < requestedLast
    };
  }, [range, source, wholeFile]);

  if (!range) {
    return (
      <aside className="source-panel source-empty">{t('source.empty')}</aside>
    );
  }

  return (
    <aside
      className="source-panel"
      aria-label={t('source.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onClose) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <div>
          <span className="eyebrow">{t('source.title')}</span>
          <strong>{range.path}</strong>
        </div>
        <div className="source-actions">
          {!staticMode ? (
            <a href={vscodeSourceUrl(range)}>{t('source.openVsCode')}</a>
          ) : null}
          {!wholeFile && <span>L{range.start.line + 1}–{range.end.line + 1}</span>}
          {onClose ? (
            <button ref={closeButton} type="button" onClick={onClose}>
              {t('flow.hideSource')}
            </button>
          ) : null}
        </div>
      </header>
      {error ? <p className="source-error">{error}</p> : null}
      {!error && visible.lines.length === 0 ? (
        <p className="source-loading">{t('source.loading')}</p>
      ) : null}
      {visible.truncated ? (
        <p className="source-limit">
          {t('source.limit', { count: MAX_VISIBLE_LINES })}
        </p>
      ) : null}
      <pre>
        <code>
          {visible.lines.map((line) => (
            <span
              className={line.selected ? 'code-line selected' : 'code-line'}
              key={line.number}
            >
              <span className="line-number">{line.number + 1}</span>
              <span className="line-text">{line.text || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
    </aside>
  );
}
