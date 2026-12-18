import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Diagnostic,
  FileAnalysis,
  NarrativeNode,
  ProjectNarrativeNode,
  ProjectPatch,
  ProjectSnapshot,
  SourceRange
} from '@shishan/protocol';
import { moduleId } from '@shishan/protocol/architecture';
import { useWorkspaceNav, WorkspaceNav, WorkspaceSettings } from './WorkspaceNav.js';
import { ArchitectureView } from './ArchitectureView.js';
import { FlowReader, linearSteps } from './FlowReader.js';
import { narrativeDetails } from './narrative-levels.js';
import { NarrativeContent } from './NarrativeNodeInspector.js';
import { NarrativeGraph } from './NarrativeGraph.js';
import { ProjectNodeInspector } from './ProjectNodeInspector.js';
import { ProjectNarrativeGraph } from './ProjectNarrativeGraph.js';
import { SourcePanel } from './SourcePanel.js';
import { narrativeTitle } from './graph-reading.js';
import {
  I18nProvider,
  resolveUiLocale,
  translate,
  type MessageKey,
  type MessageValues,
  type UiLocale
} from './i18n.js';
import { readStaticData } from './static-data.js';
import { applyProjectPatch, stateFromSnapshot, type ProjectState } from './store.js';
import { updatePathSummary } from './update-summary.js';

interface Selection {
  path: string;
  narrativeId: string;
}

interface DiagnosticEntry {
  file?: FileAnalysis;
  diagnostic: Diagnostic;
}

type WorkspaceView = 'overview' | 'functions';

const STATIC_DATA = readStaticData();

function initialLocale(): UiLocale {
  const params = new URLSearchParams(window.location.search);
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem('shishan.locale');
  } catch {
    // Storage can be disabled for local or embedded exports.
  }
  return resolveUiLocale(params.get('lang'), stored, window.navigator.language);
}

function firstSelection(files: Iterable<FileAnalysis>): Selection | undefined {
  for (const file of files) {
    const narrative = file.functions[0];
    if (narrative) {
      return { path: file.path, narrativeId: narrative.id };
    }
  }
  return undefined;
}

function findNarrative(state: ProjectState, selection?: Selection): NarrativeNode | undefined {
  if (!selection) {
    return undefined;
  }
  return state.files
    .get(selection.path)
    ?.functions.find((item) => item.id === selection.narrativeId);
}

