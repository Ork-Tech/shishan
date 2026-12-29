import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type Parser from 'tree-sitter';
import type { SupportedLanguage } from '@shishan/protocol';
import {
  linkKey,
  moduleId,
  type Architecture,
  type Dependency,
  type FunctionOutline,
  type ModuleInfo,
  type ScanGap
} from '@shishan/protocol/architecture';
import { getLanguageDefinition, languageForPath } from './language.js';
import { functionName } from './analyzer.js';
import { ParserEngine } from './parser-engine.js';

export const ARCHITECTURE_FILE = '.shishan/architecture.json';

function sectionRules(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const rules = Object.entries(value).filter(
    (item): item is [string, string[]] =>
      !!item[0].trim() &&
      Array.isArray(item[1]) &&
      item[1].every((path) => typeof path === 'string' && path.length > 0)
  );
  return rules.length ? Object.fromEntries(rules) : undefined;
}

function moduleDetails(info: Record<string, unknown>, id: string): Record<string, unknown> {
  const entries = info.modules;
  const item =
    entries && typeof entries === 'object' && Object.hasOwn(entries, id)
      ? (entries as Record<string, unknown>)[id]
      : undefined;
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
}

function outline(tree: Parser.Tree, language: SupportedLanguage) {
  const kinds = getLanguageDefinition(language).functionTypes;
  const items: FunctionOutline[] = [];
  for (const fn of tree.rootNode.descendantsOfType([...kinds])) {
    let name = functionName(fn);
    if (!name) continue;
    for (let parent = fn.parent; parent; parent = parent.parent) {
      const scope = kinds.has(parent.type)
        ? functionName(parent)
        : [
              'class_definition',
              'class_declaration',
              'class_specifier',
              'struct_specifier',
              'namespace_definition'
            ].includes(parent.type)
          ? parent.childForFieldName('name')?.text
          : undefined;
      if (scope) name = scope + '.' + name;
    }
    items.push({
      name,
      line: fn.startPosition.row + 1,
      endLine: fn.endPosition.row + 1,
      fingerprint: createHash('sha256').update(fn.text).digest('hex').slice(0, 24)
    });
  }
  return items;
}

function metadata(text?: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function literal(node: Parser.SyntaxNode | null): string | undefined {
  return node?.type === 'string' || node?.type === 'string_literal'
    ? node.text.slice(1, -1)
    : undefined;
}

function references(tree: Parser.Tree, language: SupportedLanguage) {
  const refs = new Set<string>();
  let dynamic = false;
  const add = (value?: string) => {
    if (value) refs.add(value);
    else dynamic = true;
  };
  if (language === 'cpp') {
    for (const node of tree.rootNode.descendantsOfType('preproc_include')) {
      const path = node.childForFieldName('path');
      if (path?.type !== 'system_lib_string') add(literal(path));
    }
  } else if (language === 'python') {
    for (const node of tree.rootNode.descendantsOfType([
      'import_statement',
      'import_from_statement'
    ])) {
      const prefix = node.childForFieldName('module_name')?.text;
      if (prefix) add(prefix);
      for (const name of node.childrenForFieldName('name')) {
        const symbol = name.childForFieldName('name')?.text ?? name.text;
        add(prefix ? prefix + (prefix.endsWith('.') ? '' : '.') + symbol : symbol);
      }
    }
  } else {
    for (const node of tree.rootNode.descendantsOfType([
      'import_statement',
      'export_statement',
      'call_expression'
    ])) {
      if (node.type === 'call_expression') {
        const fn = node.childForFieldName('function')?.text;
        if (fn === 'require' || fn === 'import')
          add(literal(node.childForFieldName('arguments')?.namedChild(0) ?? null));
      } else {
        const source = node.childForFieldName('source');
        if (source) add(literal(source));
      }
    }
  }
  return { refs, dynamic };
}

// Only syntax-local facts belong in the parser cache. Relative paths, package
// names and the set of eligible target files can change without an edit here.
export function extractArchitecture(tree: Parser.Tree, language: SupportedLanguage) {
  if (tree.rootNode.hasError) return null;
  return { ...references(tree, language), outline: outline(tree, language) };
}

function sourceCandidates(path: string, ref: string, language: SupportedLanguage) {
  const dir = posix.dirname(path);
  if (language === 'python') {
    const dots = ref.match(/^\.+/)?.[0].length ?? 0;
    const stem = posix.join(
      dots ? dir : '.',
      '../'.repeat(Math.max(0, dots - 1)),
      ref.slice(dots).replaceAll('.', '/')
    );
    return [stem + '.py', stem + '/__init__.py'];
  }
  const stem = posix.join(dir, ref);
  if (language === 'cpp') return [stem];
  return [
    stem,
    stem.replace(/\.([cm]?)js$/, '.$1ts'),
    stem.replace(/\.jsx?$/, '.tsx'),
    ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].flatMap((ext) => [
      stem + ext,
      stem + '/index' + ext
    ])
  ];
}

