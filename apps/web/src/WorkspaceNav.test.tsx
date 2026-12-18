import { renderToStaticMarkup } from 'react-dom/server';
import { ModuleStructure } from './ModuleStructure.js';
import { describe, expect, it } from 'vitest';
import { readRoute, routeURL } from './WorkspaceNav.js';

describe('project navigation', () => {
  const root = new URL('http://localhost/?lang=zh-CN');
  it('opens the architecture by default, keeps legacy reader links and static exports usable', () => {
    expect(readRoute(root).page).toBe('architecture');
    expect(readRoute(root, { readerOnly: true }).page).toBe('reader');
    expect(readRoute(new URL('?view=functions', root))).toMatchObject({
      page: 'reader',
      functions: true
    });
    expect(readRoute(new URL('?view=overview', root)).page).toBe('reader');
    expect(readRoute(new URL('?view=architecture#plan=%7B%7D', root)).page).toBe('plan');
  });
  it('preserves precise reader and module destinations without carrying a plan across pages', () => {
    const url = routeURL(new URL('#plan=private', root), {
      page: 'reader',
      flow: 'demo',
      step: '更新路径'
    });
    expect(url.hash).toBe('');
    expect(url.searchParams.get('lang')).toBe('zh-CN');
    expect(readRoute(url)).toMatchObject({ page: 'reader', flow: 'demo', step: '更新路径' });
    const arch = routeURL(url, { page: 'architecture', module: 'apps/web' });
    expect(arch.searchParams.has('step')).toBe(false);
    expect(readRoute(arch)).toEqual({ page: 'architecture', module: 'apps/web' });
  });
  it('reopens comparison endpoints, including from an offline file', () => {
    const route = {
      page: 'compare',
      left: 'main',
      right: 'feature/change',
      compareModule: 'apps/cli'
    } as const;
    expect(readRoute(routeURL(root, route))).toEqual(route);
    const file = routeURL(new URL('file:///tmp/reader.html'), route, true);
    expect(file.search).toBe('');
    expect(readRoute(file, { offline: true })).toEqual(route);
  });
});

describe('incremental comparison', () => {
  it('keeps unchanged functions out of the initial list and offers the full context', () => {
    const counts = { added: 0, modified: 1, removed: 0, moved: 0, planned: 0 };
    const html = renderToStaticMarkup(
      <ModuleStructure
        zh
        readable={new Set()}
        tree={{
          id: 'ui',
          name: 'UI',
          counts,
          files: [],
          state: 'internal',
          children: [
            {
              id: 'ui/input',
              name: 'Input',
              counts,
              children: [],
              files: [
                {
                  path: 'ui/input/index.ts',
                  change: 'modified',
                  members: [
                    { name: 'original', line: 1, endLine: 4 },
                    { name: 'addedFn', change: 'added', line: 7, endLine: 8 }
                  ]
                }
              ]
            }
          ]
        }}
      />
    );
    expect(html).toContain('模块内变动');
    expect(html).toContain('addedFn');
    expect(html).not.toContain('original');
    expect(html).toContain('显示全部');
  });
});
