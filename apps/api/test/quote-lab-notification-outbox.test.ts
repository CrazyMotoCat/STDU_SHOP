import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  approveTechnical,
  createEmptyState,
  getPublicRevision,
  revokeAccess,
} from '../src/quote-lab/domain.js';
import { createLabFixture } from '../src/quote-lab/fixture.js';
import {
  approveSelectedDraft,
  issueSelectedAccess,
  recordProcurementSelection,
  saveSelectedDraft,
} from '../src/quote-lab/procurement-commands.js';
import {
  claimNotification,
  completeNotification,
  enqueueIssuedNotifications,
  notificationHistory,
  notificationViews,
} from '../src/quote-lab/notification-outbox.js';
import {
  notificationEventId,
  notificationPayloadDigest,
} from '../src/quote-lab/notification-receiver.js';
import { QuoteLabStore } from '../src/quote-lab/store.js';
import type {
  LabActor,
  LabDraftInput,
  LabState,
} from '../src/quote-lab/types.js';

const manager: LabActor = { id: 'test-manager', role: 'MANAGER' },
  engineer: LabActor = { id: 'test-engineer', role: 'ENGINEER' };
const at = '2028-07-03T12:00:00.000Z';
const plus = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
const input: LabDraftInput = {
  sellerId: 'seller-a',
  expiresAt: '2029-01-01T00:00:00.000Z',
  presentation: 'LINE',
  detailSectionIds: [],
  parts: [{ id: 'package', sectionIds: ['equipment', 'services', 'delivery'] }],
  terms: 'STRICT_PRIVATE_SENTINEL',
  predecessorRevisionId: null,
};
const token = (n: number) =>
  createHash('sha256')
    .update('fictional-capability-' + n)
    .digest('hex');
