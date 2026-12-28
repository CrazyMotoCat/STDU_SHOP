import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { M46CsvProfile } from '../src/scan-worker/m46-profile.js';
import { verifySyntheticCsv } from '../src/scan-worker/m46-proof.js';
import {
  parseVersion,
  classifyReply,
  scanM46ExactOriginal,
} from '../src/scan-worker/m46-clamd.js';
import { parseSnapshot } from '../src/scan-worker/m46-runtime.js';

const source = Buffer.from(
  'sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n',
);
function profile(b: Buffer, step = 1) {
  const csv = new M46CsvProfile();
  for (let i = 0; i < b.length; i += step) csv.append(b.subarray(i, i + step));
  return csv.finish();
}
describe('M46 separate exact fixture verifier and bounded streaming CSV-ASCII-1', () => {
  it.each([
    source.toString(),
    'Sku count,Part-2\r\nA 1,Z-2\r\n',
    'Sku,Unit\n42,pCs',
  ])('accepts entire eligible file', (text) => {
    const b = Buffer.from(text);
    expect(profile(b)).toBe(true);
    expect(verifySyntheticCsv(b)).toEqual({
      sha: createHash('sha256').update(b).digest(),
      size: b.length,
    });
  });
  const strictInvalids = [
    '',
    'A,B',
    'A,B\n',
    'A,B\nx',
    'A,B\nx,',
    'A,B\n,x',
    'A,B\nx,y,\n',
    'A,A\nx,y',
    'A,a\nx,y',
    'A,B\nx,\u0080',
    'A,B\nx,\u0000',
    'A,B\nx,=sum',
    'A,B\nx,-1',
    'A,B\nx,@g',
    'A,B\nx,+1',
    'A,B\nx,"hi"',
    'A,B\n x,ok',
    'A,B\nok,y\r',
    'A,B\nok,y\r\n',
    'A,B\r\nx,y\n',
    'A,B\nok,y\n\n',
    'A;B\nx;y',
    '%PDF,A\n1,2',
    '\uFEFFA,B\n1,2',
    'A,B\nok,y\t',
    'A'.repeat(64) + ',B\n1,2',
    'A,B\nx,' + 'a'.repeat(1025),
    'A,B\n' + 'x,y\n'.repeat(2048),
    'A,B\n' + 'x,'.repeat(33) + 'x',
    'A,B\n' + 'x'.repeat(262145),
  ];
  it.each(strictInvalids.map((text, i) => [i, text] as const))(
    'denies entire out-of-profile sample %i',
    (_i, text) => {
      const b = Buffer.from(text);
      expect(profile(b, 61)).toBe(false);
      expect(verifySyntheticCsv(b)).toBe(null);
    },
  );
  it('accepts and refuses exact row, field, cell and byte limits', () => {
    for (const text of [
      'A,B\n' + 'x'.repeat(1024) + ',y',
      'A,B\n' + 'x,y\n'.repeat(2047),
    ]) {
      const b = Buffer.from(text);
      expect(profile(b, 3)).toBe(true);
      expect(verifySyntheticCsv(b)).not.toBe(null);
    }
    const header =
      Array.from({ length: 32 }, (_, i) => 'col' + i).join(',') + '\n';
    const row = Array(32).fill('X').join(',') + '\n';
    for (const [text, ok] of [
      [header + row.repeat(1023), true],
      [header + row.repeat(1024), false],
    ] as const) {
      expect(profile(Buffer.from(text), 2048)).toBe(ok);
      expect(!!verifySyntheticCsv(Buffer.from(text))).toBe(ok);
    }
    const line = 'a'.repeat(1021) + ',b\n';
    const almost = 'A,B\n' + line.repeat(255);
    const exact = Buffer.from(
      almost + 'a'.repeat(262144 - almost.length - 3) + ',b\n',
    );
    expect(exact.length).toBe(262144);
    for (const [b, ok] of [
      [exact, true],
      [Buffer.concat([exact, Buffer.from('x')]), false],
    ] as const) {
      expect(profile(b, 33)).toBe(ok);
      expect(!!verifySyntheticCsv(b)).toBe(ok);
    }
  });
  it('parsers agree across all ASCII substitutions in a real field and split boundaries', () => {
    for (let i = 0; i <= 255; i++) {
      const b = Buffer.from(source);
      b[24] = i;
      expect(profile(b, Math.max(1, i % 12))).toBe(!!verifySyntheticCsv(b));
    }
  });
});
function ctime(d: Date) {
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const mo = [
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
  ][d.getUTCMonth()];
  return (
    dow +
    ' ' +
    mo +
    ' ' +
    String(d.getUTCDate()).padStart(2, ' ') +
    ' ' +
    d.toISOString().slice(11, 19) +
    ' ' +
    d.getUTCFullYear()
  );
}
describe('fixed scanner protocol evidence (not a document verdict)', () => {
  const epoch = Date.UTC(2026, 1, 1, 12),
    good = 'ClamAV 1.4.7/72/' + ctime(new Date(epoch));
  it('recomputes metadata identity and actual day boundaries', () => {
    const a = parseVersion(good, epoch + 86400000);
    expect(a.age).toBe(86400);
    expect(a.fingerprint).toEqual(
      createHash('sha256')
        .update(
          JSON.stringify(['ClamAV 1.4.7', '72', new Date(epoch).toISOString()]),
        )
        .digest(),
    );
    for (const [value, now] of [
      [good, epoch - 1],
      [good, epoch + 86400001],
      [good.replace('1.4.7', '1.4.6'), epoch],
      [good.replace('/72/', '/0/'), epoch],
      [good.replace('Sun', 'Mon'), epoch],
      [good.replace('Feb  1', 'Feb 31'), epoch],
      [good + '\n', epoch],
    ] as const)
      expect(() => parseVersion(value, now)).toThrow();
  });
  it('distinguishes only bounded ordinary detection, incomplete heuristic and exact no-detection', () => {
    expect(classifyReply('stream: OK')).toBe('NO_DETECTION');
    expect(classifyReply('stream: Test.Ordinary FOUND')).toBe('DETECTION');
    for (const t of [
      'stream: OK ',
      'stream: OK\n',
      'stream: Heuristics.Limits.Exceeded.MaxFiles FOUND',
      'stream: Heuristics.Encrypted FOUND',
      'stream: Heuristics.NewAlert FOUND',
      'stream: ERROR',
      'stream: FOUND',
    ])
      expect(() => classifyReply(t)).toThrow();
  });
  it('requires live bounded resource measurements, no OOM or old instance evidence', () => {
    const now = 10000,
      base = {
        instance: '7c0d5eba-96dc-4fb9-84ca-b5dc27b78535:1:24',
        ready: true,
        measuredAt: 10000,
        oom: 0,
        oomKill: 0,
        scratchAvailableBytes: 500 * 1024 * 1024,
      };
    expect(parseSnapshot(base, now).instance).toBe(base.instance);
    for (const p of [
      { ready: false },
      { oom: 1 },
      { oomKill: 1 },
      { measuredAt: 4000 },
      { measuredAt: 10001 },
      { scratchAvailableBytes: 33 },
      { extra: 0 },
      { instance: 'other' },
    ])
      expect(() => parseSnapshot({ ...base, ...p }, now)).toThrow();
  });
});

