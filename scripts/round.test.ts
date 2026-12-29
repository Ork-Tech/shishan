import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('runs the local round recovery and retention controls', () => {
  const run = `
import unittest
suite = unittest.defaultTestLoader.discover('scripts', 'test_round*.py')
def names(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from names(item)
        else:
            yield item.id().split('.')[-1]
required = {
    'test_exact_staging_and_plain_export',
    'test_incremental_bundle_includes_private_commits_without_borrowing',
    'test_rejects_retargeted_branch_even_when_another_ref_covers_the_same_tree',
    'test_dangling_object_is_not_a_retained_base',
    'test_rejects_borrowed_history_links_and_special_index_flags',
    'test_rejects_drift_corruption_and_traversal',
    'test_close_once_only_own_root',
    'test_active_lease_and_failed_proof',
    'test_link_mount_or_git_not_disposable',
    'test_change_after_preview_and_during_proof',
    'test_reject_incomplete_or_stale_receipts'
}
missing = required.difference(names(suite))
if missing:
    raise SystemExit('Missing round controls: ' + str(sorted(missing)))
count = suite.countTestCases()
result = unittest.TextTestRunner(verbosity=2).run(suite)
if not result.wasSuccessful() or result.skipped or result.expectedFailures or count != result.testsRun:
    raise SystemExit('Incomplete round verification')
`;
  execFileSync('python3', ['-IB', '-c', run], { stdio: 'inherit' });
});
