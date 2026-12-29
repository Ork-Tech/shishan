import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReadingEvidence } from './browser-reading.mts';

// Vite emits a new manifest only when the build ran with this invocation's nonce.
export function webEntry(root: string, run: string) {
  const dir = join(root, 'apps/web/dist');
  const manifest = join(dir, '.vite', 'reading-' + run + '.json');
  assert(existsSync(manifest), 'Stale Web build: missing the manifest for this run.');
  const entry = JSON.parse(readFileSync(manifest, 'utf8'))['index.html'];
  assert(entry?.isEntry === true && /^assets\/[\w.-]+\.js$/.test(entry.file), 'Missing Web entry');
  assert(Array.isArray(entry.css) && entry.css.length > 0, 'Missing Web styles');
  const digest = (path: string) =>
    createHash('sha256')
      .update(readFileSync(join(dir, path)))
      .digest('hex');
  const styles: Record<string, string> = {};
  for (const path of entry.css) {
    assert(/^assets\/[\w.-]+\.css$/.test(path), 'Unexpected stylesheet');
    styles['/' + path] = digest(path);
  }
  return {
    run,
    asset: '/' + entry.file,
    assetHash: digest(entry.file),
    styles
  };
}

// @shishan function verify-reading-evidence
// @summary 逐屏核对选区、重连、架构输入与焦点。用本轮夹具哈希识别旧回执，即使构建字节相同也要重测。
export function checkReading(report: ReadingEvidence, build: ReturnType<typeof webEntry>) {
  assert(report?.browser && report.readOnly === true, 'Missing browser or read-only evidence');
  assert.equal(report.asset, build.asset, 'Unexpected Web entry');
  assert.equal(report.assetHash, build.assetHash, 'Stale Web response');
  assert.deepEqual(report.styles, build.styles, 'Stale browser stylesheet');
  assert.match(report.stale.warning, /刷新/);
  assert.equal(report.stale.selected, 0);
  assert.equal(report.stale.status, 409);
  assert.equal(report.stale.missedStatus, 409);
  const dimensions = report.viewports.map((v) => [v.width, v.height]);
  assert.deepEqual(
    dimensions,
    [
      [1440, 950],
      [390, 844]
    ],
    'Missing reading viewport'
  );
  const folder = 'apps/web/src/editor/tools/';
  const demo = folder + 'demo.ts';
  const stable = folder + 'stable.ts';
  const marker = 'export function stable() { return 7; }\nexport const run = "' + build.run + '";';
  const stableHash = createHash('sha256').update(marker).digest('hex');
  const movedHash = createHash('sha256')
    .update('export function unrelated() { return 4; }\nexport function previous() { return 3; }')
    .digest('hex');
  const open = (value: string) => [
    'export function openDocument() {',
    '  return greeting + "' + value + '";',
    '}'
  ];
  for (const view of report.viewports) {
    assert.equal(view.path, demo);
    assert.equal(view.selected, true);
    assert.deepEqual(
      view.functions.map((f) => [f.name, f.start, f.end]),
      [
        ['openDocument', 3, 5],
        ['outer.openDocument', 7, 9]
      ],
      'Missing function selection'
    );
    for (const f of view.functions) assert.equal(f.focusRestored, true);
    assert.deepEqual(view.functions[0]!.lines, open('第一份'));
    assert.deepEqual(view.functions[1]!.lines, [
      '  function openDocument() {',
      '    return greeting + "第二份";',
      '  }'
    ]);
    assert.deepEqual(view.reconnect.lines, open('新版本'));
    assert.deepEqual(view.gap.dropped, view.width === 390 ? [2] : []);
    if (view.width === 390)
      assert.equal(view.gap.refetches, 1, 'Expected one full read after the missing patch');
    else assert.equal(view.gap.refetches, 0, 'Unexpected full read on the contiguous path');
    const { before, after, server, navigations } = view.reconnect;
    assert.equal(before.files[stable], stableHash, 'Stale reading evidence for another run');
    assert.equal(before.files[folder + 'old.ts'], movedHash);
    assert.deepEqual(
      view.moved,
      {
        labels: ['unrelated L1', 'previous L2'],
        range: 'L2–2',
        lines: ['export function previous() { return 3; }'],
        version: movedHash
      },
      'Directory and selected source do not identify the moved function'
    );
    assert.equal(navigations, 1, 'Page reloaded');
    assert(
      before.sessionId && after.sessionId && before.sessionId !== after.sessionId,
      'Missing restart'
    );
    assert.equal(before.generation, 3);
    assert.equal(after.generation, 1);
    assert.deepEqual(after, server, 'Snapshot differs from the live service');
    for (const [snapshot, name] of [
      [before, 'old.ts'],
      [after, 'new.ts']
    ] as const) {
      assert.deepEqual(Object.keys(snapshot.files).sort(), [demo, stable, folder + name].sort());
      for (const hash of Object.values(snapshot.files)) assert.match(hash, /^[a-f0-9]{64}$/);
    }
    assert.equal(before.files[stable], after.files[stable]);
    assert.notEqual(before.files[demo], after.files[demo]);
    assert.deepEqual(before, report.viewports[0]!.reconnect.before);
    assert.deepEqual(server, report.viewports[0]!.reconnect.server);
    const { metadata } = view;
    assert.equal(metadata.focusRestored, true, 'Source trigger lost focus after metadata edits');
    assert.deepEqual(metadata.reloads, [], 'Live metadata updates must preserve the open page');
    assert.deepEqual(metadata.held, { previous: 4, generation: 5, label: '旧模块' });
    assert.equal(metadata.filtered.status, 403);
    assert.equal(metadata.filtered.selected, 0);
    assert.match(metadata.filtered.warning, /刷新/);
    const filtered = { ...after.files };
    delete filtered[folder + 'new.ts'];
    const excluded = { ...after.files };
    delete excluded[stable];
    const hidden = { ...after.files };
    delete hidden[demo];
    const expected = [
      [2, 'apps/web', [], after.files],
      [3, 'apps/web', ['reader ↗'], after.files],
      [4, 'apps/web', [], after.files],
      [6, '编辑器', [], after.files],
      [7, '编辑器', [], filtered],
      [8, '编辑器', [], { [demo]: after.files[demo] }],
      [9, '编辑器', [], excluded],
      [10, '编辑器', [], after.files],
      [11, '编辑器', [], hidden],
      [12, '编辑器', [], after.files]
    ] as const;
    assert.deepEqual(
      metadata.steps,
      expected.map(([generation, label, links, files]) => ({
        sessionId: after.sessionId,
        generation,
        files,
        label,
        links,
        focused: true
      })),
      'Missing or stale package, architecture or file filter update'
    );
  }
}
