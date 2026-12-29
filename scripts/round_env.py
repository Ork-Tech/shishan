"""Run the actual checkout's tools with immutable source and installation mounts."""
import json
import os
from pathlib import Path
import subprocess

PACKAGES = ('apps/cli', 'apps/web', 'apps/vscode', 'packages/core', 'packages/protocol')
CACHES = ('.vite', '.vite-temp', '.cache')


def directory(path):
    if path.resolve(strict=True) != path or not path.is_dir():
        raise ValueError(f'Expected a plain directory: {path}')
    return path


def environment(scratch):
    browsers = Path(os.environ.get('PLAYWRIGHT_BROWSERS_PATH',
                    Path(os.environ.get('XDG_CACHE_HOME', Path.home() / '.cache')) / 'ms-playwright'))
    return dict(PATH=os.environ['PATH'], LANG='C.UTF-8', HOME=str(scratch / 'home'),
                TMPDIR=str(scratch / 'tmp'), XDG_CACHE_HOME=str(scratch / 'xdg'),
                XDG_CONFIG_HOME=str(scratch / 'config'), PLAYWRIGHT_BROWSERS_PATH=str(browsers),
                GIT_ALLOW_PROTOCOL='file', GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0',
                GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, PYTHONDONTWRITEBYTECODE='1',
                NODE_DISABLE_COMPILE_CACHE='1', npm_config_offline='true', npm_config_logs_max='0',
                npm_config_cache=str(scratch / 'npm'), npm_config_update_notifier='false',
                GOMAXPROCS='2', RAYON_NUM_THREADS='2')


class Sandbox:
    def __init__(self, repo, work, receipts):
        self.repo = repo
        self.src, self.view = work / 'source', work / 'view'
        scratch = work / 'generated'
        self.env = environment(scratch)
        # npm prepends the launching checkout's .bin paths. Inside the view npm
        # must resolve workspaces and scripts relative to the exported source.
        self.env['PATH'] = os.pathsep.join(p for p in self.env['PATH'].split(os.pathsep)
                                           if Path(p).is_absolute() and not Path(p).is_relative_to(repo))
        self.view.mkdir()
        self.private = ('tmp', 'home', 'xdg', 'config', 'npm', *CACHES, *PACKAGES)
        for name in self.private:
            (scratch / name).mkdir(parents=True)
        # The namespace assembles a view. No .git, node_modules, workspace
        # links or dependency hardlinks are created on the export's filesystem.
        args = ['bwrap', '--die-with-parent', '--unshare-pid', '--unshare-net', '--new-session',
                '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
                '--bind', scratch, scratch, '--bind', receipts, receipts, '--tmpfs', self.view,
                '--ro-bind', directory(repo / '.git'), self.view / '.git']
        def mount(folder):
            for child in sorted(folder.iterdir()):
                relative = child.relative_to(self.src)
                if str(relative) in ('apps', 'packages', *PACKAGES):
                    mount(child)
                else:
                    args.extend(['--ro-bind', child, self.view / relative])
        mount(self.src)
        for dep in ('node_modules', 'packages/core/node_modules'):
            args.extend(['--ro-bind', directory(repo / dep), self.view / dep])
        for name in CACHES:
            directory(repo / 'node_modules' / name)
            args.extend(['--bind', scratch / name, self.view / 'node_modules' / name])
        for name in PACKAGES:
            args.extend(['--bind', scratch / name, self.view / name / 'dist'])
        self.args = [*args, '--chdir', self.view, '--']

    def run(self, *args, **options):
        return subprocess.run([*self.args, *args], env=self.env, text=True, check=True, **options)

    def check_outputs(self):
        generated = self.view.parent / 'generated'
        expected = {name.split('/')[0] for name in self.private}
        if ({p.name for p in self.view.parent.iterdir()} != {'view', 'source', 'generated'}
                or {p.name for p in generated.iterdir()} != expected
                or any(self.view.iterdir()) or any((generated / 'tmp').iterdir())):
            raise ValueError('Unexpected work item or unfinished fixture')

    def probe(self, browser):
        return json.loads(self.run('node', 'scripts/round-probe.mts', self.repo, 'browser' if browser else 'node',
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout)
