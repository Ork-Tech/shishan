import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, globSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Probe the mounted installation in the actual reader process. The lock alone
// does not prove that either ABI or npm workspace links still work.
type Entry = { version?: string; optional?: boolean; resolved?: string; integrity?: string; link?: boolean };
const lock = (file: string): Record<string, Entry> => JSON.parse(readFileSync(file, 'utf8')).packages;
const expected = lock('package-lock.json');
const installed = lock('node_modules/.package-lock.json');
for (const [path, entry] of Object.entries(expected)) {
  if (path.includes('node_modules/') && !entry.optional)
    assert(Object.hasOwn(installed, path), 'Missing required package ' + path);
}
for (const [path, entry] of Object.entries(installed)) {
  assert(Object.hasOwn(expected, path), 'Extra package ' + path);
  for (const key of ['version', 'resolved', 'integrity', 'link'] as const)
    assert.equal(entry[key], expected[path]![key], 'Stale installation at ' + path);
  if (!entry.link)
    assert.equal(JSON.parse(readFileSync(path + '/package.json', 'utf8')).version, entry.version, path);
}
const core = createRequire(resolve('packages/core/package.json'));
const Parser = core('tree-sitter');
for (const name of ['tree-sitter-typescript', 'tree-sitter-javascript', 'tree-sitter-python']) {
  const language = core(name);
  const parser = new Parser();
  parser.setLanguage(language.typescript ?? language);
  assert(!parser.parse('x = 1').rootNode.hasError, 'Invalid native grammar: ' + name);
}
for (const path of ['packages/core', 'packages/protocol', 'apps/web', 'apps/cli', 'apps/vscode']) {
  const { name } = JSON.parse(readFileSync(path + '/package.json', 'utf8'));
  assert.equal(realpathSync('node_modules/' + name), resolve(path));
}
const identity = (file: string) => {
  const { dev, ino, size, mtimeNs } = statSync(file, { bigint: true });
  return [dev, ino, size, mtimeNs].map(String);
};
const mounts = ['node_modules/vite/package.json', 'packages/core/node_modules/tree-sitter-python/package.json'];
for (const file of mounts) {
  assert.deepEqual(identity(file), identity(resolve(process.argv[2]!, file)));
  // A non-truncating open must fail, even for the owner.
  assert.throws(() => closeSync(openSync(file, constants.O_RDWR | constants.O_NOFOLLOW)), { code: 'EROFS' });
}
const hash = createHash('sha256');
for (const file of ['package-lock.json', 'node_modules/.package-lock.json', 'package.json', 'vitest.config.mts', 'apps/web/vite.config.ts',
  'tsconfig.base.json', 'scripts/tsconfig.json',
  ...globSync('{packages,apps}/*/{package,tsconfig}.json').sort()]) {
  hash.update(file).update(readFileSync(file));
}
let shell;
if (process.argv[3] === 'browser') {
  const { browsers } = JSON.parse(readFileSync('node_modules/playwright-core/browsers.json', 'utf8'));
  const { revision } = browsers.find((b: { name: string }) => b.name === 'chromium-headless-shell');
  const matches = globSync(resolve(process.env.PLAYWRIGHT_BROWSERS_PATH!,
    'chromium_headless_shell-' + revision, '*', 'chrome-headless-shell'));
  assert.equal(matches.length, 1, 'Missing Playwright Chromium headless shell');
  accessSync(matches[0]!, constants.X_OK);
  shell = { file: matches[0], identity: identity(matches[0]!) };
}
console.log(JSON.stringify({
  node: process.version, abi: process.versions.modules, platform: process.platform, arch: process.arch,
  npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(), inputs: hash.digest('hex'),
  packages: Object.keys(installed).length, readonly: mounts.map(identity),
  native: Object.keys(core.cache).filter((path) => path.endsWith('.node')).sort().map(identity),
  playwright: core('playwright/package.json').version,
  chromium: shell
}));
