import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { relative, resolve, sep } from 'node:path';
import type {
  Diagnostic,
  FileAnalysis,
  NarrativeDetail,
  NarrativeNode
} from '@shishan/protocol';
import { implementationFingerprint } from './analyzer.js';
import { MAX_SOURCE_BYTES } from './config.js';
import { functionExports } from './function-exports.js';
import { resolveForward } from './forward-resolution.js';
import { languageForPath } from './language.js';
import { ParserEngine } from './parser-engine.js';

const GIT_OUTPUT_LIMIT = 8 * 1024 * 1024;
const isModule = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);

interface GitResult {
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, arguments_: readonly string[]): Promise<GitResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...arguments_],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: arguments_[0] === 'cat-file' ? MAX_SOURCE_BYTES : GIT_OUTPUT_LIMIT,
        windowsHide: true,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(
            new Error(
              'git ' +
                arguments_.join(' ') +
                ' failed: ' +
                (stderr.trim() || error.message)
            )
          );
          return;
        }
        resolvePromise({ stdout, stderr });
      }
    );
  });
}

function parseNullSeparated(value: string): string[] {
  return value
    .split('\0')
    .filter((path) => path.length > 0)
    .map((path) => path.split(sep).join('/'));
}

function isInside(parent: string, candidate: string): boolean {
  const local = relative(parent, candidate);
  return local === '' || (local !== '..' && !local.startsWith('..' + sep));
}

function stableFields(fields: NarrativeNode['fields']): object {
  return Object.fromEntries(
    Object.entries(fields)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, values]) => [key, [...values]])
  );
}

function projectDetail(detail: NarrativeDetail): object {
  return {
    localId: detail.localId,
    summary: detail.summary,
    fields: stableFields(detail.fields),
    coveredStatements: detail.coveredStatements
  };
}

function projectNarrative(node: NarrativeNode): object {
  return {
    localId: node.localId,
    kind: node.kind,
    summary: node.summary,
    fields: stableFields(node.fields),
    children: node.children.map(projectNarrative),
    details: node.details.map(projectDetail)
  };
}

export function narrativeFingerprint(node: NarrativeNode): string {
  return createHash('sha256')
    .update(JSON.stringify(projectNarrative(node)))
    .digest('hex');
}

function uncertain(path: string, reason: string): Diagnostic[] {
  return [{
    code: 'SHISHAN502',
    severity: 'warning',
    path,
    message: 'Narrative freshness could not be verified. ' + reason,
    suggestion: 'Check the baseline file and Git rename status, then review the narrative.'
  }];
}

// @shishan function compare-narrative-freshness
// @summary Compare implementations by narrative ID and flag baselines that cannot identify a function reliably.
// @input current file analysis and Git baseline analysis
// @output freshness diagnostics anchored to stale function narratives
export function compareNarrativeFreshness(
  current: FileAnalysis,
  baseline: FileAnalysis,
  baselineLabel: string
): Diagnostic[] {
  if (current.syntaxError || !current.functions.length) {
    return [];
  }
  if (baseline.syntaxError || baseline.diagnostics.some((item) => item.severity === 'error')) {
    return uncertain(current.path, 'Invalid baseline analysis at ' + baselineLabel + '.');
  }
  // The analyzer retains only the first binding for a duplicate annotation.
  if ([current, baseline].some((file) =>
    file.diagnostics.some((item) => item.code === 'SHISHAN305') ||
    new Set(file.functions.map((node) => node.localId)).size !== file.functions.length
  )) {
    return uncertain(current.path, 'Ambiguous narrative IDs when comparing with ' + baselineLabel + '.');
  }

  const baselineFunctions = new Map(
    baseline.functions.map((node) => [node.localId, node])
  );
  const diagnostics: Diagnostic[] = [];
  // @shishan loop inspect-current-functions
  // @summary Compare every current narrated function with the same baseline narrative id
  // @condition current file still contains narrated functions to inspect
  for (const currentFunction of current.functions) {
    const baselineFunction = baselineFunctions.get(currentFunction.localId);
    if (!baselineFunction) {
      continue;
    }
    const currentImplementation = implementationFingerprint(
      current,
      currentFunction.localId
    );
    const baselineImplementation = implementationFingerprint(
      baseline,
      baselineFunction.localId
    );
    if (!currentImplementation || !baselineImplementation) {
      return uncertain(current.path, 'Missing implementation fingerprint for ' + currentFunction.localId + '.');
    }
    // @shishan branch skip-synchronized-function
    // @summary Skip functions that are unchanged, newly narrated, or updated together with their narrative
    if (
      currentImplementation === baselineImplementation ||
      narrativeFingerprint(currentFunction) !==
        narrativeFingerprint(baselineFunction)
    ) {
      continue;
    }

    diagnostics.push({
      code: 'SHISHAN501',
      severity: 'warning',
      message:
        'Implementation of narrative ' +
        currentFunction.localId +
        ' changed from ' +
        baselineLabel +
        ', but its ShiShan narrative is unchanged.',
      path: current.path,
      range: currentFunction.annotationSource,
      annotationId: currentFunction.localId,
      suggestion:
        'Review the function narrative and update its summary, flow nodes, or details to match the implementation.'
    });
  }
  return diagnostics;
}

