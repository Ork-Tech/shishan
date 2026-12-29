import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ProjectSnapshot } from '@shishan/protocol';
import type { WorkspaceArchitecture } from '@shishan/protocol/architecture';
import { chromium, type Page, type Response, type Route } from 'playwright';

export interface Snapshot {
  sessionId: string;
  generation: number;
  files: Record<string, string>;
}

interface MetadataEvidence {
  steps: (Snapshot & { links: string[]; label: string; focused: boolean })[];
  held: { previous: number; generation: number; label: string };
  filtered: { warning: string; selected: number; status: number };
  reloads: string[];
  focusRestored: boolean;
}

export interface ReadingEvidence {
  browser: string;
  asset: string;
  assetHash: string;
  styles: Record<string, string>;
  viewports: {
    width: number;
    height: number;
    path: string;
    functions: {
      name: string;
      start: number;
      end: number;
      lines: string[];
      focusRestored: boolean;
    }[];
    selected: boolean;
    gap: { dropped: number[]; refetches: number };
    moved: { labels: string[]; range: string; lines: string[]; version: string };
    metadata: MetadataEvidence;
    reconnect: {
      before: Snapshot;
      after: Snapshot;
      server: Snapshot;
      navigations: number;
      lines: string[];
    };
  }[];
  readOnly: boolean;
  stale: { warning: string; status: number; selected: number; missedStatus: number };
}

const folder = 'apps/web/src/editor/tools';
const demo = folder + '/demo.ts';
const oldFile = folder + '/old.ts';
const newFile = folder + '/new.ts';
const source = [
  'const greeting = "你好，🌿";',
  '',
  'export function openDocument() {',
  '  return greeting + "第一份";',
  '}',
  'export function outer() {',
  '  function openDocument() {',
  '    return greeting + "第二份";',
  '  }',
  '  return openDocument();',
  '}',
  ''
];

// Check the file set and bytes independently of both the service and browser.
function checkFixture(dir: string, expected: Record<string, string>) {
  const contents: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    assert(entry.isFile(), 'Unexpected link in the reading fixture');
    const file = join(entry.parentPath, entry.name);
    contents[relative(dir, file)] = readFileSync(file, 'utf8');
  }
  assert.deepEqual(contents, expected, 'Unexpected change to the reading fixture');
  return Object.fromEntries(
    Object.entries(contents).map(([path, text]) => [
      path,
      createHash('sha256').update(text).digest('hex')
    ])
  );
}

async function localService(root: string, dir: string) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert(address && typeof address !== 'string');
  const port = String(address.port);
  probe.close();
  await once(probe, 'close');
  const url = 'http://127.0.0.1:' + port;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
  );
  let child: ChildProcess | undefined;
  async function start() {
    const cli = resolve(root, 'apps/cli/dist/main.js');
    const proc = spawn(
      process.execPath,
      [cli, 'serve', dir, '--host', '127.0.0.1', '--port', port, '--no-freshness'],
      {
        cwd: root,
        env: { ...env, GIT_CEILING_DIRECTORIES: dirname(dir) },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    child = proc;
    let output = '';
    proc.stdout.on('data', (chunk) => {
      output += chunk;
    });
    proc.stderr.on('data', (chunk) => {
      output += chunk;
    });
    await once(proc, 'spawn');
    for (let attempt = 0; attempt < 200 && proc.exitCode === null; attempt++) {
      if (output.includes('ShiShan is available at ' + url)) return;
      await sleep(50);
    }
    throw Error('Reading server did not start at ' + url + '\n' + output);
  }
  async function stop() {
    const proc = child;
    if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return;
    const exit = once(proc, 'exit');
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 3000);
    proc.kill('SIGTERM');
    try {
      await exit;
    } finally {
      clearTimeout(timeout);
    }
  }
  return { url, start, stop };
}

async function expandFolders(page: Page) {
  for (const name of ['editor', 'tools']) {
    const closed = page.locator('.tree-group:not([open]) > summary').filter({ hasText: name });
    if (await closed.count()) await closed.click();
  }
}

