import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSource, SourcePanel } from './SourcePanel.js';

const path = 'app/阅读 文件.ts';
const version = 'a'.repeat(64);
const range = { path, start: { line: 1, column: 0 }, end: { line: 1, column: 16 } };
const text = 'function unrelated() {}\nfunction previous() {}';

describe('source version and selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests the exact selected version and verifies the response header', async () => {
    const response = (hash?: string) =>
      new Response(text, { headers: hash ? { 'x-shishan-content-hash': hash } : {} });
    const fetchSource = vi.fn()
      .mockResolvedValueOnce(response(version))
      .mockResolvedValueOnce(response('b'.repeat(64)))
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(new Response(null, { status: 413 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchSource);
    const { signal } = new AbortController();
    const read = () => readSource({ path, version }, signal);
    await expect(read()).resolves.toEqual({ status: 'ready', text });
    const url = new URL(fetchSource.mock.calls[0]![0], 'http://localhost');
    expect(url.pathname).toBe('/api/source');
    expect(Object.fromEntries(url.searchParams)).toEqual({ path, version });
    for (let i = 0; i < 5; i++) await expect(read()).resolves.toEqual({ status: 'changed' });
  });

  it('discards a superseded read even when the body arrives after cancellation', async () => {
    const controller = new AbortController();
    const response = new Response(text, { headers: { 'x-shishan-content-hash': version } });
    vi.spyOn(response, 'text').mockImplementation(async () => {
      controller.abort();
      return text;
    });
    vi.stubGlobal('fetch', async () => response);
    await expect(readSource({ path, version }, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    });
  });

  it('hides unverified coordinates, stale source and editor links for moved or lost targets', () => {
    for (const currentVersion of [undefined, 'b'.repeat(64), version]) {
      const html = renderToStaticMarkup(
        <SourcePanel range={range} version={version} currentVersion={currentVersion} />
      );
      expect(html).toContain(currentVersion === version ? 'Loading source' : 'Refresh');
      expect(html).not.toContain('code-line');
      expect(html).not.toContain('L2');
      expect(html).not.toContain('vscode://');
    }
  });

  it('reads embedded source from a legacy static export without a version or server', () => {
    const html = renderToStaticMarkup(
      <SourcePanel range={range} staticMode staticSources={{ [path]: text }} />
    );
    expect(html).toContain('L2–2');
    expect(html).toContain('code-line selected');
    expect(html).toContain('function previous()');
    expect(html).not.toContain('vscode://');
  });
});
