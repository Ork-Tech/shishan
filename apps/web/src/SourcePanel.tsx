import { useEffect, useMemo, useRef, useState } from 'react';
import type { SourceRange } from '@shishan/protocol';
import { vscodeSourceUrl } from './editor-link.js';
import { useI18n } from './i18n.js';

interface SourcePanelProps {
  range?: SourceRange;
  wholeFile?: boolean;
  version?: string;
  currentVersion?: string;
  staticSources?: Readonly<Record<string, string>>;
  staticMode?: boolean;
  onClose?(): void;
}

const MAX_VISIBLE_LINES = 240;

interface SourceRequest {
  path: string;
  version: string;
}
type SourceResult =
  | { status: 'ready'; text: string }
  | { status: 'changed' }
  | { status: 'failed'; code: number };

export async function readSource(request: SourceRequest, signal: AbortSignal): Promise<SourceResult> {
  const query = new URLSearchParams({ path: request.path, version: request.version });
  const response = await fetch('/api/source?' + query, { signal, cache: 'no-store' });
  signal.throwIfAborted();
  if ([403, 404, 409, 413].includes(response.status)) return { status: 'changed' };
  if (!response.ok) return { status: 'failed', code: response.status };
  if (response.headers.get('x-shishan-content-hash') !== request.version) return { status: 'changed' };
  const text = await response.text();
  signal.throwIfAborted();
  return { status: 'ready', text };
}

// @shishan function show-explained-source
// @summary 只在选中版本、当前索引与返回的源码版本一致时高亮目标。文件已变更时提示重新选择。
// @input range 用户选择的说明所绑定的文件与行范围。
// @output 带行号的源码片段，或未选择、未导出源码、加载失败等状态提示。
// @effect 在线模式从本地服务读取源码；静态模式只读取导出时包含的源码。
// @note 最多展示 240 行并提示截断。在线模式确认版本后才显示行号与 VS Code 链接。
export function SourcePanel({
  range,
  version,
  currentVersion,
  wholeFile = false,
  staticSources,
  staticMode = false,
  onClose
}: SourcePanelProps) {
  const { t } = useI18n();
  const request = useMemo(() =>
    !staticMode && range && version && version === currentVersion && /^[a-f0-9]{64}$/.test(version)
      ? { path: range.path, version }
      : undefined,
    [range, version, currentVersion, staticMode]
  );
  const [loaded, setLoaded] = useState<{ request: SourceRequest; result: SourceResult }>();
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
    if (!request) return;
    const controller = new AbortController();
    readSource(request, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setLoaded({ request, result });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setLoaded({ request, result: { status: 'failed', code: 0 } });
      });
    return () => controller.abort();
  }, [request]);

  // Hide the old body immediately, even before React runs the previous effect's cleanup.
  const result = request && loaded?.request === request ? loaded.result : undefined;
  const source = staticMode && range
    ? staticSources?.[range.path]
    : result?.status === 'ready' ? result.text : undefined;
  const error = staticMode
    ? source === undefined ? t('source.notIncluded') : undefined
    : !request || result?.status === 'changed'
      ? t('source.changed')
      : result?.status === 'failed' ? t('source.loadFailed', { status: result.code }) : undefined;

  const visible = useMemo(() => {
    if (!range || source === undefined) {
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
          {!staticMode && source !== undefined ? (
            <a href={vscodeSourceUrl(range)}>{t('source.openVsCode')}</a>
          ) : null}
          {!wholeFile && source !== undefined && <span>L{range.start.line + 1}–{range.end.line + 1}</span>}
          {onClose ? (
            <button ref={closeButton} type="button" onClick={onClose}>
              {t('flow.hideSource')}
            </button>
          ) : null}
        </div>
      </header>
      {error ? <p className="source-error" role="alert">{error}</p> : null}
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
