// Independent positive raw observation over real one-shot fenced sealed bytes, never verifier or grant.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import { verifyStreamTrailer, ScanError } from './m46-clamd.js';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import {
  scanM46ExactOriginal,
  type Attestation,
  type Snapshot,
} from './m46-clamd.js';
import { resourceSnapshot, SCAN_ENDPOINT } from './m46-runtime.js';
import {
  checkPositiveClaim,
  connectPdfPositive,
  isPositiveUuid,
  pdfCandidate,
  PDF_MAX_MS,
  PDF_POLICY,
  PDF_PROFILE,
  PDF_RESERVE_MS,
  requirePdfPositive,
  type PositiveClaim,
  rawSourceHost,
  pdfCanonical,
  pdfDigest,
  sealedPdfSource,
} from './m46-pdf-positive.js';

// Dedicated endpoint; no generic 9011 fallback. A claim authorizes one read.
export async function fetchPrivatePositiveSource(
  job: string,
  version: number,
  token: string,
  size: number,
  signal: AbortSignal,
) {
  if (
    !isPositiveUuid(job) ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > 2147483647 ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    Buffer.from(token, 'base64url').toString('base64url') !== token ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 1024 * 1024
  )
    throw new ScanError('PROTOCOL_ERROR');
  signal.throwIfAborted();
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: rawSourceHost(),
        port: 9012,
        path: '/internal/inquiry-pdf-positive-scan/jobs/' + job + '/content',
        method: 'POST',
        agent: false,
        signal,
        maxHeaderSize: 4096,
        headers: {
          'Content-Length': '0',
          'x-scan-lease-token': token,
          'x-scan-job-version': String(version),
          connection: 'close',
        },
      },
      resolve,
    );
    req.once('error', () => reject(new ScanError('SCANNER_UNAVAILABLE', true)));
    req.end();
  });
  const h = response.headers;
  if (
    response.statusCode !== 200 ||
    h['content-type'] !== 'application/octet-stream' ||
    response.headersDistinct['content-type']?.length !== 1 ||
    h['x-scan-content-length'] !== String(size) ||
    response.headersDistinct['x-scan-content-length']?.length !== 1 ||
    h['content-encoding'] !== undefined ||
    h['content-length'] !== undefined ||
    h['transfer-encoding'] !== 'chunked' ||
    response.headersDistinct['transfer-encoding']?.length !== 1 ||
    h.trailer?.toLowerCase() !== 'x-scan-stream-status' ||
    response.headersDistinct.trailer?.length !== 1
  ) {
    response.destroy();
    throw new ScanError(
      h['x-scan-stream-failure'] === 'SOURCE_MISMATCH'
        ? 'SOURCE_MISMATCH'
        : 'STREAM_INTERRUPTED',
      h['x-scan-stream-failure'] !== 'SOURCE_MISMATCH',
    );
  }
  if (signal.aborted) {
    response.destroy();
    signal.throwIfAborted();
  }
  return {
    content: response,
    verifyCompletion: () => verifyStreamTrailer(response),
  };
}
const attestation = (a: Attestation) => ({
  engine: a.engine,
  db_version: a.dbVersion,
  db_date: a.dbDate.toISOString(),
  fingerprint: a.fingerprint.toString('hex'),
  age_seconds: a.age,
  ready: true,
});

