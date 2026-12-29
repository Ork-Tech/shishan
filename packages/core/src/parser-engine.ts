import { createHash } from 'node:crypto';
import Parser from 'tree-sitter';
import type { FileAnalysis, SupportedLanguage } from '@shishan/protocol';
import { analyzeTree } from './analyzer.js';
import type { extractArchitecture } from './architecture.js';
import { getLanguageDefinition } from './language.js';

interface SourceVersion {
  language: SupportedLanguage;
  grammar: unknown;
  hash: string;
}

interface CacheEntry extends SourceVersion {
  content: string;
  tree: Parser.Tree;
  analysis: FileAnalysis;
}

interface ArchitectureEntry extends SourceVersion {
  extract: typeof extractArchitecture;
  facts: ReturnType<typeof extractArchitecture>;
  pendingTree?: Parser.Tree;
}

function matches(entry: SourceVersion | undefined, version: SourceVersion) {
  return entry?.language === version.language &&
    entry.grammar === version.grammar && entry.hash === version.hash;
}

const DEFAULT_TREE_SITTER_BUFFER_UNITS = 32 * 1024;

function parserBufferSize(content: string): number {
  // node-tree-sitter 0.21 chunks string input through a 32K UTF-16 callback
  // buffer. Its multi-chunk path can fail with `Invalid argument`, so keep
  // each supported source in one callback buffer.
  return Math.max(DEFAULT_TREE_SITTER_BUFFER_UNITS, content.length + 1);
}

export interface ParseResult {
  analysis: FileAnalysis;
  parsed: boolean;
  incremental: boolean;
}

function version(language: SupportedLanguage, content: string): SourceVersion {
  return {
    language,
    grammar: getLanguageDefinition(language).grammar,
    hash: createHash('sha256').update(content).digest('hex')
  };
}

function pointAt(text: string, characterOffset: number): Parser.Point {
  const prefix = text.slice(0, characterOffset);
  const lines = prefix.split('\n');
  return {
    row: lines.length - 1,
    column: (lines.at(-1) ?? '').length
  };
}

// @shishan function locate-text-change
// @summary 比较修改前后的源码，找出一个覆盖变化的字符范围，供解析器复用旧语法树。
// @input oldText 修改前的完整源码。
// @input newText 修改后的完整源码。
// @output UTF-16 单位的起止位置与行列；边界不拆开 emoji 等字符的代理项对。
function calculateEdit(oldText: string, newText: string): Parser.Edit {
  let prefix = 0;
  const shortest = Math.min(oldText.length, newText.length);
  while (prefix < shortest && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }
  if (
    prefix > 0 &&
    prefix < shortest &&
    oldText.charCodeAt(prefix - 1) >= 0xd800 &&
    oldText.charCodeAt(prefix - 1) <= 0xdbff
  ) {
    prefix -= 1;
  }

  let oldSuffix = oldText.length;
  let newSuffix = newText.length;
  while (
    oldSuffix > prefix &&
    newSuffix > prefix &&
    oldText[oldSuffix - 1] === newText[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }
  if (
    oldSuffix < oldText.length &&
    newSuffix < newText.length &&
    oldText.charCodeAt(oldSuffix) >= 0xdc00 &&
    oldText.charCodeAt(oldSuffix) <= 0xdfff
  ) {
    oldSuffix += 1;
    newSuffix += 1;
  }

  // Node Tree-sitter uses JS UTF-16 code units for both indices and columns.
  // Its native binding performs the byte conversion internally.
  return {
    startIndex: prefix,
    oldEndIndex: oldSuffix,
    newEndIndex: newSuffix,
    startPosition: pointAt(oldText, prefix),
    oldEndPosition: pointAt(oldText, oldSuffix),
    newEndPosition: pointAt(newText, newSuffix)
  };
}

export class ParserEngine {
  readonly #parsers = new Map<SupportedLanguage, Parser>();
  readonly #cache = new Map<string, CacheEntry>();
  #architecture = new Map<string, ArchitectureEntry>();

  #parser(language: SupportedLanguage): Parser {
    const existing = this.#parsers.get(language);
    if (existing && existing.getLanguage() === getLanguageDefinition(language).grammar) {
      return existing;
    }
    const parser = new Parser();
    parser.setLanguage(getLanguageDefinition(language).grammar);
    this.#parsers.set(language, parser);
    return parser;
  }

  // Only the last bounded workspace scan is retained. Grammar and extractor
  // identity serve as in-process versions. Historical scans have no cache.
  architectureReader(extract: typeof extractArchitecture, retain: boolean) {
    const previous = this.#architecture;
    const next = new Map<string, ArchitectureEntry>();
    this.#architecture = next;
    return (path: string, language: SupportedLanguage, text: string) => {
      const source = version(language, text);
      let entry = previous.get(path);
      if (entry?.extract !== extract || !matches(entry, source)) {
        const indexed = this.#cache.get(path);
        const tree = indexed && matches(indexed, source) ? indexed.tree : undefined;
        const parsed = tree ?? this.#parser(language).parse(text, undefined, {
          bufferSize: parserBufferSize(text)
        });
        entry = {
          ...source, extract, facts: extract(parsed, language),
          // The directory request may precede the watcher. Preserve its tree,
          // but never publish a new analysis or consume the pending change here.
          pendingTree: tree ? undefined : parsed
        };
      }
      if (retain) next.set(path, entry);
      return { hash: entry.hash, facts: entry.facts };
    };
  }

  analyze(
    path: string,
    language: SupportedLanguage,
    content: string
  ): ParseResult {
    const source = version(language, content);
    const previous = this.#cache.get(path);
    if (previous && matches(previous, source)) {
      return {
        analysis: previous.analysis,
        parsed: false,
        incremental: false
      };
    }

    const parser = this.#parser(language);
    const graph = this.#architecture.get(path);
    const pending = graph && matches(graph, source) ? graph.pendingTree : undefined;
    let incremental = !pending && previous?.language === language && previous.grammar === source.grammar;
    let tree: Parser.Tree;
    const options = { bufferSize: parserBufferSize(content) };
    if (pending) {
      tree = pending;
    } else if (incremental && previous) {
      // Editing a Tree-sitter tree mutates it. Never reuse the old key on failure.
      this.#cache.delete(path);
      try {
        previous.tree.edit(calculateEdit(previous.content, content));
        tree = parser.parse(content, previous.tree, options);
      } catch {
        tree = parser.parse(content, undefined, options);
        incremental = false;
      }
    } else {
      tree = parser.parse(content, undefined, options);
    }

    const analysis = analyzeTree({
      path,
      language,
      content,
      tree,
      parseMode: incremental ? 'incremental' : 'full'
    });
    this.#cache.set(path, {
      ...source,
      content,
      tree,
      analysis
    });
    if (graph && pending) graph.pendingTree = undefined;
    return {
      analysis,
      parsed: true,
      incremental
    };
  }

  remove(path: string): void {
    this.#cache.delete(path);
    this.#architecture.delete(path);
  }

  content(path: string) {
    return this.#cache.get(path)?.content;
  }

  has(path: string): boolean {
    return this.#cache.has(path);
  }
}
