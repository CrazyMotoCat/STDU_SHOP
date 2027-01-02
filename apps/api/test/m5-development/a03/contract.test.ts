import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  parseCreate,
  parseMargin,
  parseMarginException,
  parseSuccessor,
  marginQuery,
  type MarginDecision,
} from './dto.js';
import { adoptMargin, type MarginCandidate } from './fixture-authority.js';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const before = '2027-01-01T00:00:00.000000Z',
  at = '2027-01-02T03:04:05.123456Z',
  until = '2027-01-03T00:00:00.000000Z';
const w = { evidenceRef: id(1), confirmedBy: id(2), confirmedAt: before };
const dates = { validFrom: before, validUntil: until };
const fraction = { numerator: '1', denominator: '3' };
const line = { scopeKind: 'LINE', scopeRef: id(10) } as const;
const whole = { scopeKind: 'WHOLE', scopeRef: id(11) } as const;
const required = [
  { ...whole, salesLineRefs: [id(10), id(12)] },
  { ...line, salesLineRefs: [id(10)] },
];
const candidate: MarginCandidate = {
  scopeSetVersionRef: id(3),
  scopeSet: {
    scopeSetVersionRef: id(3),
    technicalBasisRef: id(4),
    sellerRef: id(5),
    profileVersionRef: id(6),
    costBasisPolicyVersionRef: id(7),
    currency: 'DST',
    requiredScopes: required,
    ...dates,
    ...w,
  },
  policies: required.map((s, i) => ({
    scopeKind: s.scopeKind,
    scopeRef: s.scopeRef,
    policyVersionRef: id(20 + i),
    scopeSetVersionRef: id(3),
    minimumMarginFraction: fraction,
    ...dates,
    ...w,
  })),
};
const choose = (): Extract<MarginDecision, { kind: 'SELECT_POLICY_SET' }> => ({
  kind: 'SELECT_POLICY_SET',
  scopeSetVersionRef: id(3),
  reason: 'Synthetic scope set',
  bindings: [...candidate.policies].reverse().map((p) => ({
    scopeKind: p.scopeKind,
    scopeRef: p.scopeRef,
    policyVersionRef: p.policyVersionRef,
    evidenceRef: p.evidenceRef,
    reason: 'Explicit policy selection',
  })),
});
const unknown = { kind: 'UNKNOWN', reason: 'NOT_SELECTED' };
const create = {
  inquiryId: id(40),
  technicalBasisVersionRef: id(4),
  sellerFinancialProfileVersionRef: id(6),
  calculationCurrency: 'DST',
  costBasisPolicyVersionRef: id(7),
  compositionDecision: unknown,
  salesDecision: unknown,
};
const request = {
  calculationVersionRef: id(41),
  checkRef: id(42),
  policyVersionRef: id(20),
  outcome: 'APPROVE',
  reason: 'Separately authorized synthetic decision',
};
describe('A03 independent policy scope and exact decision boundary', () => {
  it('requires explicit UNKNOWN initial, allows only predecessor exact replay framing', () => {
    expect(parseCreate({ ...create, marginDecision: unknown }).legacy).toBe(
      false,
    );
    expect(parseCreate(create).legacy).toBe(true);
    expect(() =>
      parseCreate({ ...create, marginDecision: choose() }),
    ).toThrow();
    expect(() =>
      parseCreate({
        ...create,
        marginDecision: { ...unknown, threshold: '0' },
      }),
    ).toThrow();
    expect(() =>
      parseSuccessor({
        parentDraftVersionRef: id(43),
        costBasisPolicyVersionRef: id(7),
        procurementDecisions: [
          { kind: 'UNKNOWN', occurrenceRef: id(10), reason: 'NOT_SELECTED' },
        ],
        compositionDecision: unknown,
        salesDecision: unknown,
        marginDecision: choose(),
      }),
    ).toThrow();
  });
  it('normalizes complete command keys but preserves independent scope order and original facts', () => {
    const p = parseMargin(choose());
    expect(p.kind).toBe('SELECT_POLICY_SET');
    if (p.kind !== 'SELECT_POLICY_SET') throw new Error('test fixture');
    expect(p.bindings.map((b) => b.scopeKind)).toEqual(['LINE', 'WHOLE']);
    const c = adoptMargin(candidate, p, id(30), id(31), at);
    expect(c.kind).toBe('SELECTED');
    if (c.kind !== 'SELECTED') throw new Error('test fixture');
    expect(c.scopeSet).toEqual(candidate.scopeSet);
    expect(c.policies).toEqual(candidate.policies);
    expect(c.bindings.map((b) => b.scopeKind)).toEqual(['WHOLE', 'LINE']);
    expect(
      c.bindings.map((b) => [b.draftVersionRef, b.confirmedBy, b.confirmedAt]),
    ).toEqual([
      [id(30), id(31), at],
      [id(30), id(31), at],
    ]);
    expect(new Set(c.bindings.map((b) => b.receiptRef)).size).toBe(2);
    const second = adoptMargin(candidate, p, id(32), id(33), at);
    expect(second).not.toEqual(c);
    expect(() =>
      adoptMargin(
        candidate,
        { ...p, bindings: p.bindings.slice(1) },
        id(30),
        id(31),
        at,
      ),
    ).toThrow();
    expect(() =>
      adoptMargin(
        candidate,
        {
          ...p,
          bindings: p.bindings.map((b) => ({ ...b, evidenceRef: id(99) })),
        },
        id(30),
        id(31),
        at,
      ),
    ).toThrow();
    expect(() =>
      parseMargin({ ...p, bindings: [p.bindings[0], p.bindings[0]] }),
    ).toThrow();
    expect(() =>
      parseMargin({
        ...p,
        bindings: p.bindings.map((b) => ({
          ...b,
          minimumMarginFraction: fraction,
        })),
      }),
    ).toThrow();
  });
  it('accepts only explicit financial intent, not supplied check digest/actor/time or cross-path command', () => {
    expect(parseMarginException(request, id(42))).toEqual(request);
    expect(
      parseMarginException({ ...request, outcome: 'REJECT' }, id(42)).outcome,
    ).toBe('REJECT');
    for (const body of [
      { ...request, outcome: 'PASS' },
      { ...request, reason: ' ' },
      { ...request, checkDigest: 'a'.repeat(64) },
      { ...request, decidedBy: id(1) },
      { ...request, decidedAt: at },
    ])
      expect(() => parseMarginException(body, id(42))).toThrow();
    expect(() => parseMarginException(request, id(49))).toThrow();
    const q = {
      costBasisPolicyVersionRef: id(7),
      compositionPlanVersionRef: id(8),
      pricingPlanVersionRef: id(9),
    };
    expect(marginQuery(q)).toEqual(q);
    expect(() => marginQuery({ ...q, sellerRef: id(5) })).toThrow();
  });
});
describe('A03 exact approved contract manifest', () => {
  it('pins unchanged owner approval and all new declared contracts', () => {
    const dir = resolve(__dirname, '../../../../../docs/contracts/proposals');
    const b = (name: string) => readFileSync(resolve(dir, name));
    const h = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    const man = JSON.parse(
      b('R1-014B-M5-A03-isolated-manifest.json').toString('utf8'),
    ) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArchiveSha256: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    const archive = b('R1-014B-015-016-working-data-api-rbac-draft1.md.gz');
    expect(h(archive)).toBe(man.ownerApprovedDraftArchiveSha256);
    const original = gunzipSync(archive);
    expect(original.length).toBe(101023);
    expect(h(original)).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    expect(h(original)).toBe(man.ownerApprovedDraftSha256);
    expect(h(b('../R1-014B-015-016-AC-development-approval.md'))).toBe(
      man.ownerApprovalRecordSha256,
    );
    expect(Object.keys(man.contractSha256).sort()).toEqual([
      'R1-014B-M5-A03-isolated-data-model.md',
      'R1-014B-M5-A03-isolated-policy.json',
      'R1-014B-M5-A03-isolated.openapi.json',
    ]);
    for (const [name, sha] of Object.entries(man.contractSha256))
      expect(h(b(name))).toBe(sha);
  });
  it('couples assessment and overlay state to satisfied and applicable refs', () => {
    const dir = resolve(__dirname, '../../../../../docs/contracts/proposals');
    const spec = JSON.parse(
      readFileSync(
        resolve(dir, 'R1-014B-M5-A03-isolated.openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<
          string,
          {
            allOf: Array<{
              if: { properties: Record<string, { const: string }> };
              then: { properties: Record<string, unknown> };
            }>;
          }
        >;
      };
    };
    const schemas = spec.components.schemas;
    for (const state of ['SUPERSEDED', 'RECALCULATE_REQUIRED']) {
      const rule = schemas.MarginCurrentness?.allOf.find(
        (r) => r.if.properties.state?.const === state,
      );
      expect(rule?.then.properties).toEqual({
        marginControlSatisfied: { const: false },
        applicableDecisionRefs: { maxItems: 0 },
      });
    }
    const pass = schemas.MarginAssessment?.allOf.find(
      (r) => r.if.properties.state?.const === 'MARGIN_CONTROL_SATISFIED',
    );
    expect(pass?.then.properties).toEqual({
      marginControlSatisfied: { const: true },
      issues: { maxItems: 0 },
    });
    expect(
      schemas.MarginCheck?.allOf.find(
        (r) => r.if.properties.state?.const === 'UNDEFINED',
      )?.then.properties.actualMargin,
    ).toEqual({ type: 'null' });
  });
  it('pins initial assessment state against the actual sales completion and selected policies', () => {
    const dir = resolve(__dirname, '../../../../../docs/contracts/proposals');
    const spec = JSON.parse(
      readFileSync(
        resolve(dir, 'R1-014B-M5-A03-isolated.openapi.json'),
        'utf8',
      ),
    ) as {
      components: { schemas: Record<string, { allOf: unknown[] }> };
    };
    const a = spec.components.schemas.MarginInitialResult?.allOf;
    expect(a).toContainEqual({
      if: {
        properties: {
          salesResult: { properties: { state: { const: 'INCOMPLETE' } } },
        },
      },
      then: {
        properties: {
          checks: { maxItems: 0 },
          assessment: {
            properties: {
              state: { const: 'INCOMPLETE' },
              marginControlSatisfied: { const: false },
            },
          },
        },
      },
    });
    expect(a).toContainEqual({
      if: {
        properties: {
          salesResult: { properties: { state: { const: 'CALCULATED' } } },
          policySelection: { properties: { kind: { const: 'UNKNOWN' } } },
        },
      },
      then: {
        properties: {
          assessment: {
            properties: {
              state: { const: 'MARGIN_POLICY_UNRESOLVED' },
              marginControlSatisfied: { const: false },
            },
          },
        },
      },
    });
    expect(a).toContainEqual({
      if: {
        properties: {
          assessment: {
            properties: { marginControlSatisfied: { const: true } },
          },
        },
      },
      then: {
        properties: {
          salesResult: { properties: { state: { const: 'CALCULATED' } } },
          policySelection: { properties: { kind: { const: 'SELECTED' } } },
          checks: {
            minItems: 1,
            items: { properties: { state: { const: 'PASS' } } },
          },
        },
      },
    });
  });
});
