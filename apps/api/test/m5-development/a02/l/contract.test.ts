import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  parseCreate,
  parseSuccessor,
  parseSales,
  pricingQuery,
  digest,
  type SalesDecision,
} from './dto.js';
import { adoptPricing, type PlanSnapshot } from './fixture-authority.js';
import {
  assertCandidateBudget,
  assertCandidateResponseBudget,
} from '../c/fixture-authority.js';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const before = '2027-01-01T00:00:00.000000Z',
  at = '2027-01-02T03:04:05.123456Z',
  until = '2027-01-03T00:00:00.000000Z';
const one = { numerator: '1', denominator: '1' };
const dates = { validFrom: before, validUntil: until };
const unknown = { kind: 'UNKNOWN', reason: 'NOT_SELECTED' } as const;
const create = {
  inquiryId: id(1),
  technicalBasisVersionRef: id(2),
  sellerFinancialProfileVersionRef: id(3),
  calculationCurrency: 'DST',
  costBasisPolicyVersionRef: id(4),
};
const composition = { kind: 'UNKNOWN', reason: 'NOT_SELECTED' };
function sealed(): PlanSnapshot {
  const profile = {
    kind: 'CONFIRMED',
    sellerRef: id(5),
    profileVersionRef: id(3),
    calculationCurrency: 'DST',
    moneyScale: 2,
    roundingMode: 'HALF_EVEN',
    taxTreatmentPolicyVersionRef: id(6),
    costBasisPolicyVersionRef: id(4),
    configurationEvidenceRef: id(7),
    ...dates,
  } as const;
  const dimension = {
    kind: 'EXPLICIT_NOT_APPLICABLE',
    reason: 'Synthetic dimension',
    evidenceRef: id(8),
  } as const;
  const contexts = [
    {
      salesLineRef: id(9),
      saleQuantity: '2.125',
      saleUnit: 'PCS',
      segment: dimension,
      category: dimension,
      brand: dimension,
    },
  ];
  const ruleScope = {
    sellerRef: profile.sellerRef,
    profileVersionRef: profile.profileVersionRef,
    ...dates,
  };
  const fixed = {
    method: 'FIXED',
    amount: '0.025',
    amountMode: 'LINE_TOTAL',
    authoritySide: 'BASE',
    eligibility: 'UNRESTRICTED',
    currency: 'DST',
  } as const;
  return {
    pricingPlanId: id(10),
    compositionPlanId: id(11),
    profileVersionRef: profile.profileVersionRef,
    catalogId: id(12),
    discountPlanId: id(13),
    profile,
    treatmentRules: [
      {
        ...ruleScope,
        versionRef: id(14),
        evidenceRef: id(15),
        taxTreatmentPolicyVersionRef: profile.taxTreatmentPolicyVersionRef,
        kind: 'TAX_ADDED',
        rateFraction: one,
      },
    ],
    priceRules: [
      { ...ruleScope, ...fixed, versionRef: id(16), evidenceRef: id(17) },
      {
        ...ruleScope,
        versionRef: id(18),
        evidenceRef: id(19),
        method: 'MARKUP',
        markupFraction: one,
        eligibility: 'UNRESTRICTED',
        currency: 'DST',
      },
      {
        ...ruleScope,
        ...fixed,
        versionRef: id(20),
        evidenceRef: id(21),
        amountMode: 'PER_SALE_UNIT',
        priceUnit: 'PACK',
      },
    ],
    catalog: {
      ...dates,
      treatmentRuleVersionRefs: [id(14)],
      priceRuleVersionRefs: [id(16), id(18), id(20)],
      digest: digest({
        profileVersionRef: id(3),
        treatmentRuleVersionRefs: [id(14)],
        priceRuleVersionRefs: [id(16), id(18), id(20)],
      }),
    },
    discountPlan: { ...dates, evidenceRef: id(22), stages: [] },
    pricingPlan: {
      ...dates,
      lineContexts: contexts,
      digest: digest({
        profileVersionRef: id(3),
        catalogVersionRef: id(12),
        compositionPlanVersionRef: id(11),
        discountPlanVersionRef: id(13),
        lineContexts: contexts,
      }),
    },
  };
}
const selection = (): Extract<SalesDecision, { kind: 'SELECT_PRICING' }> => ({
  kind: 'SELECT_PRICING',
  pricingPlanVersionRef: id(10),
  catalogVersionRef: id(12),
  profileVersionRef: id(3),
  reason: 'Choose sealed synthetic plan',
  lineDecisions: [
    {
      salesLineRef: id(9),
      treatmentChoice: {
        kind: 'SELECTED',
        treatmentRuleVersionRef: id(14),
        evidenceRef: id(15),
        reason: 'Confirm treatment',
      },
      ruleChoice: {
        kind: 'SELECTED',
        selectedRuleVersionRef: id(16),
        candidateRuleVersionRefs: [id(16), id(18)],
        ruleEvidenceRef: id(17),
        reason: 'Choose exact rule',
      },
    },
  ],
  discountChoice: {
    kind: 'SELECTED',
    discountPlanVersionRef: id(13),
    evidenceRef: id(22),
    reason: 'Confirm no discounts',
  },
});
describe('A02-L closed input and explicit immutable pricing adoption', () => {
  it('starts UNKNOWN; legacy A01/P/C bodies retain exact canonical replay shape', () => {
    const p = { ...create, compositionDecision: composition };
    expect(parseCreate(p)).toEqual({ legacy: true, body: p });
    expect(parseCreate({ ...p, salesDecision: unknown })).toEqual({
      legacy: false,
      body: { ...p, salesDecision: unknown },
    });
    expect(() => parseCreate({ ...p, salesDecision: selection() })).toThrow();
    expect(() =>
      parseCreate({ ...p, salesDecision: unknown, money: '10' }),
    ).toThrow();
    const successor = {
      parentDraftVersionRef: id(23),
      costBasisPolicyVersionRef: id(4),
      procurementDecisions: [
        { occurrenceRef: id(24), kind: 'UNKNOWN', reason: 'Not selected' },
      ],
      compositionDecision: composition,
    };
    expect(parseSuccessor(successor).legacy).toBe(true);
    expect(
      parseSuccessor({ ...successor, salesDecision: unknown }).legacy,
    ).toBe(false);
    expect(() =>
      parseSuccessor({ ...successor, salesDecision: selection() }),
    ).toThrow();
  });
  it('normalizes exact candidates deterministically and rejects forged receipts, money and duplicates', () => {
    const x = selection(),
      line = x.lineDecisions[0]!;
    if (line.ruleChoice.kind !== 'SELECTED') throw Error('fixture');
    const reverse = {
      ...x,
      lineDecisions: [
        {
          ...line,
          ruleChoice: {
            ...line.ruleChoice,
            candidateRuleVersionRefs: [
              ...line.ruleChoice.candidateRuleVersionRefs,
            ].reverse(),
          },
        },
      ],
    };
    expect(parseSales(reverse)).toEqual(x);
    expect(() => parseSales({ ...x, actorId: id(33) })).toThrow();
    expect(() =>
      parseSales({
        ...x,
        lineDecisions: [
          {
            ...line,
            ruleChoice: { ...line.ruleChoice, choiceVersionRef: id(33) },
          },
        ],
      }),
    ).toThrow();
    expect(() => parseSales({ ...x, lineDecisions: [line, line] })).toThrow();
    expect(() =>
      parseSales({
        ...x,
        lineDecisions: [
          {
            ...line,
            ruleChoice: {
              ...line.ruleChoice,
              candidateRuleVersionRefs: [id(16), id(16)],
            },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      parseSales({ kind: 'UNKNOWN', reason: 'Bad\u0000' }),
    ).toThrow();
    expect(
      pricingQuery({
        costBasisPolicyVersionRef: id(4),
        compositionPlanVersionRef: id(11),
      }),
    ).toEqual({
      costBasisPolicyVersionRef: id(4),
      compositionPlanVersionRef: id(11),
    });
    expect(() =>
      pricingQuery({
        costBasisPolicyVersionRef: id(4),
        compositionPlanVersionRef: id(11),
        sellerRef: id(5),
      }),
    ).toThrow();
  });
  it('pins real rule/evidence and exact compatible candidate universe, not a chosen subset', () => {
    const plan = sealed(),
      x = selection();
    const a = adoptPricing(plan, x, at),
      b = adoptPricing(plan, x, at);
    const ids = (r: typeof a) => [
      r.planAdoptionRef,
      ...r.lineDecisions.flatMap((l) => [
        l.treatmentChoice.kind === 'SELECTED'
          ? l.treatmentChoice.receiptRef
          : l.treatmentChoice.evidenceRef,
        l.ruleChoice.kind === 'SELECTED'
          ? l.ruleChoice.choiceVersionRef
          : l.ruleChoice.evidenceRef,
      ]),
      r.discountChoice.kind === 'SELECTED'
        ? r.discountChoice.receiptRef
        : r.discountChoice.evidenceRef,
    ];
    expect(new Set([...ids(a), ...ids(b)]).size).toBe(8);
    expect(a.lineDecisions[0]?.ruleChoice).toMatchObject(
      x.lineDecisions[0]!.ruleChoice,
    );
    const line = x.lineDecisions[0]!;
    if (
      line.ruleChoice.kind !== 'SELECTED' ||
      line.treatmentChoice.kind !== 'SELECTED'
    )
      throw Error('fixture');
    const chosenRule = line.ruleChoice,
      chosenTreatment = line.treatmentChoice;
    for (const candidateRuleVersionRefs of [
      [id(16)],
      [id(16), id(18), id(20)],
    ]) {
      expect(() =>
        adoptPricing(
          plan,
          {
            ...x,
            lineDecisions: [
              {
                ...line,
                ruleChoice: { ...chosenRule, candidateRuleVersionRefs },
              },
            ],
          },
          at,
        ),
      ).toThrow();
    }
    expect(() =>
      adoptPricing(
        plan,
        {
          ...x,
          lineDecisions: [
            {
              ...line,
              treatmentChoice: {
                ...chosenTreatment,
                evidenceRef: id(100),
              },
            },
          ],
        },
        at,
      ),
    ).toThrow();
    expect(() =>
      adoptPricing(
        plan,
        {
          ...x,
          discountChoice: {
            kind: 'SELECTED',
            discountPlanVersionRef: id(13),
            evidenceRef: id(100),
            reason: 'Wrong proof',
          },
        },
        at,
      ),
    ).toThrow();
    expect(() => adoptPricing(plan, x, until)).toThrow();
    // An additional previously future rule becoming eligible changes the exact
    // candidate universe. Exact old receipt must fail rather than assume it.
    plan.priceRules.push({
      ...plan.priceRules[1]!,
      versionRef: id(99),
      validFrom: at,
    });
    expect(() => adoptPricing(plan, x, at)).toThrow();
  });
  it('rejects a fixed discount on an incompatible known treatment authority; unknown stays explicit', () => {
    const plan = sealed(),
      x = selection();
    plan.discountPlan.stages.push({
      discountRef: id(50),
      versionRef: id(51),
      ordinal: 1,
      targetSalesLineRefs: [id(9)],
      evidenceRef: id(52),
      method: 'FIXED_ON_RUNNING_AUTHORITY',
      currency: 'DST',
      authoritySide: 'TOTAL',
      totalAmount: one,
      allocations: [{ salesLineRef: id(9), amount: one }],
    });
    expect(() => adoptPricing(plan, x, at)).toThrow();
    const line = x.lineDecisions[0]!;
    const a = adoptPricing(
      plan,
      {
        ...x,
        lineDecisions: [
          {
            salesLineRef: line.salesLineRef,
            treatmentChoice: unknown,
            ruleChoice: unknown,
          },
        ],
      },
      at,
    );
    expect(a.lineDecisions[0]?.treatmentChoice).toMatchObject({
      kind: 'UNKNOWN',
      reason: 'NOT_SELECTED',
    });
    expect(a.lineDecisions[0]?.ruleChoice.kind).toBe('UNKNOWN');
  });
  it('caps candidate estimates and exact response without truncation', () => {
    expect(() => assertCandidateBudget([128, 256])).not.toThrow();
    expect(() =>
      assertCandidateBudget(Array.from({ length: 51 }, () => 1)),
    ).toThrow();
    expect(() => assertCandidateBudget([4194304, 4194304])).toThrow();
    expect(() =>
      assertCandidateResponseBudget({ synthetic: 'x'.repeat(8 * 1024 * 1024) }),
    ).toThrow();
  });
});
describe('A02-L authority and contract exact manifest', () => {
  it('couples treatment authority and complete scope to every complete view in the contract', () => {
    // Pin the reviewed state predicates independently of an OpenAPI client
    // generator. Full Draft 2020-12 positive/negative controls are also run
    // by the independent contract reviewer against the exact artifact.
    const file = resolve(
      __dirname,
      '../../../../../../docs/contracts/proposals/R1-014B-M5-A02-L-isolated.openapi.json',
    );
    const spec = JSON.parse(readFileSync(file, 'utf8')) as {
      components: {
        schemas: {
          SalesLinePricing: {
            allOf: {
              if: { properties: { treatment: { const: string } } };
              then: { properties: { authoritySide?: { const: string } } };
            }[];
          };
          SalesResult: {
            allOf: { then: { properties: Record<string, unknown> } }[];
          };
        };
      };
    };
    const conditions = spec.components.schemas.SalesLinePricing.allOf;
    for (const [treatment, authority] of [
      ['TAX_ADDED', 'BASE'],
      ['TAX_INCLUDED', 'TOTAL'],
      ['EXPLICIT_NOT_CHARGED', 'BASE_AND_TOTAL'],
    ]) {
      const match = conditions.filter(
        (x) =>
          x.if.properties.treatment.const === treatment &&
          x.then.properties.authoritySide,
      );
      expect(match).toHaveLength(1);
      expect(match[0]?.then.properties.authoritySide?.const).toBe(authority);
    }
    const views = spec.components.schemas.SalesResult.allOf[0]?.then.properties;
    for (const key of ['sections', 'quoteGroups', 'projections']) {
      expect(views?.[key]).toEqual({
        items: {
          properties: {
            money: { $ref: '#/components/schemas/SalesMoney' },
            exactCost: { $ref: '#/components/schemas/ExactPair' },
            treatmentBreakdown: { type: 'array', minItems: 1 },
          },
        },
      });
    }
  });
  it('pins the exact owner draft, record, and all new declared interfaces', () => {
    const dir = resolve(
      __dirname,
      '../../../../../../docs/contracts/proposals',
    );
    const b = (name: string) => readFileSync(resolve(dir, name));
    const h = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    const manifest = JSON.parse(
      b('R1-014B-M5-A02-L-isolated-manifest.json').toString('utf8'),
    ) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArchiveSha256: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    const archived = b('R1-014B-015-016-working-data-api-rbac-draft1.md.gz');
    expect(h(archived)).toBe(manifest.ownerApprovedDraftArchiveSha256);
    const original = gunzipSync(archived);
    expect(original.length).toBe(101023);
    expect(h(original)).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    expect(h(original)).toBe(manifest.ownerApprovedDraftSha256);
    expect(h(b('../R1-014B-015-016-AC-development-approval.md'))).toBe(
      manifest.ownerApprovalRecordSha256,
    );
    expect(Object.keys(manifest.contractSha256).sort()).toEqual([
      'R1-014B-M5-A02-L-isolated-data-model.md',
      'R1-014B-M5-A02-L-isolated-policy.json',
      'R1-014B-M5-A02-L-isolated.openapi.json',
    ]);
    for (const [name, sha] of Object.entries(manifest.contractSha256))
      expect(h(b(name))).toBe(sha);
  });
});
