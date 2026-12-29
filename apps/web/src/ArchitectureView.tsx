import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  changedPaths,
  dependencyReviews,
  impact,
  linkKey,
  moduleId,
  parseChangePlan,
  reviewPlan,
  type Architecture,
  type ChangePlan,
  type Comparison,
  type DependencyReview,
  type EvidenceGap,
  type ModuleInfo,
  type WorkspaceArchitecture
} from '@shishan/protocol/architecture';
import type { FileAnalysis, ProjectNarrativeFlow, ProjectVersion } from '@shishan/protocol';
import { moduleStructure, type StructureDepth } from '@shishan/protocol/structure';
import { ModuleStructure, type OpenCode } from './ModuleStructure.js';
import { linearSteps } from './FlowReader.js';
import type { Page, Route } from './WorkspaceNav.js';
import { ModuleDiagram } from './ModuleDiagram.js';
import type { UiLocale } from './i18n.js';
import './architecture.css';

export interface ArchitectureSample {
  workspace: WorkspaceArchitecture;
  branches?: Comparison;
  increment?: Comparison;
  working?: Comparison;
  plan?: ChangePlan;
}
type Mode = Exclude<Page, 'reader'>;
interface Props {
  sample?: ArchitectureSample;
  recovery?: number;
  version?: ProjectVersion;
  files?: ReadonlyMap<string, FileAnalysis>;
  locale: UiLocale;
  route: Route;
  depth: StructureDepth;
  update(patch: Partial<Route>): void;
  onRead?: OpenCode;
  flows: ProjectNarrativeFlow[];
  onStep(flow: string, step: string): void;
  onGit?(available: boolean): void;
}
const short = (sha: string | null) => sha?.slice(0, 8);
const blank: Architecture = { modules: [], dependencies: [], skipped: [] };

async function get<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw Error('Unable to read project');
  return response.json() as Promise<T>;
}

function matchesVersion(version?: ProjectVersion, directory?: ProjectVersion) {
  return version?.sessionId === directory?.sessionId &&
    (!directory || directory.generation === version?.generation);
}

export async function readDirectory(version: ProjectVersion | undefined, signal: AbortSignal) {
  const result = await get<WorkspaceArchitecture>('/api/architecture', signal);
  signal.throwIfAborted();
  if (!matchesVersion(version, result.version)) throw Error('Directory and project versions differ');
  return result;
}

function planFromHash() {
  const raw = new URLSearchParams(window.location.hash.slice(1)).get('plan');
  if (!raw) return;
  try {
    return parseChangePlan(JSON.parse(raw));
  } catch {
    return;
  }
}

function fileList(files: string[], onRead?: (path: string) => void) {
  return (
    <ul className="arch-files">
      {files.map((path) => (
        <li key={path}>
          {onRead ? (
            <button type="button" onClick={() => onRead(path)}>
              {path}
            </button>
          ) : (
            path
          )}
        </li>
      ))}
    </ul>
  );
}

function Group({ title, files, open = false }: { title: string; files: string[]; open?: boolean }) {
  if (!files.length) return null;
  return (
    <details className="arch-group" open={open}>
      <summary>
        {title} · {files.length}
      </summary>
      {fileList(files)}
    </details>
  );
}

const gapLabels: Record<EvidenceGap['reason'], [string, string]> = {
  'too-large': ['超出单文件读取上限', 'File size limit exceeded'],
  budget: ['超出扫描预算', 'Scan budget exceeded'],
  unreadable: ['无法读取文件', 'Unreadable file'],
  binary: ['二进制内容', 'Binary content'],
  'syntax-error': ['语法错误', 'Syntax error'],
  'parse-error': ['解析失败', 'Parse failed'],
  unresolved: ['无法解析依赖', 'Unresolved import'],
  missing: ['缺少文件证据', 'Missing file evidence'],
  skipped: ['文件被跳过', 'Skipped file']
};

