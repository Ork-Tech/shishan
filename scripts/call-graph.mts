import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

// Choose the questions and symbols here. Edges and line numbers come from the local index.
const views = {
  '从 CLI 到函数解析': [
    'main', 'scan', 'serve', 'createShiShanServer', 'ProjectIndex::create',
    'ProjectIndex::initialize', 'ProjectIndex::snapshot', 'ProjectIndex::#updatePaths',
    'ParserEngine::analyze', 'analyzeTree', 'getLanguageDefinition', 'parseAnnotationComments'
  ],
  '保存后发布更新': [
    'createShiShanServer::flush', 'createShiShanServer::update', 'createShiShanServer::enqueue',
    'createShiShanServer::publish', 'createShiShanServer::broadcast', 'ProjectIndex::updatePaths',
    'ProjectIndex::#updatePaths', 'ParserEngine::analyze', 'eventPayload'
  ],
  'Web 收取快照与补丁': [
    'App', 'liveProject', 'liveProject::load', 'stateFromSnapshot', 'applyProjectPatch'
  ],
  'MCP 比较架构': [
    'serveMcp', 'describeWorkspace', 'compareArchitecture', 'workspace', 'atCommit',
    'ProjectIndex::buildArchitecture', 'buildArchitecture', 'resolveImports', 'moduleId'
  ],
  'VS Code 展开项目节点': [
    'loadPreviewNodeDetails', 'requireWorkspaceAndCli', 'startServer', 'waitForServer',
    'readProjectSnapshot', 'extractNodeDrilldown'
  ]
};

const { values } = parseArgs({ options: { check: { type: 'boolean' } } });
process.chdir(import.meta.dirname + '/..');
const file = 'docs/call-graph.md';
const index = '.codegraph/codegraph.db';
execFileSync('codegraph', existsSync(index) ? ['index', '--quiet'] : ['init', '--yes', '--local-only']);
const db = new DatabaseSync(index, { readOnly: true });
const definitions = db.prepare(`
  SELECT id, file_path, start_line FROM nodes
  WHERE qualified_name = ? AND kind IN ('function', 'method', 'component')
    AND (file_path GLOB 'apps/*/src/*.ts*' OR file_path GLOB 'packages/*/src/*.ts*')
    AND file_path NOT LIKE '%.test.%' AND file_path NOT LIKE '%.spec.%'
`);
const calls = db.prepare(`
  SELECT DISTINCT line FROM edges WHERE source = ? AND target = ? AND kind = 'calls'
    AND line > 0 ORDER BY line
`);

const lines = [
  '# ShiShan 核心调用图', '',
  '箭头从调用者指向被调用者。表中第一列链接到函数定义，第二列链接到调用发生的位置。', '',
  '图中只展示选定产品函数间的静态调用。匿名回调归入外层函数，箭头不表示执行顺序。服务端和 Web 通过 SSE 传递更新，分图展示。动态分派可能漏报。', '',
  '从仓库根目录运行 `node scripts/call-graph.mts` 刷新，追加 `--check` 可检查本文是否过期。' +
    '[生成脚本](../scripts/call-graph.mts)使用 Node 24 和本机 CodeGraph 1.6.7，重建的索引仅保存在本地。'
];
for (const [title, names] of Object.entries(views)) {
  const nodes = names.map((name, i) => {
    const matches = definitions.all(name);
    assert.equal(matches.length, 1, 'Expected one product definition for ' + name);
    const { id, file_path, start_line } = matches[0]!;
    assert(typeof id === 'string' && typeof file_path === 'string' && typeof start_line === 'number');
    assert(/^(apps|packages)\/[\w-]+\/src\/[\w./-]+\.tsx?$/.test(file_path));
    return { id, key: 'n' + i, label: name.replaceAll('::', '.'), path: '../' + file_path, start_line };
  });
  lines.push('', '## ' + title, '', '```mermaid', 'flowchart TD');
  for (const node of nodes) lines.push(`  ${node.key}["${node.label}"]`);
  const rows = ['| 函数定义 | 调用位置 |', '| --- | --- |'];
  const connected = new Set<string>();
  for (const from of nodes) {
    const links = [];
    for (const to of nodes) {
      const sites = calls.all(from.id, to.id);
      if (!sites.length) continue;
      connected.add(from.id);
      connected.add(to.id);
      lines.push(`  ${from.key} --> ${to.key}`);
      for (const { line } of sites) links.push(`[${to.label} · L${line}](${from.path}#L${line})`);
    }
    rows.push(`| [${from.label}](${from.path}#L${from.start_line}) | ${links.join('、') || '—'} |`);
  }
  for (const node of nodes) assert(connected.has(node.id), 'No calls found for ' + node.label);
  lines.push('```', '', ...rows);
}
db.close();
const output = lines.join('\n') + '\n';
if (values.check) {
  assert(readFileSync(file, 'utf8') === output, 'Stale call graph. Run node scripts/call-graph.mts');
} else {
  writeFileSync(file, output);
}
