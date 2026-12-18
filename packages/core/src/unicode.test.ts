import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import Parser from 'tree-sitter';
import type { NarrativeNode, SupportedLanguage } from '@shishan/protocol';
import { extractCommentTokens } from './comments.js';
import { getLanguageDefinition } from './language.js';
import { ParserEngine } from './parser-engine.js';

const samples: [string, SupportedLanguage][] = [
  ['order.py', 'python'], ['order.cpp', 'cpp'], ['order.ts', 'typescript'],
  ['order.js', 'javascript'], ['widget.tsx', 'tsx'], ['widget.jsx', 'jsx']
];

function structure(node: NarrativeNode): object {
  return {
    localId: node.localId, name: node.name, kind: node.kind, source: node.source,
    children: node.children.map(structure),
    details: node.details.map(({ localId, source, coveredStatements }) => ({
      localId, source, coveredStatements
    }))
  };
}

describe('Unicode annotation and incremental source positions', () => {
  it.each(samples)('binds Chinese/emoji summaries in %s with LF and CRLF', async (name, language) => {
    const original = await readFile(fileURLToPath(new URL('../../../fixtures/polyglot/' + name, import.meta.url)), 'utf8');
    const expected = new ParserEngine().analyze(name, language, original).analysis;
    for (const newline of ['\n', '\r\n']) {
      const source = original.replace(/@summary[^\r\n]*/g, '@summary 为首次阅读项目的人说明这一步处理的对象、条件和结果 😀').replace(/\r?\n/g, newline);
      const actual = new ParserEngine().analyze(name, language, source).analysis;
      expect(actual.diagnostics.filter(item => item.severity !== 'info')).toEqual([]);
      expect(actual.functions.map(structure)).toEqual(expected.functions.map(structure));
    }
  });

  it('keeps multiline comment offsets in UTF-16 units, including CRLF', () => {
    const source = '/* 中文😀\r\n * 第二行\r\n */\r\nconst value = 1;';
    const parser = new Parser();
    parser.setLanguage(getLanguageDefinition('typescript').grammar);
    const tokens = extractCommentTokens(parser.parse(source).rootNode, 'comment.ts');
    expect(tokens.map(token => source.slice(token.startOffset, token.endOffset))).toEqual([
      '/* 中文😀', ' * 第二行', ' */'
    ]);
  });

  it.each(samples)('matches a fresh parse after repeated Unicode edits in %s', async (name, language) => {
    const original = await readFile(fileURLToPath(new URL('../../../fixtures/polyglot/' + name, import.meta.url)), 'utf8');
    const engine = new ParserEngine();
    engine.analyze(name, language, original);
    const chinese = original.replace(/@summary[^\r\n]*/g, '@summary 说明 中文😀 和后续行为');
    const revisions = [chinese, chinese.replaceAll('😀', '😁'), chinese.replaceAll('中文😀', '更长的中文🧭'), original, chinese.replace(/\r?\n/g, '\r\n')];
    for (const source of revisions) {
      const actual = engine.analyze(name, language, source);
      const fresh = new ParserEngine().analyze(name, language, source).analysis;
      expect(actual.incremental).toBe(true);
      expect({ ...actual.analysis, parseMode: 'full' }).toEqual(fresh);
    }
  });

  it('passes UTF-16 offsets to Tree.edit without splitting an emoji pair', () => {
    const parser = new Parser();
    parser.setLanguage(getLanguageDefinition('typescript').grammar);
    const edit = vi.spyOn(Object.getPrototypeOf(parser.parse('')), 'edit');
    try {
      const source = '// 前置中文\nexport const value = "中文😀";';
      const engine = new ParserEngine();
      engine.analyze('emoji.ts', 'typescript', source);
      engine.analyze('emoji.ts', 'typescript', source.replace('😀', '😁'));
      const start = source.indexOf('😀');
      const column = start - source.lastIndexOf('\n', start) - 1;
      expect(edit).toHaveBeenLastCalledWith({
        startIndex: start, oldEndIndex: start + 2, newEndIndex: start + 2,
        startPosition: { row: 1, column },
        oldEndPosition: { row: 1, column: column + 2 },
        newEndPosition: { row: 1, column: column + 2 }
      });
    } finally {
      edit.mockRestore();
    }
  });
});
