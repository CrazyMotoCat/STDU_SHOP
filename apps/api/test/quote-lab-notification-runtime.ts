import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createQuoteLabApp } from '../src/quote-lab/server.js';
import { LabNotificationReceiver } from '../src/quote-lab/notification-receiver.js';
import type { LabNotificationEvent } from '../src/quote-lab/notification-receiver.js';

import { QuoteLabStore } from '../src/quote-lab/store.js';
import { createEmptyState } from '../src/quote-lab/domain.js';
import {
  claimNotification,
  completeNotification,
} from '../src/quote-lab/notification-outbox.js';

type View = {
  event: LabNotificationEvent;
  status: string;
  nextAttemptAt: string | null;
  attempts: {
    number: number;
    outcome: string;
    startedAt: string;
    finishedAt: string | null;
    leaseExpiresAt: string;
    ackDigest: string | null;
  }[];
};
type ResponseBody = {
  id: string;
  token: string;
  code?: string;
  events: View[];
};
type Stored = {
  schemaVersion: number;
  revisions: unknown[];
  accesses: unknown[];
  notificationOutbox?: unknown;
  audit: { action: string }[];
};
type App = Awaited<ReturnType<typeof createQuoteLabApp>> & { base: string };
const SHA = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex');
const randomKey = () => randomBytes(32).toString('base64url');

function snapshot(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db
      .prepare(
        'SELECT body,(SELECT user_version FROM pragma_user_version) AS v FROM quote_lab_state WHERE id=1',
      )
      .get()!;
    return {
      marker: row.v,
      state: JSON.parse(row.body as string) as Stored,
      pdfCount: db.prepare('SELECT COUNT(*) AS n FROM quote_lab_pdf').get()!.n,
    };
  } finally {
    db.close();
  }
}

function inspectReceipts(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const columns = db
      .prepare('PRAGMA table_info(notification_receipts)')
      .all()
      .map((row) => row.name);
    assert.deepEqual(columns, ['event_id', 'payload_digest']);
    return db
      .prepare(
        'SELECT event_id,payload_digest FROM notification_receipts ORDER BY event_id',
      )
      .all();
  } finally {
    db.close();
  }
}

