import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
  symlink,
  chmod,
  mkdir,
  rename,
  link,
  unlink,
  readdir,
  lstat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  CatalogDocumentStorage,
  MAX_DOCUMENT,
  type LedgerClassification,
  type LedgerDescriptor,
} from '../src/catalog-document/storage.js';
import {
  parseMultipart,
  MAX_MULTIPART,
} from '../src/catalog-document/multipart.js';
import { strictJson } from '../src/catalog-document/strict-json.js';
import {
  draftBody,
  publishBody,
  query,
  revokeBody,
  idem,
  slug,
} from '../src/catalog-document/validation.js';
import { decode, encode, timeCursor } from '../src/catalog-document/db.js';
import { fingerprint } from '../src/catalog-document/write.service.js';
import { outgoing } from '../src/catalog-document/wire.js';
const boundary = 'stdu-synthetic-boundary';
const file = Buffer.from(
  '%PDF-1.4\n% synthetic transport fixture, not an eligible document\n%%EOF\n',
);
function multipart(bytes: Buffer, more: string[] = []) {
  return Buffer.concat([
    Buffer.from(
      '--' +
        boundary +
        '\r\nContent-Disposition: form-data; name="file"; filename="synthetic.pdf"\r\nContent-Type: application/pdf\r\n\r\n',
    ),
    bytes,
    ...[
      'sourceKind:OWNED',
      'sourceRef:TEST.1',
      'publicationRightsRef:RIGHT.1',
      ...more,
    ].flatMap((pair) => {
      const [key, value] = pair.split(':');
      return [
        Buffer.from(
          '\r\n--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="' +
            key +
            '"\r\n\r\n' +
            value,
        ),
      ];
    }),
    Buffer.from('\r\n--' + boundary + '--\r\n'),
  ]);
}
const id = '81111111-2222-4333-8444-555555555555';
describe('CAT-03 fixed wire input', () => {
  it('one file and three exact metadata fields, immutable digest and command scope', () => {
    const result = parseMultipart(multipart(file), boundary);
    expect(result.file.equals(file)).toBe(true);
    expect(result.sourceKind).toBe('OWNED');
    const hash = createHash('sha256').update(file).digest();
    expect(
      fingerprint(id, result, hash).equals(
        fingerprint(id, { ...result, sourceRef: 'TEST.2' }, hash),
      ),
    ).toBe(false);
    expect(
      fingerprint(id, result, hash).equals(fingerprint(id, result, hash)),
    ).toBe(true);
  });
  it('fails unknown and duplicate multipart fields, empty files, and strict limits', () => {
    for (const extra of ['sourceRef:TEST.1', 'unsupported:foo'])
      expect(() =>
        parseMultipart(multipart(file, [extra]), boundary),
      ).toThrow();
    expect(() =>
      parseMultipart(multipart(Buffer.alloc(0)), boundary),
    ).toThrow();
    expect(
      parseMultipart(multipart(Buffer.alloc(MAX_DOCUMENT, 65)), boundary).file
        .length,
    ).toBe(MAX_DOCUMENT);
    expect(() =>
      parseMultipart(multipart(Buffer.alloc(MAX_DOCUMENT + 1)), boundary),
    ).toThrow();
    expect(() =>
      parseMultipart(Buffer.alloc(MAX_MULTIPART + 1), boundary),
    ).toThrow();
  });
  it('validates exact body, canonical idempotency, slug and microsecond cursor', () => {
    expect(
      draftBody({ expectedVersion: 1, baseRevisionId: id, items: [] }),
    ).toEqual({ expectedVersion: 1, baseRevisionId: id, items: [] });
    expect(() =>
      draftBody({ expectedVersion: '1', baseRevisionId: id, items: [] }),
    ).toThrow();
    const body = {
      expectedVersion: 2,
      revisionId: id,
      decision: 'PUBLISH',
      attestations: [
        {
          assetId: id,
          confirmRights: true,
          rightsRef: 'TEST.1',
          confirmationRef: 'TEST.2',
          rightsTerm: 'FINITE',
          rightsValidUntil: '2027-01-01T10:00:00+10:00',
        },
      ],
    };
    expect(publishBody(body).attestations[0]!.rightsValidUntil).toBe(
      '2027-01-01T00:00:00.000000Z',
    );
    expect(() =>
      publishBody({
        ...body,
        attestations: [
          { ...body.attestations[0], rightsValidUntil: '2027-02-31T10:00:00Z' },
        ],
      }),
    ).toThrow();
    expect(() => revokeBody({ reason: '  reason  ' })).toThrow();
    expect(() => revokeBody({ reason: '   ' })).toThrow();
    expect(() =>
      strictJson(Buffer.from('{"name":1,"\\u006eame":2}')),
    ).toThrow();
    expect(strictJson(Buffer.from('100e-2'))).toBe(1);
    expect(() => strictJson(Buffer.from('1.00000000000000001'))).toThrow();
    expect(() => query('/x?limit=1&limit=2', 'assets')).toThrow();
    expect(() => query('/x?offset=0', 'assets')).toThrow();
    expect(() => idem('abcdefghijklmnop.')).toThrow();
    expect(idem('abcdefghijklmnop')).toBe('abcdefghijklmnop');
    expect(slug('a'.repeat(160))).toBe('a'.repeat(160));
    expect(() => slug('a'.repeat(161))).toThrow();
    const c = {
      v: 1,
      s: 'audit',
      p: id,
      t: '1700000000123456',
      i: id,
    } as const;
    expect(decode(encode(c), 'audit', id)).toEqual(c);
    expect(() => decode(encode(c), 'assets', id)).toThrow();
    expect(() => decode(encode({ ...c, t: '-0' }), 'audit', id)).toThrow();
    expect(timeCursor(c).values).toEqual([19675, 80000123456]);
  });
  it('rejects private properties in public DTO before transmission', () => {
    expect(() =>
      outgoing('PublicListResponse', {
        data: [
          {
            id,
            kind: 'PASSPORT',
            displayName: 'Test',
            downloadPath:
              '/v2/public/catalog/products/test/documents/' + id + '/content',
            storageKey: 'private',
          },
        ],
        meta: { requestId: id },
      }),
    ).toThrow();
  });
});
describe('typed private same-fd storage', () => {
  let temp: string, old: string | undefined;
  beforeEach(async () => {
    old = process.env.FILE_STORAGE_ROOT;
    temp = await mkdtemp(join(tmpdir(), 'stdu-cat03-unit-'));
    process.env.FILE_STORAGE_ROOT = temp;
  });
  afterEach(async () => {
    if (old === undefined) delete process.env.FILE_STORAGE_ROOT;
    else process.env.FILE_STORAGE_ROOT = old;
    await rm(temp, { recursive: true, force: true });
  });
  it('stages and finalizes an exclusive immutable exact original in its own namespace', async () => {
    const s = new CatalogDocumentStorage(),
      p = await s.stage(file);
    await expect(s.readVerified(p.key, p.sha256, p.size)).rejects.toMatchObject(
      { code: 'DEPENDENCY_UNAVAILABLE' },
    );
    await s.commit(p);
    await s.finish(p);
    expect(await s.readVerified(p.key, p.sha256, p.size)).toEqual(file);
    await expect(
      s.assertAvailable([{ key: p.key, size: p.size }]),
    ).resolves.toBeUndefined();
    await expect(
      s.assertAvailable([{ key: p.key, size: p.size + 1 }]),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(
      await readFile(join(temp, 'catalog-document-quarantine', p.key)),
    ).toEqual(file);
    await expect(
      s.readVerified(p.key, Buffer.alloc(32), p.size),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      s.readVerified(p.key, p.sha256, p.size + 1),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(s.rollback(p)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });
  it('only removes a known owned staging receipt on rollback; does not deduplicate', async () => {
    const s = new CatalogDocumentStorage(),
      first = await s.stage(file),
      second = await s.stage(file);
    expect(second.key).not.toBe(first.key);
    await s.commit(first);
    await s.finish(first);
    await s.commit(second);
    await s.rollback(second);
    expect(await s.readVerified(first.key, first.sha256, first.size)).toEqual(
      file,
    );
    await expect(
      s.readVerified(second.key, second.sha256, second.size),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
  it('detects changed bytes and symbolic key, and holds four reservations until release', async () => {
    const s = new CatalogDocumentStorage(),
      p = await s.stage(file);
    await s.commit(p);
    await s.finish(p);
    const target = join(temp, 'catalog-document-quarantine', p.key);
    await chmod(target, 0o600);
    await writeFile(target, Buffer.alloc(p.size, 65));
    await expect(s.readVerified(p.key, p.sha256, p.size)).rejects.toMatchObject(
      { code: 'DEPENDENCY_UNAVAILABLE' },
    );
    const foreign = join(temp, 'unrelated');
    await writeFile(foreign, file);
    const fake = 'a'.repeat(64);
    await symlink(foreign, join(temp, 'catalog-document-quarantine', fake));
    await expect(s.readVerified(fake, p.sha256, p.size)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    const reservations = Array.from({ length: 4 }, () => s.reserveRead());
    try {
      expect(() => s.reserveRead()).toThrow();
    } finally {
      reservations.forEach((x) => x.release());
    }
    const again = s.reserveRead();
    again.release();
  });
  it('fails closed if the owned directory identity changes, preserving unrelated files', async () => {
    const s = new CatalogDocumentStorage(),
      p = await s.stage(file);
    const ns = join(temp, 'catalog-document-quarantine'),
      old = join(temp, 'owned-renamed');
    await rename(ns, old);
    await mkdir(ns, { mode: 0o700 });
    const unrelated = join(ns, p.key);
    await writeFile(unrelated, Buffer.from('other synthetic file'), {
      mode: 0o400,
    });
    await expect(s.commit(p)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    await s.rollback(p);
    expect(await readFile(unrelated, 'utf8')).toBe('other synthetic file');
    await expect(readFile(join(old, '.stage-' + p.key))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
  it('never removes a changed ledger identity; a nonprivate namespace is unavailable', async () => {
    const s = new CatalogDocumentStorage(),
      p = await s.stage(file);
    const ns = join(temp, 'catalog-document-quarantine'),
      ledger = join(ns, '.ledger-' + p.key);
    await rename(ledger, join(ns, '.saved-original-' + p.key));
    await writeFile(ledger, 'other synthetic ledger', { mode: 0o600 });
    await expect(s.rollback(p)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(await readFile(ledger, 'utf8')).toBe('other synthetic ledger');
    await chmod(ns, 0o755);
    await expect(s.stage(file)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });

  async function abandoned(committed = true) {
    const storage = new CatalogDocumentStorage();
    const pending = await storage.stage(file);
    if (committed) await storage.commit(pending);
    await storage.abandon(pending);
    const namespace = join(temp, 'catalog-document-quarantine');
    return {
      key: pending.key,
      sha256: pending.sha256,
      size: pending.size,
      namespace,
      stage: join(namespace, '.stage-' + pending.key),
      final: join(namespace, pending.key),
      ledger: join(namespace, '.ledger-' + pending.key),
    };
  }
  const proof = (decision: LedgerClassification) =>
    vi.fn<(descriptor: LedgerDescriptor) => Promise<LedgerClassification>>(
      async () => decision,
    );
  async function missing(target: string) {
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  }
  it('reconciles an exact committed receipt after restart, never removes its final bytes or other receipts', async () => {
    const p = await abandoned(),
      other = await abandoned(false);
    const original = await lstat(p.final, { bigint: true });
    const restart = new CatalogDocumentStorage();
    const classify = proof('COMMITTED');
    expect(await restart.reconcileLedger(p.key, classify)).toBe(
      'COMMITTED_CLEANED',
    );
    expect(classify).toHaveBeenCalledExactlyOnceWith({
      key: p.key,
      sha256: p.sha256,
      size: p.size,
    });
    await missing(p.stage);
    await missing(p.ledger);
    expect(await restart.readVerified(p.key, p.sha256, p.size)).toEqual(file);
    const remaining = await lstat(p.final, { bigint: true });
    expect(remaining.ino).toBe(original.ino);
    expect(remaining.nlink).toBe(1n);
    expect(await readFile(other.stage)).toEqual(file);
    expect(await readFile(other.ledger)).not.toHaveLength(0);
    classify.mockClear();
    expect(await restart.reconcileLedger(p.key, classify)).toBe('NO_LEDGER');
    expect(classify).not.toHaveBeenCalled();
    expect(await readFile(p.final)).toEqual(file);
  });
  it('cleans only exact verified orphans with a definite ABSENT proof, including stage-only and final-only interruptions', async () => {
    const restart = new CatalogDocumentStorage();
    const classify = proof('ABSENT');
    const unrelated = await abandoned();
    for (const phase of ['STAGE_ONLY', 'BOTH', 'FINAL_ONLY'] as const) {
      const p = await abandoned(phase !== 'STAGE_ONLY');
      if (phase === 'FINAL_ONLY') await unlink(p.stage);
      expect(await restart.reconcileLedger(p.key, classify)).toBe(
        'ORPHAN_CLEANED',
      );
      await missing(p.stage);
      await missing(p.final);
      await missing(p.ledger);
    }
    expect(classify).toHaveBeenCalledTimes(3);
    expect(await readFile(unrelated.final)).toEqual(file);
    expect(await readFile(unrelated.stage)).toEqual(file);
    expect(await readFile(unrelated.ledger)).not.toHaveLength(0);
  });
  it('reconciles a COMMITTED final-only receipt, but retains COMMITTED evidence without the final alias', async () => {
    const restart = new CatalogDocumentStorage();
    const p = await abandoned();
    await unlink(p.stage);
    expect(await restart.reconcileLedger(p.key, proof('COMMITTED'))).toBe(
      'COMMITTED_CLEANED',
    );
    expect(await readFile(p.final)).toEqual(file);
    await missing(p.ledger);
    const q = await abandoned(false);
    const ledger = await readFile(q.ledger);
    expect(await restart.reconcileLedger(q.key, proof('COMMITTED'))).toBe(
      'RETAINED',
    );
    expect(await readFile(q.stage)).toEqual(file);
    expect(await readFile(q.ledger)).toEqual(ledger);
    await missing(q.final);
  });
  it('retains unresolved/failed database proof, no aliases, and invalid caller keys without touching other data', async () => {
    const p = await abandoned();
    const original = await readFile(p.ledger);
    const storage = new CatalogDocumentStorage();
    for (const classify of [
      proof('UNKNOWN'),
      vi.fn(async () => {
        throw new Error('test DB offline');
      }),
    ]) {
      expect(await storage.reconcileLedger(p.key, classify)).toBe('RETAINED');
      expect(classify).toHaveBeenCalledTimes(1);
      expect(await readFile(p.ledger)).toEqual(original);
      expect(await readFile(p.stage)).toEqual(file);
      expect(await readFile(p.final)).toEqual(file);
    }
    const q = await abandoned(false);
    const ledger = await readFile(q.ledger);
    await unlink(q.stage);
    const classify = proof('ABSENT');
    expect(await storage.reconcileLedger(q.key, classify)).toBe('RETAINED');
    for (const key of ['', '../outside', p.key + '\n', p.key.toUpperCase()])
      expect(await storage.reconcileLedger(key, classify)).toBe('RETAINED');
    expect(classify).not.toHaveBeenCalled();
    expect(await readFile(q.ledger)).toEqual(ledger);
  });
  it('requires exact canonical bounded v1 proof; no deletion or DB classification for corrupt descriptors', async () => {
    const p = await abandoned();
    const raw = await readFile(p.ledger, 'utf8');
    const descriptor = JSON.parse(raw);
    const classify = proof('ABSENT');
    const storage = new CatalogDocumentStorage();
    for (const invalid of [
      'not JSON',
      raw + '\n',
      '{"version":1,' + raw.slice(1),
      JSON.stringify({ ...descriptor, version: 2 }),
      JSON.stringify({ ...descriptor, key: 'a'.repeat(64) }),
      JSON.stringify({ ...descriptor, dev: '0' + descriptor.dev }),
      JSON.stringify({ ...descriptor, ino: descriptor.ino + '\n' }),
      JSON.stringify({ ...descriptor, ino: '18446744073709551616' }),
      JSON.stringify({ ...descriptor, ino: '1' }),
      JSON.stringify({ ...descriptor, size: p.size + 1 }),
      JSON.stringify({ ...descriptor, sha256: '0'.repeat(64) }),
      JSON.stringify({ ...descriptor, sha256: descriptor.sha256 + '\n' }),
      JSON.stringify({ ...descriptor, unknown: false }),
      ' '.repeat(513),
    ]) {
      await writeFile(p.ledger, invalid);
      expect(await storage.reconcileLedger(p.key, classify)).toBe('RETAINED');
      expect(await readFile(p.ledger, 'utf8')).toBe(invalid);
      expect(await readFile(p.stage)).toEqual(file);
      expect(await readFile(p.final)).toEqual(file);
    }
    expect(classify).not.toHaveBeenCalled();
  });
  it('retains symlink, extra-hardlink, foreign-inode, changed hash or nonprivate mode for any alias', async () => {
    const storage = new CatalogDocumentStorage();
    const classify = proof('ABSENT');
    // Exact bytes are not proof of ownership when inode differs.
    const replaced = await abandoned();
    await unlink(replaced.stage);
    await writeFile(replaced.stage, file, { mode: 0o400 });
    expect(await storage.reconcileLedger(replaced.key, classify)).toBe(
      'RETAINED',
    );
    expect(await readFile(replaced.stage)).toEqual(file);
    const extra = await abandoned();
    const foreign = join(temp, 'outside-hardlink');
    await link(extra.final, foreign);
    expect(await storage.reconcileLedger(extra.key, classify)).toBe('RETAINED');
    expect(await readFile(foreign)).toEqual(file);
    const extraLedger = await abandoned();
    await link(extraLedger.ledger, join(temp, 'outside-ledger'));
    expect(await storage.reconcileLedger(extraLedger.key, classify)).toBe(
      'RETAINED',
    );
    for (const alias of ['stage', 'final', 'ledger'] as const) {
      const p = await abandoned();
      const target = join(temp, 'outside-' + alias);
      const oldBytes = await readFile(p[alias]);
      await writeFile(target, oldBytes);
      await unlink(p[alias]);
      await symlink(target, p[alias]);
      expect(await storage.reconcileLedger(p.key, classify)).toBe('RETAINED');
      expect((await lstat(p[alias])).isSymbolicLink()).toBe(true);
      expect(await readFile(target)).toEqual(oldBytes);
      const q = await abandoned();
      await chmod(q[alias], 0o644);
      expect(await storage.reconcileLedger(q.key, classify)).toBe('RETAINED');
      expect(await readFile(q[alias])).not.toHaveLength(0);
    }
    const corrupt = await abandoned();
    await chmod(corrupt.final, 0o600);
    await writeFile(corrupt.final, Buffer.alloc(corrupt.size, 65));
    await chmod(corrupt.final, 0o400);
    expect(await storage.reconcileLedger(corrupt.key, classify)).toBe(
      'RETAINED',
    );
    expect(await readFile(corrupt.final)).toEqual(
      Buffer.alloc(corrupt.size, 65),
    );
    expect(classify).not.toHaveBeenCalled();
  });
  it('rechecks every alias, proof and pinned namespace after database classification before removal', async () => {
    const storage = new CatalogDocumentStorage();
    for (const alias of ['stage', 'final', 'ledger'] as const) {
      const p = await abandoned();
      const preserved = join(p.namespace, '.preserved-' + p.key);
      const replaced = Buffer.from('foreign bytes');
      const classify = vi.fn(async () => {
        await rename(p[alias], preserved);
        await writeFile(p[alias], replaced, {
          mode: alias === 'ledger' ? 0o600 : 0o400,
        });
        return 'ABSENT' as const;
      });
      const before = (await readdir(p.namespace)).length;
      expect(await storage.reconcileLedger(p.key, classify)).toBe('RETAINED');
      expect(classify).toHaveBeenCalledTimes(1);
      expect(await readFile(p[alias])).toEqual(replaced);
      expect(await readFile(preserved)).not.toHaveLength(0);
      expect((await readdir(p.namespace)).length).toBe(before + 1);
    }
    const p = await abandoned();
    const moved = join(temp, 'moved-owned-root');
    expect(
      await storage.reconcileLedger(p.key, async () => {
        await rename(p.namespace, moved);
        await mkdir(p.namespace, { mode: 0o700 });
        await writeFile(p.final, 'unrelated', { mode: 0o400 });
        return 'ABSENT';
      }),
    ).toBe('RETAINED');
    expect(await readFile(p.final, 'utf8')).toBe('unrelated');
    expect(await readFile(join(moved, p.key))).toEqual(file);
    expect(await readFile(join(moved, '.stage-' + p.key))).toEqual(file);
    expect(await readFile(join(moved, '.ledger-' + p.key))).not.toHaveLength(0);
  });
});