function reviewLine(edge: DependencyReview, zh: boolean, working: boolean) {
  const labels = {
    added: ['已新增', 'Added'],
    removed: ['已移除', 'Removed'],
    'still-present': ['仍有导入，尚未移除', 'Still imported'],
    'already-present': ['起始版本已有该依赖', 'Already present at the start'],
    'absent-before': ['起始版本没有该依赖', 'Absent at the start'],
    'absent-after': ['目标版本没有该依赖', 'Absent in the target'],
    incomplete:
      edge.action === 'add'
        ? ['无法确认新增', 'Addition unconfirmed']
        : ['无法确认移除', 'Removal unconfirmed']
  };
  const language = zh ? 0 : 1;
  const target = working ? ['工作区', 'Working tree'] : ['目标版本', 'Target'];
  const lines = [edge.from + ' → ' + edge.to + ' · ' + labels[edge.reason][language]];
  for (const gap of edge.gaps) {
    const side = gap.side === 'left' ? ['起始版本', 'Base'] : target;
    lines.push([side[language], gap.path, gapLabels[gap.reason][language]].join(' · '));
  }
  if (!edge.gaps.length && edge.evidence.length) lines.push(edge.evidence.join(', '));
  return lines.join('\n');
}

export function PlanStatus({
  plan,
  result,
  zh
}: {
  plan: ChangePlan;
  result: Comparison;
  zh: boolean;
}) {
  if (plan.base && plan.base !== result.left.sha)
    return <p role="alert">{zh ? '计划的起点与比较起点不同。' : 'Different base commit.'}</p>;
  const { touched, pending, outside, dependencies, outsideDependencies, unknownDependencies } =
    reviewPlan(plan, result);
  const titles = {
    observed: zh ? '已观察到的计划依赖变化' : 'Observed dependency changes',
    pending: zh ? '尚未观察到的计划依赖变化' : 'Pending dependency changes',
    unknown: zh ? '证据不足的计划依赖变化' : 'Insufficient evidence for planned dependency changes'
  };
  const line = (edge: DependencyReview) => reviewLine(edge, zh, !result.right.sha);
  return (
    <div className="arch-status">
      <h3>
        {zh ? '从计划起点到工作区' : 'Plan base to working tree'} · {short(result.left.sha)}
        {' · '}
        {touched.length}/{plan.files.length}
        {zh ? ' 个计划路径有差异' : ' planned paths changed'}
      </h3>
      <div className="arch-progress" aria-hidden="true">
        <span style={{ width: (touched.length / plan.files.length) * 100 + '%' }} />
      </div>
      <Group title={zh ? '已涉及' : 'Touched'} files={touched} />
      <Group title={zh ? '尚未涉及' : 'Untouched'} files={pending} />
      <Group title={zh ? '计划外的文件差异' : 'Other changed paths'} files={outside} />
      {(['observed', 'pending', 'unknown'] as const).map((status) => (
        <Group
          key={status}
          title={titles[status]}
          files={dependencies.filter((edge) => edge.status === status).map(line)}
          open={status === 'unknown'}
        />
      ))}
      <Group
        title={zh ? '计划外的依赖变化' : 'Other dependency changes'}
        files={outsideDependencies.map(
          (item) => (item.action === 'add' ? '+ ' : '− ') + item.from + ' → ' + item.to
        )}
      />
      <Group
        title={
          zh ? '证据不足的计划外依赖变化' : 'Insufficient evidence for other dependency changes'
        }
        files={unknownDependencies.map(line)}
        open
      />
    </div>
  );
}

