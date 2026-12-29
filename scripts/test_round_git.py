"""Private local Git fixtures. Failed cases retain their exact checkout under TMPDIR."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from round_git import capture, export_visible, restore, verify_export, verify_tree


class RoundGitTests(unittest.TestCase):
    def git(self, root, *args):
        return subprocess.check_output(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
             "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", *args],
            cwd=root, env={"PATH": os.environ["PATH"], "GIT_ALLOW_PROTOCOL": "file",
                           "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"})

    def empty(self, name):
        result = self.root / name
        result.mkdir()
        return result

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="round-git-"))
        self.created = self.root.lstat()
        self.repo = self.empty("repo")
        self.archive = self.empty("archive")
        self.git(self.repo, "init", "-q", "-b", "main", "--object-format=sha1")
        for name in ["keep", "binary", "rename", "deleted", "unstaged"]:
            (self.repo / name).write_text("original " + name)
        (self.repo / ".gitignore").write_text("ignored/\n")
        self.commit(self.repo)

    def finish_fixture(self):
        # Deliberately called only after the last successful assertion in each
        # case. No existing path, receipt, real checkout or failed fixture is a target.
        self.assertTrue(os.path.samestat(self.created, self.root.lstat()))
        self.assertTrue(shutil.rmtree.avoids_symlink_attacks)
        self.assertFalse(any(p.is_mount() for p in self.root.rglob("*") if not p.is_symlink()))
        shutil.rmtree(self.root)

    def commit(self, root):
        self.git(root, "add", "-A")
        self.git(root, "commit", "-qm", "fixture")

    def test_exact_staging_and_plain_export(self):
        r, a = self.repo, self.archive
        (r / "binary").write_bytes(b"stage\0\xff")
        (r / "binary").chmod(0o755)
        (r / "added").write_text("new")
        (r / "rename").rename(r / "改名 with spaces")
        (r / "deleted").rename(self.root / "held")
        self.git(r, "add", "-A")
        (r / "binary").write_bytes(b"worktree\0\xfe")
        (r / "binary").chmod(0o640)
        (r / "unstaged").rename(self.root / "held2")
        (r / "keep").chmod(0o775)
        (r / "added").write_text("changed again")
        (r / "extra").mkdir()
        (r / "extra/line\nbreak").write_text("untracked")
        (r / "ignored").mkdir()
        (r / "ignored/not-an-input").write_text("not exported")
        receipt = capture(r, a, r)
        self.assertEqual(receipt["untracked"], 1)
        self.assertEqual(receipt["bundleBytes"], 0)
        d = self.empty("restored")
        self.assertEqual(restore(r, a, d), receipt)
        for args in [("rev-parse", "HEAD"), ("ls-files", "--stage", "-z"),
                     ("diff", "--cached", "--binary"), ("diff", "--binary"),
                     ("status", "--porcelain=v1", "-z")]:
            self.assertEqual(self.git(r, *args), self.git(d, *args))
        plain = self.empty("export")
        export_visible(r, a, plain)
        self.assertFalse((plain / ".git").exists())
        self.assertFalse((plain / "ignored").exists())
        self.assertEqual((plain / "binary").stat().st_mode & 0o777, 0o640)
        self.assertEqual((plain / "keep").stat().st_mode & 0o777, 0o775)
        (plain / "keep").chmod(0o755)
        with self.assertRaises(ValueError):
            verify_export(plain, a)
        (plain / "keep").chmod(0o775)
        (plain / ".extra").write_text("extra")
        with self.assertRaises(ValueError):
            verify_export(plain, a)
        self.git(r, "add", "binary")
        with self.assertRaises(ValueError):
            verify_tree(r, a)
        self.finish_fixture()

    def test_incremental_bundle_includes_private_commits_without_borrowing(self):
        r, a = self.repo, self.archive
        source = self.root / "private"
        self.git(self.root, "clone", "-q", "--no-local", str(r), str(source))
        for i in range(2):
            (source / "keep").write_text(str(i))
            self.commit(source)
        (source / "extra").write_bytes(b"\x00")
        receipt = capture(source, a, r)
        self.assertEqual(receipt["extraCommits"], 2)
        self.assertGreater(receipt["bundleBytes"], 0)
        d = self.empty("restored")
        self.assertEqual(restore(r, a, d), receipt)
        self.assertFalse((d / ".git/objects/info/alternates").exists())
        self.assertEqual(self.git(source, "rev-list", "HEAD"), self.git(d, "rev-list", "HEAD"))
        with self.assertRaises(ValueError):
            export_visible(r, a, self.empty("unsupported"))
        (a / "delta.bundle").write_bytes(b"broken")
        with self.assertRaises(ValueError):
            restore(r, a, self.empty("corrupt"))
        self.finish_fixture()

    def test_rejects_retargeted_branch_even_when_another_ref_covers_the_same_tree(self):
        r, a = self.repo, self.archive
        self.git(r, "branch", "another-branch", "HEAD")
        self.assertEqual(capture(r, a, r)["ref"], "refs/heads/main")
        self.git(r, "tag", "another", "HEAD")
        other = self.git(r, "commit-tree", "HEAD^{tree}", "-m", "unrelated root").strip()
        self.git(r, "update-ref", "refs/heads/main", other)
        with self.assertRaises(ValueError):
            restore(r, a, self.empty("retargeted"))
        with self.assertRaises(ValueError):
            export_visible(r, a, self.empty("export"))
        self.finish_fixture()

    def test_dangling_object_is_not_a_retained_base(self):
        r, a = self.repo, self.archive
        self.git(r, "checkout", "-q", "--detach")
        other = self.git(r, "commit-tree", "HEAD^{tree}", "-m", "different root").strip()
        self.git(r, "update-ref", "refs/heads/main", other)
        with self.assertRaises(ValueError):
            capture(r, self.empty("dangling"), r)
        self.git(r, "tag", "saved", "HEAD")
        self.assertEqual(capture(r, a, r)["ref"], "refs/tags/saved")
        restore(r, a, self.empty("detached"))
        self.git(r, "update-ref", "refs/tags/saved", other)
        verify_tree(r, a)  # The detached HEAD and its index have not changed.
        with self.assertRaises(ValueError):
            verify_tree(r, a, durable=r)
        with self.assertRaises(ValueError):
            restore(r, a, self.empty("missing-ref"))
        self.finish_fixture()

    def test_rejects_borrowed_history_links_and_special_index_flags(self):
        r, a = self.repo, self.archive
        for name, flags in [("borrowed", ["--shared"]), ("shallow", ["--no-local", "--depth=1"])]:
            self.git(self.root, "clone", "-q", *flags, str(r), name)
            with self.assertRaises(ValueError):
                capture(self.root / name, a, r)
        (r / "link").symlink_to(r / "binary")
        with self.assertRaises(ValueError):
            capture(r, self.empty("linked"), r)
        (r / "link").rename(self.root / "held-link")
        (r / "intent").write_text("new")
        self.git(r, "add", "-N", "intent")
        with self.assertRaises(ValueError):
            capture(r, self.empty("intent-archive"), r)
        self.finish_fixture()

    def test_rejects_drift_corruption_and_traversal(self):
        r, a = self.repo, self.archive
        (r / "extra").write_text("untracked")
        capture(r, a, r)
        (r / "extra").rename(self.root / "held")
        with self.assertRaises(ValueError):
            verify_tree(r, a)
        out = self.empty("out")
        (out / "sentinel").write_text("keep")
        with self.assertRaises(ValueError):
            restore(r, a, out)
        blob = next((a / "blobs").iterdir())
        blob.write_text("corrupt")
        with self.assertRaises(ValueError):
            export_visible(r, a, self.empty("bad-blob"))
        blob.write_text("untracked")
        manifest = json.loads((a / "manifest.json").read_text())
        manifest["files"]["../escaped"] = manifest["files"].pop("extra")
        raw = json.dumps(manifest).encode()
        (a / "manifest.json").write_bytes(raw)
        (a / "manifest.sha256").write_text(hashlib.sha256(raw).hexdigest())
        with self.assertRaises(ValueError):
            restore(r, a, self.empty("bad-path"))
        self.assertFalse((self.root / "escaped").exists())
        self.finish_fixture()


if __name__ == "__main__":
    unittest.main()
