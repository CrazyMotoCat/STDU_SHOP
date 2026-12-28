import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  assertScannerReady,
  ScanError,
  scanM46ExactOriginal,
  type Attestation,
  type Failure,
} from './m46-clamd.js';
import { CSV_PROFILE } from './m46-profile.js';
import {
  connectIsolated,
  fetchPrivateSource,
  resourceSnapshot,
  SCAN_ENDPOINT,
  uuid,
} from './m46-runtime.js';

interface Claim {
  job_id: string;
  source_document_id: string;
  expected_sha256: Buffer;
  expected_size_bytes: string;
  profile_limit_bytes: string;
  job_version: number;
  lease_expires_at: Date;
  source_mime: string;
}
type Result = 'CLEAN' | 'REJECTED' | 'SCAN_ERROR' | 'RETRY';
interface Attempt {
  result: Result;
  failure: Failure | null;
  start: Attestation | null;
  end: Attestation | null;
  observed: Buffer | null;
  size: number | null;
}
async function scan(
  pool: Pool,
  job: Claim,
  token: string,
  tokenHash: Buffer,
  signal: AbortSignal,
): Promise<Attempt> {
  const size = Number(job.expected_size_bytes),
    max = Number(job.profile_limit_bytes);
  const failed: Attempt = {
    result: 'SCAN_ERROR',
    failure: 'SOURCE_MISMATCH',
    start: null,
    end: null,
    observed: null,
    size: null,
  };
  if (
    !uuid.test(job.job_id) ||
    !uuid.test(job.source_document_id) ||
    !Number.isSafeInteger(job.job_version) ||
    job.job_version < 1 ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > max ||
    !Number.isSafeInteger(max) ||
    max > 50 * 1024 * 1024 ||
    !Buffer.isBuffer(job.expected_sha256) ||
    job.expected_sha256.length !== 32 ||
    !(job.lease_expires_at instanceof Date) ||
    !Number.isFinite(job.lease_expires_at.getTime()) ||
    job.lease_expires_at.getTime() <= Date.now()
  )
    return failed;
  try {
    const observed = await scanM46ExactOriginal(
      SCAN_ENDPOINT,
      { sha: job.expected_sha256, size, mime: job.source_mime },
      (s) => fetchPrivateSource(job.job_id, job.job_version, token, size, s),
      resourceSnapshot,
      signal,
    );
    signal.throwIfAborted();
    let result: Result = 'SCAN_ERROR',
      failure: Failure | null = 'ENCRYPTED_OR_UNSCANNABLE';
    if (observed.reply === 'DETECTION') {
      result = 'REJECTED';
      failure = null;
    } else if (observed.profileMatches && job.source_mime === 'text/csv') {
      // Only bind an independently verified, exact-scope proof. The worker
      // cannot write the independent proof, issue a grant or assert user intent.
      const pin = await pool.query<{ ok: boolean }>(
        'SELECT m46.pin_scan_profile($1::uuid,$2::integer,$3::bytea,$4::text,$5::bytea,$6::bigint) AS ok',
        [
          job.job_id,
          job.job_version,
          tokenHash,
          CSV_PROFILE,
          observed.observed,
          observed.size,
        ],
      );
      if (pin.rows[0]?.ok === true) {
        result = 'CLEAN';
        failure = null;
      }
    }
    return {
      result,
      failure,
      start: observed.start,
      end: observed.end,
      observed: observed.observed,
      size: observed.size,
    };
  } catch (e) {
    const err =
      e instanceof ScanError
        ? e
        : signal.aborted
          ? new ScanError('SCAN_TIMEOUT', true)
          : new ScanError('SCANNER_UNAVAILABLE', true);
    return {
      ...failed,
      result: err.retryable ? 'RETRY' : 'SCAN_ERROR',
      failure: err.code,
    };
  }
}
async function run(pool: Pool, signal: AbortSignal) {
  await assertScannerReady(SCAN_ENDPOINT, resourceSnapshot, signal);
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token, 'base64url').digest();
  const { rows } = await pool.query<Claim>(
    'SELECT * FROM public.inquiry_scan_claim($1::bytea,$2::uuid)',
    [tokenHash, randomUUID()],
  );
  if (!rows.length) return 'NO_JOB';
  if (rows.length !== 1) throw new Error('CLAIM_COUNT');
  const job = rows[0]!,
    startTime = performance.now();
  // Claim's fixed 240s lease reserves the last 60s for abort/finalize.
  const millisToMargin =
    new Date(job.lease_expires_at).getTime() - Date.now() - 60_000;
  const eligibleMs = Number.isFinite(millisToMargin)
    ? Math.min(180_000, Math.max(0, Math.floor(millisToMargin)))
    : 0;
  const deadline = AbortSignal.any([
    signal,
    eligibleMs > 0 ? AbortSignal.timeout(eligibleMs) : AbortSignal.abort(),
  ]);
  const a = await scan(pool, job, token, tokenHash, deadline);
  const duration = Math.floor(performance.now() - startTime);
  if (deadline.aborted || duration > 180000) {
    a.result = 'RETRY';
    a.failure = 'SCAN_TIMEOUT';
  }
  const p = a.end ?? a.start;
  const signed: { [key: string]: string | number | boolean | null } = {
    jobId: job.job_id,
    sourceDocumentId: job.source_document_id,
    completedJobVersion: job.job_version,
    leaseTokenHash: tokenHash.toString('hex'),
    sourceSha256: job.expected_sha256.toString('hex'),
    sourceSizeBytes: job.expected_size_bytes,
    result: a.result,
    failureCode: a.failure,
    engineVersion: p?.engine ?? null,
    signatureDatabaseVersion: p?.dbVersion ?? null,
    signatureDatabaseDate: p?.dbDate.toISOString() ?? null,
    signatureSetFingerprint: p?.fingerprint.toString('hex') ?? null,
    signatureAgeSeconds: p?.age ?? null,
    startReady: a.start !== null,
    endReady: a.end !== null,
    scanDurationMs: Math.min(180000, duration),
  };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(signed, Object.keys(signed).sort()))
    .digest();
  const result = await pool.query(
    'SELECT * FROM public.inquiry_scan_finalize($1::uuid,$2::integer,$3::bytea,$4::text,$5::text,$6::bytea,$7::bigint,' +
      '$8::text,$9::text,$10::timestamptz,$11::bytea,$12::integer,$13::boolean,' +
      '$14::text,$15::text,$16::timestamptz,$17::bytea,$18::integer,$19::boolean,$20::integer,$21::bytea,$22::uuid)',
    [
      job.job_id,
      job.job_version,
      tokenHash,
      a.result,
      a.failure,
      a.observed,
      a.size,
      a.start?.engine ?? null,
      a.start?.dbVersion ?? null,
      a.start?.dbDate ?? null,
      a.start?.fingerprint ?? null,
      a.start?.age ?? null,
      a.start !== null,
      a.end?.engine ?? null,
      a.end?.dbVersion ?? null,
      a.end?.dbDate ?? null,
      a.end?.fingerprint ?? null,
      a.end?.age ?? null,
      a.end !== null,
      signed.scanDurationMs,
      fingerprint,
      randomUUID(),
    ],
  );
  if (result.rowCount !== 1) throw new Error('FINALIZE_FAILED');
  // Report only the stored transition, never a successful scanner candidate.
  const row = result.rows[0] as Record<string, unknown>;
  if (a.result === 'CLEAN' || a.result === 'REJECTED') {
    if (row.source_state !== a.result || row.job_status !== 'COMPLETE')
      throw new Error('FINALIZE_REFUSED');
  }
  return a.result;
}
async function main() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const pool = await connectIsolated('worker');
  try {
    process.stdout.write((await run(pool, controller.signal)) + '\n');
  } finally {
    await pool.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
main().catch(() => {
  process.stderr.write(
    'M46 isolated scanner unavailable or finalization refused.\n',
  );
  process.exitCode = 1;
});
