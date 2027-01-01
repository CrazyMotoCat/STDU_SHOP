// Isolated PDF DB dry evidence only; no original release, CLEAN or processing.
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import {
  isolatedM46,
  localM46Database,
  M46_DB,
} from '../specification-admission/profile.js';

export const PDF_PROFILE = 'PDF-TEXT-1';
export const PDF_POLICY = 'spec-processing-v1';
export const PDF_LIMIT = 1024 * 1024;
export const PDF_RESERVE_MS = 60_000;
export const PDF_MAX_MS = 180_000;
export const pdfFixtures = Object.freeze({
  'pdf-text-1-two-pages-v1': {
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
  },
  'pdf-text-1-sixteen-pages-v1': {
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
  },
});

export function requirePdfDry() {
  if (
    !isolatedM46() ||
    process.env.M46_PDF_DB_DRY !== 'synthetic-observation-only'
  )
    throw new Error('ISOLATED_PDF_DRY_REQUIRED');
}

const roles = {
  raw: ['stdu_m46_pdf_scan_test', 'M46_PDF_RAW_DATABASE_URL'],
  monitor: ['stdu_m46_pdf_monitor_test', 'M46_PDF_MONITOR_DATABASE_URL'],
} as const;

export async function connectPdfDry(role: keyof typeof roles) {
  requirePdfDry();
  const [principal, env] = roles[role];
  const dsn = localM46Database(process.env[env], principal);
  const pool = new Pool({
    connectionString: dsn.href,
    max: 1,
    connectionTimeoutMillis: 3000,
    statement_timeout: 3500,
    lock_timeout: 1500,
    query_timeout: 4500,
    application_name: 'm46_pdf_dry_' + role,
  });
  pool.on('error', () => {});
  try {
    const { rows } = await pool.query<{
      db: string;
      principal: string;
      safe: boolean;
    }>(
      'SELECT current_database() AS db, current_user AS principal, (session_user=current_user AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)) AS safe FROM pg_roles WHERE rolname=current_user',
    );
    if (
      rows.length !== 1 ||
      rows[0]!.db !== M46_DB ||
      rows[0]!.principal !== principal ||
      rows[0]!.safe !== true
    )
      throw new Error('ISOLATED_PDF_DRY_REQUIRED');
    return pool;
  } catch {
    await pool.end();
    throw new Error('ISOLATED_PDF_DRY_REQUIRED');
  }
}

// Closed ASCII/int-only canonical JSON matching the dedicated SQL codec.
// Used for local integrity, never as a digital signature or capability.
export function pdfCanonical(value: unknown, depth = 0): string {
  if (depth > 12) throw new Error('PDF_DRY_INVALID');
  if (value === null || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error('PDF_DRY_INVALID');
    return String(value);
  }
  if (typeof value === 'string') {
    if (!/^[\x20-\x7e]*$/.test(value)) throw new Error('PDF_DRY_INVALID');
    return JSON.stringify(value);
  }
  if (Array.isArray(value) && value.length <= 64)
    return '[' + value.map((v) => pdfCanonical(v, depth + 1)).join(',') + ']';
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new Error('PDF_DRY_INVALID');
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length > 64) throw new Error('PDF_DRY_INVALID');
  return (
    '{' +
    keys
      .map(
        (key) =>
          pdfCanonical(key, depth + 1) +
          ':' +
          pdfCanonical(obj[key], depth + 1),
      )
      .join(',') +
    '}'
  );
}
export const pdfDigest = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export function pdfCandidate(body: Record<string, unknown>) {
  const encoded = pdfCanonical({
    ...body,
    body_sha256: pdfDigest(pdfCanonical(body)),
  });
  if (Buffer.byteLength(encoded) > 16384) throw new Error('PDF_DRY_INVALID');
  return encoded;
}

export type DryClaim = {
  job_id: string;
  source_document_id: string;
  expected_sha256: Buffer;
  expected_size_bytes: string;
  profile_limit_bytes: string;
  job_version: number;
  lease_expires_at: Date;
  source_mime: string;
  inquiry_id: string;
  fixture_id: string;
  negative_generation: string;
  corpus_generation: string;
  health_epoch: string;
  scanner_instance: string;
  scanner_fingerprint: Buffer;
  claimed_ms: string;
};
const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function isDryUuid(value: unknown): value is string {
  return typeof value === 'string' && canonicalUuid.test(value);
}
export function pgInt(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value))
    throw new Error('PDF_DRY_INVALID');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('PDF_DRY_INVALID');
  return n;
}
export function checkDryClaim(claim: DryClaim, documentId: string) {
  const expected = pdfFixtures[claim.fixture_id as keyof typeof pdfFixtures];
  const size = pgInt(claim.expected_size_bytes);
  const ceiling = pgInt(claim.profile_limit_bytes);
  const claimed = pgInt(claim.claimed_ms);
  const expiry = claim.lease_expires_at?.getTime();
  if (
    !isDryUuid(claim.job_id) ||
    claim.source_document_id !== documentId ||
    !isDryUuid(documentId) ||
    !isDryUuid(claim.inquiry_id) ||
    !expected ||
    expected.size !== size ||
    !Buffer.isBuffer(claim.expected_sha256) ||
    claim.expected_sha256.toString('hex') !== expected.sha ||
    !Buffer.isBuffer(claim.scanner_fingerprint) ||
    claim.scanner_fingerprint.length !== 32 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]{1,10}:[0-9]{1,20}$/.test(
      claim.scanner_instance,
    ) ||
    !Number.isInteger(claim.job_version) ||
    claim.job_version < 1 ||
    claim.source_mime !== 'application/pdf' ||
    size > ceiling ||
    ceiling > PDF_LIMIT ||
    !Number.isSafeInteger(expiry) ||
    expiry - claimed !== 240_000 ||
    claimed > Date.now() ||
    expiry - Date.now() <= PDF_RESERVE_MS
  )
    throw new Error('PDF_DRY_INVALID');
  return {
    size,
    claimed,
    expiry,
    negativeGeneration: pgInt(claim.negative_generation),
    corpusGeneration: pgInt(claim.corpus_generation),
    healthEpoch: pgInt(claim.health_epoch),
  };
}
