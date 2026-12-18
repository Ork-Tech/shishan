import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n.js';

interface GraphCardProps {
  title: string;
  summary: string;
  kindLabel: string;
  className: string;
  selected?: boolean;
  onInspect(trigger: HTMLButtonElement): void;
}

// @shishan function preview-graph-node
// @label 按需展示节点解释
// @summary 流程图上只显示节点标题；悬停或键盘聚焦时预览解释，点击后交给详情面板继续阅读。
// @note 预览独立于画布缩放，鼠标可以移入预览阅读，Escape 可以将它关闭。
export function GraphCard({
  title,
  summary,
  kindLabel,
  className,
  selected,
  onInspect
}: GraphCardProps) {
  const { t } = useI18n();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissed = useRef(false);
  const [preview, setPreview] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const open = preview && !selected;

  const cancelClose = () => clearTimeout(timer.current);
  const show = () => {
    cancelClose();
    if (!selected && !dismissed.current) setPreview(true);
  };
  const leave = () => {
    dismissed.current = false;
    cancelClose();
    timer.current = setTimeout(() => setPreview(false), 180);
  };
  const dismiss = () => {
    cancelClose();
    dismissed.current = true;
    setPreview(false);
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    const resize = () => setPreview(false);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', resize);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !button.current || !popup.current) return;
    const anchor = button.current.getBoundingClientRect();
    const bounds = popup.current.getBoundingClientRect();
    const below = anchor.bottom + 10;
    setPosition({
      left: Math.max(
        16,
        Math.min(
          anchor.left + anchor.width / 2 - bounds.width / 2,
          window.innerWidth - bounds.width - 16
        )
      ),
      top: Math.max(
        16,
        below + bounds.height <= window.innerHeight - 16 ? below : anchor.top - bounds.height - 10
      )
    });
  }, [open, title, summary]);

  return (
    <>
      <button
        ref={button}
        className={'graph-card nodrag nopan ' + className}
        type="button"
        aria-pressed={Boolean(selected)}
        aria-describedby={open ? id : undefined}
        onPointerMove={(event) => {
          if (event.pointerType === 'mouse') show();
        }}
        onMouseLeave={leave}
        onFocus={(event) => {
          if (
            event.relatedTarget instanceof Element &&
            event.relatedTarget.closest('.project-node-inspector')
          )
            return;
          if (event.currentTarget.matches(':focus-visible')) show();
        }}
        onBlur={() => {
          cancelClose();
          dismissed.current = false;
          setPreview(false);
        }}
        onPointerDown={dismiss}
        onClick={() => {
          dismiss();
          if (button.current) onInspect(button.current);
        }}
      >
        <span className="graph-card-title">{title}</span>
      </button>
      {open
        ? createPortal(
            <div
              ref={popup}
              id={id}
              role="tooltip"
              className="graph-preview"
              style={position}
              onMouseEnter={cancelClose}
              onMouseLeave={leave}
            >
              <span className="eyebrow">{kindLabel}</span>
              <p>{summary || t('summary.missing')}</p>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
