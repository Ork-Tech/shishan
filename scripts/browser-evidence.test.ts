import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkReading, webEntry } from './browser-evidence.mts';
import type { ReadingEvidence } from './browser-reading.mts';

const build = {
  run: 'first',
  asset: '/assets/test.js',
  assetHash: '0'.repeat(64),
  styles: { '/assets/test.css': 'f'.repeat(64) }
};
const folder = 'apps/web/src/editor/tools/';
const demo = folder + 'demo.ts';
const movedHash = createHash('sha256')
  .update('export function unrelated() { return 4; }\nexport function previous() { return 3; }')
  .digest('hex');
const stableHash = createHash('sha256')
  .update('export function stable() { return 7; }\nexport const run = "first";')
  .digest('hex');
function receipt(): ReadingEvidence {
  const snapshot = (sessionId: string, generation: number, name: string) => ({
    sessionId,
    generation,
    files: {
      [demo]: sessionId.repeat(64),
      [folder + name]: name === 'old.ts' ? movedHash : 'c'.repeat(64),
      [folder + 'stable.ts']: stableHash
    }
  });
  return {
    ...build,
    browser: 'Chromium',
    readOnly: true,
    stale: { warning: '请刷新', status: 409, missedStatus: 409, selected: 0 },
    viewports: (
      [
        [1440, 950],
        [390, 844]
      ] as const
    ).map(([width, height]) => ({
      width,
      height,
      path: demo,
      selected: true,
      moved: {
        labels: ['unrelated L1', 'previous L2'],
        range: 'L2–2',
        lines: ['export function previous() { return 3; }'],
        version: movedHash
      },
      functions: [
        {
          name: 'openDocument',
          start: 3,
          end: 5,
          focusRestored: true,
          lines: ['export function openDocument() {', '  return greeting + "第一份";', '}']
        },
        {
          name: 'outer.openDocument',
          start: 7,
          end: 9,
          focusRestored: true,
          lines: ['  function openDocument() {', '    return greeting + "第二份";', '  }']
        }
      ],
      gap: width === 390 ? { dropped: [2], refetches: 1 } : { dropped: [], refetches: 0 },
      metadata: {
        steps: [2, 3, 4, 6, 7, 8, 9, 10, 11, 12].map((generation) => {
          const current = snapshot('b', generation, 'new.ts');
          if ([7, 8].includes(generation)) delete current.files[folder + 'new.ts'];
          if ([8, 9].includes(generation)) delete current.files[folder + 'stable.ts'];
          if (generation === 11) delete current.files[demo];
          return {
            ...current,
            label: generation >= 6 ? '编辑器' : 'apps/web',
            links: generation === 3 ? ['reader ↗'] : [],
            focused: true
          };
        }),
        held: { previous: 4, generation: 5, label: '旧模块' },
        filtered: { status: 403, selected: 0, warning: '请刷新' },
        reloads: [],
        focusRestored: true
      },
      reconnect: {
        before: snapshot('a', 3, 'old.ts'),
        after: snapshot('b', 1, 'new.ts'),
        server: snapshot('b', 1, 'new.ts'),
        navigations: 1,
        lines: ['export function openDocument() {', '  return greeting + "新版本";', '}']
      }
    }))
  };
}

it('requires fresh entry bytes and a manifest from this build even if the old output is usable', () => {
  const root = mkdtempSync(join(tmpdir(), 'shishan-build-'));
  const dist = join(root, 'apps/web/dist');
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true });
    mkdirSync(join(dist, 'assets'));
    const js = join(dist, 'assets/test.js');
    writeFileSync(js, 'old');
    writeFileSync(join(dist, 'assets/test.css'), 'body{}');
    writeFileSync(
      join(dist, '.vite/reading-first.json'),
      JSON.stringify({
        'index.html': { isEntry: true, file: 'assets/test.js', css: ['assets/test.css'] }
      })
    );
    const old = webEntry(root, 'first');
    expect(() => webEntry(root, 'second')).toThrow(/Stale Web build/);
    writeFileSync(js, 'new');
    expect(() => checkReading({ ...receipt(), ...old }, webEntry(root, 'first'))).toThrow(
      /Stale Web response/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('requires both complete reading paths and compares actual file versions across a restart', () => {
  checkReading(receipt(), build);
  expect(() => checkReading(receipt(), { ...build, run: 'another' })).toThrow(
    /Stale reading evidence/
  );
  const mutations: ((r: ReadingEvidence) => void)[] = [
    (r) => {
      r.viewports[0]!.metadata.steps[2]!.links = ['reader ↗'];
    },
    (r) => {
      r.viewports[1]!.metadata.steps[3]!.label = '旧模块';
    },
    (r) => {
      r.viewports[1]!.metadata.held.previous = 5;
    },
    (r) => {
      r.viewports[0]!.metadata.steps[4]!.files[folder + 'new.ts'] = 'c'.repeat(64);
    },
    (r) => {
      r.viewports[1]!.metadata.steps.pop();
    },
    (r) => {
      r.viewports[0]!.metadata.filtered.selected = 1;
    },
    (r) => {
      r.viewports[1]!.metadata.filtered.status = 200;
    },
    (r) => {
      r.viewports[1]!.metadata.steps[5]!.focused = false;
    },
    (r) => {
      r.viewports[0]!.metadata.focusRestored = false;
    },
    (r) => {
      r.viewports[1]!.metadata.reloads.push('/api/project');
    },
    (r) => {
      r.viewports[0]!.moved.labels = ['previous L1'];
    },
    (r) => {
      r.viewports[0]!.moved.lines = ['export function unrelated() { return 4; }'];
    },
    (r) => {
      r.viewports[1]!.moved.range = 'L1–1';
    },
    (r) => {
      r.viewports[1]!.moved.version = 'c'.repeat(64);
    },
    (r) => {
      r.stale.status = 200;
    },
    (r) => {
      r.stale.missedStatus = 200;
    },
    (r) => {
      r.stale.selected = 1;
    },
    (r) => {
      r.browser = '';
    },
    (r) => {
      r.styles = {};
    },
    (r) => {
      r.readOnly = false;
    },
    (r) => {
      r.viewports.pop();
    },
    (r) => {
      r.viewports[1]!.functions.pop();
    },
    (r) => {
      r.viewports[1]!.functions[1]!.lines[1] = 'wrong';
    },
    (r) => {
      r.viewports[0]!.functions[0]!.focusRestored = false;
    },
    (r) => {
      r.viewports[1]!.gap.refetches = 0;
    },
    (r) => {
      r.viewports[1]!.gap.dropped = [];
    },
    (r) => {
      r.viewports[1]!.reconnect.lines[1] = '  return greeting + "第一份";';
    },
    (r) => {
      r.viewports[0]!.reconnect.navigations++;
    },
    (r) => {
      r.viewports[0]!.reconnect.after.files[demo] = 'a'.repeat(64);
    },
    (r) => {
      r.viewports[0]!.reconnect.before.sessionId = 'b';
    },
    (r) => {
      delete r.viewports[1]!.reconnect.after.files[folder + 'new.ts'];
    }
  ];
  for (const mutate of mutations) {
    const report = receipt();
    mutate(report);
    expect(() => checkReading(report, build)).toThrow();
  }
});
