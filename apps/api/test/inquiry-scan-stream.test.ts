import { randomBytes, randomUUID } from 'node:crypto';
import { request, type ClientRequest, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import type { PrismaDatabase } from '../src/database/database.module.js';
import { InquiryScanStreamServer } from '../src/inquiries/scan-stream.server.js';
import { syntheticDatabase } from '../src/scan-worker/synthetic-profile.js';
import type { PrivateFileStorage } from '../src/storage/private-file-storage.js';

function waitForEvent<T>(event: Promise<T>, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${description}`)),
      1_500,
    );
  });
  return Promise.race([event, timeout]).finally(() => clearTimeout(timer));
}

it('aborts the storage open and destroys a late scan stream without reading it after disconnect', async () => {
  vi.stubEnv('SEC_API_02_SYNTHETIC_SCAN_ENABLED', 'true');
  vi.stubEnv('APP_ENV', 'development');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv(
    'STAFF_DATABASE_URL',
    `postgresql://stdu_runtime@127.0.0.1/${syntheticDatabase}`,
  );
  vi.stubEnv('SEC_API_02_STREAM_PORT', '0');
  const source = {
    sourceDocumentId: randomUUID(),
    sourceStorageKey: 'a'.repeat(64),
    sourceSha256: Buffer.alloc(32),
    sourceSizeBytes: 1n,
  };
  const db = {
    $queryRaw: async () => [{ name: syntheticDatabase }],
    $transaction: async (operation: (tx: object) => Promise<unknown>) =>
      operation({
        $executeRaw: async () => 0,
        $queryRaw: async () => [source],
      }),
  } as unknown as PrismaDatabase;
  let release!: (stream: Readable) => void;
  const opening = new Promise<Readable>((resolve) => {
    release = resolve;
  });
  let opened!: (signal: AbortSignal | undefined) => void;
  const entered = new Promise<AbortSignal | undefined>((resolve) => {
    opened = resolve;
  });
  const open = vi.fn(
    async (
      _key: string,
      _hash: Uint8Array,
      _size: bigint,
      signal?: AbortSignal,
    ) => {
      opened(signal);
      return opening;
    },
  );
  const storage = {
    openInquiryQuarantineForScan: open,
  } as unknown as PrivateFileStorage;
  const listener = new InquiryScanStreamServer(db, storage);
  let reads = 0;
  const lateStream = new Readable({
    read() {
      reads++;
      this.push(Buffer.from('x'));
      this.push(null);
    },
  });
  let client: ClientRequest | undefined;
  try {
    await listener.onApplicationBootstrap();
    // Observe the server-side close, not just the client socket, to make the race deterministic.
    const server = Reflect.get(listener, 'server') as Server;
    const closed = new Promise<void>((resolve) => {
      server.once('request', (_request, response) =>
        response.once('close', resolve),
      );
    });
    client = request({
      host: '127.0.0.1',
      port: listener.port,
      method: 'POST',
      path: `/internal/inquiry-scan/jobs/${randomUUID()}/content`,
      headers: {
        'x-scan-lease-token': randomBytes(32).toString('base64url'),
        'x-scan-job-version': '1',
        'content-length': '0',
      },
    });
    client.on('error', () => {});
    client.end();
    const signal = await waitForEvent(entered, 'storage open');
    client.destroy();
    await waitForEvent(closed, 'server response close');
    release(lateStream);
    await vi.waitFor(() => expect(lateStream.destroyed).toBe(true));
    expect(open).toHaveBeenCalledTimes(1);
    expect(reads).toBe(0);
    expect(signal?.aborted).toBe(true);
  } finally {
    client?.destroy();
    release(lateStream);
    lateStream.destroy();
    try {
      await listener.onApplicationShutdown();
    } finally {
      vi.unstubAllEnvs();
    }
  }
});
