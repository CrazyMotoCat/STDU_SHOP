import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { Pool } from 'pg';
import type { CatalogDocumentStorage } from '../catalog-document/storage.js';

// Standalone private loopback-only broker; NEVER mounted into AppModule or
// exposed by reverse proxies. Dedicated scanner DB role calls only procedures;
// an external scanner process receives leased exact bytes, not DB/storage keys.
interface Lease {
  jobId: string;
  generation: number;
  version: number;
  size: number;
  sha: Buffer;
  token: Buffer;
  expiry: number;
  read: boolean;
  delivered: boolean;
  finalizing: boolean;
}
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxJson = 2048;
const digest = (token: Buffer) => createHash('sha256').update(token).digest();
function secretEqual(value: unknown, expect: Buffer) {
  return (
    typeof value === 'string' &&
    hex.test(value) &&
    timingSafeEqual(Buffer.from(value, 'hex'), expect)
  );
}
function reply(response: ServerResponse, status: number, value?: unknown) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (value === undefined) {
    response.end();
    return;
  }
  const body = Buffer.from(JSON.stringify(value));
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Content-Length', body.length);
  response.end(body);
}
async function readJson(request: IncomingMessage) {
  if (request.headers['content-type'] !== 'application/json')
    throw new Error('INVALID_BODY');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.length;
    if (total > maxJson) throw new Error('INVALID_BODY');
    chunks.push(bytes);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    );
  } catch {
    throw new Error('INVALID_BODY');
  }
  // Private wire is canonical JSON only, preventing duplicate keys, alternate
  // encodings and hidden ignored fields, independently of scanner trust.
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('INVALID_BODY');
  }
  if (
    JSON.stringify(value) !== text ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  )
    throw new Error('INVALID_BODY');
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: string[]) {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function resultBody(value: Record<string, unknown>) {
  if (
    !exact(value, [
      'verdict',
      'reason',
      'parserVersion',
      'qpdfVersion',
      'avVersion',
      'signatureSetFingerprint',
      'signatureDbDate',
    ])
  )
    return false;
  const {
    verdict,
    reason,
    parserVersion,
    qpdfVersion,
    avVersion,
    signatureSetFingerprint,
    signatureDbDate,
  } = value;
  if (typeof verdict !== 'string' || typeof reason !== 'string') return false;
  if (!['ELIGIBLE', 'REJECTED', 'ERROR'].includes(verdict)) return false;
  if (
    (parserVersion !== null && parserVersion !== '10.19.0') ||
    (qpdfVersion !== null && qpdfVersion !== '12.4.4') ||
    (avVersion !== null && avVersion !== '1.4.7')
  )
    return false;
  if (
    signatureSetFingerprint !== null &&
    (typeof signatureSetFingerprint !== 'string' ||
      !hex.test(signatureSetFingerprint))
  )
    return false;
  if (
    signatureDbDate !== null &&
    (typeof signatureDbDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(
        signatureDbDate,
      ) ||
      !Number.isFinite(Date.parse(signatureDbDate)))
  )
    return false;
  const rejected = [
    'STRUCTURE_INVALID',
    'UNSUPPORTED_FEATURE',
    'ENCRYPTED',
    'MALWARE_FOUND',
  ];
  const errors = [
    'PARSER_UNAVAILABLE',
    'PARSER_RESOURCE_LIMIT',
    'AV_UNAVAILABLE',
    'AV_INCOMPLETE',
    'SIGNATURE_STALE',
    'BYTE_INTEGRITY_MISMATCH',
    'POLICY_INACTIVE',
  ];
  return verdict === 'ELIGIBLE'
    ? reason === 'STRUCTURAL_AND_AV_OK' &&
        parserVersion !== null &&
        qpdfVersion !== null &&
        avVersion !== null &&
        signatureSetFingerprint !== null &&
        signatureDbDate !== null
    : verdict === 'REJECTED'
      ? rejected.includes(reason)
      : errors.includes(reason);
}
export function createCat03PrivateBroker(
  scanner: Pool,
  runtime: Pool,
  storage: CatalogDocumentStorage,
  workerSecret: Buffer,
) {
  if (workerSecret.length !== 32) throw new Error('CAT03_BROKER_CONFIG');
  let lease: Lease | undefined;
  let claiming = false;
  const server = createServer(
    {
      maxHeaderSize: 4096,
      requestTimeout: 190_000,
      headersTimeout: 5_000,
      keepAliveTimeout: 2_000,
    },
    async (request, response) => {
      const requestId = randomUUID();
      // Never log secrets, request body, storage paths nor raw scanner result.
      response.setHeader('X-Request-Id', requestId);
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (
        request.socket.remoteAddress !== '127.0.0.1' ||
        !secretEqual(request.headers['x-cat03-worker-token'], workerSecret)
      ) {
        reply(response, 404);
        return;
      }
      try {
        const path = request.url;
        if (request.method === 'POST' && path === '/private/cat03/readiness') {
          let body: Record<string, unknown>;
          try {
            body = await readJson(request);
          } catch {
            body = {};
          }
          if (
            !exact(body, ['signatureSetFingerprint', 'signatureDbDate']) ||
            (body.signatureSetFingerprint !== null &&
              (typeof body.signatureSetFingerprint !== 'string' ||
                !hex.test(body.signatureSetFingerprint))) ||
            (body.signatureDbDate !== null &&
              (typeof body.signatureDbDate !== 'string' ||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(
                  body.signatureDbDate,
                )))
          ) {
            await scanner.query('SELECT cat03_readiness(NULL,NULL)');
            reply(response, 400);
            return;
          }
          const fp =
            typeof body.signatureSetFingerprint === 'string'
              ? Buffer.from(body.signatureSetFingerprint, 'hex')
              : null;
          const result = await scanner.query<{ ready: boolean }>(
            'SELECT cat03_readiness($1,$2::timestamptz) AS ready',
            [fp, body.signatureDbDate],
          );
          reply(response, 200, { ready: result.rows[0]?.ready === true });
          return;
        }
        if (request.method === 'POST' && path === '/private/cat03/claim') {
          if (!exact(await readJson(request), [])) {
            reply(response, 400);
            return;
          }
          if (claiming || (lease && lease.expiry > Date.now())) {
            reply(response, 204);
            return;
          }
          claiming = true;
          try {
            const token = randomBytes(32);
            const rows = await scanner.query<{
              job_id: string;
              generation: number;
              version: number;
              source_sha256: Buffer;
              source_size_bytes: string;
              lease_expires_at: Date;
            }>('SELECT * FROM cat03_claim($1,$2)', [digest(token), requestId]);
            const row = rows.rows[0];
            if (!row) {
              lease = undefined;
              reply(response, 204);
              return;
            }
            const size = Number(row.source_size_bytes);
            if (
              !uuid.test(row.job_id) ||
              size < 1 ||
              size > 20 * 1024 * 1024 ||
              !Number.isSafeInteger(size) ||
              !Number.isSafeInteger(row.generation) ||
              row.generation < 1 ||
              !Number.isSafeInteger(row.version) ||
              row.version < 1 ||
              row.source_sha256.length !== 32 ||
              !Number.isFinite(row.lease_expires_at.getTime())
            )
              throw new Error('CAT03_LEASE_INVALID');
            lease = {
              jobId: row.job_id,
              generation: row.generation,
              version: row.version,
              size,
              sha: row.source_sha256,
              token,
              expiry: row.lease_expires_at.getTime(),
              read: false,
              delivered: false,
              finalizing: false,
            };
            reply(response, 200, {
              jobId: row.job_id,
              generation: row.generation,
              version: row.version,
              sizeBytes: size,
              sha256: row.source_sha256.toString('hex'),
              leaseToken: token.toString('hex'),
              leaseExpiresAt: row.lease_expires_at.toISOString(),
            });
            return;
          } finally {
            claiming = false;
          }
        }
        const match =
          /^\/private\/cat03\/leases\/([0-9a-f-]{36})\/(content|finalize)$/.exec(
            path ?? '',
          );
        const scoped = lease;
        if (
          !match ||
          !uuid.test(match[1]!) ||
          !scoped ||
          scoped.jobId !== match[1] ||
          !secretEqual(request.headers['x-cat03-lease-token'], scoped.token)
        ) {
          reply(response, 404);
          return;
        }
        if (match[2] === 'content' && request.method === 'GET') {
          // A lease capability is one-use and never reopened after failure.
          if (scoped.read || scoped.expiry <= Date.now()) {
            reply(response, 409);
            return;
          }
          scoped.read = true;
          const rc = storage.reserveRead();
          try {
            const rows = await runtime.query<{
              storage_key: string;
              source_sha256: Buffer;
              source_size_bytes: string;
            }>('SELECT * FROM cat03_lease_source($1,$2,$3,$4)', [
              scoped.jobId,
              scoped.generation,
              scoped.version,
              digest(scoped.token),
            ]);
            const row = rows.rows[0];
            if (
              !row ||
              !row.source_sha256.equals(scoped.sha) ||
              Number(row.source_size_bytes) !== scoped.size
            ) {
              reply(response, 409);
              return;
            }
            const bytes = await rc.readVerified(
              row.storage_key,
              scoped.sha,
              scoped.size,
            );
            if (
              bytes.length !== scoped.size ||
              !createHash('sha256').update(bytes).digest().equals(scoped.sha)
            ) {
              reply(response, 503);
              return;
            }
            // Re-evaluate the exact authority after file read; no generic bytes.
            const still = await runtime.query(
              'SELECT 1 FROM cat03_lease_source($1,$2,$3,$4)',
              [
                scoped.jobId,
                scoped.generation,
                scoped.version,
                digest(scoped.token),
              ],
            );
            if (still.rowCount !== 1) {
              reply(response, 409);
              return;
            }
            response.setHeader('Content-Type', 'application/octet-stream');
            response.setHeader('Content-Length', scoped.size);
            await new Promise<void>((resolve) => {
              response.once('finish', () => {
                scoped.delivered = true;
                resolve();
              });
              response.once('close', () => resolve());
              response.end(bytes);
            });
          } finally {
            rc.release();
          }
          return;
        }
        if (match[2] === 'finalize' && request.method === 'POST') {
          if (scoped.finalizing) {
            reply(response, 409);
            return;
          }
          scoped.finalizing = true;
          let body: Record<string, unknown>;
          try {
            body = await readJson(request);
          } catch {
            body = {};
          }
          if (
            !resultBody(body) ||
            (body.verdict === 'ELIGIBLE' && !scoped.delivered)
          )
            body = {
              verdict: 'ERROR',
              reason: scoped.delivered
                ? 'AV_INCOMPLETE'
                : 'BYTE_INTEGRITY_MISMATCH',
              parserVersion: null,
              qpdfVersion: null,
              avVersion: null,
              signatureSetFingerprint: null,
              signatureDbDate: null,
            };
          try {
            const finalize = (result: Record<string, unknown>) =>
              scanner.query<{
                cat03_finalize: string | null;
              }>('SELECT cat03_finalize($1,$2,$3,$4,$5,$6,$7::jsonb,$8)', [
                scoped.jobId,
                scoped.generation,
                scoped.version,
                digest(scoped.token),
                scoped.sha,
                scoped.size,
                JSON.stringify(result),
                requestId,
              ]);
            let finished;
            try {
              finished = await finalize(body);
            } catch (error) {
              // Only explicit server exceptions prove rollback. A lost
              // connection/uncertain commit is never automatically replayed.
              if (error instanceof Error && error.message === 'STALE_LEASE')
                finished = await finalize(body);
              else if (
                error instanceof Error &&
                error.message === 'CAT03_READINESS_EXPIRED'
              )
                finished = await finalize({
                  verdict: 'ERROR',
                  reason: 'AV_UNAVAILABLE',
                  parserVersion: null,
                  qpdfVersion: null,
                  avVersion: null,
                  signatureSetFingerprint: null,
                  signatureDbDate: null,
                });
              else throw error;
            }
            if (finished.rows[0]?.cat03_finalize)
              reply(response, 200, { accepted: true });
            else reply(response, 409);
          } catch {
            reply(response, 503);
          } finally {
            if (lease === scoped) lease = undefined;
          }
          return;
        }
        reply(response, 404);
      } catch (error) {
        reply(
          response,
          error instanceof Error && error.message === 'INVALID_BODY'
            ? 400
            : 503,
        );
      }
    },
  );
  server.maxConnections = 5;
  server.timeout = 190_000;
  return server;
}
