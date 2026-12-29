import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

export const designIgnore = 'design/rive/.gitignore';
export const designSources = [
  'design/rive/analysis-status/rive.yaml',
  'design/rive/analysis-status/scene.rml'
];

// Only the editable pair is design-only. The nested ignore file controls Git discovery.
// Scan the current checkout too: a consumer may have landed before the review base.
export function inspectDesign(root: string, paths: string[]) {
  const inputs = [designIgnore, ...designSources];
  const hidden = execFileSync('git', [
    'ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...inputs
  ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (hidden.length)
    throw Error('Git ignores design inputs: ' + hidden.join(', ') + '. Review the ignore rules.');
  if (!inputs.some((file) => paths.includes(file))) return { consumers: [], unavailable: [] };

  const unavailable = designSources.filter((file) =>
    !lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile());
  // Text references are a conservative trigger, not a proof of Rive integration.
  const scope = [
    'apps', 'packages', 'src', 'scripts', 'tools', '.github', ':(top,glob)*', '*config.*',
    ':!scripts/design-inputs.mts', ':!scripts/*.test.*', ':!*.md'
  ];
  const scan = spawnSync('git', [
    'grep', '--threads=1', '--untracked', '--exclude-standard', '-I', '-l', '-z', '-i', '-E',
    String.raw`design/|/design["']|publicDir.*["']design["']|analysis-status|rive\.ya?ml|\.rml|\.riv\b|@rive-app|rive-(react|js)|["']rive["']|import\.meta\.glob[[:space:]]*\(`,
    '--', ...scope
  ], { cwd: root, encoding: 'utf8' });
  if (scan.error || (scan.status !== 0 && scan.status !== 1))
    throw scan.error ?? Error('Cannot check design consumers: ' + scan.stderr);
  const consumers = new Set(scan.stdout.split('\0').filter(Boolean));
  // git grep skips symbolic links. Flag them without opening their targets,
  // including links used to supply an entire Web public directory.
  const files = execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...scope
  ], { cwd: root, encoding: 'utf8' });
  for (const path of files.split('\0')) {
    if (path && lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink())
      consumers.add(path);
  }
  return { consumers: [...consumers].sort(), unavailable };
}
