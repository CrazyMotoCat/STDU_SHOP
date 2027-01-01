// Official standalone entry and the matrix entry. Never print definitive
// cleanup before the entire lab, including browser/scanner descendants, exits
// through the bounded verified Linux subreaper boundary.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoServiceEnv } from './lab-guard.mjs';
import { labInputs } from './lab-inputs.mjs';
import { interruptGuard, runOwned } from './owned-process.mjs';
import { publishReceipt } from './receipt-publish.mjs';
const repo = fileURLToPath(new URL('../..', import.meta.url));
await assertNoServiceEnv(repo);
const guard = interruptGuard();
try {
  const worker = fileURLToPath(new URL('./lab-stand.mjs', import.meta.url));
  const log = await runOwned(
    process.execPath,
    ['--import', 'tsx', worker, ...process.argv.slice(2)],
    {
      cwd: repo,
      env: { ...labInputs(), M2_LAB_ENTRY: 'owned-supervisor' },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
    guard,
    { graceMs: 120000, timeoutMs: 420000 },
  );
  guard.check();
  const marks = [
    ...log.matchAll(/^M2 local cleanup complete: ([a-f0-9]{16})$/gm),
  ];
  assert.equal(
    marks.length,
    1,
    'Expected one verified inner cleanup checkpoint',
  );
  const id = marks[0][1];
  if (process.argv[5] === '--passport-withdrawals') {
    const dir = join(repo, '.local/m2-final');
    const prepared = join(dir, id + '-passport-withdrawals-prepared.json');
    assert.ok(
      log.split('\n').includes('M2_PASSPORT_WITHDRAWALS_PREPARED ' + prepared),
    );
    const data = JSON.parse(await readFile(prepared, 'utf8'));
    assert.equal(data.labId, id);
    const withdrawal = join(dir, id + '-passport-withdrawals.json');
    await publishReceipt(
      guard,
      withdrawal,
      JSON.stringify({ ...data, cleanup: true }, null, 2) + '\n',
      () => {
        console.log('M2 cleanup confirmed: ' + id);
        console.log('M2_PASSPORT_WITHDRAWALS_PASS ' + withdrawal);
      },
    );
  } else {
    guard.check();
    console.log('M2 cleanup confirmed: ' + id);
  }
} finally {
  guard.close();
}
