"""Capture a Git checkout as a retained commit, optional bundle and unique changed blobs."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _git(root, *args, data=None):
    env = dict(PATH=os.environ["PATH"], LC_ALL="C", GIT_CONFIG_NOSYSTEM="1",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL="", GIT_NO_LAZY_FETCH="1",
               GIT_NO_REPLACE_OBJECTS="1", GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0")
    cmd = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
           "-c", "gc.auto=0", *args]
    result = subprocess.run(cmd, cwd=root, env=env, input=data, capture_output=True)
    _require(not result.returncode, f"git {args[0]} failed: {result.stderr.decode(errors='replace')}")
    return result.stdout


def _lines(root, *args):
    return _git(root, *args).decode().splitlines()


def _directory(path):
    path = path.absolute()
    _require(path.resolve(strict=True) == path and path.is_dir(), f"Unsafe directory: {path}")
    return path


def _empty(path, *outside):
    path = _directory(path)
    _require(not any(path.iterdir()) and not any(path.is_relative_to(p) for p in outside),
             f"Expected a separate empty directory: {path}")
    return path


def _repo(path):
    path = _directory(path)
    db = _directory(path / ".git")
    _require(not any(p.is_symlink() for p in db.rglob("*")), "Linked Git metadata")
    for name in ("shallow", "objects/info/alternates", "objects/info/http-alternates",
                 "info/grafts", "worktrees", "commondir", "index.lock", "lfs"):
        _require(not (db / name).exists(), f"Unsupported Git state: {name}")
    _require(not list((db / "objects/pack").glob("*.promisor")), "Partial Git history")
    _require(_lines(path, "rev-parse", "--show-toplevel", "--show-object-format") == [str(path), "sha1"],
             "Expected a self-contained SHA-1 checkout")
    _require(not _git(path, "for-each-ref", "refs/replace"), "Replacement objects")
    return path


def _path(name):
    _require(isinstance(name, str) and "\\" not in name and "\0" not in name and
             not any(p.lower() in ("", ".", "..", ".git", "node_modules") for p in name.split("/")),
             f"Unsafe or unsupported source path: {name!r}")
    return name


def _regular(path):
    info = path.lstat()
    _require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o7000,
             f"Not an independent regular file: {path}")
    return stat.S_IMODE(info.st_mode)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _oid(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def _entries(root, index=False):
    listing = (_git(root, "ls-files", "--stage", "-z") if index else
               _git(root, "ls-tree", "-rz", "--full-tree", "HEAD"))
    entries = {}
    for row in listing.decode().split("\0")[:-1]:
        fields, name = row.split("\t", 1)
        mode, a, b = fields.split()
        _require(mode in ("100644", "100755") and (b == "0" if index else a == "blob"),
                 f"Unsupported Git mode, submodule or merge conflict: {name}")
        entries[_path(name)] = [mode, a if index else b]
    if index:
        # ls-files --stage alone loses intent-to-add and other special index flags.
        flags = re.findall(rb"\tflags: ([0-9a-f]+)\n", _git(root, "ls-files", "--debug"))
        _require(flags == [b"0"] * len(entries), "Unsupported index flags")
    return entries


def _state(root, blobs=None):
    head = _git(root, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    branch = _git(root, "rev-parse", "--symbolic-full-name", "HEAD").decode().strip()
    index = _entries(root, True)
    untracked = sorted(_path(p) for p in _git(
        root, "ls-files", "-z", "--others", "--exclude-standard").decode().split("\0")[:-1])
    known = {oid for _, oid in _entries(root).values()}
    files = {}

    def keep(oid, data):
        if blobs is not None and oid not in known:
            _require(_oid(data) == oid, "Unexpected blob contents")
            (blobs / oid).write_bytes(data)
            known.add(oid)

    for name in sorted(set(index).union(untracked)):
        file = root / name
        _require(file.resolve() == file, f"Linked source path: {name}")
        if not file.exists() or file.is_dir():
            _require(name in index, f"Missing untracked file: {name}")
            continue  # An unstaged deletion can also be replaced by a directory.
        mode = _regular(file)
        data = file.read_bytes()
        _require(not data.startswith(b"version https://git-lfs.github.com/spec/v1"), "LFS input")
        oid = _oid(data)
        files[name] = [mode, oid, _sha(data)]
        keep(oid, data)
    if blobs is not None:
        for _, oid in index.values():
            if oid not in known:
                keep(oid, _git(root, "cat-file", "blob", oid))
    return dict(head=head, branch=branch, index=index, untracked=untracked, files=files)


def _refs(repo, commit):
    return _lines(repo, "for-each-ref", "--contains=" + commit,
                  "--format=%(refname)", "refs/heads", "refs/tags")


def _summary(m, digest):
    return dict(head=m["head"], base=m["base"], ref=m["ref"], branch=m["branch"],
                files=len(m["files"]), index=len(m["index"]), untracked=len(m["untracked"]),
                manifestSha256=digest, bundleBytes=m["bundleBytes"], extraCommits=len(m["extra"]))


def _read(archive):
    archive = _directory(archive)
    _regular(archive / "manifest.json")
    _regular(archive / "manifest.sha256")
    raw = (archive / "manifest.json").read_bytes()
    digest = _sha(raw)
    _require(digest == (archive / "manifest.sha256").read_text().strip(), "Manifest changed")
    m = json.loads(raw)
    _require(m["version"] == 1, "Unsupported archive version")
    for oid in (m["head"], m["base"], *m["extra"], *m["objects"]):
        _require(re.fullmatch("[a-f0-9]{40}", oid), "Invalid object ID")
    for name, (mode, oid) in m["index"].items():
        _path(name)
        _require(mode in ("100644", "100755") and re.fullmatch("[a-f0-9]{40}", oid), "Invalid index")
    for name, (mode, oid, _) in m["files"].items():
        _path(name)
        _require(0 <= mode <= 0o777 and re.fullmatch("[a-f0-9]{40}", oid), "Invalid file")
    names = {"manifest.json", "manifest.sha256", "blobs"} | {"blobs/" + o for o in m["objects"]}
    if m["extra"]:
        names.add("delta.bundle")
    _require({p.relative_to(archive).as_posix() for p in archive.rglob("*")} == names,
             "Archive contents changed")
    _directory(archive / "blobs")
    for name in names - {"blobs"}:
        _regular(archive / name)
    for oid, expected in m["objects"].items():
        data = (archive / "blobs" / oid).read_bytes()
        _require(_oid(data) == oid and _sha(data) == expected, "Damaged Git delta")
    if m["extra"]:
        bundle = (archive / "delta.bundle").read_bytes()
        _require(len(bundle) == m["bundleBytes"] and _sha(bundle) == m["bundleSha256"], "Damaged bundle")
    return m, digest


def capture(source: Path, archive: Path, durable: Path) -> dict:
    source, durable = _repo(source), _repo(durable)
    archive = _empty(archive, source, durable)
    blobs = archive / "blobs"
    blobs.mkdir()
    state = _state(source, blobs)
    head = state["head"]
    retained = set(_lines(durable, "rev-list", "--branches", "--tags"))
    if source == durable:
        _require(head in retained, "HEAD is not retained by a local branch or tag")
    else:
        other = set(_lines(source, "rev-list", "--all", "--not", head))
        _require(other <= retained, "Unretained history outside the captured HEAD")
    base = next((oid for oid in _lines(source, "rev-list", "--topo-order", head) if oid in retained), None)
    _require(base, "No retained common history")
    refs = _refs(durable, base)
    _require(refs, "No local branch or tag retains the base")
    ref = state["branch"] if state["branch"] in refs else refs[0]
    extra = _lines(source, "rev-list", "--reverse", base + ".." + head)
    bundle = archive / "delta.bundle"
    if extra:
        _git(source, "bundle", "create", str(bundle), "HEAD", "^" + base)
        _git(durable, "bundle", "verify", str(bundle))
        _require(_lines(durable, "bundle", "list-heads", str(bundle)) == [head + " HEAD"],
                 "Bundle does not preserve the expected tip")
    data = bundle.read_bytes() if extra else b""
    m = dict(version=1, **state, base=base, ref=ref, extra=extra, bundleBytes=len(data),
             bundleSha256=_sha(data), objects={p.name: _sha(p.read_bytes()) for p in blobs.iterdir()})
    raw = json.dumps(m, sort_keys=True, separators=(",", ":")).encode()
    (archive / "manifest.json").write_bytes(raw)
    (archive / "manifest.sha256").write_text(_sha(raw) + "\n")
    verify_tree(source, archive, durable=durable)
    return _summary(m, _sha(raw))


def verify_tree(source: Path, archive: Path, *, durable: Path | None = None) -> None:
    m, _ = _read(archive) if durable is None else _load(durable, archive)
    for key, actual in _state(_repo(source)).items():
        _require(actual == m[key], f"Git checkout changed: {key}")


def _load(durable, archive):
    durable = _repo(durable)
    m, digest = _read(archive)
    _require(m["ref"] in _refs(durable, m["base"]), "Retained Git reference no longer covers the base")
    return m, digest


def _populate(repository, archive, destination, m):
    for name, (mode, oid, digest) in m["files"].items():
        data = ((archive / "blobs" / oid).read_bytes() if oid in m["objects"] else
                _git(repository, "cat-file", "blob", oid))
        _require(_sha(data) == digest and _oid(data) == oid, f"Wrong bytes: {name}")
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        _require(target.parent.resolve() == target.parent, "Linked destination")
        with target.open("xb") as stream:
            stream.write(data)
            os.fchmod(stream.fileno(), mode)


def restore(durable: Path, archive: Path, destination: Path) -> dict:
    m, digest = _load(durable, archive)
    destination = _empty(destination, durable.absolute(), archive.absolute())
    _git(destination, "init", "-q", "--template=", "--object-format=sha1")
    # Transfer only objects reachable from the retained prerequisite. No local
    # clone hard links, remote configuration or object alternates survive.
    pack = _git(durable, "pack-objects", "--stdout", "--revs", data=(m["base"] + "\n").encode())
    _git(destination, "unpack-objects", "-q", data=pack)
    if m["extra"]:
        bundle = str(archive.absolute() / "delta.bundle")
        _git(destination, "bundle", "verify", bundle)
        _git(destination, "bundle", "unbundle", bundle)
    head = m["head"]
    if m["branch"] != "HEAD":
        _require(m["branch"].startswith("refs/heads/"), "Unexpected branch")
        _git(destination, "check-ref-format", m["branch"])
        _git(destination, "symbolic-ref", "HEAD", m["branch"])
        _git(destination, "update-ref", "HEAD", head)
    else:
        _git(destination, "update-ref", "--no-deref", "HEAD", head)
    _require(_lines(destination, "rev-list", "--reverse", m["base"] + ".." + head) == m["extra"],
             "Unexpected restored history")
    for oid in {row[1] for row in m["index"].values()} & m["objects"].keys():
        _git(destination, "hash-object", "-w", "--stdin", data=(archive / "blobs" / oid).read_bytes())
    entries = "".join(f"{mode} {oid}\t{name}\0" for name, (mode, oid) in m["index"].items())
    _git(destination, "update-index", "-z", "--index-info", data=entries.encode())
    _populate(destination, archive, destination, m)
    _git(destination, "fsck", "--full", "--no-reflogs", "--no-dangling")
    verify_tree(destination, archive, durable=durable)
    return _summary(m, digest)


def export_visible(durable: Path, archive: Path, destination: Path) -> None:
    m, _ = _load(durable, archive)
    _require(m["head"] == m["base"] and not m["extra"], "Use Git restoration for bundled commits")
    destination = _empty(destination, durable.absolute(), archive.absolute())
    _populate(durable, archive, destination, m)
    verify_export(destination, archive)


def verify_export(destination: Path, archive: Path) -> None:
    root = _directory(destination)
    m, _ = _read(archive)
    expected = {Path(p) for p in m["files"]}
    dirs = {p for name in expected for p in name.parents}
    for path in root.rglob("*"):
        name = path.relative_to(root)
        _require(not path.is_symlink(), f"Linked export path: {name}")
        if path.is_dir():
            _require(name in dirs, f"Unexpected directory: {name}")
            continue
        _require(name in expected, f"Unexpected file: {name}")
        expected.remove(name)
        mode, _, digest = m["files"][name.as_posix()]
        _require(_regular(path) == mode and _sha(path.read_bytes()) == digest, f"Changed export: {name}")
    _require(not expected, "Missing files in export")
