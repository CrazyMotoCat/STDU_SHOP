// Disposable synthetic acceptance only. Never invoke against a retained or live
// storage root. Private bytes travel only on the owned Docker exec stdin/stdout
// pipe; errors deliberately reveal no path, key, filename, content or digest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants as C } from 'node:fs';
import { mkdir, lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const MAX_FILES = 32;
const MAX_TOTAL = 8 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash = (x) => createHash('sha256').update(x).digest('hex');
const shape = (x, keys) => {
  assert.ok(x && typeof x === 'object' && !Array.isArray(x));
  assert.deepEqual(Object.keys(x).sort(), keys.slice().sort());
};
export function validateManifest(manifest) {
  assert.ok(
    Array.isArray(manifest) &&
      manifest.length > 0 &&
      manifest.length <= MAX_FILES,
  );
  let total = 0;
  const keys = new Set(),
    ids = new Set();
  for (const x of manifest) {
    shape(x, ['id', 'key', 'size', 'sha256']);
    assert.match(x.id, uuid);
    assert.match(x.key, hex);
    assert.match(x.sha256, hex);
    assert.ok(!keys.has(x.key) && !ids.has(x.id));
    assert.ok(
      Number.isSafeInteger(x.size) && x.size > 0 && x.size <= MAX_TOTAL,
    );
    keys.add(x.key);
    ids.add(x.id);
    total += x.size;
    assert.ok(total <= MAX_TOTAL);
  }
  assert.deepEqual(
    manifest.map((x) => x.id),
    [...ids].sort(),
  );
  return manifest;
}
class StorageRejection extends Error {
  constructor(stage) {
    super(stage);
    this.stage = stage;
  }
}
async function verifyStage(stage, operation) {
  try {
    return await operation();
  } catch {
    // Closed category only; never include assertions, paths, hashes or bytes.
    throw new StorageRejection(stage);
  }
}
async function ownerDirectory(path) {
  const stat = await lstat(path);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
  assert.equal(await realpath(path), path);
  assert.equal(stat.uid, process.getuid());
  assert.equal(stat.mode & 0o777, 0o700);
}
// Used only by the fresh disposable source harness. Never repair/chmod a
// pre-existing namespace; fail closed if its exact identity is not pristine.
export async function prepareSourceStorage(root) {
  await verifyStage('ROOT_MODE', () => ownerDirectory(root));
  await verifyStage('ROOT_INVENTORY', async () => {
    assert.deepEqual(await readdir(root), []);
  });
  const dir = join(root, 'inquiry-quarantine');
  await verifyStage('QUARANTINE_MODE', async () => {
    await mkdir(dir, { mode: 0o700 });
    await ownerDirectory(dir);
  });
}
async function exactFile(path, row) {
  const file = await open(path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const before = await file.stat();
    assert.ok(
      before.isFile() && before.nlink === 1 && before.uid === process.getuid(),
    );
    assert.equal(before.mode & 0o777, 0o600);
    assert.equal(before.size, row.size);
    const bytes = Buffer.alloc(row.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      assert.ok(bytesRead > 0);
      offset += bytesRead;
    }
    const eof = Buffer.alloc(1);
    assert.equal((await file.read(eof, 0, 1, bytes.length)).bytesRead, 0);
    const after = await file.stat();
    assert.equal(after.size, before.size);
    assert.equal(after.ctimeMs, before.ctimeMs);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(hash(bytes), row.sha256);
    return bytes;
  } finally {
    await file.close();
  }
}
export async function collectStorage(root, expected) {
  await verifyStage('MANIFEST', () => validateManifest(expected));
  await verifyStage('ROOT_MODE', () => ownerDirectory(root));
  await verifyStage('ROOT_INVENTORY', async () => {
    assert.deepEqual(await readdir(root), ['inquiry-quarantine']);
  });
  const dir = join(root, 'inquiry-quarantine');
  await verifyStage('QUARANTINE_MODE', () => ownerDirectory(dir));
  await verifyStage('FILE_INVENTORY', async () => {
    assert.deepEqual(
      (await readdir(dir)).sort(),
      expected.map((x) => x.key).sort(),
    );
  });
  const files = [];
  for (const row of expected) {
    const bytes = await verifyStage('FILE_INTEGRITY', () =>
      exactFile(join(dir, row.key), row),
    );
    files.push({ id: row.id, key: row.key, bytes: bytes.toString('base64') });
  }
  return { schema: 'M46-private-synthetic-v1', files };
}
export function verifySnapshot(expected, snapshot) {
  validateManifest(expected);
  shape(snapshot, ['schema', 'files']);
  assert.equal(snapshot.schema, 'M46-private-synthetic-v1');
  assert.ok(
    Array.isArray(snapshot.files) && snapshot.files.length === expected.length,
  );
  return expected.map((row, i) => {
    const x = snapshot.files[i];
    shape(x, ['id', 'key', 'bytes']);
    assert.equal(x.id, row.id);
    assert.equal(x.key, row.key);
    assert.equal(typeof x.bytes, 'string');
    assert.equal(x.bytes.length, Math.ceil(row.size / 3) * 4);
    const bytes = Buffer.from(x.bytes, 'base64');
    assert.equal(bytes.toString('base64'), x.bytes);
    assert.equal(bytes.length, row.size);
    assert.equal(hash(bytes), row.sha256);
    return { key: row.key, bytes };
  });
}
export async function restoreStorage(root, expected, snapshot) {
  // Validate ALL entries against the independently queried target DB before
  // creating anything; a missing or altered blob leaves the empty target intact.
  const verified = verifySnapshot(expected, snapshot);
  await ownerDirectory(root);
  assert.deepEqual(await readdir(root), []);
  const dir = join(root, 'inquiry-quarantine');
  await mkdir(dir, { mode: 0o700 });
  await ownerDirectory(dir);
  for (const { key, bytes } of verified) {
    const handle = await open(
      join(dir, key),
      C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  assert.deepEqual(await collectStorage(root, expected), snapshot);
}
async function input() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    assert.ok(size <= 12 * 1024 * 1024);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function main() {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_HANDOFF_ISOLATED, 'v1');
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.FILE_STORAGE_ROOT, '/data/files');
  assert.equal(process.getuid(), 1000);
  assert.equal(await realpath('/data/files'), '/data/files');
  const mode = process.argv[2];
  const body = await input();
  if (mode === 'capture') {
    shape(body, ['manifest']);
    process.stdout.write(
      JSON.stringify(await collectStorage('/data/files', body.manifest)),
    );
  } else if (mode === 'restore') {
    shape(body, ['manifest', 'snapshot']);
    await restoreStorage('/data/files', body.manifest, body.snapshot);
    process.stdout.write('M46_STORAGE_RESTORED');
  } else throw new Error('unsupported mode');
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await main();
  } catch (error) {
    console.error(
      'M46_STORAGE_REJECTED:' +
        (error instanceof StorageRejection ? error.stage : 'BOUNDARY'),
    );
    process.exitCode = 1;
  }
}
