import { createHash } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import {
  canonicalDigest,
  type SourceExtraction,
} from '../specifications/specification-match-types.js';
import { isolatedM46, PROCESS_POLICY } from './profile.js';
import {
  PDF_MAX_CANDIDATE_BYTES,
  PDF_MAX_SOURCE_BYTES,
  PDF_POSITIVE_MODE,
  sealedPdfSource,
  validateSealedPdfExtraction,
  type PdfVerifiedSource,
} from './pdf-candidate-verification.js';

const refused = () => new Error('SPECIFICATION_PDF_PARSER_UNAVAILABLE');
const MAX_HEADER = 4096;

function endpoint(env: NodeJS.ProcessEnv) {
  const token = env.M46_PDF_PARSER_TOKEN;
  const url = env.M46_PDF_PARSER_URL;
  if (
    !isolatedM46(env) ||
    env.M46_PDF_POSITIVE !== PDF_POSITIVE_MODE ||
    env.M46_PDF_DB_DRY !== undefined ||
    env.M46_PDF_DB_CONTRACT_TEST !== undefined ||
    env.M46_PDF_POSITIVE_CONTRACT_TEST !== undefined ||
    env.M46_HANDOFF_ISOLATED !== undefined ||
    env.M46_FINAL_ISOLATED !== undefined ||
    Object.keys(env).some(
      (key) => /^PG[A-Z0-9_]+$/.test(key) && env[key] !== undefined,
    ) ||
    ![undefined, 'false'].includes(env.SEC_API_02_SYNTHETIC_SCAN_ENABLED) ||
    !token ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !['http://m46-pdf-parser:8000', 'http://127.0.0.1:8000'].includes(url ?? '')
  )
    throw refused();
  return {
    token,
    hostname:
      url === 'http://m46-pdf-parser:8000' ? 'm46-pdf-parser' : '127.0.0.1',
  };
}

function exactResponse(frame: Buffer): Buffer {
  const at = frame.indexOf('\r\n\r\n');
  if (at < 1 || at > MAX_HEADER) throw refused();
  const rawHead = frame.subarray(0, at);
  if (
    rawHead.some(
      (byte) => byte !== 10 && byte !== 13 && (byte < 32 || byte > 126),
    )
  )
    throw refused();
  const [status, ...lines] = rawHead.toString('ascii').split('\r\n');
  if (status !== 'HTTP/1.1 200 OK' || lines.length !== 3) throw refused();
  const headers = new Map<string, string>();
  for (const line of lines) {
    const parsed = /^([a-zA-Z0-9-]+): ([\x20-\x7e]+)$/.exec(line);
    if (!parsed) throw refused();
    const name = parsed[1]!.toLowerCase();
    if (
      !['content-type', 'content-length', 'connection'].includes(name) ||
      headers.has(name)
    )
      throw refused();
    headers.set(name, parsed[2]!);
  }
  const length = headers.get('content-length');
  if (
    headers.get('content-type') !== 'application/json' ||
    headers.get('connection')?.toLowerCase() !== 'close' ||
    !length ||
    !/^[1-9][0-9]{0,5}$/.test(length) ||
    Number(length) > PDF_MAX_CANDIDATE_BYTES
  )
    throw refused();
  const body = frame.subarray(at + 4);
  // Read through actual TCP EOF, not merely Content-Length completion. A
  // second response, trailing junk or truncated body can never qualify.
  if (body.length !== Number(length)) throw refused();
  return body;
}

/** Internal transport only: a single connected socket, one bounded request,
 * no half-close until peer EOF. The caller chooses a fixed private endpoint;
 * this function never opens a destination or accepts one from a request. */
export function readCompletePdfResponse(
  socket: Socket,
  wire: Buffer,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    let wrote = false;
    let eof = false;
    const fail = () => finish();
    const finish = (body?: Buffer) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', fail);
      socket.destroy();
      if (body) resolve(body);
      else reject(refused());
    };
    socket.on('error', fail);
    if (
      !Buffer.isBuffer(wire) ||
      wire.length < 1 ||
      wire.length > MAX_HEADER + PDF_MAX_SOURCE_BYTES
    ) {
      fail();
      return;
    }
    socket.once('close', () => {
      if (!eof) fail();
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      if (
        !Buffer.isBuffer(chunk) ||
        signal.aborted ||
        total + chunk.length > MAX_HEADER + 4 + PDF_MAX_CANDIDATE_BYTES
      ) {
        fail();
        return;
      }
      total += chunk.length;
      chunks.push(chunk);
    });
    socket.once('end', () => {
      eof = true;
      if (settled) return;
      if (!wrote || signal.aborted) {
        fail();
        return;
      }
      try {
        finish(exactResponse(Buffer.concat(chunks, total)));
      } catch {
        fail();
      }
    });
    const write = () => {
      if (settled || signal.aborted) {
        fail();
        return;
      }
      // Do NOT call end(): the parser treats request-side EOF or surplus as
      // cancellation. The server closes after exactly one complete response.
      try {
        socket.write(wire, (error) => {
          if (error) fail();
          else wrote = true;
        });
      } catch {
        fail();
      }
    };
    signal.addEventListener('abort', fail, { once: true });
    if (signal.aborted) {
      fail();
      return;
    }
    if (socket.connecting) socket.once('connect', write);
    else if (!socket.destroyed) write();
    else fail();
  });
}

/** Private fixed microservice adapter. Receives only exact verified broker
 * bytes for a DB-bound sealed PDF profile, never a request URL/path/credential.
 * No parser candidate creates business authority. The caller must persist in
 * the existing fenced grant transaction with independent DB validation. */
export async function extractPersistablePdfCandidates(
  runId: string,
  bytes: Buffer,
  source: PdfVerifiedSource,
  parent: AbortSignal,
): Promise<SourceExtraction> {
  const { token, hostname } = endpoint(process.env);
  const expected = sealedPdfSource(bytes, source);
  const signal = AbortSignal.any([parent, AbortSignal.timeout(6000)]);
  signal.throwIfAborted();
  try {
    const head = Buffer.from(
      [
        'POST /internal/v1/m46/pdf-extract HTTP/1.1',
        `Host: ${hostname}:8000`,
        `Authorization: Bearer ${token}`,
        'Content-Type: application/octet-stream',
        `Content-Length: ${bytes.length}`,
        `X-Source-Sha256: ${source.sha256}`,
        `X-Source-Policy: ${PROCESS_POLICY}`,
        'Accept: application/json',
        'Connection: close',
        '',
        '',
      ].join('\r\n'),
      'ascii',
    );
    if (head.length > MAX_HEADER) throw refused();
    const socket = createConnection({ host: hostname, port: 8000, family: 4 });
    const raw = await readCompletePdfResponse(
      socket,
      Buffer.concat([head, bytes]),
      signal,
    );
    signal.throwIfAborted();
    // Independently calculated exact canonical bytes reject duplicate keys and
    // alternate serialization before JSON parsing; never substitute expected.
    if (
      createHash('sha256').update(raw).digest('hex') !==
      canonicalDigest(expected)
    )
      throw refused();
    const value: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(raw),
    );
    return validateSealedPdfExtraction(runId, bytes, source, value);
  } catch {
    throw refused();
  }
}