async function readFunctions(page: Page) {
  assert.equal(await page.locator('a[data-page="compare"]').count(), 0);
  const module = page.locator('.arch-node[title="apps/web"]');
  await module.click();
  await page.locator('.open-settings').click();
  await page.getByRole('button', { name: '3 层' }).click();
  await page.keyboard.press('Escape');
  await expandFolders(page);
  await page.locator('.tree-file > summary').filter({ hasText: 'demo.ts' }).click();
  const panel = page.locator('.arch-source .source-panel');
  const close = panel.getByRole('button', { name: '隐藏源码' });
  await page.getByRole('button', { name: '打开文件' }).click();
  await panel.locator('.code-line').first().waitFor();
  assert.equal(await panel.locator('header strong').innerText(), demo);
  assert((await panel.innerText()).includes('你好，🌿'));
  await close.click();
  const functions = [];
  for (const [name, start, end] of [
    ['openDocument', 3, 5],
    ['outer.openDocument', 7, 9]
  ] as const) {
    const button = page.getByRole('button', { name: name + ' L' + start, exact: true });
    await button.click();
    await panel.locator('.code-line.selected').first().waitFor();
    assert.equal(await panel.locator('header strong').innerText(), demo);
    assert.equal(
      await panel.locator('.source-actions > span').innerText(),
      'L' + start + '–' + end
    );
    const lines = await panel.locator('.code-line.selected .line-text').allTextContents();
    assert.deepEqual(lines, source.slice(start - 1, end));
    await close.click();
    await panel.waitFor({ state: 'detached' });
    await button.and(page.locator(':focus')).waitFor();
    functions.push({ name, start, end, lines, focusRestored: true });
  }
  const selected = (await module.getAttribute('aria-pressed')) === 'true';
  assert(selected, 'Closing source lost the selected module');
  return { path: demo, functions, selected };
}

async function pageSnapshot(page: Page, otherModuleFiles = 0): Promise<Snapshot> {
  const shell = page.locator('.app-shell');
  const files: Record<string, string> = {};
  for (const row of await page.locator('.tree-file:visible').all()) {
    const path = await row.getAttribute('data-path');
    const hash = await row.getAttribute('data-content-hash');
    assert(
      path && hash && !Object.hasOwn(files, path),
      'Missing or duplicate file in the displayed tree'
    );
    assert.equal(await row.locator('summary [title]').getAttribute('title'), path);
    assert.equal(
      await row.getAttribute('data-index-content-hash'),
      hash,
      'Outline and index differ'
    );
    files[path] = hash;
  }
  assert.equal(
    Object.keys(files).length + otherModuleFiles,
    Number(await shell.getAttribute('data-file-count'))
  );
  return {
    sessionId: (await shell.getAttribute('data-session-id')) ?? '',
    generation: Number(await shell.getAttribute('data-generation')),
    files
  };
}

async function serverSnapshot(url: string): Promise<Snapshot> {
  const response = await fetch(url + '/api/project', { signal: AbortSignal.timeout(5000) });
  assert(response.ok, 'Could not read the live project snapshot');
  const data = (await response.json()) as ProjectSnapshot;
  const files = Object.fromEntries(data.files.map((file) => [file.path, file.contentHash]));
  assert.equal(Object.keys(files).length, data.files.length);
  assert(data.sessionId, 'Missing service session');
  return { sessionId: data.sessionId, generation: data.generation, files };
}

async function openOldFile(page: Page) {
  const row = page.locator('.tree-file[data-path="' + oldFile + '"]');
  if ((await row.getAttribute('open')) === null) await row.locator('summary').click();
  return row;
}

async function verifyWarning(page: Page) {
  const panel = page.locator('.arch-source .source-panel');
  const warning = await panel.getByRole('alert').innerText();
  assert.match(warning, /刷新/);
  const selected = await panel
    .locator('.code-line, .source-actions a, .source-actions > span')
    .count();
  assert.equal(selected, 0, 'Stale source or coordinates are still visible');
  await panel.getByRole('button', { name: '隐藏源码' }).click();
  return { warning, selected };
}

// Hold a real response for the old position until the current file has moved on.
async function holdSource(page: Page, hash: string) {
  const row = await openOldFile(page);
  let receive!: (route: Route) => void;
  const request = new Promise<Route>((resolve) => {
    receive = resolve;
  });
  await page.route('**/api/source?*', receive, { times: 1 });
  await row.getByRole('button', { name: 'previous L1', exact: true }).click();
  const route = await Promise.race([request, sleep(10000, undefined, { ref: false })]);
  assert(route, 'Old source was never requested');
  const url = new URL(route.request().url());
  assert.equal(url.searchParams.get('path'), oldFile);
  assert.equal(url.searchParams.get('version'), hash);
  const response = await route.fetch();
  assert.equal(await response.text(), 'export function previous() { return 1; }');
  return async () => {
    await route.fulfill({ response });
    const warning = await verifyWarning(page);
    const stale = await fetch(url, { signal: AbortSignal.timeout(5000) });
    assert.equal(stale.status, 409);
    await stale.body?.cancel();
    return { ...warning, status: stale.status };
  };
}

