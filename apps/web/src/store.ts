import type {
  FileAnalysis,
  Diagnostic,
  IndexMetrics,
  ProjectCoverage,
  ProjectNarrative,
  ProjectPatch,
  ProjectSnapshot
} from '@shishan/protocol';

export interface ProjectState {
  rootName: string;
  generation: number;
  projectNarrative: ProjectNarrative | null;
  projectDiagnostics: readonly Diagnostic[];
  files: ReadonlyMap<string, FileAnalysis>;
  coverage: ProjectCoverage;
  metrics: IndexMetrics;
}

// @shishan function initialize-page-state
// @summary 用一次完整的项目分析结果建立页面状态，让用户首次打开时就能浏览已有的代码说明。
// @input snapshot 本地服务或静态导出提供的完整分析结果。
// @output 按文件路径查找说明的页面状态，以及当前版本、覆盖情况和项目总览。
export function stateFromSnapshot(snapshot: ProjectSnapshot): ProjectState {
  return {
    rootName: snapshot.rootName,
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
// @summary 把新到达的分析结果合入页面，让用户看到变化后的代码说明，同时保留未变化文件的分析对象。
// @input state 页面当前保存的项目分析状态。
// @input patch 同一本地服务发来的新版本结果，包含要替换和移除的文件记录。
// @output 更新后的页面状态；版本相同或更旧时直接返回原状态。
// @note 只合并分析结果，不读取源码，也不判断自然语言说明是否准确。
export function applyProjectPatch(
  state: ProjectState,
  patch: ProjectPatch
): ProjectState {
  // @shishan branch ignore-old-update
  // @label 忽略相同或更旧的版本
  // @summary 忽略版本相同或更旧的结果，避免页面退回已经看过的旧状态。
  // @condition 收到的版本号不大于页面当前版本号。
  if (patch.generation <= state.generation) {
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
