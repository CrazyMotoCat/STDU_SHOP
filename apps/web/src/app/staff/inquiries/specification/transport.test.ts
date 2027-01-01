import { describe, expect, it, vi } from 'vitest';
import { SpecTransport, SpecError, attempt } from './transport';
import { str, uuid } from './contract';
import {
  head,
  mayApprove,
  diff,
  engineeringReceipt,
  type Head,
  type Line,
} from './engineering-contract';
const a = '12345678-1234-4234-8123-123456789abc',
  b = '87654321-4321-4321-8321-cba987654321';
const hash = '1'.repeat(64),
  signal = () => new AbortController().signal;
const ok = (data: unknown, next?: unknown) =>
  Response.json({
    data,
    meta: { requestId: a, ...(next === undefined ? {} : { nextCursor: next }) },
  });
const base = '/v1/staff/specifications/inquiries/' + a + '/extractions';
function harness(
  write: (init?: RequestInit) => Response | Promise<Response>,
  session = a,
  token = 'csrf-a',
) {
  const endSession = vi.fn(),
    calls: RequestInit[] = [];
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/staff/auth/csrf') return ok({ token, context: 'STAFF' });
    if (path === '/v1/staff/auth/me')
      return ok({ id: session, passwordChangeRequired: false });
    calls.push(init ?? {});
    return write(init);
  };
  return {
    http: new SpecTransport(
      {
        url: (p) => new URL(p, 'http://127.0.0.1:7777'),
        actorId: a,
        token: () => 'csrf-a',
        endSession,
      },
      send,
    ),
    endSession,
    calls,
  };
}
describe('isolated specification transport (not acceptance evidence)', () => {
  it('does not invoke the default browser fetch with a transport receiver', async () => {
    // Chromium rejects Window.fetch when invoked as another object's method.
    // Reproduce that receiver constraint without replacing HTTP/session checks.
    const browserFetch = async function (
      this: unknown,
      input: RequestInfo | URL,
      init?: RequestInit,
    ) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError('Illegal invocation');
      const path = new URL(String(input)).pathname;
      expect(init?.credentials).toBe('include');
      if (path.endsWith('/csrf'))
        return ok({ token: 'csrf-a', context: 'STAFF' });
      if (path.endsWith('/me'))
        return ok({ id: a, passwordChangeRequired: false });
      return init?.method === 'POST' ? ok('saved') : ok(['row'], null);
    };
    vi.stubGlobal('fetch', browserFetch);
    try {
      const http = new SpecTransport({
        url: (path) => new URL(path, 'http://127.0.0.1:7777'),
        actorId: a,
        token: () => 'csrf-a',
        endSession: vi.fn(),
      });
      expect(await http.list(base, str, signal())).toEqual({
        data: ['row'],
        next: null,
      });
      expect(await http.post(attempt(base, {}, 0, str), signal())).toBe(
        'saved',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('serializes immutable retry, exact UUID and If-Match "0"; no caller authority', async () => {
    let n = 0;
    const { http, calls } = harness(() =>
      ++n === 1 ? Promise.reject(new Error('lost response')) : ok('receipt'),
    );
    const input = { kind: 'CREATE', reason: 'проверено' };
    const command = attempt(base, input, 0, str);
    input.reason = 'другой ввод';
    await expect(http.post(command, signal())).rejects.toThrow('lost response');
    expect(await http.post(command, signal())).toBe('receipt');
    expect(uuid(command.key)).toBe(true);
    for (const init of calls) {
      expect(init).toMatchObject({
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        body: JSON.stringify({ kind: 'CREATE', reason: 'проверено' }),
      });
      const headers = new Headers(init.headers);
      expect(headers.get('If-Match')).toBe('"0"');
      expect(headers.get('Idempotency-Key')).toBe(command.key);
      expect(headers.get('X-CSRF-Token')).toBe('csrf-a');
      expect(headers.get('Authorization')).toBeNull();
    }
    expect(attempt(base, input, 1, str).key).not.toBe(command.key);
  });
  it('never sends a pending command in another staff context', async () => {
    for (const [user, token] of [
      [b, 'csrf-a'],
      [a, 'csrf-b'],
    ] as const) {
      const { http, calls, endSession } = harness(
        () => ok('never'),
        user,
        token,
      );
      await expect(
        http.post(attempt(base, {}, 7, str), signal()),
      ).rejects.toMatchObject({ status: 401 });
      expect(calls).toHaveLength(0);
      expect(endSession).toHaveBeenCalledOnce();
    }
  });
  it('pins the first token across a late GET/POST response and refuses replay in a new session', async () => {
    for (const method of ['GET', 'POST'] as const) {
      let current = 'session-a';
      let posts = 0;
      const endSession = vi.fn();
      const http = new SpecTransport(
        {
          url: (p) => new URL(p, 'http://127.0.0.1:7777'),
          actorId: a,
          token: () => current,
          endSession,
        },
        async (url, init) => {
          const path = new URL(String(url)).pathname;
          if (path === '/v1/staff/auth/csrf')
            return ok({ token: current, context: 'STAFF' });
          if (path === '/v1/staff/auth/me')
            return ok({ id: a, passwordChangeRequired: false });
          if (init?.method === 'POST') posts++;
          current = 'session-b';
          return ok('must-not-render');
        },
      );
      const cmd = attempt(base, {}, 0, str);
      await expect(
        method === 'POST'
          ? http.post(cmd, signal())
          : http.get(base, str, signal()),
      ).rejects.toMatchObject({ status: 401 });
      await expect(http.post(cmd, signal())).rejects.toMatchObject({
        status: 401,
      });
      expect(posts).toBe(method === 'POST' ? 1 : 0);
      expect(endSession).toHaveBeenCalledExactlyOnceWith('session-a');
    }
  });
  it('rejects preauth, uncertain session context and incomplete /me identity before any write', async () => {
    for (const [challenge, me] of [
      [
        { token: 'csrf-a', context: 'PREAUTH' },
        { id: a, passwordChangeRequired: false },
      ],
      [{ token: 'csrf-a' }, { id: a, passwordChangeRequired: false }],
      [{ token: 'csrf-a', context: 'STAFF' }, { id: a }],
    ]) {
      let sent = false;
      const http = new SpecTransport(
        {
          url: (p) => new URL(p, 'http://127.0.0.1:7777'),
          actorId: a,
          token: () => 'csrf-a',
          endSession: vi.fn(),
        },
        async (url) => {
          const path = new URL(String(url)).pathname;
          if (path.endsWith('/csrf')) return ok(challenge);
          if (path.endsWith('/me')) return ok(me);
          sent = true;
          return ok('never');
        },
      );
      await expect(
        http.post(attempt(base, {}, 1, str), signal()),
      ).rejects.toMatchObject({ status: 401 });
      expect(sent).toBe(false);
    }
  });
  it('returns 409 as a conflict, never silently retries or refreshes the version', async () => {
    const { http, calls } = harness(() =>
      Response.json(
        { code: 'VERSION_CONFLICT', requestId: b },
        { status: 409 },
      ),
    );
    await expect(
      http.post(attempt(base, {}, 3, str), signal()),
    ).rejects.toMatchObject({
      status: 409,
      code: 'VERSION_CONFLICT',
      requestId: b,
    });
    expect(calls).toHaveLength(1);
  });
  it('fails closed on unverified success, malformed receipts and missing cursors', async () => {
    for (const out of [
      Response.json({ data: 'ok' }),
      Response.json({ data: 'ok', meta: { requestId: 'bad' } }),
      ok({ instead: 'object' }),
      new Response('html'),
      Response.json({ data: 'ok', meta: { requestId: a } }, { status: 202 }),
    ]) {
      await expect(
        harness(() => out).http.get(base, str, signal()),
      ).rejects.toBeInstanceOf(SpecError);
    }
    for (const out of [
      ok(['one']),
      ok(['one'], {}),
      ok(['one'], ''),
      ok([{}], null),
      ok(new Array(51).fill('X'), null),
    ]) {
      await expect(
        harness(() => out).http.list(base, str, signal()),
      ).rejects.toBeInstanceOf(SpecError);
    }
    expect(
      await harness(() => ok(['one'], 9)).http.list(base, str, signal()),
    ).toEqual({ data: ['one'], next: '9' });
  });
  it('drops read results after session rotation or abort, before publishing them', async () => {
    const changed = harness(() => ok('private'), a, 'new');
    await expect(changed.http.get(base, str, signal())).rejects.toMatchObject({
      status: 401,
    });
    expect(changed.endSession).toHaveBeenCalledOnce();
    const ctl = new AbortController();
    const interrupted = harness(() => {
      ctl.abort();
      return ok('private');
    });
    await expect(
      interrupted.http.get(base, str, ctl.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('does not silently clear a scope denial or infer that a 403 means empty data', async () => {
    const { http, endSession } = harness(() =>
      Response.json({ code: 'FORBIDDEN', requestId: b }, { status: 403 }),
    );
    await expect(http.list(base, str, signal())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(endSession).toHaveBeenCalledOnce();
  });
});
describe('manual approval display boundary', () => {
  const h: Head = {
    version: 2,
    eventHeadDigest: hash,
    revisionId: a,
    revisionNumber: 1,
    revisionDigest: hash,
    planId: b,
    currentPlanId: b,
    status: 'IN_REVIEW',
    needsRefresh: false,
    isHead: true,
    blockingWarningCodes: [],
    unresolvedCount: 0,
    blockingDiscussionCount: 0,
    approval: null,
    capabilities: { review: true, approve: true },
    authoredBy: a,
    authoredAt: '2026-01-15T00:00:00Z',
    reason: 'проверено',
  };
  it('requires an actual eligible head, review state, lines, and no open blockers', () => {
    expect(head(h) && mayApprove(h, true)).toBe(true);
    for (const change of [
      { isHead: false },
      { needsRefresh: true },
      { status: 'APPROVED' as const },
      { blockingWarningCodes: ['MALFORMED'] },
      { unresolvedCount: 1 },
      { blockingDiscussionCount: 1 },
      { capabilities: { review: true, approve: false } },
      { planId: null },
      { currentPlanId: a },
    ]) {
      expect(mayApprove({ ...h, ...change }, true)).toBe(false);
    }
    expect(mayApprove(h, false)).toBe(false);
  });
  it('binds trusted action receipts to exact reviewed actor, target, version and status', () => {
    const signed = {
      ...h,
      version: 3,
      status: 'APPROVED' as const,
      approval: {
        actorId: a,
        at: '2026-01-16T00:00:00Z',
        revisionDigest: hash,
      },
    };
    const accepted = engineeringReceipt(h, 'APPROVE', b, a);
    expect(accepted(signed)).toBe(true);
    for (const changed of [
      { version: 2 },
      { revisionId: b },
      { planId: a },
      { privateStorageKey: 'unexpected' },
      { approval: { ...signed.approval, actorId: b } },
    ])
      expect(accepted({ ...signed, ...changed })).toBe(false);
  });
  it('rejects unknown fields in comparisons and fields that do not belong to either exact source row', () => {
    const l: Line = {
      row: {
        ordinal: 1,
        sourceDigest: hash,
        candidateDigest: hash,
        coordinate: { row_start: 1, row_end: 1, sheet: null, page: null },
      },
      originGroupId: null,
      resolution: 'UNRESOLVED',
      catalog: null,
      quantityDecimal: '1',
      unitLiteral: 'pcs',
      technicalNote: null,
      unresolved: ['IDENTITY_UNRESOLVED'],
      lastManualChange: null,
    };
    const pair = {
      ordinal: 1,
      before: l,
      after: { ...l, quantityDecimal: '2' },
      changedFields: ['quantityDecimal'],
    };
    expect(diff(pair)).toBe(true);
    expect(diff({ ...pair, changedFields: ['storageKey'] })).toBe(false);
    expect(diff({ ...pair, after: { ...l, unexpected: 'private' } })).toBe(
      false,
    );
    expect(diff({ ...pair, ordinal: 2 })).toBe(false);
  });
  it('rejects invented or inherited approval and incomplete capability responses', () => {
    const receipt = {
      actorId: a,
      at: '2026-01-16T00:00:00Z',
      revisionDigest: hash,
    };
    expect(head({ ...h, status: 'APPROVED', approval: receipt })).toBe(true);
    expect(head({ ...h, status: 'DRAFT', approval: receipt })).toBe(false);
    expect(
      head({
        ...h,
        status: 'APPROVED',
        approval: { ...receipt, revisionDigest: '2'.repeat(64) },
      }),
    ).toBe(false);
    expect(head({ ...h, capabilities: { approve: true } })).toBe(false);
  });
});

describe('sealed PDF complete envelope transport', () => {
  const path = '/v1/staff/specifications/inquiries/' + a + '/pdf-extractions';
  const exact = (
    x: unknown,
  ): x is { data: string; meta: { requestId: string } } => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
    const r = x as Record<string, unknown>;
    return (
      Object.keys(r).length === 2 &&
      r.data === 'row' &&
      !!r.meta &&
      typeof r.meta === 'object' &&
      Object.keys(r.meta).length === 1 &&
      (r.meta as { requestId: unknown }).requestId === a
    );
  };
  it('validates original outer response rather than sanitized projection', async () => {
    for (const body of [
      { data: 'row', meta: { requestId: a }, unknown: true },
      { data: 'row', meta: { requestId: a, unknown: true } },
    ]) {
      const { http } = harness(() => Response.json(body));
      await expect(
        http.getScopedEnvelope(path, exact, signal()),
      ).rejects.toMatchObject({ code: 'UNVERIFIED_RESPONSE' });
      await expect(http.get(path, str, signal())).rejects.toMatchObject({
        code: 'UNVERIFIED_RESPONSE',
      });
      await expect(http.list(path, str, signal())).rejects.toMatchObject({
        code: 'UNVERIFIED_RESPONSE',
      });

      await expect(
        http.post(attempt(path, {}, 0, str), signal()),
      ).rejects.toMatchObject({ code: 'UNVERIFIED_RESPONSE' });
    }
    const { http } = harness(() => ok('row'));
    expect(await http.getScopedEnvelope(path, exact, signal())).toEqual({
      data: 'row',
      meta: { requestId: a },
    });
    expect(await http.post(attempt(path, {}, 0, str), signal())).toBe('row');
  });
});
