// Real, exact private-original observation; never a verifier, grant or CLEAN.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  DryDb,
  checkDryClaim,
  dryNeed,
  isDryUuid,
  rawCandidate,
  requireXlsxDry,
  stopSignal,
  timeLeft,
  type DryClaim,
  xlsxCanonical,
  xlsxDigest,
  XLSX_POLICY,
  XLSX_PROFILE,
  XLSX_MIME,
  XLSX_RECEIPT_SCHEMA,
} from './m46-xlsx-dry.js';
import { observeXlsxScanner, xlsxAttestation } from './m46-xlsx-dry-source.js';

export async function runXlsxDryRaw(
  db: DryDb,
  document: string,
  parent: AbortSignal,
) {
  const run = requireXlsxDry();
  dryNeed(db.role === 'raw' && db.run === run && isDryUuid(document));
  parent.throwIfAborted();
  const secret = randomBytes(32);
  const token = secret.toString('base64url');
  const hash = createHash('sha256').update(secret).digest();
  secret.fill(0);
  const claimRequest = randomUUID();
  const c = await db.one<DryClaim>(
    'claim',
    [document, hash, claimRequest],
    performance.now() + 5000,
    parent,
  );
  const checked = checkDryClaim(c, document, run, claimRequest);
  const stop = checked.stop;
  const signal = stopSignal(stop, parent);
  process.stdout.write('XLSX_DRY_CLAIMED ' + c.job_id + '\n');
  const started = Date.now(),
    mono = performance.now();
  const observed = await observeXlsxScanner(signal, {
    job: c.job_id,
    version: c.job_version,
    token,
    fixture: c.fixture_id,
  });
  const finished = Date.now(),
    duration = Math.floor(performance.now() - mono);
  timeLeft(stop, signal);
  dryNeed(
    observed.result &&
      observed.before.instance === c.scanner_instance &&
      observed.after.instance === c.scanner_instance &&
      observed.start.fingerprint.equals(c.scanner_fingerprint) &&
      observed.end.fingerprint.equals(c.scanner_fingerprint) &&
      started >= checked.claimed &&
      finished < checked.deadline &&
      started <= observed.before.measuredAt &&
      observed.after.measuredAt <= finished &&
      duration >= 0 &&
      duration < 180_000 &&
      finished >= started,
  );
  const body = rawCandidate({
    schema: 'm46-xlsx-literal-raw-observation-v1',
    authority: 'NONE',
    profile: XLSX_PROFILE,
    policy: XLSX_POLICY,
    installation_run: run,
    mode: 'GENUINE',
    claim_request: claimRequest,
    upload_intent_id: c.upload_intent_id,
    producer: 'stdu_m46_xlsx_scan_test',
    fixture_id: c.fixture_id,
    job_id: c.job_id,
    job_version: c.job_version,
    inquiry_id: c.inquiry_id,
    document_id: c.source_document_id,
    lease_hash: hash.toString('hex'),
    lease_expires_ms: checked.expiry,
    source_sha256: c.expected_sha256.toString('hex'),
    source_size: checked.size,
    negative_generation: checked.negativeGeneration,
    corpus_generation: checked.corpusGeneration,
    health_epoch: checked.healthEpoch,
    complete_trailer: true,
    raw_reply: observed.result.reply,
    raw_signature: observed.result.signature,
    raw_stream_id: 3,
    started_ms: started,
    finished_ms: finished,
    duration_ms: duration,
    scanner_instance: c.scanner_instance,
    probe_before_ms: observed.before.measuredAt,
    probe_after_ms: observed.after.measuredAt,
    start: xlsxAttestation(observed.start),
    end: xlsxAttestation(observed.end),
  });
  dryNeed(
    (await db.one<{ ok: boolean }>('record', [body], stop, signal)).ok === true,
  );
  timeLeft(stop, signal);
  process.stdout.write('XLSX_DRY_RAW_RECORDED\n');
  // Reserve independent timely committed readback. A refused uncommitted SQL
  // fence may wait for the other role/monitor; ambiguous transport never retries.
  const closeRequest = randomUUID();
  const closeStop = stop - 5000;
  for (;;) {
    timeLeft(closeStop, signal);
    try {
      const row = await db.one<{ receipt: unknown }>(
        'close',
        [c.job_id, c.job_version, hash, closeRequest],
        closeStop,
        signal,
      );
      const r = row.receipt;
      dryNeed(r && typeof r === 'object' && !Array.isArray(r));
      const data = r as Record<string, unknown>;
      const fields =
        `schema authority profile policy positiveAdmission databaseProof genuineScannerEvidence outcome
installation_run mode claim_request close_request claim_audit_id close_audit_id job_id document_id inquiry_id
upload_intent_id fixture_id source_sha256 source_size source_mime raw_body_sha256 verifier_body_sha256
snapshot_sha256 manifest_sha256 projection_sha256 occurrence_inventory_sha256 negative_generation
corpus_generation health_epoch scanner_instance scanner_engine scanner_db_version scanner_db_date
scanner_fingerprint old_job_version completed_job_version current_job_version job_status source_state
claimed_ms lease_expires_ms deadline_ms closed_at_ms raw_reply raw_signature raw_stream_id document calibration
receipt_sha256`
          .split(/\s+/)
          .sort();
      const { receipt_sha256, ...unsigned } = data;
      dryNeed(
        Object.keys(data).sort().join(',') === fields.join(',') &&
          typeof receipt_sha256 === 'string' &&
          receipt_sha256 === xlsxDigest(xlsxCanonical(unsigned)) &&
          Buffer.byteLength(xlsxCanonical(data)) <= 96 * 1024 &&
          data.policy === XLSX_POLICY &&
          data.claim_request === claimRequest &&
          data.close_request === closeRequest &&
          isDryUuid(data.claim_audit_id) &&
          isDryUuid(data.close_audit_id) &&
          data.inquiry_id === c.inquiry_id &&
          data.upload_intent_id === c.upload_intent_id &&
          data.fixture_id === c.fixture_id &&
          data.source_sha256 === c.expected_sha256.toString('hex') &&
          data.source_size === checked.size &&
          data.source_mime === XLSX_MIME &&
          data.raw_body_sha256 === JSON.parse(body).body_sha256 &&
          data.raw_reply === observed.result.reply &&
          data.raw_signature === observed.result.signature &&
          data.raw_stream_id === 3 &&
          data.claimed_ms === checked.claimed &&
          data.lease_expires_ms === checked.expiry &&
          data.deadline_ms === checked.deadline &&
          data.old_job_version === c.job_version - 1 &&
          typeof data.closed_at_ms === 'number' &&
          Number.isSafeInteger(data.closed_at_ms) &&
          data.closed_at_ms >= checked.claimed &&
          data.closed_at_ms < checked.deadline &&
          data.negative_generation === checked.negativeGeneration &&
          data.corpus_generation === checked.corpusGeneration &&
          data.health_epoch === checked.healthEpoch &&
          data.scanner_instance === c.scanner_instance &&
          data.scanner_fingerprint === c.scanner_fingerprint.toString('hex') &&
          data.scanner_engine === observed.end.engine &&
          data.scanner_db_version === observed.end.dbVersion &&
          data.scanner_db_date === observed.end.dbDate.toISOString() &&
          [
            'verifier_body_sha256',
            'snapshot_sha256',
            'manifest_sha256',
            'projection_sha256',
            'occurrence_inventory_sha256',
          ].every(
            (k) =>
              typeof data[k] === 'string' &&
              /^[a-f0-9]{64}$/.test(data[k] as string),
          ) &&
          data.outcome ===
            (c.fixture_id === 'av-control'
              ? 'REFUSED_LITERAL_DETECTION_DRY_ONLY'
              : 'OBSERVED_NO_DETECTION_DRY_ONLY'),
      );
      // SQL verifies the complete nested document and calibration inventory
      // against independent immutable metadata; the host checks it again.
      dryNeed(
        data.schema === XLSX_RECEIPT_SCHEMA &&
          data.authority === 'NONE' &&
          data.profile === XLSX_PROFILE &&
          data.installation_run === run &&
          data.mode === 'GENUINE' &&
          data.positiveAdmission === false &&
          data.databaseProof === true &&
          data.genuineScannerEvidence === true &&
          data.job_status === 'STOPPED' &&
          data.source_state === 'SCAN_ERROR' &&
          data.job_id === c.job_id &&
          data.document_id === document &&
          data.completed_job_version === c.job_version &&
          data.current_job_version === c.job_version + 1,
      );
      timeLeft(closeStop, signal);
      return data;
    } catch (e) {
      // Only a definitive rollback with the dedicated refusal SQLSTATE may
      // return to this same close request; never retry uncertain transport.
      if (
        !e ||
        typeof e !== 'object' ||
        (e as { code?: unknown }).code !== '42501'
      )
        throw new Error('XLSX_DRY_CLOSE_REFUSED', { cause: e });
    }
    await delay(Math.min(350, timeLeft(closeStop, signal)), undefined, {
      signal,
    });
  }
}

async function main() {
  dryNeed(process.argv.length === 3 && isDryUuid(process.argv[2]));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const db = await DryDb.connect('raw', controller.signal);
    const receipt = await runXlsxDryRaw(db, process.argv[2], controller.signal);
    process.stdout.write(JSON.stringify(receipt) + '\n');
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('XLSX dry raw worker refused.\n');
    process.exitCode = 1;
  });
