import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LabNotificationReceiver,
  LabNotificationReceiverError,
  notificationEventId,
  notificationPayloadDigest,
  validateNotificationEvent,
  type LabNotificationEvent,
  type LabNotificationReceiverMode,
} from '../src/quote-lab/notification-receiver.js';

const REVISION = '12345678-90ab-4cde-8f01-234567890abc';
const AT = '2027-01-02T03:04:05.006Z';
const EMAIL_ID =
  'd0ac7380ba3dba656bcb0e0037bb71f10d28779f8799007ee2ec6e996457ed8d';
const EMAIL_DIGEST =
  'd83957a7f19ca91c03023d013ccccd49373306f486b48fa139f0fb7b0c2d2f0a';
const TG_ID =
  '1aee13a5f7307b466aff29336083e0551f4404f4d7726fdb1ff34df019922494';
const TG_DIGEST =
  '091a1e15274c863d1ad26b5c82f761ba7640cf4e4a910f00a2e758beda442b6b';
function event(
  channel: LabNotificationEvent['channel'] = 'TEST_EMAIL',
  revisionId = REVISION,
): LabNotificationEvent {
  return {
    eventId: notificationEventId(revisionId, channel),
    kind: 'QUOTE_REVISION_ISSUED',
    revisionId,
    issuedAt: AT,
    channel,
  };
}
const ack = { eventId: EMAIL_ID, payloadDigest: EMAIL_DIGEST };
let dir: string;
let path: string;
const handles: LabNotificationReceiver[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stdu-m5-receiver-unit-'));
  path = join(dir, 'receiver.sqlite');
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  rmSync(dir, { recursive: true, force: true });
});
function open(mode: LabNotificationReceiverMode = 'OK') {
  const sink = new LabNotificationReceiver(path, mode);
  handles.push(sink);
  return sink;
}
function denied(
  code: LabNotificationReceiverError['code'],
  attempt: () => unknown,
) {
  let error: unknown;
  try {
    attempt();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(LabNotificationReceiverError);
  expect(error).toMatchObject({
    name: 'LabNotificationReceiverError',
    code,
    message: code,
  });
}

describe('receiver uncertain storage outcomes', () => {
  it('does not claim a known missing effect on an unexpected SQLite error; retry can obtain the exact receipt', () => {
    const sink = open();
    const competing = new DatabaseSync(path);
    try {
      competing.exec('BEGIN IMMEDIATE');
      denied('ACK_UNKNOWN', () => sink.receive(event()));
      competing.exec('ROLLBACK');
      expect(sink.count()).toBe(0);
      expect(sink.receive(event())).toEqual(ack);
      expect(sink.count()).toBe(1);
    } finally {
      competing.close();
    }
  }, 10_000);
});
describe('sealed M5 notification protocol', () => {
  it('pins ID by revision and synthetic channel and canonicalized digest, not object key insertion order', () => {
    expect(notificationEventId(REVISION, 'TEST_EMAIL')).toBe(EMAIL_ID);
    expect(notificationEventId(REVISION, 'TEST_TELEGRAM')).toBe(TG_ID);
    const reordered = {
      channel: 'TEST_EMAIL',
      issuedAt: AT,
      revisionId: REVISION,
      kind: 'QUOTE_REVISION_ISSUED',
      eventId: EMAIL_ID,
    };
    expect(validateNotificationEvent(reordered)).toEqual(event());
    expect(Object.keys(validateNotificationEvent(reordered))).toEqual([
      'eventId',
      'kind',
      'revisionId',
      'issuedAt',
      'channel',
    ]);
    expect(
      notificationPayloadDigest(validateNotificationEvent(reordered)),
    ).toBe(EMAIL_DIGEST);
    expect(notificationPayloadDigest(event('TEST_TELEGRAM'))).toBe(TG_DIGEST);
    expect(
      notificationPayloadDigest({
        ...event(),
        issuedAt: '2027-01-02T03:04:05.007Z',
      }),
    ).not.toBe(EMAIL_DIGEST);
    expect(
      notificationEventId('12345678-90ab-4cde-8f01-234567890abd', 'TEST_EMAIL'),
    ).not.toBe(EMAIL_ID);
  });
  it.each([
    null,
    undefined,
    false,
    'not an event',
    {},
    { ...event(), eventId: 'z'.repeat(64) },
    { ...event(), eventId: EMAIL_ID.toUpperCase() },
    { ...event(), eventId: EMAIL_ID + '\n' },
    { ...event(), eventId: TG_ID },
    { ...event(), revisionId: REVISION.toUpperCase() },
    { ...event(), revisionId: REVISION + '\n' },
    { ...event(), revisionId: 'untrusted' },
    { ...event(), issuedAt: '2027-02-29T00:00:00.000Z' },
    { ...event(), issuedAt: '0000-01-01T00:00:00.000Z' },
    { ...event(), issuedAt: '2027-01-01T00:00:00.000+00:00' },
    { ...event(), issuedAt: '2027-01-01T00:00:00Z' },
    { ...event(), issuedAt: '2027-01-01T00:00:00.0000Z' },
    { ...event(), issuedAt: 'x'.repeat(1024 * 1024) },
    { ...event(), kind: 'INTEREST_RECORDED' },
    { ...event(), channel: 'EMAIL' },
    { ...event(), channel: 'TELEGRAM' },
    { ...event(), channel: 'TEST_TELEGRAM' },
    { ...event(), channel: null },
    { ...event(), to: 'not-an-allowed-address' },
    { ...event(), url: 'not-an-allowed-link' },
    { ...event(), token: 'not-an-allowed-token' },
    { ...event(), total: '12.00' },
    { ...event(), [Symbol('extra')]: 'hidden' },
    Object.defineProperty(event(), 'hidden', { value: 1, enumerable: false }),
    Object.create(event()) as unknown,
  ])(
    'rejects malformed, arbitrary, or extended input %# without any receipt',
    (input) => {
      const sink = open();
      denied('INVALID_INPUT', () => sink.receive(input));
      expect(sink.count()).toBe(0);
    },
  );
  it('rejects accessors without invoking getters and rejects array input', () => {
    const sink = open();
    let calls = 0;
    const decorated = Object.defineProperty(event(), 'issuedAt', {
      get() {
        calls++;
        return AT;
      },
      enumerable: true,
    });
    denied('INVALID_INPUT', () => sink.receive(decorated));
    denied('INVALID_INPUT', () => sink.receive([event()]));
    expect(calls).toBe(0);
    expect(sink.count()).toBe(0);
  });
});
describe('dedicated durable local receiver', () => {
  it('makes unavailability effect-free, then loses an ACK only after a durable commit; restart replays exact ACK', () => {
    let sink = open('UNAVAILABLE');
    denied('UNAVAILABLE', () => sink.receive(event()));
    expect(sink.count()).toBe(0);
    sink.setMode('ACK_LOSS_AFTER_COMMIT');
    denied('ACK_LOSS_AFTER_COMMIT', () => sink.receive(event()));
    expect(sink.count()).toBe(1);
    denied('ACK_LOSS_AFTER_COMMIT', () => sink.receive(event()));
    expect(sink.count()).toBe(1);
    sink.close();
    sink = open();
    expect(sink.receive(event())).toEqual(ack);
    expect(sink.count()).toBe(1);
    expect(sink.receive(event('TEST_TELEGRAM'))).toEqual({
      eventId: TG_ID,
      payloadDigest: TG_DIGEST,
    });
    expect(sink.count()).toBe(2);
    // Inspect the actual persistent store independently; no raw contact, quote
    // payload, link, token or commercial value was written.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(
        db
          .prepare(
            "SELECT name FROM pragma_table_info('notification_receipts') ORDER BY cid",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(['event_id', 'payload_digest']);
      expect(
        db
          .prepare('SELECT * FROM notification_receipts ORDER BY event_id')
          .all(),
      ).toEqual([
        { event_id: TG_ID, payload_digest: TG_DIGEST },
        { event_id: EMAIL_ID, payload_digest: EMAIL_DIGEST },
      ]);
    } finally {
      db.close();
    }
  });
  it('rejects changed payload with identical valid event ID, preserves the first committed digest and never produces an ACK for the conflict', () => {
    const a = open();
    const b = open();
    expect(a.receive(event())).toEqual(ack);
    const changed = { ...event(), issuedAt: '2027-01-02T03:04:05.007Z' };
    expect(changed.eventId).toBe(EMAIL_ID);
    denied('CONFLICT', () => b.receive(changed));
    b.setMode('ACK_LOSS_AFTER_COMMIT');
    denied('CONFLICT', () => b.receive(changed));
    expect(b.count()).toBe(1);
    a.close();
    b.close();
    const c = open();
    expect(c.receive(event())).toEqual(ack);
    denied('CONFLICT', () => c.receive(changed));
    expect(c.count()).toBe(1);
  });
  it('bounds new receipt accumulation without dropping existing dedupe keys', () => {
    const sink = open();
    expect(sink.receive(event())).toEqual(ack);
    const db = new DatabaseSync(path);
    try {
      // Seed only this disposable receiver DB in one transaction. Synthetic
      // hexadecimal digests are enough to exercise the exact capacity boundary.
      const insert = db.prepare(
        'INSERT INTO notification_receipts(event_id,payload_digest) VALUES(?,?)',
      );
      db.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < 16383; i++)
        insert.run(i.toString(16).padStart(64, '0'), '0'.repeat(64));
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    expect(sink.count()).toBe(16384);
    denied('UNAVAILABLE', () => sink.receive(event('TEST_TELEGRAM')));
    expect(sink.receive(event())).toEqual(ack);
    expect(sink.count()).toBe(16384);
  });
  it('never creates a DB from a relative path, arbitrary storage mode, or memory-only setting', () => {
    const badMode = 'OTHER' as LabNotificationReceiverMode;
    denied('INVALID_INPUT', () => new LabNotificationReceiver(path, badMode));
    denied(
      'INVALID_INPUT',
      () => new LabNotificationReceiver('receiver.sqlite'),
    );
    denied('INVALID_INPUT', () => new LabNotificationReceiver(':memory:'));
    expect(existsSync(path)).toBe(false);
  });
  it('preserves unknown files, a different real SQLite database, and symlink targets byte-for-byte', () => {
    const existing = join(dir, 'unknown.sqlite');
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from('foreign data, untouched'),
    ]) {
      writeFileSync(existing, bytes);
      denied('CONFLICT', () => new LabNotificationReceiver(existing));
      expect(readFileSync(existing)).toEqual(bytes);
    }
    const foreign = join(dir, 'foreign.sqlite');
    const d = new DatabaseSync(foreign);
    d.exec(
      "PRAGMA application_id=42; CREATE TABLE foreign_data (text TEXT); INSERT INTO foreign_data VALUES('preserve');",
    );
    d.close();
    const before = readFileSync(foreign);
    denied('CONFLICT', () => new LabNotificationReceiver(foreign));
    expect(readFileSync(foreign)).toEqual(before);
    symlinkSync(foreign, path);
    denied('CONFLICT', () => new LabNotificationReceiver(path));
    expect(readFileSync(foreign)).toEqual(before);
  });
  it('rejects unexpected schema and never repairs or overwrites it', () => {
    open().close();
    const d = new DatabaseSync(path);
    d.exec(
      "CREATE TABLE unrelated (text TEXT); INSERT INTO unrelated VALUES('untouched');",
    );
    d.close();
    const before = readFileSync(path);
    denied('CONFLICT', () => new LabNotificationReceiver(path));
    expect(readFileSync(path)).toEqual(before);
  });
  it('rejects a user schema name that would be hidden by an SQL LIKE underscore wildcard, including already-open receivers', () => {
    const sink = open();
    expect(sink.receive(event())).toEqual(ack);
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE sqlitex_preserve (text TEXT); INSERT INTO sqlitex_preserve VALUES('untouched');",
    );
    db.close();
    const before = readFileSync(path);
    denied('CONFLICT', () => sink.receive(event('TEST_TELEGRAM')));
    denied('CONFLICT', () => sink.receive(event()));
    expect(sink.count()).toBe(1);
    expect(readFileSync(path)).toEqual(before);
    sink.close();
    denied('CONFLICT', () => new LabNotificationReceiver(path));
    expect(readFileSync(path)).toEqual(before);
    const check = new DatabaseSync(path, { readOnly: true });
    try {
      expect(
        check.prepare('SELECT text FROM sqlitex_preserve').get()?.text,
      ).toBe('untouched');
      expect(
        check.prepare('SELECT COUNT(*) AS n FROM notification_receipts').get()
          ?.n,
      ).toBe(1);
    } finally {
      check.close();
    }
  });
  it('rejects closed WAL-format own and foreign SQLite files before opening them or creating sidecars', () => {
    open().close();
    const foreign = join(dir, 'foreign-wal.sqlite');
    const f = new DatabaseSync(foreign);
    f.exec(
      "CREATE TABLE foreign_record (text TEXT); INSERT INTO foreign_record VALUES('preserve');",
    );
    f.close();
    for (const existing of [path, foreign]) {
      const db = new DatabaseSync(existing);
      db.exec('PRAGMA journal_mode=WAL');
      db.close();
      const before = readFileSync(existing);
      expect(Array.from(before.subarray(18, 20))).toEqual([2, 2]);
      for (const suffix of ['-wal', '-shm', '-journal'])
        expect(existsSync(existing + suffix)).toBe(false);
      denied('CONFLICT', () => new LabNotificationReceiver(existing));
      for (const suffix of ['-wal', '-shm', '-journal'])
        expect(existsSync(existing + suffix)).toBe(false);
      expect(readFileSync(existing)).toEqual(before);
    }
  });
  it('refuses preexisting companion files, even for an otherwise valid path and dangling sidecar', () => {
    open().close();
    const before = readFileSync(path);
    writeFileSync(path + '-journal', 'foreign companion');
    denied('CONFLICT', () => new LabNotificationReceiver(path));
    expect(readFileSync(path)).toEqual(before);
    expect(readFileSync(path + '-journal', 'utf8')).toBe('foreign companion');
    const fresh = join(dir, 'new.sqlite');
    symlinkSync(join(dir, 'not-existing'), fresh + '-wal');
    denied('CONFLICT', () => new LabNotificationReceiver(fresh));
    expect(existsSync(fresh)).toBe(false);
  });
  it('never silently changes the selected mode and closed receivers do not accept effects', () => {
    const sink = open('UNAVAILABLE');
    denied('INVALID_INPUT', () =>
      sink.setMode('OTHER' as LabNotificationReceiverMode),
    );
    denied('UNAVAILABLE', () => sink.receive(event()));
    expect(sink.count()).toBe(0);
    sink.close();
    sink.close();
    denied('UNAVAILABLE', () => sink.receive(event()));
    denied('UNAVAILABLE', () => sink.count());
    denied('UNAVAILABLE', () => sink.setMode('OK'));
  });
  it('serializes independent concurrent connections on the same unique key, accepting one canonical payload', async () => {
    open().close();
    const barrier = new Int32Array(new SharedArrayBuffer(4));
    const moduleUrl = new URL(
      '../src/quote-lab/notification-receiver.ts',
      import.meta.url,
    ).href;
    const workers: Worker[] = [];
    const results: Promise<unknown>[] = [];
    const ready: Promise<void>[] = [];
    // Real SQLite connections in separate worker threads all begin after the
    // same barrier; four identical contenders and one conflicting payload.
    try {
      for (let i = 0; i < 5; i++) {
        const input =
          i === 4
            ? { ...event(), issuedAt: '2027-01-02T03:04:05.007Z' }
            : event();
        const worker = new Worker(
          `
          const {parentPort,workerData}=require('node:worker_threads');
          (async()=>{
            const {LabNotificationReceiver}=await import(workerData.moduleUrl);
            const sink=new LabNotificationReceiver(workerData.path);
            try {
              parentPort.postMessage({kind:'ready'});
              if(Atomics.wait(workerData.barrier,0,0,10000)==='timed-out') throw Error('barrier timeout');
              try {
                parentPort.postMessage({kind:'result',ack:sink.receive(workerData.input)});
              } catch(e) {
                parentPort.postMessage({kind:'result',code:e.code});
              }
            } finally { sink.close(); }
          })().catch(e=>{ throw e; });
        `,
          {
            eval: true,
            execArgv: [],
            workerData: { moduleUrl, path, barrier, input },
          },
        );
        workers.push(worker);
        ready.push(
          new Promise<void>((ok, reject) => {
            worker.on('message', (m) => {
              if (m?.kind === 'ready') ok();
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0) reject(Error('worker failed'));
            });
          }),
        );
        results.push(
          new Promise((ok, reject) => {
            worker.on('message', (m) => {
              if (m?.kind === 'result') ok(m);
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0) reject(Error('worker failed'));
            });
          }),
        );
      }
      const allResults = Promise.all(results);
      // A failure before ready should never become an unhandled rejection.
      void allResults.catch(() => undefined);
      await Promise.all(ready);
      Atomics.store(barrier, 0, 1);
      Atomics.notify(barrier, 0);
      const receipts = await allResults;
      const sink = open();
      expect(sink.count()).toBe(1);
      const winner = receipts[4] as { ack?: unknown };
      if (winner.ack) {
        expect(receipts.slice(0, 4)).toEqual(
          Array(4).fill({ kind: 'result', code: 'CONFLICT' }),
        );
        expect(winner).toEqual({
          kind: 'result',
          ack: {
            eventId: EMAIL_ID,
            payloadDigest: notificationPayloadDigest({
              ...event(),
              issuedAt: '2027-01-02T03:04:05.007Z',
            }),
          },
        });
      } else {
        expect(receipts.slice(0, 4)).toEqual(
          Array(4).fill({ kind: 'result', ack }),
        );
        expect(winner).toEqual({ kind: 'result', code: 'CONFLICT' });
      }
    } finally {
      Atomics.store(barrier, 0, 1);
      Atomics.notify(barrier, 0);
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }, 20000);
});
