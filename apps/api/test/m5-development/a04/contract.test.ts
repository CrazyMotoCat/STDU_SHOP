import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  parseCreate,
  parseSuccessor,
  parseNewRevision,
  parseApproval,
  digest,
  stamp,
} from './dto.js';
import {
  assertStoredTextBudget,
  STORED_PAIR_MAX,
} from './fixture-authority.js';
import { checkedProjection } from './safe-projection.js';
import type { A04QuoteProjection } from './quote-projection.js';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2027-01-02T03:04:05.123456Z';
const common = {
  costingId: id(1),
  calculationVersionRef: id(2),
  costingVersion: 12,
  assessmentVersionRef: id(3),
  technicalWitnessVersionRef: id(4),
  sellerQuoteProfileVersionRef: id(5),
  displayWitnessVersionRef: id(6),
  terms: { versionRef: id(7), evidenceRef: id(8) },
  presentation: 'MIXED',
  detailSectionRefs: [id(9)],
  parts: [{ sectionRefs: [id(9)] }, { sectionRefs: [id(10)] }],
  expiresAt: at,
  reason: 'Explicit test choice',
};
const money = {
  baseMinor: '100',
  componentMinor: '25',
  totalMinor: '125',
  base: '1.00',
  component: '0.25',
  total: '1.25',
};
const total = {
  baseMinor: '200',
  componentMinor: '50',
  totalMinor: '250',
  base: '2.00',
  component: '0.50',
  total: '2.50',
};
const safe = (): A04QuoteProjection => ({
  kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1',
  quoteRef: id(20),
  revisionNo: null,
  seller: {
    name: 'TEST_ONLY Alpha',
    legalLabel: 'TEST_ONLY Legal',
    bankLabel: 'TEST_ONLY Bank',
    componentLabel: 'TEST_ONLY Component',
  },
  expiresAt: at,
  currency: 'DST',
  scale: 2,
  presentation: 'MIXED',
  publicTerms: 'TEST_ONLY Terms',
  parts: [
    { ref: id(21), sectionRefs: [id(22)], money },
    { ref: id(23), sectionRefs: [id(24)], money },
  ],
  sections: [
    {
      ref: id(22),
      title: 'TEST_ONLY Section A',
      money,
      mode: 'DETAIL',
      lines: [
        {
          ref: id(25),
          title: 'TEST_ONLY Line A',
          quantity: '2.125',
          unit: 'TEST_ONLY Pieces',
          money,
        },
      ],
    },
    { ref: id(24), title: 'TEST_ONLY Section B', money, mode: 'SUMMARY' },
  ],
  totals: total,
});
const check = (x: unknown) => checkedProjection(x, digest(x));
describe('A04-Q closed synthetic command authority', () => {
  it('permits explicit ordered quote intent only and exact linked revision', () => {
    const c = { ...common, inquiryId: id(11) };
    expect(parseCreate(c)).toEqual(c);
    const successor = { ...common, parentDraftVersionRef: id(12) };
    expect(parseSuccessor(successor)).toEqual(successor);
    const next = { ...successor, predecessorRevisionRef: id(13) };
    expect(parseNewRevision(next)).toEqual(next);
    expect(parseApproval({ draftVersionRef: id(12) })).toEqual({
      draftVersionRef: id(12),
    });
    for (const x of [
      { ...c, ready: true },
      { ...c, actorId: id(15) },
      { ...c, amount: '1' },
      { ...c, displayRefs: [] },
      { ...c, terms: { ...c.terms, publicTerms: 'TEST_ONLY Nope' } },
    ])
      expect(() => parseCreate(x)).toThrow();
    expect(() => parseNewRevision(successor)).toThrow();
    expect(() =>
      parseApproval({ draftVersionRef: id(12), approvedBy: id(15) }),
    ).toThrow();
  });
  it('requires exact native time format and non-overlapping explicit detail partition', () => {
    expect(stamp(at)).toBe(at);
    for (const bad of [
      '2027-02-29T00:00:00.000000Z',
      '2027-01-01T00:00:00.000Z',
      '0000-01-01T00:00:00.000000Z',
      at + '\n',
    ])
      expect(() => stamp(bad)).toThrow();
    const c = { ...common, inquiryId: id(11) };
    for (const bad of [
      { ...c, parts: [{ sectionRefs: [id(9)] }, { sectionRefs: [id(9)] }] },
      { ...c, detailSectionRefs: [id(99)] },
      { ...c, detailSectionRefs: [] },
      { ...c, detailSectionRefs: [id(9), id(10)] },
      { ...c, presentation: 'LINE' },
      { ...c, costingVersion: 0 },
    ])
      expect(() => parseCreate(bad)).toThrow();
    expect(
      parseCreate({ ...c, presentation: 'SUMMARY', detailSectionRefs: [] })
        .presentation,
    ).toBe('SUMMARY');
  });
});
describe('A04-Q independent closed stored projection guard', () => {
  it('preserves exact detached mixed and approved projections, no summary line property', () => {
    const s = safe(),
      r = check(s);
    expect(r).toEqual(s);
    expect(r).not.toBe(s);
    expect(Object.hasOwn(r.sections[1]!, 'lines')).toBe(false);
    const approved = { ...s, revisionNo: 1 };
    expect(checkedProjection(approved, digest(approved), 1)).toEqual(approved);
    expect(() => checkedProjection(approved, digest(approved), null)).toThrow();
    expect(() => checkedProjection(approved, 'a'.repeat(64))).toThrow();
  });
  it('fails closed even with matching digest on unknown or private fields at every nesting', () => {
    const s = safe(),
      detail = s.sections[0]!,
      summary = s.sections[1]!,
      part = s.parts[0]!;
    if (detail.mode !== 'DETAIL' || summary.mode !== 'SUMMARY')
      throw Error('fixture');
    const bad = [
      { ...s, purchaseCost: '0.25' },
      { ...s, actorId: id(99) },
      { ...s, seller: { ...s.seller, legalIdentityVersionRef: id(99) } },
      { ...s, parts: [{ ...part, costingRef: id(99) }, s.parts[1]] },
      { ...s, sections: [detail, { ...summary, lines: detail.lines }] },
      {
        ...s,
        sections: [
          { ...detail, lines: [{ ...detail.lines[0], margin: '3/4' }] },
          summary,
        ],
      },
      {
        ...s,
        sections: [{ ...detail, money: { ...money, cost: '1' } }, summary],
      },
      { ...s, publicTerms: 'private note@example.com' },
      { ...s, presentation: 'SUMMARY' },
    ];
    for (const x of bad) expect(() => check(x)).toThrow();
  });
  it('bounds the combined persisted input and projection envelope, including metadata reserve', () => {
    expect(STORED_PAIR_MAX).toBe(8n * 1024n * 1024n - 4096n);
    expect(() => assertStoredTextBudget(STORED_PAIR_MAX)).not.toThrow();
    expect(() => assertStoredTextBudget(STORED_PAIR_MAX, true)).not.toThrow();
    expect(() => assertStoredTextBudget(STORED_PAIR_MAX + 1n)).toThrow();
    expect(() => assertStoredTextBudget(STORED_PAIR_MAX + 1n, true)).toThrow();
    expect(() => assertStoredTextBudget(0n)).toThrow();
  });
  it('rejects duplicate display refs, wrong exact amounts/precision and false aggregate', () => {
    const s = safe();
    for (const x of [
      { ...s, quoteRef: s.parts[0]!.ref },
      {
        ...s,
        parts: [
          {
            ...s.parts[0]!,
            sectionRefs: [s.sections[0]!.ref, s.sections[1]!.ref],
          },
          s.parts[1],
        ],
      },
      { ...s, totals: money },
      { ...s, totals: { ...total, total: '2.51' } },
      { ...s, totals: { ...total, totalMinor: '251' } },
      { ...s, scale: 3 },
    ])
      expect(() => check(x)).toThrow();
  });
});
describe('A04-Q reviewed exact interface manifest', () => {
  it('pins unchanged explicit owner approval and all new declared interfaces', () => {
    const dir = resolve(__dirname, '../../../../../docs/contracts/proposals'),
      b = (n: string) => readFileSync(resolve(dir, n)),
      h = (v: Buffer) => createHash('sha256').update(v).digest('hex');
    const m = JSON.parse(
      b('R1-014B-M5-A04-Q-isolated-manifest.json').toString('utf8'),
    ) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArchiveSha256: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    const archive = b('R1-014B-015-016-working-data-api-rbac-draft1.md.gz');
    expect(h(archive)).toBe(m.ownerApprovedDraftArchiveSha256);
    const original = gunzipSync(archive);
    expect(original.length).toBe(101023);
    expect(h(original)).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    expect(h(original)).toBe(m.ownerApprovedDraftSha256);
    expect(h(b('../R1-014B-015-016-AC-development-approval.md'))).toBe(
      m.ownerApprovalRecordSha256,
    );
    expect(Object.keys(m.contractSha256).sort()).toEqual([
      'R1-014B-M5-A04-Q-isolated-data-model.md',
      'R1-014B-M5-A04-Q-isolated-policy.json',
      'R1-014B-M5-A04-Q-isolated.openapi.json',
    ]);
    for (const [name, sha] of Object.entries(m.contractSha256))
      expect(h(b(name))).toBe(sha);
  });
  it('only declares quote staff routes and closed summary shape without lines', () => {
    const dir = resolve(__dirname, '../../../../../docs/contracts/proposals');
    const spec = JSON.parse(
      readFileSync(
        resolve(dir, 'R1-014B-M5-A04-Q-isolated.openapi.json'),
        'utf8',
      ),
    ) as {
      paths: Record<string, unknown>;
      components: {
        schemas: Record<
          string,
          { additionalProperties: boolean; properties: Record<string, unknown> }
        >;
      };
    };
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/v1/staff/quotes',
      '/v1/staff/quotes/{id}',
      '/v1/staff/quotes/{id}/approve',
      '/v1/staff/quotes/{id}/draft-versions',
      '/v1/staff/quotes/{id}/new-revision',
      '/v1/staff/quotes/{id}/revisions/{revisionId}',
    ]);
    const summary = spec.components.schemas.SafeSummarySection;
    expect(summary?.additionalProperties).toBe(false);
    expect(Object.hasOwn(summary!.properties, 'lines')).toBe(false);
  });
});
