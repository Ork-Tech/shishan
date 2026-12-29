"""Outer, local ShiShan verification. Only this process can retire its own export."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from round_env import Sandbox, directory
from round_git import capture, export_visible, restore, verify_export, verify_tree
from round_space import Scratch, allocated, fingerprint, inventory, usage, write


def read(path):
    return json.loads(path.read_bytes())


def require(ok, message):
    if not ok:
        raise ValueError(message)


def selection(output):
    return json.JSONDecoder().raw_decode(output)[0]


def plan(repo, flags, cwd=None):
    return selection(subprocess.check_output(
        ['node', repo / 'scripts/verify.mts', '--plan', *flags], cwd=cwd or repo,
        env={**os.environ, 'NODE_DISABLE_COMPILE_CACHE': '1', 'GIT_OPTIONAL_LOCKS': '0'}, text=True))


def space(repo):
    names = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others',
                                     '--exclude-standard'], cwd=repo).split(b'\0')
    source = sum((repo / os.fsdecode(name)).lstat().st_size for name in set(names)
                 if name and (repo / os.fsdecode(name)).exists())
    for folder in (repo, repo / 'apps/web'):
        for path in [folder / '.npmrc', folder / '.env', *folder.glob('.env.*')]:
            require(not path.exists() or path.name == '.env.example',
                    f'Local configuration needs review before export: {path}')
    for name in ['.shishanrc.json', '.shishan/project.json', '.shishan/architecture.json',
                 'package-lock.json', 'vitest.config.mts']:
        require(not (repo / name).exists() or name.encode() in names, f'Hidden verification input: {name}')
    return {'sourceBytes': source, 'estimatedPeak': source * 3 + 128 * 1024**2,
            'free': shutil.disk_usage(tempfile.gettempdir()).free}


def replay(repo, record):
    # Restore the index and local history once in anonymous memory, independent
    # of the tested export. Never execute scripts from an archived checkout.
    target = next(p for p in map(Path, ('/mnt', '/media'))
                  if p.is_dir() and not repo.is_relative_to(p) and not record.is_relative_to(p))
    flags = read(record / 'register.json')['flags']
    require(flags in (['--base', read(record / 'plan.json')['base']],
                      ['--base', read(record / 'plan.json')['base'], '--full']), 'Unexpected replay options')
    executable = Path(__file__).resolve()
    code = ('import sys;sys.path.insert(0, sys.argv[1]);from verify_round import *;'
            'p,r,d=map(Path,sys.argv[2:]);print(json.dumps(dict('
            'source=restore(p,r/"delta",d),selection=plan(p,read(r/"register.json")["flags"],d))))')
    output = subprocess.check_output([
        'bwrap', '--die-with-parent', '--unshare-net', '--unshare-pid', '--ro-bind', '/', '/',
        '--dev', '/dev', '--proc', '/proc', '--tmpfs', target, '--chdir', target, '--',
        sys.executable, '-IB', '-c', code, executable.parent, repo, record, target
    ], text=True, env={'PATH': os.environ['PATH'], 'HOME': str(target), 'TMPDIR': str(target),
                       'LANG': 'C.UTF-8', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull})
    result = json.loads(output)
    require(result['source'] == read(record / 'source.json'), 'Git restoration differs')
    require(result['selection'] == read(record / 'plan.json'), 'Fresh selection differs')
    return result['source']


def verify_receipts(receipts, expected):
    result = read(receipts / 'verified.json')
    require(result['candidate'] == expected['id'] and result['base'] == expected['base']
            and result['head'] == expected['head'], 'Receipt belongs to another candidate')
    for key in ('mode', 'tests', 'browser', 'benchmark', 'rules', 'unknown', 'docs', 'design'):
        require(expected[key] == result['plan'][key], 'Selection changed: ' + key)
    for key, request in [('reading', 'browser'), ('architecture', 'benchmark')]:
        require(bool(result.get(key)) == expected[request], 'Missing or unexpected ' + key)
    if expected['tests']:
        tests = read(receipts / 'tests.json')
        require(tests['success'] and tests['candidate'] == expected['id'] and
                sorted(tests['required']) == sorted(expected['tests']) and
                tests['exitCode'] == tests['failed'] == tests['skipped'] == 0 and
                {case['path'] for case in tests['cases']} == set(expected['tests']) and
                tests['passed'] == tests['total'] == len(tests['cases']) > 0 and
                all(case['status'] == 'passed' for case in tests['cases']) and
                not tests['errors'] and not tests['missing'], 'Incomplete test receipts')
    return {'tested': len(expected['tests']), 'passed': tests['passed'] if expected['tests'] else 0,
            'browser': expected['browser'],
            'benchmarks': expected['benchmark'], 'mode': expected['mode']}


def execute(repo, selected, flags, estimate, keep):
    run = Path(tempfile.mkdtemp(prefix='shishan-round-')).resolve()
    print('Round evidence:', run, flush=True)
    registration = dict(project=str(repo), run=run.name, creator=os.getpid(),
          root='work', purpose='one read-only source export, private builds and temporary caches',
          candidate=selected['id'], head=selected['head'], flags=flags, space=estimate,
          outputs=['delta', 'receipts', 'verify.log', 'preview.json', 'finish.json'], state='registered')
    write(run / 'register.json', registration)
    write(run / 'plan.json', selected)
    scratch = Scratch(repo, run)
    archive, receipts = run / 'delta', run / 'receipts'
    try:
        with scratch.borrow() as work:
            archive.mkdir()
            receipts.mkdir()
            source = capture(repo, archive, repo)
            write(run / 'source.json', source)
            inputs = fingerprint(archive)
            exported = work / 'source'
            exported.mkdir()
            export_visible(repo, archive, exported)
            sandbox = Sandbox(repo, work, receipts)
            tools = sandbox.probe(selected['browser'])
            write(run / 'tools.json', tools)
            actual = selection(sandbox.run('node', 'scripts/verify.mts', *flags, '--plan',
                                           stdout=subprocess.PIPE).stdout)
            require(actual == selected, 'The exported candidate does not reproduce the original plan')
            with (run / 'verify.log').open('x') as log:
                sandbox.run('npm', 'run', 'verify', '--', *flags, '--expect', selected['id'], '--receipt', receipts,
                            stdout=log, stderr=subprocess.STDOUT)
            summary = verify_receipts(receipts, selected)
            outputs = fingerprint(receipts)
            require(replay(repo, run) == source, 'Unverified restoration')
            require(sandbox.probe(selected['browser']) == tools, 'Installation changed')
            write(run / 'replay.json', dict(candidate=selected['id'], verified=True, **summary))
        before = scratch.plan()
        sandbox.check_outputs()
        evidence, hashes = inventory(run)
        protected = allocated(evidence)
        purposes = {'source': 'verified Git export', 'generated': 'private build and cache',
                    'view': 'unmounted namespace'}
        parts = [dict(path='work/' + key, purpose=purpose, allocated=allocated({
            name: item for name, item in scratch.preview.items() if name.startswith(key + '/')
        })) for key, purpose in purposes.items()]
        write(run / 'preview.json', dict(path='work', allocated=before, candidate=selected['id'],
              identity=scratch.root, consumers='sandbox exited, exclusive lease required', items=parts, protectedAllocated=protected,
              sha256=hashes, eligible=0 if keep else before, recovery=source,
              decision='keep' if keep else 'conditional on locked recheck'))
        preview = (run / 'preview.json').read_bytes()
        def proof():
            require(sandbox.probe(selected['browser']) == tools, 'Dependencies no longer available')
            require(read(run / 'register.json') == registration and read(run / 'plan.json') == selected
                    and read(run / 'tools.json') == tools and read(run / 'source.json') == source,
                    'Round inputs changed')
            require(inputs == fingerprint(archive) and outputs == fingerprint(receipts),
                    'Archive or receipts changed after verification')
            require(inventory(run)[0] == evidence and (run / 'preview.json').read_bytes() == preview,
                    'Retention plan or evidence changed')
            verify_tree(repo, archive, durable=repo)
            verify_export(exported, archive)
            require(plan(repo, flags) == selected, 'Candidate changed during verification')
        if keep:
            proof()
        free = shutil.disk_usage(run).free
        removed = 0 if keep else scratch.finish(proof)
        finish = dict(state='kept' if keep else 'closed', candidate=selected['id'], **summary,
                      allocated=before, removedAllocated=removed, dependencyCopies=0,
                      freeSpaceDelta=shutil.disk_usage(run).free - free,
                      remainingWork=scratch.path.exists(), evidenceAllocated=protected,
                      items=[dict(**part, result='kept' if keep else 'removed') for part in parts])
        require(inputs == fingerprint(archive) and outputs == fingerprint(receipts),
                'Retained evidence changed')
        require(inventory(run)[0] == evidence, 'Retained evidence differs')
        write(run / 'finish.json', finish)
        print(json.dumps(finish))
    except BaseException as error:
        try:
            remaining = usage(run)
        except (ValueError, OSError):
            remaining = None
        if isinstance(error, subprocess.CalledProcessError):
            message = f'Verification subprocess exited {error.returncode}'
            if error.stderr:
                message += ': ' + str(error.stderr)[:2400]
        else:
            message = str(error)
        write(run / 'failure.json', dict(state='protected', candidate=selected['id'], error=message,
              remainingWork=scratch.path.exists(), allocated=remaining, log='verify.log' if (run / 'verify.log').is_file() else None,
              firstFailure='receipts/first-failure.json' if (receipts / 'first-failure.json').is_file() else None))
        raise RuntimeError(message + ' (retained at ' + str(run) + ')') from None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='HEAD')
    parser.add_argument('--full', action='store_true')
    parser.add_argument('--expect')
    parser.add_argument('--plan', action='store_true')
    parser.add_argument('--keep', action='store_true')
    parser.add_argument('--replay', type=Path)
    args = parser.parse_args()
    repo = directory(Path.cwd())
    require(repo == Path(__file__).resolve().parents[1], 'Run from the ShiShan root')
    if args.replay:
        record = directory(args.replay.absolute())
        require(read(record / 'preview.json')['sha256'] == inventory(record)[1], 'Damaged round evidence')
        verify_receipts(record / 'receipts', read(record / 'plan.json'))
        print(json.dumps(replay(repo, record)))
        return
    flags = ['--base', args.base] + (['--full'] if args.full else [])
    selected = plan(repo, flags)
    require(not args.expect or selected['id'] == args.expect, 'Stale candidate')
    temporary = directory(Path(tempfile.gettempdir()))
    if os.environ.get('TMPDIR'):
        require(temporary == Path(os.environ['TMPDIR']).resolve(), 'Requested TMPDIR is unavailable')
    require(not temporary.is_relative_to(repo), 'Choose a private TMPDIR outside the project')
    estimate = space(repo)
    if args.plan or selected['mode'] == 'none':
        print(json.dumps(dict(plan=selected, space=estimate, executed=False), ensure_ascii=False))
        return
    require(shutil.which('bwrap'), 'Missing bubblewrap. Use npm run verify for ordinary checks.')
    require(estimate['free'] >= estimate['estimatedPeak'], 'Insufficient space for isolated verification')
    flags[1] = selected['base']
    execute(repo, selected, flags, estimate, args.keep)


if __name__ == '__main__':
    main()
