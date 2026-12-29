import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import Parser from 'tree-sitter';
import TypeScript from 'tree-sitter-typescript';

// This check covers direct imports and declarations. A passing scan cannot establish bundle safety.
const layers = [
  { dir: 'packages/protocol', name: '@shishan/protocol', allows: [] },
  { dir: 'packages/core', name: '@shishan/core', allows: ['@shishan/protocol'] },
  { dir: 'apps/cli', name: '@shishan/cli', allows: ['@shishan/protocol', '@shishan/core'] },
  { dir: 'apps/web', name: '@shishan/web', allows: ['@shishan/protocol'] }
];

type Node = Parser.SyntaxNode;
type Finding = {
  kind: 'violation' | 'unknown' | 'exception';
  file: string;
  line: number;
  reference: string;
  reason: string;
};

const members = (node?: Node | null) => node?.namedChildren.filter((child) => !child.isExtra) ?? [];

function typeOnly(node: Node) {
  if (node.type === 'call_expression')
    return !!node.closest([
      'type_alias_declaration',
      'type_query',
      'type_annotation',
      'type_arguments'
    ]);
  if (node.children.some((child) => child.type === 'type')) return true;
  const clause = node.namedChildren.find((child) => child.type === 'import_clause');
  const names = members(clause)[0] ?? node.namedChildren.find((c) => c.type === 'export_clause');
  const imports = members(names);
  return (
    (!clause || members(clause).length === 1) &&
    imports.length > 0 &&
    imports.every((item) => item.firstChild?.type === 'type')
  );
}

function singleImport(node: Node, name: string) {
  const clause = node.namedChildren.find((child) => child.type === 'import_clause');
  const names = members(clause)[0];
  return (
    members(clause).length === 1 &&
    names?.type === 'named_imports' &&
    members(names).length === 1 &&
    members(names)[0]?.text === name
  );
}

function source(node: Node) {
  if (node.type !== 'call_expression') return node.childForFieldName('source');
  let callee = node.childForFieldName('function');
  while (callee?.type === 'parenthesized_expression') callee = members(callee)[0] ?? null;
  if (!callee) return;
  let fn = callee.text;
  if (callee.type === 'member_expression' || callee.type === 'subscript_expression') {
    const index = callee.childForFieldName('index');
    const property = index ? literal(index) : callee.childForFieldName('property')?.text;
    fn = callee.childForFieldName('object')?.text + '.' + property;
  }
  if (!['import', 'require', 'module.require', 'require.resolve', 'import.meta.glob'].includes(fn))
    return;
  return members(node.childForFieldName('arguments'))[0] ?? node;
}

function literal(value: Node) {
  if (value.type !== 'string' && value.type !== 'template_string') return;
  if (value.namedChildren.some((child) => child.type !== 'string_fragment')) return;
  return value.text.slice(1, -1);
}

