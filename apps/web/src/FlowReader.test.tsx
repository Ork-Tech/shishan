import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectNarrativeFlow } from '@shishan/protocol';
import { FlowReader, linearSteps } from './FlowReader.js';
import { I18nProvider } from './i18n.js';
import { ProjectNodeInspector } from './ProjectNodeInspector.js';

function makeFlow(edges: [string, string][]): ProjectNarrativeFlow {
  return {
    id: 'flow',
    title: '更新页面',
    summary: '刷新页面',
    nodes: ['finish', 'save', 'update'].map((id) => ({
      id,
      kind: 'process',
      label: id,
      summary: id + ' summary'
    })),
    edges: edges.map(([source, target], i) => ({
      id: 'edge-' + i,
      kind: 'next',
      source,
      target
    }))
  };
}

describe('inline project reader', () => {
  const chain = makeFlow([
    ['save', 'update'],
    ['update', 'finish']
  ]);
  it('follows edges even when the manifest lists nodes out of order', () => {
    expect(linearSteps(chain)?.map((node) => node.id)).toEqual(['save', 'update', 'finish']);
    expect(chain.nodes[0]?.id).toBe('finish');
  });

  it('leaves branches and merges in the graph', () => {
    expect(
      linearSteps(
        makeFlow([
          ['save', 'update'],
          ['save', 'finish']
        ])
      )
    ).toBeUndefined();
    expect(
      linearSteps(
        makeFlow([
          ['save', 'finish'],
          ['update', 'finish']
        ])
      )
    ).toBeUndefined();
  });

  it('preserves disconnected paths and cycles, including an isolated loop', () => {
    expect(linearSteps(makeFlow([['save', 'update']]))).toBeUndefined();
    expect(
      linearSteps(
        makeFlow([
          ['save', 'update'],
          ['update', 'save']
        ])
      )
    ).toBeUndefined();
    expect(
      linearSteps(
        makeFlow([
          ['save', 'update'],
          ['finish', 'finish']
        ])
      )
    ).toBeUndefined();
  });

  it('renders details only for the selected step', () => {
    const html = renderToStaticMarkup(
      <FlowReader
        steps={linearSteps(chain)!}
        selected="update"
        onChange={() => {}}
        renderExtra={(node) => <code>{node.id}</code>}
      />
    );
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html).toContain('<code>update</code>');
    expect(html).not.toContain('<code>save</code>');
  });

  it.each(['en', 'zh-CN'] as const)(
    'offers the next step without empty tabs or actions in %s',
    (locale) => {
      const html = renderToStaticMarkup(
        <I18nProvider locale={locale}>
          <ProjectNodeInspector
            flow={chain}
            node={chain.nodes[1]!}
            onNavigate={() => {}}
            onOpenFunction={() => {}}
            onSelectSource={() => {}}
            onClose={() => {}}
          />
        </I18nProvider>
      );
      expect(html).toContain('>update</button>');
      expect(html).not.toContain('role="tab"');
      expect(html).not.toContain('<footer');
    }
  );
});
