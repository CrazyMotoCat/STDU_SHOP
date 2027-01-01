import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  approveDraft,
  approveTechnical,
  createDraft,
  createEmptyState,
  getPublicRevision,
  issueAccess,
  QuoteLabError,
  recordFeedback,
  replaceRevision,
  revokeAccess,
  updateDraft,
} from '../src/quote-lab/domain.js';
import type {
  LabActor,
  LabDraftInput,
  LabFixture,
  LabLine,
  LabState,
} from '../src/quote-lab/types.js';

const at = '2028-02-29T04:30:00.000Z';
const expires = '2028-03-01T04:30:00.000Z';
const engineer: LabActor = { role: 'ENGINEER', id: 'engineer' };
const manager: LabActor = { role: 'MANAGER', id: 'manager' };
const parts = ['part-1', 'part-2'];
const capability = (label: string) =>
  createHash('sha256').update(label).digest('hex');
const h1 = capability('TEST-ONLY-original'),
  h2 = capability('TEST-ONLY-revision');
function fixture(): LabFixture {
  const sections = [
    { id: 'equipment', title: 'Оборудование' },
    { id: 'service', title: 'Услуги' },
    { id: 'delivery', title: 'Доставка' },
  ];
  const sellers = ['a', 'b'].map((x) => ({
    id: 'seller-' + x,
    profileVersion: 'version-' + x,
    name: 'Учебный продавец ' + x,
    bankDetails: 'Учебные реквизиты ' + x,
    taxLabel: 'Условный компонент ' + x,
  }));
  const calculations = sellers.map((s, si) => {
    const lines: LabLine[] = sections.map((sec, i) => {
      const base =
        (si ? 30n : 20n) * BigInt(i + 1) + (i === 0 ? 9007199254740993n : 0n);
      const tax = BigInt(si + i + 1);
      return {
        id: 'line-' + i,
        sectionId: sec.id,
        title: sec.title + ' (учебный)',
        quantity: i ? '1' : '1.250',
        unit: 'шт.',
        baseMinor: String(base),
        taxMinor: String(tax),
        totalMinor: String(base + tax),
        internalCostMinor: '17',
        internalSource: 'PRIVATE_SOURCE_SENTINEL',
      };
    });
    return {
      id: 'calc-' + s.id,
      sellerId: s.id,
      sellerProfileVersion: s.profileVersion,
      technicalRevisionId: 'tech-v1',
      currency: 'DST' as const,
      scale: 2 as const,
      ready: true,
      lines,
    };
  });
  return {
    kind: 'SYNTHETIC_ONLY',
    inquiryId: 'inquiry-one',
    technicalRevisionId: 'tech-v1',
    sections,
    sellers,
    calculations,
  };
}
function input(overrides: Partial<LabDraftInput> = {}): LabDraftInput {
  return {
    sellerId: 'seller-a',
    expiresAt: expires,
    presentation: 'MIXED',
    detailSectionIds: ['equipment'],
    parts: [
      { id: 'part-1', sectionIds: ['equipment'] },
      { id: 'part-2', sectionIds: ['service', 'delivery'] },
    ],
    terms: 'Синтетическое предложение, не для оплаты.',
    predecessorRevisionId: null,
    ...overrides,
  };
}
function setup() {
  const s = createEmptyState(),
    f = fixture();
  approveTechnical(s, f, engineer, at);
  const d = createDraft(s, f, input(), manager, at);
  const r = approveDraft(s, d.id, d.version, manager, at);
  return { s, f, d, r };
}
function issued() {
  const ctx = setup();
  const access = issueAccess(ctx.s, ctx.r.id, h1, parts, manager, at);
  return { ...ctx, access };
}
function successor(ctx: ReturnType<typeof setup>) {
  const draft = createDraft(
    ctx.s,
    ctx.f,
    input({
      sellerId: 'seller-b',
      predecessorRevisionId: ctx.r.id,
      expiresAt: '2028-03-03T00:00:00Z',
    }),
    manager,
    at,
  );
  return approveDraft(ctx.s, draft.id, draft.version, manager, at);
}
function rejectUnchanged(
  s: LabState,
  code: QuoteLabError['code'],
  fn: () => unknown,
) {
  const before = structuredClone(s);
  let error: unknown;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(QuoteLabError);
  expect(error).toMatchObject({ name: 'QuoteLabError', code, message: code });
  expect(s).toEqual(before);
}

