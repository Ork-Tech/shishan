import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NarrativeNode } from '@shishan/protocol';
import { narrativeTitle, readingViewport } from './graph-reading.js';
import { GraphCard } from './GraphCard.js';
import { I18nProvider } from './i18n.js';

const node = (
  summary: string,
  fields: NarrativeNode['fields'] = {}
): NarrativeNode => ({
  id: 'sample.ts#read',
  localId: 'read',
  name: 'readResult',
  kind: 'function',
  summary,
  fields,
  source: {
    path: 'sample.ts',
    start: { line: 0, column: 0 },
    end: { line: 1, column: 0 }
  },
  annotationSource: {
    path: 'sample.ts',
    start: { line: 0, column: 0 },
    end: { line: 0, column: 0 }
  },
  children: [],
  details: [],
  edges: []
});

describe('title-first graph reading', () => {
  it('prefers the author’s existing label field', () => {
    expect(
      narrativeTitle(node('详细说明', { label: ['  读取分析结果  '] }))
    ).toBe('读取分析结果');
  });
  it('uses prose before internal source identifiers', () => {
    expect(
      narrativeTitle(node('读取保存的分析结果。没有文件时返回空结果。'))
    ).toBe('读取保存的分析结果');
    expect(
      narrativeTitle(
        node('Read the saved result. Return nothing when missing.')
      )
    ).toBe('Read the saved result.');
  });
  it('truncates long titles without breaking emoji, preserving the full summary', () => {
    const input = node('保存😀'.repeat(40));
    const label = narrativeTitle(input);
    expect(Array.from(label)).toHaveLength(27);
    expect(label.endsWith('…')).toBe(true);
    expect(label).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
    expect(input.summary).toBe('保存😀'.repeat(40));
  });
  it('falls back to the symbol only when prose is absent', () => {
    expect(narrativeTitle(node(''))).toBe('readResult');
  });
  it.each(['en', 'zh-CN'] as const)(
    'renders only the title by default in %s',
    (locale) => {
      const html = renderToStaticMarkup(
        <I18nProvider locale={locale}>
          <GraphCard
            title="保存代码"
            summary="完整解释应按需显示"
            kindLabel="入口"
            className="project-card"
            onInspect={() => {}}
          />
        </I18nProvider>
      );
      expect(html).toContain('保存代码');
      expect(html).toContain('<button');
      expect(html).toContain('aria-pressed="false"');
      expect(html).not.toContain('完整解释应按需显示');
      expect(html).not.toContain('入口');
    }
  );
  it('fits a small graph at readable scale', () => {
    const viewport = readingViewport(
      new Map([['entry', { x: 36, y: 36 }]]),
      'entry',
      276,
      104,
      600,
      500
    );
    expect(viewport.zoom).toBe(1);
    expect(viewport.x + 36).toBeGreaterThan(0);
    expect(viewport.y + 36 + 104).toBeLessThan(500);
  });
  it('starts a long graph at its entry instead of shrinking all the text', () => {
    const positions = new Map([
      ['entry', { x: 36, y: 36 }],
      ['last', { x: 3500, y: 36 }]
    ]);
    const viewport = readingViewport(
      positions,
      'entry',
      276,
      104,
      1024,
      600,
      'LR'
    );
    expect(viewport.zoom).toBe(1);
    expect(viewport.x + 36).toBe(32);
  });
  it('keeps a title card inside a narrow reading viewport', () => {
    const positions = new Map([
      ['entry', { x: 36, y: 36 }],
      ['last', { x: 36, y: 3500 }]
    ]);
    const viewport = readingViewport(positions, 'entry', 286, 104, 320, 600);
    expect(viewport.zoom).toBeGreaterThan(0.9);
    expect(viewport.x + 36 * viewport.zoom).toBeGreaterThanOrEqual(19);
    expect(viewport.x + 322 * viewport.zoom).toBeLessThanOrEqual(301);
  });
});
