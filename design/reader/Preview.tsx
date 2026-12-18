import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ProjectNarrativeFlow, ProjectNarrativeNode } from '@shishan/protocol';
import { ArchitectureView, type ArchitectureSample } from '../../apps/web/src/ArchitectureView.js';
import { FlowReader, linearSteps } from '../../apps/web/src/FlowReader.js';
import {
  useWorkspaceNav,
  WorkspaceNav,
  WorkspaceSettings
} from '../../apps/web/src/WorkspaceNav.js';
import './preview.css';

interface Snippet {
  start: number;
  lines: string[];
}
const {
  flow,
  snippets,
  overview,
  startReader
}: {
  flow: ProjectNarrativeFlow;
  snippets: Record<string, Snippet>;
  overview?: ArchitectureSample;
  startReader?: boolean;
} = JSON.parse(document.getElementById('sample')!.textContent!);
const steps = linearSteps(flow)!;
const groups = new Map<string, ProjectNarrativeNode[]>();
for (const step of steps) {
  if (!step.source) continue;
  const { path } = step.source;
  groups.set(path, [...(groups.get(path) ?? []), step]);
}
const logo = document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href;
const changedId = 'collect-changes';
const revisions = { main: 75, A1: 150, A2: 250, B1: 50 };
type Revision = keyof typeof revisions;
const paths = {
  nav: 'M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2z M9 4v16',
  down: 'm6 9 6 6 6-6',
  file: 'M14 3H6Q4 3 4 5v14q0 2 2 2h12q2 0 2-2V9z M14 3v6h6 M8 13h8 M8 17h5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  branch: 'M6 3v12a3 3 0 1 0 0.01 0 M6 15q12 0 12-6a3 3 0 1 1 0.01 0',
  swap: 'M3 8h18l-4-4M21 16H3l4 4',
  compare: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2z M12 4v16 M6 10h3 M15 14h3',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  copy: 'M11 9h8q2 0 2 2v8q0 2-2 2h-8q-2 0-2-2v-8q0-2 2-2z M5 15q-2 0-2-2V5q0-2 2-2h8q2 0 2 2',
  done: 'm4 12 5 5L20 6',
  back: 'm10 5-7 7 7 7 M4 12h17',
  close: 'M6 6l12 12M6 18 18 6'
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function Versions({
  value,
  change,
  label
}: {
  value: Revision;
  change: (rev: Revision) => void;
  label: string;
}) {
  return (
    <label className="revision">
      <Icon name="branch" />
      <select
        value={value}
        aria-label={label}
        onChange={(event) => change(event.target.value as Revision)}
      >
        <option value="main">main</option>
        <optgroup label="甲 · 合并更多保存">
          <option value="A1">batch · A1</option>
          <option value="A2">batch · A2</option>
        </optgroup>
        <optgroup label="乙 · 加快刷新">
          <option value="B1">fast · B1</option>
        </optgroup>
      </select>
      <Icon name="down" />
    </label>
  );
}

function highlight(line: string, timer: boolean) {
  const parts = line.split(
    /(\b(?:if|const|for|of|new|return|void|string|true|false|\d+)\b|\b\w+(?=\())/
  );
  return parts.map((part, i) => {
    if (i % 2 === 0) return part;
    if (/^\d+$/.test(part) && timer) return <mark key={i}>{part}</mark>;
    const token = /^(?:if|const|for|of|new|return)$/.test(part)
      ? 'kw'
      : /^(?:void|string|true|false|\d+)$/.test(part)
        ? 'literal'
        : 'fn';
    return (
      <span key={i} className={token}>
        {part}
      </span>
    );
  });
}

function Source({ excerpt, version }: { excerpt: Snippet; version: Revision }) {
  const [status, setStatus] = useState('');
  const lines = excerpt.lines.map((line) =>
    line.replace('setTimeout(flush, 75)', 'setTimeout(flush, ' + revisions[version] + ')')
  );
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 1600);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setStatus('已复制');
    } catch {
      setStatus('请选中代码复制');
    }
  }
  return (
    <div className="source">
      <pre tabIndex={0}>
        <code>
          {lines.map((line, i) => {
            const timer = line.includes('setTimeout(flush,');
            return (
              <span
                key={i}
                data-number={excerpt.start + i}
                className={timer ? 'timer line' : 'line'}
              >
                {highlight(line, timer)}
              </span>
            );
          })}
        </code>
      </pre>
      <button className="copy" onClick={copy} aria-label="复制代码" title="复制代码">
        <Icon name={status === '已复制' ? 'done' : 'copy'} />
        <span role="status">{status}</span>
      </button>
    </div>
  );
}

function Timing({ version }: { version: Revision }) {
  const diff = revisions[version] - revisions.main;
  return (
    <div className="timing">
      <strong>{revisions[version]} ms</strong>
      <span>{diff === 0 ? '共同起点' : (diff > 0 ? '+' : '−') + Math.abs(diff) + ' ms'}</span>
    </div>
  );
}