function DiffSummary({ comparison: c, zh }: { comparison: Comparison; zh: boolean }) {
  const leftIds = new Set(c.before.modules.map((m) => m.id));
  const rightIds = new Set(c.after.modules.map((m) => m.id));
  const added = [...rightIds].filter((id) => !leftIds.has(id));
  const removed = [...leftIds].filter((id) => !rightIds.has(id));
  const leftOnly = new Set(c.leftChanges);
  const overlap = c.rightChanges?.filter((path) => leftOnly.has(path)) ?? [];
  const direct = !!c.right.sha && c.base === c.left.sha;
  const reverse = !!c.right.sha && c.base === c.right.sha;
  const count = direct ? c.rightOnlyCommits : c.leftOnlyCommits;
  const revision = ({ name, sha }: Comparison['left']) =>
    !sha
      ? zh
        ? '工作区'
        : 'Working tree'
      : sha.startsWith(name)
        ? short(sha)
        : name + ' · ' + short(sha);
  return (
    <div className="arch-diff">
      <p className="arch-revisions">
        <code>{revision(c.left)}</code>
        <span>→</span>
        <code>{revision(c.right)}</code>
        {(direct || reverse) && (
          <span>
            {count} {zh ? '个提交' : count === 1 ? 'commit' : 'commits'}
          </span>
        )}
      </p>
      {c.right.sha &&
        !direct &&
        !reverse &&
        (c.base ? (
          <>
            <p>
              {zh ? '共同起点' : 'Common base'} <code>{short(c.base)}</code>
              {zh
                ? ' · 左侧独有 ' +
                  c.leftOnlyCommits +
                  ' 个提交，右侧独有 ' +
                  c.rightOnlyCommits +
                  ' 个提交'
                : ' · Unique commits, left ' + c.leftOnlyCommits + ', right ' + c.rightOnlyCommits}
            </p>
            <Group title={zh ? '两侧都改过' : 'Touched on both sides'} files={overlap} />
            <Group title={zh ? '左侧相对起点' : 'Left vs. base'} files={c.leftChanges!} />
            <Group title={zh ? '右侧相对起点' : 'Right vs. base'} files={c.rightChanges!} />
          </>
        ) : (
          <p>
            {zh
              ? '没有唯一可用的共同起点，以下按两个提交直接比较。'
              : 'No unique common base. Comparing commits directly.'}
          </p>
        ))}
      {!c.changes.length && <p>{zh ? '两个版本没有文件差异。' : 'No file changes.'}</p>}
      <Group title={zh ? '新增模块' : 'New modules'} files={added} open />
      <Group title={zh ? '移除模块' : 'Removed modules'} files={removed} open />
      <Group
        title={zh ? '两个版本的文件差异' : 'Changed paths'}
        files={c.changes.map(
          (item) => item.status + '  ' + (item.previous ? item.previous + ' → ' : '') + item.path
        )}
      />
    </div>
  );
}

function picture(graph: Architecture, plan?: ChangePlan, diff?: Comparison) {
  const modules = new Map<string, ModuleInfo>();
  const edges = new Map<string, { from: string; to: string }>();
  for (const source of [diff?.before, graph]) {
    for (const node of source?.modules ?? []) modules.set(node.id, node);
    for (const link of source?.dependencies ?? []) edges.set(linkKey(link), link);
  }
  const reviews = diff ? dependencyReviews(diff.before, diff.after) : [];
  const edits = diff ? reviews.filter((edge) => edge.observed) : (plan?.dependencies ?? []);
  const files = diff ? changedPaths(diff.changes) : (plan?.files ?? []);
  for (const edge of edits) edges.set(linkKey(edge), edge);
  for (const id of [
    ...(plan?.files ?? []).map(moduleId),
    ...edits.flatMap((edge) => [edge.from, edge.to])
  ]) {
    if (!modules.has(id)) modules.set(id, { id, name: id, files: [] });
  }
  const scope = impact(
    { ...graph, dependencies: [...graph.dependencies, ...(diff?.before.dependencies ?? [])] },
    files,
    edits
  );
  const direct = new Set(scope.direct.filter((id) => modules.has(id)));
  const review = new Map(scope.review.map((link) => [link.from, link.to]));
  return {
    modules: [...modules.values()],
    links: [...edges.values()],
    edits,
    unknown: reviews.filter((edge) => edge.status === 'unknown'),
    direct,
    review,
    files
  };
}

