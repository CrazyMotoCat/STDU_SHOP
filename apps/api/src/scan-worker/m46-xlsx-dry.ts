// Isolated sealed XLSX DB dry only. None of these facts conveys admission.
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { Client, type QueryResultRow } from 'pg';
import {
  isolatedM46,
  localM46Database,
  M46_DB,
} from '../specification-admission/profile.js';

export const XLSX_PROFILE = 'XLSX-TEXT-1-LITERAL-1';
export const XLSX_POLICY = 'spec-processing-v1';
export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const XLSX_DRY_SCHEMA = 'm46-xlsx-literal-db-dry-installation-v1';
export const XLSX_RECEIPT_SCHEMA = 'm46-xlsx-literal-db-dry-receipt-v1';
export const XLSX_FIXTURES = Object.freeze({
  'e2e07-store': Object.freeze({
    size: 4073,
    sha: '960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d',
  }),
  'e2e07-deflate': Object.freeze({
    size: 2209,
    sha: '6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258',
  }),
  'av-control': Object.freeze({
    size: 2280,
    sha: 'e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f',
  }),
});
export type Fixture = keyof typeof XLSX_FIXTURES;
export const invalid = () => new Error('XLSX_DRY_INVALID');
export function dryNeed(value: unknown): asserts value {
  if (!value) throw invalid();
}
export const isDryUuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    v,
  );
export const isDryInstance = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]{1,10}:[0-9]{1,20}$/.test(
    v,
  );

const dryEnvironmentKeys = new Set([
  'M46_ISOLATED_SCAN',
  'M46_XLSX_DB_DRY',
  'M46_XLSX_RUN_ID',
  'M46_XLSX_SCANNER_IPV4',
  'M46_XLSX_RAW_DATABASE_URL',
  'M46_XLSX_MONITOR_DATABASE_URL',
]);

export function requireXlsxDry(env = process.env) {
  dryNeed(
    isolatedM46(env) &&
      env.M46_XLSX_DB_DRY === 'synthetic-observation-only' &&
      env.M46_XLSX_DB_CONTRACT_TEST === undefined &&
      env.M46_PDF_DB_DRY === undefined &&
      env.M46_PDF_DB_CONTRACT_TEST === undefined &&
      env.M46_PDF_POSITIVE === undefined &&
      env.M46_PDF_POSITIVE_CONTRACT_TEST === undefined &&
      env.M46_HANDOFF_ISOLATED === undefined &&
      env.M46_FINAL_ISOLATED === undefined &&
      [undefined, 'false'].includes(env.SEC_API_02_SYNTHETIC_SCAN_ENABLED) &&
      !Object.keys(env).some(
        (k) =>
          env[k] !== undefined &&
          (/^(?:PG[A-Z0-9_]+|(?:HTTP|HTTPS|ALL|NO)_PROXY|NODE_USE_ENV_PROXY)$/i.test(
            k,
          ) ||
            (k.startsWith('M46_') && !dryEnvironmentKeys.has(k)) ||
            (k.endsWith('DATABASE_URL') && !dryEnvironmentKeys.has(k)) ||
            k === 'REDIS_URL'),
      ) &&
      isDryUuid(env.M46_XLSX_RUN_ID),
  );
  return env.M46_XLSX_RUN_ID!;
}