export default function App() {
  const [project, setProject] = useState<ProjectState | undefined>(() =>
    STATIC_DATA ? stateFromSnapshot(STATIC_DATA.snapshot) : undefined
  );
  const navigation = useWorkspaceNav({ readerOnly: Boolean(STATIC_DATA) });
  const { route, update } = navigation;
  const { page, flow: flowId = '', step: openStep = '', graph: graphMode = false } = route;
  const inReader = page === 'reader';
  const [hasGit, setHasGit] = useState(true);
  const [architectureSource, setArchitectureSource] = useState<{
    range: SourceRange;
    wholeFile: boolean;
  }>();
  const view: WorkspaceView =
    project?.projectNarrative?.flows.length && !route.functions ? 'overview' : 'functions';
  const [locale, setLocale] = useState<UiLocale>(initialLocale);
  const [narrowScreen, setNarrowScreen] = useState(
    () => window.matchMedia('(max-width: 760px)').matches
  );
  const [sidebarOpen, setSidebarOpen] = useState(!narrowScreen);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState<Selection>();
  const [sourceRange, setSourceRange] = useState<SourceRange>();
  const [connected, setConnected] = useState(Boolean(STATIC_DATA));
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const projectRef = useRef<ProjectState | undefined>(project);
  const pendingPatchesRef = useRef<ProjectPatch[]>([]);
  const projectNodeTrigger = useRef<HTMLElement | null>(null);
  const t = useCallback(
    (key: MessageKey, values?: MessageValues) => translate(locale, key, values),
    [locale]
  );

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      window.localStorage.setItem('shishan.locale', locale);
    } catch {
      // Storage can be disabled for local or embedded exports.
    }
  }, [locale]);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  useEffect(() => {
    if (STATIC_DATA) {
      return;
    }
    let disposed = false;
    const loadSnapshot = async (): Promise<void> => {
      try {
        const response = await fetch('/api/project');
        if (!response.ok) {
          throw new Error('Project request failed with ' + response.status + '.');
        }
        const snapshot = (await response.json()) as ProjectSnapshot;
        if (!disposed) {
          let next = stateFromSnapshot(snapshot);
          if (projectRef.current && projectRef.current.generation > next.generation) {
            next = projectRef.current;
          }
          for (const patch of pendingPatchesRef.current.sort(
            (left, right) => left.generation - right.generation
          )) {
            next = applyProjectPatch(next, patch);
          }
          pendingPatchesRef.current = [];
          projectRef.current = next;
          setProject(next);
          setError('');
        }
      } catch (reason) {
        if (!disposed) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      }
    };

    const events = new EventSource('/api/events');
    events.addEventListener('ready', (event) => {
      setConnected(true);
      const ready = JSON.parse((event as MessageEvent<string>).data) as {
        generation: number;
      };
      if (projectRef.current && ready.generation > projectRef.current.generation) {
        void loadSnapshot();
      }
    });
    events.addEventListener('patch', (event) => {
      const patch = JSON.parse((event as MessageEvent<string>).data) as ProjectPatch;
      const current = projectRef.current;
      if (!current) {
        pendingPatchesRef.current.push(patch);
        return;
      }
      const next = applyProjectPatch(current, patch);
      projectRef.current = next;
      setProject(next);
    });
    events.onerror = () => {
      setConnected(false);
    };
    void loadSnapshot();

    return () => {
      disposed = true;
      events.close();
    };
  }, []);

  const allFiles = useMemo(
    () =>
      project
        ? [...project.files.values()].sort((left, right) => left.path.localeCompare(right.path))
        : [],
    [project?.files]
  );
  const narratedFiles = useMemo(
    () => allFiles.filter((file) => file.functions.length > 0),
    [allFiles]
  );
  const diagnostics = useMemo<DiagnosticEntry[]>(
    () =>
      [
        ...(project?.projectDiagnostics.map((diagnostic) => ({ diagnostic })) ?? []),
        ...allFiles.flatMap((file) => file.diagnostics.map((diagnostic) => ({ file, diagnostic })))
      ].filter(({ diagnostic }) => diagnostic.severity !== 'info'),
    [allFiles, project?.projectDiagnostics]
  );
  const staleDiagnostics = useMemo(
    () => diagnostics.filter(({ diagnostic }) => diagnostic.code === 'SHISHAN501'),
    [diagnostics]
  );
  const files = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) {
      return narratedFiles;
    }
    return narratedFiles.filter(
      (file) =>
        file.path.toLowerCase().includes(query) ||
        file.language.toLowerCase().includes(query) ||
        file.functions.some(
          (item) =>
            item.name?.toLowerCase().includes(query) ||
            item.localId.toLowerCase().includes(query) ||
            item.summary.toLowerCase().includes(query)
        )
    );
  }, [filter, narratedFiles]);
  const displayedFiles = files.slice(0, 500);
  const narrative = project ? findNarrative(project, selection) : undefined;
  const selectedVersion =
    project && selection ? project.files.get(selection.path)?.contentHash : undefined;
  const projectFlows = project?.projectNarrative?.flows ?? [];
  const activeFlow = useMemo(() => {
    const story = project?.projectNarrative;
    if (!story) {
      return undefined;
    }
    return (
      story.flows.find((flow) => flow.id === flowId) ??
      story.flows.find((flow) => flow.id === story.entryFlow) ??
      story.flows[0]
    );
  }, [flowId, project?.projectNarrative]);
  const steps = useMemo(() => activeFlow && linearSteps(activeFlow), [activeFlow]);
  const reading = steps && !graphMode;
  const inspectedProjectNodeId = reading ? '' : openStep;
  const inspectedProjectNode = useMemo(
    () => activeFlow?.nodes.find((node) => node.id === inspectedProjectNodeId),
    [activeFlow, inspectedProjectNodeId]
  );
  const inspectedNarrative = useMemo(() => {
    const source = inspectedProjectNode?.source;
    if (!project || !source?.narrativeId) {
      return undefined;
    }
    return project.files.get(source.path)?.functions.find((item) => item.id === source.narrativeId);
  }, [inspectedProjectNode, project]);

  useEffect(() => {
    setArchitectureSource(undefined);
    if (!inReader) setSourceRange(undefined);
    if (narrowScreen) setSidebarOpen(false);
  }, [page, narrowScreen]);
  useEffect(() => {
    if (
      project &&
      inReader &&
      openStep &&
      !activeFlow?.nodes.some((node) => node.id === openStep)
    ) {
      update({ step: '' });
      setSourceRange(undefined);
    }
  }, [activeFlow, project, inReader, openStep, update]);

  useEffect(() => {
    if (!project || view !== 'functions') {
      return;
    }
    const selected = findNarrative(project, selection);
    if (!selected) {
      const next = firstSelection(files);
      setSelection(next);
      setSourceRange(undefined);
    }
  }, [files, project, selection, view]);

  useEffect(() => {
    if (view === 'functions' && narrative && selectedVersion) {
      setSourceRange((current) => (current ? narrative.source : undefined));
    }
  }, [narrative?.id, selectedVersion, view]);

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 760px)');
    const resize = () => {
      setNarrowScreen(narrow.matches);
      setSidebarOpen(!narrow.matches);
    };
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    if (!sidebarOpen || !narrowScreen) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('#project-info:popover-open')
      ) {
        setSidebarOpen(false);
        sidebarToggle.current?.focus();
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [sidebarOpen, narrowScreen]);

  const closeDrawer = () => {
    if (narrowScreen) {
      setSidebarOpen(false);
      sidebarToggle.current?.focus();
    }
  };
  const selectNarrative = useCallback((path: string, item: NarrativeNode): void => {
    setSelection({ path, narrativeId: item.id });
    setSourceRange(undefined);
  }, []);
  const selectSource = useCallback((range: SourceRange): void => {
    setSourceRange(range);
  }, []);
  const inspectProjectNode = useCallback(
    (node: ProjectNarrativeNode): void => {
      projectNodeTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      update({ step: node.id });
    },
    [update]
  );
  const closeProjectNode = useCallback(() => {
    update({ step: '' });
    projectNodeTrigger.current?.focus({ preventScroll: true });
  }, [update]);
  const openProjectFunction = useCallback(
    (node: ProjectNarrativeNode): void => {
      const source = node.source;
      if (!source?.narrativeId || !project) {
        return;
      }
      const target = project.files
        .get(source.path)
        ?.functions.find((item) => item.id === source.narrativeId);
      if (!target) {
        return;
      }
      update({ functions: true });
      selectNarrative(source.path, target);
    },
    [project, selectNarrative, update]
  );

  const openDiagnostic = useCallback(
    ({ file, diagnostic }: DiagnosticEntry): void => {
      if (file) {
        const target = diagnostic.annotationId
          ? file.functions.find((item) => item.localId === diagnostic.annotationId)
          : undefined;
        if (target) {
          update({ functions: true });
          selectNarrative(file.path, target);
        }
      } else if (diagnostic.annotationId && project?.projectNarrative) {
        const targetFlow = project.projectNarrative.flows.find((flow) =>
          flow.nodes.some((node) => node.id === diagnostic.annotationId)
        );
        if (targetFlow) {
          update({
            functions: false,
            flow: targetFlow.id,
            step: diagnostic.annotationId,
            graph: false
          });
        }
      }
      if (diagnostic.range) {
        setSourceRange(diagnostic.range);
      }
    },
    [project?.projectNarrative, selectNarrative, update]
  );

  if (!project) {
    return (
      <I18nProvider locale={locale}>
        <main className="loading-screen">
          <img className="brand-mark" src="./shishan.png" alt="" />
          <h1>ShiShan</h1>
          <p>{error || t('loading.index')}</p>
        </main>
      </I18nProvider>
    );
  }

  const languageSwitch = (
    <label className="language-switcher">
      <span className="settings-language">{t('language.label')}</span>
      <select
        aria-label={t('language.label')}
        value={locale}
        onChange={(event) => setLocale(event.target.value as UiLocale)}
      >
        <option value="zh-CN">{t('language.zh')}</option>
        <option value="en">{t('language.en')}</option>
      </select>
    </label>
  );
  const showSource = Boolean(sourceRange);
  const selectFlow = (id: string) => {
    if (id !== activeFlow?.id) {
      update({ flow: id, step: '', graph: false });
      setSourceRange(undefined);
    }
    closeDrawer();
  };
  const selectView = (next: WorkspaceView) => {
    if (next === view) return;
    update({ functions: next === 'functions' });
    setSourceRange(undefined);
  };

  return (
    <I18nProvider locale={locale}>
      <div className="app-shell">
        <header className="topbar">
          <div className="brand">
            <button
              type="button"
              className="project-button"
              popoverTarget="project-info"
              title={t('nav.project')}
            >
              <img className="brand-mark" src="./shishan.png" alt="ShiShan" />
              <strong>{project.rootName}</strong>
              <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path d="m2 4 4 4 4-4" />
              </svg>
            </button>
            <section popover="auto" id="project-info">
              <h2>{project.projectNarrative?.title ?? project.rootName}</h2>
              {project.projectNarrative && <p>{project.projectNarrative.summary}</p>}
              <dl>
                <dt>{t('stats.flows')}</dt>
                <dd>{projectFlows.length}</dd>
                <dt>{t('stats.coverage')}</dt>
                <dd>{project.coverage.percent}%</dd>
                <dt>{t('stats.functions')}</dt>
                <dd>
                  {project.coverage.narratedFunctions}/{project.coverage.totalFunctions}
                </dd>
                <dt>{t('stats.diagnostics')}</dt>
                <dd>{diagnostics.length}</dd>
                <dt>{t('stats.freshness')}</dt>
                <dd>{t('status.stale', { count: staleDiagnostics.length })}</dd>
              </dl>
            </section>
          </div>
          {!STATIC_DATA && <WorkspaceNav nav={navigation} locale={locale} compare={hasGit} />}
          <div className="project-stats">
            <span
              className={
                STATIC_DATA
                  ? 'connection static'
                  : connected
                    ? 'connection live'
                    : 'connection waiting'
              }
            >
              <i />
              {STATIC_DATA
                ? t('status.static')
                : connected
                  ? t('status.live')
                  : t('status.reconnecting')}
            </span>
            {STATIC_DATA ? (
              languageSwitch
            ) : (
              <WorkspaceSettings nav={navigation} locale={locale}>
                {languageSwitch}
              </WorkspaceSettings>
            )}
          </div>
        </header>

        {!STATIC_DATA && (
          <ArchitectureView
            locale={locale}
            route={route}
            update={update}
            depth={navigation.depth}
            onGit={setHasGit}
            onRead={(path, line, endLine) =>
              setArchitectureSource({
                wholeFile: !line,
                range: {
                  path,
                  start: { line: (line ?? 1) - 1, column: 0 },
                  end: { line: (endLine ?? 1) - 1, column: 0 }
                }
              })
            }
            flows={projectFlows}
            onStep={(flow, step) => {
              update({ page: 'reader', flow, step, graph: false, functions: false });
              setSourceRange(undefined);
            }}
          />
        )}
        {!inReader && architectureSource && (
          <div className="arch-source">
            <SourcePanel
              key={architectureSource.range.path + ':' + architectureSource.range.start.line}
              wholeFile={architectureSource.wholeFile}
              range={architectureSource.range}
              version={project.files.get(architectureSource.range.path)?.contentHash}
              onClose={() => setArchitectureSource(undefined)}
            />
          </div>
        )}
        <div
          hidden={!inReader}
          className={
            'workspace workspace-' +
            view +
            (showSource ? ' source-open' : ' source-closed') +
            (sidebarOpen ? ' sidebar-open' : ' sidebar-closed')
          }
        >
          <button
            ref={sidebarToggle}
            className="sidebar-toggle reader-toggle"
            type="button"
            aria-controls="project-navigation"
            aria-label={t('nav.sidebar')}
            title={t('nav.sidebar')}
            aria-expanded={sidebarOpen}
            onClick={() => {
              if (narrowScreen) setSourceRange(undefined);
              setSidebarOpen((value) => !value);
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <rect x="1.5" y="2.5" width="15" height="13" rx="2.5" />
              <path d="M7 3v12" />
            </svg>
          </button>
          {sidebarOpen && (
            <button
              type="button"
              className="drawer-shade"
              tabIndex={-1}
              aria-label={t('nav.sidebar')}
              onClick={closeDrawer}
            />
          )}
          <nav
            className="file-sidebar"
            id="project-navigation"
            aria-label={t('nav.sidebar')}
            hidden={!sidebarOpen}
          >
            <div className="sidebar-heading">
              {projectFlows.length > 0 && (
                <div className="view-switcher" role="tablist" aria-label={t('nav.level')}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'overview'}
                    className={view === 'overview' ? 'active' : ''}
                    onClick={() => selectView('overview')}
                  >
                    {t('nav.overview')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'functions'}
                    className={view === 'functions' ? 'active' : ''}
                    onClick={() => selectView('functions')}
                  >
                    {t('nav.functions')}
                  </button>
                </div>
              )}
              {view === 'functions' && narratedFiles.length > 0 ? (
                <label>
                  <span className="visually-hidden">{t('sidebar.filterAria')}</span>
                  <input
                    type="search"
                    value={filter}
                    placeholder={t('sidebar.filterPlaceholder')}
                    onChange={(event) => setFilter(event.target.value)}
                  />
                </label>
              ) : null}
            </div>
            <section className="quality-panel" hidden={!diagnostics.length}>
              <button
                className="quality-toggle"
                type="button"
                aria-expanded={diagnosticsOpen}
                onClick={() => setDiagnosticsOpen((value) => !value)}
              >
                <span>{t('diagnostics.title')}</span>
                <strong>{diagnostics.length}</strong>
              </button>
              {diagnosticsOpen ? (
                <div className="diagnostic-list">
                  {diagnostics.map((entry, index) => (
                    <button
                      type="button"
                      key={entry.diagnostic.code + ':' + entry.diagnostic.path + ':' + index}
                      onClick={() => {
                        openDiagnostic(entry);
                        closeDrawer();
                      }}
                    >
                      <span>
                        {entry.diagnostic.severity} · {entry.diagnostic.code}
                      </span>
                      <strong>{entry.diagnostic.path}</strong>
                      <small>{entry.diagnostic.message}</small>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>

            {view === 'overview' ? (
              <div className="flow-sidebar">
                <section className="flow-list" aria-label={t('stats.flows')}>
                  {projectFlows.map((flow) => (
                    <button
                      type="button"
                      key={flow.id}
                      className={activeFlow?.id === flow.id ? 'active' : ''}
                      aria-current={activeFlow?.id === flow.id ? 'page' : undefined}
                      onClick={() => selectFlow(flow.id)}
                    >
                      <strong>{flow.title}</strong>
                    </button>
                  ))}
                </section>
              </div>
            ) : (
              <div className="file-list">
                {displayedFiles.map((file) => (
                  <section className="file-group" key={file.path}>
                    <header>
                      <span className={'language-dot lang-' + file.language} />
                      <span title={file.path}>{file.path}</span>
                      {file.diagnostics.length > 0 ? (
                        <small>{file.diagnostics.length}</small>
                      ) : null}
                    </header>
                    {file.functions.map((item) => (
                      <button
                        className={
                          selection?.narrativeId === item.id
                            ? 'function-link active'
                            : 'function-link'
                        }
                        key={item.id}
                        type="button"
                        onClick={() => {
                          selectNarrative(file.path, item);
                          closeDrawer();
                        }}
                      >
                        <span>{item.name ?? item.localId}</span>
                        {file.diagnostics.some(
                          (diagnostic) =>
                            diagnostic.code === 'SHISHAN501' &&
                            diagnostic.annotationId === item.localId
                        ) && <small>{t('status.staleOne')}</small>}
                      </button>
                    ))}
                  </section>
                ))}
                {files.length === 0 && filter.trim() ? (
                  <p className="filter-empty">{t('functions.noMatch', { filter })}</p>
                ) : null}
                {files.length > displayedFiles.length ? (
                  <p className="filter-empty">
                    {t('functions.showingFirst', {
                      shown: displayedFiles.length,
                      total: files.length
                    })}
                  </p>
                ) : null}
              </div>
            )}
            <footer>
              <span>
                {t('update.last', {
                  summary: updatePathSummary(
                    project.metrics.lastUpdate.parsedPaths,
                    project.generation,
                    locale
                  )
                })}
              </span>
              <strong>{project.metrics.lastUpdate.durationMs.toFixed(2)} ms</strong>
            </footer>
          </nav>

          <main className="narrative-workspace" inert={narrowScreen && (sidebarOpen || showSource)}>
            {view === 'overview' && activeFlow ? (
              <>
                <div className="narrative-heading project-flow-heading">
                  <details key={activeFlow.id}>
                    <summary>
                      <h1>{activeFlow.title}</h1>
                    </summary>
                    <p>{activeFlow.summary}</p>
                  </details>
                  {steps && (
                    <button
                      type="button"
                      onClick={() => {
                        update({ graph: !graphMode, step: '' });
                        setSourceRange(undefined);
                      }}
                    >
                      {t(reading ? 'flow.graph' : 'flow.steps')}
                    </button>
                  )}
                </div>
                {reading ? (
                  <div className="reader-scroll" key={activeFlow.id}>
                    <FlowReader
                      steps={steps}
                      selected={openStep}
                      onChange={(id) => {
                        update({ step: id, flow: activeFlow.id });
                        setSourceRange(undefined);
                      }}
                      renderExtra={(node) => {
                        const ref = node.source;
                        if (!ref) return null;
                        const fn = project.files
                          .get(ref.path)
                          ?.functions.find((item) => item.id === ref.narrativeId);
                        const details = fn ? narrativeDetails(fn) : [];
                        return (
                          <>
                            <div className="step-actions">
                              <code>
                                {STATIC_DATA || moduleId(ref.path) === '.' ? (
                                  ref.path
                                ) : (
                                  <>
                                    <button
                                      className="module-link"
                                      type="button"
                                      title={
                                        locale === 'zh-CN'
                                          ? '在架构中定位模块'
                                          : 'Locate module in architecture'
                                      }
                                      onClick={() =>
                                        update({ page: 'architecture', module: moduleId(ref.path) })
                                      }
                                    >
                                      {moduleId(ref.path)}
                                    </button>
                                    {ref.path.slice(moduleId(ref.path).length)}
                                  </>
                                )}
                                {ref.symbol && ' · ' + ref.symbol}
                              </code>
                              {ref.range && (
                                <button type="button" onClick={() => setSourceRange(ref.range)}>
                                  {t('inspector.openSource')}
                                </button>
                              )}
                              {fn && (
                                <button type="button" onClick={() => openProjectFunction(node)}>
                                  {t(
                                    fn.children.length
                                      ? 'inspector.openFunction'
                                      : 'inspector.readFunction'
                                  )}
                                </button>
                              )}
                            </div>
                            {details.length > 0 && (
                              <details className="step-details">
                                <summary>
                                  {t('inspector.implementation')} · {details.length}
                                </summary>
                                {details.map(({ detail }) => (
                                  <button
                                    type="button"
                                    key={detail.id}
                                    onClick={() => selectSource(detail.source)}
                                  >
                                    <code>L{detail.source.start.line + 1}</code> {detail.summary}
                                  </button>
                                ))}
                              </details>
                            )}
                          </>
                        );
                      }}
                    />
                  </div>
                ) : (
                  <ProjectNarrativeGraph
                    flow={activeFlow}
                    selectedNodeId={inspectedProjectNodeId}
                    onInspect={inspectProjectNode}
                  />
                )}
              </>
            ) : narrative ? (
              <>
                <div className="narrative-heading">
                  <div className="function-heading">
                    {activeFlow && (
                      <button
                        type="button"
                        className="sidebar-toggle"
                        title={t('nav.back')}
                        aria-label={t('nav.back')}
                        onClick={() => selectView('overview')}
                      >
                        <svg
                          viewBox="0 0 20 20"
                          width="18"
                          height="18"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          aria-hidden="true"
                        >
                          <path d="m9 4-6 6 6 6M3 10h14" />
                        </svg>
                      </button>
                    )}
                    <div>
                      <code>
                        {selection?.path} · {narrative.name ?? narrative.localId}
                      </code>
                      <h1>{narrativeTitle(narrative)}</h1>
                    </div>
                  </div>
                  <button type="button" onClick={() => setSourceRange(narrative.source)}>
                    {t('flow.viewFunctionSource')}
                  </button>
                </div>
                {narrative.children.length ? (
                  <NarrativeGraph narrative={narrative} onSelectSource={selectSource} />
                ) : (
                  <div key={narrative.id} className="function-reading">
                    <NarrativeContent node={narrative} onSelectSource={selectSource} inline />
                  </div>
                )}
              </>
            ) : (
              <div className="empty-state">
                <h1>{t('flow.noFunctions')}</h1>
                <p>{t('flow.noFunctionsHelp')}</p>
              </div>
            )}
            {view === 'overview' && !reading && activeFlow && inspectedProjectNode ? (
              <ProjectNodeInspector
                flow={activeFlow}
                node={inspectedProjectNode}
                narrative={inspectedNarrative}
                onNavigate={(id) => {
                  update({ step: id });
                  setSourceRange(undefined);
                }}
                onClose={closeProjectNode}
                onSelectSource={selectSource}
                onOpenFunction={openProjectFunction}
              />
            ) : null}
          </main>

          {showSource ? (
            <SourcePanel
              range={sourceRange}
              version={sourceRange ? project.files.get(sourceRange.path)?.contentHash : undefined}
              staticSources={STATIC_DATA?.sources}
              staticMode={Boolean(STATIC_DATA)}
              onClose={() => setSourceRange(undefined)}
            />
          ) : null}
        </div>
      </div>
    </I18nProvider>
  );
}
