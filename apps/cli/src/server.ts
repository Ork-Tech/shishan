import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { relative, resolve, sep } from 'node:path';
import { compareArchitecture, describeWorkspace, DirectoryChanged } from './architecture.js';
import fastifyStatic from '@fastify/static';
import {
  MAX_SOURCE_BYTES,
  ARCHITECTURE_FILE,
  isSupportedSourcePath,
  isWorkspaceInput,
  PROJECT_NARRATIVE_FILE,
  ProjectIndex
} from '@shishan/core';
import {
  assertProtocolPayload,
  type ProjectPatch
} from '@shishan/protocol';
import { validProjectPath } from '@shishan/protocol/architecture';
import { watch, type FSWatcher } from 'chokidar';
import Fastify, { type FastifyInstance } from 'fastify';

export interface ServerOptions {
  root: string;
  host?: string;
  port?: number;
  webRoot?: string;
  watch?: boolean;
  freshnessBase?: string | false;
  freshnessRequired?: boolean;
}

export interface ShiShanServer {
  app: FastifyInstance;
  index: ProjectIndex;
  update(paths: readonly string[]): Promise<ProjectPatch>;
  start(): Promise<string>;
  close(): Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1'
  );
}

function ignoredPath(
  root: string,
  path: string,
  isFile: boolean | undefined
): boolean {
  const local = relative(root, path).split(sep).join('/');
  if (!local || local.startsWith('../')) {
    return false;
  }
  const parts = local.split('/');
  if (local === '.shishan' || local === PROJECT_NARRATIVE_FILE || local === ARCHITECTURE_FILE) {
    return false;
  }
  if (
    parts.some((part) =>
      ['.git', 'node_modules', 'dist', 'build', '.shishan'].includes(part)
    )
  ) {
    return true;
  }
  // A later filter change can expose a path that was hidden when the watcher started.
  return Boolean(isFile && !isWorkspaceInput(local) && !isSupportedSourcePath(local));
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function eventPayload(event: string, value: unknown): string {
  return 'event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n';
}

// @shishan function create-shishan-server
// @summary 提供索引、架构、Git 对比和源码。索引按同一代发布源码、包名、架构说明和筛选范围。按位置读取源码时核对真实字节。连接后推送带会话和起点的补丁。
// @input options 要分析的仓库，以及监听地址、页面资源和叙事过期检查设置。
// @output 可启动、更新和关闭的本地服务；调用 start 后才监听网络端口。
// @effect 初次分析仓库；默认监听后续文件变化，只允许本机地址访问。
export async function createShiShanServer(
  options: ServerOptions
): Promise<ShiShanServer> {
  const root = resolve(options.root);
  const realRoot = await realpath(root);
  const index = await ProjectIndex.create(
    root,
    options.freshnessBase === false
      ? {}
      : {
          freshness: {
            base: options.freshnessBase ?? 'HEAD',
            required: options.freshnessRequired ?? false
          }
        }
  );
  const snapshot = await index.initialize();
  assertProtocolPayload(snapshot);
  const listenHost = options.host ?? index.config.server.host;
  if (!isLoopbackHost(listenHost)) {
    throw new Error(
      'ShiShan only listens on loopback hosts: 127.0.0.1, localhost, or ::1.'
    );
  }

  const app = Fastify({
    logger: false
  });
  const clients = new Set<ServerResponse>();
  let watcher: FSWatcher | undefined;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let updateQueue: Promise<void> = Promise.resolve();
  const pending = new Set<string>();

  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHost(request.hostname)) {
      return reply.code(403).send({ error: 'Non-loopback Host is not allowed.' });
    }
    const origin = request.headers.origin;
    if (origin) {
      try {
        if (!isLoopbackHost(new URL(origin).hostname)) {
          return reply
            .code(403)
            .send({ error: 'Non-loopback Origin is not allowed.' });
        }
      } catch {
        return reply.code(403).send({ error: 'Invalid Origin header.' });
      }
    }
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header(
      'content-security-policy',
      "default-src 'self'; connect-src 'self'; img-src 'self' data:; " +
        "style-src 'self' 'unsafe-inline'; script-src 'self'"
    );
    return payload;
  });

  // Manual updates, watcher batches and reads share a single publication order.
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = updateQueue.then(work);
    updateQueue = result.then(() => {}, (error: unknown) => { app.log.error(error); });
    return result;
  }

  async function synchronizeInputs() {
    const dirty = await index.pendingInputs();
    if (dirty.length) await publish(dirty);
  }

  app.get('/api/health', async () => {
    await updateQueue;
    return { ok: true, ...index.version() };
  });

  app.get('/api/project', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return enqueue(async () => {
      await synchronizeInputs();
      return index.snapshot();
    });
  });

  app.get('/api/architecture', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    const result = await enqueue(async () => {
      await synchronizeInputs();
      const version = index.version();
      const workspace = await describeWorkspace(root, index).catch((error) => {
        if (error instanceof DirectoryChanged) return undefined;
        throw error;
      });
      if (!workspace) return;
      const files = new Set(workspace.graph.modules.flatMap((module) => module.files));
      const hashes = workspace.graph.contentHashes;
      if (
        version.generation !== index.version().generation ||
        !hashes ||
        index.snapshot().files.some((file) => validProjectPath(file.path) && !files.has(file.path)) ||
        [...files].some((path) => {
          const current = index.file(path);
          return !current || (Object.hasOwn(hashes, path) && hashes[path] !== current.contentHash);
        })
      ) return;
      return { ...workspace, version };
    });
    return result ?? reply.code(409).send({ error: 'Workspace changed. Refresh the directory.' });
  });

  app.get('/api/compare', async (request, reply) => {
    const { left, right } = request.query as { left?: unknown; right?: unknown };
    reply.header('cache-control', 'no-store');
    if (typeof left !== 'string' || (right !== undefined && typeof right !== 'string')) {
      return reply.code(400).send({error: 'Provide left and an optional right revision.'});
    }
    try {
      return await compareArchitecture(root, left, right);
    } catch {
      return reply.code(400).send({error: 'Could not compare the selected local revisions.'});
    }
  });

  app.get('/api/source', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const query = request.query as { path?: unknown; version?: unknown };
    if (typeof query.path !== 'string' || !query.path) {
      return reply.code(400).send({ error: 'A path query parameter is required.' });
    }
    const expected = query.version;
    if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))) {
      return reply.code(400).send({ error: 'Expected a SHA-256 source version.' });
    }
    await enqueue(synchronizeInputs);
    const sourcePath = index.sourcePath(query.path);
    if (!sourcePath) {
      return reply.code(403).send({ error: 'Path is outside the project or unsupported.' });
    }
    try {
      const metadata = await lstat(sourcePath);
      if (metadata.isSymbolicLink()) {
        return reply.code(403).send({ error: 'Symbolic-link sources are not allowed.' });
      }
      const canonical = await realpath(sourcePath);
      const local = relative(realRoot, canonical);
      if (local === '..' || local.startsWith('..' + sep)) {
        return reply.code(403).send({ error: 'Source resolves outside the project.' });
      }
      const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile()) return reply.code(403).send({ error: 'Expected a regular source file.' });
        if (info.size > MAX_SOURCE_BYTES) return reply.code(413).send({ error: 'Source is too large.' });
        // Hash and serve the same bytes. Never re-open the path after verifying the version.
        const bytes = await file.readFile();
        if (bytes.length > MAX_SOURCE_BYTES) return reply.code(413).send({ error: 'Source is too large.' });
        const actual = createHash('sha256').update(bytes).digest('hex');
        await updateQueue;
        if (index.sourcePath(query.path) !== sourcePath ||
            expected !== undefined && (expected !== actual || index.file(query.path)?.contentHash !== actual)) {
          return reply.code(409).send({ error: 'Source changed. Refresh and select the function again.' });
        }
        return reply.header('x-shishan-content-hash', actual).type('text/plain; charset=utf-8').send(bytes);
      } finally {
        await file.close();
      }
    } catch {
      return reply.code(404).send({ error: 'Source file was not found.' });
    }
  });

  app.get('/api/events', async (request, reply) => {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    response.write(eventPayload('ready', index.version()));
    clients.add(response);
    request.raw.on('close', () => {
      clients.delete(response);
    });
  });

  const webRoot = options.webRoot ? resolve(options.webRoot) : undefined;
  if (webRoot && (await directoryExists(webRoot))) {
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: '/',
      wildcard: false,
      decorateReply: true
    });
    app.setNotFoundHandler(async (request, reply) => {
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        request.headers.accept?.includes('text/html')
      ) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found.' });
    });
  } else {
    app.get('/', async (_request, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><title>ShiShan</title>' +
            '<main><h1>ShiShan API is running</h1>' +
            '<p>Build apps/web to enable the visual interface.</p></main>'
        )
    );
  }

  // @shishan function send-analysis-update
  // @label 发送变化后的说明
  // @summary 将每一代分析发送给已连接的页面，包括仅包名、标签或筛选输入变化的补丁。
  // @input patch 本次分析产生的文件变更和项目总览变更。
  // @effect 向当前连接的每个页面写入同一条更新消息。
  const broadcast = (patch: ProjectPatch): void => {
    // @shishan branch skip-empty-update
    // @label 没有变化就结束
    // @summary 本批次没有生成新版本时结束，避免重复通知。
    if (patch.generation === patch.baseGeneration) {
      return;
    }
    // @shishan call validate-update
    // @label 校验要发送的数据
    // @summary 发送前校验更新的数据结构，避免把不符合协议的结果交给页面。
    // @target assertProtocolPayload
    // @note 结构校验不证明自然语言说明正确，也不保证消息已经被页面接收。
    assertProtocolPayload(patch);
    const payload = eventPayload('patch', patch);
    // @shishan loop notify-open-pages
    // @label 通知每个已打开页面
    // @summary 把更新写给每个已连接的页面，所有当前连接处理完后结束。
    for (const client of clients) {
      client.write(payload);
    }
  };

  // @shishan function analyze-and-notify
  // @summary 统一发布这批源码和架构输入的分析结果，发送给页面并返回给调用者。
  // @input paths 本次新增、修改或删除的文件路径。
  // @output 本次分析的变更结果。
  // @effect 更新仓库的分析记录，并尝试通知当前连接的页面。
  const publish = async (paths: readonly string[]): Promise<ProjectPatch> => {
    const patch = await index.updatePaths(paths);
    broadcast(patch);
    return patch;
  };

  const update = (paths: readonly string[]) => enqueue(() => publish(paths));

  // @shishan function queue-saved-files
  // @label 按批次排队分析
  // @summary 把这批文件和元数据变化排入与手动更新、目录读取共用的队列。
  // @effect 清空本批待处理路径，并把后续分析接到现有队列。
  // @note 此函数安排工作后立即返回，不代表分析已经完成。
  const flush = (): void => {
    batchTimer = undefined;
    // @shishan detail separate-update-batches
    // @summary 先保存本批路径再清空集合，让之后到达的保存事件进入下一批，不混入已经排队的任务。
    // @covers statements=2
    const paths = [...pending];
    pending.clear();
    // @shishan branch skip-empty-batch
    // @label 没有待分析文件就结束
    // @summary 没有待分析文件时直接结束，不向队列添加空任务。
    if (paths.length === 0) {
      return;
    }
    // @shishan step append-analysis-task
    // @label 等上一批结束再分析本批
    // @summary 等上一批结束后分析本批文件；任务失败时记录错误，使后续批次仍能继续排队。
    void update(paths);
  };

  // @shishan function collect-file-change
  // @label 收集短时间内的文件变化
  // @summary 收集新增、修改或删除的文件路径，等最近一次事件后的 75 毫秒再将这批变化排入分析队列。
  // @input path 文件监听器报告的变化路径。
  // @effect 同一路径在一批中只保留一次；连续事件会重新开始等待计时。
  const schedule = (path: string): void => {
    pending.add(path);
    if (batchTimer) {
      clearTimeout(batchTimer);
    }
    batchTimer = setTimeout(flush, 75);
  };

  if (options.watch !== false) {
    watcher = watch(root, {
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 80,
        pollInterval: 20
      },
      followSymlinks: false,
      ignored: (path, metadata) =>
        ignoredPath(
          root,
          path,
          metadata?.isFile()
        )
    });
    watcher.on('add', schedule);
    watcher.on('change', schedule);
    watcher.on('unlink', schedule);
    await new Promise<void>((resolveReady, rejectReady) => {
      watcher?.once('ready', resolveReady);
      watcher?.once('error', rejectReady);
    });
    heartbeat = setInterval(() => {
      const payload = eventPayload('heartbeat', index.version());
      for (const client of clients) {
        client.write(payload);
      }
    }, 20_000);
    heartbeat.unref();
  }

  return {
    app,
    index,
    update,
    async start(): Promise<string> {
      const port = options.port ?? index.config.server.port;
      return app.listen({ host: listenHost, port });
    },
    async close(): Promise<void> {
      if (batchTimer) {
        clearTimeout(batchTimer);
      }
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      await watcher?.close();
      await updateQueue;
      for (const client of clients) {
        client.end();
      }
      clients.clear();
      await app.close();
    }
  };
}
