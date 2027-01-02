/** Only historical internal events in the synthetic M5 lab. No recipient transport. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { QuoteLabError } from './domain.js';
import {
  notificationEventId,
  notificationPayloadDigest,
  validateNotificationEvent,
  type LabNotificationEvent,
} from './notification-receiver.js';
import type {
  LabAccess,
  LabActor,
  LabAudit,
  LabNotificationAttempt,
  LabNotificationRow,
  LabNotificationView,
  LabState,
} from './types.js';

const CHANNELS = ['TEST_EMAIL', 'TEST_TELEGRAM'] as const;
const LEASE_MS = 30_000,
  RETRY_MS = 1_000,
  MAX_ATTEMPTS = 5,
  MAX_EVENTS = 4096;
const INIT = 'NOTIFICATION_OUTBOX_INITIALIZED',
  ENQUEUE = 'NOTIFICATION_ENQUEUED',
  START = 'NOTIFICATION_ATTEMPT_STARTED',
  FINISH = 'NOTIFICATION_ATTEMPT_FINISHED';
const FAILURE = ['UNAVAILABLE', 'ACK_UNKNOWN'] as const;

function check(
  v: unknown,
  code: 'FORBIDDEN' | 'CONFLICT' | 'NOT_FOUND' | 'INVALID_INPUT' = 'CONFLICT',
): asserts v {
  if (!v) throw new QuoteLabError(code);
}
function manager(actor: LabActor) {
  check(actor?.role === 'MANAGER' && validActor(actor.id), 'FORBIDDEN');
}
function validActor(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(v);
}
function iso(v: unknown): v is string {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) ||
    v.startsWith('0000-')
  )
    return false;
  const n = Date.parse(v);
  return Number.isFinite(n) && new Date(n).toISOString() === v;
}
function plus(at: string, ms: number) {
  check(iso(at));
  const result = new Date(Date.parse(at) + ms).toISOString();
  check(iso(result));
  return result;
}
function exact(v: unknown, keys: readonly string[]) {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Reflect.ownKeys(v).length === keys.length &&
    keys.every((k) => Object.hasOwn(v, k))
  );
}
function hash(v: unknown) {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex');
}
function enqueueSubject(event: LabNotificationEvent) {
  return event.eventId + ':' + notificationPayloadDigest(event);
}
function startSubject(event: LabNotificationEvent, a: LabNotificationAttempt) {
  return hash([
    event.eventId,
    a.number,
    a.actorId,
    a.startedAt,
    a.leaseExpiresAt,
  ]);
}
function finishSubject(event: LabNotificationEvent, a: LabNotificationAttempt) {
  return hash([
    event.eventId,
    a.number,
    a.actorId,
    a.startedAt,
    a.leaseExpiresAt,
    a.finishedAt,
    a.outcome,
    a.ackDigest,
  ]);
}
function audit(
  state: LabState,
  action: string,
  subjectId: string,
  actorId: string,
  at: string,
) {
  state.audit.push({ action, subjectId, actorId, at });
}
function canonicalEvent(
  access: LabAccess,
  channel: LabNotificationEvent['channel'],
): LabNotificationEvent {
  return {
    eventId: notificationEventId(access.revisionId, channel),
    kind: 'QUOTE_REVISION_ISSUED',
    revisionId: access.revisionId,
    issuedAt: access.issuedAt,
    channel,
  };
}

/** Detect accidental omissions, duplicate events, reordered/altered attempts and
 * a missing binding to genuine ACCESS_ISSUED. No claim against a DB administrator. */
