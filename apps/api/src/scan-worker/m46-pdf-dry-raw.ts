// Trusted dry raw worker: real fenced private bytes, never verifier/approval.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import {
  scanM46ExactOriginal,
  type Attestation,
  type Snapshot,
} from './m46-clamd.js';
import {
  fetchPrivateSource,
  resourceSnapshot,
  SCAN_ENDPOINT,
} from './m46-runtime.js';
import {
  checkDryClaim,
  connectPdfDry,
  isDryUuid,
  pdfCandidate,
  PDF_MAX_MS,
  PDF_POLICY,
  PDF_PROFILE,
  PDF_RESERVE_MS,
  requirePdfDry,
  type DryClaim,
} from './m46-pdf-dry.js';

const attestation = (a: Attestation) => ({
  engine: a.engine,
  db_version: a.dbVersion,
  db_date: a.dbDate.toISOString(),
  fingerprint: a.fingerprint.toString('hex'),
  age_seconds: a.age,
  ready: true,
});

export async function runPdfDryRaw(
  pool: Pool,
  documentId: string,
  parent: AbortSignal,
) {
  requirePdfDry();
  if (!isDryUuid(documentId)) throw new Error('PDF_DRY_INVALID');
  parent.throwIfAborted();
  const secret = randomBytes(32);
  const token = secret.toString('base64url');
  const hash = createHash('sha256').update(secret).digest();
  secret.fill(0);
  const { rows } = await pool.query<DryClaim>(
    'SELECT * FROM m46.pdf_dry_claim($1::uuid,$2::bytea,$3::uuid)',
    [documentId, hash, randomUUID()],
  );
  if (rows.length !== 1) throw new Error('PDF_DRY_CLAIM_REFUSED');
  const c = rows[0]!;
  const checked = checkDryClaim(c, documentId);
  const left = Math.min(
    PDF_MAX_MS,
    checked.expiry - Date.now() - PDF_RESERVE_MS,
  );
  if (left <= 0) throw new Error('PDF_DRY_DEADLINE');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(left)]);
  // Published marker contains only synthetic job identity, never lease token.
  process.stdout.write('PDF_DRY_CLAIMED ' + c.job_id + '\n');
  const probes: Snapshot[] = [];
  const started = Date.now();
  const mono = performance.now();
  const observed = await scanM46ExactOriginal(
    SCAN_ENDPOINT,
    { sha: c.expected_sha256, size: checked.size, mime: 'application/pdf' },
    (s) => fetchPrivateSource(c.job_id, c.job_version, token, checked.size, s),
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
    throw new Error('PDF_DRY_RAW_REFUSED');
  // Existing real stream verifies EOF, exact hash/length and COMPLETE trailer
  // before returning; no caller-provided reply or verifier observation.
  const body = pdfCandidate({
    schema: 'm46-pdf-raw-observation-v1',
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
    negative_generation: checked.negativeGeneration,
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
  const result = await pool.query<{ ok: boolean }>(
    'SELECT m46.pdf_dry_record_raw($1::text) AS ok',
    [body],
  );
  if (result.rows.length !== 1 || result.rows[0]!.ok !== true)
    throw new Error('PDF_DRY_RAW_REFUSED');
  process.stdout.write('PDF_DRY_RAW_RECORDED\n');
  // The verifier runs independently from its own DB snapshot. No worker-supplied proof.
  // Wait within the original lease only; SQL rejects missing/mismatched/revoked
  // pair or stale monitor. No generic finalize fallback is available to this login.
  for (;;) {
    signal.throwIfAborted();
    try {
      const { rows: closed } = await pool.query<{ receipt: unknown }>(
        'SELECT m46.pdf_dry_close($1::uuid,$2::integer,$3::bytea,$4::uuid) AS receipt',
        [c.job_id, c.job_version, hash, randomUUID()],
      );
      const receipt = closed[0]?.receipt;
      if (
        closed.length !== 1 ||
        !receipt ||
        typeof receipt !== 'object' ||
        (receipt as Record<string, unknown>).authority !== 'NONE' ||
        (receipt as Record<string, unknown>).job_status !== 'STOPPED' ||
        (receipt as Record<string, unknown>).source_state !== 'SCAN_ERROR' ||
        (receipt as Record<string, unknown>).job_id !== c.job_id
      )
        throw new Error('PDF_DRY_CLOSE_REFUSED');
      signal.throwIfAborted();
      return receipt;
    } catch (error) {
      // Only a refused current dry close may wait for peer/heartbeat; other faults stop.
      if (
        !error ||
        typeof error !== 'object' ||
        (error as { code?: unknown }).code !== '42501'
      )
        throw new Error('PDF_DRY_CLOSE_REFUSED', { cause: error });
    }
    await delay(350, undefined, { signal });
  }
}

async function main() {
  if (process.argv.length !== 3 || !isDryUuid(process.argv[2]))
    throw new Error('PDF_DRY_INVALID');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const pool = await connectPdfDry('raw');
  try {
    const r = await runPdfDryRaw(pool, process.argv[2], controller.signal);
    process.stdout.write(JSON.stringify(r) + '\n');
  } finally {
    await pool.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('PDF dry raw worker refused.\n');
    process.exitCode = 1;
  });
