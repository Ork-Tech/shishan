import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildArchitecture } from '@shishan/core';
import {
  dependencyChanges,
  impact,
  parseChangePlan,
  reviewPlan
} from '@shishan/protocol/architecture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareArchitecture, describeWorkspace } from './architecture.js';
import { createShiShanServer } from './server.js';

const exec = promisify(execFile);
let root: string;
let base: string;
const git = async (...args: string[]) => (await exec('git', args, { cwd: root })).stdout.trim();
const file = async (path: string, body: string) => {
  const out = join(root, path);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, body);
};
const commit = async (message: string) => {
  await git('add', '--all');
  await git('commit', '-qm', message);
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'shishan-architecture-'));
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.invalid');
  await file('apps/ui/view.ts', 'export const render = 0;');
  await file('packages/data/package.json', '{"name":"@demo/data"}');
  await file('packages/data/index.ts', 'export const value = 1;');
  await file('lib/原 名.ts', 'export const keepMe = 2;\n');
  await commit('initial');
  base = await git('rev-parse', 'HEAD');
  await git('checkout', '-qb', 'left');
  await file('lib/原 名.ts', 'export const keepMe = 2;\n// edited\n');
  await file('apps/ui/view.ts', 'import {value} from "@demo/data"; export const render = value;');
  await commit('add data import');
  await git('checkout', '-qb', 'right', 'main');
  await file(
    'apps/ui/view.ts',
    'export const render = 2;\nexport function extra(){return render;}'
  );
  await rename(join(root, 'lib/原 名.ts'), join(root, 'lib/新 名.ts'));
  await file('lib/a.ts', 'export const a = 1;');
  await commit('different edit');
  await file('apps/ui/view.ts', 'import {a} from "../../lib/a.js"; export const render = a;');
  await file('local.ts', '// worktree only');
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('architecture and Git', () => {
  it('pins two commits, keeps divergent changes and does not read dirty source for a commit', async () => {
    const before = await git('status', '--porcelain');
    const pair = await compareArchitecture(root, 'left', 'right');
    expect(pair.base).toBe(base);
    expect(pair.leftOnlyCommits).toBe(1);
    expect(pair.rightOnlyCommits).toBe(1);
    expect(pair.leftChanges).toEqual(['apps/ui/view.ts', 'lib/原 名.ts']);
    expect(pair.rightChanges).toContain('apps/ui/view.ts');
    expect(pair.changes).toContainEqual({
      path: 'lib/新 名.ts',
      previous: 'lib/原 名.ts',
      status: 'R'
    });
    expect(pair.changes.map((item) => item.path)).not.toContain('local.ts');
    expect(dependencyChanges(pair.before, pair.after)).toEqual([
      { from: 'apps/ui', to: 'packages/data', action: 'remove', evidence: ['apps/ui/view.ts'] }
    ]);
    expect(await git('branch', '--show-current')).toBe('right');
    expect(await git('status', '--porcelain')).toBe(before);
    expect(await readFile(join(root, 'apps/ui/view.ts'), 'utf8')).toContain('lib/a.js');
  });

  it('keeps both paths when one side renames a file the other side edited', async () => {
    const pair = await compareArchitecture(root, 'left', 'right');
    expect(pair.rightChanges).toEqual(expect.arrayContaining(['lib/原 名.ts', 'lib/新 名.ts']));
    expect(pair.rightChanges?.filter((path) => pair.leftChanges?.includes(path))).toEqual([
      'apps/ui/view.ts',
      'lib/原 名.ts'
    ]);
  });

  it('checks planned files, unexpected paths and actual changes in dependencies', async () => {
    const pair = await compareArchitecture(root, 'HEAD');
    const plan = parseChangePlan({
      title: 'Use lib',
      base: pair.left.sha,
      files: ['apps/ui/view.ts', 'lib/planned.ts'],
      dependencies: [{ from: 'apps/ui', to: 'lib', action: 'add' }]
    });
    expect(reviewPlan(plan, pair)).toMatchObject({
      touched: ['apps/ui/view.ts'],
      pending: ['lib/planned.ts'],
      outside: ['local.ts'],
      dependencies: [{ observed: true }],
      outsideDependencies: []
    });
    expect(() => reviewPlan({ ...plan, base }, pair)).toThrow(/mismatch/);
    expect(() => parseChangePlan({ title: 'x', files: ['../escape'] })).toThrow();
    expect(() => parseChangePlan({ title: 'x', files: ['/tmp/secrets'] })).toThrow();
  });

  it('supports local directories without Git and omits symlinked source files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shishan-no-git-'));
    try {
      await writeFile(join(dir, 'reader.ts'), 'export const x = 42;');
      await symlink(join(root, 'local.ts'), join(dir, 'outside.ts'));
      const { graph, head } = await describeWorkspace(dir);
      expect(head).toBeNull();
      expect(graph.modules).toMatchObject([{ id: '.', files: ['reader.ts'] }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not treat comments or external packages as dependencies and follows cycles once', () => {
    const data = new Map([
      ['app/x.ts', '// import "../fake/a.js"\nimport "../core/main.js"; import "external";'],
      ['core/main.ts', 'export * from "../app/x.js";'],
      ['fake/a.ts', 'export const x = 1;'],
      ['cli/run.ts', 'import "../app/x.js"'],
      ['agent/tool.py', 'from utils.calculate import calculate'],
      ['utils/calculate.py', 'def calculate(): return 0'],
      ['cpp/widget.cpp', '#include "../headers/widget.h"\n'],
      ['headers/widget.h', 'int add(int a, int b);']
    ]);
    const graph = buildArchitecture([...data.keys()], data);
    expect(graph.skipped).toEqual([]);
    expect(graph.dependencies.map((d) => d.from + '-' + d.to)).toEqual([
      'app-core',
      'core-app',
      'cli-app',
      'agent-utils',
      'cpp-headers'
    ]);
    expect(impact(graph, ['core/main.ts'])).toEqual({
      direct: ['core'],
      review: [
        { from: 'app', to: 'core' },
        { from: 'cli', to: 'app' }
      ]
    });
  });

  it('keeps the Web comparison read-only and rejects ambiguous or missing refs', async () => {
    const server = await createShiShanServer({ root, watch: false });
    try {
      const result = await server.app.inject('/api/architecture');
      expect(result.json().head.name).toBe('right');
      expect((await server.app.inject('/api/compare?left=left&right=right')).json().base).toBe(
        base
      );
      for (const ref of ['--help', 'HEAD:local.ts', 'no-such-branch', 'left..right', '']) {
        const reply = await server.app.inject('/api/compare?left=' + encodeURIComponent(ref));
        expect(reply.statusCode).toBe(400);
      }
      expect(
        (
          await server.app.inject({
            url: '/api/compare?left=HEAD',
            headers: { host: 'external.invalid' }
          })
        ).statusCode
      ).toBe(403);
    } finally {
      await server.close();
    }
  });

  it('serves all three tools via stdio and produces a plan the reader can open', async () => {
    const client = new Client({ name: 'smoke', version: '1.0' });
    const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, 'mcp', root, '--port', '4365']
      })
    );
    try {
      const prompt = await client.getPrompt({
        name: 'plan_architecture',
        arguments: { goal: 'Introduce cache' }
      });
      expect(prompt.messages[0]?.content).toMatchObject({
        text: expect.stringContaining('Introduce cache')
      });
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual([
        'get_architecture',
        'preview_change',
        'compare_refs'
      ]);
      expect(tools.tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
      const pair = await client.callTool({
        name: 'compare_refs',
        arguments: { left: 'left', right: 'right' }
      });
      expect(pair.structuredContent).toMatchObject({
        overlap: ['apps/ui/view.ts', 'lib/原 名.ts']
      });
      const read = await client.callTool({
        name: 'get_architecture',
        arguments: { module: 'lib' }
      });
      expect(read.structuredContent).toMatchObject({ module: { id: 'lib' } });
      expect(read.structuredContent).toMatchObject({ depth: 2 });
      const detail = await client.callTool({
        name: 'compare_refs',
        arguments: { left: 'left', right: 'right', module: 'apps/ui', depth: 3 }
      });
      expect(detail.structuredContent).toMatchObject({
        depth: 3,
        structure: [
          {
            state: 'internal',
            counts: { modified: 1 },
            children: [
              {
                files: [
                  {
                    path: 'apps/ui/view.ts',
                    members: [{ name: 'extra', line: 2, change: 'added' }]
                  }
                ]
              }
            ]
          }
        ]
      });
      const invalid = await client.callTool({ name: 'get_architecture', arguments: { depth: 4 } });
      expect(invalid.isError).toBe(true);
      const preview = await client.callTool({
        name: 'preview_change',
        arguments: { plan: { title: 'Review lib', files: ['lib/a.ts'] } }
      });
      const output = preview.structuredContent as Record<string, unknown>;
      const url = new URL(String(output.reviewUrl));
      expect(url.origin).toBe('http://127.0.0.1:4365');
      const plan = JSON.parse(new URLSearchParams(url.hash.slice(1)).get('plan')!);
      expect(plan.base).toBe(await git('rev-parse', 'HEAD'));
      expect(output.review).toEqual([{ from: 'apps/ui', to: 'lib' }]);
      expect(output.structure).toContainEqual(
        expect.objectContaining({ id: 'lib', state: 'planned' })
      );
      const comparison = await client.callTool({
        name: 'compare_refs',
        arguments: { left: plan.base, plan }
      });
      expect(comparison.structuredContent).toMatchObject({
        fileCount: 2,
        planReview: { pending: ['lib/a.ts'] }
      });
      expect(
        (await client.callTool({ name: 'compare_refs', arguments: { left: '--help' } })).isError
      ).toBe(true);
    } finally {
      await client.close();
    }
  });
});

