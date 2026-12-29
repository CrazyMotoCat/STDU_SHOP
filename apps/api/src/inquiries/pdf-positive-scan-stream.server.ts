// Private positive PDF source stream. No controller, public URL or 9011 fallback.
// DB independently authorizes one read of the exact sealed source under its current fence.
import { createHash } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { Readable } from 'node:stream';
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import {
  PrivateFileStorage,
  PrivateStorageIntegrityError,
} from '../storage/private-file-storage.js';
import {
  localM46Database,
  M46_DB,
} from '../specification-admission/profile.js';
import {
  isPositiveUuid,
  requirePdfPositive,
  sealedPdfSource,
  PDF_MAX_MS,
} from '../scan-worker/m46-pdf-positive.js';
import {
  endResponseBounded,
  openScanStreamWithAbort,
  waitForResponseDrain,
  waitWithAbort,
} from './response-lifecycle.js';

interface AuthorizedScanSource {
  sourceDocumentId: string;
  sourceStorageKey: string;
  sourceSha256: Uint8Array;
  sourceSizeBytes: bigint;
  budgetMs: number;
}
export function parsePdfPositiveScanRequest(
  request: Pick<
    IncomingMessage,
    'method' | 'url' | 'headers' | 'headersDistinct'
  >,
) {
  const match =
    /^\/internal\/inquiry-pdf-positive-scan\/jobs\/([^/]+)\/content$/.exec(
      request.url ?? '',
    );
  const job = match?.[1],
    h = request.headers,
    d = request.headersDistinct;
  const token = h['x-scan-lease-token'],
    version = h['x-scan-job-version'];
  if (
    request.method !== 'POST' ||
    !isPositiveUuid(job) ||
    typeof token !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    d['x-scan-lease-token']?.length !== 1 ||
    Buffer.from(token, 'base64url').toString('base64url') !== token ||
    typeof version !== 'string' ||
    !/^(?:[1-9][0-9]{0,9})$/.test(version) ||
    Number(version) > 2147483647 ||
    d['x-scan-job-version']?.length !== 1 ||
    h['content-length'] !== '0' ||
    d['content-length']?.length !== 1 ||
    h['transfer-encoding'] !== undefined ||
    h['content-encoding'] !== undefined ||
    h.expect !== undefined
  )
    return null;
  const secret = Buffer.from(token, 'base64url');
  const tokenHash = createHash('sha256').update(secret).digest();
  secret.fill(0);
  return { job, version: Number(version), tokenHash };
}
@Injectable()
export class PdfPositiveScanStreamServer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private server: Server | undefined;
  private readonly active = new Set<AbortController>();
  private readonly streams = new Set<Readable>();
  constructor(
    @Inject(DATABASE) private readonly database: PrismaDatabase,
    private readonly storage: PrivateFileStorage,
  ) {}
  async onApplicationBootstrap() {
    if (process.env.M46_PDF_POSITIVE === undefined) return; // existing profiles never start 9012
    requirePdfPositive();
    const connection = localM46Database(
      process.env.STAFF_DATABASE_URL,
      'stdu_runtime',
    );
    const [gate] = await this.database.$queryRaw<{ db: string; ok: boolean }[]>`
     SELECT current_database() AS db,
       session_user='stdu_runtime' AND current_user=session_user AND
       NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication) AND
       has_function_privilege(current_user,'m46.pdf_positive_read_authorized(uuid,integer,bytea)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_claim(uuid,bytea,uuid)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_record_raw(text)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_close(uuid,integer,bytea,uuid)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_snapshot(uuid)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_record_verifier(text)','EXECUTE') AND
       NOT has_function_privilege(current_user,'m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)','EXECUTE') AS ok
     FROM pg_roles WHERE rolname=current_user`;
    if (gate?.db !== M46_DB || gate.ok !== true)
      throw new Error('ISOLATED_PDF_POSITIVE_REQUIRED');
    const server = createServer(
      {
        maxHeaderSize: 4096,
        requestTimeout: PDF_MAX_MS,
        headersTimeout: 5000,
        keepAliveTimeout: 1000,
      },
      (req, res) => {
        void this.handle(req, res).catch(() => {
          if (!res.destroyed) res.destroy();
        });
      },
    );
    server.maxHeadersCount = 16;
    server.maxConnections = 16;
    server.maxRequestsPerSocket = 1;
    // Expect/upgrade are not part of the one-shot private protocol.
    server.on('checkContinue', (_req, res) => {
      res.writeHead(404, { Connection: 'close' }).end();
    });
    server.on('checkExpectation', (_req, res) => {
      res.writeHead(404, { Connection: 'close' }).end();
    });
    server.on('upgrade', (_req, socket) => socket.destroy());
    const bindHost =
      connection.hostname === 'm46-postgres' ? 'm46-api-stream' : '127.0.0.1';
    await new Promise<void>((resolve, reject) => {
      const failed = (e: Error) => {
        server.removeListener('listening', ready);
        reject(e);
      };
      const ready = () => {
        server.removeListener('error', failed);
        resolve();
      };
      server.once('error', failed);
      server.once('listening', ready);
      server.listen(9012, bindHost);
    });
    this.server = server;
  }
  get port() {
    const address = this.server?.address();
    if (!address || typeof address === 'string')
      throw new Error('PDF_POSITIVE_STREAM_DISABLED');
    return address.port;
  }
  async onApplicationShutdown() {
    const server = this.server;
    this.server = undefined;
    for (const ctl of this.active)
      ctl.abort(new Error('PDF positive stream shutdown'));
    for (const stream of this.streams) stream.destroy();
    this.streams.clear();
    if (!server?.listening) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeAllConnections();
    });
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Connection', 'close');
    const parsed = parsePdfPositiveScanRequest(request);
    if (!parsed) {
      response.writeHead(404).end();
      return;
    }
    // Stop new work on shutdown or accidental mode conflict.
    try {
      requirePdfPositive();
    } catch {
      response.writeHead(404).end();
      return;
    }
    const { job, version, tokenHash } = parsed;
    const ctl = new AbortController();
    const sig = ctl.signal;
    let stream: Readable | undefined;
    let finished = false;
    const abort = () => {
      if (!sig.aborted)
        ctl.abort(new Error('PDF positive private stream aborted'));
    };
    const cancel = () => {
      stream?.destroy();
      if (response.destroyed) return;
      if (!response.headersSent && !request.aborted && !response.writableEnded)
        response.writeHead(503).end();
      else response.destroy();
    };
    const onClose = () => {
      if (!finished && !response.writableFinished) abort();
    };
    let timer = setTimeout(abort, PDF_MAX_MS);
    const started = performance.now();
    this.active.add(ctl);
    sig.addEventListener('abort', cancel, { once: true });
    request.once('aborted', abort);
    response.once('close', onClose);
    if (request.aborted || response.destroyed) abort();
    try {
      sig.throwIfAborted();
      let source: AuthorizedScanSource | undefined;
      try {
        const authorization = this.database.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
            await tx.$executeRaw`SET LOCAL lock_timeout='1500ms'`;
            return tx.$queryRaw<AuthorizedScanSource[]>`
       SELECT source_document_id AS "sourceDocumentId",source_storage_key AS "sourceStorageKey",
              source_sha256 AS "sourceSha256",source_size_bytes AS "sourceSizeBytes", budget_ms AS "budgetMs"
       FROM m46.pdf_positive_read_authorized(${job}::uuid,${version}::integer,${tokenHash}::bytea)`;
          },
          { maxWait: 3000, timeout: 7500 },
        );
        const rows = await waitWithAbort(authorization, sig);
        sig.throwIfAborted();
        if (rows.length === 1) source = rows[0];
      } catch {
        if (sig.aborted) return;
        response.writeHead(404).end();
        return;
      }
      if (
        !source ||
        !isPositiveUuid(source.sourceDocumentId) ||
        typeof source.sourceStorageKey !== 'string' ||
        !source.sourceStorageKey ||
        !sealedPdfSource(source.sourceSha256, source.sourceSizeBytes) ||
        !Number.isSafeInteger(source.budgetMs) ||
        source.budgetMs > PDF_MAX_MS
      ) {
        response.writeHead(404).end();
        return;
      }
      const remaining = Math.floor(
        source.budgetMs - (performance.now() - started),
      );
      if (remaining < 1 || remaining > PDF_MAX_MS) {
        abort();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(abort, remaining);
      // openScanStreamWithAbort disposes late handles if the socket closes mid-open.
      stream = await openScanStreamWithAbort(
        (s) =>
          this.storage.openInquiryQuarantineForScan(
            source.sourceStorageKey,
            source.sourceSha256,
            source.sourceSizeBytes,
            s,
          ),
        sig,
      );
      if (sig.aborted) {
        stream.destroy();
        return;
      }
      this.streams.add(stream);
      stream.once('close', () => {
        if (stream) this.streams.delete(stream);
      });
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Scan-Content-Length': source.sourceSizeBytes.toString(),
        Trailer: 'X-Scan-Stream-Status',
      });
      const hash = createHash('sha256');
      let size = 0n;
      try {
        for await (const raw of stream) {
          sig.throwIfAborted();
          if (!(raw instanceof Uint8Array))
            throw new PrivateStorageIntegrityError();
          size += BigInt(raw.byteLength);
          if (size > source.sourceSizeBytes)
            throw new PrivateStorageIntegrityError();
          hash.update(raw);
          if (!response.write(raw)) await waitForResponseDrain(response);
        }
        sig.throwIfAborted();
        if (
          size !== source.sourceSizeBytes ||
          !hash.digest().equals(Buffer.from(source.sourceSha256))
        )
          throw new PrivateStorageIntegrityError();
      } catch (error) {
        stream.destroy();
        if (!sig.aborted && !response.destroyed && !response.writableEnded) {
          response.addTrailers({
            'X-Scan-Stream-Status':
              error instanceof PrivateStorageIntegrityError
                ? 'SOURCE_MISMATCH'
                : 'SCANNER_UNAVAILABLE',
          });
          await endResponseBounded(response);
        }
        return;
      }
      sig.throwIfAborted();
      response.addTrailers({ 'X-Scan-Stream-Status': 'COMPLETE' });
      await endResponseBounded(response);
      finished = true;
    } catch (error) {
      stream?.destroy();
      if (!sig.aborted && !response.destroyed && !response.writableEnded) {
        if (!response.headersSent) {
          response.setHeader(
            'X-Scan-Stream-Failure',
            error instanceof PrivateStorageIntegrityError
              ? 'SOURCE_MISMATCH'
              : 'SCANNER_UNAVAILABLE',
          );
          response.writeHead(503).end();
        } else response.destroy();
      }
    } finally {
      clearTimeout(timer);
      sig.removeEventListener('abort', cancel);
      request.removeListener('aborted', abort);
      response.removeListener('close', onClose);
      this.active.delete(ctl);
      if (stream) this.streams.delete(stream);
    }
  }
}
