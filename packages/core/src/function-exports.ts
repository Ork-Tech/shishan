import { posix } from 'node:path';
import type Parser from 'tree-sitter';
import type { FileAnalysis, NarrativeNode } from '@shishan/protocol';

export interface Forward {
  reference: string;
  // Both names are absent for an export star, which never forwards default.
  imported?: string;
  exported?: string;
}

interface Exports {
  functions: Map<string, (string | undefined)[]>;
  // Local binding of each function export, scoped to this exact analysis.
  localNames: Map<string, string>;
  forwards: Forward[];
  bindings: Set<string>;
  names: Set<string>;
}

// Keep syntax facts with the exact analysis, without serializing or retaining the tree.
export const functionExports = new WeakMap<FileAnalysis, Exports>();

const isType = (node: Parser.SyntaxNode) => node.children.some((child) => child.type === 'type');

function moduleReference(node: Parser.SyntaxNode) {
  // Retain opaque references as well, so a chain cannot appear complete by ignoring them.
  return node.childForFieldName('source')?.text.slice(1, -1);
}

// Only a value import that is itself exported establishes a forwarding path.
function recordImport(node: Parser.SyntaxNode, imports: Map<string, Forward[]>) {
  const reference = moduleReference(node);
  if (!reference || isType(node)) return;
  const bind = (local: string, imported: string) =>
    imports.set(local, [...(imports.get(local) ?? []), { reference, imported }]);
  const clause = node.namedChildren.find((part) => part.type === 'import_clause');
  for (const part of clause?.namedChildren ?? []) {
    if (part.type === 'identifier') bind(part.text, 'default');
    if (part.type !== 'named_imports') continue;
    for (const specifier of part.namedChildren) {
      if (isType(specifier)) continue;
      const imported = specifier.childForFieldName('name')?.text;
      if (imported) bind(specifier.childForFieldName('alias')?.text ?? imported, imported);
    }
  }
}

// @shishan function record-function-exports
// @summary Retain both names of a value forwarding edge and its module reference. Keep opaque sources distinct from local functions.
// @input Syntax tree and function narratives for this version of the file.
// @effect Retain export evidence with the analysis without keeping the tree alive.
export function recordExports(
  analysis: FileAnalysis,
  root: Parser.SyntaxNode,
  narratives: ReadonlyMap<number, NarrativeNode>
) {
  if (analysis.language === 'cpp' || analysis.language === 'python') return;
  const statements = root.namedChildren;
  const usesLocalExports = statements.some((node) => node.type === 'export_statement' &&
    !node.childForFieldName('declaration') && !node.childForFieldName('source'));
  const functions: Exports['functions'] = new Map();
  const forwards: Forward[] = [];
  const local: Exports['functions'] = new Map();
  const localNames = new Map<string, string>();
  const imports = new Map<string, Forward[]>();
  const bindings = new Set<string>();
  const dynamic = new Set<string>();
  const names = new Set<string>();
  const expose = (name: string, exported = name) => {
    names.add(exported);
    if (dynamic.has(name)) forwards.push({ reference: 'dynamic import', exported });
    const ids = local.get(name);
    if (ids) {
      functions.set(exported, [...(functions.get(exported) ?? []), ...ids]);
      localNames.set(exported, name);
    }
    for (const binding of imports.get(name) ?? []) forwards.push({ ...binding, exported });
  };
  // @shishan loop collect-top-level-bindings
  // @summary Collect top-level declarations and value imports first so a later declaration can satisfy an earlier export.
  for (const statement of statements) {
    if (statement.type === 'import_statement') {
      if (usesLocalExports) recordImport(statement, imports);
      continue;
    }
    const declared = statement.childForFieldName('declaration') ?? statement;
    const declarations = ['lexical_declaration', 'variable_declaration'].includes(declared.type)
      ? declared.namedChildren
      : [declared];
    for (const binding of declarations) {
      const name = binding.childForFieldName('name')?.text;
      if (!name || isType(declared) || declared.type === 'interface_declaration') continue;
      bindings.add(name);
      const value = binding.childForFieldName('value') ?? binding;
      if (['function_declaration', 'generator_function_declaration',
        'function_expression', 'generator_function', 'arrow_function'].includes(value.type)) {
        const ids = local.get(name) ?? [];
        ids.push(narratives.get(value.id)?.localId);
        local.set(name, ids);
      }
      if (value !== binding && !local.has(name) && value.descendantsOfType('import').length)
        dynamic.add(name);
      if (statement.type === 'export_statement') {
        expose(name, statement.children.some((child) => child.type === 'default') ? 'default' : name);
      }
    }
  }
  // @shishan loop resolve-exported-names
  // @summary Match local export lists to those bindings and keep named and wildcard re-exports for cross-file checks.
  for (const node of statements) {
    if (node.type !== 'export_statement' || isType(node)) continue;
    const source = node.childForFieldName('source');
    const reference = moduleReference(node);
    const value = node.childForFieldName('value');
    if (value?.type === 'identifier' && node.children.some((child) => child.type === 'default')) {
      expose(value.text, 'default');
    }
    if (reference && node.children.some((child) => child.type === '*')) {
      forwards.push({ reference });
      continue;
    }
    const clause = node.namedChildren.find((child) => child.type === 'export_clause');
    for (const specifier of clause?.namedChildren ?? []) {
      const imported = specifier.childForFieldName('name')?.text;
      if (!imported || isType(specifier)) continue;
      const exported = specifier.childForFieldName('alias')?.text ?? imported;
      names.add(exported);
      if (reference) forwards.push({ reference, imported, exported });
      else if (!source) expose(imported, exported);
    }
  }
  functionExports.set(analysis, { functions, localNames, forwards, bindings, names });
}

// Unlike the module graph's first matching import, freshness needs every plausible
// file. Choosing between two matches would attach a narrative to the wrong body.
export function forwardCandidates(path: string, reference: string) {
  const stem = posix.join(posix.dirname(path), reference);
  const candidates = new Set([stem]);
  if (/\.[cm]?jsx?$/.test(stem)) {
    candidates.add(stem.replace(/\.([cm]?)js$/, '.$1ts'));
    candidates.add(stem.replace(/\.jsx?$/, '.tsx'));
  } else if (!posix.extname(stem)) {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']) {
      candidates.add(stem + ext);
      candidates.add(stem + '/index' + ext);
    }
  }
  return candidates;
}