type Mode =
  | 'ok'
  | 'wrong-id'
  | 'stale'
  | 'changed'
  | 'extra'
  | 'drop'
  | 'stall'
  | 'early'
  | 'limit'
  | 'found';
async function withDaemon(mode: Mode, fn: (port: number) => Promise<void>) {
  const openSockets = new Set<Socket>(),
    pinned = Date.now() - 4000;
  let received = 0;
  const server = createServer((s) => {
    openSockets.add(s);
    s.on('error', () => {});
    s.once('close', () => openSockets.delete(s));
    let buf = Buffer.alloc(0),
      phase = 'cmd',
      id = 0,
      versions = 0;
    s.on('data', (b: Buffer) => {
      buf = Buffer.concat([buf, b]);
      while (buf.length) {
        if (phase === 'raw') {
          if (buf.length < 4) return;
          const len = buf.readUInt32BE();
          if (buf.length < 4 + len) return;
          buf = buf.subarray(4 + len);
          if (len) {
            received += len;
            continue;
          }
          phase = 'cmd';
          if (mode === 'drop') {
            s.destroy();
            return;
          }
          if (mode === 'stall') return;
          const val =
            mode === 'limit'
              ? 'stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND'
              : mode === 'found'
                ? 'stream: Safe.Test FOUND'
                : 'stream: OK';
          s.write(
            (mode === 'wrong-id' ? 79 : id) +
              ': ' +
              val +
              '\0' +
              (mode === 'extra' ? '99: pending\0' : ''),
          );
          continue;
        }
        const idx = buf.indexOf(0);
        if (idx < 0) return;
        const cmd = buf.toString('latin1', 0, idx);
        buf = buf.subarray(idx + 1);
        if (cmd === 'zIDSESSION') continue;
        if (cmd === 'zEND') {
          s.end();
          return;
        }
        id++;
        if (cmd === 'zPING') {
          s.write(id + ': PONG\0');
        } else if (cmd === 'zVERSION') {
          versions++;
          s.write(
            id +
              ': ClamAV 1.4.7/' +
              (mode === 'changed' && versions > 1 ? '3' : '2') +
              '/' +
              ctime(new Date(mode === 'stale' ? pinned - 86400000 : pinned)) +
              '\0',
          );
        } else if (cmd === 'zINSTREAM') {
          phase = 'raw';
          if (mode === 'early') s.write(id + ': stream: OK\0');
        } else {
          s.destroy();
          return;
        }
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('test server');
    await fn(addr.port);
    return received;
  } finally {
    for (const s of openSockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
function doScan(
  port: number,
  opts: {
    mime?: string;
    sha?: Buffer;
    size?: number;
    timeout?: number;
    move?: boolean;
    badTrailer?: boolean;
    early?: boolean;
  } = {},
) {
  let n = 0;
  return scanM46ExactOriginal(
    { host: '127.0.0.1', port },
    {
      sha: opts.sha ?? createHash('sha256').update(source).digest(),
      size: opts.size ?? source.length,
      mime: opts.mime ?? 'text/csv',
    },
    async () => ({
      content: Readable.from(
        (async function* () {
          if (opts.early) await new Promise((r) => setTimeout(r, 40));
          yield source.subarray(0, 7);
          yield source.subarray(7);
        })(),
      ),
      verifyCompletion: () => {
        if (opts.badTrailer) throw new Error('no trailer');
      },
    }),
    async () => ({
      instance: opts.move && ++n > 1 ? 'other' : 'same',
      measuredAt: Date.now(),
    }),
    AbortSignal.timeout(opts.timeout ?? 2000),
  );
}
describe('one real TCP connection with controlled protocol peer; no real ClamD or DB in this suite', () => {
  it('preserves every byte and only returns separate scanner and profile observations', async () => {
    expect(
      await withDaemon('ok', async (port) => {
        const r = await doScan(port);
        expect(r.reply).toBe('NO_DETECTION');
        expect(r.profileMatches).toBe(true);
        expect(r.observed).toEqual(
          createHash('sha256').update(source).digest(),
        );
      }),
    ).toBe(source.length);
    await withDaemon('ok', async (port) => {
      expect(
        (await doScan(port, { mime: 'application/pdf' })).profileMatches,
      ).toBe(false);
    });
    await withDaemon('found', async (port) => {
      expect((await doScan(port)).reply).toBe('DETECTION');
    });
  });
  it.each([
    'wrong-id',
    'changed',
    'stale',
    'extra',
    'drop',
    'stall',
    'early',
    'limit',
  ] as const)('rejects %s result', async (mode) => {
    await withDaemon(mode, async (port) => {
      await expect(
        doScan(port, {
          timeout: mode === 'stall' ? 150 : 2000,
          early: mode === 'early',
        }),
      ).rejects.toThrow();
    });
  });
  it.each([
    { sha: Buffer.alloc(32) },
    { size: source.length - 1 },
    { size: source.length + 1 },
    { move: true },
    { badTrailer: true },
  ])('requires exact source and resource identity', async (opts) => {
    await withDaemon('ok', async (port) => {
      await expect(doScan(port, opts)).rejects.toThrow();
    });
  });
});
