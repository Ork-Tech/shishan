import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkBoundaries } from './check-boundaries.mts';

let root: string;
const put = (path: string, text: string) => writeFileSync(join(root, path), text);
const scan = () => checkBoundaries(root).findings;
const run = () =>
  spawnSync(process.execPath, [resolve('scripts/check-boundaries.mts')], {
    cwd: root,
    encoding: 'utf8'
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'shishan-boundaries-'));
  for (const dir of ['packages/protocol', 'packages/core', 'apps/cli', 'apps/web']) {
    mkdirSync(join(root, dir, 'src'), { recursive: true });
    put(dir + '/package.json', '{}');
    put(dir + '/src/index.ts', 'export {};');
  }
  put(
    'packages/protocol/package.json',
    '{"exports":{".":"./dist/index.js","./architecture":"./dist/architecture.js"}}'
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('allows the CLI to use Core and Web to use browser-safe Protocol entry points', () => {
  put('apps/cli/src/index.ts', "import { ProjectIndex } from '@shishan/core';");
  put('apps/cli/src/index.spec.ts', "import { it } from 'vitest';");
  put('apps/web/package.json', '{"dependencies":{"react":"1","@shishan/protocol":"1"}}');
  put(
    'apps/web/src/view.tsx',
    `
    import type { ProjectSnapshot } from '@shishan/protocol';
    import { type SourceRange /* type only */ } from '@shishan/protocol';
    export { type SourceRange } from '@shishan/protocol';
    type Patch = import('@shishan/protocol').ProjectPatch;
    import { moduleId } from '@shishan/protocol/architecture';
    import 'react/jsx-runtime';
    // import { ProjectIndex } from '@shishan/core';
    const text = "require('node:fs')";
    const view = <div>import('@shishan/cli')</div>;
  `
  );
  expect(scan()).toEqual([]);
  expect(run().status).toBe(0);
});

it('rejects reverse edges, including types, re-exports and relative source paths', () => {
  put('apps/web/src/index.ts', "import { ProjectIndex } from '@shishan/core';");
  put('apps/cli/src/index.ts', "export * from '@shishan/web';");
  put('packages/core/src/index.ts', "import type { X } from '../../../apps/cli/src/index.js';");
  put('packages/protocol/src/index.ts', "type X = import('@shishan/core').X;");
  const findings = scan();
  expect(findings.map((item) => item.reference).sort()).toEqual([
    '../../../apps/cli/src/index.js',
    '@shishan/core',
    '@shishan/core',
    '@shishan/web'
  ]);
  expect(findings.every((item) => item.kind === 'violation')).toBe(true);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('apps/web/src/index.ts:1');
  expect(result.stdout).toContain('从 Protocol 取 ProjectSnapshot，经本地服务更新');
});

it('resolves relative imports before enforcing Web to Core and CLI to Web boundaries', () => {
  put(
    'apps/web/src/index.ts',
    "import type { ProjectIndex } from '../../../packages/core/src/index.js';"
  );
  put('apps/cli/src/index.ts', "export * from '../../web/src/index.js';");
  expect(scan()).toMatchObject([
    {
      kind: 'violation',
      file: 'apps/cli/src/index.ts',
      reason: expect.stringContaining('@shishan/web')
    },
    {
      kind: 'violation',
      file: 'apps/web/src/index.ts',
      reason: expect.stringContaining('ProjectSnapshot')
    }
  ]);
});

it('blocks aliases and internal paths even when the target workspace is allowed', () => {
  put('apps/cli/package.json', '{"dependencies":{"private-core":"npm:@shishan/core@0.1.0"}}');
  put('apps/cli/src/index.ts', "import '@shishan/core/src/architecture.js';");
  put('apps/web/src/index.ts', "import type { T } from '../../../packages/protocol/src/types.js';");
  expect(scan()).toMatchObject([
    {
      kind: 'violation',
      file: 'apps/cli/package.json',
      reason: expect.stringContaining('private-core')
    },
    { kind: 'violation', reference: '@shishan/core/src/architecture.js' },
    { kind: 'violation', reference: '../../../packages/protocol/src/types.js' }
  ]);
});

it('checks literal loaders, builtins and manifest dependencies before code runs', () => {
  put('apps/web/package.json', '{"devDependencies":{"@shishan/cli":"1"}}');
  put(
    'apps/web/src/index.ts',
    [
      "import(/* chunk */ '@shishan/core/private');",
      "const read = require('fs/promises');",
      "import io = require('node:fs');",
      'module.require(`@shishan/cli`);',
      "require.resolve('@shishan/core');",
      "(require)('@shishan/core');",
      "module['require']('@shishan/core');",
      "import.meta.glob('../../../packages/core/src/*.ts', { query: '?raw', eager: true });"
    ].join('\n')
  );
  expect(scan().map(({ kind, reference }) => [kind, reference])).toEqual([
    ['violation', '@shishan/cli'],
    ['violation', '@shishan/core/private'],
    ['violation', 'fs/promises'],
    ['violation', 'node:fs'],
    ['violation', '@shishan/cli'],
    ['violation', '@shishan/core'],
    ['violation', '@shishan/core'],
    ['violation', '@shishan/core'],
    ['violation', '../../../packages/core/src/*.ts']
  ]);
});

it('reports the two existing Node exceptions without exempting an entire file or tests', () => {
  put('packages/protocol/src/schema.ts', "import { readFileSync } from 'node:fs';");
  put('apps/web/src/store.test.ts', "import { PROTOCOL_VERSION } from '@shishan/protocol';");
  expect(scan().map((item) => item.kind)).toEqual(['exception', 'exception']);
  expect(run().status).toBe(0);
  put('packages/protocol/src/schema.ts', "import { readFileSync, writeFileSync } from 'node:fs';");
  put('apps/web/src/store.test.ts', "import { validateProtocolPayload } from '@shishan/protocol';");
  put('apps/web/src/index.ts', "import { PROTOCOL_VERSION } from '@shishan/protocol';");
  expect(scan().map((item) => item.kind)).toEqual(['violation', 'violation', 'violation']);
});

it('blocks unresolved aliases, computed paths and incomplete syntax as unknown', () => {
  put('apps/web/src/index.ts', "import '@/core'; import(path); require(`./${name}`);");
  put('apps/web/src/broken.ts', 'const x = ;');
  const findings = scan();
  expect(findings).toHaveLength(4);
  expect(findings.every((item) => item.kind === 'unknown')).toBe(true);
  expect(findings.map((item) => item.reference)).toContain('@/core');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('[unknown] apps/web/src/broken.ts');
});

it('reports a source root that would otherwise be silently skipped', () => {
  rmSync(join(root, 'apps/cli/src/index.ts'));
  expect(scan()).toMatchObject([{ kind: 'unknown', file: 'apps/cli/src' }]);
});

it('requires review of changed workspace identities before classifying imports', () => {
  put('packages/core/package.json', '{"name":"kernel"}');
  put('apps/web/package.json', '{"dependencies":{"kernel":"1"}}');
  put('apps/web/src/index.ts', "import 'kernel';");
  expect(scan()).toMatchObject([{ kind: 'unknown', file: 'packages/core/package.json' }]);
});

it('stops a transitive Node import when Vite builds the browser bundle', async () => {
  const { build } = await import('vite');
  put('entry.js', "export { read } from './bridge.js';");
  put('bridge.js', "export { readFileSync as read } from 'node:fs';");
  await expect(
    build({
      configFile: resolve('apps/web/vite.config.ts'),
      root,
      logLevel: 'silent',
      build: { write: false, lib: { entry: join(root, 'entry.js'), formats: ['es'] } }
    })
  ).rejects.toThrow(/Web cannot load node:fs/);
});

it('restricts the disposable fixture helper to the exact Node test import', () => {
  const helper = "import { fixtureDirectory } from '../../../scripts/fixture-directory.mjs';";
  put('apps/cli/src/demo.test.ts', helper);
  put('packages/core/src/demo.test.ts', helper);
  put('apps/cli/src/index.ts', helper);
  put('apps/web/src/demo.test.ts', helper);
  put('packages/core/src/other.test.ts', helper.replace('fixtureDirectory', 'other'));
  expect(scan().map(({ kind, file }) => [file, kind]).sort()).toEqual([
    ['apps/cli/src/demo.test.ts', 'exception'],
    ['apps/cli/src/index.ts', 'unknown'],
    ['apps/web/src/demo.test.ts', 'unknown'],
    ['packages/core/src/demo.test.ts', 'exception'],
    ['packages/core/src/other.test.ts', 'unknown']
  ]);
});
