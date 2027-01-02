// Production storage reader, invoked on a fixture-only root after DB reconciliation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PrivateFileStorage } from '../../apps/api/src/storage/private-file-storage.js';
async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const { rows, settings } = JSON.parse(
    Buffer.concat(chunks).toString('utf8'),
  ) as {
    rows: { key: string; bytes: number; hash: string }[];
    settings: { storageReader: string; maxOriginalBytes: number };
  };
  assert.equal(settings.storageReader, 'PrivateFileStorage/v1');
  assert(
    Number.isSafeInteger(settings.maxOriginalBytes) &&
      settings.maxOriginalBytes > 0 &&
      settings.maxOriginalBytes <= 4096,
  );
  assert.equal(rows.length, 2);
  const storage = new PrivateFileStorage();
  for (const row of rows) {
    assert.match(row.key, /^[0-9a-f]{64}$/);
    const h = createHash('sha256');
    let n = 0;
    for await (const b of await storage.open(row.key)) {
      h.update(b);
      n += Buffer.byteLength(b);
      assert(n <= settings.maxOriginalBytes);
    }
    assert.equal(n, row.bytes);
    assert.equal(h.digest('hex'), row.hash);
  }
  console.log('RC09_APPLICATION_ORIGINALS_READ=2');
}
void main().catch(() => {
  console.error('RC09 application storage read failed');
  process.exitCode = 1;
});
