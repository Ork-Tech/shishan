import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ProjectIndex } from '@shishan/core';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

// Produce a portable, offline design sample. Only the named code excerpts are embedded.
const root = resolve(import.meta.dirname, '../..');
const out = process.argv[2];
if (!out || !out.endsWith('.html')) throw Error('Pass an output .html path');
const flowId = 'code-narrative-pipeline';
const index = await ProjectIndex.create(root);
const snapshot = await index.initialize();
const flow = snapshot.projectNarrative?.flows.find((item) => item.id === flowId);
if (!flow) throw Error('Missing sample flow');
const excerpts = {
  schedule: ['const schedule =', '};'],
  flush: ['const paths = [...pending]', 'pending.clear()'],
  '#updatePaths': ['const normalizedInputs =', '];'],
  broadcast: ['for (const client of clients)', '}'],
  applyProjectPatch: ['if (patch.generation <= state.generation)', '}'],
  SourcePanel: ['const first = Math.max', 'const last = Math.min']
} as const;
const snippets: Record<string, { start: number; lines: string[] }> = {};
for (const node of flow.nodes) {
  if (!node.source) continue;
  const { symbol, path, range } = node.source;
  if (!symbol || !Object.hasOwn(excerpts, symbol) || !range) throw Error('Unbound node ' + node.id);
  const [from, through] = excerpts[symbol as keyof typeof excerpts];
  const body = (await readFile(resolve(root, path), 'utf8'))
    .split(/\r?\n/)
    .slice(range.start.line, range.end.line + 1);
  const start = body.findIndex((line) => line.includes(from));
  const end = body.findIndex((line, i) => i > start && line.includes(through));
  if (start < 0 || end <= start || end - start > 12) throw Error('Refresh excerpt for ' + symbol);
  const indent = body[start].length - body[start].trimStart().length;
  snippets[node.id] = {
    start: range.start.line + start + 1,
    lines: body.slice(start, end + 1).map((line) => line.slice(indent))
  };
}
if (!snippets['collect-changes'].lines.some((line) => line.includes('setTimeout(flush, 75)'))) {
  throw Error('Refresh the sample baseline before comparing versions');
}
const result = await build({
  configFile: false,
  root: import.meta.dirname,
  publicDir: false,
  plugins: [react()],
  build: {
    write: false,
    lib: { entry: resolve(import.meta.dirname, 'Preview.tsx'), formats: ['iife'], name: 'Preview' }
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') }
});
const bundle = Array.isArray(result) ? result[0] : result;
if (!('output' in bundle)) throw Error('Expected a single preview bundle');
const entry = bundle.output.find((file) => file.type === 'chunk' && file.isEntry);
const css = bundle.output.find((file) => file.fileName.endsWith('.css'));
if (entry?.type !== 'chunk' || css?.type !== 'asset') throw Error('Missing script or stylesheet');
const script = entry.code;
const style = css.source;
async function architectureSample() {
  const { describeWorkspace, compareArchitecture } = await import(
    '../../apps/cli/dist/architecture.js'
  );
  const workspace = await describeWorkspace(root);
  const names = ['codex/shishan-phase-3-maintenance', 'codex/shishan-phase-3b'];
  const branches = names.every((name) => workspace.branches.some((b) => b.name === name))
    ? await compareArchitecture(root, names[0], names[1])
    : undefined;
  const working = workspace.head ? await compareArchitecture(root, 'HEAD') : undefined;
  const plan = {
    title: '示例 · 把计划核对移入独立模块',
    base: workspace.head?.sha,
    files: [
      'apps/cli/src/mcp.ts',
      'apps/web/src/ArchitectureView.tsx',
      'packages/review/src/index.ts'
    ],
    dependencies: [
      { action: 'add', from: 'apps/cli', to: 'packages/review' },
      { action: 'add', from: 'apps/web', to: 'packages/review' },
      { action: 'add', from: 'packages/review', to: 'packages/protocol' }
    ]
  };
  const increment = branches
    ? await compareArchitecture(root, '6f85fb5', '355245b').catch(() => undefined)
    : undefined;
  return { workspace, branches, working, plan, increment };
}
const overview = process.argv.includes('--architecture') ? await architectureSample() : undefined;
const startReader = process.argv.includes('--reader');
const data = JSON.stringify({ flow, snippets, overview, startReader }).replaceAll('<', '\\u003c');
const logo = await readFile(resolve(root, 'apps/web/public/shishan.png'), 'base64');
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  overview && !startReader
    ? '<title>ShiShan · 项目架构</title>'
    : '<title>ShiShan · 阅读与对比</title>',
  '<link rel="icon" href="data:image/png;base64,' + logo + '">',
  '<style>' + style + '</style></head><body><div id="root"></div>',
  '<script type="application/json" id="sample">' + data + '</script>',
  '<script>' + script.replace(/<\/script/gi, '<\\/script') + '</script></body></html>'
].join('\n');
await writeFile(out, html);
console.log(out);
