import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectVerifiedSource,
  SpecificationProcessingBroker,
} from '../src/specification-admission/processing-broker.js';
import {
  isolatedM46,
  localM46Database,
  MAX_SOURCE_BYTES,
} from '../src/specification-admission/profile.js';
import type { PrivateFileStorage } from '../src/storage/private-file-storage.js';

const fixture = Buffer.from('sku,quantity,unit\nMX17,1.125,pcs\n');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
afterEach(() => vi.unstubAllEnvs());
describe('M4.6 storage verifier (no scanner or grant is mocked as CLEAN)', () => {
  it('only yields a fully verified exact bounded private copy at EOF', async () => {
    const source = Readable.from([fixture.subarray(0, 5), fixture.subarray(5)]);
    const result = await collectVerifiedSource(
      async () => source,
      digest(fixture),
      fixture.length,
      new AbortController().signal,
    );
    expect(result).toEqual(fixture);
    result.fill(0);
    expect(fixture[0]).toBe(115);
  });
  it.each([
    0,
    -1,
    1.3,
    MAX_SOURCE_BYTES + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])('rejects invalid bound %j before open', async (size) => {
    const open = vi.fn();
    await expect(
      collectVerifiedSource(
        open,
        digest(fixture),
        size,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
  });
  it('rejects changed/truncated/overlong objects without returning partial bytes', async () => {
    for (const input of [
      fixture.subarray(0, -1),
      Buffer.concat([fixture, Buffer.from('x')]),
      Buffer.alloc(fixture.length),
    ]) {
      const src = Readable.from([input]);
      await expect(
        collectVerifiedSource(
          async () => src,
          digest(fixture),
          fixture.length,
          new AbortController().signal,
        ),
      ).rejects.toThrow();
      expect(src.destroyed).toBe(true);
    }
  });
  it('cancels before open and closes a late stream without reading it', async () => {
    const open = vi.fn();
    await expect(
      collectVerifiedSource(
        open,
        digest(fixture),
        fixture.length,
        AbortSignal.abort(),
      ),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    let resolveOpen!: (s: Readable) => void, notify!: () => void;
    const called = new Promise<void>((r) => {
      notify = r;
    });
    const pending = new Promise<Readable>((r) => {
      resolveOpen = r;
    });
    const ctl = new AbortController(),
      read = vi.fn(),
      stream = new Readable({ read });
    const result = collectVerifiedSource(
      async () => {
        notify();
        return pending;
      },
      digest(fixture),
      fixture.length,
      ctl.signal,
    );
    await called;
    ctl.abort();
    await expect(result).rejects.toThrow();
    resolveOpen(stream);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(stream.destroyed).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });
  it('destroys a stalled private read on cancellation before exposing a result', async () => {
    let notify!: () => void;
    const started = new Promise<void>((r) => {
      notify = r;
    });
    const ctl = new AbortController();
    const src = new Readable({
      read() {
        notify();
      },
    });
    const run = collectVerifiedSource(
      async () => src,
      digest(fixture),
      fixture.length,
      ctl.signal,
    );
    await started;
    ctl.abort();
    await expect(run).rejects.toThrow();
    expect(src.destroyed).toBe(true);
  });
  it('disabled/out-of-scope broker never opens storage or dispatches', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('M46_ISOLATED_SCAN', 'v1');
    vi.stubEnv('APP_ENV', 'development');
    const storage = { openInquiryQuarantineForScan: vi.fn() },
      broker = new SpecificationProcessingBroker(
        storage as unknown as PrivateFileStorage,
      ),
      dispatch = vi.fn();
    await expect(
      broker.withOriginal('no-grant', new AbortController().signal, dispatch),
    ).rejects.toThrow('SPECIFICATION_PROCESSING_NOT_AUTHORIZED');
    expect(storage.openInquiryQuarantineForScan).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    await broker.onApplicationShutdown();
  });
  it('ignores a flag outside disposable mode and rejects alternate DB principals/targets', () => {
    expect(
      isolatedM46({
        NODE_ENV: 'production',
        APP_ENV: 'production',
        M46_ISOLATED_SCAN: 'v1',
      }),
    ).toBe(false);
    expect(
      isolatedM46({
        NODE_ENV: 'test',
        APP_ENV: 'development',
        M46_ISOLATED_SCAN: 'v1',
      }),
    ).toBe(true);
    for (const raw of [
      'not-a-url',
      'postgresql://stdu_runtime:f@127.0.0.1/production',
      'postgresql://other:f@127.0.0.1/stdu_m46_isolated',
      'postgresql://stdu_runtime:f@example.invalid/stdu_m46_isolated',
      'postgresql://stdu_runtime:f@127.0.0.1/stdu_m46_isolated?options=-c',
      'postgresql://stdu_runtime@127.0.0.1/stdu_m46_isolated',
    ]) {
      expect(() => localM46Database(raw, 'stdu_runtime')).toThrow(
        'M46_ISOLATED_DATABASE_REQUIRED',
      );
    }
  });
});
