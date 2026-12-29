"""One writer per round. No command accepts an existing directory for deletion."""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat

DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def write(path, value):
    with path.open('x', encoding='utf8') as stream:
        json.dump(value, stream, ensure_ascii=False, sort_keys=True)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())


def _mount(fd):
    return next(line for line in Path(f'/proc/self/fdinfo/{fd}').read_text().splitlines()
                if line.startswith('mnt_id:'))


def _identity(fd):
    info = os.fstat(fd)
    if info.st_uid != os.getuid():
        raise ValueError('Unexpected owner')
    return info.st_dev, info.st_ino, _mount(fd)


@contextmanager
def _directory(parent, name, expected=None):
    fd = os.open(name, DIRECTORY, dir_fd=parent)
    try:
        token = _identity(fd)
        if (parent is not None and token[2] != _mount(parent)) or (expected and token != expected):
            raise ValueError('Mount or directory replaced: ' + name)
        yield fd
    finally:
        os.close(fd)


def _file(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
                _mount(fd) != _mount(parent)):
            raise ValueError('Non-private or mounted file: ' + name)
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        return (_identity(fd), info.st_mode, info.st_size, info.st_ctime_ns, digest, info.st_blocks * 512)


def _walk(fd, prefix='', remove=None):
    # Open every component relative to its already checked parent. No path from
    # a receipt, an old plan or user input is ever passed to unlink/rmdir.
    items = {prefix: (_identity(fd), os.fstat(fd).st_blocks * 512)}
    for name in sorted(os.listdir(fd)):
        path = prefix + name
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if name == '.git' or (name == 'HEAD' and 'objects' in os.listdir(fd)):
            raise ValueError('Never retire Git metadata: ' + path)
        if stat.S_ISDIR(info.st_mode):
            with _directory(fd, name, remove[path + '/'][0] if remove else None) as child:
                items.update(_walk(child, path + '/', remove))
            if remove:
                os.rmdir(name, dir_fd=fd)
        elif stat.S_ISREG(info.st_mode):
            items[path] = _file(fd, name)
            if remove:
                if items[path] != remove[path]:
                    raise ValueError('Modified during close: ' + path)
                os.unlink(name, dir_fd=fd)
        else:
            raise ValueError('Link or special file retained: ' + path)
    return items


def fingerprint(path):
    with _directory(None, str(path)) as fd:
        return _walk(fd)


def allocated(items):
    # Multi-link files and bind mounts cannot enter a removal plan.
    return sum(item[-1] for item in items.values())


class Scratch:
    """Authority exists only in the process that created this private root."""

    def __init__(self, project, run):
        self.project = project
        self.run = run
        self.path = run / 'work'
        self.closed = False
        self.preview = None
        with _directory(None, str(run)) as parent:
            self.owner = _identity(parent)
            os.mkdir('work', 0o700, dir_fd=parent)
            with _directory(parent, 'work') as fd:
                self.root = _identity(fd)

    @contextmanager
    def borrow(self):
        # Other consumers must hold a shared flock on this same directory.
        with _directory(None, str(self.run), self.owner) as parent:
            fcntl.flock(parent, fcntl.LOCK_SH | fcntl.LOCK_NB)
            if self.closed:
                raise ValueError('Round has ended')
            yield self.path

    def plan(self):
        with _directory(None, str(self.run), self.owner) as parent:
            with _directory(parent, 'work', self.root) as fd:
                self.preview = _walk(fd)
        return allocated(self.preview)

    def finish(self, proof):
        if self.closed:
            return 0
        if not self.preview:
            raise ValueError('No verified preview')
        with _directory(None, str(self.project)) as project, _directory(None, str(self.run), self.owner) as parent:
            for lock in (project, parent):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with _directory(parent, 'work', self.root) as fd:
                if _walk(fd) != self.preview:
                    raise ValueError("Round changed before recheck")
                proof()
                if _walk(fd) != self.preview:
                    raise ValueError('Round changed after preview')
                _walk(fd, remove=self.preview)
            os.rmdir('work', dir_fd=parent)
            self.closed = True
            return allocated(self.preview)


def usage(root):
    """Measure failed runs too, without following links or counting an inode twice."""
    seen = set()

    def visit(parent):
        info = os.fstat(parent)
        total = info.st_blocks * 512
        for name in os.listdir(parent):
            item = os.stat(name, dir_fd=parent, follow_symlinks=False)
            key = item.st_dev, item.st_ino
            if key in seen:
                continue
            seen.add(key)
            if stat.S_ISDIR(item.st_mode):
                with _directory(parent, name) as child:
                    total += visit(child)
            else:
                total += item.st_blocks * 512
        return total

    with _directory(None, str(root)) as fd:
        return visit(fd)


def inventory(run):
    # Portable hashes for replay and local identities for the locked recheck.
    items = {}
    with _directory(None, str(run)) as parent:
        for name in sorted(os.listdir(parent)):
            if name in ('work', 'preview.json', 'finish.json'):
                continue
            if name in ('delta', 'receipts'):
                with _directory(parent, name) as fd:
                    items.update(_walk(fd, name + '/'))
            else:
                items[name] = _file(parent, name)
    hashes = {name: item[-2] for name, item in items.items() if not name.endswith('/')}
    return items, hashes
