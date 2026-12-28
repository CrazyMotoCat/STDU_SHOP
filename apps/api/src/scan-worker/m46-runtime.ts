import { request, type IncomingMessage } from 'node:http';
import { Pool } from 'pg';
import { ScanError, type Snapshot, verifyStreamTrailer } from './m46-clamd.js';

export const SCAN_ENDPOINT = Object.freeze({ host: 'm46-clamd', port: 3310 });
const database = 'stdu_m46_isolated';
export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function connectIsolated(role: 'worker' | 'verifier') {
  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.APP_ENV !== 'development' ||
    process.env.M46_ISOLATED_SCAN !== 'v1'
  )
    throw new Error('ISOLATED_PROFILE_REQUIRED');
  const login =
    role === 'worker' ? 'stdu_m46_scan_test' : 'stdu_m46_verifier_test';
  const dsn = new URL(
    process.env[
      role === 'worker'
        ? 'M46_WORKER_DATABASE_URL'
        : 'M46_VERIFIER_DATABASE_URL'
    ] ?? '',
  );
  // Only test topology or an explicitly isolated localhost PostgreSQL is valid.
  if (
    !['postgresql:', 'postgres:'].includes(dsn.protocol) ||
    !['m46-postgres', '127.0.0.1'].includes(dsn.hostname) ||
    dsn.username !== login ||
    !dsn.password ||
    dsn.pathname !== '/' + database ||
    dsn.search ||
    dsn.hash
  )
    throw new Error('ISOLATED_DATABASE_REQUIRED');
  const pool = new Pool({
    connectionString: dsn.href,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6500,
    application_name: 'm46_isolated_' + role,
  });
  // Do not log DSNs/errors from the driver. Checked-out operation errors still propagate.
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
      rows[0]!.db !== database ||
      rows[0]!.principal !== login ||
      rows[0]!.safe !== true
    )
      throw new Error('ISOLATED_DATABASE_REQUIRED');
    return pool;
  } catch (e) {
    await pool.end();
    throw e;
  }
}

export function parseSnapshot(value: unknown, now: number): Snapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ScanError('SCANNER_UNAVAILABLE', true);
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join(',') !==
      'instance,measuredAt,oom,oomKill,ready,scratchAvailableBytes' ||
    v.ready !== true ||
    typeof v.instance !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,10}:[0-9]{1,20}$/.test(
      v.instance,
    ) ||
    typeof v.measuredAt !== 'number' ||
    !Number.isSafeInteger(v.measuredAt) ||
    v.measuredAt > now ||
    now - v.measuredAt > 5000 ||
    typeof v.scratchAvailableBytes !== 'number' ||
    !Number.isSafeInteger(v.scratchAvailableBytes) ||
    v.scratchAvailableBytes < 384 * 1024 * 1024 ||
    v.scratchAvailableBytes > 512 * 1024 * 1024 ||
    v.oom !== 0 ||
    v.oomKill !== 0
  )
    throw new ScanError('SCANNER_UNAVAILABLE', true);
  return { instance: v.instance, measuredAt: v.measuredAt };
}

export async function resourceSnapshot(parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(2500)]);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: 'm46-clamd',
        port: 3311,
        method: 'GET',
        path: '/ready',
        agent: false,
        signal,
        maxHeaderSize: 4096,
        headers: { connection: 'close' },
      },
      resolve,
    );
    req.once('error', () => reject(new ScanError('SCANNER_UNAVAILABLE', true)));
    req.end();
  });
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    if (
      response.statusCode !== 200 ||
      response.headers['content-type'] !== 'application/json' ||
      response.headers['content-encoding'] !== undefined
    )
      throw new ScanError('SCANNER_UNAVAILABLE', true);
    for await (const raw of response) {
      if (!(raw instanceof Uint8Array))
        throw new ScanError('SCANNER_UNAVAILABLE', true);
      const chunk = Buffer.from(raw);
      total += chunk.length;
      if (total > 2048) throw new ScanError('SCANNER_UNAVAILABLE', true);
      chunks.push(chunk);
    }
    if (!response.complete) throw new ScanError('SCANNER_UNAVAILABLE', true);
    return parseSnapshot(
      JSON.parse(Buffer.concat(chunks).toString('utf8')),
      Date.now(),
    );
  } finally {
    response.destroy();
  }
}

export async function fetchPrivateSource(
  job: string,
  version: number,
  token: string,
  size: number,
  signal: AbortSignal,
) {
  if (
    !uuid.test(job) ||
    !Number.isInteger(version) ||
    version < 1 ||
    !/^[A-Za-z0-9_-]{43}$/.test(token)
  )
    throw new ScanError('PROTOCOL_ERROR');
  signal.throwIfAborted();
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: 'm46-api-stream',
        port: 9011,
        path: '/internal/inquiry-scan/jobs/' + job + '/content',
        method: 'POST',
        headers: {
          'Content-Length': '0',
          'x-scan-lease-token': token,
          'x-scan-job-version': String(version),
          connection: 'close',
        },
        signal,
        agent: false,
        maxHeaderSize: 4096,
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
    h['x-scan-content-length'] !== String(size) ||
    response.headersDistinct['x-scan-content-length']?.length !== 1 ||
    h['content-encoding'] !== undefined ||
    h.trailer?.toLowerCase() !== 'x-scan-stream-status'
  ) {
    response.destroy();
    throw new ScanError(
      h['x-scan-stream-failure'] === 'SOURCE_MISMATCH'
        ? 'SOURCE_MISMATCH'
        : 'STREAM_INTERRUPTED',
      h['x-scan-stream-failure'] !== 'SOURCE_MISMATCH',
    );
  }
  return {
    content: response,
    verifyCompletion: () => verifyStreamTrailer(response),
  };
}
