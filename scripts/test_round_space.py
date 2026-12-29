"""Exercise the local retirement gates with disposable test-owned files only."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from round_space import Scratch, write
from verify_round import verify_receipts


@contextmanager
def fixture():
    root = Path(tempfile.mkdtemp(prefix='round-space-'))
    original = root.stat()
    run = root / 'round'
    run.mkdir()
    scratch = Scratch(root, run)
    (scratch.path / 'example').write_text('kept')
    yield scratch
    # Exceptions leave the private fixture in TMPDIR.
    if not os.path.samestat(original, root.lstat()) or not shutil.rmtree.avoids_symlink_attacks:
        raise ValueError('Unsafe test directory')
    shutil.rmtree(root)


class RoundSpaceTests(unittest.TestCase):
    def test_close_once_only_own_root(self):
        with fixture() as s:
            evidence = s.run / 'receipt'
            evidence.write_text('pass')
            with self.assertRaises(FileExistsError):
                Scratch(s.project, s.run)
            with self.assertRaises(ValueError):
                s.finish(lambda: None)
            size = s.plan()
            self.assertGreater(size, 0)
            self.assertEqual(s.finish(lambda: None), size)
            self.assertFalse(s.path.exists())
            s.path.mkdir()
            self.assertEqual(s.finish(lambda: self.fail('reused plan')), 0)
            self.assertTrue(s.path.exists())
            self.assertEqual(evidence.read_text(), 'pass')

    def test_active_lease_and_failed_proof(self):
        with fixture() as s:
            s.plan()
            with s.borrow(), self.assertRaises(BlockingIOError):
                s.finish(lambda: self.fail('reader still active'))
            def missing():
                raise FileNotFoundError('native module')
            with self.assertRaises(FileNotFoundError):
                s.finish(missing)
            self.assertEqual((s.path / 'example').read_text(), 'kept')

    def test_link_mount_or_git_not_disposable(self):
        for kind in ('symlink', 'hardlink', '.git', 'bare'):
            with self.subTest(kind=kind), fixture() as s:
                outside = s.project / 'valuable'
                outside.write_text('original')
                if kind == 'symlink':
                    (s.path / 'linked').symlink_to(outside)
                elif kind == 'hardlink':
                    os.link(outside, s.path / 'linked')
                elif kind == '.git':
                    (s.path / '.git').mkdir()
                else:
                    (s.path / 'HEAD').touch()
                    (s.path / 'objects').mkdir()
                with self.assertRaises(ValueError):
                    s.plan()
                self.assertEqual(outside.read_text(), 'original')
                self.assertTrue(s.path.exists())

    def test_change_after_preview_and_during_proof(self):
        for kind in ('extra', 'modified', 'swapped', 'late'):
            with self.subTest(kind=kind), fixture() as s:
                s.plan()
                if kind == 'extra':
                    (s.path / 'extra').touch()
                elif kind == 'modified':
                    (s.path / 'example').write_text('lost')
                elif kind == 'swapped':
                    s.path.rename(s.run / 'previous')
                    s.path.mkdir()
                    (s.path / 'example').write_text('kept')
                def proof():
                    self.assertEqual(kind, 'late')
                    (s.path / 'late').touch()
                with self.assertRaises(ValueError):
                    s.finish(proof)
                self.assertTrue((s.path / 'example').is_file())

    def test_reject_incomplete_or_stale_receipts(self):
        plan = dict(mode='focused', tests=['one'], browser=False, benchmark=False,
                    rules=[], unknown=[], docs=[], design=[])
        expected = dict(**plan, base='base', id='new', head='head')
        for kind in ('stale', 'skipped', 'missing', 'absent', 'browser'):
            with self.subTest(kind=kind), fixture() as s:
                write(s.run / 'verified.json', dict(candidate='new', base='base', head='head',
                      plan=plan, reading={'old': True} if kind == 'browser' else None))
                if kind != 'absent':
                    write(s.run / 'tests.json', dict(candidate='old' if kind == 'stale' else 'new',
                          success=True, exitCode=0, required=['one'], total=1, passed=1, failed=0,
                          skipped=0, errors=[], missing=[], cases=[dict(fullName='case',
                          path='other' if kind == 'missing' else 'one',
                          status='skipped' if kind == 'skipped' else 'passed')]))
                with self.assertRaises((ValueError, FileNotFoundError)):
                    verify_receipts(s.run, expected)


if __name__ == '__main__':
    unittest.main()
