import { createConnection, createServer, type Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  extractPersistablePdfCandidates,
  readCompletePdfResponse,
} from '../src/specification-admission/pdf-specification-parser.js';
import {
  PDF_POSITIVE_MODE,
  PDF_TEXT_PROFILE,
  type PdfVerifiedSource,
} from '../src/specification-admission/pdf-candidate-verification.js';
import { PROCESS_POLICY } from '../src/specification-admission/profile.js';

const refused = 'SPECIFICATION_PDF_PARSER_UNAVAILABLE';
const body = Buffer.from('{"synthetic":"control"}');
function frame(value = body) {
  return Buffer.concat([
    Buffer.from(
      `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${value.length}\r\nConnection: close\r\n\r\n`,
    ),
    value,
  ]);
}

// Actual exclusively owned ephemeral loopback TCP, no application/storage or
// scanner. The socket helper takes no URL; the production adapter owns its
// fixed address. Exercise bytes that Node's generic HTTP client once accepted.
async function trial(
  send: (s: Socket) => void,
  timeout = 1000,
): Promise<Buffer> {
  const peers = new Set<Socket>();
  const server = createServer((socket) => {
    peers.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => peers.delete(socket));
    socket.once('data', () => {
      // Request write-side must remain open until response EOF.
      if (socket.readableEnded) {
        socket.destroy();
        return;
      }
      send(socket);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('test server not TCP');
  const socket = createConnection({
    host: '127.0.0.1',
    port: addr.port,
    family: 4,
  });
  try {
    return await readCompletePdfResponse(
      socket,
      Buffer.from('test-only'),
      AbortSignal.timeout(timeout),
    );
  } finally {
    socket.destroy();
    for (const peer of peers) peer.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

describe('exact private PDF transport through TCP EOF (no admission)', () => {
  it('accepts one exact fragmented response only after EOF', async () => {
    const all = frame();
    await expect(
      trial((s) => {
        s.write(all.subarray(0, 20));
        setImmediate(() => s.end(all.subarray(20)));
      }),
    ).resolves.toEqual(body);
  });
  it('rejects same-chunk surplus, second response and later trailing junk on exact body', async () => {
    for (const raw of [
      Buffer.concat([frame(), Buffer.from('junk')]),
      Buffer.concat([frame(), frame()]),
    ])
      await expect(trial((s) => s.end(raw))).rejects.toThrow(refused);
    await expect(
      trial((s) => {
        s.write(frame());
        setImmediate(() => s.end('junk'));
      }),
    ).rejects.toThrow(refused);
  });
  it('rejects duplicate headers, unknown framing, truncated and oversized replies', async () => {
    const header = frame()
      .subarray(0, frame().indexOf('\r\n\r\n'))
      .toString('ascii');
    const duplicate = Buffer.concat([
      Buffer.from(header + `\r\nContent-Length: ${body.length}\r\n\r\n`),
      body,
    ]);
    const encoding = Buffer.concat([
      Buffer.from(header + '\r\nTransfer-Encoding: chunked\r\n\r\n'),
      body,
    ]);
    const truncated = frame().subarray(0, frame().length - 1);
    for (const raw of [
      duplicate,
      encoding,
      truncated,
      Buffer.concat([Buffer.from('X'.repeat(4097)), frame()]),
      frame(Buffer.alloc(65537, 1)),
    ])
      await expect(trial((s) => s.end(raw))).rejects.toThrow(refused);
  });
  it('complete Content-Length without EOF still times out and never succeeds', async () => {
    await expect(
      trial((s) => {
        s.write(frame());
      }, 100),
    ).rejects.toThrow(refused);
  });
  it('positive extraction mode rejects old/control/final/handoff/SEC flags and arbitrary URL before socket', async () => {
    const mockSource: PdfVerifiedSource = {
      documentId: 'fake',
      inquiryId: 'fake',
      mime: 'application/pdf',
      size: 1,
      sha256: '00'.repeat(32),
      policy: PROCESS_POLICY,
      profile: PDF_TEXT_PROFILE,
    };
    const env = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      M46_ISOLATED_SCAN: 'v1',
      M46_PDF_POSITIVE: PDF_POSITIVE_MODE,
      M46_PDF_PARSER_TOKEN: 'A'.repeat(43),
      M46_PDF_PARSER_URL: 'http://m46-pdf-parser:8000',
    };
    for (const [key, val] of [
      ['M46_PDF_DB_DRY', 'synthetic-observation-only'],
      ['M46_PDF_DB_CONTRACT_TEST', 'controlled-db-only'],
      ['M46_PDF_POSITIVE_CONTRACT_TEST', 'controlled-db-only'],
      ['M46_FINAL_ISOLATED', 'v1'],
      ['M46_HANDOFF_ISOLATED', 'v1'],
      ['SEC_API_02_SYNTHETIC_SCAN_ENABLED', 'true'],
      ['PGHOSTADDR', '192.0.2.1'],
      ['M46_PDF_PARSER_URL', 'https://invalid.example'],
    ]) {
      try {
        for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
        vi.stubEnv(key!, val);
        await expect(
          extractPersistablePdfCandidates(
            'fake',
            Buffer.from('x'),
            mockSource,
            new AbortController().signal,
          ),
        ).rejects.toThrow(refused);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });
});
