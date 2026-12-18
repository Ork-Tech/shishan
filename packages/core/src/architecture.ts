import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import Parser from 'tree-sitter';
import type { SupportedLanguage } from '@shishan/protocol';
import {
  linkKey,
  moduleId,
  type Architecture,
  type Dependency,
  type FunctionOutline,
  type ModuleInfo
} from '@shishan/protocol/architecture';
import { getLanguageDefinition, languageForPath } from './language.js';
import { functionName } from './analyzer.js';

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
  const add = (value?: string) => {
    if (value) refs.add(value);
  };
  if (language === 'cpp') {
    for (const node of tree.rootNode.descendantsOfType('preproc_include')) {
      add(literal(node.childForFieldName('path')));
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
        add(literal(node.childForFieldName('source')));
      }
    }
  }
  return refs;
}

function resolveModule(
  path: string,
  ref: string,
  language: SupportedLanguage,
  sources: Set<string>,
  packages: Map<string, string>
) {
  const dir = posix.dirname(path);
  if (language === 'python') {
    const dots = ref.match(/^\.+/)?.[0].length ?? 0;
    const stem = posix.join(
      dots ? dir : '.',
      '../'.repeat(Math.max(0, dots - 1)),
      ref.slice(dots).replaceAll('.', '/')
    );
    const found = [stem + '.py', stem + '/__init__.py'].find((file) => sources.has(file));
    return found && moduleId(found);
  }
  if (language !== 'cpp' && !ref.startsWith('.')) {
    const name = ref
      .split('/')
      .slice(0, ref.startsWith('@') ? 2 : 1)
      .join('/');
    return packages.get(name);
  }
  const stem = posix.join(dir, ref);
  const candidates =
    language === 'cpp'
      ? [stem]
      : [
          stem,
          stem.replace(/\.([cm]?)js$/, '.$1ts'),
          stem.replace(/\.jsx?$/, '.tsx'),
          ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].flatMap((ext) => [
            stem + ext,
            stem + '/index' + ext
          ])
        ];
  const found = candidates.find((file) => sources.has(file));
  return found && moduleId(found);
}

// @shishan function map-code-architecture
// @label 从源码整理模块依赖
// @summary 按目录归组，从语法树读取导入和命名函数。每条跨模块依赖保留引用文件。历史版本可沿用当前项目的显示名称和子模块分组。
export function buildArchitecture(
  paths: string[],
  contents: ReadonlyMap<string, string>,
  layout?: string
): Architecture {
  const sources = new Set(paths);
  const modules = new Map<string, ModuleInfo>();
  const packages = new Map<string, string>();
  const links = new Map<string, Dependency>();
  const parsers = new Map<SupportedLanguage, Parser>();
  const skipped: string[] = [];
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
    if (!language || text === undefined || text.includes('\0')) {
      skipped.push(path);
      continue;
    }
    const from = moduleId(path);
    let parser = parsers.get(language);
    if (!parser) {
      parser = new Parser();
      parser.setLanguage(getLanguageDefinition(language).grammar);
      parsers.set(language, parser);
    }
    try {
      const tree = parser.parse(text, undefined, { bufferSize: Math.max(32768, text.length + 1) });
      if (tree.rootNode.hasError) skipped.push(path);
      else outlines[path] = outline(tree, language);
      const dependencies = new Set(
        [...references(tree, language)].map((ref) =>
          resolveModule(path, ref, language, sources, packages)
        )
      );
      for (const to of dependencies) {
        if (!to || to === from) continue;
        const key = linkKey({ from, to });
        const edge = links.get(key) ?? { from, to, evidence: [] };
        edge.evidence.push(path);
        links.set(key, edge);
      }
    } catch {
      if (!skipped.includes(path)) skipped.push(path);
    }
  }
  return {
    modules: [...modules.values()],
    dependencies: [...links.values()],
    outlines,
    skipped,
    summary: typeof info.summary === 'string' ? info.summary : undefined
  };
}
