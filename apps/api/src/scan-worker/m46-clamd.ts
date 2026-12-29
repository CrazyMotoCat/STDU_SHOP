import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { M46CsvProfile, CSV_LIMIT } from './m46-profile.js';

export const ENGINE = 'ClamAV 1.4.7';
export type Failure =
  | 'SCANNER_UNAVAILABLE'
  | 'SCAN_TIMEOUT'
  | 'STREAM_INTERRUPTED'
  | 'PROTOCOL_ERROR'
  | 'SIGNATURES_STALE'
  | 'SIGNATURES_CHANGED'
  | 'SOURCE_MISMATCH'
  | 'SCAN_LIMIT_EXCEEDED'
  | 'ENCRYPTED_OR_UNSCANNABLE'
  | 'INTERNAL_ERROR';
export class ScanError extends Error {
  readonly code: Failure;
  readonly retryable: boolean;
  constructor(code: Failure, retryable = false) {
    super(code);
    this.code = code;
    this.retryable = retryable;
  }
}
const protocol = () => new ScanError('PROTOCOL_ERROR');
const unavailable = () => new ScanError('SCANNER_UNAVAILABLE', true);

export interface Attestation {
  readonly engine: string;
  readonly dbVersion: string;
  readonly dbDate: Date;
  readonly fingerprint: Buffer;
  readonly age: number;
}
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function parseVersion(text: string, now: number): Attestation {
  const match =
    /^ClamAV (1\.4\.7)\/([1-9][0-9]{0,9})\/([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ([ 0-3][0-9]) ([0-2][0-9]):([0-5][0-9]):([0-5][0-9]) (20[0-9]{2})$(?![\s\S])/.exec(
      text,
    );
  if (!match) throw protocol();
  const [, , dbVersion, week, mon, day, hh, mm, ss, year] = match;
  const month = MONTH.indexOf(mon!);
  const date = new Date(Date.UTC(+year!, month, +day!, +hh!, +mm!, +ss!));
  if (
    month < 0 ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== +day! ||
    +hh! > 23 ||
    WEEK[date.getUTCDay()] !== week
  )
    throw protocol();
  const elapsed = now - date.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 86_400_000)
    throw new ScanError('SIGNATURES_STALE', true);
  return {
    engine: ENGINE,
    dbVersion: dbVersion!,
    dbDate: date,
    age: Math.floor(elapsed / 1000),
    fingerprint: createHash('sha256')
      .update(JSON.stringify([ENGINE, dbVersion, date.toISOString()]))
      .digest(),
  };
}

export function classifyReply(reply: string): 'NO_DETECTION' | 'DETECTION' {
  if (reply === 'stream: OK') return 'NO_DETECTION';
  if (
    /^stream: [A-Za-z0-9][A-Za-z0-9._:+-]{0,159} FOUND$(?![\s\S])/.test(reply)
  ) {
    if (
      /^stream: Heuristics\.(?:Limits\.Exceeded|XZ\.DicSizeLimit)/i.test(reply)
    )
      throw new ScanError('SCAN_LIMIT_EXCEEDED');
    if (/^stream: Heuristics\./i.test(reply))
      throw new ScanError('ENCRYPTED_OR_UNSCANNABLE');
    return 'DETECTION';
  }
  throw protocol();
}

// At most one command/reply in flight. Data outside its reply window is a
// protocol fault, including any result arriving before INSTREAM has its EOF.
class Session {
  readonly socket: Socket;
  readonly signal: AbortSignal;
  private waiter:
    { resolve(s: string): void; reject(e: Error): void } | undefined;
  private buffer = Buffer.alloc(0);
  private failure: Error | undefined;
  private ending = false;
  private ended = false;
  private id = 0;
  private readonly abort: () => void;

  constructor(host: string, port: number, signal: AbortSignal) {
    signal.throwIfAborted();
    this.signal = signal;
    const s = connect({ host, port });
    this.socket = s;
    s.setNoDelay(true);
    this.abort = () => this.fail(new ScanError('SCAN_TIMEOUT', true));
    signal.addEventListener('abort', this.abort, { once: true });
    s.on('data', (b: Buffer) => this.receive(b));
    s.on('error', () => this.fail(unavailable()));
    s.on('end', () => {
      if (!this.ending || this.waiter || this.buffer.length)
        return this.fail(protocol());
      this.ended = true;
    });
    s.on('close', () => {
      if (!this.ended && !this.failure) this.fail(unavailable());
    });
  }
  private fail(err: Error) {
    this.failure ??= err;
    this.waiter?.reject(this.failure);
    this.waiter = undefined;
    this.socket.destroy();
  }
  private check() {
    this.signal.throwIfAborted();
    if (this.failure) throw this.failure;
    if (this.socket.destroyed) throw unavailable();
  }
  private receive(b: Buffer) {
    if (!this.waiter || !b.length || this.buffer.length + b.length > 1024)
      return this.fail(protocol());
    const end = b.indexOf(0);
    if (
      (end >= 0 && end !== b.length - 1) ||
      b.subarray(0, end < 0 ? b.length : end).some((n) => n < 32 || n > 126)
    )
      return this.fail(protocol());
    this.buffer = Buffer.concat([this.buffer, b]);
    if (end < 0) return;
    const value = this.buffer.toString('latin1', 0, this.buffer.length - 1);
    const waiter = this.waiter;
    this.waiter = undefined;
    this.buffer = Buffer.alloc(0);
    waiter.resolve(value);
  }
  private write(data: Buffer | string) {
    this.check();
    return new Promise<void>((resolve, reject) =>
      this.socket.write(data, (err) =>
        err ? reject(unavailable()) : resolve(),
      ),
    );
  }
  async start() {
    if (this.socket.connecting)
      await once(this.socket, 'connect', { signal: this.signal });
    await this.write('zIDSESSION\0');
  }
  private async request(data: Buffer | string, id: number) {
    this.check();
    if (this.waiter || this.buffer.length) throw protocol();
    const response = new Promise<string>((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
    const [record] = await Promise.all([response, this.write(data)]);
    const prefix = id + ': ';
    if (!record.startsWith(prefix)) throw protocol();
    return record.slice(prefix.length);
  }
  async ping() {
    if ((await this.request('zPING\0', ++this.id)) !== 'PONG') throw protocol();
  }
  async version() {
    return parseVersion(
      await this.request('zVERSION\0', ++this.id),
      Date.now(),
    );
  }
  async stream(
    content: Readable,
    expectedSha: Buffer,
    expectedSize: number,
    mime: string,
    verifyCompletion: () => void,
  ) {
    if (
      expectedSha.length !== 32 ||
      !Number.isSafeInteger(expectedSize) ||
      expectedSize <= 0 ||
      expectedSize > 50 * 1024 * 1024
    )
      throw new ScanError('SOURCE_MISMATCH');
    const id = ++this.id;
    await this.write('zINSTREAM\0');
    const hash = createHash('sha256');
    const profile =
      mime === 'text/csv' && expectedSize <= CSV_LIMIT
        ? new M46CsvProfile()
        : undefined;
    let size = 0;
    for await (const raw of content) {
      this.check();
      if (!(raw instanceof Uint8Array)) throw protocol();
      const chunk = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      size += chunk.length;
      if (size > expectedSize) throw new ScanError('SOURCE_MISMATCH');
      hash.update(chunk);
      profile?.append(chunk);
      for (let i = 0; i < chunk.length; i += 65536) {
        const part = chunk.subarray(i, i + 65536);
        const length = Buffer.allocUnsafe(4);
        length.writeUInt32BE(part.length);
        await this.write(length);
        await this.write(part);
      }
    }
    const observed = hash.digest();
    if (size !== expectedSize || !observed.equals(expectedSha))
      throw new ScanError('SOURCE_MISMATCH');
    verifyCompletion();
    const reply = classifyReply(await this.request(Buffer.alloc(4), id));
    return {
      reply,
      profileMatches: profile?.finish() === true,
      observed,
      size,
    };
  }
  async end() {
    this.check();
    this.ending = true;
    const closed = once(this.socket, 'close', { signal: this.signal });
    await Promise.all([
      closed,
      this.write('zEND\0').then(() => {
        this.socket.end();
      }),
    ]);
    if (this.failure || !this.ended) throw protocol();
  }
  dispose() {
    this.signal.removeEventListener('abort', this.abort);
    this.socket.destroy();
  }
}
export type ScanSource = { content: Readable; verifyCompletion: () => void };
export type Snapshot = { instance: string; measuredAt: number };
export type ResourceReader = (signal: AbortSignal) => Promise<Snapshot>;
export interface Endpoint {
  host: string;
  port: number;
}
export interface ScanSourceInfo {
  sha: Buffer;
  size: number;
  mime: string;
}
export function verifyStreamTrailer(content: IncomingMessage) {
  if (content.trailers['x-scan-stream-status'] === 'SOURCE_MISMATCH')
    throw new ScanError('SOURCE_MISMATCH');
  if (
    !content.complete ||
    content.trailers['x-scan-stream-status'] !== 'COMPLETE' ||
    content.trailersDistinct['x-scan-stream-status']?.length !== 1
  )
    throw new ScanError('STREAM_INTERRUPTED', true);
}

async function preflight(session: Session, resource: ResourceReader) {
  await session.start();
  await session.ping();
  const snapshot = await resource(session.signal);
  const attestation = await session.version();
  return { snapshot, attestation };
}
export async function assertScannerReady(
  endpoint: Endpoint,
  resource: ResourceReader,
  parent: AbortSignal,
) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(7_500)]);
  const session = new Session(endpoint.host, endpoint.port, signal);
  try {
    const { attestation } = await preflight(session, resource);
    await session.end();
    if (Date.now() - attestation.dbDate.getTime() > 86_400_000)
      throw new ScanError('SIGNATURES_STALE', true);
    return attestation;
  } finally {
    session.dispose();
  }
}