function resolveImports(
  path: string,
  facts: NonNullable<ReturnType<typeof extractArchitecture>>,
  language: SupportedLanguage,
  sources: Set<string>,
  packages: Map<string, string>
) {
  const { refs, dynamic } = facts;
  const dependencies = new Set<string>();
  const unresolved = new Set<string>();
  const bare = new Set<string>();
  for (const ref of refs) {
    if (language !== 'python' && language !== 'cpp' && !ref.startsWith('.')) {
      const name = ref.split('/').slice(0, ref.startsWith('@') ? 2 : 1).join('/');
      const to = packages.get(name);
      if (to) dependencies.add(to);
      else if (!name.startsWith('node:')) bare.add(name);
      continue;
    }
    const candidates = sourceCandidates(path, ref, language);
    const found = candidates.find((file) => sources.has(file));
    if (found) {
      dependencies.add(moduleId(found));
    } else {
      for (const candidate of candidates) unresolved.add(moduleId(candidate));
    }
  }
  // A missing symbol may be an export of a module that we already resolved.
  for (const to of dependencies) unresolved.delete(to);
  unresolved.delete(moduleId(path));
  return { dependencies, dynamic, unresolved, bare };
}

// @shishan function map-code-architecture
// @label 从源码整理模块依赖
// @summary 为已解析文件记录内容哈希。复用同一版本的命名函数和原始导入，再以本次目录和包名解析依赖，保留引用文件和证据缺口。
// @note 历史版本可沿用当前项目的显示名称和子模块分组。
export function buildArchitecture(
  paths: string[],
  contents: ReadonlyMap<string, string>,
  layout?: string,
  readGaps: ReadonlyMap<string, ScanGap['reason']> = new Map(),
  engine?: ParserEngine
): Architecture {
  const sources = new Set(paths);
  const modules = new Map<string, ModuleInfo>();
  const packages = new Map<string, string>();
  const links = new Map<string, Dependency>();
  const read = (engine ?? new ParserEngine()).architectureReader(extractArchitecture, !!engine);
  const contentHashes: Record<string, string> = Object.create(null);
  const skipped: string[] = [];
  const gaps: ScanGap[] = [];
  const unresolvedPackages: { path: string; name: string }[] = [];
  const skip = (path: string, reason: ScanGap['reason']) => {
    skipped.push(path);
    gaps.push({ path, reason });
  };
  for (const [path, reason] of readGaps) {
    if (!sources.has(path)) skip(path, reason);
  }
  const outlines: Record<string, FunctionOutline[]> = Object.create(null);
  const info = metadata(contents.get(ARCHITECTURE_FILE));
  const display = layout ? metadata(layout) : info;
  for (const path of paths) {
    const id = moduleId(path);
    if (!modules.has(id)) {
      const pkg = metadata(contents.get(posix.join(id, 'package.json')));
      if (id !== '.' && typeof pkg.name === 'string') packages.set(pkg.name, id);
      const entry = moduleDetails(info, id);
      const presentation = moduleDetails(display, id);
      const name =
        typeof presentation.name === 'string'
          ? presentation.name
          : typeof entry.name === 'string'
            ? entry.name
            : id;
      const description = typeof entry.description === 'string' ? entry.description : undefined;
      modules.set(id, {
        id,
        name,
        packageName: typeof pkg.name === 'string' ? pkg.name : undefined,
        description,
        files: [],
        sections: sectionRules(presentation.sections ?? entry.sections)
      });
    }
    modules.get(id)!.files.push(path);
  }
  for (const path of paths) {
    const text = contents.get(path);
    const language = languageForPath(path);
    if (!language || text === undefined) {
      skip(path, readGaps.get(path) ?? (language ? 'unreadable' : 'skipped'));
      continue;
    }
    if (text.includes('\0')) {
      skip(path, 'binary');
      continue;
    }
    const from = moduleId(path);
    try {
      const { hash, facts } = read(path, language, text);
      contentHashes[path] = hash;
      if (!facts) {
        skip(path, 'syntax-error');
        continue;
      }
      const { dependencies, dynamic, unresolved, bare } = resolveImports(
        path,
        facts,
        language,
        sources,
        packages
      );
      // Returned graphs are disposable. Do not expose the cached records to callers.
      outlines[path] = facts.outline.map((item) => ({ ...item }));
      if (dynamic) {
        gaps.push({ path, reason: 'unresolved' });
      } else {
        for (const to of unresolved) gaps.push({ path, reason: 'unresolved', to });
      }
      for (const name of bare) unresolvedPackages.push({ path, name });
      for (const to of dependencies) {
        if (to === from) continue;
        const key = linkKey({ from, to });
        const edge = links.get(key) ?? { from, to, evidence: [] };
        edge.evidence.push(path);
        links.set(key, edge);
      }
    } catch {
      skip(path, 'parse-error');
    }
  }
  return {
    modules: [...modules.values()],
    dependencies: [...links.values()],
    outlines,
    contentHashes,
    skipped,
    scan: { complete: gaps.length === 0, gaps, unresolvedPackages },
    summary: typeof info.summary === 'string' ? info.summary : undefined
  };
}
