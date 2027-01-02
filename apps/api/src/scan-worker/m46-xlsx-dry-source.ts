// Dedicated fixed-network exact-source adapter. No generic scanner widening.
import { createHash } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { connect, isIPv4, type Socket } from 'node:net';
import { parseVersion, type Attestation } from './m46-clamd.js';
import { fetchPrivateSource, parseSnapshot } from './m46-runtime.js';
import {
  dryNeed,
  invalid,
  requireXlsxDry,
  XLSX_FIXTURES,
  type Fixture,
} from './m46-xlsx-dry.js';

import { matchesExactXlsxSource } from './m46-xlsx-dry-seals.js';

export type RawSignature = 'Eicar-Test-Signature' | 'Win.Test.EICAR_HDB-1';
export type RawResult = {
  reply: 'NO_DETECTION' | 'DETECTION';
  signature: RawSignature | null;
};
export function classifyXlsxOriginal(
  text: string,
  control: boolean,
): RawResult {
  if (text === 'stream: OK') return { reply: 'NO_DETECTION', signature: null };
  if (control)
    for (const signature of [
      'Eicar-Test-Signature',
      'Win.Test.EICAR_HDB-1',
    ] as const)
      if (text === 'stream: ' + signature + ' FOUND')
        return { reply: 'DETECTION', signature };
  throw invalid();
}
export function privateV4(value: string) {
  if (!isIPv4(value)) return false;
  const [a, b] = value.split('.').map(Number);
  return (
    a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
  );
}
export function pinnedScannerAddress(
  v4: readonly string[],
  v6: readonly string[],
  expected: string | undefined,
) {
  dryNeed(
    v4.length === 1 &&
      v6.length === 0 &&
      expected === '172.30.46.10' &&
      privateV4(v4[0]!) &&
      v4[0] === expected,
  );
  return v4[0]!;
}
export async function resolveScanner(signal: AbortSignal) {
  requireXlsxDry();
  signal.throwIfAborted();
  const resolver = new Resolver({ timeout: 1000, tries: 1 });
  const abort = () => resolver.cancel();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const v6 = resolver.resolve6('m46-clamd').catch((err: unknown) => {
      if (
        err &&
        typeof err === 'object' &&
        (err as { code?: unknown }).code === 'ENODATA'
      )
        return [];
      throw invalid();
    });
    const [a, b] = await Promise.all([resolver.resolve4('m46-clamd'), v6]);
    signal.throwIfAborted();
    return pinnedScannerAddress(a, b, process.env.M46_XLSX_SCANNER_IPV4);
  } finally {
    signal.removeEventListener('abort', abort);
    resolver.cancel();
  }
}

export function decodeProbe(body: Buffer, born: number, now: number) {
  // Flat closed JSON only; reject duplicate (even conflicting) keys, exponent,
  // float, escaped key, trailing bytes, unknown shape and UTF-8 substitutions.
  dryNeed(
    body.length > 0 &&
      body.length <= 2048 &&
      !body.some((n) => n > 126 || (n < 32 && ![9, 10, 13].includes(n))),
  );
  const json = body.toString('ascii');
  const scalar = String.raw`(?:"[A-Za-z0-9:.-]+"|(?:0|[1-9][0-9]*)|true|false)`;
  const pair = String.raw`"[A-Za-z]+"\s*:\s*` + scalar;
  dryNeed(
    new RegExp(
      String.raw`^\s*\{\s*` +
        pair +
        '(?:\\s*,\\s*' +
        pair +
        String.raw`){5}\s*\}\s*$`,
    ).test(json),
  );
  const keys = [...json.matchAll(/"([A-Za-z]+)"\s*:/g)].map((m) => m[1]);
  dryNeed(keys.length === 6 && new Set(keys).size === 6);
  const snap = parseSnapshot(JSON.parse(json), now);
  dryNeed(snap.measuredAt >= born);
  return snap;
}