async function readMoved(page: Page, hash: string) {
  const row = await openOldFile(page);
  const labels = await row.locator('.tree-members button span').allTextContents();
  assert.deepEqual(labels, ['unrelated L1', 'previous L2']);
  const button = row.getByRole('button', { name: 'previous L2', exact: true });
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/source'),
    button.click()
  ]);
  assert.equal(response.status(), 200);
  const query = new URL(response.url()).searchParams;
  assert.equal(query.get('path'), oldFile);
  assert.equal(query.get('version'), hash);
  const version = response.headers()['x-shishan-content-hash'];
  assert.equal(version, hash);
  assert.equal(
    createHash('sha256')
      .update(await response.body())
      .digest('hex'),
    hash
  );
  const panel = page.locator('.arch-source .source-panel');
  const selected = panel.locator('.code-line.selected');
  await selected.first().waitFor();
  assert.equal(await panel.locator('header strong').innerText(), oldFile);
  const range = await panel.locator('.source-actions > span').innerText();
  assert.equal(range, 'L2–2');
  assert.deepEqual(await selected.locator('.line-number').allTextContents(), ['2']);
  const lines = await selected.locator('.line-text').allTextContents();
  assert.deepEqual(lines, ['export function previous() { return 3; }']);
  await panel.getByRole('button', { name: '隐藏源码' }).click();
  await button.and(page.locator(':focus')).waitFor();
  return { labels, range, lines, version };
}

// Keep a real directory response pending across the next metadata edit.
async function holdDirectory(page: Page) {
  let receive!: (route: Route) => void;
  const request = new Promise<Route>((resolve) => {
    receive = resolve;
  });
  await page.route('**/api/architecture', receive, { times: 1 });
  return async (sessionId: string) => {
    const route = await Promise.race([request, sleep(10000, undefined, { ref: false })]);
    assert(route, 'No directory request for the metadata patch');
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const { graph, version } = (await response.json()) as WorkspaceArchitecture;
    assert.deepEqual(version, { sessionId, generation: 5 });
    const label = graph.modules.find((m) => m.id === 'apps/web')!.name;
    assert.equal(label, '旧模块');
    const previous = page.locator('.arch-meta').filter({ hasText: '上一版架构' });
    await previous.waitFor();
    const held = {
      previous: Number(await previous.getAttribute('data-generation')),
      generation: version.generation,
      label
    };
    assert.equal(held.previous, 4);
    return { held, release: () => route.fulfill({ response }) };
  };
}

