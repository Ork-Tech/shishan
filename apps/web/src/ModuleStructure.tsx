import { useState } from 'react';
import type { FileAnalysis } from '@shishan/protocol';
import {
  changeCount,
  fileCount,
  type Counts,
  type Member,
  type ModuleTree,
  type Section,
  type TreeFile
} from '@shishan/protocol/structure';

export type OpenCode = (path: string, line?: number, endLine?: number, version?: string) => void;
const labels = {
  added: ['新增', 'Added'],
  modified: ['修改', 'Edited'],
  removed: ['删除', 'Deleted'],
  moved: ['移动', 'Moved'],
  planned: ['计划', 'Planned'],
  ambiguous: ['同名待核对', 'Ambiguous']
};

function Delta({ change, zh }: { change: Member['change']; zh: boolean }) {
  return change ? (
    <span className={'item-delta ' + change}>{labels[change][zh ? 0 : 1]}</span>
  ) : null;
}

export function Summary({ counts, zh }: { counts: Counts; zh: boolean }) {
  return (
    <span className="tree-totals">
      {(Object.keys(counts) as (keyof Counts)[]).map((key) =>
        counts[key] ? (
          <span key={key} className={key}>
            {labels[key][zh ? 0 : 1]} {counts[key]}
          </span>
        ) : null
      )}
    </span>
  );
}

interface TreeProps {
  tree: ModuleTree;
  contentHashes?: Readonly<Record<string, string>>;
  files?: ReadonlyMap<string, Pick<FileAnalysis, 'contentHash'>>;
  zh: boolean;
  onRead?: OpenCode;
  readable: Set<string>;
}
function FileRow({
  file,
  contentHash,
  currentHash,
  changesOnly,
  root,
  zh,
  onRead
}: {
  file: TreeFile;
  contentHash?: string;
  currentHash?: string;
  changesOnly: boolean;
  root: string;
  zh: boolean;
  onRead?: OpenCode;
}) {
  const path = root === '.' ? file.path : file.path.slice(root.length + 1);
  // The outline owns its coordinates and hash. A newer index can only invalidate them.
  const stale = !!onRead && (!contentHash || contentHash !== currentHash);
  const version = {
    'data-path': file.path,
    'data-content-hash': contentHash,
    'data-index-content-hash': currentHash
  };
  const readFile = () => onRead?.(file.path, undefined, undefined, contentHash);
  const target = file.previous
    ? file.previous + ' → ' + file.path
    : file.movedTo
      ? file.path + ' → ' + file.movedTo
      : path;
  const members = changesOnly ? file.members?.filter((member) => member.change) : file.members;
  const body = (
    <>
      <span title={file.path}>{target}</span>
      <Delta change={file.change} zh={zh} />
    </>
  );
  if (!members?.length)
    return onRead ? (
      <button type="button" className="tree-path tree-file" {...version} onClick={readFile}>
        {body}
      </button>
    ) : (
      <div className="tree-path tree-file" {...version}>{body}</div>
    );
  return (
    <details
      className="tree-file"
      {...version}
      open={file.change === 'modified' && members.length <= 6 && members.some((m) => m.change)}
    >
      <summary>{body}</summary>
      <div className="tree-members">
        {onRead && (
          <button type="button" onClick={readFile}>
            {zh ? '打开文件' : 'Open file'}
          </button>
        )}
        {members.map(({ name, line, endLine, change }, i) => {
          const text = (
            <>
              <span>
                {name} <small>{stale ? (zh ? '已变更，请刷新' : 'Changed, refresh') : 'L' + line}</small>
              </span>
              <Delta change={change} zh={zh} />
            </>
          );
          return onRead && change !== 'removed' ? (
            <button
              key={contentHash + ':' + i}
              type="button"
              onClick={() => onRead(file.path, line, endLine, contentHash)}
            >
              {text}
            </button>
          ) : (
            <div key={i}>{text}</div>
          );
        })}
      </div>
    </details>
  );
}

function hasUnchanged(node: Section): boolean {
  return (
    node.children.some(hasUnchanged) ||
    node.files.some(
      (file) =>
        !file.change ||
        (file.change !== 'planned' && file.members?.some((member) => !member.change))
    )
  );
}

export function ModuleStructure({ tree, contentHashes, files, zh, onRead, readable }: TreeProps) {
  const [all, setAll] = useState(false);
  const changed = changeCount(tree.counts);
  const filter = !!changed && !all;
  const brief = changed <= 8;
  function group(node: Section) {
    const total = changeCount(node.counts);
    if (filter && !total) return null;
    return (
      <details key={node.id} className="tree-group" open={!!total && brief}>
        <summary>
          <span>{node.name === '.' ? (zh ? '直属文件' : 'Top-level files') : node.name}</span>
          {total ? <Summary counts={node.counts} zh={zh} /> : <small>{fileCount(node)}</small>}
        </summary>
        {node.children.map(group)}
        {node.files.map((file) =>
          filter && !file.change ? null : (
            <FileRow
              key={file.path}
              changesOnly={filter && tree.state !== 'planned'}
              root={tree.id}
              zh={zh}
              file={file}
              contentHash={contentHashes?.[file.path]}
              currentHash={files?.get(file.path)?.contentHash}
              onRead={
                readable.has(file.path) && !file.movedTo && file.change !== 'removed'
                  ? onRead
                  : undefined
              }
            />
          )
        )}
      </details>
    );
  }
  return (
    <section className="module-tree">
      <div className="tree-heading">
        <h3>
          {tree.state === 'internal'
            ? zh
              ? '模块内变动'
              : 'Internal changes'
            : tree.state === 'added'
              ? zh
                ? '新增模块'
                : 'New module'
              : tree.state === 'removed'
                ? zh
                  ? '删除模块'
                  : 'Removed module'
                : tree.state === 'planned'
                  ? zh
                    ? '计划涉及'
                    : 'Planned paths'
                  : zh
                    ? '子模块'
                    : 'Submodules'}
        </h3>
        {!!changed && hasUnchanged(tree) && (
          <button type="button" onClick={() => setAll(!all)}>
            {all ? (zh ? '只看变动' : 'Changes only') : zh ? '显示全部' : 'Show all'}
          </button>
        )}
      </div>
      {changed > 0 && (
        <div className="module-counts">
          <Summary counts={tree.counts} zh={zh} />
        </div>
      )}
      {tree.children.map(group)}
    </section>
  );
}
