// Policy-only synthetic records; cannot substitute for the genuine FULL job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('XLSX dry ledger policy independently distinguishes a coverage gap, actual detection and missing evidence', () => {
  const result = spawnSync(
    'python3',
    ['-I', '-B', 'scripts/ci/test_m46_xlsx_dry_ledger.py'],
    { encoding: 'utf8', timeout: 45_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 9 tests in [\d.]+s\s+OK\s*$/);
});
