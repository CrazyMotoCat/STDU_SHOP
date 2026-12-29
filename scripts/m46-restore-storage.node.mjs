import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readdir,
  symlink,
  chmod,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectStorage,
  restoreStorage,
  verifySnapshot,
} from './m46-restore-storage.mjs';
test('exact manifest, original files and mismatched restore fail closed before writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'm46-storage-'));
  const source = join(root, 'source'),
    target = join(root, 'target');
  const dir = join(source, 'inquiry-quarantine');
  const bytes = Buffer.from('synthetic CSV only\n');
  const row = {
    id: '46000000-0000-4000-8000-000000000001',
    key: 'a'.repeat(64),
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await mkdir(target, { mode: 0o700 });
    await writeFile(join(dir, row.key), bytes, { mode: 0o600 });
    const good = await collectStorage(source, [row]);
    const wrong = structuredClone(good);
    wrong.files[0].bytes = Buffer.alloc(bytes.length).toString('base64');
    await assert.rejects(restoreStorage(target, [row], wrong));
    await assert.rejects(restoreStorage(target, [row], { ...good, files: [] }));
    assert.deepEqual(await readdir(target), []);
    assert.throws(() => verifySnapshot([{ ...row, key: '../unsafe' }], good));
    await restoreStorage(target, [row], good);
    assert.deepEqual(await collectStorage(target, [row]), good);
    await assert.rejects(restoreStorage(target, [row], good));
    await chmod(join(dir, row.key), 0o644);
    await assert.rejects(collectStorage(source, [row]));
    await rm(join(dir, row.key));
    await symlink(
      join(target, 'inquiry-quarantine', row.key),
      join(dir, row.key),
    );
    await assert.rejects(collectStorage(source, [row]));
    await rm(join(dir, row.key));
    await assert.rejects(collectStorage(source, [row]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