const principals = {
  raw: ['stdu_m46_xlsx_scan_test', 'M46_XLSX_RAW_DATABASE_URL'],
  monitor: ['stdu_m46_xlsx_monitor_test', 'M46_XLSX_MONITOR_DATABASE_URL'],
} as const;
type Role = keyof typeof principals;
const queries = {
  principal:
    'SELECT current_database() AS db,current_user AS principal,(session_user=current_user AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication) AND rolcanlogin) AS safe FROM pg_roles WHERE rolname=current_user',
  identity: 'SELECT * FROM m46.xlsx_dry_identity()',
  claim: 'SELECT * FROM m46.xlsx_dry_claim($1::uuid,$2::bytea,$3::uuid)',
  record: 'SELECT m46.xlsx_dry_record_raw($1::text) AS ok',
  close:
    'SELECT m46.xlsx_dry_close($1::uuid,$2::integer,$3::bytea,$4::uuid) AS receipt',
  note: 'SELECT * FROM m46.xlsx_dry_note_health($1::boolean,$2::text,$3::text,$4::text,$5::timestamptz,$6::bytea,$7::bigint,$8::bigint)',
} as const;
type Query = keyof typeof queries;
export function timeLeft(stop: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const ms = Math.floor(stop - performance.now());
  if (!Number.isSafeInteger(ms) || ms < 1) throw new Error('XLSX_DRY_DEADLINE');
  return ms;
}
export function stopSignal(stop: number, signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(timeLeft(stop, signal))]);
}
export class DryDb {
  private constructor(
    readonly role: Role,
    readonly run: string,
    private readonly dsn: string,
  ) {}
  static async connect(role: Role, signal: AbortSignal) {
    const run = requireXlsxDry();
    dryNeed(Object.hasOwn(principals, role));
    const [principal, env] = principals[role];
    // No controlled-mode TS runtime or credentials for the other principals.
    for (const [other, [, key]] of Object.entries(principals))
      dryNeed(other === role || process.env[key] === undefined);
    for (const key of [
      'M46_XLSX_VERIFIER_DATABASE_URL',
      'M46_XLSX_DB_VERIFIER_DATABASE_URL',
      'M46_WORKER_DATABASE_URL',
      'M46_VERIFIER_DATABASE_URL',
      'M46_PDF_RAW_DATABASE_URL',
      'M46_PDF_MONITOR_DATABASE_URL',
      'M46_PDF_VERIFIER_DATABASE_URL',
      'DATABASE_URL',
      'MIGRATION_DATABASE_URL',
      'STAFF_DATABASE_URL',
      'STAFF_COMPOSE_DATABASE_URL',
    ])
      dryNeed(process.env[key] === undefined);
    const dsn = localM46Database(process.env[env], principal);
    dryNeed(dsn.hostname === 'm46-postgres' && ['', '5432'].includes(dsn.port));
    const db = new DryDb(role, run, dsn.href);
    const stop = performance.now() + 10_000;
    const who = await db.one<{ db: string; principal: string; safe: boolean }>(
      'principal',
      [],
      stop,
      signal,
    );
    const id = await db.one<{
      installation_run: string;
      mode: string;
      profile: string;
      schema: string;
    }>('identity', [], stop, signal);
    dryNeed(
      who.db === M46_DB && who.principal === principal && who.safe === true,
    );
    dryNeed(
      Object.keys(id).sort().join(',') ===
        'installation_run,mode,profile,schema' &&
        id.installation_run === run &&
        id.mode === 'GENUINE' &&
        id.profile === XLSX_PROFILE &&
        id.schema === XLSX_DRY_SCHEMA,
    );
    return db;
  }
  async one<T extends QueryResultRow>(
    q: Query,
    args: unknown[],
    stop: number,
    parent: AbortSignal,
  ): Promise<T> {
    dryNeed(requireXlsxDry() === this.run);
    dryNeed(
      Object.hasOwn(queries, q) &&
        (q === 'principal' ||
          q === 'identity' ||
          (this.role === 'raw'
            ? ['claim', 'record', 'close'].includes(q)
            : q === 'note')),
    );
    // Every call is its own autocommit and connection, bounded independently by
    // the same external deadline. Failure/ambiguous completion never retries.
    const ms = timeLeft(stop, parent);
    const signal = AbortSignal.any([
      parent,
      AbortSignal.timeout(Math.min(ms, 5000)),
    ]);
    const socket = new Socket();
    const client = new Client({
      stream: () => socket,
      ssl: false,
      pipeline: false,
      connectionString: this.dsn,
      connectionTimeoutMillis: Math.min(ms, 2500),
      query_timeout: Math.min(ms, 4500),
      options: [
        '-c lock_timeout=' + Math.min(ms, 1500),
        '-c statement_timeout=' + Math.min(ms, 3500),
        '-c transaction_timeout=' + Math.min(ms, 5000),
        '-c idle_in_transaction_session_timeout=' + Math.min(ms, 1000),
      ].join(' '),
      application_name: 'm46_xlsx_dry_' + this.role,
    });
    client.on('error', () => {});
    signal.throwIfAborted();
    let ending: Promise<void> | undefined;
    const end = () => {
      ending ??= client.end().catch(() => {});
      socket.destroy();
      return ending;
    };
    let rejectAbort: (e: Error) => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const cancel = () => {
      rejectAbort(new Error('XLSX_DRY_DEADLINE'));
      void end();
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) {
        void aborted.catch(() => {});
        cancel();
        throw new Error('XLSX_DRY_DEADLINE');
      }
      const run = async () => {
        await client.connect();
        signal.throwIfAborted();
        timeLeft(stop, parent);
        const result = await client.query<T>(queries[q], args);
        dryNeed(result.rows.length === 1);
        signal.throwIfAborted();
        timeLeft(stop, parent);
        return result.rows[0]!;
      };
      const row = await Promise.race([aborted, run()]);
      await end();
      signal.throwIfAborted();
      timeLeft(stop, parent);
      return row;
    } finally {
      signal.removeEventListener('abort', cancel);
      await end();
    }
  }
}

