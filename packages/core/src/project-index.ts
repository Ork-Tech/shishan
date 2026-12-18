import { basename, relative, resolve, sep } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';
import {
  PROTOCOL_VERSION,
  type Diagnostic,
  type FileAnalysis,
  type IndexMetrics,
  type ProjectCoverage,
  type ProjectNarrative,
  type ProjectPatch,
  type ProjectSnapshot,
  type ShiShanConfig,
  type UpdateMetrics
} from '@shishan/protocol';
import {
  MAX_SOURCE_BYTES,
  createSourcePathFilter,
  discoverSourcePaths,
  loadConfig
} from './config.js';
import { languageForPath } from './language.js';
import { ParserEngine } from './parser-engine.js';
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
  readonly config: ShiShanConfig;
  readonly #engine = new ParserEngine();
  readonly #freshness: GitFreshnessChecker | undefined;
  readonly #pathFilter: (path: string) => boolean;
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
  #generation = 0;

  private constructor(
    root: string,
    config: ShiShanConfig,
    pathFilter: (path: string) => boolean,
    freshness: GitFreshnessChecker | undefined
  ) {
    this.root = resolve(root);
    this.config = config;
    this.#pathFilter = pathFilter;
    this.#freshness = freshness;
  }

  static async create(
    root: string,
    options: ProjectIndexOptions = {}
  ): Promise<ProjectIndex> {
    const resolved = resolve(root);
    const config = await loadConfig(resolved);
    const freshness = options.freshness
      ? await GitFreshnessChecker.create(resolved, options.freshness)
      : undefined;
    return new ProjectIndex(
      resolved,
      config,
      await createSourcePathFilter(resolved, config),
      freshness
    );
  }

  async initialize(): Promise<ProjectSnapshot> {
    const paths = await discoverSourcePaths(this.root, this.config);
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

  snapshot(): ProjectSnapshot {
    return {
      protocolVersion: PROTOCOL_VERSION,
      generation: this.#generation,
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
    return Boolean(normalized && this.#pathFilter(normalized));
  }

  // @shishan function update-requested-files
  // @summary 根据收到的文件路径更新仓库分析，并在启用过期检查时重新核对受影响文件的叙事。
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
    this.#projectDiagnostics = result.diagnostics;
    return (
      previous !==
      projectNarrativeStateKey(this.#projectNarrative, this.#projectDiagnostics)
    );
  }

  // @shishan function refresh-changed-files
  // @summary 逐个检查本批文件，更新变化后的代码说明或移除已删除记录，再汇总页面需要接收的结果。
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
    const sourcePaths = normalizedInputs.filter(this.#pathFilter);
    const requestedPaths = [
      ...sourcePaths,
      ...(projectNarrativeRequested ? [PROJECT_NARRATIVE_FILE] : [])
    ];
    if (refreshFreshness) {
      await this.#freshness?.refreshPaths(sourcePaths);
    }
    const parsedPaths: string[] = [];
    const removedPaths: string[] = [];
    const unchangedPaths: string[] = [];
    const upsertFiles: FileAnalysis[] = [];

    // @shishan loop inspect-requested-files
    // @summary 逐个检查筛选后的源码文件，直到本批路径处理完；其他文件保留已有分析。
    for (const path of sourcePaths) {
      const absolute = resolve(this.root, path);
      let metadata;
      // @shishan error inspect-file-on-disk
      // @summary 读取文件信息；文件已删除时移除旧记录，其他读取失败则保留为诊断并继续下一文件。
      // @failure 文件不存在时作为删除处理；其他文件信息读取错误作为分析错误报告。
      try {
        metadata = await lstat(absolute);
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
        const analysis = oversizeAnalysis(
          path,
          metadata.size,
          metadata.mtimeMs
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
      let result;
      // @shishan error read-and-analyze
      // @summary 读取源码并生成函数说明；读取或解析失败时记录该文件的错误，再继续其他文件。
      // @failure 失败文件不沿用之前的正常分析，而是返回带错误的文件记录。
      try {
        const content = await readFile(absolute, 'utf8');
        result = this.#engine.analyze(path, language, content);
      } catch (error) {
        const analysis = failedAnalysis(
          path,
          metadata.size + ':' + metadata.mtimeMs,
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
      // @shishan branch reuse-unchanged-file
      // @summary 内容与缓存相同时保留原分析，不把该文件加入要发送给页面的更新清单。
      if (!result.parsed) {
        unchangedPaths.push(path);
        this.#metrics.skippedUnchangedFiles += 1;
        continue;
      }

      // @shishan async review-narrative-freshness
      // @summary 启用 Git 检查时，核对实现是否变化而说明未变；未启用时不生成这类提醒。
      // @resume 将疑似过期提醒与本次分析合并；它不是说明语义错误的证明。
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
    // @shishan async refresh-overview-bindings
    // @summary 文件结果或项目清单变化时，重新检查总览的源码绑定，确认是否需要把总览一起发送给页面。
    // @resume 得到项目总览及其诊断是否发生变化的结果。
    const projectNarrativeChanged =
      projectNarrativeRequested || sourceGraphChanged
        ? await this.#refreshProjectNarrative()
        : false;
    if (projectNarrativeRequested && projectNarrativeChanged) {
      parsedPaths.push(PROJECT_NARRATIVE_FILE);
    }
    // @shishan branch advance-changed-version
    // @summary 文件记录或项目总览确实变化时才增加版本号，内容未变则保持原版本。
    if (sourceGraphChanged || projectNarrativeChanged) {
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
    // @summary 返回本批更新和删除清单；只有总览变化时才附带总览内容，未变化文件不重复传输。
    return {
      protocolVersion: PROTOCOL_VERSION,
      generation: this.#generation,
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