async function probe(ip: string, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(2500)]);
  const born = Date.now();
  const response = await new Promise<IncomingMessage>((accept, reject) => {
    const req = request(
      {
        host: ip,
        port: 3311,
        family: 4,
        path: '/ready',
        method: 'GET',
        agent: false,
        signal,
        maxHeaderSize: 4096,
        headers: { host: 'localhost', connection: 'close' },
      },
      accept,
    );
    req.once('error', () => reject(invalid()));
    req.end();
  });
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const h = response.headersDistinct;
    dryNeed(
      response.statusCode === 200 &&
        response.httpVersion === '1.1' &&
        h['content-type']?.length === 1 &&
        h['content-type'][0] === 'application/json' &&
        h['content-length']?.length === 1 &&
        /^[1-9][0-9]{0,3}$/.test(h['content-length'][0]!) &&
        !h['content-encoding'] &&
        !h['transfer-encoding'] &&
        Number(h['content-length'][0]) <= 2048 &&
        Object.values(h).every((v) => v?.length === 1) &&
        response.socket.remoteAddress === ip,
    );
    for await (const bytes of response) {
      signal.throwIfAborted();
      dryNeed(bytes instanceof Uint8Array);
      const b = Buffer.from(bytes);
      size += b.length;
      dryNeed(size <= 2048);
      chunks.push(b);
    }
    signal.throwIfAborted();
    dryNeed(response.complete && size === Number(h['content-length'][0]));
    return decodeProbe(Buffer.concat(chunks), born, Date.now());
  } finally {
    response.destroy();
  }
}