// Exercise the live, already open tabs. Only the fixture writer changes project files.
async function readMetadata(
  pages: Page[],
  url: string,
  server: Snapshot,
  write: (path: string, text?: string) => void,
  fixture: () => Record<string, string>
) {
  let selecting = false;
  const readers = pages.map((page) => {
    const steps: MetadataEvidence['steps'] = [];
    const reloads: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.isNavigationRequest() ||
        path === '/api/project' ||
        (!selecting && path === '/api/source')
      )
        reloads.push(path);
    });
    return { page, steps, reloads };
  });
  const importer = 'reader/main.ts';
  const pkg = 'apps/web/package.json';
  const layout = '.shishan/architecture.json';
  const stable = folder + '/stable.ts';
  const { sessionId } = server;
  const filtered: MetadataEvidence['filtered'][] = [];
  const trigger = (page: Page) =>
    page.getByRole('button', { name: 'openDocument L3', exact: true });
  const close = async (page: Page) => {
    await page.locator('.arch-source').getByRole('button', { name: '隐藏源码' }).click();
    await trigger(page).and(page.locator(':focus')).waitFor();
  };
  const update = async (generation: number, path: string, text?: string, omit: string[] = []) => {
    write(path, text);
    for (const { page } of readers) {
      await page.locator('.arch-meta[data-generation="' + generation + '"]').waitFor();
      assert.equal(await page.locator('.arch-meta').getAttribute('data-session-id'), sessionId);
    }
    const hashes = fixture();
    const files = { ...server.files };
    for (const omitted of omit) delete files[omitted];
    assert.deepEqual(await serverSnapshot(url), {
      sessionId,
      generation,
      files: { ...files, [importer]: hashes[importer] }
    });
    for (const { page, steps } of readers) {
      const snapshot = await pageSnapshot(page, 1);
      assert.deepEqual(snapshot, { sessionId, generation, files });
      const links = await page.locator('.arch-detail .arch-relation button').allTextContents();
      const label = await page.locator('.arch-detail h2').innerText();
      assert.deepEqual(links, generation === 3 ? ['reader ↗'] : []);
      assert.equal(label, generation < 6 ? 'apps/web' : '编辑器');
      assert.equal(
        await page.locator('.arch-node[title="apps/web"]').getAttribute('aria-pressed'),
        'true'
      );
      const panel = page.locator('.arch-source .source-panel');
      if (generation === 12) {
        await page.locator('.tree-file[data-path="' + demo + '"] > summary').click();
        await trigger(page).click();
        await panel.locator('.code-line.selected').first().waitFor();
      }
      assert.equal(await panel.locator('header strong').innerText(), demo);
      const focused = await panel
        .getByRole('button', { name: '隐藏源码' })
        .and(page.locator(':focus'))
        .isVisible();
      assert(focused, 'Metadata edit moved focus away from the source panel');
      steps.push({ ...snapshot, links, label, focused });
      if (!files[demo]) {
        const query = new URLSearchParams({ path: demo, version: server.files[demo]! });
        const denied = await fetch(url + '/api/source?' + query, {
          signal: AbortSignal.timeout(5000)
        });
        assert.equal(denied.status, 403);
        await denied.body?.cancel();
        filtered.push({ ...(await verifyWarning(page)), status: denied.status });
        continue;
      }
      assert.equal(await panel.locator('.source-actions > span').innerText(), 'L3–5');
      assert.deepEqual(
        await panel.locator('.code-line.selected .line-text').allTextContents(),
        source.slice(2, 5).map((line) => line.replace('第一份', '新版本'))
      );
    }
  };
  await update(2, importer, 'import "app-tools";');
  await update(3, pkg, '{"name":"app-tools"}');
  await update(4, pkg, '{"name":"renamed"}');
  const pending = await Promise.all(pages.map(holdDirectory));
  write(layout, '{"modules":{"apps/web":{"name":"旧模块"}}}');
  const late = await Promise.all(pending.map((read) => read(sessionId)));
  await update(6, layout, '{"modules":{"apps/web":{"name":"编辑器"}}}');
  for (const [i, page] of pages.entries()) {
    await late[i]!.release();
    await page.evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))'
    );
    assert.equal(await page.locator('.arch-detail h2').innerText(), '编辑器');
    assert.equal(await page.locator('.arch-meta').getAttribute('data-generation'), '6');
  }
  await update(7, '.gitignore', newFile + '\n', [newFile]);
  await update(8, '.shishanrc.json', JSON.stringify({ exclude: [stable] }), [newFile, stable]);
  await update(9, '.gitignore', undefined, [stable]);
  await update(10, '.shishanrc.json');
  // Closing returns to the same button. Reopen it, then exclude this very file.
  selecting = true;
  for (const { page } of readers) {
    await close(page);
    await page.keyboard.press('Enter');
    await page.locator('.arch-source .code-line.selected').first().waitFor();
  }
  await update(11, '.shishanrc.json', JSON.stringify({ exclude: [demo] }), [demo]);
  await update(12, '.shishanrc.json');
  const results: MetadataEvidence[] = [];
  for (const [i, { page, steps, reloads }] of readers.entries()) {
    await close(page);
    assert.deepEqual(reloads, [], 'Unexpected full read during metadata updates');
    results.push({
      steps,
      held: late[i]!.held,
      filtered: filtered[i]!,
      reloads,
      focusRestored: true
    });
  }
  return results;
}