test(
  'notification outbox: real HTTP, atomic quote issue, unavailable/ack loss, durable restarts and bounded retries',
  { timeout: 180_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-quote-notify-runtime-'));
    const path = join(dir, 'sender.sqlite'),
      receiverPath = join(dir, 'receiver.sqlite');
    const engineer = randomKey(),
      manager = randomKey(),
      reason = 'QA ONLY confidential procurement note',
      terms = 'QA ONLY quote text';
    let now = Date.parse('2029-01-15T10:00:00.000Z');
    let lab: App | undefined, receiver: LabNotificationReceiver | undefined;
    const start = async (
      mockNotificationReceiver?: LabNotificationReceiver,
    ) => {
      const created = await createQuoteLabApp({
        dbPath: path,
        engineerKey: engineer,
        managerKey: manager,
        clock: () => new Date(now),
        ...(mockNotificationReceiver ? { mockNotificationReceiver } : {}),
      });
      await created.app.listen(0, '127.0.0.1');
      const base = await created.app.getUrl();
      assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
      return { ...created, base };
    };
    const call = async (
      route: string,
      method = 'GET',
      body?: unknown,
      key: string | null = manager,
    ) => {
      const resp = await fetch(lab!.base + route, {
        method,
        headers: {
          ...(key ? { authorization: 'Bearer ' + key } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
      });
      return { status: resp.status, body: (await resp.json()) as ResponseBody };
    };
    const expect = async (p: ReturnType<typeof call>, status: number) => {
      const r = await p;
      assert.equal(r.status, status);
      return r.body;
    };
    const outbox = async () =>
      (await expect(call('/api/staff/notifications'), 200)).events;
    const find = async (id: string) => {
      const entry = (await outbox()).find((x) => x.event.eventId === id);
      assert(entry);
      return entry;
    };
    const attempt = (id: string) =>
      call('/api/staff/notifications/' + id + '/attempt', 'POST', {});
    const advance = () => {
      now += 1000;
    };
    const original = async (token: string) => {
      const replies = await Promise.all(
        ['/api/public/quotes/' + token, '/quote/' + token + '/pdf'].map((x) =>
          fetch(lab!.base + x, { redirect: 'error' }),
        ),
      );
      assert(replies.every((x) => x.status === 200));
      const [json, pdf] = replies;
      assert(json && pdf);
      return [
        Buffer.from(await json.arrayBuffer()),
        Buffer.from(await pdf.arrayBuffer()),
      ] as const;
    };
    const restart = async (
      mode: ConstructorParameters<typeof LabNotificationReceiver>[1],
    ) => {
      await lab!.close();
      lab = undefined;
      receiver!.close();
      receiver = undefined;
      receiver = new LabNotificationReceiver(receiverPath, mode);
      lab = await start(receiver);
    };
    try {
      receiver = new LabNotificationReceiver(receiverPath, 'UNAVAILABLE');
      lab = await start(receiver);
      assert.deepEqual(await outbox(), []);
      await expect(
        call('/api/staff/notifications', 'GET', undefined, null),
        401,
      );
      await expect(
        call('/api/staff/notifications', 'GET', undefined, engineer),
        403,
      );
      await expect(call('/api/staff/basis/approve', 'POST', {}, engineer), 200);
      const selection = await expect(
        call('/api/staff/procurement/select', 'POST', {
          sellerId: 'seller-a',
          expectedVersion: 0,
          offerRevisionId: 'lab-offer-a-50-r1',
          reason,
        }),
        201,
      );
      const draft = async () =>
        expect(
          call('/api/staff/drafts', 'POST', {
            sellerId: 'seller-a',
            procurementSelectionId: selection.id,
            expiresAt: '2029-02-15T10:00:00.000Z',
            presentation: 'MIXED',
            detailSectionIds: ['equipment'],
            parts: [
              { id: 'p-equip', sectionIds: ['equipment'] },
              { id: 'p-extra', sectionIds: ['services', 'delivery'] },
            ],
            terms,
            predecessorRevisionId: null,
          }),
          201,
        );
      const approve = (id: string) =>
        expect(
          call('/api/staff/drafts/' + id + '/approve', 'POST', {
            expectedVersion: 1,
          }),
          201,
        );
      const issue = (id: string, parts = ['p-equip', 'p-extra']) =>
        call('/api/staff/revisions/' + id + '/issue', 'POST', {
          partIds: parts,
        });
      const d = await draft(),
        approved = await approve(d.id);
      // Approval is not issuance and cannot generate notification or access.
      assert.deepEqual(await outbox(), []);
      assert.equal(receiver.count(), 0);
      assert.equal(snapshot(path).pdfCount, 0);
      await expect(issue(approved.id, ['p-equip']), 409);
      await expect(issue(approved.id, ['p-equip', 'p-equip']), 409);
      assert.deepEqual(await outbox(), []);
      // Real late fault: the PDF is rendered but the final state update fails.
      // The trigger is installed only on this new synthetic database and removed below.
      const fault = new DatabaseSync(path);
      try {
        fault.exec(
          "CREATE TRIGGER qa_block_issue BEFORE UPDATE OF body ON quote_lab_state BEGIN SELECT RAISE(ABORT,'QA_FINAL_STATE_WRITE_BLOCKED'); END;",
        );
        const before = snapshot(path);
        assert.equal(before.marker, 2);
        await expect(issue(approved.id), 500);
        assert.deepEqual(snapshot(path), before);
        assert.deepEqual(await outbox(), []);
        assert.equal(receiver.count(), 0);
        fault.exec('DROP TRIGGER qa_block_issue');
      } finally {
        fault.close();
      }
      const raced = await Promise.all([issue(approved.id), issue(approved.id)]);
      assert.deepEqual(raced.map((r) => r.status).sort(), [201, 409]);
      const token = raced.find((r) => r.status === 201)!.body.token;
      assert.equal(
        receiver.count(),
        0,
        'issue never calls local receiver, even when unavailable',
      );
      const beforeDelivery = snapshot(path);
      assert.equal(beforeDelivery.marker, 3);
      assert.equal(beforeDelivery.state.schemaVersion, 3);
      assert.equal(beforeDelivery.state.accesses.length, 1);
      assert.equal(beforeDelivery.state.revisions.length, 1);
      assert.equal(beforeDelivery.pdfCount, 1);
      const [json, pdf] = await original(token);
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      assert.equal(JSON.parse(json.toString()).totals.totalMinor, '24000');
      const events = await outbox();
      assert.equal(events.length, 2);
      assert.deepEqual(events.map((x) => x.event.channel).sort(), [
        'TEST_EMAIL',
        'TEST_TELEGRAM',
      ]);
      for (const entry of events) {
        const event = entry.event;
        assert.deepEqual(Object.keys(event).sort(), [
          'channel',
          'eventId',
          'issuedAt',
          'kind',
          'revisionId',
        ]);
        assert.equal(
          event.eventId,
          SHA(
            JSON.stringify([
              'quote-lab-notification-v1',
              approved.id,
              event.channel,
            ]),
          ),
        );
        assert.equal(event.revisionId, approved.id);
        assert.equal(event.kind, 'QUOTE_REVISION_ISSUED');
        assert.equal(event.issuedAt, new Date(now).toISOString());
        assert.equal(entry.status, 'PENDING');
        assert.deepEqual(entry.attempts, []);
      }
      const a = events.find((x) => x.event.channel === 'TEST_EMAIL')!.event
          .eventId,
        b = events.find((x) => x.event.channel === 'TEST_TELEGRAM')!.event
          .eventId;
      await expect(
        call(
          '/api/staff/notifications/' + a + '/attempt',
          'POST',
          {},
          engineer,
        ),
        403,
      );
      await expect(
        call('/api/staff/notifications/' + a + '/attempt', 'POST', {}, null),
        401,
      );
      await expect(
        call('/api/staff/notifications/' + a + '/attempt', 'POST', {
          url: 'https://example.invalid/',
          recipient: 'not-a-real-recipient',
          body: 'not permitted',
        }),
        400,
      );
      assert.deepEqual(await outbox(), events);
      await lab.close();
      lab = undefined;
      lab = await start();
      assert.equal(
        (await expect(attempt(a), 503)).code,
        'NOTIFICATION_RECEIVER_DISABLED',
      );
      assert.deepEqual(
        await outbox(),
        events,
        'receiver disabled is not a claimed attempt',
      );
      await lab.close();
      lab = undefined;
      lab = await start(receiver);
      const parallel = await Promise.all([attempt(a), attempt(a)]);
      assert.deepEqual(parallel.map((r) => r.status).sort(), [409, 503]);
      assert.equal(
        parallel.find((r) => r.status === 503)?.body.code,
        'NOTIFICATION_UNAVAILABLE',
      );
      assert.equal(receiver.count(), 0);
      let status = await find(a);
      assert.deepEqual(
        status.attempts.map((x) => x.outcome),
        ['UNAVAILABLE'],
      );
      assert.equal(status.status, 'RETRY_WAIT');
      await expect(attempt(a), 409);
      advance();
      assert.equal((await find(a)).status, 'READY');
      // Simulate ack lost only after durable receiver persistence.
      receiver.setMode('ACK_LOSS_AFTER_COMMIT');
      assert.equal(
        (await expect(attempt(a), 503)).code,
        'NOTIFICATION_ACK_UNKNOWN',
      );
      assert.equal(receiver.count(), 1);
      status = await find(a);
      assert.equal(status.status, 'RETRY_WAIT');
      assert.deepEqual(
        status.attempts.map((x) => x.outcome),
        ['UNAVAILABLE', 'ACK_UNKNOWN'],
      );
      const firstReceiverRows = inspectReceipts(receiverPath);
      assert.equal(firstReceiverRows.length, 1);
      assert.equal(firstReceiverRows[0]!.event_id, a);
      await restart('OK');
      assert.equal(receiver!.count(), 1);
      await expect(attempt(a), 409);
      advance();
      await expect(attempt(a), 200);
      status = await find(a);
      assert.equal(status.status, 'DELIVERED');
      assert.deepEqual(
        status.attempts.map((x) => x.outcome),
        ['UNAVAILABLE', 'ACK_UNKNOWN', 'ACCEPTED'],
      );
      assert.equal(status.nextAttemptAt, null);
      assert.deepEqual(
        inspectReceipts(receiverPath),
        firstReceiverRows,
        'idempotent receiver acknowledgement after restart',
      );
      assert.equal(
        status.attempts[2]!.ackDigest,
        firstReceiverRows[0]!.payload_digest,
      );
      await expect(attempt(a), 200);
      assert.deepEqual(await find(a), status, 'delivered replay is read-only');
      receiver!.setMode('UNAVAILABLE');
      for (let i = 1; i <= 5; i++) {
        await expect(attempt(b), 503);
        const entry = await find(b);
        assert.equal(entry.attempts.length, i);
        assert(entry.attempts.every((x) => x.outcome === 'UNAVAILABLE'));
        advance();
      }
      const exhausted = await find(b);
      assert.equal(exhausted.status, 'EXHAUSTED');
      assert.equal(exhausted.nextAttemptAt, null);
      await restart('OK');
      await expect(attempt(b), 409);
      assert.deepEqual(
        await find(b),
        exhausted,
        'bound survives process restart',
      );
      assert.deepEqual(await find(a), status);
      assert.equal(receiver!.count(), 1);
      await expect(issue(approved.id), 409);
      const after = snapshot(path);
      assert.equal(after.state.accesses.length, 1);
      assert.equal(after.state.revisions.length, 1);
      assert.equal(after.pdfCount, 1);
      assert.equal((await outbox()).length, 2);
      const repeated = await original(token);
      assert.deepEqual(repeated, [json, pdf]);
      const managerPdf = await fetch(
        lab.base + '/api/staff/revisions/' + approved.id + '/pdf',
        { headers: { authorization: 'Bearer ' + manager } },
      );
      assert.equal(managerPdf.status, 200);
      assert.deepEqual(Buffer.from(await managerPdf.arrayBuffer()), pdf);
      const internal = JSON.stringify(await outbox());
      for (const sentinel of [
        engineer,
        manager,
        token,
        reason,
        terms,
        'internalCostMinor',
        'procurement',
        'test-manager@example.invalid',
        'https://',
      ]) {
        assert(
          !internal.includes(sentinel),
          'event response contains a non-whitelisted value',
        );
        assert(
          !readFileSync(receiverPath).includes(sentinel),
          'minimal receiver storage',
        );
        if (sentinel !== terms)
          assert(!json.includes(sentinel), 'recipient sees only quote data');
      }
      assert(!pdf.includes(a));
      assert(!pdf.includes(b));
      const rendered = spawnSync(
        process.env.QUOTE_LAB_PYTHON ?? 'python',
        [
          '-B',
          '-c',
          'import io,sys;from pypdf import PdfReader;print(chr(10).join(p.extract_text() or "" for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))',
        ],
        { input: pdf, encoding: 'utf8', timeout: 15000 },
      );
      assert.equal(
        rendered.status,
        0,
        'locked pypdf is required for actual PDF text check',
      );
      assert(rendered.stdout.includes('Учебное ООО'));
      for (const secret of [
        a,
        b,
        engineer,
        manager,
        token,
        reason,
        'internalCostMinor',
        'QUOTE_REVISION_ISSUED',
        'TEST_EMAIL',
        'TEST_TELEGRAM',
      ]) {
        assert(
          !rendered.stdout.includes(secret),
          'private notification data never becomes PDF text',
        );
      }
      for (const secret of [engineer, manager, token]) {
        assert(
          !readFileSync(path).includes(secret),
          'cleartext credentials are not persisted by sender',
        );
      }

      // Controlled interruption between the two independent transactions.
      // Claim through the exact sender command, commit to the actual durable
      // local receiver, then reopen the sender with no completion recorded.
      const second = await approve((await draft()).id);
      await expect(issue(second.id), 201);
      const event = (await outbox()).find(
        (x) =>
          x.event.revisionId === second.id && x.event.channel === 'TEST_EMAIL',
      )!.event;
      const eventId = event.eventId;
      await lab.close();
      lab = undefined;
      const actor = { role: 'MANAGER', id: 'test-manager' } as const;
      const store = new QuoteLabStore(path, createEmptyState);
      let oldAck: ReturnType<LabNotificationReceiver['receive']>;
      try {
        const claim = store.change((state) =>
          claimNotification(state, eventId, actor, new Date(now).toISOString()),
        );
        assert.equal(claim.kind, 'CLAIMED');
        assert.equal(claim.attemptNumber, 1);
        oldAck = receiver!.receive(claim.event);
      } finally {
        store.close();
      }
      receiver!.close();
      receiver = new LabNotificationReceiver(receiverPath, 'OK');
      lab = await start(receiver);
      assert.equal(receiver.count(), 2);
      assert.equal((await find(eventId)).status, 'IN_FLIGHT');
      await expect(attempt(eventId), 409);
      now += 29_999;
      await expect(attempt(eventId), 409);
      now += 1;
      assert.equal((await find(eventId)).status, 'READY');
      await expect(attempt(eventId), 200);
      const completed = await find(eventId);
      assert.deepEqual(
        completed.attempts.map((x) => x.outcome),
        ['LEASE_EXPIRED', 'ACCEPTED'],
      );
      assert.equal(receiver.count(), 2);
      assert.equal(completed.attempts[1]!.ackDigest, oldAck.payloadDigest);
      await lab.close();
      lab = undefined;
      const fencing = new QuoteLabStore(path, createEmptyState);
      try {
        assert.throws(
          () =>
            fencing.change((state) =>
              completeNotification(
                state,
                eventId,
                1,
                actor,
                new Date(now).toISOString(),
                { outcome: 'ACCEPTED', ack: oldAck },
              ),
            ),
          /CONFLICT/,
        );
      } finally {
        fencing.close();
      }
      lab = await start(receiver);
      assert.deepEqual(await find(eventId), completed);
      const final = snapshot(path);
      assert.equal(final.state.revisions.length, 2);
      assert.equal(final.state.accesses.length, 2);
      assert.equal(final.pdfCount, 2);
      assert.equal((await outbox()).length, 4);
      assert.deepEqual(await original(token), [json, pdf]);
    } finally {
      try {
        if (lab) await lab.close();
      } finally {
        receiver?.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);