// This is an internal scanner fact, NOT a disposition or document capability.
// No external byte-processing consumer is called by this module.
export async function scanM46ExactOriginal(
  endpoint: Endpoint,
  info: ScanSourceInfo,
  acquireSource: (s: AbortSignal) => Promise<ScanSource>,
  resource: ResourceReader,
  parent: AbortSignal,
) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(180_000)]);
  const session = new Session(endpoint.host, endpoint.port, signal);
  let stream: Readable | undefined;
  const abort = () => stream?.destroy();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const { snapshot, attestation: start } = await preflight(session, resource);
    const source = await acquireSource(signal);
    stream = source.content;
    signal.throwIfAborted();
    const observation = await session.stream(
      stream,
      info.sha,
      info.size,
      info.mime,
      source.verifyCompletion,
    );
    const end = await session.version();
    const latest = await resource(signal);
    await session.end();
    if (
      !start.fingerprint.equals(end.fingerprint) ||
      start.age > end.age ||
      latest.instance !== snapshot.instance ||
      latest.measuredAt < snapshot.measuredAt
    )
      throw new ScanError('SIGNATURES_CHANGED');
    // Both attestations checked against real wall time; do not retain a result
    // past the age threshold even if the version was fresh a moment earlier.
    if (Date.now() - end.dbDate.getTime() > 86_400_000)
      throw new ScanError('SIGNATURES_STALE', true);
    return { ...observation, start, end };
  } finally {
    signal.removeEventListener('abort', abort);
    stream?.destroy();
    session.dispose();
  }
}