export interface GitFreshnessOptions {
  base?: string;
  required?: boolean;
}

// Git does not match an untracked destination. Keep additions apart from confirmed renames.
interface Changes {
  sources: Map<string, string>;
  added: Set<string>;
  deleted: Set<string>;
  replaced: Set<string>;
  unavailable?: boolean;
}

function readChanges(data: string): Changes {
  const fields = parseNullSeparated(data);
  const sources = new Map<string, string>();
  const added = new Set<string>();
  const deleted = new Set<string>();
  const replaced = new Set<string>();
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]!;
    const path = fields[i++];
    if (!path) throw Error('Incomplete Git change list.');
    if (/^R\d+$/.test(status)) {
      const destination = fields[i++];
      if (!destination) throw Error('Missing Git rename destination.');
      sources.set(destination, path);
      // An untracked replacement at the old name is invisible to diff.
      // If the index also sees that file, compare it with its own baseline.
      if (!sources.has(path)) sources.set(path, path);
    } else if (status === 'M') sources.set(path, path);
    else if (status === 'D') deleted.add(path);
    else if (status === 'A') added.add(path);
    else if (status === 'T') replaced.add(path);
    else throw Error('Cannot check narrative freshness for Git status ' + status + '.');
  }
  return { sources, added, deleted, replaced };
}

