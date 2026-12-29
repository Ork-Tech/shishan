import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { basename, relative, resolve, sep } from 'node:path';
import { lstat, readFile, realpath } from 'node:fs/promises';
import {
  PROTOCOL_VERSION,
  type Diagnostic,
  type FileAnalysis,
  type IndexMetrics,
  type ProjectCoverage,
  type ProjectNarrative,
  type ProjectPatch,
  type ProjectSnapshot,
  type UpdateMetrics
} from '@shishan/protocol';
import type { ScanGap } from '@shishan/protocol/architecture';
import { buildArchitecture } from './architecture.js';
import {
  MAX_SOURCE_BYTES,
  CONFIG_FILE,
  discoverSourcePaths
} from './config.js';
import { languageForPath } from './language.js';
import { fileStamp, isWorkspaceInput, WorkspaceInputs } from './workspace-inputs.js';
import { ParserEngine, type ParseResult } from './parser-engine.js';
import {
  GitFreshnessChecker,
  type GitFreshnessOptions
} from './freshness.js';
import {
  PROJECT_NARRATIVE_FILE,
  loadProjectNarrative
} from './project-narrative.js';

export interface ProjectIndexOptions {
  freshness?: GitFreshnessOptions;
}

interface CoverageAccumulator {
  files: number;
  filesWithNarratives: number;
  totalFunctions: number;
  narratedFunctions: number;
  flowNodes: number;
  details: number;
}

const EMPTY_UPDATE: UpdateMetrics = {
  requestedPaths: [],
  parsedPaths: [],
  removedPaths: [],
  unchangedPaths: [],
  reusedFileCount: 0,
  durationMs: 0
};

function normalizeRelative(root: string, input: string): string | undefined {
  const absolute = resolve(root, input);
  const path = relative(root, absolute);
  if (!path || path === '..' || path.startsWith('..' + sep)) {
    return undefined;
  }
  return path.split(sep).join('/');
}

function makeMetrics(): IndexMetrics {
  return {
    totalParseOperations: 0,
    fullParses: 0,
    incrementalParses: 0,
    skippedUnchangedFiles: 0,
    lastUpdate: { ...EMPTY_UPDATE }
  };
}

function projectNarrativeStateKey(
  narrative: ProjectNarrative | null,
  diagnostics: readonly Diagnostic[]
): string {
  return JSON.stringify({ narrative, diagnostics });
}

function oversizeAnalysis(
  path: string,
  size: number,
  modified: number
): FileAnalysis | undefined {
  const language = languageForPath(path);
  if (!language) {
    return undefined;
  }
  return {
    path,
    language,
    contentHash: 'resource-limit:' + size + ':' + modified,
    functions: [],
    symbols: [],
    diagnostics: [
      {
        code: 'SHISHAN002',
        severity: 'warning',
        message:
          'File is ' +
          size +
          ' bytes, above the ' +
          MAX_SOURCE_BYTES +
          '-byte parser safety limit.',
        path,
        suggestion: 'Split the file or raise the limit in a future explicit policy.'
      }
    ],
    coverage: {
      totalFunctions: 0,
      narratedFunctions: 0,
      percent: 100,
      flowNodes: 0,
      details: 0
    },
    parseMode: 'full',
    syntaxError: false
  };
}

function failedAnalysis(
  path: string,
  key: string,
  error: unknown
): FileAnalysis | undefined {
  const language = languageForPath(path);
  if (!language) {
    return undefined;
  }
  return {
    path,
    language,
    contentHash: 'analysis-failure:' + key,
    functions: [],
    symbols: [],
    diagnostics: [
      {
        code: 'SHISHAN003',
        severity: 'error',
        message:
          'File could not be read or parsed: ' +
          (error instanceof Error ? error.message : String(error)),
        path,
        suggestion: 'Check file permissions and retry the scan.'
      }
    ],
    coverage: {
      totalFunctions: 0,
      narratedFunctions: 0,
      percent: 100,
      flowNodes: 0,
      details: 0
    },
    parseMode: 'full',
    syntaxError: false
  };
}

