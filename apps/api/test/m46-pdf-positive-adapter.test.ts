import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request, type ClientRequest, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaDatabase } from '../src/database/database.module.js';
import type { PrivateFileStorage } from '../src/storage/private-file-storage.js';
import type { Pool } from 'pg';
import {
  requirePdfPositive,
  pdfFixtures,
  sealedPdfSource,
  checkPositiveClaim,
  pdfCandidate,
  pdfCanonical,
  pdfDigest,
  rawSourceHost,
  type PositiveClaim,
} from '../src/scan-worker/m46-pdf-positive.js';
import {
  runPdfPositiveRaw,
  validatePositiveReceipt,
} from '../src/scan-worker/m46-pdf-positive-raw.js';
import {
  parsePdfPositiveScanRequest,
  PdfPositiveScanStreamServer,
} from '../src/inquiries/pdf-positive-scan-stream.server.js';

const configured = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  M46_ISOLATED_SCAN: 'v1',
  M46_PDF_POSITIVE: 'sealed-synthetic-v1',
  SEC_API_02_SYNTHETIC_SCAN_ENABLED: 'false',
};
const fixtureId = 'pdf-text-1-two-pages-v1',
  fixture = pdfFixtures[fixtureId];
function makeClaim(): PositiveClaim {
  const now = Date.now() - 1000;
  return {
    job_id: randomUUID(),
    source_document_id: randomUUID(),
    inquiry_id: randomUUID(),
    fixture_id: fixtureId,
    expected_sha256: Buffer.from(fixture.sha, 'hex'),
    expected_size_bytes: String(fixture.size),
    profile_limit_bytes: '1048576',
    source_mime: 'application/pdf',
    job_version: 2,
    claimed_ms: String(now),
    lease_expires_at: new Date(now + 240000),
    corpus_generation: '2',
    health_epoch: '3',
    scanner_fingerprint: Buffer.alloc(32, 1),
    scanner_instance: '12345678-1234-1234-1234-123456789abc:7:8',
  };
}
function enableEnv() {
  for (const [k, v] of Object.entries(configured)) vi.stubEnv(k, v);
  for (const k of [
    'M46_PDF_DB_DRY',
    'M46_PDF_DB_CONTRACT_TEST',
    'M46_PDF_POSITIVE_CONTRACT_TEST',
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
  ])
    vi.stubEnv(k, undefined);
  vi.stubEnv(
    'STAFF_DATABASE_URL',
    'postgresql://stdu_runtime:unit-only@127.0.0.1/stdu_m46_isolated',
  );
}
function validRequest() {
  const job = randomUUID(),
    token = randomBytes(32).toString('base64url');
  const headers = {
    'x-scan-lease-token': token,
    'x-scan-job-version': '1',
    'content-length': '0',
  };
  return {
    job,
    token,
    req: {
      method: 'POST',
      url: '/internal/inquiry-pdf-positive-scan/jobs/' + job + '/content',
      headers,
      headersDistinct: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k, [v]]),
      ),
    },
  };
}
type ParsedInput = Parameters<typeof parsePdfPositiveScanRequest>[0];
const parse = (r: ParsedInput) => parsePdfPositiveScanRequest(r);
function within<T>(p: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('listener test timed out')),
        2000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
afterEach(() => vi.unstubAllEnvs());