class Session {
  private readonly socket: Socket;
  private waiter:
    { resolve(s: string): void; reject(e: Error): void } | undefined;
  private buffered = Buffer.alloc(0);
  private failure: Error | undefined;
  private ending = false;
  private ended = false;
  private id = 0;
  private readonly abort: () => void;
  constructor(
    private readonly ip: string,
    private readonly signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.socket = connect({ host: ip, port: 3310, family: 4 });
    this.socket.setNoDelay(true);
    this.abort = () => this.fail();
    signal.addEventListener('abort', this.abort, { once: true });
    this.socket.on('data', (b: Buffer) => this.receive(b));
    this.socket.on('error', () => this.fail());
    this.socket.on('end', () => {
      if (!this.ending || this.waiter || this.buffered.length) this.fail();
      else this.ended = true;
    });
    this.socket.on('close', () => {
      if (!this.ended && !this.failure) this.fail();
    });
  }
  private fail() {
    this.failure ??= invalid();
    this.waiter?.reject(this.failure);
    this.waiter = undefined;
    this.socket.destroy();
  }
  private check() {
    this.signal.throwIfAborted();
    if (this.failure) throw this.failure;
    dryNeed(!this.socket.destroyed);
  }
  private receive(b: Buffer) {
    if (!this.waiter || !b.length || this.buffered.length + b.length > 1024)
      return this.fail();
    const end = b.indexOf(0);
    if (
      (end >= 0 && end !== b.length - 1) ||
      b.subarray(0, end < 0 ? b.length : end).some((n) => n < 32 || n > 126)
    )
      return this.fail();
    this.buffered = Buffer.concat([this.buffered, b]);
    if (end < 0) return;
    const value = this.buffered.toString('ascii', 0, this.buffered.length - 1);
    const waiter = this.waiter;
    this.waiter = undefined;
    this.buffered = Buffer.alloc(0);
    waiter.resolve(value);
  }
  private write(data: Buffer | string) {
    this.check();
    return new Promise<void>((ok, bad) =>
      this.socket.write(data, (err) => (err ? bad(invalid()) : ok())),
    );
  }
  private async reply(data: Buffer | string, id: number) {
    this.check();
    dryNeed(!this.waiter && !this.buffered.length);
    const result = new Promise<string>((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
    const [reply] = await Promise.all([result, this.write(data)]);
    const prefix = id + ': ';
    dryNeed(reply.startsWith(prefix));
    return reply.slice(prefix.length);
  }
  async start() {
    if (this.socket.connecting)
      await once(this.socket, 'connect', { signal: this.signal });
    dryNeed(this.socket.remoteAddress === this.ip);
    await this.write('zIDSESSION\0');
    dryNeed((await this.reply('zPING\0', ++this.id)) === 'PONG');
  }
  async version() {
    return parseVersion(await this.reply('zVERSION\0', ++this.id), Date.now());
  }
  async scan(bytes: Buffer, control: boolean) {
    dryNeed(this.id === 2 && bytes.length > 0 && bytes.length <= 4073);
    const id = ++this.id;
    await this.write('zINSTREAM\0');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length);
    await this.write(header);
    await this.write(bytes);
    return classifyXlsxOriginal(await this.reply(Buffer.alloc(4), id), control);
  }
  async end(expectedId: number) {
    this.check();
    dryNeed(this.id === expectedId);
    this.ending = true;
    const closed = once(this.socket, 'close', { signal: this.signal });
    await Promise.all([
      closed,
      this.write('zEND\0').then(() => this.socket.end()),
    ]);
    dryNeed(!this.failure && this.ended);
  }
  dispose() {
    this.signal.removeEventListener('abort', this.abort);
    this.socket.destroy();
  }
}

async function readSealedOriginal(
  job: string,
  version: number,
  token: string,
  fixture: Fixture,
  signal: AbortSignal,
) {
  requireXlsxDry();
  dryNeed(Object.hasOwn(XLSX_FIXTURES, fixture));
  const expected = XLSX_FIXTURES[fixture];
  const source = await fetchPrivateSource(
    job,
    version,
    token,
    expected.size,
    signal,
  );
  let length = 0;
  const bytes: Buffer[] = [];
  const hash = createHash('sha256');
  const abort = () => source.content.destroy();
  signal.addEventListener('abort', abort, { once: true });
  try {
    for await (const item of source.content) {
      signal.throwIfAborted();
      dryNeed(item instanceof Uint8Array);
      const b = Buffer.from(item);
      length += b.length;
      dryNeed(length <= expected.size);
      bytes.push(b);
      hash.update(b);
    }
    dryNeed(length === expected.size && hash.digest('hex') === expected.sha);
    source.verifyCompletion();
    signal.throwIfAborted();
    const actual = Buffer.concat(bytes, length);
    dryNeed(matchesExactXlsxSource(fixture, actual));
    return actual;
  } finally {
    signal.removeEventListener('abort', abort);
    source.content.destroy();
  }
}

export async function observeXlsxScanner(
  signal: AbortSignal,
  source?: { job: string; version: number; token: string; fixture: Fixture },
) {
  const ip = await resolveScanner(signal);
  const before = await probe(ip, signal);
  const session = new Session(ip, signal);
  try {
    await session.start();
    const start = await session.version();
    let result: RawResult | undefined;
    if (source) {
      const bytes = await readSealedOriginal(
        source.job,
        source.version,
        source.token,
        source.fixture,
        signal,
      );
      try {
        result = await session.scan(bytes, source.fixture === 'av-control');
      } finally {
        bytes.fill(0);
      }
    }
    const end = await session.version();
    await session.end(source ? 4 : 3);
    const after = await probe(ip, signal);
    dryNeed((await resolveScanner(signal)) === ip);
    dryNeed(
      before.instance === after.instance &&
        before.measuredAt < after.measuredAt &&
        start.fingerprint.equals(end.fingerprint) &&
        start.age <= end.age &&
        Date.now() - end.dbDate.getTime() >= 0 &&
        Date.now() - end.dbDate.getTime() <= 86_400_000,
    );
    signal.throwIfAborted();
    return { start, end, before, after, result };
  } finally {
    session.dispose();
  }
}
export const xlsxAttestation = (a: Attestation) => ({
  engine: a.engine,
  db_version: a.dbVersion,
  db_date: a.dbDate.toISOString(),
  fingerprint: a.fingerprint.toString('hex'),
  age_seconds: a.age,
  ready: true,
});