function Comparison({
  excerpt,
  left,
  right,
  source
}: {
  excerpt: Snippet;
  left: Revision;
  right: Revision;
  source: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const resize = new ResizeObserver(([box]) => setCompact(box.contentRect.width < 820));
    resize.observe(container.current!);
    return () => resize.disconnect();
  }, []);
  const versions = [left, right];
  return (
    <div className={compact ? 'pair compact' : 'pair'} ref={container}>
      {versions.map((version, index) => (
        <section className="variant" key={index} aria-label={index ? '右侧' : '左侧'}>
          <header>
            <span>{version}</span>
            <Timing version={version} />
          </header>
          {source && !compact && <Source excerpt={excerpt} version={version} />}
        </section>
      ))}
      {source && compact && (
        <div className="source">
          <pre tabIndex={0}>
            <code>
              {excerpt.lines.map((line, i) =>
                line.includes('setTimeout(flush,') ? (
                  versions.map((version, side) => (
                    <span className="timer line" key={side} data-number={version}>
                      {highlight(line.replace('75', String(revisions[version])), true)}
                    </span>
                  ))
                ) : (
                  <span className="line" key={i} data-number={excerpt.start + i}>
                    {highlight(line, false)}
                  </span>
                )
              )}
            </code>
          </pre>
        </div>
      )}
    </div>
  );
}

function Pane({
  node,
  left,
  right,
  compare,
  source,
  toggle
}: {
  node: ProjectNarrativeNode;
  left: Revision;
  right: Revision;
  compare: boolean;
  source: boolean;
  toggle(): void;
}) {
  const ref = node.source;
  if (!ref) return null;
  const twin = compare && node.id === changedId;
  const excerpt = snippets[node.id];
  return (
    <div className="snippet">
      <button
        className="location"
        onClick={toggle}
        aria-expanded={source}
        title={source ? '收起源码' : '展开源码'}
      >
        <Icon name="code" />
        <span>{ref.path}</span>
        <b>{ref.symbol}</b>
        <Icon name="down" />
      </button>
      {twin ? (
        <Comparison excerpt={excerpt} left={left} right={right} source={source} />
      ) : (
        source && <Source excerpt={excerpt} version={left} />
      )}
    </div>
  );
}