// @shishan function review-architecture
// @summary 项目版本变化时保留展开状态，并标明仍在显示上一版架构。只接受同一会话、同一代的目录响应，手动比较和计划核对保留各自的结果。
export function ArchitectureView({
  sample,
  recovery,
  version,
  files,
  locale,
  route,
  depth,
  update,
  onRead,
  flows,
  onStep,
  onGit
}: Props) {
  const zh = locale === 'zh-CN';
  const { page, module } = route;
  const [initial] = useState(() => (sample ? undefined : planFromHash()));
  const [lastMode, setLastMode] = useState<Mode>('architecture');
  const mode = page === 'reader' ? lastMode : page;
  const [workspace, setWorkspace] = useState(sample?.workspace);
  const [pair, setPair] = useState<Comparison | undefined>(sample?.increment ?? sample?.branches);
  const [checked, setChecked] = useState<Comparison>();
  const [plan, setPlan] = useState<ChangePlan | undefined>(initial ?? sample?.plan);
  const [draft, setDraft] = useState(() => (plan ? JSON.stringify(plan, null, 2) : ''));
  const [editing, setEditing] = useState(!plan);
  const [planModule, setPlanModule] = useState('');
  const selected =
    mode === 'architecture' ? module : mode === 'compare' ? route.compareModule : planModule;
  const setSelected = (id: string) =>
    mode === 'architecture'
      ? update({ module: id })
      : mode === 'compare'
        ? update({ compareModule: id })
        : setPlanModule(id);
  const [busy, setBusy] = useState(false);
  const [refreshId, setRefreshId] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [directoryFailed, setDirectoryFailed] = useState(false);
  const [error, setError] = useState('');
  const [left, setLeft] = useState(route.left ?? '');
  const [right, setRight] = useState(route.right ?? '');
  const current = useRef<AbortController | null>(null);
  const info = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const reviewing = mode === 'plan' && !editing;
  const comparison = mode === 'compare' ? pair : reviewing ? checked : undefined;
  const proposal = reviewing && !checked ? plan : undefined;
  const graph = comparison?.after ?? workspace?.graph ?? blank;
  const trees = useMemo(
    () =>
      new Map(
        moduleStructure(graph, { depth, comparison, plan: proposal }).map((item) => [item.id, item])
      ),
    [graph, depth, comparison, proposal]
  );
  const map = useMemo(() => picture(graph, proposal, comparison), [graph, proposal, comparison]);
  const node =
    map.modules.find((item) => item.id === selected) ??
    map.modules.find((item) => map.direct.has(item.id)) ??
    map.modules.find((item) => item.id === 'packages/core') ??
    map.modules.find((item) => map.links.some((l) => l.to === item.id)) ??
    map.modules[0];
  const tree = node && trees.get(node.id);
  const related = useMemo(
    () =>
      flows.flatMap((flow) => {
        const chain = linearSteps(flow);
        const steps = (chain ?? flow.nodes).flatMap((step, i) =>
          step.source && moduleId(step.source.path) === node?.id
            ? [{ step, number: chain ? String(i + 1).padStart(2, '0') : undefined }]
            : []
        );
        return steps.length ? [{ flow, steps }] : [];
      }),
    [flows, node?.id]
  );
  const status = (id: string) =>
    map.direct.has(id) ? 'direct' : map.review.has(id) ? 'review' : '';
  function select(id: string) {
    setSelected(id);
    if (window.matchMedia('(max-width: 850px)').matches)
      requestAnimationFrame(() => info.current?.scrollIntoView({ block: 'start' }));
    if (info.current) info.current.scrollTop = 0;
  }
  async function run(work: (signal: AbortSignal) => Promise<() => void>) {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setError('');
    setBusy(true);
    try {
      const commit = await work(request.signal);
      if (!request.signal.aborted) commit();
    } catch {
      if (!request.signal.aborted)
        setError(
          zh
            ? '读取失败，请检查本地分支、提交或服务。'
            : 'Check the local branches, commits and service.'
        );
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  const [visited, setVisited] = useState(page !== 'reader');
  const restoring = useRef('');
  useEffect(() => {
    if (page !== 'reader') setVisited(true);
  }, [page]);
  useEffect(() => {
    if (recovery) {
      setWorkspace(undefined);
      setPair(undefined);
      setChecked(undefined);
      setBusy(false);
      restoring.current = '';
    }
    return () => current.current?.abort();
  }, [recovery]);
  // Background reads must not cancel an explicit comparison or reset the open tree on every save.
  useEffect(() => {
    if (sample || !visited) return;
    const controller = new AbortController();
    const { signal } = controller;
    setRefreshing(true);
    setDirectoryFailed(false);
    readDirectory(version, signal)
      .then((result) => {
        if (signal.aborted) return;
        setWorkspace(result);
        onGit?.(!!result.head);
        setLeft((prev) => prev || result.head?.name || 'HEAD');
      })
      .catch(() => { if (!signal.aborted) setDirectoryFailed(true); })
      .finally(() => { if (!signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [sample, visited, version?.sessionId, version?.generation, recovery, refreshId, onGit]);
  useLayoutEffect(() => {
    if (mode !== lastMode) {
      if (workspace) {
        current.current?.abort();
        setBusy(false);
        setError('');
      }
      setLastMode(mode);
      root.current?.scrollTo({ top: 0 });
    }
  }, [mode, lastMode, workspace]);
  useEffect(() => {
    if (sample) return;
    function readPlan() {
      const target = planFromHash();
      if (!target) return;
      setPlan(target);
      setDraft(JSON.stringify(target, null, 2));
      setEditing(false);
      setChecked(undefined);
    }
    window.addEventListener('hashchange', readPlan);
    return () => window.removeEventListener('hashchange', readPlan);
  }, [sample]);
  useEffect(() => {
    if (!workspace?.head || page !== 'compare' || sample || !route.left) return;
    const key = route.left + '..' + (route.right ?? '');
    if (restoring.current === key && !current.current?.signal.aborted) return;
    if (pair && route.left === pair.left.sha && (route.right || null) === pair.right.sha) return;
    restoring.current = key;
    setLeft(route.left);
    setRight(route.right ?? '');
    compare(route.left, route.right ?? '', false, true);
  }, [workspace, page, route.left, route.right, sample, pair]);
  function compare(from: string, to: string, check = false, restore = false) {
    void run(async (signal) => {
      const query = new URLSearchParams({ left: from });
      if (to) query.set('right', to);
      const result = sample
        ? check
          ? sample.working
          : sample.branches
        : await get<Comparison>('/api/compare?' + query, signal);
      if (!result) throw Error('No snapshot');
      return () => {
        if (check) setChecked(result);
        else {
          setPair(result);
          if (!sample)
            update({
              left: result.left.sha ?? from,
              right: result.right.sha ?? '',
              compareModule: restore ? route.compareModule : ''
            });
        }
      };
    });
  }
  function apply() {
    try {
      const raw = draft.trim();
      const next = parseChangePlan(
        raw.startsWith('{')
          ? JSON.parse(raw)
          : {
              title: zh ? '本次改动' : 'Proposed changes',
              files: raw
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
              base: workspace?.head?.sha
            }
      );
      const pinned =
        next.base || !workspace?.head?.sha ? next : { ...next, base: workspace.head.sha };
      setPlan(pinned);
      setDraft(JSON.stringify(pinned, null, 2));
      setSelected('');
      setEditing(false);
      setChecked(undefined);
      setError('');
    } catch {
      setError(
        zh
          ? '请逐行填写仓库相对路径，或粘贴有效的计划 JSON。'
          : 'Provide relative file paths or a valid plan JSON object.'
      );
    }
  }
  const changed = workspace && mode !== 'architecture' && (comparison || proposal);
  const incomplete = [...new Set([...graph.skipped, ...(comparison?.before.skipped ?? [])])];
  return (
    <div className="architecture" ref={root} hidden={page === 'reader'}>
      <div className="arch-content">
        <section className="arch-main">
          {(busy || (refreshing && !workspace)) && <p role="status">{zh ? '正在读取…' : 'Loading…'}</p>}
          {error && <p role="alert">{error}</p>}
          {directoryFailed && !comparison && (
            <p role="alert">
              {zh ? '无法确认目录版本，请更新架构后重新选择。' : 'Could not verify the directory. Refresh the architecture and select again.'}
            </p>
          )}
          {mode === 'architecture' && (
            <div className="arch-title">
              <h1>{zh ? '项目架构' : 'Project architecture'}</h1>
              {!sample && (
                <button
                  type="button"
                  className="arch-refresh"
                  disabled={refreshing}
                  onClick={() => setRefreshId((id) => id + 1)}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="15"
                    height="15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M14 2v4h-4M13.6 6A6 6 0 1 0 14 10" />
                  </svg>
                  {zh ? '更新架构' : 'Refresh'}
                </button>
              )}
            </div>
          )}
          {mode === 'architecture' && workspace && (
            <>
              {graph.summary && <p className="arch-summary">{graph.summary}</p>}
              <p
                className="arch-meta"
                data-session-id={workspace.version?.sessionId}
                data-generation={workspace.version?.generation}
              >
                {workspace.version && !matchesVersion(version, workspace.version) && (
                  <strong role="status">{zh ? '上一版架构 · ' : 'Previous architecture · '}</strong>
                )}
                {workspace.head && (
                  <code>
                    {workspace.head.name} · {short(workspace.head.sha)}
                  </code>
                )}
                {zh ? '工作区' : 'Working tree'} · {graph.modules.length}{' '}
                {zh ? '个模块' : 'modules'} ·{' '}
                {graph.modules.reduce((n, m) => n + m.files.length, 0)}{' '}
                {zh ? '个源码文件' : 'source files'}
              </p>
            </>
          )}
          {mode === 'compare' && (
            <>
              <h1>{zh ? '版本间的变化' : 'Changes between revisions'}</h1>
              {sample?.increment && sample.branches && (
                <div className="sample-revisions">
                  {[sample.increment, sample.branches].map((revision, i) => (
                    <button
                      type="button"
                      key={i}
                      aria-pressed={revision === pair}
                      onClick={() => {
                        setPair(revision);
                        setSelected('');
                      }}
                    >
                      {i === 0 ? '单次提交' : '两条分支'}
                    </button>
                  ))}
                </div>
              )}
              {!sample && workspace && !workspace.head && (
                <p>{zh ? '当前目录没有可比较的 Git 提交。' : 'No local commits to compare.'}</p>
              )}
              {!sample && workspace?.head && (
                <form
                  className="arch-choice"
                  onSubmit={(event) => {
                    event.preventDefault();
                    compare(left.trim(), right.trim());
                  }}
                >
                  <datalist id="arch-refs">
                    {workspace?.branches.map((ref) => <option key={ref.name} value={ref.name} />)}
                  </datalist>
                  <input
                    required
                    onFocus={(e) => e.currentTarget.select()}
                    list="arch-refs"
                    value={left}
                    onChange={(e) => setLeft(e.target.value)}
                    aria-label={zh ? '起始版本' : 'Left ref'}
                    placeholder={zh ? '分支或提交' : 'Branch or commit'}
                  />
                  <span>→</span>
                  <input
                    onFocus={(e) => e.currentTarget.select()}
                    list="arch-refs"
                    value={right}
                    onChange={(e) => setRight(e.target.value)}
                    aria-label={zh ? '目标版本' : 'Right ref'}
                    placeholder={zh ? '工作区（可填分支或提交）' : 'Worktree or branch / commit'}
                  />
                  <button type="submit" className="arch-primary" disabled={busy}>
                    {zh ? '比较' : 'Compare'}
                  </button>
                </form>
              )}
              {pair && <DiffSummary comparison={pair} zh={zh} />}
              {pair && (
                <Group
                  title={zh ? '证据不足的依赖变化' : 'Insufficient evidence for dependency changes'}
                  files={map.unknown.map((edge) => reviewLine(edge, zh, !pair.right.sha))}
                  open
                />
              )}
            </>
          )}
          {mode === 'plan' && (
            <>
              <div className="arch-title">
                <h1>{editing ? (zh ? '改动计划' : 'Change plan') : plan?.title}</h1>
                {!editing && (
                  <button
                    type="button"
                    onClick={() => {
                      current.current?.abort();
                      setBusy(false);
                      setEditing(true);
                    }}
                  >
                    {zh ? '编辑计划' : 'Edit plan'}
                  </button>
                )}
              </div>
              {editing && (
                <div className="arch-editor">
                  <label htmlFor="arch-draft">
                    {zh
                      ? '每行一个文件路径，或粘贴 MCP 返回的 plan 对象。'
                      : 'One file per line, or paste the plan object returned by MCP.'}
                  </label>
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    id="arch-draft"
                    rows={6}
                    placeholder={'src/server.ts\nsrc/ui/view.ts'}
                  />
                  <div>
                    <button
                      type="button"
                      className="arch-primary"
                      disabled={!workspace}
                      onClick={apply}
                    >
                      {zh ? '预览影响' : 'Preview impact'}
                    </button>
                    {plan && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraft(JSON.stringify(plan, null, 2));
                          setEditing(false);
                          setError('');
                        }}
                      >
                        {zh ? '取消' : 'Cancel'}
                      </button>
                    )}
                  </div>
                </div>
              )}
              {plan && !editing && (
                <>
                  <div className="arch-title">
                    <Group title={zh ? '计划文件' : 'Planned paths'} files={plan.files} />
                    {workspace?.head && (!sample || sample.working) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => compare(plan.base ?? workspace.head!.sha!, '', true)}
                      >
                        {zh ? '核对工作区' : 'Check working tree'}
                      </button>
                    )}
                  </div>
                  {checked && <PlanStatus plan={plan} result={checked} zh={zh} />}
                </>
              )}
            </>
          )}
          {changed && (
            <div className="arch-legend">
              <span className="direct">
                {map.direct.size}{' '}
                {proposal
                  ? zh
                    ? '个计划模块'
                    : 'planned modules'
                  : zh
                    ? '个变更模块'
                    : 'modules changed'}
              </span>
              {map.review.size > 0 && (
                <span className="review">
                  {map.review.size} {zh ? '个依赖方待复核' : 'dependents to review'}
                </span>
              )}
              {map.edits.map((edge) => (
                <code key={linkKey(edge)} className={edge.action}>
                  {edge.action === 'add' ? '+' : '−'} {edge.from} → {edge.to}
                </code>
              ))}
            </div>
          )}
          {workspace && !map.modules.length && (
            <p>{zh ? '未找到可识别的源码。' : 'No supported source files found.'}</p>
          )}
          {workspace && (
            <ModuleDiagram
              trees={trees}
              modules={map.modules}
              links={map.links}
              selected={node?.id ?? ''}
              onSelect={select}
              status={status}
              edits={map.edits}
              lang={locale}
            />
          )}
          <Group title={zh ? '依赖分析不完整' : 'Partial dependency analysis'} files={incomplete} />
        </section>
        {workspace && node && (
          <aside key={mode + node.id} className="arch-detail" ref={info} aria-live="polite">
            <h2>{node.name}</h2>
            {node.name !== node.id && <code>{node.id}</code>}
            {node.description && <p>{node.description}</p>}
            {tree && (
              <ModuleStructure
                key={
                  depth +
                  ':' +
                  (comparison?.left.sha ?? '') +
                  ':' +
                  (comparison?.right.sha ?? '') +
                  ':' +
                  (proposal?.title ?? '')
                }
                tree={tree}
                zh={zh}
                contentHashes={graph.contentHashes}
                files={sample || comparison?.right.sha ? undefined : files}
                readable={new Set(node.files)}
                onRead={comparison?.right.sha ? undefined : onRead}
              />
            )}
            {mode === 'architecture' && related.length > 0 && (
              <section className="arch-flows">
                <h3>{zh ? '相关流程' : 'Related flows'}</h3>
                {related.map(({ flow, steps }) => (
                  <div key={flow.id}>
                    <p>{flow.title}</p>
                    {steps.map(({ step, number }) => (
                      <button
                        type="button"
                        className="arch-jump"
                        key={step.id}
                        onClick={() => onStep(flow.id, step.id)}
                      >
                        {number && <small>{number}</small>}
                        <span>{step.label}</span>
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 16 16"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path d="M2 8h11M8 3l5 5-5 5" />
                        </svg>
                      </button>
                    ))}
                  </div>
                ))}
              </section>
            )}
            {map.review.has(node.id) && (
              <p className="arch-note">
                {zh ? '需复核，引用了 ' : 'Review because it imports '}
                {map.review.get(node.id)}
              </p>
            )}
            {(['from', 'to'] as const).map((direction, i) => {
              const adjacent = map.links.filter((edge) => edge[direction] === node.id);
              if (!adjacent.length) return null;
              return (
                <section key={direction}>
                  <h3>{(zh ? ['依赖', '被引用'] : ['Imports', 'Used by'])[i]}</h3>
                  {adjacent.map((edge) => {
                    const target = i ? edge.from : edge.to;
                    const match = (item: typeof edge) => linkKey(item) === linkKey(edge);
                    const evidence =
                      graph.dependencies.find(match)?.evidence ??
                      comparison?.before.dependencies.find(match)?.evidence ??
                      [];
                    const edit = map.edits.find(match);
                    const uncertain = map.unknown.some(match);
                    return (
                      <div className="arch-relation" key={target}>
                        <button type="button" onClick={() => select(target)}>
                          {edit && (edit.action === 'add' ? '+ ' : '− ')}
                          {target} ↗
                          {uncertain && (zh ? ' · 证据不足' : ' · Insufficient evidence')}
                        </button>
                        {evidence.length > 0 && (
                          <Group title={zh ? '引用文件' : 'Sources'} files={evidence} />
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            <button
              type="button"
              className="arch-return"
              onClick={() => root.current?.scrollTo({ top: 0 })}
            >
              ↑ {zh ? '查看依赖图' : 'Dependency map'}
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