export function notificationHistory(
  state: LabState,
): readonly LabNotificationRow[] {
  const indexed = state.audit.map((entry, index) => ({ entry, index }));
  const relevant = indexed.filter(({ entry: a }) =>
    [INIT, ENQUEUE, START, FINISH].includes(a.action),
  );
  const outbox = state.notificationOutbox;
  if (outbox === undefined) {
    check(relevant.length === 0);
    return [];
  }
  check(
    exact(outbox, ['legacyIssuedRevisionIds', 'events']) &&
      Array.isArray(outbox.legacyIssuedRevisionIds) &&
      Array.isArray(outbox.events) &&
      outbox.events.length > 0 &&
      outbox.events.length <= MAX_EVENTS,
  );
  const old = outbox.legacyIssuedRevisionIds,
    accessIds = state.accesses.map((a) => a.revisionId);
  check(
    new Set(accessIds).size === accessIds.length &&
      old.length < accessIds.length &&
      isDeepStrictEqual(old, accessIds.slice(0, old.length)),
  );
  const newAccesses = state.accesses.slice(old.length);
  check(outbox.events.length === newAccesses.length * CHANNELS.length);
  type IndexedAudit = { entry: LabAudit; index: number };
  const witnesses = new Map<string, IndexedAudit>();
  for (const item of relevant) {
    const a = item.entry;
    check(!witnesses.has(a.action + ':' + a.subjectId));
    witnesses.set(a.action + ':' + a.subjectId, item);
  }
  function consume(
    action: string,
    subject: string,
    actorId: string,
    at: string,
  ) {
    const key = action + ':' + subject,
      a = witnesses.get(key);
    check(a && a.entry.actorId === actorId && a.entry.at === at);
    witnesses.delete(key);
    return a.index;
  }
  const grants = new Map<string, IndexedAudit>();
  for (const item of indexed.filter(
    ({ entry: a }) => a.action === 'ACCESS_ISSUED',
  )) {
    const issue = item.entry;
    check(!grants.has(issue.subjectId));
    grants.set(issue.subjectId, item);
  }
  check(grants.size === state.accesses.length);
  let grantIndex = -1;
  for (const access of state.accesses) {
    const witness = grants.get(access.revisionId);
    check(
      witness &&
        witness.index > grantIndex &&
        witness.entry.at === access.issuedAt,
    );
    grantIndex = witness.index;
  }
  const first = newAccesses[0]!,
    firstGrant = grants.get(first.revisionId);
  check(firstGrant && firstGrant.entry.at === first.issuedAt);
  check(
    consume(
      INIT,
      hash([old, first.revisionId]),
      firstGrant.entry.actorId,
      firstGrant.entry.at,
    ) ===
      firstGrant.index + 1,
  );
  const knownRevisions = new Set(state.revisions.map((r) => r.id));
  for (const [index, row] of outbox.events.entries()) {
    check(
      exact(row, ['event', 'attempts']) &&
        Array.isArray(row.attempts) &&
        row.attempts.length <= MAX_ATTEMPTS,
    );
    const access = newAccesses[Math.floor(index / CHANNELS.length)]!;
    const event = canonicalEvent(access, CHANNELS[index % CHANNELS.length]!);
    let parsed: LabNotificationEvent;
    try {
      parsed = validateNotificationEvent(row.event);
    } catch {
      throw new QuoteLabError('CONFLICT');
    }
    check(
      isDeepStrictEqual(parsed, event) && isDeepStrictEqual(row.event, event),
    );
    const grant = grants.get(event.revisionId);
    check(
      grant &&
        grant.entry.at === event.issuedAt &&
        validActor(grant.entry.actorId) &&
        knownRevisions.has(event.revisionId),
    );
    let lastWitness = consume(
      ENQUEUE,
      enqueueSubject(event),
      grant.entry.actorId,
      grant.entry.at,
    );
    check(
      lastWitness ===
        grant.index +
          (index % CHANNELS.length) +
          1 +
          Number(index < CHANNELS.length),
    );
    for (const [i, a] of row.attempts.entries()) {
      check(
        exact(a, [
          'number',
          'startedAt',
          'leaseExpiresAt',
          'actorId',
          'finishedAt',
          'outcome',
          'ackDigest',
        ]) &&
          a.number === i + 1 &&
          iso(a.startedAt) &&
          a.startedAt >= event.issuedAt &&
          validActor(a.actorId) &&
          a.leaseExpiresAt === plus(a.startedAt, LEASE_MS),
      );
      const previous = row.attempts[i - 1];
      if (previous) {
        check(
          previous.finishedAt &&
            ['UNAVAILABLE', 'ACK_UNKNOWN', 'LEASE_EXPIRED'].includes(
              previous.outcome,
            ),
        );
        const earliest =
          previous.outcome === 'LEASE_EXPIRED'
            ? previous.finishedAt
            : plus(previous.finishedAt, RETRY_MS);
        check(a.startedAt >= earliest);
      }
      const started = consume(
        START,
        startSubject(event, a),
        a.actorId,
        a.startedAt,
      );
      check(started > lastWitness);
      lastWitness = started;
      if (a.outcome === 'IN_FLIGHT') {
        check(
          i === row.attempts.length - 1 &&
            a.finishedAt === null &&
            a.ackDigest === null,
        );
      } else {
        check(iso(a.finishedAt) && a.finishedAt >= a.startedAt);
        if (a.outcome === 'LEASE_EXPIRED')
          check(a.finishedAt >= a.leaseExpiresAt && a.ackDigest === null);
        else {
          check(a.finishedAt < a.leaseExpiresAt);
          if (a.outcome === 'ACCEPTED')
            check(
              a.ackDigest === notificationPayloadDigest(event) &&
                i === row.attempts.length - 1,
            );
          else
            check(FAILURE.some((f) => f === a.outcome) && a.ackDigest === null);
        }
        const finished = consume(
          FINISH,
          finishSubject(event, a),
          a.actorId,
          a.finishedAt,
        );
        check(finished > lastWitness);
        lastWitness = finished;
      }
    }
  }
  check(witnesses.size === 0);
  return outbox.events;
}