export function xlsxCanonical(value: unknown, depth = 0): string {
  dryNeed(depth <= 16);
  if (value === null || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    dryNeed(Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0));
    return String(value);
  }
  if (typeof value === 'string') {
    dryNeed(/^[\x20-\x7e]*$/.test(value));
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    dryNeed(value.length <= 96 && Object.keys(value).length === value.length);
    return '[' + value.map((v) => xlsxCanonical(v, depth + 1)).join(',') + ']';
  }
  dryNeed(
    typeof value === 'object' &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  dryNeed(keys.length <= 96);
  return (
    '{' +
    keys
      .map(
        (k) =>
          xlsxCanonical(k, depth + 1) +
          ':' +
          xlsxCanonical(object[k], depth + 1),
      )
      .join(',') +
    '}'
  );
}
export const xlsxDigest = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export function rawCandidate(body: Record<string, unknown>) {
  dryNeed(!Object.hasOwn(body, 'body_sha256'));
  const out = xlsxCanonical({
    ...body,
    body_sha256: xlsxDigest(xlsxCanonical(body)),
  });
  dryNeed(Buffer.byteLength(out) <= 8192);
  return out;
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
  fixture_id: Fixture;
  negative_generation: string;
  corpus_generation: string;
  health_epoch: string;
  scanner_instance: string;
  scanner_fingerprint: Buffer;
  claimed_ms: string;
  installation_run: string;
  mode: string;
  claim_request: string;
  upload_intent_id: string;
  deadline_ms: string;
};
function pgInt(v: unknown) {
  dryNeed(typeof v === 'string' && /^[1-9][0-9]{0,15}$/.test(v));
  const n = Number(v);
  dryNeed(Number.isSafeInteger(n) && n > 0);
  return n;
}
export function checkDryClaim(
  c: DryClaim,
  document: string,
  run: string,
  request: string,
) {
  dryNeed(
    c && typeof c === 'object' && Object.hasOwn(XLSX_FIXTURES, c.fixture_id),
  );
  const expected = XLSX_FIXTURES[c.fixture_id];
  const size = pgInt(c.expected_size_bytes);
  const limit = pgInt(c.profile_limit_bytes);
  const claimed = pgInt(c.claimed_ms);
  const deadline = pgInt(c.deadline_ms);
  const expiry =
    c.lease_expires_at instanceof Date ? c.lease_expires_at.getTime() : NaN;
  const wall = Date.now(),
    mono = performance.now();
  dryNeed(
    isDryUuid(c.job_id) &&
      isDryUuid(document) &&
      c.source_document_id === document &&
      isDryUuid(c.inquiry_id) &&
      isDryUuid(c.upload_intent_id) &&
      isDryUuid(run) &&
      c.installation_run === run &&
      c.mode === 'GENUINE' &&
      isDryUuid(request) &&
      c.claim_request === request &&
      c.source_mime === XLSX_MIME &&
      size === expected.size &&
      size <= limit &&
      limit <= 1024 * 1024 &&
      Buffer.isBuffer(c.expected_sha256) &&
      c.expected_sha256.toString('hex') === expected.sha &&
      Buffer.isBuffer(c.scanner_fingerprint) &&
      c.scanner_fingerprint.length === 32 &&
      isDryInstance(c.scanner_instance) &&
      Number.isInteger(c.job_version) &&
      c.job_version > 0 &&
      c.job_version < 2_147_483_647 &&
      Number.isSafeInteger(expiry) &&
      expiry - claimed === 240_000 &&
      deadline === Math.min(claimed + 180_000, expiry - 60_000) &&
      claimed <= wall &&
      wall < deadline,
  );
  return {
    size,
    claimed,
    expiry,
    deadline,
    stop: mono + (deadline - wall),
    negativeGeneration: pgInt(c.negative_generation),
    corpusGeneration: pgInt(c.corpus_generation),
    healthEpoch: pgInt(c.health_epoch),
  };
}
