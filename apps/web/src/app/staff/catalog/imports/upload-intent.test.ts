import { describe, expect, it } from 'vitest';
import {
  activeUploadActor,
  newUploadIntent,
  sameUploadIntent,
  sameUploadScope,
  uploadIdentity,
  uploadSessionTag,
  validUploadReceipt,
} from './upload-intent';

const actorA = '10000000-0000-4000-8000-000000000001';
const actorB = '10000000-0000-4000-8000-000000000002';
const file = (bytes = 'a,b\n1,2', name = 'a.csv', type = 'text/csv') =>
  new File([bytes], name, { type });

describe('R1-006 local upload intent', () => {
  it('uses exact bytes and submitted filename/MIME, not file identity or mtime', async () => {
    const first = await uploadIdentity(file(), 'UTF-8', ',');
    const reselected = await uploadIdentity(
      new File(['a,b\n1,2'], 'a.csv', { type: 'text/csv', lastModified: 1 }),
      'UTF-8',
      ',',
    );
    expect(first).toEqual(reselected);
    expect(first.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    for (const changed of [
      file('a,b\n1,3'),
      file(undefined, 'b.csv'),
      file(undefined, undefined, 'application/csv'),
    ]) {
      expect(
        (await uploadIdentity(changed, 'UTF-8', ',')).fingerprint,
      ).not.toBe(first.fingerprint);
    }
  });
  it('CSV options change intent; XLSX never includes CSV options', async () => {
    const first = await uploadIdentity(file(), 'UTF-8', ',');
    expect(
      (await uploadIdentity(file(), 'WINDOWS-1251', ',')).fingerprint,
    ).not.toBe(first.fingerprint);
    expect((await uploadIdentity(file(), 'UTF-8', ';')).fingerprint).not.toBe(
      first.fingerprint,
    );
    expect((await uploadIdentity(file(), 'UTF-8', '')).fingerprint).not.toBe(
      first.fingerprint,
    );
    const xlsx = file(
      'synthetic bytes',
      'book.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(await uploadIdentity(xlsx, 'UTF-8', ',')).toEqual(
      await uploadIdentity(xlsx, 'WINDOWS-1251', ';'),
    );
  });
  it('rejects empty or oversized file before fingerprinting', async () => {
    await expect(uploadIdentity(file(''), 'UTF-8', '')).rejects.toThrow();
    const oversized = new File(
      [new Uint8Array(10 * 1024 * 1024 + 1)],
      'big.csv',
    );
    await expect(uploadIdentity(oversized, 'UTF-8', '')).rejects.toThrow();
  });
  it('scope binds exact actor and session-tag, allowing same unresolved fingerprint only', async () => {
    const tokenA = Buffer.alloc(32, 1).toString('base64url');
    const tokenB = Buffer.alloc(32, 2).toString('base64url');
    const sessionTag = await uploadSessionTag(tokenA);
    expect(sessionTag).not.toBe(tokenA);
    expect(sessionTag).toBe(await uploadSessionTag(tokenA));
    const scope = { actorId: actorA, sessionTag };
    const nextSession = {
      actorId: actorA,
      sessionTag: await uploadSessionTag(tokenB),
    };
    const nextActor = { ...scope, actorId: actorB };
    const attempt = newUploadIntent(scope, 'fingerprint');
    expect(attempt.key).toMatch(/^[a-f0-9-]{36}$/);
    expect(sameUploadIntent(attempt, scope, 'fingerprint')).toBe(true);
    expect(sameUploadIntent(attempt, scope, 'different')).toBe(false);
    expect(sameUploadScope(scope, nextActor)).toBe(false);
    expect(sameUploadIntent(attempt, nextSession, 'fingerprint')).toBe(false);
    expect(newUploadIntent(scope, 'fingerprint').key).not.toBe(attempt.key);
    await expect(uploadSessionTag('invalid')).rejects.toThrow();
    await expect(uploadSessionTag('B'.repeat(43))).rejects.toThrow();
    // A noncanonical pad-bit alias decodes to the same 32 bytes but must fail.
    const alias = tokenA.slice(0, -1) + 'F';
    expect(Buffer.from(alias, 'base64url')).toEqual(
      Buffer.from(tokenA, 'base64url'),
    );
    await expect(uploadSessionTag(alias)).rejects.toThrow();
  });
  it('requires a valid active actor', () => {
    const profile = {
      id: actorA,
      state: 'ACTIVE',
      passwordChangeRequired: false,
    };
    expect(activeUploadActor(profile)).toBe(actorA);
    expect(
      activeUploadActor({ ...profile, passwordChangeRequired: true }),
    ).toBe(null);
    expect(activeUploadActor({ ...profile, id: 'not-an-id' })).toBe(null);
    expect(activeUploadActor({ ...profile, state: 'DISABLED' })).toBe(null);
  });
  const sha = 'a'.repeat(64);
  const expected = {
    contentSha256: sha,
    sourceFormat: 'CSV',
    sourceEncoding: 'UTF-8',
    explicitDelimiter: ';',
  };
  const receipt = {
    data: {
      id: actorB,
      state: 'SOURCE_READY',
      sourceFormat: 'CSV',
      sourceEncoding: 'UTF-8',
      sourceDelimiter: ';',
      sourceSha256: sha,
      originalFilename: 'valid.csv',
      parserVersion: '1.0.0',
      uploadedAt: '2026-01-02T03:04:05.000Z',
      version: 1,
      mappingVersion: 0,
      rowCounts: {
        total: 2,
        sourceInvalid: 0,
        header: 1,
        ignored: 0,
        invalid: 0,
        ready: 1,
        applied: 0,
        held: 0,
        rejected: 0,
      },
      sourceParseIssues: [],
    },
    meta: { requestId: actorA },
  };
  it('requires complete frozen upload receipt with exact source hash', () => {
    expect(validUploadReceipt(receipt, expected)).toBe(true);
    expect(
      validUploadReceipt(receipt, {
        ...expected,
        contentSha256: 'b'.repeat(64),
      }),
    ).toBe(false);
    expect(validUploadReceipt(null, expected)).toBe(false);
    expect(validUploadReceipt({ data: receipt.data }, expected)).toBe(false);
    for (const key of Object.keys(receipt.data)) {
      const partial = { ...receipt.data } as Record<string, unknown>;
      delete partial[key];
      expect(
        validUploadReceipt({ ...receipt, data: partial }, expected),
        key,
      ).toBe(false);
    }
    const partialIdentity = {
      id: actorB,
      state: 'SOURCE_READY',
      version: 1,
      mappingVersion: 0,
      sourceSha256: sha,
    };
    expect(
      validUploadReceipt({ ...receipt, data: partialIdentity }, expected),
    ).toBe(false);
  });
  it('rejects unknown state, malformed nested DTO, calendar rollover and extra fields', () => {
    for (const change of [
      { state: 'NOT_A_FROZEN_STATE' },
      { version: 0 },
      { mappingVersion: -1 },
      { uploadedAt: '2026-02-31T12:00:00Z' },
      { uploadedAt: '2026-01-02' },
      { parserVersion: 'x'.repeat(33) },
      { originalFilename: 'x'.repeat(256) },
      { sourceSha256: 'A'.repeat(64) },
      { sourceFormat: 'CSV', sourceEncoding: null },
      { sourceFormat: 'XLSX' },
      { rowCounts: { total: 2 } },
      { rowCounts: { ...receipt.data.rowCounts, ready: -1 } },
      { rowCounts: { ...receipt.data.rowCounts, ready: 1.5 } },
      { rowCounts: { ...receipt.data.rowCounts, extra: 0 } },
      { sourceParseIssues: [{ field: 'f', code: 'c', unexpected: 'raw' }] },
      { sourceParseIssues: [{ field: 'f', code: 'c'.repeat(65) }] },
      {
        sourceParseIssues: Array.from({ length: 257 }, () => ({
          field: 'f',
          code: 'c',
        })),
      },
      { internalStorageKey: 'not-public' },
    ]) {
      expect(
        validUploadReceipt(
          { ...receipt, data: { ...receipt.data, ...change } },
          expected,
        ),
        JSON.stringify(change).slice(0, 90),
      ).toBe(false);
    }
    for (const meta of [
      {},
      { requestId: 'invalid' },
      { requestId: actorA, pageSize: 101 },
      { requestId: actorA, nextCursor: 1 },
      { requestId: actorA, internal: true },
    ]) {
      expect(validUploadReceipt({ ...receipt, meta }, expected)).toBe(false);
    }
  });
  it('accepts all progressed frozen replay states and XLSX null options', () => {
    for (const state of [
      'SOURCE_READY',
      'SOURCE_PARTIAL',
      'MAPPED',
      'PREVIEWING',
      'PREVIEW_READY',
      'PREVIEW_PARTIAL',
      'COMPLETED',
      'COMPLETED_WITH_ISSUES',
    ]) {
      expect(
        validUploadReceipt(
          {
            ...receipt,
            data: { ...receipt.data, state, version: 8, mappingVersion: 2 },
          },
          expected,
        ),
        state,
      ).toBe(true);
    }
    expect(
      validUploadReceipt(
        {
          ...receipt,
          data: {
            ...receipt.data,
            sourceFormat: 'XLSX',
            sourceEncoding: null,
            sourceDelimiter: null,
            originalFilename: 'valid.xlsx',
            state: 'COMPLETED_WITH_ISSUES',
            sourceParseIssues: [
              { field: 'source', code: 'SYNTHETIC', message: 'bounded' },
            ],
            uploadedAt: '2024-02-29T12:34:56.123+10:00',
          },
        },
        {
          ...expected,
          sourceFormat: 'XLSX',
          sourceEncoding: null,
          explicitDelimiter: null,
        },
      ),
    ).toBe(true);
  });
  it('binds a full receipt to the exact submitted format, explicit encoding and delimiter; auto allows valid inference', async () => {
    expect(
      validUploadReceipt(
        {
          ...receipt,
          data: {
            ...receipt.data,
            sourceFormat: 'XLSX',
            sourceEncoding: null,
            sourceDelimiter: null,
          },
        },
        expected,
      ),
    ).toBe(false);
    expect(
      validUploadReceipt(
        {
          ...receipt,
          data: { ...receipt.data, sourceEncoding: 'WINDOWS-1251' },
        },
        expected,
      ),
    ).toBe(false);
    expect(
      validUploadReceipt(
        { ...receipt, data: { ...receipt.data, sourceDelimiter: ',' } },
        expected,
      ),
    ).toBe(false);
    expect(
      validUploadReceipt(
        { ...receipt, data: { ...receipt.data, sourceDelimiter: ',' } },
        { ...expected, explicitDelimiter: null },
      ),
    ).toBe(true);
    // Server normalizes filename; do not compare unnormalized filename strings.
    expect(
      validUploadReceipt(
        {
          ...receipt,
          data: { ...receipt.data, originalFilename: 'normalized.csv' },
        },
        expected,
      ),
    ).toBe(true);
    const auto = await uploadIdentity(
      file(undefined, 'valid.csv '),
      'WINDOWS-1251',
      ';',
    );
    expect(auto.sourceFormat).toBe('CSV');
    expect(auto.sourceEncoding).toBe('UTF-8'); // current form submits no CSV options for trailing-space filename
    expect(auto.explicitDelimiter).toBe(null);
  });
});