describe('isolated quotation lab: independent approvals and a pinned basis', () => {
  it('creates fresh state, requires exact technical sign-off before draft creation, and denies use of M4 receipts', () => {
    const s = createEmptyState(),
      f = fixture();
    expect(s).not.toBe(createEmptyState());
    expect(s.technicalApproval).toBeNull();
    rejectUnchanged(s, 'CONFLICT', () =>
      createDraft(s, f, input(), manager, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      approveTechnical(
        s,
        {
          ...f,
          kind: 'M4_HANDOFF',
          eligibleForQuote: false,
        } as unknown as LabFixture,
        engineer,
        at,
      ),
    );
    const a = approveTechnical(s, f, engineer, at);
    a.actorId = 'tampered';
    expect(s.technicalApproval?.actorId).toBe(engineer.id);
    const original = structuredClone(s);
    expect(approveTechnical(s, fixture(), engineer, at)).toEqual(
      original.technicalApproval,
    );
    expect(s).toEqual(original);
    rejectUnchanged(s, 'CONFLICT', () =>
      createDraft(s, f, input(), manager, '2028-02-29T04:29:59.999Z'),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      createDraft(
        s,
        { ...f, inquiryId: 'another-inquiry' },
        input(),
        manager,
        at,
      ),
    );
    const edited = structuredClone(f);
    edited.calculations[0]!.lines[0]!.quantity = '3';
    rejectUnchanged(s, 'CONFLICT', () =>
      createDraft(s, edited, input(), manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      approveTechnical(s, edited, engineer, at),
    );
  });
  it('does not convert technical review to commercial authority or permit one actor to approve both', () => {
    const { s, f, d, r } = setup();
    rejectUnchanged(s, 'FORBIDDEN', () => approveTechnical(s, f, manager, at));
    rejectUnchanged(s, 'FORBIDDEN', () =>
      createDraft(s, f, input(), engineer, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () =>
      updateDraft(s, d.id, 1, f, input(), engineer, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () =>
      approveDraft(s, d.id, 1, engineer, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () =>
      approveDraft(s, d.id, 1, { id: engineer.id, role: 'MANAGER' }, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () =>
      issueAccess(s, r.id, h1, parts, engineer, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () =>
      replaceRevision(s, r.id, r.id, engineer, at),
    );
    rejectUnchanged(s, 'FORBIDDEN', () => revokeAccess(s, r.id, engineer, at));
    rejectUnchanged(s, 'FORBIDDEN', () =>
      approveDraft(
        s,
        d.id,
        1,
        { id: 'stranger', role: 'ADMIN' } as unknown as LabActor,
        at,
      ),
    );
  });
  it('a not-ready calculation can be a draft only; it cannot receive an approved revision/access', () => {
    const s = createEmptyState(),
      f = fixture();
    f.calculations[0]!.ready = false;
    approveTechnical(s, f, engineer, at);
    const d = createDraft(s, f, input(), manager, at);
    rejectUnchanged(s, 'CONFLICT', () =>
      approveDraft(s, d.id, d.version, manager, at),
    );
    rejectUnchanged(s, 'NOT_FOUND', () =>
      issueAccess(s, d.id, h1, parts, manager, at),
    );
    expect(s.revisions).toHaveLength(0);
    expect(s.accesses).toHaveLength(0);
  });
  const defects: [string, (f: LabFixture) => void][] = [
    [
      'duplicate sections',
      (f) => {
        f.sections.push({ ...f.sections[0]! });
      },
    ],
    [
      'duplicate seller',
      (f) => {
        f.sellers.push({ ...f.sellers[0]! });
      },
    ],
    [
      'two calculations for seller',
      (f) => {
        f.calculations.push({ ...f.calculations[0]!, id: 'dupe-for-seller' });
      },
    ],
    [
      'wrong technical revision',
      (f) => {
        f.calculations[0]!.technicalRevisionId = 'old-version';
      },
    ],
    [
      'wrong seller version',
      (f) => {
        f.calculations[0]!.sellerProfileVersion = 'old-profile';
      },
    ],
    [
      'non-test currency',
      (f) => {
        Object.assign(f.calculations[0]!, { currency: 'USD' });
      },
    ],
    [
      'wrong minor scale',
      (f) => {
        Object.assign(f.calculations[0]!, { scale: 0 });
      },
    ],
    [
      'non-boolean readiness',
      (f) => {
        Object.assign(f.calculations[0]!, { ready: 1 });
      },
    ],
    [
      'duplicate sales line',
      (f) => {
        f.calculations[0]!.lines[1]!.id = 'line-0';
      },
    ],
    [
      'line outside sections',
      (f) => {
        f.calculations[0]!.lines[1]!.sectionId = 'extra';
      },
    ],
    [
      'section without lines',
      (f) => {
        f.calculations[0]!.lines.pop();
      },
    ],
    [
      'fractional minor amount',
      (f) => {
        f.calculations[0]!.lines[0]!.baseMinor = '1.25';
      },
    ],
    [
      'non-canonical minor amount',
      (f) => {
        f.calculations[0]!.lines[0]!.taxMinor = '01';
      },
    ],
    [
      'negative minor amount',
      (f) => {
        f.calculations[0]!.lines[0]!.internalCostMinor = '-1';
      },
    ],
    [
      'wrong line total',
      (f) => {
        f.calculations[0]!.lines[0]!.totalMinor = '0';
      },
    ],
    [
      'zero quantity',
      (f) => {
        f.calculations[0]!.lines[0]!.quantity = '0.00';
      },
    ],
    [
      'unknown field in a seller',
      (f) => {
        Object.assign(f.sellers[0]!, { other: true });
      },
    ],
  ];
  it.each(defects)('rejects invalid synthetic basis: %s', (_label, mutate) => {
    const s = createEmptyState(),
      f = fixture();
    mutate(f);
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      approveTechnical(s, f, engineer, at),
    );
  });
});

describe('draft command: exact composition, expected versions and expiry', () => {
  const patches: [string, Partial<LabDraftInput>][] = [
    ['seller absent', { sellerId: 'seller-unknown' }],
    ['no parts', { parts: [] }],
    [
      'duplicate part ID',
      {
        parts: [
          { id: 'p', sectionIds: ['equipment'] },
          { id: 'p', sectionIds: ['service', 'delivery'] },
        ],
      },
    ],
    [
      'uncovered section',
      { parts: [{ id: 'p', sectionIds: ['equipment', 'service'] }] },
    ],
    [
      'duplicate charged section',
      {
        parts: [
          {
            id: 'p',
            sectionIds: ['equipment', 'equipment', 'service', 'delivery'],
          },
        ],
      },
    ],
    [
      'unknown section',
      {
        parts: [{ id: 'p', sectionIds: ['equipment', 'service', 'elsewhere'] }],
      },
    ],
    [
      'empty subpackage',
      {
        parts: [
          { id: 'p', sectionIds: [] },
          { id: 'q', sectionIds: ['equipment', 'service', 'delivery'] },
        ],
      },
    ],
    [
      'all mixed details',
      { detailSectionIds: ['equipment', 'service', 'delivery'] },
    ],
    ['no mixed details', { detailSectionIds: [] }],
    [
      'duplicate detailed section',
      { detailSectionIds: ['service', 'service'] },
    ],
    [
      'stale details attached to nonmixed presentation',
      { presentation: 'LINE', detailSectionIds: ['service'] },
    ],
    [
      'unsupported presentation',
      { presentation: 'UNSPECIFIED' as LabDraftInput['presentation'] },
    ],
    ['absent terms', { terms: ' ' }],
    ['excessive terms', { terms: 'a'.repeat(4097) }],
    ['unknown field', { publication: true } as unknown as LabDraftInput],
  ];
  it.each(patches)('rejects %s without modifying state', (_label, patch) => {
    const { s, f } = setup();
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      createDraft(s, f, input(patch), manager, at),
    );
  });
  it.each([
    '2028-03-01',
    '2028-03-01T12:00:00',
    '2028-02-30T12:00:00Z',
    '2028-04-31T12:00:00Z',
    '2028-03-01T24:00:00Z',
    '2028-03-01T12:00:60Z',
    '2028-03-01T12:00:00+24:00',
    '2028-03-01T12:00:00+10:75',
    '2028-03-01T12:00:00-00:00',
    '2028-03-01T12:00:00.0001Z',
    at,
  ])(
    'rejects a missing, invalid, imprecise or nonfuture expiry: %s',
    (time) => {
      const { s, f } = setup();
      rejectUnchanged(s, 'INVALID_INPUT', () =>
        createDraft(s, f, input({ expiresAt: time }), manager, at),
      );
    },
  );
  it('equivalent explicit offsets select the same exact instant, never ambient local timezone', () => {
    const { s, f } = setup();
    for (const value of [
      '2028-03-01T14:30:00+10:00',
      '2028-03-01T01:00:00-03:30',
      expires,
    ]) {
      const result = createDraft(
        s,
        f,
        input({ expiresAt: value }),
        manager,
        new Date(at),
      );
      expect(result.expiresAt).toBe(expires);
    }
  });
  it('preserves sold amounts on exact integer arithmetic; LINE, SUMMARY and MIXED are not new charges', () => {
    const s = createEmptyState(),
      f = fixture();
    approveTechnical(s, f, engineer, at);
    for (const mode of ['LINE', 'SUMMARY', 'MIXED'] as const) {
      const d = createDraft(
        s,
        f,
        input({
          presentation: mode,
          detailSectionIds: mode === 'MIXED' ? ['equipment'] : [],
        }),
        manager,
        at,
      );
      const q = approveDraft(s, d.id, 1, manager, at).publicQuote;
      expect(q.totals).toEqual({
        baseMinor: '9007199254741113',
        taxMinor: '6',
        totalMinor: '9007199254741119',
      });
      expect(q.sections.map((x) => x.lines.length)).toEqual(
        mode === 'MIXED' ? [1, 0, 0] : mode === 'LINE' ? [1, 1, 1] : [0, 0, 0],
      );
    }
  });
  it('explicit seller selects its complete separate calculation, snapshot and terms; all returned structures detach from state', () => {
    const { s, f, d, r, access } = issued();
    const saved = JSON.stringify(s.revisions[0]);
    f.sellers[0]!.bankDetails = 'CHANGED_BANK';
    f.calculations[0]!.lines[0]!.internalSource = 'CHANGED_SOURCE';
    d.calculation.lines[0]!.totalMinor = '1';
    r.snapshot.parts[0]!.sectionIds.length = 0;
    r.publicQuote.totals.totalMinor = '0';
    access.partIds.length = 0;
    const q = getPublicRevision(s, h1, at);
    q.seller.name = 'MUTATED';
    q.sections[0]!.lines.length = 0;
    expect(JSON.stringify(s.revisions[0])).toBe(saved);
    expect(s.accesses[0]!.partIds).toEqual(parts);
    const original = s.revisions[0]!;
    expect(original.snapshotHash).toBe(
      capability(JSON.stringify(original.snapshot)),
    );
    expect(getPublicRevision(s, h1, at).sections[0]!.lines).toHaveLength(1);
    const next = updateDraft(
      s,
      d.id,
      1,
      f,
      input({
        sellerId: 'seller-b',
        terms: 'Другие условия.',
        predecessorRevisionId: r.id,
      }),
      manager,
      at,
    );
    expect(next.version).toBe(2);
    expect(next.calculation.id).toBe('calc-seller-b');
    expect(next.seller.id).toBe('seller-b');
    expect(s.drafts).toHaveLength(1);
    expect(JSON.stringify(original)).toBe(saved);
    const nextRev = approveDraft(s, next.id, 2, manager, at);
    expect(nextRev.publicQuote.totals).toEqual({
      baseMinor: '9007199254741173',
      taxMinor: '9',
      totalMinor: '9007199254741182',
    });
    expect(nextRev.publicQuote.terms).toBe('Другие условия.');
    expect(getPublicRevision(s, h1, at).seller.name).not.toBe(
      nextRev.publicQuote.seller.name,
    );
  });
  it('requires an exact current version and preserves explicit lineage through updates', () => {
    const { s, f, d, r } = setup();
    rejectUnchanged(s, 'CONFLICT', () =>
      updateDraft(s, d.id, 2, f, input(), manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      updateDraft(s, d.id, 1, f, input(), manager, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      updateDraft(s, d.id, 1.1, f, input(), manager, at),
    );
    rejectUnchanged(s, 'NOT_FOUND', () =>
      updateDraft(s, 'unknown', 1, f, input(), manager, at),
    );
    rejectUnchanged(s, 'NOT_FOUND', () =>
      createDraft(
        s,
        f,
        input({ predecessorRevisionId: 'unknown' }),
        manager,
        at,
      ),
    );
    const same = structuredClone(s);
    expect(approveDraft(s, d.id, 1, manager, at)).toEqual(r);
    expect(s).toEqual(same);
    const v2 = updateDraft(
      s,
      d.id,
      1,
      f,
      input({ predecessorRevisionId: r.id }),
      manager,
      at,
    );
    rejectUnchanged(s, 'CONFLICT', () => approveDraft(s, d.id, 1, manager, at));
    rejectUnchanged(s, 'CONFLICT', () =>
      updateDraft(s, d.id, 2, f, input(), manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      approveDraft(s, d.id, v2.version, manager, expires),
    );
    expect(s.revisions).toHaveLength(1);
  });
});

describe('whole-package issue, explicit replacement, terminal revocation, recipient receipts', () => {
  it('approval never provisions; partial/duplicate/unknown parts and plaintext identifiers cannot be issued', () => {
    const { s, r } = setup();
    rejectUnchanged(s, 'ACCESS_INACTIVE', () => getPublicRevision(s, h1, at));
    for (const invalid of [
      [],
      ['part-1'],
      ['part-1', 'part-1'],
      ['part-1', 'elsewhere'],
    ])
      rejectUnchanged(s, 'CONFLICT', () =>
        issueAccess(s, r.id, h1, invalid, manager, at),
      );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      issueAccess(s, r.id, 'plaintext-not-a-hash', parts, manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, r.id, h1, parts, manager, expires),
    );
    issueAccess(s, r.id, h1, [...parts].reverse(), manager, at);
    expect(s.accesses[0]).toMatchObject({ tokenHash: h1, partIds: parts });
    expect(JSON.stringify(s)).not.toContain('TEST-ONLY-original');
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, r.id, h2, parts, manager, at),
    );
    const publicText = JSON.stringify(getPublicRevision(s, h1, at));
    for (const field of [
      'internal',
      'PRIVATE_SOURCE_SENTINEL',
      'cost',
      'calc-seller-a',
      'inquiry-one',
      'tokenHash',
      h1,
      'version-a',
    ])
      expect(publicText).not.toContain(field);
  });
  it('previous access stays valid through successor drafting, approval and full issuance until explicit replacement', () => {
    const ctx = issued(),
      next = successor(ctx);
    const { s, r } = ctx;
    expect(getPublicRevision(s, h1, at).revisionId).toBe(r.id);
    rejectUnchanged(s, 'CONFLICT', () =>
      replaceRevision(s, next.id, r.id, manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, next.id, h2, ['part-2'], manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, next.id, h1, parts, manager, at),
    );
    expect(getPublicRevision(s, h1, at).revisionId).toBe(r.id);
    expect(s.replacements).toHaveLength(0);
    issueAccess(s, next.id, h2, parts, manager, at);
    for (const [hash, rev] of [
      [h1, r],
      [h2, next],
    ] as const)
      expect(getPublicRevision(s, hash, at).revisionId).toBe(rev.id);
    rejectUnchanged(s, 'CONFLICT', () =>
      replaceRevision(s, r.id, next.id, manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      replaceRevision(s, next.id, next.id, manager, at),
    );
    const change = replaceRevision(s, next.id, r.id, manager, at);
    expect(change).toMatchObject({
      previousRevisionId: r.id,
      nextRevisionId: next.id,
    });
    change.actorId = 'alias';
    const after = structuredClone(s);
    replaceRevision(s, next.id, r.id, manager, at);
    expect(s).toEqual(after);
    rejectUnchanged(s, 'ACCESS_INACTIVE', () => getPublicRevision(s, h1, at));
    expect(getPublicRevision(s, h2, at).revisionId).toBe(next.id);
    expect(s.revisions.map((x) => x.id)).toEqual([r.id, next.id]);
    rejectUnchanged(s, 'CONFLICT', () => successor(ctx));
    rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
      recordFeedback(s, h1, { eventId: 'late', kind: 'INTEREST' }, at),
    );
  });
  it('revoked or expired successors cannot supersede a usable original', () => {
    for (const mode of ['revoked', 'expired']) {
      const ctx = issued(),
        { s, r } = ctx;
      const next = successor(ctx);
      issueAccess(s, next.id, h2, parts, manager, at);
      if (mode === 'revoked') revokeAccess(s, next.id, manager, at);
      rejectUnchanged(s, 'CONFLICT', () =>
        replaceRevision(
          s,
          next.id,
          r.id,
          manager,
          mode === 'revoked' ? at : next.snapshot.expiresAt,
        ),
      );
      expect(s.replacements).toHaveLength(0);
      expect(getPublicRevision(s, h1, at).revisionId).toBe(r.id);
    }
  });
  it('at the expiry instant all new public actions stop; earlier exact feedback replays as receipt only', () => {
    const { s, r } = issued();
    const last = '2028-03-01T04:29:59.999Z';
    expect(getPublicRevision(s, h1, last).revisionId).toBe(r.id);
    const event = {
      eventId: 'client-1',
      kind: 'INTEREST' as const,
      message: 'Учебный интерес',
    };
    const receipt = recordFeedback(s, h1, event, last);
    expect(receipt).toEqual({
      eventId: 'client-1',
      kind: 'INTEREST',
      at: last,
    });
    const saved = structuredClone(s);
    expect(recordFeedback(s, h1, event, expires)).toEqual(receipt);
    expect(s).toEqual(saved);
    rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
      getPublicRevision(s, h1, '2028-03-01T14:30:00+10:00'),
    );
    rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
      recordFeedback(
        s,
        h1,
        { eventId: 'client-2', kind: 'REVISION_REQUESTED' },
        expires,
      ),
    );
    expect(s.feedback).toHaveLength(1);
    expect(s.revisions).toHaveLength(1);
    expect(Object.keys(s)).not.toContain('orders');
  });
  it('exact-event replay does not duplicate receipts, unrelated quote/event IDs do not disclose prior feedback', () => {
    const ctx = issued(),
      { s } = ctx,
      next = successor(ctx);
    issueAccess(s, next.id, h2, parts, manager, at);
    const revisionRequest = {
      eventId: 'shared-uuid',
      kind: 'REVISION_REQUESTED' as const,
      message: 'Изменить конфигурацию',
    };
    const receipt = recordFeedback(s, h1, revisionRequest, at),
      original = structuredClone(s);
    expect(recordFeedback(s, h1, revisionRequest, at)).toEqual(receipt);
    expect(s).toEqual(original);
    rejectUnchanged(s, 'CONFLICT', () =>
      recordFeedback(
        s,
        h1,
        { ...revisionRequest, message: 'Исправить другую строку' },
        at,
      ),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      recordFeedback(s, h1, { ...revisionRequest, kind: 'INTEREST' }, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      recordFeedback(
        s,
        h1,
        { ...revisionRequest, eventId: 'x', message: 'a'.repeat(2049) },
        at,
      ),
    );
    expect(
      recordFeedback(s, h2, { eventId: 'shared-uuid', kind: 'INTEREST' }, at),
    ).toMatchObject({ eventId: 'shared-uuid', kind: 'INTEREST' });
    expect(s.feedback.map((x) => x.revisionId)).toEqual([ctx.r.id, next.id]);
    rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
      recordFeedback(s, capability('never-issued'), revisionRequest, at),
    );
  });
  it('revocation is terminal and does not erase the staff snapshot/history', () => {
    const { s, r } = issued();
    const saved = structuredClone(s.revisions);
    expect(revokeAccess(s, r.id, manager, at)).toBe(1);
    expect(revokeAccess(s, r.id, manager, at)).toBe(0);
    expect(s.revisions).toEqual(saved);
    for (const wrong of [h1, 'not-a-hash', capability('never-issued')]) {
      rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
        getPublicRevision(s, wrong, at),
      );
      rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
        recordFeedback(
          s,
          wrong,
          { kind: 'REVISION_REQUESTED', eventId: 'new' },
          at,
        ),
      );
    }
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, r.id, h2, parts, manager, at),
    );
  });
});