const narrow = window.matchMedia('(max-width: 760px)');
function Preview() {
  const nav = useWorkspaceNav({ offline: true, startReader, readerOnly: !overview });
  const mapOpen = nav.route.page !== 'reader';
  const [directory, setDirectory] = useState(!narrow.matches);
  const [query, setQuery] = useState('');
  const selected = nav.route.step ?? changedId;
  const setSelected = (step: string) => nav.update({ step });
  const [compare, setCompare] = useState(location.hash === '#compare');
  const [pair, setPair] = useState<[Revision, Revision]>(['A1', 'B1']);
  const [source, setSource] = useState(true);
  const [folded, setFolded] = useState<string[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLButtonElement>(null);
  const [left, right] = pair;
  const term = query.trim().toLowerCase();
  const visible = Array.from(groups, ([path, items]) => ({
    path,
    items: items.filter((node) =>
      [path, node.label, node.source?.symbol].join(' ').toLowerCase().includes(term)
    )
  })).filter((group) => group.items.length);
  const changed = steps.find((node) => node.id === changedId)!;
  const contents = steps.map((node) =>
    node === changed && compare
      ? {
          ...node,
          summary:
            left === right
              ? '两边都选了 ' + left + '，等待时间相同。'
              : '两版都从 main 的 75 毫秒开始。'
        }
      : node
  );
  function choose(id: string) {
    setSelected(id);
    const path = steps.find((step) => step.id === id)?.source?.path;
    if (path) setFolded((prev) => prev.filter((item) => item !== path));
    if (narrow.matches) setDirectory(false);
  }
  function jump(id: string) {
    flushSync(() => choose(id));
    const item = document.querySelector<HTMLElement>('.step-open .step-title');
    item?.focus({ preventScroll: true });
    item?.parentElement?.scrollIntoView({ block: 'nearest' });
  }
  useEffect(() => {
    if (mapOpen) return;
    const resize = () => setDirectory(!narrow.matches);
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (document.activeElement === search.current && search.current?.value) {
          event.preventDefault();
          setQuery('');
        } else if (narrow.matches && directory) {
          setDirectory(false);
          panel.current?.focus();
        } else if (document.activeElement === search.current) {
          search.current?.blur();
        } else if (selected) setSelected('');
        else if (compare) setCompare(false);
        return;
      }
      if (
        (event.key === '/' && document.activeElement !== search.current) ||
        (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))
      ) {
        event.preventDefault();
        flushSync(() => setDirectory(true));
        search.current?.select();
      }
    }
    narrow.addEventListener('change', resize);
    window.addEventListener('keydown', handle);
    return () => {
      narrow.removeEventListener('change', resize);
      window.removeEventListener('keydown', handle);
    };
  }, [directory, selected, compare, mapOpen]);
  const switchMode = () => {
    if (!compare) {
      if (!selected) setSelected(changedId);
      setSource(true);
    }
    setCompare(!compare);
    if (narrow.matches) setDirectory(false);
  };
  return (
    <div
      className={
        'preview' +
        (mapOpen ? ' viewing-map' : (directory ? ' nav-open' : '') + (compare ? ' comparing' : ''))
      }
    >
      <header className="bar">
        <div className="wordmark">
          <img src={logo} width="39" height="39" alt="ShiShan" />
          <span>ShiShan</span>
        </div>
        {overview && <WorkspaceNav nav={nav} locale="zh-CN" compare={!!overview.branches} />}
        <small className="offline-label">离线快照</small>
        {overview && <WorkspaceSettings nav={nav} locale="zh-CN" />}
      </header>
      {overview && (
        <ArchitectureView
          sample={overview}
          locale="zh-CN"
          flows={[flow]}
          route={nav.route}
          depth={nav.depth}
          update={nav.update}
          onStep={(_, step) => {
            nav.update({ page: 'reader', step });
            setCompare(false);
            choose(step);
          }}
        />
      )}
      {!mapOpen && (
        <>
          <div className="preview-tools">
            <button
              ref={panel}
              className="tool"
              title="切换目录"
              aria-label="切换目录"
              aria-expanded={directory}
              aria-controls="directory"
              onClick={() => setDirectory(!directory)}
            >
              <Icon name="nav" />
            </button>
            <div className="modes">
              {compare && <span className="demo">示例版本</span>}
              {compare ? (
                <>
                  <Versions label="左侧版本" value={left} change={(rev) => setPair([rev, right])} />
                  <button
                    className="tool"
                    title="交换两侧"
                    aria-label="交换两侧"
                    onClick={() => setPair([right, left])}
                  >
                    <Icon name="swap" />
                  </button>
                  <Versions label="右侧版本" value={right} change={(rev) => setPair([left, rev])} />
                </>
              ) : (
                <span className="base">
                  <Icon name="branch" />
                  main
                </span>
              )}
              <button className="switch" onClick={switchMode} aria-pressed={compare}>
                <Icon name={compare ? 'back' : 'compare'} />
                {compare ? '退出对比' : '示例对比'}
              </button>
            </div>
          </div>
          {directory && (
            <>
              <button
                className="shade"
                tabIndex={-1}
                aria-label="关闭目录"
                onClick={() => setDirectory(false)}
              />
              <nav id="directory" aria-label="流程涉及的源码">
                <label className="search">
                  <Icon name="search" />
                  <input
                    type="search"
                    ref={search}
                    placeholder="查文件或函数"
                    aria-label="查文件或函数"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && visible.length) {
                        e.preventDefault();
                        jump(visible[0].items[0].id);
                      }
                    }}
                  />
                  {!term && <kbd>/</kbd>}
                </label>
                {visible.length === 0 && <p className="no-results">没有匹配的文件或函数</p>}
                {visible.map(({ path, items }) => {
                  const collapsed = !term && folded.includes(path);
                  return (
                    <div className="group" key={path}>
                      <button
                        className="filename"
                        title={path}
                        aria-expanded={!collapsed}
                        onClick={() => {
                          if (term) setQuery('');
                          setFolded(
                            collapsed ? folded.filter((p) => p !== path) : [...folded, path]
                          );
                        }}
                      >
                        <Icon name="down" />
                        <Icon name="file" />
                        {path.split('/').pop()}
                      </button>
                      {!collapsed &&
                        items.map((item) => (
                          <button
                            className="symbol"
                            key={item.id}
                            title={item.label}
                            aria-current={selected === item.id ? 'location' : undefined}
                            onClick={() => jump(item.id)}
                          >
                            {item.source!.symbol}
                          </button>
                        ))}
                    </div>
                  );
                })}
              </nav>
            </>
          )}
          <main className="reader-scroll">
            <div className="heading">
              <h1>保存文件后，页面如何更新？</h1>
              {compare && selected !== changedId && (
                <button onClick={() => jump(changedId)}>
                  {left === right ? '查看等待时间' : '定位改动'} <Icon name="down" />
                </button>
              )}
            </div>
            <FlowReader
              steps={contents}
              selected={selected}
              onChange={choose}
              renderExtra={(node) => (
                <Pane
                  node={node}
                  left={compare ? left : 'main'}
                  right={right}
                  compare={compare}
                  source={source}
                  toggle={() => setSource(!source)}
                />
              )}
            />
          </main>
        </>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Preview />);
