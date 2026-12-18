import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { StructureDepth } from '@shishan/protocol/structure';
import type { UiLocale } from './i18n.js';
import './workspace-nav.css';

export type Page = 'architecture' | 'reader' | 'compare' | 'plan';
export interface Route {
  page: Page;
  module?: string;
  compareModule?: string;
  left?: string;
  right?: string;
  flow?: string;
  step?: string;
  graph?: boolean;
  functions?: boolean;
}
interface Options {
  readerOnly?: boolean;
  offline?: boolean;
  startReader?: boolean;
}
export function readRoute(url: URL, options: Options = {}): Route {
  const params = options.offline ? new URLSearchParams(url.hash.slice(1)) : url.searchParams;
  const view = params.get('view');
  let page: Page = options.startReader ? 'reader' : 'architecture';
  if (options.readerOnly || (options.offline && ['#reader', '#compare'].includes(url.hash)))
    page = 'reader';
  else if (!options.offline && new URLSearchParams(url.hash.slice(1)).has('plan')) page = 'plan';
  else if (view === 'overview' || view === 'reader' || view === 'functions') page = 'reader';
  else if (view === 'compare' || view === 'plan' || view === 'architecture') page = view;
  if (page === 'reader')
    return {
      page,
      flow: params.get('flow') ?? '',
      step: params.get('step') ?? undefined,
      graph: params.get('graph') === '1',
      functions: view === 'functions'
    };
  if (page === 'architecture') return { page, module: params.get('module') ?? '' };
  if (page === 'compare')
    return {
      page,
      compareModule: params.get('module') ?? '',
      left: params.get('left') ?? '',
      right: params.get('right') ?? ''
    };
  return { page };
}

export function routeURL(current: URL, route: Route, offline = false) {
  const url = new URL(current);
  const params = offline ? new URLSearchParams() : url.searchParams;
  for (const key of ['module', 'flow', 'step', 'graph', 'left', 'right']) params.delete(key);
  params.set('view', route.page === 'reader' && route.functions ? 'functions' : route.page);
  if (route.page === 'architecture' && route.module) params.set('module', route.module);
  if (route.page === 'compare') {
    if (route.left) params.set('left', route.left);
    if (route.right) params.set('right', route.right);
    if (route.compareModule) params.set('module', route.compareModule);
  }
  if (route.page === 'reader') {
    if (route.flow) params.set('flow', route.flow);
    if (route.step) params.set('step', route.step);
    if (route.graph) params.set('graph', '1');
  }
  if (offline) url.hash = params.toString();
  else if (route.page !== 'plan') url.hash = '';
  return url;
}

// @shishan function navigate-project
// @summary 跨页面时加入浏览历史，在当前页选模块或步骤时只更新当前位置。回到上一页会恢复该页最后选择的内容。
export function useWorkspaceNav(options: Options = {}) {
  const { readerOnly, offline, startReader } = options;
  const [route, setRoute] = useState(() => readRoute(new URL(location.href), options));
  const current = useRef(route);
  const [depth, setDepth] = useState<StructureDepth>(() => {
    try {
      return localStorage.getItem('shishan.depth') === '3' ? 3 : 2;
    } catch {
      return 2;
    }
  });
  const update = useCallback(
    (patch: Partial<Route>) => {
      const prev = current.current;
      const next = { ...prev, ...patch };
      if ((Object.keys(patch) as (keyof Route)[]).every((k) => prev[k] === next[k])) return;
      if (!readerOnly) {
        const url = routeURL(new URL(location.href), next, offline);
        if (next.page !== prev.page) history.pushState(null, '', url);
        else history.replaceState(null, '', url);
      }
      current.current = next;
      setRoute(next);
    },
    [offline, readerOnly]
  );
  useEffect(() => {
    if (readerOnly) return;
    function restore() {
      current.current = {
        ...current.current,
        ...readRoute(new URL(location.href), { offline, startReader })
      };
      setRoute(current.current);
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [offline, readerOnly, startReader]);
  function changeDepth(value: StructureDepth) {
    setDepth(value);
    try {
      localStorage.setItem('shishan.depth', String(value));
    } catch {
      /* Session only. */
    }
  }
  return { route, update, depth, changeDepth, offline };
}
type Navigation = ReturnType<typeof useWorkspaceNav>;

export function WorkspaceNav({
  nav,
  locale,
  compare = true
}: {
  nav: Navigation;
  locale: UiLocale;
  compare?: boolean;
}) {
  const zh = locale === 'zh-CN';
  const labels = zh
    ? ['架构', '阅读', 'Git 对比', '改动计划']
    : ['Architecture', 'Reader', 'Compare', 'Plan'];
  return (
    <div
      role="navigation"
      aria-label={zh ? '项目导航' : 'Project navigation'}
      className="workspace-nav"
    >
      {(['architecture', 'reader', 'compare', 'plan'] as const).map((page, index) =>
        page === 'compare' && !compare ? null : (
          <a
            key={page}
            data-page={page}
            aria-current={page === nav.route.page ? 'page' : undefined}
            href={routeURL(new URL(location.href), { ...nav.route, page }, nav.offline).href}
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.button !== 0
              )
                return;
              event.preventDefault();
              nav.update({ page });
            }}
          >
            {labels[index]}
          </a>
        )
      )}
    </div>
  );
}

export function WorkspaceSettings({
  nav,
  locale,
  children
}: {
  nav: Navigation;
  locale: UiLocale;
  children?: ReactNode;
}) {
  const zh = locale === 'zh-CN';
  const title = zh ? '设置' : 'Settings';
  return (
    <>
      <button
        type="button"
        className="open-settings"
        popoverTarget="workspace-settings"
        title={title}
        aria-label={title}
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 6h4m4 0h10M3 12h11m4 0h3M3 18h5m4 0h9" />
          <circle cx="9" cy="6" r="2" />
          <circle cx="16" cy="12" r="2" />
          <circle cx="10" cy="18" r="2" />
        </svg>
      </button>
      <section popover="auto" id="workspace-settings" aria-label={title}>
        <div className="settings-line">
          <strong>{zh ? '架构层级' : 'Architecture depth'}</strong>
          <div role="group" aria-label={zh ? '架构层级' : 'Architecture depth'}>
            {([2, 3] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={nav.depth === value}
                onClick={() => nav.changeDepth(value)}
              >
                {value}
                {zh ? ' 层' : ' levels'}
              </button>
            ))}
          </div>
        </div>
        <p>
          {zh
            ? '第三层可展开子目录和文件内的函数。'
            : 'Level 3 reveals deeper folders and named functions.'}
        </p>
        {children}
      </section>
    </>
  );
}
