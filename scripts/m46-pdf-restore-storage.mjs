// Reuse the reviewed bounded immutable storage primitives, not the CSV-only CLI.
// Only a fresh explicitly sealed synthetic PDF restore process may invoke this.
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import {
  collectStorage,
  prepareSourceStorage,
  restoreStorage,
  validateManifest,
} from './m46-restore-storage.mjs';

const root = '/data/files';
const two = '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1';
const large =
  '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50';
function boundary() {
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  for (const k of [
    'M46_PDF_POSITIVE',
    'M46_PDF_EXTRACTION',
    'M46_PDF_TECHNICAL',
  ])
    assert.equal(process.env[k], 'sealed-synthetic-v1');
  for (const k of [
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
    'M46_PDF_DB_DRY',
    'M46_PDF_POSITIVE_CONTRACT_TEST',
    'M46_PDF_TECHNICAL_WORKFLOW_CONTROL',
  ])
    assert.equal(process.env[k], undefined);
  assert.equal(process.env.FILE_STORAGE_ROOT, root);
  assert.equal(process.getuid(), 1000);
}
function manifest(m) {
  validateManifest(m);
  assert.equal(m.length, 3);
  assert.equal(m.filter((x) => x.sha256 === two && x.size === 967).length, 2);
  assert.equal(
    m.filter((x) => x.sha256 === large && x.size === 8351).length,
    1,
  );
  return m;
}
let stage = 'BOUNDARY';
try {
  boundary();
  assert.equal(await realpath(root), root);
  const mode = process.argv[2];
  if (mode === 'prepare') {
    assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'true');
    stage = 'PREPARE';
    await prepareSourceStorage(root);
    process.stdout.write('PDF_RESTORE_STORAGE_PREPARED');
  } else {
    stage = 'INPUT';
    const parts = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      assert.ok(length <= 128 * 1024);
      parts.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    assert.deepEqual(
      Object.keys(body).sort(),
      mode === 'capture' ? ['manifest'] : ['manifest', 'snapshot'],
    );
    const expected = manifest(body.manifest);
    if (mode === 'capture') {
      stage = 'CAPTURE';
      process.stdout.write(
        JSON.stringify(await collectStorage(root, expected)),
      );
    } else {
      assert.equal(mode, 'restore');
      assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'false');
      stage = 'RESTORE';
      await restoreStorage(root, expected, body.snapshot);
      process.stdout.write('M46_STORAGE_RESTORED');
    }
  }
} catch {
  // Never publish hashes, file paths, bytes, private keys or exception values.
  console.error('PDF_RESTORE_STORAGE_FAILURE:' + stage);
  process.exitCode = 1;
}
