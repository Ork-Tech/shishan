import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';

// One space represents an empty context line inside a unified diff. Check the
// hunk lengths, so a space in a patch's preamble or after its last hunk fails.
function contextLines(file: string) {
  const lines = new Set<number>();
  if (!lstatSync(file).isFile()) return lines;
  const patch = readFileSync(file, 'utf8');
  // --numstat parses the patch without applying it.
  const parsed = spawnSync('git', ['apply', '--numstat', '-'], { input: patch });
  if (parsed.status !== 0 || !parsed.stdout.length) return lines;
  let before = 0;
  let after = 0;
  for (const [i, line] of patch.split('\n').entries()) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (header) {
      before = Number(header[1] ?? 1);
      after = Number(header[2] ?? 1);
    } else if (before || after) {
      if (line === ' ' && before && after) lines.add(i + 1);
      // Git also accepts a blank context line without its space prefix.
      const context = !line || line.startsWith(' ');
      if (context || line.startsWith('-')) before--;
      if (context || line.startsWith('+')) after--;
      if (before < 0 || after < 0) return new Set<number>();
    }
  }
  return lines;
}

export function checkWhitespace(base: string, untracked: string[], paths: string[]) {
  // A local Git preference must not silently remove CI's minimum whitespace check.
  const config = spawnSync('git', ['config', '--get', 'core.whitespace'], { encoding: 'utf8' });
  if (config.status !== 0 && config.status !== 1) throw config.error ?? Error(config.stderr);
  const flags = [config.stdout.trim(), 'trailing-space'].filter(Boolean).join(',');
  const attrs = execFileSync('git', ['check-attr', '-z', '--stdin', 'whitespace'], {
    input: paths.map((file) => file + '\0').join(''), encoding: 'utf8'
  }).split('\0');
  for (let i = 0; i + 2 < attrs.length; i += 3) {
    if (/^(unset)$|(?:^|,)-(?:trailing-space|blank-at-eol|blank-at-eof)(?:,|$)/.test(attrs[i + 2]!))
      throw Error('Git attributes disable whitespace checks for ' + attrs[i] + '. Review .gitattributes.');
  }
  const contexts = new Map<string, Set<number>>();
  function check(path?: string) {
    const diff = spawnSync('git', [
      '-c', 'core.quotePath=false', '-c', 'core.whitespace=' + flags, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--check',
      ...(path ? ['--no-index', '--', '/dev/null', path] : [base, '--'])
    ], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    if (diff.error) throw diff.error;
    if (diff.status === 0 || (path && diff.status === 1)) return;
    // Keep the existing review of untracked patch fragments. For tracked
    // research patches, require proof that every finding is inside a real hunk.
    const items = [...diff.stdout.matchAll(/^(.+\.(?:patch|diff)):(\d+): trailing whitespace\.\n\+ \n(?:\1:\2: new blank line at EOF\.\n)?/gm)];
    if (diff.status === (path ? 3 : 2) && !diff.stderr && items.length &&
        items.map((m) => m[0]).join('') === diff.stdout && items.every((m) => {
          const file = m[1]!;
          if (path && file !== path) return false;
          if (!file.startsWith('docs/research/')) return !!path && !m[0].includes('at EOF');
          if (!contexts.has(file)) contexts.set(file, contextLines(file));
          return contexts.get(file)!.has(Number(m[2]));
        })) {
      console.warn('REVIEW patch whitespace:', diff.stdout);
      return;
    }
    throw Error('Cannot verify whitespace: ' + (diff.stdout || diff.stderr || diff.status));
  }
  console.log('$ git diff --check', base, '--');
  check();
  for (const path of untracked) check(path);
}