describe('dependency evidence', () => {
  const path = 'app/a.ts';
  const source = 'import "../core/b.js";\n';
  const oversized = source + '//' + 'x'.repeat(2 * 1024 * 1024);
  const removed = 'export const b = 1;';
  const plan = (action: 'add' | 'remove' = 'remove') => ({
    title: 'Review app to core',
    files: [path],
    dependencies: [{ from: 'app', to: 'core', action }]
  });
  const unknown = (reason: string, side = 'right') => ({
    status: 'unknown',
    observed: false,
    reason: 'incomplete',
    gaps: [{ side, path, reason }]
  });

  const test = it.extend('repo', async ({}, { onCleanup }) => {
    const dir = await mkdtemp(join(tmpdir(), 'shishan-evidence-'));
    onCleanup(() => rm(dir, { recursive: true, force: true }));
    const run = async (...args: string[]) => {
      const options = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
      return (await exec('git', [...options, ...args], { cwd: dir })).stdout.trim();
    };
    await run('init', '-q');
    await run('config', 'user.name', 'Fixture');
    await run('config', 'user.email', 'fixture@example.invalid');
    await mkdir(join(dir, 'app'));
    await mkdir(join(dir, 'core'));
    await writeFile(join(dir, 'core/b.ts'), 'export const b = 1;');
    const importer = join(dir, path);
    const save = async (text: string, message: string) => {
      await writeFile(importer, text);
      await run('add', path, 'core/b.ts');
      await run('commit', '-qm', message);
      return run('rev-parse', 'HEAD');
    };
    const left = await save(source, 'baseline');
    const compare = () => compareArchitecture(dir, left);
    return { dir, run, importer, left, save, compare };
  });

  test('never confirms removal just because an importer was skipped', async ({ repo }) => {
    const seen = async (text: string, skipped: boolean) => {
      await writeFile(repo.importer, text);
      const pair = await repo.compare();
      expect(pair.before.dependencies).toHaveLength(1);
      expect(pair.after.skipped.includes(path)).toBe(skipped);
      return reviewPlan(plan(), pair).dependencies[0]!;
    };
    const kept = await seen(source + '//docs', false);
    expect(kept.observed).toBe(false);
    const deleted = await seen(removed, false);
    expect(deleted.observed).toBe(true);
    const skipped = await seen(oversized, true);
    expect(skipped.observed).toBe(false);
    expect(kept).toMatchObject({ status: 'pending', reason: 'still-present', evidence: [path] });
    expect(deleted).toMatchObject({ status: 'observed', reason: 'removed', evidence: [path] });
    expect(skipped).toMatchObject(unknown('too-large'));
    const pair = await repo.compare();
    expect(dependencyChanges(pair.before, pair.after)).toEqual([]);
    expect(reviewPlan({ title: 'Files only', files: [path] }, pair)).toMatchObject({
      outsideDependencies: [],
      unknownDependencies: [unknown('too-large')]
    });
  });

  test('uses other importers in the same module and ignores unrelated gaps', async ({ repo }) => {
    const other = 'app/other.ts';
    await writeFile(repo.importer, oversized);
    await writeFile(join(repo.dir, other), source);
    expect(reviewPlan(plan(), await repo.compare()).dependencies).toMatchObject([
      { status: 'pending', observed: false, reason: 'still-present', evidence: [other] }
    ]);
    await writeFile(repo.importer, removed);
    await writeFile(join(repo.dir, other), oversized);
    expect(reviewPlan(plan(), await repo.compare()).dependencies).toMatchObject([
      { status: 'unknown', observed: false, gaps: [{ path: other, reason: 'too-large' }] }
    ]);
    await rename(join(repo.dir, other), join(repo.dir, 'unrelated.ts'));
    const pair = await repo.compare();
    expect(pair.after.skipped).toEqual(['unrelated.ts']);
    expect(reviewPlan(plan(), pair).dependencies).toMatchObject([
      { status: 'observed', observed: true }
    ]);
  });

  test('distinguishes a deleted source from a symlink and invalid imports', async ({ repo }) => {
    const review = async () => reviewPlan(plan(), await repo.compare()).dependencies[0];
    await rm(repo.importer);
    expect(await review()).toMatchObject({ status: 'observed', observed: true });
    await symlink('../core/b.ts', repo.importer);
    expect(await review()).toMatchObject(unknown('missing'));
    await rm(repo.importer);
    await writeFile(repo.importer, source + 'export const broken = ;');
    expect(await review()).toMatchObject(unknown('syntax-error'));
    await writeFile(repo.importer, source);
    await rm(join(repo.dir, 'core/b.ts'));
    expect(await review()).toMatchObject(unknown('unresolved'));
  });

  test('requires baseline evidence to credit a removal or addition', async ({ repo }) => {
    const unread = await repo.save(oversized, 'unreadable baseline');
    const absent = await repo.save(removed, 'no import');
    const compare = async (left: string, right: string, action: 'add' | 'remove') => {
      const pair = await compareArchitecture(repo.dir, left, right);
      return reviewPlan(plan(action), pair).dependencies[0];
    };
    expect(await compare(unread, absent, 'remove')).toMatchObject(unknown('too-large', 'left'));
    expect(await compare(unread, repo.left, 'add')).toMatchObject(unknown('too-large', 'left'));
    expect(await compare(absent, absent, 'remove')).toMatchObject({
      status: 'pending',
      observed: false,
      reason: 'absent-before'
    });
    expect(await compare(repo.left, repo.left, 'add')).toMatchObject({
      status: 'pending',
      observed: false,
      reason: 'already-present'
    });
    expect(await compare(absent, repo.left, 'add')).toMatchObject({
      status: 'observed',
      observed: true,
      reason: 'added'
    });
  });

  test('keeps uncertain changes out of confirmed MCP results over stdio', async ({ repo }) => {
    const right = await repo.save(oversized, 'large comment');
    const client = new Client({ name: 'evidence', version: '1.0' });
    const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', repo.dir] })
    );
    try {
      const result = await client.callTool({
        name: 'compare_refs',
        arguments: { left: repo.left, right, plan: { ...plan(), base: repo.left } }
      });
      expect(result.structuredContent).toMatchObject({
        left: { sha: repo.left },
        right: { sha: right },
        incomplete: { left: [], right: [path] },
        dependencies: [],
        dependencyReviews: [unknown('too-large')],
        planReview: {
          dependencies: [unknown('too-large')],
          outside: [],
          outsideDependencies: []
        },
        nextOffset: null
      });
    } finally {
      await client.close();
    }
    expect(await repo.run('rev-parse', 'HEAD')).toBe(right);
    expect(await repo.run('status', '--porcelain')).toBe('');
    expect(await readFile(repo.importer, 'utf8')).toBe(oversized);
  });
});
