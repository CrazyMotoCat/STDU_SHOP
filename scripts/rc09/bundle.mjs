// One authenticated unit. Standard WebCrypto only, non-exportable synthetic
// process key. No key file, key import, production data or generic extraction.
import assert from 'node:assert/strict';
import { webcrypto, randomBytes, createHash } from 'node:crypto';
import { LIMIT } from './storage.mjs';
export const hash = (b) => createHash('sha256').update(b).digest('hex');
export const json = (v) => Buffer.from(JSON.stringify(v));
export const makeKey = () =>
  webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
const header = Buffer.from('STDU-RC09-TEST-v1\0'),
  safe = /^(?:database\.dump|config\.json|private\/[0-9a-f]{64})$/;
export function settings(git, witness) {
  return {
    version: 1,
    checkout: git.commit,
    tree: git.tree,
    migrationLedger: witness.ledger,
    postgres: '18.6',
    storageReader: 'PrivateFileStorage/v1',
    maxOriginalBytes: 4096,
    namespace: 'originals',
  };
}
export async function encrypt(body, key) {
  const bytes = json(body);
  assert(bytes.length + header.length + 28 <= LIMIT);
  const iv = randomBytes(12);
  return Buffer.concat([
    header,
    iv,
    Buffer.from(
      await webcrypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 },
        key,
        bytes,
      ),
    ),
  ]);
}
export function pack(facts, entries) {
  const index = {};
  for (const [name, b] of entries) {
    assert(
      safe.test(name) &&
        !Object.hasOwn(index, name) &&
        b.length > 0 &&
        b.length <= LIMIT,
    );
    index[name] = { length: b.length, hash: hash(b) };
  }
  const manifest = { format: 'RC09_TEST_1', ...facts, index };
  return {
    body: {
      manifest,
      entries: entries.map(([n, b]) => [n, b.toString('base64')]),
    },
    receipt: hash(json(manifest)),
  };
}
export async function preflight(raw, key, receipt) {
  assert.match(receipt, /^[0-9a-f]{64}$/);
  assert(
    raw.length <= LIMIT &&
      raw.length >= header.length + 28 &&
      raw.subarray(0, header.length).equals(header),
    'format',
  );
  const bytes = await webcrypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: raw.subarray(header.length, header.length + 12),
      additionalData: header,
      tagLength: 128,
    },
    key,
    raw.subarray(header.length + 12),
  );
  const body = JSON.parse(Buffer.from(bytes).toString('utf8'));
  assert.deepEqual(Object.keys(body).sort(), ['entries', 'manifest']);
  const m = body.manifest;
  assert.equal(hash(json(m)), receipt, 'not the selected recovery point');
  assert.equal(m.format, 'RC09_TEST_1');
  const expected = Object.keys(m.index).sort();
  assert.equal(expected.length, 4);
  assert(
    expected.includes('database.dump') && expected.includes('config.json'),
  );
  assert(
    Array.isArray(body.entries) && body.entries.length === expected.length,
    'incomplete set',
  );
  const members = new Map();
  for (const row of body.entries) {
    assert(Array.isArray(row) && row.length === 2);
    const [n, encoded] = row;
    assert(
      typeof n === 'string' &&
        safe.test(n) &&
        Object.hasOwn(m.index, n) &&
        !members.has(n),
      'invalid member',
    );
    assert(typeof encoded === 'string' && encoded.length <= LIMIT);
    const b = Buffer.from(encoded, 'base64');
    assert(
      b.toString('base64') === encoded &&
        b.length === m.index[n].length &&
        hash(b) === m.index[n].hash,
      'member mismatch',
    );
    members.set(n, b);
  }
  assert.deepEqual([...members.keys()].sort(), expected);
  assert.deepEqual(JSON.parse(members.get('config.json').toString('utf8')), {
    v: 1,
    profile: 'RC09_SYNTHETIC',
    run: m.run,
    source: m.source,
    snapshot: m.snapshot,
    settings: settings(m.git, m.witness),
  });
  const rows = m.witness.files;
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((x) => 'private/' + x.key).sort(),
    expected.filter((x) => x.startsWith('private/')),
  );
  for (const row of rows) {
    const b = members.get('private/' + row.key);
    assert(
      b.length === row.bytes &&
        b.length <= settings(m.git, m.witness).maxOriginalBytes &&
        hash(b) === row.hash,
    );
  }
  return { manifest: m, members };
}
