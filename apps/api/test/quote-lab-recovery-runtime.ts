/** A disposable two-file recovery witness for the opt-in quotation lab only.
 * This is not a production backup tool or an operator restore endpoint. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createQuoteLabApp } from '../src/quote-lab/server.js';
import {
  LabNotificationReceiver,
  notificationEventId,
} from '../src/quote-lab/notification-receiver.js';
import { QuoteLabStore } from '../src/quote-lab/store.js';
import { createEmptyState } from '../src/quote-lab/domain.js';
import {
  claimNotification,
  completeNotification,
} from '../src/quote-lab/notification-outbox.js';
import type { LabNotificationView, LabState } from '../src/quote-lab/types.js';
import {
  sealRecoveryPair,
  restoreRecoveryPair,
} from './quote-lab-recovery-fixture.js';

type App = Awaited<ReturnType<typeof createQuoteLabApp>> & { base: string };
type Pair = { sender: string; receiver: string };
type Body = {
  id: string;
  token: string;
  code?: string;
  events: LabNotificationView[];
};
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const key = () => randomBytes(32).toString('base64url');

function snapshot(pair: Pair) {
  const sender = new DatabaseSync(pair.sender, { readOnly: true }),
    receiver = new DatabaseSync(pair.receiver, { readOnly: true });
  try {
    const row = sender
      .prepare(
        'SELECT body,(SELECT user_version FROM pragma_user_version) AS marker FROM quote_lab_state WHERE id=1',
      )
      .get()!;
    return {
      marker: row.marker,
      state: JSON.parse(row.body as string) as LabState,
      pdf: sender
        .prepare(
          'SELECT revision_id,sha256,content FROM quote_lab_pdf ORDER BY revision_id',
        )
        .all()
        .map((row) => ({
          id: row.revision_id,
          sha256: row.sha256,
          actual: sha(Buffer.from(row.content as Uint8Array)),
        })),
      receipts: receiver
        .prepare(
          'SELECT event_id,payload_digest FROM notification_receipts ORDER BY event_id',
        )
        .all(),
    };
  } finally {
    receiver.close();
    sender.close();
  }
}
function business(pair: Pair) {
  const x = snapshot(pair);
  return {
    revisions: x.state.revisions,
    accesses: x.state.accesses,
    replacements: x.state.replacements,
    feedback: x.state.feedback,
    pdf: x.pdf,
  };
}
function pairHash(pair: Pair) {
  return [sha(readFileSync(pair.sender)), sha(readFileSync(pair.receiver))];
}
function searchable(pdf: Buffer) {
  const run = spawnSync(
    process.env.QUOTE_LAB_PYTHON ?? 'python',
    [
      '-B',
      '-c',
      'import io,sys; from pypdf import PdfReader; print("\\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))',
    ],
    { input: pdf, encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(run.status, 0, 'locked pypdf required for the recovery witness');
  return run.stdout;
}

test(
  'quote lab: paired sealed recovery preserves historical PDFs, links, sender attempts and receiver deduplication',
  { timeout: 180_000 },
  async () => {
    const owned = mkdtempSync(join(tmpdir(), 'stdu-m5-recovery-witness-'));
    const directory = (name: string) => {
      const dir = join(owned, name);
      mkdirSync(dir, { mode: 0o700 });
      return dir;
    };
    const pair = (name: string): Pair => {
      const dir = directory(name);
      return {
        sender: join(dir, 'sender.sqlite'),
        receiver: join(dir, 'receiver.sqlite'),
      };
    };
    const original = pair('original'),
      archive = pair('sealed-archive'),
      target = pair('restored-target'),
      mismatched = pair('different-test-pair');
    const engineer = key(),
      manager = key(),
      reason = 'RECOVERY_PRIVATE_COST_SENTINEL',
      terms = 'Синтетическое КП: свидетель восстановления';
    let lab: App | undefined, receiver: LabNotificationReceiver | undefined;
    let now = Date.parse('2029-01-15T10:00:00.000Z');
    const actor = { role: 'MANAGER', id: 'test-manager' } as const;
    const start = async (
      p: Pair,
      sink: LabNotificationReceiver,
    ): Promise<App> => {
      const created = await createQuoteLabApp({
        dbPath: p.sender,
        engineerKey: engineer,
        managerKey: manager,
        clock: () => new Date(now),
        mockNotificationReceiver: sink,
      });
      try {
        await created.app.listen(0, '127.0.0.1');
        const base = await created.app.getUrl();
        assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
        return { ...created, base };
      } catch (error) {
        await created.close();
        throw error;
      }
    };
    const request = async (
      route: string,
      method = 'GET',
      body?: unknown,
      credential: string | null = manager,
    ) => {
      const resp = await fetch(lab!.base + route, {
        method,
        headers: {
          ...(credential ? { authorization: 'Bearer ' + credential } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
      });
      return {
        status: resp.status,
        bytes: Buffer.from(await resp.arrayBuffer()),
      };
    };
    const expectResponse = async (
      p: ReturnType<typeof request>,
      status: number,
    ) => {
      const result = await p;
      assert.equal(result.status, status);
      return result;
    };
    const json = async (p: ReturnType<typeof request>, status: number) =>
      JSON.parse(
        (await expectResponse(p, status)).bytes.toString('utf8'),
      ) as Body;
    const outbox = async () =>
      (await json(request('/api/staff/notifications'), 200)).events;
    const event = async (
      revisionId: string,
      channel: LabNotificationView['event']['channel'],
    ) => {
      const found = (await outbox()).find(
        (x) => x.event.revisionId === revisionId && x.event.channel === channel,
      );
      assert(found);
      return found;
    };
    const attempt = (eventId: string) =>
      request('/api/staff/notifications/' + eventId + '/attempt', 'POST', {});
    const staffPdf = (id: string) =>
      request('/api/staff/revisions/' + id + '/pdf');
    const publicJson = (token: string) =>
      request('/api/public/quotes/' + token, 'GET', undefined, null);
    const publicPdf = (token: string) =>
      request('/quote/' + token + '/pdf', 'GET', undefined, null);
    const capture = async (token: string) => ({
      json: (await expectResponse(publicJson(token), 200)).bytes,
      pdf: (await expectResponse(publicPdf(token), 200)).bytes,
    });
    const deniedLink = async (token: string) => {
      await expectResponse(publicJson(token), 404);
      await expectResponse(publicPdf(token), 404);
      await expectResponse(
        request(
          '/api/public/quotes/' + token + '/feedback',
          'POST',
          { kind: 'INTEREST', eventId: 'inactive-probe' },
          null,
        ),
        404,
      );
    };
    const issue = (id: string) =>
      request('/api/staff/revisions/' + id + '/issue', 'POST', {
        partIds: ['p-equip', 'p-extra'],
      });
    try {
      receiver = new LabNotificationReceiver(original.receiver, 'OK');
      lab = await start(original, receiver);
      await json(
        request('/api/staff/basis/approve', 'POST', {}, engineer),
        200,
      );
      const selection = await json(
        request('/api/staff/procurement/select', 'POST', {
          sellerId: 'seller-a',
          expectedVersion: 0,
          offerRevisionId: 'lab-offer-a-50-r1',
          reason,
        }),
        201,
      );
      const createIssued = async (
        predecessorRevisionId: string | null,
        expiryMs = 86_400_000,
      ) => {
        const draft = await json(
          request('/api/staff/drafts', 'POST', {
            sellerId: 'seller-a',
            procurementSelectionId: selection.id,
            expiresAt: new Date(now + expiryMs).toISOString(),
            presentation: 'MIXED',
            detailSectionIds: ['equipment'],
            parts: [
              { id: 'p-equip', sectionIds: ['equipment'] },
              { id: 'p-extra', sectionIds: ['services', 'delivery'] },
            ],
            terms,
            predecessorRevisionId,
          }),
          201,
        );
        const approved = await json(
          request('/api/staff/drafts/' + draft.id + '/approve', 'POST', {
            expectedVersion: 1,
          }),
          201,
        );
        const issued = await json(issue(approved.id), 201);
        return {
          id: approved.id,
          token: issued.token,
          original: await capture(issued.token),
        };
      };

      // Four actual manager-approved, independently issued and rendered revisions.
      const a = await createIssued(null);
      const aEmail = (await event(a.id, 'TEST_EMAIL')).event.eventId;
      const aTelegram = (await event(a.id, 'TEST_TELEGRAM')).event.eventId;
      await expectResponse(attempt(aEmail), 200);
      const deliveredA = await event(a.id, 'TEST_EMAIL');
      receiver.setMode('UNAVAILABLE');
      for (let i = 0; i < 5; i++) {
        await expectResponse(attempt(aTelegram), 503);
        now += 1000;
      }
      const exhaustedA = await event(a.id, 'TEST_TELEGRAM');
      assert.equal(exhaustedA.status, 'EXHAUSTED');
      assert.equal(exhaustedA.attempts.length, 5);

      receiver.setMode('OK');
      const b = await createIssued(a.id);
      await json(
        request('/api/staff/revisions/' + b.id + '/replace', 'POST', {
          previousRevisionId: a.id,
        }),
        200,
      );
      await deniedLink(a.token);
      const feedback = {
        kind: 'INTEREST',
        eventId: 'recovery-feedback-id',
        message: 'Синтетический интерес',
      };
      const feedbackRoute = '/api/public/quotes/' + b.token + '/feedback';
      const feedbackReceipt = (
        await expectResponse(
          request(feedbackRoute, 'POST', feedback, null),
          200,
        )
      ).bytes;
      assert.deepEqual(
        (
          await expectResponse(
            request(feedbackRoute, 'POST', feedback, null),
            200,
          )
        ).bytes,
        feedbackReceipt,
      );
      const bEmail = (await event(b.id, 'TEST_EMAIL')).event.eventId;
      const bTelegram = (await event(b.id, 'TEST_TELEGRAM')).event.eventId;
      receiver.setMode('ACK_LOSS_AFTER_COMMIT');
      assert.equal(
        (await json(attempt(bEmail), 503)).code,
        'NOTIFICATION_ACK_UNKNOWN',
      );
      const unknownB = await event(b.id, 'TEST_EMAIL');
      assert.equal(unknownB.attempts[0]!.outcome, 'ACK_UNKNOWN');
      assert.equal((await event(b.id, 'TEST_TELEGRAM')).status, 'PENDING');
      assert.equal(receiver.count(), 2);

      receiver.setMode('OK');
      const c = await createIssued(null);
      await json(
        request('/api/staff/revisions/' + c.id + '/revoke', 'POST', {}),
        200,
      );
      await deniedLink(c.token);
      const cEmail = (await event(c.id, 'TEST_EMAIL')).event.eventId;
      const d = await createIssued(null, 100);
      now += 100;
      await deniedLink(d.token);
      assert.deepEqual(await capture(b.token), b.original);
      for (const row of [a, b, c, d]) {
        assert.deepEqual(
          (await expectResponse(staffPdf(row.id), 200)).bytes,
          row.original.pdf,
        );
        const text = searchable(row.original.pdf);
        assert(text.includes('Синтетическое КП'));
        for (const secret of [
          reason,
          manager,
          engineer,
          row.token,
          aEmail,
          bEmail,
          cEmail,
        ])
          assert(!text.includes(secret));
      }

      // Quiesce the actual sender, then record an interrupted attempt through the
      // same authorized command gateway; the receiver commits but the sender
      // cannot record its ACK. No in-flight code or open connection at sealing.
      await lab.close();
      lab = undefined;
      const store = new QuoteLabStore(original.sender, createEmptyState);
      const claimAt = now;
      let orphanAck: ReturnType<LabNotificationReceiver['receive']>;
      try {
        const claim = store.change((state) =>
          claimNotification(state, cEmail, actor, new Date(now).toISOString()),
        );
        assert.equal(claim.kind, 'CLAIMED');
        if (claim.kind !== 'CLAIMED') throw Error('expected owned lease');
        orphanAck = receiver.receive(claim.event);
        assert.equal(claim.attemptNumber, 1);
        assert.equal(receiver.count(), 3);
      } finally {
        store.close();
      }
      receiver.close();
      receiver = undefined;
      const sourceHashes = pairHash(original);
      const before = snapshot(original);
      assert.equal(before.marker, 3);
      assert.equal(before.state.schemaVersion, 3);
      assert.equal(before.state.revisions.length, 4);
      assert.equal(before.state.accesses.length, 4);
      assert.equal(before.pdf.length, 4);
      assert.equal(before.state.feedback.length, 1);
      assert.equal(before.state.notificationOutbox!.events.length, 8);
      assert.equal(before.receipts.length, 3);
      assert(before.pdf.every((row) => row.actual === row.sha256));

      // The test-only seal binds both quiescent SQLite files and the known
      // accepted/durable receipt relationship. Create a separate sealed backup
      // and restore *from that backup* into a third distinct pair.
      const seal = sealRecoveryPair(original.sender, original.receiver);
      assert.deepEqual(seal.coverage, { events: 8, receipts: 3, delivered: 1 });
      restoreRecoveryPair(
        seal,
        original.sender,
        original.receiver,
        archive.sender,
        archive.receiver,
      );
      assert.deepEqual(pairHash(archive), sourceHashes);
      assert.deepEqual(
        sealRecoveryPair(archive.sender, archive.receiver),
        seal,
      );

      // Independent wrong/missing/mixed examples use only owned synthetic files.
      const denied = pair('preflight-denied');
      const assertUntouched = () => {
        assert(!existsSync(denied.sender) && !existsSync(denied.receiver));
        assert.deepEqual(readdirSync(join(owned, 'preflight-denied')), []);
        assert.deepEqual(pairHash(original), sourceHashes);
        assert.deepEqual(pairHash(archive), sourceHashes);
      };
      assert.throws(() =>
        restoreRecoveryPair(
          seal,
          archive.sender,
          join(owned, 'missing.sqlite'),
          denied.sender,
          denied.receiver,
        ),
      );
      assertUntouched();
      assert.throws(() =>
        restoreRecoveryPair(
          seal,
          archive.receiver,
          archive.sender,
          denied.sender,
          denied.receiver,
        ),
      );
      assertUntouched();
      const wrongReceiver = new LabNotificationReceiver(mismatched.receiver);
      try {
        const revisionId = randomUUID(),
          channel = 'TEST_EMAIL' as const;
        wrongReceiver.receive({
          eventId: notificationEventId(revisionId, channel),
          kind: 'QUOTE_REVISION_ISSUED',
          revisionId,
          channel,
          issuedAt: new Date(now).toISOString(),
        });
      } finally {
        wrongReceiver.close();
      }
      assert.throws(() =>
        sealRecoveryPair(archive.sender, mismatched.receiver),
      );
      assert.throws(() =>
        restoreRecoveryPair(
          seal,
          archive.sender,
          mismatched.receiver,
          denied.sender,
          denied.receiver,
        ),
      );
      assertUntouched();
      const corrupted = join(owned, 'corrupted-owned.sqlite');
      const tampered = readFileSync(archive.sender);
      tampered[0] = tampered[0]! ^ 1;
      writeFileSync(corrupted, tampered, { flag: 'wx', mode: 0o600 });
      assert.throws(() =>
        restoreRecoveryPair(
          seal,
          corrupted,
          archive.receiver,
          denied.sender,
          denied.receiver,
        ),
      );
      assertUntouched();
      const occupied = pair('pre-existing-target');
      const sentinel = Buffer.from(
        'owned existing file must not be overwritten',
      );
      writeFileSync(occupied.sender, sentinel, { flag: 'wx', mode: 0o600 });
      assert.throws(() =>
        restoreRecoveryPair(
          seal,
          archive.sender,
          archive.receiver,
          occupied.sender,
          occupied.receiver,
        ),
      );
      assert.deepEqual(readFileSync(occupied.sender), sentinel);
      assert(!existsSync(occupied.receiver));

      restoreRecoveryPair(
        seal,
        archive.sender,
        archive.receiver,
        target.sender,
        target.receiver,
      );
      assert.deepEqual(pairHash(target), sourceHashes);
      assert.deepEqual(snapshot(target), before);
      const businessBefore = business(target);
      receiver = new LabNotificationReceiver(target.receiver, 'OK');
      lab = await start(target, receiver);
      assert.equal(receiver.count(), 3);
      assert.deepEqual(await capture(b.token), b.original);
      for (const row of [a, c, d]) await deniedLink(row.token);
      await deniedLink(key());
      for (const row of [a, b, c, d])
        assert.deepEqual(
          (await expectResponse(staffPdf(row.id), 200)).bytes,
          row.original.pdf,
        );
      await expectResponse(
        request(
          '/api/staff/revisions/' + a.id + '/pdf',
          'GET',
          undefined,
          engineer,
        ),
        403,
      );
      await expectResponse(
        request('/api/staff/notifications', 'GET', undefined, null),
        401,
      );
      assert.deepEqual(
        (
          await expectResponse(
            request(feedbackRoute, 'POST', feedback, null),
            200,
          )
        ).bytes,
        feedbackReceipt,
      );
      await expectResponse(
        request(
          feedbackRoute,
          'POST',
          { ...feedback, message: 'different' },
          null,
        ),
        409,
      );
      await expectResponse(issue(b.id), 409);
      assert.deepEqual(await event(a.id, 'TEST_EMAIL'), deliveredA);
      assert.deepEqual(await event(a.id, 'TEST_TELEGRAM'), exhaustedA);
      assert.deepEqual(await event(b.id, 'TEST_EMAIL'), unknownB);
      await expectResponse(attempt(aEmail), 200);
      await expectResponse(attempt(aTelegram), 409);
      // Still within original persisted failure delay and interrupted lease.
      await expectResponse(attempt(bEmail), 409);
      await expectResponse(attempt(cEmail), 409);
      assert.equal(receiver.count(), 3);
      now = Date.parse(unknownB.nextAttemptAt!);
      const recoveredB = (await json(
        attempt(bEmail),
        200,
      )) as unknown as LabNotificationView;
      assert.equal(recoveredB.status, 'DELIVERED');
      assert.deepEqual(
        recoveredB.attempts.map((x) => x.outcome),
        ['ACK_UNKNOWN', 'ACCEPTED'],
      );
      const oldReceipt = before.receipts.find((x) => x.event_id === bEmail)!;
      assert.equal(
        recoveredB.attempts[1]!.ackDigest,
        oldReceipt.payload_digest,
      );
      assert.equal(receiver.count(), 3);
      assert.deepEqual(snapshot(target).receipts, before.receipts);
      await expectResponse(attempt(bEmail), 200);
      assert.equal(receiver.count(), 3);
      // Genuinely pending neighbor is one new receipt, never another grant/PDF.
      await expectResponse(attempt(bTelegram), 200);
      assert.equal(receiver.count(), 4);
      await expectResponse(attempt(bTelegram), 200);
      assert.equal(receiver.count(), 4);
      now = claimAt + 29_999;
      await expectResponse(attempt(cEmail), 409);
      now = claimAt + 30_000;
      const recoveredC = (await json(
        attempt(cEmail),
        200,
      )) as unknown as LabNotificationView;
      assert.deepEqual(
        recoveredC.attempts.map((x) => x.outcome),
        ['LEASE_EXPIRED', 'ACCEPTED'],
      );
      assert.equal(recoveredC.attempts[1]!.ackDigest, orphanAck.payloadDigest);
      assert.equal(receiver.count(), 4);
      // The exact claim from the original sender is now stale in the restored
      // sender. A late completion cannot explicitly or implicitly undo retry.
      const fenced = snapshot(target);
      const restoredStore = new QuoteLabStore(target.sender, createEmptyState);
      try {
        assert.throws(
          () =>
            restoredStore.change((state) =>
              completeNotification(
                state,
                cEmail,
                1,
                actor,
                new Date(now).toISOString(),
                { outcome: 'ACCEPTED', ack: orphanAck },
              ),
            ),
          /CONFLICT/,
        );
      } finally {
        restoredStore.close();
      }
      assert.deepEqual(snapshot(target), fenced);
      assert.equal((await outbox()).length, 8);
      assert.deepEqual(business(target), businessBefore);
      assert.deepEqual(await capture(b.token), b.original);
      for (const row of [a, c, d]) await deniedLink(row.token);
      for (const row of [a, b, c, d])
        assert.deepEqual(
          (await expectResponse(staffPdf(row.id), 200)).bytes,
          row.original.pdf,
        );

      await lab.close();
      lab = undefined;
      receiver.close();
      receiver = undefined;
      assert.deepEqual(
        pairHash(original),
        sourceHashes,
        'source pair retained byte-for-byte',
      );
      assert.deepEqual(
        pairHash(archive),
        sourceHashes,
        'sealed backup retained byte-for-byte',
      );
      assert.deepEqual(
        sealRecoveryPair(original.sender, original.receiver),
        seal,
      );
      assert.deepEqual(
        sealRecoveryPair(archive.sender, archive.receiver),
        seal,
      );
      assert.notDeepEqual(
        pairHash(target),
        sourceHashes,
        'only independent restored target changes during retries',
      );
      const final = sealRecoveryPair(target.sender, target.receiver);
      assert.deepEqual(final.coverage, {
        events: 8,
        receipts: 4,
        delivered: 4,
      });
      // Test-owned files are disposed only after the byte-retention assertions.
    } finally {
      try {
        if (lab) await lab.close();
      } finally {
        receiver?.close();
        rmSync(owned, { recursive: true, force: true });
      }
      assert(!existsSync(owned), 'disposable owned recovery fixture cleanup');
    }
  },
);
