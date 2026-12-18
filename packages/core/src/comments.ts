import type Parser from 'tree-sitter';
import type { CommentToken, SourceRange } from '@shishan/protocol';

function sourceRange(
  path: string,
  line: number,
  column: number,
  text: string
): SourceRange {
  return {
    path,
    start: { line, column },
    end: { line, column: column + text.length }
  };
}

function stripLineComment(line: string): {
  text: string;
  prefix: string;
  contentColumn: number;
} {
  const leading = /^\s*/.exec(line)?.[0].length ?? 0;
  const trimmed = line.slice(leading);
  if (trimmed.startsWith('//')) {
    const after = trimmed.slice(2);
    const padding = /^\s?/.exec(after)?.[0].length ?? 0;
    return {
      text: after.slice(padding),
      prefix: '//',
      contentColumn: leading + 2 + padding
    };
  }
  if (trimmed.startsWith('#')) {
    const after = trimmed.slice(1);
    const padding = /^\s?/.exec(after)?.[0].length ?? 0;
    return {
      text: after.slice(padding),
      prefix: '#',
      contentColumn: leading + 1 + padding
    };
  }

  let body = trimmed;
  if (body.startsWith('/*')) {
    body = body.slice(2);
  }
  if (body.endsWith('*/')) {
    body = body.slice(0, -2);
  }
  const star = /^\s*\*?\s?/.exec(body)?.[0].length ?? 0;
  return {
    text: body.slice(star),
    prefix: '/*',
    contentColumn: leading + star
  };
}

function collectCommentNodes(root: Parser.SyntaxNode): Parser.SyntaxNode[] {
  const comments: Parser.SyntaxNode[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    if (node.type === 'comment') {
      comments.push(node);
      continue;
    }
    for (let index = node.namedChildren.length - 1; index >= 0; index -= 1) {
      const child = node.namedChildren[index];
      if (child) {
        stack.push(child);
      }
    }
  }
  return comments.sort((left, right) => left.startIndex - right.startIndex);
}

// @shishan function locate-source-comments
// @summary 从语法树中提取注释文字和源码位置，供后续把说明绑定到紧随其后的代码。
// @input root 当前文件的语法树根节点。
// @output 按源码顺序排列的注释片段，位置使用 Node 解析器的 UTF-16 字符单位。
export function extractCommentTokens(
  root: Parser.SyntaxNode,
  path: string
): CommentToken[] {
  const tokens: CommentToken[] = [];

  for (const node of collectCommentNodes(root)) {
    const lines = node.text.split('\n');
    let offset = node.startIndex;
    for (let index = 0; index < lines.length; index += 1) {
      const lineWithReturn = lines[index] ?? '';
      const rawLine = lineWithReturn.replace(/\r$/, '');
      const stripped = stripLineComment(rawLine);
      const line = node.startPosition.row + index;
      const baseColumn = index === 0 ? node.startPosition.column : 0;
      const column = baseColumn + stripped.contentColumn;
      // The Node binding reports UTF-16 offsets, like JS string.slice, not
      // UTF-8 byte offsets. Counting bytes can skip the target after Chinese.
      tokens.push({
        key: path + ':' + node.startIndex + ':' + index,
        text: stripped.text,
        prefix: stripped.prefix,
        indent: node.startPosition.column,
        startOffset: offset,
        endOffset: offset + rawLine.length,
        range: sourceRange(path, line, column, stripped.text)
      });
      // Keep the CR in the offset advance so CRLF counts as two code units.
      offset += lineWithReturn.length + 1;
    }
  }

  return tokens;
}