const fixture = createLabFixture();
function seed(state: LabState) {
  approveTechnical(state, fixture, engineer, at);
  recordProcurementSelection(
    state,
    fixture,
    'seller-a',
    0,
    {
      offerRevisionId: 'lab-offer-a-50-r1',
      reason: 'PRIVATE_PROCUREMENT_SENTINEL',
    },
    manager,
    at,
  );
}
function revision(state: LabState) {
  const basis = state.procurementSelections![0]!;
  const draft = saveSelectedDraft(state, fixture, input, basis.id, manager, at);
  return approveSelectedDraft(state, fixture, draft.id, 1, manager, at);
}
function issue(state: LabState, id: string, n: number, enqueue = true) {
  const access = issueSelectedAccess(
    state,
    id,
    token(n),
    ['package'],
    manager,
    at,
  );
  if (enqueue) enqueueIssuedNotifications(state, access, manager);
  return access;
}
function setup() {
  const state = createEmptyState();
  seed(state);
  const approved = revision(state);
  expect(notificationHistory(state)).toEqual([]);
  issue(state, approved.id, 1);
  const event = notificationHistory(state)[0]!.event;
  const eventId = event.eventId;
  const claim = (ms: number) =>
    claimNotification(state, eventId, manager, plus(ms));
  const complete = (
    n: number,
    ms: number,
    outcome: 'UNAVAILABLE' | 'ACK_UNKNOWN' | 'ACCEPTED',
  ) =>
    completeNotification(
      state,
      eventId,
      n,
      manager,
      plus(ms),
      outcome === 'ACCEPTED'
        ? {
            outcome,
            ack: { eventId, payloadDigest: notificationPayloadDigest(event) },
          }
        : { outcome },
    );
  const views = (ms: number) => notificationViews(state, manager, plus(ms));
  return { state, approved, event, eventId, claim, complete, views };
}
describe('isolated M5-17 outbox command gateway', () => {
  it('only final manager issue enqueues two fixed internal events without quote content or access credentials', () => {
    const { state, approved, event, views } = setup();
    expect(views(0).map((v) => [v.event.channel, v.status])).toEqual([
      ['TEST_EMAIL', 'PENDING'],
      ['TEST_TELEGRAM', 'PENDING'],
    ]);
    expect(event.eventId).toBe(notificationEventId(approved.id, 'TEST_EMAIL'));
    expect(event).toEqual({
      kind: 'QUOTE_REVISION_ISSUED',
      channel: 'TEST_EMAIL',
      revisionId: approved.id,
      issuedAt: at,
      eventId: event.eventId,
    });
    expect(notificationHistory(state)[1]!.event.eventId).not.toBe(
      event.eventId,
    );
    const outbox = JSON.stringify(state.notificationOutbox);
    for (const privateText of [
      token(1),
      'STRICT_PRIVATE_SENTINEL',
      'PRIVATE_PROCUREMENT_SENTINEL',
      'internalCost',
      'supplier',
      'procurement',
      'selectedBy',
      '24000',
      '/quote/',
      'token',
      'recipient',
      'bankDetails',
    ])
      expect(outbox).not.toContain(privateText);
    const before = JSON.stringify(state);
    expect(() => issue(state, approved.id, 2)).toThrow('CONFLICT');
    expect(JSON.stringify(state)).toBe(before);
    expect(state.revisions).toHaveLength(1);
    expect(state.accesses).toHaveLength(1);
    expect(() => notificationViews(state, engineer, at)).toThrow('FORBIDDEN');
    expect(() => claimNotification(state, event.eventId, engineer, at)).toThrow(
      'FORBIDDEN',
    );
  });
  it('persists known outage/unknown acknowledgement and retries same event only when its delay expires', () => {
    const { state, event, claim, complete, views } = setup();
    expect(claim(0)).toEqual({ kind: 'CLAIMED', event, attemptNumber: 1 });
    expect(views(0)[0]!.status).toBe('IN_FLIGHT');
    expect(() => claim(29_999)).toThrow('CONFLICT');
    expect(complete(1, 1, 'UNAVAILABLE')).toMatchObject({
      status: 'RETRY_WAIT',
      nextAttemptAt: plus(1001),
    });
    expect(() => claim(1000)).toThrow('CONFLICT');
    expect(claim(1001)).toMatchObject({
      kind: 'CLAIMED',
      event,
      attemptNumber: 2,
    });
    expect(complete(2, 1002, 'ACK_UNKNOWN').status).toBe('RETRY_WAIT');
    expect(claim(2002)).toMatchObject({
      kind: 'CLAIMED',
      event,
      attemptNumber: 3,
    });
    expect(complete(3, 2003, 'ACCEPTED').status).toBe('DELIVERED');
    expect(views(2003)[0]!.attempts.map((v) => v.outcome)).toEqual([
      'UNAVAILABLE',
      'ACK_UNKNOWN',
      'ACCEPTED',
    ]);
    const after = JSON.stringify(state);
    expect(claim(2004)).toMatchObject({ kind: 'DELIVERED' });
    expect(JSON.stringify(state)).toBe(after);
    expect(state.revisions).toHaveLength(1);
    expect(state.accesses).toHaveLength(1);
    expect(views(2004)[1]!.status).toBe('PENDING');
  });
  it('fences expired and stale completion, preserves a recovered attempt after interruption, requires exact receiver ACK', () => {
    const { state, event, eventId, claim, complete, views } = setup();
    claim(0);
    expect(() => complete(1, 30_000, 'ACCEPTED')).toThrow('CONFLICT');
    expect(() => claim(29_999)).toThrow('CONFLICT');
    expect(claim(30_000)).toMatchObject({
      kind: 'CLAIMED',
      event,
      attemptNumber: 2,
    });
    expect(() => complete(1, 30_000, 'UNAVAILABLE')).toThrow('CONFLICT');
    expect(() =>
      completeNotification(state, eventId, 2, manager, plus(30_001), {
        outcome: 'ACCEPTED',
        ack: { eventId, payloadDigest: '0'.repeat(64) },
      }),
    ).toThrow('CONFLICT');
    expect(views(30_001)[0]!.attempts.map((a) => a.outcome)).toEqual([
      'LEASE_EXPIRED',
      'IN_FLIGHT',
    ]);
    expect(complete(2, 30_001, 'ACCEPTED').status).toBe('DELIVERED');
    expect(() => complete(2, 30_002, 'UNAVAILABLE')).toThrow('CONFLICT');
  });
  it.each(['known failure', 'interruption'] as const)(
    'bounded attempts stop after five: %s',
    (mode) => {
      const { state, claim, complete, views } = setup();
      if (mode === 'known failure') {
        for (let i = 0; i < 5; i++) {
          expect(claim(i * 1000)).toMatchObject({
            kind: 'CLAIMED',
            attemptNumber: i + 1,
          });
          complete(i + 1, i * 1000, 'UNAVAILABLE');
        }
        expect(claim(5000)).toMatchObject({ kind: 'EXHAUSTED' });
      } else {
        for (let i = 0; i < 5; i++)
          expect(claim(i * 30_000)).toMatchObject({
            kind: 'CLAIMED',
            attemptNumber: i + 1,
          });
        expect(claim(150_000)).toMatchObject({ kind: 'EXHAUSTED' });
        expect(views(150_000)[0]!.attempts.at(-1)!.outcome).toBe(
          'LEASE_EXPIRED',
        );
      }
      const before = JSON.stringify(state);
      expect(claim(999_999)).toMatchObject({ kind: 'EXHAUSTED' });
      expect(JSON.stringify(state)).toBe(before);
      expect(views(999_999)[0]!.attempts).toHaveLength(5);
    },
  );
  it('delivers only a historical internal fact after explicit revoke and cannot revive quote access', () => {
    const { state, approved, claim, complete } = setup();
    expect(getPublicRevision(state, token(1), at)).toEqual(
      approved.publicQuote,
    );
    revokeAccess(state, approved.id, manager, plus(1));
    expect(() => getPublicRevision(state, token(1), plus(1))).toThrow(
      'ACCESS_INACTIVE',
    );
    claim(2);
    complete(1, 3, 'ACCEPTED');
    expect(() => getPublicRevision(state, token(1), plus(4))).toThrow(
      'ACCESS_INACTIVE',
    );
    expect(state.revisions[0]).toEqual(approved);
    expect(state.accesses).toHaveLength(1);
  });
  it.each([
    'payload',
    'deleted-event',
    'baseline',
    'removed-init',
    'start',
    'finish',
    'ack',
    'extra-field',
    'audit',
    'audit-order',
  ] as const)(
    'detects inconsistent persisted notification history: %s',
    (mode) => {
      const { state, claim, complete } = setup();
      claim(0);
      complete(1, 1, 'ACCEPTED');
      const outbox = state.notificationOutbox!,
        row = outbox.events[0]!,
        attempt = row.attempts[0]!;
      if (mode === 'payload') row.event.issuedAt = plus(1);
      if (mode === 'deleted-event') outbox.events.pop();
      if (mode === 'baseline')
        outbox.legacyIssuedRevisionIds.push(row.event.revisionId);
      if (mode === 'removed-init')
        state.audit = state.audit.filter(
          (a) => a.action !== 'NOTIFICATION_OUTBOX_INITIALIZED',
        );
      if (mode === 'start') attempt.startedAt = plus(1);
      if (mode === 'finish') attempt.finishedAt = plus(2);
      if (mode === 'ack') attempt.ackDigest = '0'.repeat(64);
      if (mode === 'extra-field')
        Object.assign(row.event, { customer: 'not-allowed' });
      if (mode === 'audit-order') {
        const i = state.audit.findIndex(
          (a) => a.action === 'NOTIFICATION_ENQUEUED',
        );
        state.audit.unshift(...state.audit.splice(i, 1));
      }
      if (mode === 'audit')
        state.audit.push(
          structuredClone(
            state.audit.find((a) => a.action === 'NOTIFICATION_ENQUEUED')!,
          ),
        );
      expect(() => notificationHistory(state)).toThrow('CONFLICT');
    },
  );
});
describe('M5-17 v3 lab SQLite markers', () => {
  it('opens v2 without rewriting/backfill, rollback preserves markers and archive bytes, upgrades only with first complete new grant and intents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-m5-outbox-owned-')),
      path = join(dir, 'sender.sqlite');
    let store: QuoteLabStore | undefined;
    let sql: DatabaseSync | undefined;
    try {
      store = new QuoteLabStore(path, createEmptyState);
      store.change(seed);
      const old = store.change(revision),
        next = store.change(revision);
      // Exact older command shape, no notification. This file is test-owned.
      store.change((s) => {
        issue(s, old.id, 1, false);
        store!.putPdfOnce(old.id, Buffer.from('%PDF-legacy-byte-sentinel'));
      });
      store.close();
      store = undefined;
      const before = readFileSync(path);
      store = new QuoteLabStore(path, createEmptyState);
      expect(readFileSync(path)).toEqual(before);
      expect(store.read().schemaVersion).toBe(2);
      expect(store.read().notificationOutbox).toBeUndefined();
      sql = new DatabaseSync(path);
      const markers = () => [
        sql!.prepare('PRAGMA user_version').get()!.user_version,
        JSON.parse(
          String(
            sql!.prepare('SELECT body FROM quote_lab_state WHERE id=1').get()!
              .body,
          ),
        ).schemaVersion,
      ];
      expect(markers()).toEqual([2, 2]);
      sql.exec(
        "CREATE TRIGGER fail_update BEFORE UPDATE ON quote_lab_state BEGIN SELECT RAISE(ABORT,'test-owned rollback'); END",
      );
      const held = readFileSync(path);
      const grant = () =>
        store!.change((s) => {
          issue(s, next.id, 2);
          store!.putPdfOnce(next.id, Buffer.from('%PDF-current-byte-sentinel'));
        });
      expect(grant).toThrow('test-owned rollback');
      expect(markers()).toEqual([2, 2]);
      expect(readFileSync(path)).toEqual(held);
      expect(store.read().notificationOutbox).toBeUndefined();
      expect(store.getPdf(next.id)).toBeNull();
      expect(store.read().accesses).toHaveLength(1);
      sql.exec('DROP TRIGGER fail_update');
      grant();
      expect(markers()).toEqual([3, 3]);
      expect(store.read().notificationOutbox!.legacyIssuedRevisionIds).toEqual([
        old.id,
      ]);
      expect(
        notificationHistory(store.read()).map((r) => r.event.revisionId),
      ).toEqual([next.id, next.id]);
      expect(store.getPdf(old.id)?.toString()).toBe(
        '%PDF-legacy-byte-sentinel',
      );
      expect(getPublicRevision(store.read(), token(1), at)).toEqual(
        old.publicQuote,
      );
      store.close();
      store = new QuoteLabStore(path, createEmptyState);
      expect(store.read().revisions).toEqual([old, next]);
      expect(notificationHistory(store.read())).toHaveLength(2);
      expect(store.getPdf(next.id)?.toString()).toBe(
        '%PDF-current-byte-sentinel',
      );
    } finally {
      sql?.close();
      store?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