export class GitFreshnessChecker {
  readonly root: string;
  readonly repositoryRoot: string;
  readonly base: string;
  readonly #revision: string;
  readonly #required: boolean;
  #changes = readChanges('');
  readonly #baselineEngine = new ParserEngine();
  readonly #baselineAnalyses = new Map<string, FileAnalysis>();
  readonly #needsGit = new Set<string>();
  readonly #modules = new Map<string, FileAnalysis>();
  readonly #forwarders = new Set<string>();
  readonly #forwardInputs = new Set<string>();
  #forwarding = new Map<string, Diagnostic[]>();
  #deletedEvidence?: {
    ids: Map<string, string>;
    hashes: Map<string, string>;
    unreadable: Map<string, string>;
  };

  private constructor(
    root: string,
    repositoryRoot: string,
    base: string,
    revision: string,
    required: boolean
  ) {
    this.root = root;
    this.repositoryRoot = repositoryRoot;
    this.base = base;
    this.#revision = revision;
    this.#required = required;
  }

  // @shishan function create-git-freshness-checker
  // @summary Pin a Git revision and record both paths of each rename before checking the working tree.
  // @input project root, baseline revision, and required/optional Git policy
  // @output initialized checker or no checker when optional Git support is unavailable
  static async create(
    root: string,
    options: GitFreshnessOptions = {}
  ): Promise<GitFreshnessChecker | undefined> {
    const resolvedRoot = resolve(root);
    const base = options.base ?? 'HEAD';
    let checker: GitFreshnessChecker;
    try {
      const repositoryRoot = resolve(
        (
          await runGit(resolvedRoot, ['rev-parse', '--show-toplevel'])
        ).stdout.trim()
      );
      if (!isInside(repositoryRoot, resolvedRoot)) {
        throw new Error('Project root is outside the Git repository.');
      }
      const revision = (
        await runGit(resolvedRoot, [
          'rev-parse',
          '--verify',
          '--end-of-options',
          base + '^{commit}'
        ])
      ).stdout.trim();
      checker = new GitFreshnessChecker(
        resolvedRoot,
        repositoryRoot,
        base,
        revision,
        !!options.required
      );
    } catch (error) {
      if (options.required) {
        throw new Error(
          'Could not initialize Git narrative freshness against ' +
            base +
            ': ' +
            (error instanceof Error ? error.message : String(error))
        );
      }
      return undefined;
    }
    checker.#changes = await checker.#changesOrWarning();
    return checker;
  }

  async #changesOrWarning(): Promise<Changes> {
    try {
      return await this.#readChanges();
    } catch (error) {
      if (this.#required) throw error;
      return { ...readChanges(''), unavailable: true };
    }
  }

  async #readChanges(): Promise<Changes> {
    // A worktree diff can invoke clean filters even with --no-textconv.
    const config = await runGit(this.root, ['config', '--null', '--name-only', '--list']);
    const filters = [...new Set(parseNullSeparated(config.stdout))]
      .filter((key) => /^filter\..+\.(clean|process|required)$/.test(key))
      .flatMap((key) => ['-c', key + (key.endsWith('.required') ? '=false' : '=')]);
    const diff = await runGit(this.root, [
      ...filters, 'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all',
      '--name-status', '-z', '--find-renames', '--relative', this.#revision, '--', '.'
    ]);
    const changes = readChanges(diff.stdout);
    // Restoring the last forwarding source must not look like the removal of
    // every still-untracked target. Compare the same inventory on both sides.
    if (this.#changes.added.size || changes.deleted.size || [...changes.sources.keys()].some(isModule)) {
      const untracked = await runGit(this.root, [
        'ls-files', '--others', '--exclude-standard', '-z', '--', '.'
      ]);
      for (const path of parseNullSeparated(untracked.stdout)) {
        if (changes.deleted.delete(path)) changes.sources.set(path, path);
        else changes.added.add(path);
      }
    }
    return changes;
  }

  // @shishan function register-forwarding-files
  // @summary Refresh forwarding evidence after registering both ends of the batch. Recheck a chain when a possible target appears or disappears.
  // @input Paths checked this time, including removals, and their successful analyses.
  // @output Cached analyses whose forwarding diagnostics changed while their bytes stayed the same.
  async registerFiles(paths: readonly string[], analyses: Iterable<FileAnalysis>): Promise<FileAnalysis[]> {
    const changed = new Set(paths);
    let dirty = paths.some((path) => this.#forwarders.has(path) || this.#forwardInputs.has(path));
    for (const path of changed) {
      this.#modules.delete(path);
      this.#forwarders.delete(path);
    }
    for (const file of analyses) {
      if (!isModule(file.path)) continue;
      this.#modules.set(file.path, file);
      if (this.#changes.sources.get(file.path) === file.path && functionExports.get(file)?.forwards.length) {
        this.#forwarders.add(file.path);
        dirty = true;
      }
    }
    if (!dirty) return [];
    // Reconcile claims across changed exporters. No file discovery, reads or
    // re-parsing of untouched relays or terminals is needed to clear old warnings.
    const previous = this.#forwarding;
    this.#forwardInputs.clear();
    this.#forwarding = await this.#compareForwards();
    const affected: FileAnalysis[] = [];
    for (const path of new Set([...previous.keys(), ...this.#forwarding.keys()])) {
      const file = this.#modules.get(path);
      if (!file || changed.has(path)) continue;
      if (JSON.stringify(previous.get(path)) !== JSON.stringify(this.#forwarding.get(path)))
        affected.push(file);
    }
    return affected;
  }

  // @shishan function refresh-git-changed-paths
  // @summary Refresh rename pairs and include newly changed modules on either side of a forwarding export, even when the watcher reports one path.
  // @input project-relative changed paths
  // @output Paths needing a new comparison, including files whose content stayed the same.
  async refreshPaths(paths: readonly string[]): Promise<string[]> {
    if (!paths.length) return [];
    const previous = this.#changes;
    // Restricting the diff to the event paths would turn one side of R into A or D.
    const next = await this.#changesOrWarning();
    const affected = new Set(paths);
    if (!next.unavailable) {
      for (const path of this.#needsGit) affected.add(path);
      this.#needsGit.clear();
    }
    let deletionsChanged = false;
    for (const [current, other] of [[previous, next], [next, previous]] as const) {
      for (const [path, source] of current.sources) {
        if (source === path) continue;
        const changed = other.sources.get(path) !== source;
        if (changed || affected.has(path) || affected.has(source)) {
          affected.add(path);
          affected.add(source);
        }
        if (changed) {
          for (const endpoint of [path, source]) {
            this.#baselineAnalyses.delete(endpoint);
            this.#baselineEngine.remove(endpoint);
          }
        }
      }
      for (const path of current.deleted) {
        if (!other.deleted.has(path)) {
          affected.add(path);
          deletionsChanged = true;
        }
      }
    }
    if (deletionsChanged) {
      this.#deletedEvidence = undefined;
      for (const state of [previous, next]) {
        for (const added of state.added) affected.add(added);
        for (const [path, source] of state.sources)
          if (path !== source) affected.add(path);
      }
    }
    if (paths.some(isModule)) {
      for (const [state, other] of [[previous, next], [next, previous]] as const) {
        for (const path of state.added)
          if (isModule(path) && !other.added.has(path)) affected.add(path);
        for (const [path, source] of state.sources)
          if (isModule(path) && path === source && !other.sources.has(path)) affected.add(path);
      }
    }
    this.#changes = next;
    return [...affected];
  }

  async #baseline(path: string): Promise<FileAnalysis | undefined> {
    // The pinned revision and the original path uniquely identify the cached analysis.
    const cached = this.#baselineAnalyses.get(path);
    if (cached) return cached;
    const language = languageForPath(path);
    if (!language) return;
    const repositoryPath = relative(
      this.repositoryRoot,
      resolve(this.root, path)
    )
      .split(sep)
      .join('/');
    try {
      const source = (
        await runGit(this.root, [
          'cat-file',
          'blob',
          this.#revision + ':' + repositoryPath
        ])
      ).stdout;
      if (Buffer.byteLength(source) > MAX_SOURCE_BYTES || source.includes('\0')) return;
      const analysis = this.#baselineEngine.analyze(path, language, source).analysis;
      this.#baselineEngine.remove(path);
      this.#baselineAnalyses.set(path, analysis);
      return analysis;
    } catch {
      return;
    }
  }

  // Index once per deletion set. A shared ID across files is a reason to review, not a pairing.
  async #deletedSources() {
    if (this.#deletedEvidence) return this.#deletedEvidence;
    const ids = new Map<string, string>();
    const hashes = new Map<string, string>();
    const unreadable = new Map<string, string>();
    for (const path of this.#changes.deleted) {
      const language = languageForPath(path);
      if (!language) continue;
      const file = await this.#baseline(path);
      if (!file || file.syntaxError || file.diagnostics.some((item) => item.severity === 'error')) {
        unreadable.set(language, path);
        continue;
      }
      hashes.set(file.contentHash, path);
      for (const node of file.functions) ids.set(node.localId, path);
    }
    return this.#deletedEvidence = { ids, hashes, unreadable };
  }

  async #targetStatus(target: FileAnalysis, imported: string, id: string | undefined) {
    if (this.#changes.added.has(target.path)) return 'new';
    if (this.#changes.sources.get(target.path) !== target.path) return 'existing';
    const previous = await this.#baseline(target.path);
    const before = previous && functionExports.get(previous);
    const after = functionExports.get(target);
    if (!before || !after || previous.syntaxError ||
        previous.diagnostics.some((item) => item.severity === 'error')) return 'unknown';
    // An existing export already has a baseline here. Never replace it with
    // another file's local ID just because the two modules now share a name.
    if (before.names.has(imported)) {
      const prior = before.functions.get(imported);
      return prior?.length === 1 && prior[0] === after.functions.get(imported)?.[0] ? 'existing' : 'unknown';
    }
    if (before.bindings.has(imported) || previous.functions.some((node) => node.localId === id))
      return 'unknown';
    // A wholesale replacement does not establish which old file survived.
    if (![...before.bindings].some((name) => after.bindings.has(name))) return 'unknown';
    return 'new';
  }

  // @shishan function compare-forwarded-functions
  // @summary Trace each original export to one terminal implementation. Check its own Git baseline before comparing narrative IDs across paths.
  // @output Warnings for stale narratives at the implementation or inconclusive moves at the path needing review.
  async #compareForwards(): Promise<Map<string, Diagnostic[]>> {
    const result = new Map<string, Diagnostic[]>();
    const claims = new Map<string, Map<string, string>>();
    // @shishan loop inspect-forwarding-sources
    // @summary Resolve each changed module's relative exports and load its original names from the pinned revision.
    for (const path of [...this.#forwarders].sort()) {
      const owner = this.#modules.get(path)!;
      const label = this.base + ':' + path;
      const baseline = await this.#baseline(path);
      if (!baseline || owner.syntaxError || baseline.syntaxError ||
          baseline.diagnostics.some((item) => item.severity === 'error')) {
        result.set(path, uncertain(path, 'Check the forwarding export and baseline at ' + label + '.'));
        continue;
      }
      const original = functionExports.get(baseline)?.functions;
      if (!original) continue;
      const moved = new Map<string, Set<string>>();
      // @shishan loop identify-moved-exports
      // @summary Match original narrated names to new exports, excluding pre-existing target functions and conflicting claims.
      for (const [name, before] of original) {
        if (!before.some(Boolean)) continue;
        const resolved = resolveForward(this.#modules, owner, name, this.#forwardInputs);
        if (!resolved) continue;
        if (resolved.kind === 'review') {
          for (const location of resolved.paths) {
            result.set(location, uncertain(location, 'Check ' + name + ' from ' + label + '. ' + resolved.reason));
          }
          continue;
        }
        const { file: target, name: imported } = resolved;
        const file = target.path;
        const id = before[0];
        const after = functionExports.get(target)?.functions.get(imported);
        const status = await this.#targetStatus(target, imported, id);
        if (status === 'existing') continue;
        if (status === 'unknown') {
          result.set(path, uncertain(path, 'Check whether ' + name + ' moved to the existing file ' +
            file + '. Review both implementations against ' + label + ' and ' + this.base + ':' + file + '.'));
          continue;
        }
        if (before.length !== 1 || !id || after?.length !== 1 || after[0] !== id) {
          result.set(file, uncertain(file, 'Check the exported function and narrative ID for ' +
            imported + ' forwarded from ' + label + ' as ' + name + '.'));
          continue;
        }
        const owners = claims.get(file) ?? new Map<string, string>();
        const prior = owners.get(id);
        if (prior && prior !== path) {
          result.set(file, uncertain(file, 'Multiple forwarding sources for ' + name +
            '. Check ' + prior + ' and ' + path + '.'));
          continue;
        }
        owners.set(id, path);
        claims.set(file, owners);
        const ids = moved.get(file) ?? new Set<string>();
        ids.add(id);
        moved.set(file, ids);
      }
      // @shishan loop compare-confirmed-moves
      // @summary Keep freshness warnings only for the functions that this file forwards to the target.
      for (const [file, ids] of moved) {
        const existing = result.get(file) ?? [];
        if (existing.some((item) => item.code === 'SHISHAN502')) continue;
        const stale = compareNarrativeFreshness(this.#modules.get(file)!, baseline, label)
          .filter((item) => !item.annotationId || ids.has(item.annotationId));
        result.set(file, [...existing, ...stale]);
      }
    }
    return result;
  }

  // @shishan function diagnose-git-freshness
  // @summary Merge the terminal forwarding result with independent same-file and Git rename comparisons.
  // @input current project-relative path and file analysis
  // @output SHISHAN501 for unchanged narratives after an implementation edit, SHISHAN502 for inconclusive comparisons.
  async diagnostics(
    path: string,
    current: FileAnalysis
  ): Promise<Diagnostic[]> {
    const { sources, added, deleted, replaced } = this.#changes;
    const forwarded = this.#forwarding.get(path) ?? [];
    if (!current.functions.length || current.syntaxError ||
        forwarded.some((item) => item.code === 'SHISHAN502')) return forwarded;
    if (this.#changes.unavailable) {
      this.#needsGit.add(path);
      return uncertain(path, 'Git change list unavailable.');
    }
    if (replaced.has(path)) return uncertain(path, 'Git reports a file type change.');
    const source = sources.get(path);
    if (source) {
      const baseline = await this.#baseline(source);
      const label = this.base + ':' + source;
      if (!baseline) return uncertain(path, 'Cannot read or analyze the baseline at ' + label + '.');
      if (source !== path && deleted.size) {
        const duplicate = (await this.#deletedSources()).hashes.get(baseline.contentHash);
        if (duplicate)
          return uncertain(path, 'Identical rename sources at ' + label + ' and ' + duplicate + '.');
      }
      return [...forwarded, ...compareNarrativeFreshness(current, baseline, label)];
    }
    if (forwarded.length) return forwarded;
    if (added.has(path) && deleted.size) {
      const { ids, unreadable } = await this.#deletedSources();
      for (const node of current.functions) {
        const removed = ids.get(node.localId);
        if (removed) return uncertain(path, 'A narrative ID also occurs in deleted ' + removed +
          ', but Git did not confirm a rename.');
      }
      const missing = unreadable.get(current.language);
      if (missing) return uncertain(path, 'Cannot rule out a move from unreadable ' + missing + '.');
    }
    return [];
  }
}