function exactHash(v: unknown): v is string {
  return typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
}
export function validatePositiveReceipt(
  receipt: unknown,
  c: PositiveClaim,
  checked: ReturnType<typeof checkPositiveClaim>,
  rawBody: string,
): boolean {
  try {
    if (
      !receipt ||
      typeof receipt !== 'object' ||
      Array.isArray(receipt) ||
      Object.getPrototypeOf(receipt) !== Object.prototype
    )
      return false;
    const r = receipt as Record<string, unknown>;
    const { receipt_sha256, ...body } = r;
    const expectedKeys = [
      'schema',
      'authority',
      'profile',
      'policy',
      'job_id',
      'document_id',
      'inquiry_id',
      'fixture_id',
      'source_sha256',
      'source_size',
      'raw_body_sha256',
      'verifier_body_sha256',
      'manifest_sha256',
      'corpus_generation',
      'health_epoch',
      'scanner_instance',
      'scanner_fingerprint',
      'completed_job_version',
      'current_job_version',
      'job_status',
      'source_state',
      'closed_at_ms',
    ];
    return (
      Object.keys(body).length === expectedKeys.length &&
      expectedKeys.every((k) => Object.hasOwn(body, k)) &&
      r.schema === 'm46-pdf-db-positive-receipt-v1' &&
      r.authority === 'SEALED_PDF_SCAN_ONLY' &&
      r.profile === PDF_PROFILE &&
      r.policy === PDF_POLICY &&
      r.job_status === 'COMPLETE' &&
      r.source_state === 'CLEAN' &&
      r.job_id === c.job_id &&
      r.document_id === c.source_document_id &&
      r.inquiry_id === c.inquiry_id &&
      r.fixture_id === c.fixture_id &&
      r.source_sha256 === c.expected_sha256.toString('hex') &&
      r.source_size === checked.size &&
      sealedPdfSource(c.expected_sha256, BigInt(checked.size)) &&
      r.raw_body_sha256 ===
        (JSON.parse(rawBody) as { body_sha256: unknown }).body_sha256 &&
      exactHash(r.raw_body_sha256) &&
      exactHash(r.verifier_body_sha256) &&
      exactHash(r.manifest_sha256) &&
      r.corpus_generation === checked.corpusGeneration &&
      r.health_epoch === checked.healthEpoch &&
      r.scanner_instance === c.scanner_instance &&
      r.scanner_fingerprint === c.scanner_fingerprint.toString('hex') &&
      r.completed_job_version === c.job_version &&
      r.current_job_version === c.job_version + 1 &&
      typeof r.closed_at_ms === 'number' &&
      Number.isSafeInteger(r.closed_at_ms) &&
      r.closed_at_ms >= checked.claimed &&
      r.closed_at_ms < checked.expiry - PDF_RESERVE_MS &&
      exactHash(receipt_sha256) &&
      receipt_sha256 === pdfDigest(pdfCanonical(body))
    );
  } catch {
    return false;
  }
}
export async function runPdfPositiveRaw(
  pool: Pool,
  documentId: string,
  parent: AbortSignal,
) {
  requirePdfPositive();
  if (!isPositiveUuid(documentId)) throw new Error('PDF_POSITIVE_INVALID');
  parent.throwIfAborted();
  const secret = randomBytes(32);
  const token = secret.toString('base64url');
  const hash = createHash('sha256').update(secret).digest();
  secret.fill(0);
  const { rows } = await pool.query<PositiveClaim>(
    'SELECT * FROM m46.pdf_positive_claim($1::uuid,$2::bytea,$3::uuid)',
    [documentId, hash, randomUUID()],
  );
  if (rows.length !== 1) throw new Error('PDF_POSITIVE_CLAIM_REFUSED');
  parent.throwIfAborted();
  const c = rows[0]!;
  const checked = checkPositiveClaim(c, documentId);
  const left = Math.min(
    PDF_MAX_MS,
    checked.expiry - Date.now() - PDF_RESERVE_MS,
  );
  if (left <= 0) throw new Error('PDF_POSITIVE_DEADLINE');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(left)]);
  // Published marker contains only synthetic job identity, never lease token.
  process.stdout.write('PDF_POSITIVE_CLAIMED ' + c.job_id + '\n');
  const probes: Snapshot[] = [];
  const started = Date.now();
  const mono = performance.now();
  const observed = await scanM46ExactOriginal(
    SCAN_ENDPOINT,
    { sha: c.expected_sha256, size: checked.size, mime: 'application/pdf' },
    (s) =>
      fetchPrivatePositiveSource(
        c.job_id,
        c.job_version,
        token,
        checked.size,
        s,
      ),
    async (s) => {
      const probe = await resourceSnapshot(s);
      probes.push(probe);
      return probe;
    },
    signal,
  );
  const finished = Date.now();
  const duration = Math.floor(performance.now() - mono);
  signal.throwIfAborted();
  if (
    observed.reply !== 'NO_DETECTION' ||
    observed.size !== checked.size ||
    !observed.observed.equals(c.expected_sha256) ||
    probes.length !== 2 ||
    probes[0]!.instance !== c.scanner_instance ||
    probes[1]!.instance !== c.scanner_instance ||
    probes[0]!.measuredAt >= probes[1]!.measuredAt ||
    !observed.start.fingerprint.equals(c.scanner_fingerprint) ||
    !observed.end.fingerprint.equals(c.scanner_fingerprint) ||
    duration > PDF_MAX_MS
  )
    throw new Error('PDF_POSITIVE_RAW_REFUSED');
  // Existing real stream verifies EOF, exact hash/length and COMPLETE trailer
  // before returning; no caller-provided reply or verifier observation.
  const body = pdfCandidate({
    schema: 'm46-pdf-positive-raw-observation-v1',
    authority: 'NONE',
    profile: PDF_PROFILE,
    policy: PDF_POLICY,
    fixture_id: c.fixture_id,
    job_id: c.job_id,
    job_version: c.job_version,
    inquiry_id: c.inquiry_id,
    document_id: c.source_document_id,
    lease_hash: hash.toString('hex'),
    lease_expires_ms: checked.expiry,
    source_sha256: observed.observed.toString('hex'),
    source_size: checked.size,
    corpus_generation: checked.corpusGeneration,
    health_epoch: checked.healthEpoch,
    complete_trailer: true,
    raw_reply: observed.reply,
    started_ms: started,
    finished_ms: finished,
    duration_ms: duration,
    scanner_instance: c.scanner_instance,
    probe_before_ms: probes[0]!.measuredAt,
    probe_after_ms: probes[1]!.measuredAt,
    start: attestation(observed.start),
    end: attestation(observed.end),
  });
  signal.throwIfAborted();
  const result = await pool.query<{ ok: boolean }>(
    'SELECT m46.pdf_positive_record_raw($1::text) AS ok',
    [body],
  );
  if (result.rows.length !== 1 || result.rows[0]!.ok !== true)
    throw new Error('PDF_POSITIVE_RAW_REFUSED');
  signal.throwIfAborted();
  process.stdout.write('PDF_POSITIVE_RAW_RECORDED\n');
  // The verifier runs independently from its own DB snapshot. No worker-supplied proof.
  // Wait within the original lease only; SQL rejects missing/mismatched/revoked
  // pair or stale monitor. No generic finalize fallback is available to this login.
  for (;;) {
    signal.throwIfAborted();
    try {
      const { rows: closed } = await pool.query<{ receipt: unknown }>(
        'SELECT m46.pdf_positive_close($1::uuid,$2::integer,$3::bytea,$4::uuid) AS receipt',
        [c.job_id, c.job_version, hash, randomUUID()],
      );
      const receipt = closed[0]?.receipt;
      if (
        closed.length !== 1 ||
        !validatePositiveReceipt(receipt, c, checked, body)
      )
        throw new Error('PDF_POSITIVE_CLOSE_REFUSED');
      signal.throwIfAborted();
      return receipt;
    } catch (error) {
      // Only a refused current positive close may wait for peer/heartbeat; other faults stop.
      if (
        !error ||
        typeof error !== 'object' ||
        (error as { code?: unknown }).code !== '42501'
      )
        throw new Error('PDF_POSITIVE_CLOSE_REFUSED', { cause: error });
    }
    await delay(350, undefined, { signal });
  }
}

async function main() {
  if (process.argv.length !== 3 || !isPositiveUuid(process.argv[2]))
    throw new Error('PDF_POSITIVE_INVALID');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const pool = await connectPdfPositive('raw');
  try {
    const r = await runPdfPositiveRaw(pool, process.argv[2], controller.signal);
    process.stdout.write(JSON.stringify(r) + '\n');
  } finally {
    await pool.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('PDF positive raw worker refused.\n');
    process.exitCode = 1;
  });