/** Must be called in the same store transaction AFTER final issueSelectedAccess,
 * never from HTTP preflight, approval or a delivery/retry command. */
export function enqueueIssuedNotifications(
  state: LabState,
  access: LabAccess,
  actor: LabActor,
) {
  manager(actor);
  check(
    isDeepStrictEqual(state.accesses.at(-1), access) && iso(access.issuedAt),
  );
  const previous = state.notificationOutbox;
  const old =
    previous?.legacyIssuedRevisionIds ??
    state.accesses.slice(0, -1).map((a) => a.revisionId);
  const events = previous?.events ?? [];
  check(
    events.length + CHANNELS.length <= MAX_EVENTS &&
      !events.some((row) => row.event.revisionId === access.revisionId),
  );
  state.notificationOutbox = { legacyIssuedRevisionIds: old, events };
  if (!previous)
    audit(
      state,
      INIT,
      hash([old, access.revisionId]),
      actor.id,
      access.issuedAt,
    );
  for (const channel of CHANNELS) {
    const event = canonicalEvent(access, channel);
    events.push({ event, attempts: [] });
    audit(state, ENQUEUE, enqueueSubject(event), actor.id, access.issuedAt);
  }
  notificationHistory(state);
}

function view(row: LabNotificationRow, at: string): LabNotificationView {
  check(iso(at));
  const previous = row.attempts.at(-1);
  let status: LabNotificationView['status'] = 'PENDING',
    nextAttemptAt: string | null = row.event.issuedAt;
  if (previous?.outcome === 'ACCEPTED') {
    status = 'DELIVERED';
    nextAttemptAt = null;
  } else if (
    previous?.outcome === 'IN_FLIGHT' &&
    at < previous.leaseExpiresAt
  ) {
    status = 'IN_FLIGHT';
    nextAttemptAt = previous.leaseExpiresAt;
  } else if (previous && row.attempts.length >= MAX_ATTEMPTS) {
    status = 'EXHAUSTED';
    nextAttemptAt = null;
  } else if (previous) {
    nextAttemptAt =
      previous.outcome === 'IN_FLIGHT'
        ? previous.leaseExpiresAt
        : previous.outcome === 'LEASE_EXPIRED'
          ? previous.finishedAt!
          : plus(previous.finishedAt!, RETRY_MS);
    status = at >= nextAttemptAt ? 'READY' : 'RETRY_WAIT';
  }
  return { ...structuredClone(row), status, nextAttemptAt };
}
export function notificationViews(
  state: LabState,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  check(iso(at), 'INVALID_INPUT');
  return notificationHistory(state).map((row) => view(row, at));
}
function existing(state: LabState, id: string): LabNotificationRow {
  check(/^[0-9a-f]{64}$/.test(id), 'INVALID_INPUT');
  const row = notificationHistory(state).find((x) => x.event.eventId === id);
  check(row, 'NOT_FOUND');
  return row;
}
function finish(
  state: LabState,
  row: LabNotificationRow,
  a: LabNotificationAttempt,
  outcome: Exclude<LabNotificationAttempt['outcome'], 'IN_FLIGHT'>,
  at: string,
) {
  a.finishedAt = at;
  a.outcome = outcome;
  a.ackDigest =
    outcome === 'ACCEPTED' ? notificationPayloadDigest(row.event) : null;
  audit(state, FINISH, finishSubject(row.event, a), a.actorId, at);
}
/** Claim only; commit this before calling the separate local mock receiver.
 * At expiry a previously unfinished attempt receives a durable unknown/expired outcome. */
