import type {
  FileAnalysis,
  Diagnostic,
  IndexMetrics,
  ProjectCoverage,
  ProjectNarrative,
  ProjectPatch,
  ProjectSnapshot,
  ProjectVersion
} from '@shishan/protocol';

export interface ProjectState extends ProjectVersion {
  rootName: string;
  projectNarrative: ProjectNarrative | null;
  projectDiagnostics: readonly Diagnostic[];
  files: ReadonlyMap<string, FileAnalysis>;
  coverage: ProjectCoverage;
  metrics: IndexMetrics;
}

// @shishan function initialize-page-state
// @summary 从完整快照建立页面状态，记录索引会话和代数。首次打开和重连恢复都以快照里的文件清单为准。
// @input snapshot 本地服务或静态导出提供的完整分析结果。
// @output 按文件路径查找说明的页面状态，以及当前版本、覆盖情况和项目总览。
export function stateFromSnapshot(snapshot: ProjectSnapshot): ProjectState {
  return {
    rootName: snapshot.rootName,
    sessionId: snapshot.sessionId,
    generation: snapshot.generation,
    projectNarrative: snapshot.projectNarrative,
    projectDiagnostics: snapshot.projectDiagnostics,
    files: new Map(snapshot.files.map((file) => [file.path, file])),
    coverage: snapshot.coverage,
    metrics: snapshot.metrics
  };
}

// @shishan function apply-live-update
// @label 更新页面上的代码说明
// @summary 只合并同一会话中紧接当前代数的补丁，未变化的文件继续使用原分析对象。
// @input state 页面当前保存的项目分析状态。
// @input patch 同一本地服务发来的新版本结果，包含要替换和移除的文件记录。
// @output 补丁不能接续当前版本时返回原状态，由连接端决定是否重取完整快照。
// @note 只合并分析结果，不读取源码，也不判断自然语言说明是否准确。
export function applyProjectPatch(
  state: ProjectState,
  patch: ProjectPatch
): ProjectState {
  // @shishan branch ignore-old-update
  // @label 核对补丁的会话和起点
  // @summary 会话变化、缺代或起点不符时保留当前内容。旧版双方都没有会话标识时只接收连续的下一代。
  // @condition 补丁无法从当前页面的版本直接接续。
  if (
    patch.sessionId !== state.sessionId ||
    patch.generation !== state.generation + 1 ||
    (state.sessionId !== undefined
      ? patch.baseGeneration !== state.generation
      : patch.baseGeneration !== undefined)
  ) {
    return state;
  }
  // @shishan detail keep-previous-state
  // @summary 先复制文件索引再修改，让原页面状态仍可被引用；没有变化的文件继续复用原分析对象。
  const files = new Map(state.files);
  // @shishan loop remove-deleted-files
  // @label 移除已删除文件的说明
  // @summary 逐个移除已删除文件的分析记录，直到本次删除清单处理完。
  for (const path of patch.removedFiles) {
    files.delete(path);
  }
  // @shishan loop replace-changed-files
  // @label 加入新增或变化的说明
  // @summary 逐个加入新增文件或替换变化文件的分析记录，直到本次更新清单处理完。
  for (const file of patch.upsertFiles) {
    files.set(file.path, file);
  }
  // @shishan step publish-page-state
  // @label 返回新版本的页面状态
  // @summary 返回新版本页面状态；项目总览只有在服务明确报告变化时才替换，其他时候沿用原总览。
  return {
    ...state,
    generation: patch.generation,
    projectNarrative: patch.projectNarrativeChanged
      ? (patch.projectNarrative ?? null)
      : state.projectNarrative,
    projectDiagnostics: patch.projectNarrativeChanged
      ? (patch.projectDiagnostics ?? [])
      : state.projectDiagnostics,
    files,
    coverage: patch.coverage,
    metrics: patch.metrics
  };
}

// A ready event identifies the active service. Patches from a retired stream
// cannot select a session, even when their generation is higher.
export function liveProject(
  read: (signal: AbortSignal) => Promise<ProjectSnapshot>,
  publish: (state: ProjectState, recovered: boolean) => void,
  fail: (reason: unknown) => void
) {
  let state: ProjectState | undefined;
  let target: ProjectVersion | undefined;
  let pending: AbortController | undefined;

  async function load(version?: ProjectVersion): Promise<void> {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    target = version;
    try {
      const snapshot = await read(request.signal);
      if (request.signal.aborted) return;
      if (target && (snapshot.sessionId !== target.sessionId || snapshot.generation < target.generation)) {
        // A newer event arrived during the read. Coalesce missed patches into one new snapshot.
        if (target !== version) return load(target);
        throw Error('Project snapshot does not match the live service version.');
      }
      const recovered = !!state;
      state = stateFromSnapshot(snapshot);
      target = state;
      publish(state, recovered);
    } catch (reason) {
      if (!request.signal.aborted) fail(reason);
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  return {
    start: () => load(),
    ready(version: ProjectVersion) {
      // Legacy servers cannot distinguish restarts, so reconnect with a full read.
      if (version.sessionId && state?.sessionId === version.sessionId &&
          state.generation >= version.generation) return;
      if (pending && !target) {
        target = version;
        return;
      }
      return load(version);
    },
    heartbeat(version: ProjectVersion) {
      if (pending || (target && target.sessionId !== version.sessionId)) return;
      if (!state || state.sessionId !== version.sessionId || version.generation > state.generation)
        return load(version);
    },
    patch(patch: ProjectPatch) {
      if (target && (patch.sessionId !== target.sessionId || patch.generation <= target.generation))
        return;
      if (pending) {
        target = patch;
        return;
      }
      if (!state) return load(patch);
      const next = applyProjectPatch(state, patch);
      if (next === state) return load(patch);
      state = next;
      target = next;
      publish(next, false);
    },
    close: () => pending?.abort()
  };
}