// @shishan function verify-browser-reading
// @summary 双屏核对函数移位、缺代补读和重启后的源码。保持页面打开，检查包名、目录和筛选更新，验证旧响应不能覆盖新选区。
export async function runReading(
  root = process.cwd(),
  run: string = randomUUID()
): Promise<ReadingEvidence> {
  const browser = await chromium
    .launch({ args: ['--disable-gpu', '--renderer-process-limit=2'] })
    .catch((error: Error) => {
      throw Error(
        'Chromium unavailable. Run npm exec -- playwright install chromium.\n' + error.message
      );
    });
  const dir = mkdtempSync(join(tmpdir(), 'shishan-reading-'));
  try {
    mkdirSync(join(dir, folder), { recursive: true });
    const expected: Record<string, string> = {};
    function save(path: string, text: string) {
      expected[path] = text;
      writeFileSync(join(dir, path), text);
    }
    save(demo, source.join('\n'));
    save(oldFile, 'export function previous() { return 1; }');
    save(
      folder + '/stable.ts',
      'export function stable() { return 7; }\nexport const run = "' + run + '";'
    );
    const service = await localService(root, dir);
    try {
      await service.start();
      const errors: string[] = [];
      let entry: Pick<ReadingEvidence, 'asset' | 'assetHash' | 'styles'> | undefined;
      const readers = [];
      for (const [width, height] of [
        [1440, 950],
        [390, 844]
      ] as const) {
        const page = await browser.newPage({ viewport: { width, height }, locale: 'zh-CN' });
        page.setDefaultTimeout(12000);
        // Keep the native stream. Only the narrow reader misses one real patch.
        if (width === 390)
          await page.addInitScript({
            content: `
          window.droppedPatches = [];
          window.EventSource = class extends EventSource {
            constructor(...args) {
              super(...args);
              this.addEventListener('patch', event => {
                const { generation } = JSON.parse(event.data);
                if (generation === 2 && !window.droppedPatches.length) {
                  window.droppedPatches.push(generation);
                  event.stopImmediatePropagation();
                }
              });
            }
          };
        `
          });
        const navigation = { count: 0 };
        const responses = new Map<string, Response>();
        page.on('response', (response) => {
          if (response.ok() && ['script', 'stylesheet'].includes(response.request().resourceType()))
            responses.set(response.url(), response);
        });
        page.on('request', (request) => {
          if (request.isNavigationRequest()) navigation.count++;
        });
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(service.url + '/?lang=zh-CN');
        const viewport = await page.evaluate<{ width: number; height: number }>(
          '({ width: window.innerWidth, height: window.innerHeight })'
        );
        assert.deepEqual(viewport, { width, height });
        await page.locator('.connection.live').waitFor({ state: 'attached' });
        await page.locator('.arch-meta').waitFor();
        const script = await page.locator('script[type="module"][src]').getAttribute('src');
        assert(script, 'Missing Web build');
        const asset = new URL(script, page.url());
        async function responseHash(url: URL) {
          const response = responses.get(url.href);
          assert(response, 'No successful browser response for ' + url.pathname);
          return createHash('sha256')
            .update(await response.body())
            .digest('hex');
        }
        const styles: Record<string, string> = {};
        for (const link of await page.locator('link[rel="stylesheet"][href]').all()) {
          const style = new URL((await link.getAttribute('href'))!, page.url());
          styles[style.pathname] = await responseHash(style);
        }
        assert(Object.keys(styles).length, 'Missing Web stylesheet');
        const loaded = { asset: asset.pathname, assetHash: await responseHash(asset), styles };
        if (entry) assert.deepEqual(entry, loaded, 'Different builds loaded across viewports');
        entry = loaded;
        const reading = await readFunctions(page);
        await page.locator('.app-shell[data-generation="1"]').waitFor();
        let refetches = 0;
        page.on('response', (response) => {
          if (response.ok() && new URL(response.url()).pathname === '/api/project') refetches++;
        });
        readers.push({ page, ...viewport, navigation, refetches: () => refetches, ...reading });
      }
      assert(entry, 'No Web entry loaded');
      const initial = checkFixture(dir, expected);
      const [desktop, narrow] = readers;
      assert(desktop && narrow);
      const release = await holdSource(desktop.page, initial[oldFile]!);
      // Edit distinct files so the next patch cannot conceal the missed change.
      save(demo, source.join('\n').replace('🌿', '🌳'));
      await desktop.page.locator('.app-shell[data-generation="2"]').waitFor();
      await narrow.page.waitForFunction('window.droppedPatches.length === 1');
      assert.equal(await narrow.page.locator('.app-shell').getAttribute('data-generation'), '1');
      // The missed patch leaves a real stale button on screen. The server has newer bytes.
      const [missed] = await Promise.all([
        narrow.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/source'),
        narrow.page.getByRole('button', { name: 'outer.openDocument L7', exact: true }).click()
      ]);
      assert.equal(new URL(missed.url()).searchParams.get('version'), initial[demo]);
      assert.equal(missed.status(), 409);
      await verifyWarning(narrow.page);
      const restoredTree = narrow.page.waitForResponse(service.url + '/api/architecture');
      save(
        oldFile,
        'export function unrelated() { return 4; }\nexport function previous() { return 3; }'
      );
      assert((await restoredTree).ok(), 'Failed to load the architecture after a missed patch');
      for (const { page } of readers)
        await page.locator('.app-shell[data-generation="3"]').waitFor();
      const previous = await serverSnapshot(service.url);
      assert.equal(previous.generation, 3);
      assert.deepEqual(previous.files, checkFixture(dir, expected));
      const stale = { ...(await release()), missedStatus: missed.status() };
      const connected = await Promise.all(
        readers.map(async ({ page, refetches, ...reader }) => {
          await page
            .locator(
              '.tree-file[data-path="' +
                oldFile +
                '"][data-content-hash="' +
                previous.files[oldFile] +
                '"]'
            )
            .waitFor({ state: 'attached' });
          await page.locator('.arch-meta').waitFor();
          if (reader.width === 1440) {
            assert(
              await page
                .locator('.tree-file[open][data-path="' + oldFile + '"] > summary')
                .isVisible(),
              'Continuous update collapsed the open directory'
            );
          }
          await expandFolders(page);
          const before = await pageSnapshot(page);
          assert.deepEqual(before, previous);
          const moved = await readMoved(page, before.files[oldFile]!);
          const dropped = await page.evaluate<number[]>('window.droppedPatches ?? []');
          const gap = { dropped, refetches: refetches() };
          assert.deepEqual(
            gap,
            reader.width === 390 ? { dropped: [2], refetches: 1 } : { dropped: [], refetches: 0 }
          );
          return { page, ...reader, before, gap, moved };
        })
      );

      // Keep the original tabs open across a real server restart on the same port.
      await service.stop();
      for (const { page } of readers)
        await page.locator('.connection.waiting').waitFor({ state: 'attached' });
      checkFixture(dir, expected);
      rmSync(join(dir, oldFile));
      delete expected[oldFile];
      save(newFile, 'export function latest() { return 11; }');
      save(demo, expected[demo]!.replace('第一份', '新版本'));
      mkdirSync(join(dir, 'reader'));
      mkdirSync(join(dir, '.shishan'));
      await service.start();
      const server = await serverSnapshot(service.url);
      assert.notEqual(server.sessionId, previous.sessionId);
      assert.equal(server.generation, 1);
      assert.deepEqual(server.files, checkFixture(dir, expected));
      const viewports = [];
      for (const { page, navigation, before, ...result } of connected) {
        await page.locator('.connection.live').waitFor({ state: 'attached' });
        // Recovery rebuilds the directory. Open its folders only after the new row arrives.
        await page
          .locator('.tree-file[data-path="' + newFile + '"]')
          .waitFor({ state: 'attached' });
        await expandFolders(page);
        const after = await pageSnapshot(page);
        assert.deepEqual(after, server, 'Reconnection did not restore the complete project');
        const row = page.locator('.tree-file[data-path="' + demo + '"]');
        if ((await row.getAttribute('open')) === null) await row.locator('summary').click();
        await row.getByRole('button', { name: 'openDocument L3', exact: true }).click();
        const selected = page.locator('.arch-source .code-line.selected .line-text');
        await selected.first().waitFor();
        const lines = await selected.allTextContents();
        assert.deepEqual(lines, expected[demo]!.split('\n').slice(2, 5));
        assert.equal(navigation.count, 1, 'Reading page reloaded during recovery');
        viewports.push({
          ...result,
          reconnect: { before, after, server, navigations: navigation.count, lines }
        });
      }
      const metadata = await readMetadata(
        connected.map((reader) => reader.page),
        service.url,
        server,
        (path, text) => {
          if (text !== undefined) save(path, text);
          else {
            rmSync(join(dir, path));
            delete expected[path];
          }
        },
        () => checkFixture(dir, expected)
      );
      for (const { page } of connected) await page.close();
      assert.deepEqual(errors, []);
      await service.stop();
      checkFixture(dir, expected);
      return {
        browser: browser.version(),
        ...entry,
        viewports: viewports.map((view, i) => ({ ...view, metadata: metadata[i]! })),
        stale,
        readOnly: true
      };
    } finally {
      await service.stop();
    }
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