export class ProjectIndex {
  readonly root: string;
  readonly #inputs: WorkspaceInputs;
  readonly #sourceStamps = new Map<string, {
    stamp: string;
    gap?: 'binary' | 'unreadable';
  }>();
  readonly #engine = new ParserEngine();
  readonly #freshness: GitFreshnessChecker | undefined;
  readonly #files = new Map<string, FileAnalysis>();
  readonly #coverage: CoverageAccumulator = {
    files: 0,
    filesWithNarratives: 0,
    totalFunctions: 0,
    narratedFunctions: 0,
    flowNodes: 0,
    details: 0
  };
  readonly #metrics = makeMetrics();
  #projectNarrative: ProjectNarrative | null = null;
  #projectDiagnostics: Diagnostic[] = [];
  readonly #sessionId = randomUUID();
  #generation = 0;

  private constructor(
    root: string,
    inputs: WorkspaceInputs,
    freshness: GitFreshnessChecker | undefined
  ) {
    this.root = resolve(root);
    this.#inputs = inputs;
    this.#freshness = freshness;
  }

  static async create(
    root: string,
    options: ProjectIndexOptions = {}
  ): Promise<ProjectIndex> {
    const resolved = resolve(root);
    const inputs = new WorkspaceInputs(await realpath(resolved));
    await inputs.refreshFilters(true);
    const freshness = options.freshness
      ? await GitFreshnessChecker.create(resolved, options.freshness)
      : undefined;
    return new ProjectIndex(resolved, inputs, freshness);
  }

  get config() {
    return this.#inputs.config;
  }

  pendingInputs() {
    return this.#inputs.pending();
  }

  graphMetadata() {
    return this.#inputs.metadata();
  }

  async sourcePaths() {
    return discoverSourcePaths(this.root, this.config, this.#inputs.accepts);
  }

  // Only bytes captured during the matching indexed read may be reused by the directory.
  indexedSource(path: string, stat: BigIntStats) {
    const entry = this.#sourceStamps.get(path);
    if (!entry || entry.stamp !== fileStamp(stat)) return;
    return { text: this.#engine.content(path), gap: entry.gap };
  }

  async initialize(): Promise<ProjectSnapshot> {
    const paths = await this.sourcePaths();
    await this.#updatePaths([...paths, PROJECT_NARRATIVE_FILE], false);
    return this.snapshot();
  }

  freshnessBase(): string | undefined {
    return this.#freshness?.base;
  }

  #applyCoverage(
    analysis: FileAnalysis,
    direction: 1 | -1
  ): void {
    this.#coverage.files += direction;
    this.#coverage.filesWithNarratives +=
      analysis.coverage.narratedFunctions > 0 ? direction : 0;
    this.#coverage.totalFunctions +=
      direction * analysis.coverage.totalFunctions;
    this.#coverage.narratedFunctions +=
      direction * analysis.coverage.narratedFunctions;
    this.#coverage.flowNodes += direction * analysis.coverage.flowNodes;
    this.#coverage.details += direction * analysis.coverage.details;
  }

  #setFile(path: string, analysis: FileAnalysis): void {
    const previous = this.#files.get(path);
    if (previous) {
      this.#applyCoverage(previous, -1);
    }
    this.#files.set(path, analysis);
    this.#applyCoverage(analysis, 1);
  }

  #removeFile(path: string): boolean {
    const previous = this.#files.get(path);
    if (!previous) {
      return false;
    }
    this.#applyCoverage(previous, -1);
    this.#files.delete(path);
    this.#sourceStamps.delete(path);
    this.#engine.remove(path);
    return true;
  }

  coverage(): ProjectCoverage {
    const total = this.#coverage.totalFunctions;
    return {
      ...this.#coverage,
      percent:
        total === 0
          ? 100
          : Math.round((this.#coverage.narratedFunctions / total) * 10_000) /
            100
    };
  }

  metrics(): IndexMetrics {
    return {
      ...this.#metrics,
      lastUpdate: {
        ...this.#metrics.lastUpdate,
        requestedPaths: [...this.#metrics.lastUpdate.requestedPaths],
        parsedPaths: [...this.#metrics.lastUpdate.parsedPaths],
        removedPaths: [...this.#metrics.lastUpdate.removedPaths],
        unchangedPaths: [...this.#metrics.lastUpdate.unchangedPaths]
      }
    };
  }

  version() {
    return { sessionId: this.#sessionId, generation: this.#generation };
  }

  snapshot(): ProjectSnapshot {
    return {
      protocolVersion: PROTOCOL_VERSION,
      ...this.version(),
      rootName: basename(this.root),
      projectNarrative: this.#projectNarrative,
      projectDiagnostics: [...this.#projectDiagnostics],
      files: [...this.#files.values()].sort((left, right) =>
        left.path.localeCompare(right.path)
      ),
      coverage: this.coverage(),
      metrics: this.metrics()
    };
  }

  buildArchitecture(
    paths: string[],
    contents: ReadonlyMap<string, string>,
    gaps: ReadonlyMap<string, ScanGap['reason']> = new Map()
  ) {
    return buildArchitecture(paths, contents, undefined, gaps, this.#engine);
  }

  file(path: string): FileAnalysis | undefined {
    const normalized = normalizeRelative(this.root, path);
    return normalized ? this.#files.get(normalized) : undefined;
  }

  sourcePath(path: string): string | undefined {
    const normalized = normalizeRelative(this.root, path);
    if (!normalized || !this.#files.has(normalized)) {
      return undefined;
    }
    return resolve(this.root, normalized);
  }

  acceptsSourcePath(path: string): boolean {
    const normalized = normalizeRelative(this.root, path);
    return Boolean(normalized && this.#inputs.accepts(normalized));
  }

  // @shishan function update-requested-files
  // @summary 统一更新源码、筛选范围及架构元数据。合并成同一代后再通知读者。
  // @input inputs 本次可能新增、修改或删除的文件路径。
  // @output 发生变化的文件记录、删除清单，以及需要替换的项目总览。
  async updatePaths(inputs: readonly string[]): Promise<ProjectPatch> {
    return this.#updatePaths(inputs, true);
  }

  async #refreshProjectNarrative(): Promise<boolean> {
    const previous = projectNarrativeStateKey(
      this.#projectNarrative,
      this.#projectDiagnostics
    );
    const result = await loadProjectNarrative(this.root, this.#files);
    this.#projectNarrative = result.narrative;
    this.#projectDiagnostics = [...result.diagnostics, ...this.#inputs.diagnostics()];
    return (
      previous !==
      projectNarrativeStateKey(this.#projectNarrative, this.#projectDiagnostics)
    );
  }

  // @shishan function refresh-changed-files
  // @summary 收齐筛选后的源码分析，再核对转发链。将当前文件和旧目标的诊断变化与架构输入合并为同一代。
  // @input inputs 本批待检查的文件路径，可以包含项目总览清单。
  // @input refreshFreshness 是否刷新已启用的 Git 叙事过期检查。
  // @output 文件更新、删除清单和可能变化的项目总览；实际内容变化时版本号才递增。
  // @effect 更新本地分析记录和覆盖统计，不直接操作页面。
  async #updatePaths(
    inputs: readonly string[],
    refreshFreshness: boolean
  ): Promise<ProjectPatch> {
    const started = performance.now();
    // @shishan detail deduplicate-project-paths
    // @summary 将路径统一为仓库内的相对路径并去重，避免同一文件在本批被重复检查；仓库外路径会被排除。
    const normalizedInputs = [
      ...new Set(
        inputs
          .map((input) => normalizeRelative(this.root, input))
          .filter((path): path is string => Boolean(path))
      )
    ];
    const projectNarrativeRequested = normalizedInputs.includes(
      PROJECT_NARRATIVE_FILE
    );
    const removedPaths: string[] = [];
    const scopeChanged = normalizedInputs.some((path) => path === CONFIG_FILE || path === '.gitignore')
      ? await this.#inputs.refreshFilters() : undefined;
    const requestedSources = normalizedInputs.filter(this.#inputs.accepts);
    if (scopeChanged?.paths) {
      const visible = new Set(scopeChanged.paths);
      for (const path of this.#files.keys()) {
        if (!visible.has(path) && this.#removeFile(path)) removedPaths.push(path);
      }
      for (const path of visible) {
        if (!this.#files.has(path) && !requestedSources.includes(path)) requestedSources.push(path);
      }
    }
    const sourcePaths = refreshFreshness && this.#freshness && (requestedSources.length || removedPaths.length)
      ? (await this.#freshness.refreshPaths([...requestedSources, ...removedPaths])).filter(this.#inputs.accepts)
      : requestedSources;
    const requestedPaths = [
      ...sourcePaths,
      ...normalizedInputs.filter(isWorkspaceInput),
      ...(projectNarrativeRequested ? [PROJECT_NARRATIVE_FILE] : [])
    ];
    const parsedPaths: string[] = [];
    const results = new Map<string, ParseResult>();
    const unchangedPaths: string[] = [];
    const upsertFiles: FileAnalysis[] = [];

    // @shishan loop inspect-requested-files
    // @summary 逐个检查筛选后的源码文件，直到本批路径处理完；其他文件保留已有分析。
    for (const path of sourcePaths) {
      const absolute = resolve(this.root, path);
      this.#sourceStamps.delete(path);
      let metadata;
      // @shishan error inspect-file-on-disk
      // @summary 读取文件信息；文件已删除时移除旧记录，其他读取失败则保留为诊断并继续下一文件。
      // @failure 文件不存在时作为删除处理；其他文件信息读取错误作为分析错误报告。
      try {
        metadata = await lstat(absolute, { bigint: true });
      } catch (error) {
        const code =
          typeof error === 'object' && error && 'code' in error
            ? String(error.code)
            : '';
        if (code === 'ENOENT') {
          if (this.#removeFile(path)) {
            removedPaths.push(path);
          }
          continue;
        }
        const analysis = failedAnalysis(path, code || 'stat', error);
        if (analysis) {
          const previous = this.#files.get(path);
          if (previous?.contentHash === analysis.contentHash) {
            unchangedPaths.push(path);
          } else {
            this.#engine.remove(path);
            this.#setFile(path, analysis);
            upsertFiles.push(analysis);
          }
        }
        continue;
      }

      // @shishan branch remove-non-file
      // @summary 路径已不再是普通文件时移除旧分析，并继续处理下一文件。
      if (!metadata.isFile()) {
        if (this.#removeFile(path)) {
          removedPaths.push(path);
        }
        continue;
      }

      // @shishan branch report-oversize-file
      // @summary 文件超过解析大小上限时记录警告并跳过解析，避免把过大的输入交给解析器。
      if (metadata.size > MAX_SOURCE_BYTES) {
        this.#sourceStamps.set(path, { stamp: fileStamp(metadata) });
        const analysis = oversizeAnalysis(
          path,
          Number(metadata.size),
          Number(metadata.mtimeMs)
        );
        if (!analysis) {
          continue;
        }
        const previous = this.#files.get(path);
        if (previous?.contentHash === analysis.contentHash) {
          unchangedPaths.push(path);
          continue;
        }
        this.#engine.remove(path);
        this.#setFile(path, analysis);
        upsertFiles.push(analysis);
        continue;
      }

      const language = languageForPath(path);
      if (!language) {
        continue;
      }
      let result: ParseResult;
      let gap: 'binary' | 'unreadable' = 'unreadable';
      // @shishan error read-and-analyze
      // @summary 按 UTF-8 读取源码并生成说明。无法解码时记录错误，避免把替换字符的哈希当作源码版本。
      // @failure 失败文件不沿用之前的正常分析，而是返回带错误的文件记录。
      try {
        const bytes = await readFile(absolute);
        if (bytes.length > MAX_SOURCE_BYTES) throw Error('Source exceeded the size limit while reading.');
        if (!isUtf8(bytes)) {
          gap = 'binary';
          throw Error('Source is not valid UTF-8.');
        }
        result = this.#engine.analyze(path, language, bytes.toString('utf8'));
      } catch (error) {
        this.#sourceStamps.set(path, { stamp: fileStamp(metadata), gap });
        const analysis = failedAnalysis(
          path,
          fileStamp(metadata) + ':' + gap,
          error
        );
        if (analysis) {
          const previous = this.#files.get(path);
          if (previous?.contentHash === analysis.contentHash) {
            unchangedPaths.push(path);
          } else {
            this.#engine.remove(path);
            this.#setFile(path, analysis);
            upsertFiles.push(analysis);
          }
        }
        continue;
      }
      // @shishan async verify-source-identity
      // @summary 在分析后再次读取文件信息。保存期间被替换或改写的文件不能沿用旧缓存。
      // @resume 确认文件身份、长度、修改与状态变更时间均相同后，允许目录复用源码。
      const after = await lstat(absolute, { bigint: true }).catch(() => undefined);
      if (after && fileStamp(metadata) === fileStamp(after))
        this.#sourceStamps.set(path, { stamp: fileStamp(metadata) });
      // @shishan call collect-source-analysis
      // @summary 先收齐本批分析，避免文件遍历顺序影响同一批中的导入与转发判断。
      // @target results.set
      results.set(path, result);
    }
    const cached = await this.#freshness?.registerFiles(
      [...new Set([...sourcePaths, ...removedPaths])],
      [...results.values()].map((result) => result.analysis)
    );
    for (const analysis of cached ?? []) {
      if (!results.has(analysis.path) && this.#files.get(analysis.path)?.contentHash === analysis.contentHash)
        results.set(analysis.path, { analysis, parsed: false, incremental: false });
    }

    // @shishan loop publish-analysis
    // @summary 按源码路径核查说明，只把变化的文件加入补丁。
    for (const [path, result] of results) {
      // @shishan async review-narrative-freshness
      // @summary Git 确认更名后，按旧路径查找原说明。即使源码内容相同，更名关系变化也可能改变诊断。
      // @resume 将疑似过期或基线不足的提醒与本次分析合并。
      const freshnessDiagnostics = this.#freshness
        ? await this.#freshness.diagnostics(path, result.analysis)
        : [];
      const analysis =
        freshnessDiagnostics.length > 0
          ? {
              ...result.analysis,
              diagnostics: [
                ...result.analysis.diagnostics,
                ...freshnessDiagnostics
              ]
            }
          : result.analysis;
      // @shishan branch reuse-unchanged-file
      // @summary 复用语法树时只发送诊断发生变化的文件，解析计数保持不变。
      if (!result.parsed) {
        this.#metrics.skippedUnchangedFiles += 1;
        const previous = this.#files.get(path);
        if (this.#freshness &&
            JSON.stringify(previous?.diagnostics) !== JSON.stringify(analysis.diagnostics)) {
          this.#setFile(path, analysis);
          upsertFiles.push(analysis);
        } else {
          unchangedPaths.push(path);
        }
        continue;
      }
      // @shishan call retain-new-analysis
      // @summary 用新分析替换该文件的旧记录，并同步调整仓库覆盖统计。
      // @target this.#setFile
      this.#setFile(path, analysis);
      upsertFiles.push(analysis);
      parsedPaths.push(path);
      this.#metrics.totalParseOperations += 1;
      if (result.incremental) {
        this.#metrics.incrementalParses += 1;
      } else {
        this.#metrics.fullParses += 1;
      }
    }

    const sourceGraphChanged = upsertFiles.length > 0 || removedPaths.length > 0;
    const metadataChanged = (!refreshFreshness || sourceGraphChanged || normalizedInputs.some(isWorkspaceInput))
      && await this.#inputs.refreshMetadata(this.#files.keys());
    // @shishan async refresh-overview-bindings
    // @summary 文件结果或项目清单变化时，重新检查总览的源码绑定，确认是否需要把总览一起发送给页面。
    // @resume 得到项目总览及其诊断是否发生变化的结果。
    const projectNarrativeChanged =
      projectNarrativeRequested || sourceGraphChanged || scopeChanged || metadataChanged
        ? await this.#refreshProjectNarrative()
        : false;
    if (projectNarrativeRequested && projectNarrativeChanged) {
      parsedPaths.push(PROJECT_NARRATIVE_FILE);
    }
    const baseGeneration = this.#generation;
    // @shishan branch advance-changed-version
    // @summary 文件、筛选输入、模块元数据或项目总览变化时共用一个新版本，完全相同的保存不增加版本号。
    if (sourceGraphChanged || projectNarrativeChanged || scopeChanged || metadataChanged) {
      this.#generation += 1;
    }
    const lastUpdate: UpdateMetrics = {
      requestedPaths,
      parsedPaths,
      removedPaths,
      unchangedPaths,
      reusedFileCount: Math.max(
        0,
        this.#files.size - upsertFiles.length
      ),
      durationMs: Math.round((performance.now() - started) * 100) / 100
    };
    this.#metrics.lastUpdate = lastUpdate;

    // @shishan step return-file-changes
    // @summary 标明索引会话和补丁起始代数，返回更新和删除清单。只有总览变化时才附带总览内容。
    return {
      protocolVersion: PROTOCOL_VERSION,
      ...this.version(),
      baseGeneration,
      projectNarrativeChanged,
      ...(projectNarrativeChanged
        ? {
            projectNarrative: this.#projectNarrative,
            projectDiagnostics: [...this.#projectDiagnostics]
          }
        : {}),
      upsertFiles,
      removedFiles: removedPaths,
      coverage: this.coverage(),
      metrics: this.metrics()
    };
  }
}