describe('linear order for handover under repeated manager commands', () => {
  it('only one live sibling can be issued; losing draft never silently replaces the active one', () => {
    const ctx = issued(),
      { s, r } = ctx,
      a = successor(ctx),
      b = successor(ctx);
    const hb = capability('sibling-b');
    issueAccess(s, a.id, h2, parts, manager, at);
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, b.id, hb, parts, manager, at),
    );
    revokeAccess(s, a.id, manager, at);
    issueAccess(s, b.id, hb, parts, manager, at);
    expect(getPublicRevision(s, h1, at).revisionId).toBe(r.id);
    replaceRevision(s, b.id, r.id, manager, at);
    rejectUnchanged(s, 'CONFLICT', () =>
      replaceRevision(s, a.id, r.id, manager, at),
    );
    rejectUnchanged(s, 'ACCESS_INACTIVE', () => getPublicRevision(s, h1, at));
    expect(getPublicRevision(s, hb, at).revisionId).toBe(b.id);
  });
  it('a third revision cannot strand the original by replacing a still-pending second revision', () => {
    const ctx = issued(),
      { s, r, f } = ctx,
      next = successor(ctx),
      thirdDraft = createDraft(
        s,
        f,
        input({ predecessorRevisionId: next.id }),
        manager,
        at,
      );
    const third = approveDraft(s, thirdDraft.id, 1, manager, at),
      h3 = capability('third');
    issueAccess(s, next.id, h2, parts, manager, at);
    rejectUnchanged(s, 'CONFLICT', () =>
      issueAccess(s, third.id, h3, parts, manager, at),
    );
    rejectUnchanged(s, 'CONFLICT', () =>
      replaceRevision(s, third.id, next.id, manager, at),
    );
    replaceRevision(s, next.id, r.id, manager, at);
    issueAccess(s, third.id, h3, parts, manager, at);
    replaceRevision(s, third.id, next.id, manager, at);
    for (const h of [h1, h2])
      rejectUnchanged(s, 'ACCESS_INACTIVE', () => getPublicRevision(s, h, at));
    expect(getPublicRevision(s, h3, at).revisionId).toBe(third.id);
    expect(s.replacements.map((x) => x.nextRevisionId)).toEqual([
      next.id,
      third.id,
    ]);
  });
  it('unknown and expired links return the same response for invalid, non-replay feedback', () => {
    const { s } = issued();
    for (const h of [h1, capability('never-provisioned')])
      rejectUnchanged(s, 'ACCESS_INACTIVE', () =>
        recordFeedback(
          s,
          h,
          { kind: 'INTEREST', eventId: 'not an id' },
          expires,
        ),
      );
  });
});

