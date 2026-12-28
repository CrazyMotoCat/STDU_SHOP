import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogDocumentStorage } from '../src/catalog-document/storage.js';
import { createCat03PrivateBroker } from '../src/catalog-document-worker/broker.js';

// Real private HTTP boundary, synthetic DB capability doubles only. These
// tests prove failure behavior and NEVER represent actual PDF eligibility.
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const secret = randomBytes(32);
const source = Buffer.from('synthetic negative broker fixture');
async function lab() {
  const jobId = randomUUID();
  const scannerQuery = vi.fn(async (sql: string, args?: unknown[]) => {
    if (sql.includes('cat03_claim'))
      return {
        rows: [
          {
            job_id: jobId,
            generation: 1,
            version: 2,
            source_sha256: sha(source),
            source_size_bytes: String(source.length),
            lease_expires_at: new Date(Date.now() + 60_000),
          },
        ],
      };
    if (sql.includes('cat03_readiness')) return { rows: [{ ready: false }] };
    if (sql.includes('cat03_finalize')) {
      // A malformed or untransferred positive must be converted to ERROR,
      // never trusted by this boundary. No ELIGIBLE test double exists.
      const result = JSON.parse(String(args?.[6]));
      expect(result.verdict).toBe('ERROR');
      return { rows: [{ cat03_finalize: null }] };
    }
    throw Error('unexpected scanner query');
  });
  const runtimeQuery = vi.fn(async () => ({
    rows: [
      {
        storage_key: 'a'.repeat(64),
        source_sha256: sha(source),
        source_size_bytes: String(source.length),
      },
    ],
    rowCount: 1,
  }));
  const release = vi.fn();
  const readVerified = vi.fn(async () => Buffer.alloc(source.length, 0x7f)); // intentionally wrong exact bytes
  const reserveRead = vi.fn(() => ({ readVerified, release }));
  const server = createCat03PrivateBroker(
    { query: scannerQuery } as unknown as Pool,
    { query: runtimeQuery } as unknown as Pool,
    { reserveRead } as unknown as CatalogDocumentStorage,
    secret,
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/private/cat03`;
  const req = (
    path: string,
    method = 'POST',
    body?: string,
    lease?: string,
    auth = true,
  ) =>
    fetch(base + path, {
      method,
      headers: {
        ...(auth ? { 'x-cat03-worker-token': secret.toString('hex') } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(lease ? { 'x-cat03-lease-token': lease } : {}),
      },
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
    });
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return {
    req,
    close,
    jobId,
    scannerQuery,
    runtimeQuery,
    reserveRead,
    readVerified,
    release,
  };
}

describe('CAT-03 private broker fail-closed protocol (no positive DB mock)', () => {
  it('anonymous token cannot discover jobs or query private DB', async () => {
    const x = await lab();
    try {
      const r = await x.req('/claim', 'POST', '{}', undefined, false);
      expect(r.status).toBe(404);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(x.scannerQuery).not.toHaveBeenCalled();
      expect(x.runtimeQuery).not.toHaveBeenCalled();
    } finally {
      await x.close();
    }
  });
  it('authenticated malformed readiness clears instead of retaining a lease', async () => {
    const x = await lab();
    try {
      const duplicate =
        '{"signatureSetFingerprint":null,"signatureSetFingerprint":null,"signatureDbDate":null}';
      const r = await x.req('/readiness', 'POST', duplicate);
      expect(r.status).toBe(400);
      expect(x.scannerQuery).toHaveBeenCalledWith(
        'SELECT cat03_readiness(NULL,NULL)',
      );
    } finally {
      await x.close();
    }
  });
  it('incorrect private bytes never transfer, capability is single-use, invalid later positive closes with ERROR', async () => {
    const x = await lab();
    try {
      const claim = await x.req('/claim', 'POST', '{}');
      expect(claim.status).toBe(200);
      const receipt = await claim.json();
      expect(receipt.jobId).toBe(x.jobId);
      expect(receipt.sha256).toBe(sha(source).toString('hex'));
      const path = '/leases/' + x.jobId;
      const bad = await x.req(
        path + '/content',
        'GET',
        undefined,
        receipt.leaseToken,
      );
      expect(bad.status).toBe(503);
      expect((await bad.arrayBuffer()).byteLength).toBe(0);
      expect(x.readVerified).toHaveBeenCalledTimes(1);
      expect(x.release).toHaveBeenCalledTimes(1);
      expect(
        (await x.req(path + '/content', 'GET', undefined, receipt.leaseToken))
          .status,
      ).toBe(409);
      expect(x.readVerified).toHaveBeenCalledTimes(1);
      const finalize = await x.req(
        path + '/finalize',
        'POST',
        '{"verdict":"ELIGIBLE"}',
        receipt.leaseToken,
      );
      expect(finalize.status).toBe(409);
      const attempted = x.scannerQuery.mock.calls.find(([sql]) =>
        sql.includes('cat03_finalize'),
      );
      expect(attempted).toBeDefined();
      expect(JSON.parse(String(attempted?.[1]?.[6]))).toMatchObject({
        verdict: 'ERROR',
        reason: 'BYTE_INTEGRITY_MISMATCH',
      });
      expect(
        (await x.req(path + '/finalize', 'POST', '{}', receipt.leaseToken))
          .status,
      ).toBe(404);
    } finally {
      await x.close();
    }
  });
});