export function claimNotification(
  state: LabState,
  id: string,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  check(iso(at), 'INVALID_INPUT');
  const row = existing(state, id),
    previous = row.attempts.at(-1);
  check(at >= row.event.issuedAt && (!previous || at >= previous.startedAt));
  if (previous?.outcome === 'ACCEPTED')
    return { kind: 'DELIVERED' as const, view: view(row, at) };
  if (previous?.outcome === 'IN_FLIGHT') {
    check(at >= previous.leaseExpiresAt && previous.actorId === actor.id);
    finish(state, row, previous, 'LEASE_EXPIRED', at);
  } else if (previous) {
    check(previous.finishedAt && at >= previous.finishedAt);
    if (
      row.attempts.length < MAX_ATTEMPTS &&
      previous.outcome !== 'LEASE_EXPIRED'
    )
      check(at >= plus(previous.finishedAt, RETRY_MS));
  }
  if (row.attempts.length >= MAX_ATTEMPTS)
    return { kind: 'EXHAUSTED' as const, view: view(row, at) };
  const attempt: LabNotificationAttempt = {
    number: row.attempts.length + 1,
    startedAt: at,
    leaseExpiresAt: plus(at, LEASE_MS),
    actorId: actor.id,
    finishedAt: null,
    outcome: 'IN_FLIGHT',
    ackDigest: null,
  };
  row.attempts.push(attempt);
  audit(state, START, startSubject(row.event, attempt), actor.id, at);
  return {
    kind: 'CLAIMED' as const,
    event: structuredClone(row.event),
    attemptNumber: attempt.number,
  };
}
export function completeNotification(
  state: LabState,
  id: string,
  attemptNumber: number,
  actor: LabActor,
  at: string,
  result:
    | { outcome: 'UNAVAILABLE' | 'ACK_UNKNOWN' }
    | { outcome: 'ACCEPTED'; ack: { eventId: string; payloadDigest: string } },
) {
  manager(actor);
  check(iso(at), 'INVALID_INPUT');
  const row = existing(state, id),
    attempt = row.attempts.at(-1);
  check(
    attempt &&
      attempt.number === attemptNumber &&
      attempt.actorId === actor.id &&
      attempt.outcome === 'IN_FLIGHT' &&
      at >= attempt.startedAt &&
      at < attempt.leaseExpiresAt,
  );
  if (result.outcome === 'ACCEPTED')
    check(
      result.ack.eventId === id &&
        result.ack.payloadDigest === notificationPayloadDigest(row.event),
    );
  else
    check(
      FAILURE.some((f) => f === result.outcome),
      'INVALID_INPUT',
    );
  finish(state, row, attempt, result.outcome, at);
  return view(row, at);
}