it('staff, recipient feedback and part identifiers share the public HTTP alphabet and 96-character bound', () => {
  const { s, f, r } = issued();
  for (const invalid of ['p.ext', 'p:ext', 'p ext', 'p'.repeat(97)]) {
    const proposed = input();
    proposed.parts[0]!.id = invalid;
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      createDraft(s, f, proposed, manager, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      issueAccess(s, r.id, h2, [invalid, 'part-2'], manager, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      recordFeedback(s, h1, { eventId: invalid, kind: 'INTEREST' }, at),
    );
    rejectUnchanged(s, 'INVALID_INPUT', () =>
      revokeAccess(s, invalid, manager, at),
    );
  }
  expect(
    recordFeedback(s, h1, { eventId: 'a'.repeat(96), kind: 'INTEREST' }, at)
      .eventId,
  ).toHaveLength(96);
});

describe('immutable revision integrity', () => {
  it('fails closed on a changed public total or private snapshot', () => {
    for (const change of ['projection', 'snapshot'] as const) {
      const { s, r } = issued();
      const stored = s.revisions.find((entry) => entry.id === r.id)!;
      if (change === 'projection') stored.publicQuote.totals.totalMinor = '0';
      else stored.snapshot.terms = 'changed after approval';
      rejectUnchanged(s, 'ACCESS_INACTIVE', () => getPublicRevision(s, h1, at));
      rejectUnchanged(s, 'CONFLICT', () => revokeAccess(s, r.id, manager, at));
    }
  });
});

describe('access evidence integrity', () => {
  it('does not expose a partial restored issuance or revive a revoked link', () => {
    const partial = issued();
    partial.s.accesses[0]!.partIds.pop();
    rejectUnchanged(partial.s, 'ACCESS_INACTIVE', () =>
      getPublicRevision(partial.s, h1, at),
    );
    const revoked = issued();
    revokeAccess(revoked.s, revoked.r.id, manager, at);
    revoked.s.accesses[0]!.revokedAt = null;
    rejectUnchanged(revoked.s, 'ACCESS_INACTIVE', () =>
      getPublicRevision(revoked.s, h1, at),
    );
  });
});