describe('isolated sealed PDF adapter negative boundaries (unit, no positive claim or grant)', () => {
  it('requires explicit development test flag and refuses every other mode', () => {
    expect(() => requirePdfPositive(configured)).not.toThrow();
    for (const [key, value] of Object.entries({
      APP_ENV: 'production',
      NODE_ENV: 'production',
      M46_ISOLATED_SCAN: 'no',
      M46_PDF_POSITIVE: 'v1',
      M46_PDF_DB_DRY: 'synthetic-observation-only',
      M46_PDF_DB_CONTRACT_TEST: 'v1',
      M46_PDF_POSITIVE_CONTRACT_TEST: 'controlled-db-only',
      M46_HANDOFF_ISOLATED: 'v1',
      M46_FINAL_ISOLATED: 'v1',
      SEC_API_02_SYNTHETIC_SCAN_ENABLED: 'true',
      PGHOST: 'remote.invalid',
      PGPORT: '5544',
      PGOPTIONS: '-c search_path=public',
      PGSERVICE: 'unexpected',
      PGSSLMODE: 'require',
    }))
      expect(() => requirePdfPositive({ ...configured, [key]: value })).toThrow(
        'ISOLATED_PDF_POSITIVE_REQUIRED',
      );
    expect(() => requirePdfPositive({})).toThrow();
    expect(
      rawSourceHost({
        ...configured,
        M46_PDF_POS_RAW_DATABASE_URL:
          'postgresql://stdu_m46_pdf_pos_scan_test:unit-only@m46-postgres/stdu_m46_isolated',
      }),
    ).toBe('m46-api-stream');
    expect(
      rawSourceHost({
        ...configured,
        M46_PDF_POS_RAW_DATABASE_URL:
          'postgresql://stdu_m46_pdf_pos_scan_test:unit-only@127.0.0.1/stdu_m46_isolated',
      }),
    ).toBe('127.0.0.1');
    for (const uri of [
      'postgresql://stdu_m46_pdf_scan_test:unit-only@m46-postgres/stdu_m46_isolated',
      'postgresql://stdu_m46_pdf_pos_scan_test:unit-only@remote.invalid/stdu_m46_isolated',
      'postgresql://stdu_m46_pdf_pos_scan_test:unit-only@m46-postgres/stdu_m46_isolated?sslmode=disable',
    ])
      expect(() =>
        rawSourceHost({ ...configured, M46_PDF_POS_RAW_DATABASE_URL: uri }),
      ).toThrow();
  });
  it('only accepts exact two sealed source descriptors and a bounded live claim', () => {
    const c = makeClaim();
    expect(sealedPdfSource(c.expected_sha256, BigInt(fixture.size))).toBe(true);
    expect(sealedPdfSource(c.expected_sha256, BigInt(fixture.size) + 1n)).toBe(
      false,
    );
    expect(sealedPdfSource(Buffer.alloc(32), BigInt(fixture.size))).toBe(false);
    const check = (patch: Partial<PositiveClaim>) =>
      checkPositiveClaim({ ...c, ...patch }, c.source_document_id);
    expect(check({}).size).toBe(fixture.size);
    for (const patch of [
      { source_document_id: randomUUID() },
      { expected_sha256: Buffer.alloc(32) },
      { expected_size_bytes: '968' },
      { profile_limit_bytes: '1048577' },
      { fixture_id: '__proto__' },
      { source_mime: 'text/csv' },
      { claimed_ms: String(Date.now() + 1_000_000) },
      { lease_expires_at: new Date(Date.now() + 20) },
      { job_version: 2147483647 },
    ])
      expect(() => check(patch)).toThrow();
  });
  it('requires complete closed positive receipt bound to exact claim and raw body; never equates dry or foreign proof with success', () => {
    const c = makeClaim(),
      checked = checkPositiveClaim(c, c.source_document_id),
      raw = pdfCandidate({ schema: 'unit-only' });
    const body = {
      schema: 'm46-pdf-db-positive-receipt-v1',
      authority: 'SEALED_PDF_SCAN_ONLY',
      profile: 'PDF-TEXT-1',
      policy: 'spec-processing-v1',
      job_id: c.job_id,
      document_id: c.source_document_id,
      inquiry_id: c.inquiry_id,
      fixture_id: c.fixture_id,
      source_sha256: fixture.sha,
      source_size: fixture.size,
      raw_body_sha256: JSON.parse(raw).body_sha256 as string,
      verifier_body_sha256: '2'.repeat(64),
      manifest_sha256: '3'.repeat(64),
      corpus_generation: checked.corpusGeneration,
      health_epoch: checked.healthEpoch,
      scanner_instance: c.scanner_instance,
      scanner_fingerprint: c.scanner_fingerprint.toString('hex'),
      completed_job_version: c.job_version,
      current_job_version: c.job_version + 1,
      job_status: 'COMPLETE',
      source_state: 'CLEAN',
      closed_at_ms: Date.now(),
    };
    const mk = (patch: Record<string, unknown>) => {
      const b = { ...body, ...patch };
      return { ...b, receipt_sha256: pdfDigest(pdfCanonical(b)) };
    };
    expect(validatePositiveReceipt(mk({}), c, checked, raw)).toBe(true);
    for (const patch of [
      { authority: 'NONE' },
      { source_state: 'SCAN_ERROR' },
      { source_size: 1 },
      { job_id: randomUUID() },
      { document_id: randomUUID() },
      { raw_body_sha256: '4'.repeat(64) },
      { completed_job_version: 1 },
      { current_job_version: 4 },
      { scanner_fingerprint: '5'.repeat(64) },
      { closed_at_ms: checked.expiry },
      { unexpected: 'private' },
    ])
      expect(validatePositiveReceipt(mk(patch), c, checked, raw)).toBe(false);
    expect(
      validatePositiveReceipt(
        { ...mk({}), receipt_sha256: '9'.repeat(64) },
        c,
        checked,
        raw,
      ),
    ).toBe(false);
  });
  it('private route parser requires canonical token/version, exact method/path and unique no-body framing', () => {
    const { job, token, req } = validRequest();
    expect(parse(req)).toMatchObject({
      job,
      version: 1,
      tokenHash: createHash('sha256').update(token, 'base64url').digest(),
    });
    for (const patch of [
      { method: 'GET' },
      { url: req.url + '?x=1' },
      { url: req.url.replace('inquiry-pdf-positive-scan', 'inquiry-scan') },
      { url: req.url.replace(job, 'bad') },
    ])
      expect(parse({ ...req, ...patch })).toBeNull();
    for (const [key, val] of [
      ['x-scan-lease-token', 'a'.repeat(43)],
      ['x-scan-job-version', '01'],
      ['x-scan-job-version', '2147483648'],
      ['content-length', '1'],
      ['transfer-encoding', 'chunked'],
      ['content-encoding', 'gzip'],
      ['expect', '100-continue'],
    ] as const)
      expect(
        parse({
          ...req,
          headers: { ...req.headers, [key]: val },
          headersDistinct: { ...req.headersDistinct, [key]: [val] },
        }),
      ).toBeNull();
    expect(
      parse({
        ...req,
        headersDistinct: {
          ...req.headersDistinct,
          'x-scan-lease-token': [token, token],
        },
      }),
    ).toBeNull();
    expect(
      parse({
        ...req,
        headersDistinct: {
          ...req.headersDistinct,
          'content-length': ['0', '0'],
        },
      }),
    ).toBeNull();
  });
  it('never sends claim IO under disabled profile or already cancelled run', async () => {
    const query = vi.fn(),
      pool = { query } as unknown as Pool;
    vi.stubEnv('M46_PDF_POSITIVE', undefined);
    await expect(
      runPdfPositiveRaw(pool, randomUUID(), new AbortController().signal),
    ).rejects.toThrow();
    enableEnv();
    const abort = new AbortController();
    abort.abort();
    await expect(
      runPdfPositiveRaw(pool, randomUUID(), abort.signal),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
  it('listener remains dormant outside explicit profile and denies unsafe DB role before binding', async () => {
    const query = vi.fn(async (statement: TemplateStringsArray) => {
      expect(String(statement)).toContain('session_user');
      return [{ db: 'stdu_m46_isolated', ok: false }];
    });
    const db = { $queryRaw: query } as unknown as PrismaDatabase;
    const server = new PdfPositiveScanStreamServer(
      db,
      {} as PrivateFileStorage,
    );
    vi.stubEnv('M46_PDF_POSITIVE', undefined);
    await server.onApplicationBootstrap();
    expect(query).not.toHaveBeenCalled();
    expect(() => server.port).toThrow();
    enableEnv();
    await expect(server.onApplicationBootstrap()).rejects.toThrow(
      'ISOLATED_PDF_POSITIVE_REQUIRED',
    );
    expect(() => server.port).toThrow();
    const [statement] = query.mock.calls[0] ?? [];
    expect(String(statement)).toContain('m46.pdf_positive_snapshot(uuid)');
    expect(String(statement)).toContain(
      'm46.pdf_positive_record_verifier(text)',
    );
  });
  it('destroys a late private source stream after actual socket disconnect without reading any bytes', async () => {
    enableEnv();
    const c = makeClaim();
    const descriptor = {
      sourceDocumentId: c.source_document_id,
      sourceStorageKey: 'a'.repeat(64),
      sourceSha256: c.expected_sha256,
      sourceSizeBytes: BigInt(fixture.size),
      budgetMs: 25000,
    };
    const db = {
      $queryRaw: async () => [{ db: 'stdu_m46_isolated', ok: true }],
      $transaction: async (fn: (tx: object) => Promise<unknown>) =>
        fn({ $executeRaw: async () => 0, $queryRaw: async () => [descriptor] }),
    } as unknown as PrismaDatabase;
    let entered!: (signal: AbortSignal) => void;
    const openSignal = new Promise<AbortSignal>((r) => {
      entered = r;
    });
    let release!: (r: Readable) => void;
    const late = new Promise<Readable>((r) => {
      release = r;
    });
    const storage = {
      openInquiryQuarantineForScan: (
        _key: string,
        _sha: Uint8Array,
        _size: bigint,
        s: AbortSignal,
      ) => {
        entered(s);
        return late;
      },
    } as unknown as PrivateFileStorage;
    const listener = new PdfPositiveScanStreamServer(db, storage);
    let reads = 0;
    const lateStream = new Readable({
      read() {
        reads++;
        this.push(null);
      },
    });
    let client: ClientRequest | undefined;
    try {
      await listener.onApplicationBootstrap();
      expect(listener.port).toBe(9012);
      const server = Reflect.get(listener, 'server') as Server;
      const closed = new Promise<void>((r) =>
        server.once('request', (_req, res) => res.once('close', r)),
      );
      const { req } = validRequest();
      client = request({
        host: '127.0.0.1',
        port: listener.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      });
      client.on('error', () => {});
      client.end();
      const signal = await within(openSignal);
      client.destroy();
      await within(closed);
      expect(signal.aborted).toBe(true);
      const disposed = new Promise<void>((r) => lateStream.once('close', r));
      release(lateStream);
      await within(disposed);
      expect(lateStream.destroyed).toBe(true);
      expect(reads).toBe(0);
    } finally {
      client?.destroy();
      release(lateStream);
      lateStream.destroy();
      await listener.onApplicationShutdown();
    }
  });
});