export function checkBoundaries(root: string) {
  const findings: Finding[] = [];
  let files = 0;
  let references = 0;
  const parser = new Parser();
  const workspace = layers.map((layer) => {
    const manifest = layer.dir + '/package.json';
    const contents = readFileSync(posix.join(root, manifest), 'utf8');
    const pkg = JSON.parse(contents);
    if (pkg.name !== undefined && pkg.name !== layer.name)
      findings.push({
        kind: 'unknown',
        file: manifest,
        line: 1,
        reference: String(pkg.name),
        reason: '工作区名称与边界规则不一致，请核对 ' + layer.name + ' 及其消费者。'
      });
    const entries = new Set([layer.name]);
    for (const key of Object.keys(pkg.exports ?? {}))
      if (key.startsWith('./')) entries.add(layer.name + key.slice(1));
    return { ...layer, manifest, contents, pkg, entries };
  });
  for (const layer of workspace) {
    const { manifest, contents, pkg } = layer;
    const external = new Set<string>();

    function check(file: string, line: number, reference: string, node?: Node, alias?: string) {
      const report = (kind: Finding['kind'], reason: string) =>
        findings.push({ kind, file, line, reference, reason });
      const specifier = reference.split(/[?#]/, 1)[0]!;
      const web = layer.name === '@shishan/web';
      const suggestion = '从 Protocol 取 ProjectSnapshot，经本地服务更新。';
      if (node && isBuiltin(specifier)) {
        if (
          file === 'packages/protocol/src/schema.ts' &&
          reference === 'node:fs' &&
          singleImport(node, 'readFileSync')
        )
          return report('exception', 'Node 校验器读取随包提供的 JSON Schema。');
        if (web || layer.name === '@shishan/protocol')
          return report('violation', web ? suggestion : '请将 Node I/O 放在 Core 或 CLI。');
        return;
      }

      const relative = specifier.startsWith('.');
      const path = relative ? posix.join(posix.dirname(file), specifier) : specifier;
      const target = workspace.find(
        ({ dir, name }) =>
          path === dir || path.startsWith(dir + '/') || path === name || path.startsWith(name + '/')
      );
      if (!target) {
        if (
          node &&
          /^(apps\/cli|packages\/core)\/src\/[^/]+\.test\.ts$/.test(file) &&
          reference === '../../../scripts/fixture-directory.mjs' &&
          singleImport(node, 'fixtureDirectory')
        )
          return report('exception', '仅 Node 测试借用本仓合成夹具，产品不能依赖测试脚本。');
        const name = specifier
          .split('/')
          .slice(0, specifier.startsWith('@') ? 2 : 1)
          .join('/');
        if (
          relative ||
          specifier.startsWith('@shishan/') ||
          (node &&
            !external.has(name) &&
            !(name === 'vitest' && /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)))
        )
          report('unknown', '无法确定引用所属模块，请核对别名、相对路径或 package.json 声明。');
        return;
      }
      if (target === layer && relative) return;
      if (target !== layer && !layer.allows.includes(target.name)) {
        return report(
          'violation',
          layer.name +
            ' → ' +
            target.name +
            '。' +
            (web ? suggestion : '请将公共类型和共享判定移至 Protocol，由上层调用。')
        );
      }
      if (alias && alias !== target.name)
        return report(
          'violation',
          '请删除工作区别名 ' + alias + '，直接引用 ' + target.name + '。'
        );
      if (node && !target.entries.has(specifier))
        return report('violation', '跨包引用请使用 ' + target.name + ' 的 package.json 公开入口。');
      // The package root re-exports schema.ts, which loads node:fs at runtime.
      if (
        web &&
        target.name === '@shishan/protocol' &&
        node &&
        !typeOnly(node) &&
        !['@shishan/protocol/architecture', '@shishan/protocol/structure'].includes(specifier)
      ) {
        if (
          file === 'apps/web/src/store.test.ts' &&
          reference === '@shishan/protocol' &&
          singleImport(node, 'PROTOCOL_VERSION')
        )
          return report('exception', '仅 Node 环境的存储测试读取协议版本。');
        report(
          'violation',
          'Protocol 根入口加载 node:fs。请用 import type 或 architecture、structure 子入口。'
        );
      }
    }

    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies'
    ]) {
      for (const [name, version] of Object.entries<string>(pkg[field] ?? {})) {
        external.add(name);
        const line = contents.slice(0, contents.indexOf(JSON.stringify(name))).split('\n').length;
        check(manifest, line, name);
        if (version.startsWith('npm:'))
          check(manifest, line, version.slice(4).replace(/@[^/]+$/, ''), undefined, name);
        if (version.startsWith('file:')) check(manifest, line, version.slice(5), undefined, name);
      }
    }

    const dir = posix.join(root, layer.dir, 'src');
    const previous = files;
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const path = posix.join(entry.parentPath, entry.name);
      const file = posix.relative(root, path);
      if (entry.isSymbolicLink()) {
        findings.push({
          kind: 'unknown',
          file,
          line: 1,
          reference: '',
          reason: '源码链接未跟随。'
        });
        continue;
      }
      if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(file)) continue;
      files++;
      const text = readFileSync(path, 'utf8');
      parser.setLanguage(file.endsWith('x') ? TypeScript.tsx : TypeScript.typescript);
      const tree = parser.parse(text, undefined, { bufferSize: Math.max(32768, text.length + 1) });
      if (tree.rootNode.hasError) {
        const line = (tree.rootNode.descendantsOfType('ERROR')[0]?.startPosition.row ?? 0) + 1;
        findings.push({
          kind: 'unknown',
          file,
          line,
          reference: '',
          reason: '语法树不完整，请先核对解析错误。'
        });
      }
      for (const node of tree.rootNode.descendantsOfType([
        'import_statement',
        'import_require_clause',
        'export_statement',
        'call_expression'
      ])) {
        const value = source(node);
        if (!value) continue;
        references++;
        const line = node.startPosition.row + 1;
        const reference = literal(value);
        if (reference) check(file, line, reference, node);
        else
          findings.push({
            kind: 'unknown',
            file,
            line,
            reference: value.text.slice(0, 100),
            reason: '无法静态确定路径，请使用明确的模块字面量。'
          });
      }
    }
    if (files === previous) {
      findings.push({
        kind: 'unknown',
        file: layer.dir + '/src',
        line: 1,
        reference: '',
        reason: '没有检查到源码文件，请核对源码目录与扩展名。'
      });
    }
  }
  return { files, references, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { files, references, findings } = checkBoundaries(process.cwd());
  const counts = { violation: 0, unknown: 0, exception: 0 };
  for (const { kind, file, line, reference, reason } of findings) {
    counts[kind]++;
    console.log(`[${kind}] ${file}:${line} ${reference} ${reason}`);
  }
  console.log({ files, references, ...counts });
  if (counts.violation || counts.unknown) process.exitCode = 1;
}
