import { describe, expect, it } from 'vitest';
import type {
  A02ChoiceReceipt,
  A02ProcurementInput,
} from '../a02/procurement.js';
import type {
  A02CommercialCoverageInput,
  A02ExplicitCoverage,
  A02SellableContribution,
} from '../a02/commercial-coverage.js';
import type {
  A02SalesPricingInput,
  A02SalesSellerProfile,
  A02SalesTreatment,
  A02SalesPriceRule,
  A02SalesDiscountStage,
  A02SalesLineDecision,
} from '../a02/sales-pricing.js';
import {
  A03_MARGIN_ALGORITHM,
  evaluateA03MarginControl,
  type A03MarginInput,
  type A03MarginResult,
  type A03MarginCheck,
  type A03MarginDecision,
  type A03MarginError,
} from './margin-assessment.js';
const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const p = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
const ROOT = id(1),
  DRAFT = id(2),
  TECH = id(3),
  PROFILE = id(4),
  BASIS = id(5),
  PROC = id(6),
  PRODUCT = id(7),
  PRODUCT_VERSION = id(8),
  BINDING = id(9),
  PURCHASE = id(10),
  ACTOR = id(11),
  A = id(12),
  B = id(13),
  SERVICE = id(14),
  SECTION_A = id(15),
  SECTION_B = id(16),
  GROUP_A = id(17),
  GROUP_B = id(18),
  VIEW = id(19),
  SELLER = id(20),
  TAX = id(21);
const START = '2028-02-29T11:30:01.123456Z',
  AT = '2028-02-29T12:00:00.654321Z',
  END = '2028-03-01T12:00:00.000001Z';
const scope = {
  costingRef: ROOT,
  draftVersionRef: DRAFT,
  technicalBasisRef: TECH,
  sellerFinancialProfileVersionRef: PROFILE,
  costBasisPolicyVersionRef: BASIS,
  currency: 'DST' as const,
};
const unknown = {
  kind: 'UNKNOWN' as const,
  reason: 'Explicitly unavailable fictional basis',
  evidenceRef: id(22),
};
const valid = { validFrom: START, validUntil: END };
const costLink = (n: number) => ({
  costOccurrenceRef: id(100 + n),
  costVersionRef: id(200 + n),
});
const known = (n: number) => ({
  receiptRef: id(300 + n),
  evidenceRef: id(400 + n),
  confirmedBy: ACTOR,
  confirmedAt: AT,
  reason: 'Explicit fictional selection',
});
function procurement(): A02ProcurementInput {
  const receipt: A02ChoiceReceipt = {
    receiptRef: PURCHASE,
    originalDraftVersionRef: DRAFT,
    costingRef: ROOT,
    technicalBasisRef: TECH,
    occurrenceRef: PROC,
    sellerFinancialProfileVersionRef: PROFILE,
    costBasisPolicyVersionRef: BASIS,
    requestedQuantity: '10',
    requestedUnit: 'PCS',
    source: {
      offerRef: id(30),
      offerRevisionRef: id(31),
      supplierRef: id(32),
      supplierVersionRef: id(33),
      effectiveMatchRef: id(34),
      monetaryBasisRevisionRef: id(31),
      productRef: PRODUCT,
      productVersionRef: PRODUCT_VERSION,
      quotedAmount: '30',
      currency: 'SRC',
      priceUnit: 'PACK',
      sourceObservedAt: START,
      recordedAt: AT,
      expiresAt: END,
      cutoffAt: END,
    },
    unitConfirmation: {
      kind: 'EXPLICIT_CONVERSION',
      receiptRef: id(35),
      evidenceRef: id(40),
      requestedUnit: 'PCS',
      priceUnit: 'PACK',
      priceUnitsPerRequestedUnit: p('1', '4'),
    },
    billingConfirmation: {
      kind: 'MINIMUM_AND_MULTIPLE',
      receiptRef: id(36),
      evidenceRef: id(41),
      minimumPriceUnits: '0',
      multiplePriceUnits: '1',
    },
    amountBasisConfirmation: {
      operation: 'WHOLE_QUOTED',
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      receiptRef: id(37),
      evidenceRef: id(42),
      costBasisPolicyVersionRef: BASIS,
    },
    fxConfirmation: {
      kind: 'EXPLICIT_FX',
      receiptRef: id(38),
      evidenceRef: id(43),
      fromCurrency: 'SRC',
      toCurrency: 'DST',
      targetUnitsPerSourceUnit: p('2'),
      sourceRef: id(44),
      rateObservedAt: AT,
      validity: {
        kind: 'EXPLICIT_UNTIL',
        policyVersionRef: id(45),
        validUntil: END,
      },
    },
  };
  return {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    costingRef: ROOT,
    draftVersionRef: DRAFT,
    technicalBasisRef: TECH,
    sellerFinancialProfileVersionRef: PROFILE,
    costBasisPolicyVersionRef: BASIS,
    calculationCurrency: 'DST',
    occurrences: [
      {
        occurrenceRef: PROC,
        ordinal: 1,
        productRef: PRODUCT,
        productVersionRef: PRODUCT_VERSION,
        quantity: '10',
        requestedUnit: 'PCS',
        bindingRef: BINDING,
        choice: { kind: 'A02_CHOICE', mode: 'NEW_CHOICE', receipt },
      },
    ],
  };
}
function composition(
  partial = false,
): A02CommercialCoverageInput & { coverage: A02ExplicitCoverage } {
  const proc = procurement();
  const input: A02ProcurementInput = partial
    ? {
        ...proc,
        occurrences: proc.occurrences.map((o) => ({
          ...o,
          choice: { kind: 'UNKNOWN' },
        })),
      }
    : proc;
  const common = (n: number, ref: string) => ({
    ...costLink(n),
    basisPolicyVersionRef: BASIS,
    currency: 'DST' as const,
    coveredEconomicContributionRefs: [ref],
    basisOccurrenceRefs: [],
  });
  const contribution = (
    n: number,
    ref: string,
    salesLineRef: string,
    confirmedUnit: string,
    qty: ReturnType<typeof p>,
    kind: 'MATERIAL' | 'SERVICE',
  ): A02SellableContribution => ({
    sellableContributionRef: id(500 + n),
    economicOccurrenceRef: ref,
    kind,
    sourceOccurrenceRefs: [ref],
    exactQuantity: qty,
    confirmedUnit,
    costOrigin: { kind: 'COST_OWNED', ...costLink(n) },
    confirmedPortions: [
      {
        portionRef: id(600 + n),
        contributionRef: id(500 + n),
        startQuantity: p('0'),
        exactQuantity: qty,
        confirmedUnit,
        treatment: 'DIRECT_PRICED',
        salesLineRef,
        coverageEvidenceRef: id(700 + n),
        confirmedBy: ACTOR,
        confirmedAt: AT,
      },
    ],
  });
  const contributions = [
    contribution(1, PROC, A, 'PCS', p('10'), 'MATERIAL'),
    contribution(2, SERVICE, B, 'SERVICE', p('1'), 'SERVICE'),
  ];
  return {
    kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1',
    costing: {
      kind: 'A02_COST_ALLOCATION_ONLY_V1',
      procurement: input,
      basis: {
        ...scope,
        economicContributions: [
          {
            economicContributionRef: PROC,
            kind: 'PROCUREMENT',
            sourceOccurrenceRefs: [PROC],
          },
          {
            economicContributionRef: SERVICE,
            kind: 'SERVICE',
            sourceOccurrenceRefs: [SERVICE],
          },
        ],
        allocationRecipients: [
          { salesLineRef: A, kind: 'STANDARD' },
          { salesLineRef: B, kind: 'STANDARD' },
        ],
      },
      costInputs: [
        {
          ...common(1, PROC),
          kind: 'PROCUREMENT',
          procurementOccurrenceRef: PROC,
          procurementBindingRef: BINDING,
          procurementReceiptRef: partial ? null : PURCHASE,
        },
        {
          ...common(2, SERVICE),
          kind: 'FIXED_SERVICE',
          confirmation: { ...scope, ...costLink(2), ...known(1) },
          priceBasis: 'LINE_TOTAL',
          amount: '10',
          rateAuthority: { kind: 'MANUAL_CONFIRMED' },
        },
      ],
      allocations: [
        {
          ...costLink(1),
          allocationRef: id(801),
          salesLineRef: A,
          amount: p('180'),
          currency: 'DST',
          basisPolicyVersionRef: BASIS,
          evidenceRef: id(802),
        },
        {
          ...costLink(2),
          allocationRef: id(803),
          salesLineRef: B,
          amount: p('10'),
          currency: 'DST',
          basisPolicyVersionRef: BASIS,
          evidenceRef: id(804),
        },
      ],
      logisticsPlans: [],
    },
    coverage: {
      kind: 'EXPLICIT',
      basis: {
        ...scope,
        technicalOccurrences: contributions.map((c) => ({
          occurrenceRef: c.economicOccurrenceRef,
          sellableContributionRefs: [c.sellableContributionRef],
        })),
        contributions,
      },
      commercialCoveragePlan: {
        ...scope,
        portions: contributions.flatMap((c) =>
          c.confirmedPortions.map(({ startQuantity: _, ...q }) => {
            void _;
            return q;
          }),
        ),
      },
      salesLines: [
        {
          salesLineRef: A,
          sectionRef: SECTION_A,
          sourceOccurrenceRefs: [PROC],
          saleQuantity: '10',
          saleUnit: 'PCS',
          kind: 'DIRECT',
        },
        {
          salesLineRef: B,
          sectionRef: SECTION_B,
          sourceOccurrenceRefs: [SERVICE],
          saleQuantity: '1',
          saleUnit: 'SERVICE',
          kind: 'DIRECT',
        },
      ],
      sections: [
        { sectionRef: SECTION_A, salesLineRefs: [A] },
        { sectionRef: SECTION_B, salesLineRefs: [B] },
      ],
      quoteGroups: [
        { quoteGroupRef: GROUP_A, sectionRefs: [SECTION_A] },
        { quoteGroupRef: GROUP_B, sectionRefs: [SECTION_B] },
      ],
      projections: [
        { projectionRef: VIEW, salesLineRefs: [A, B] },
        { projectionRef: id(805), salesLineRefs: [A] },
      ],
    },
  };
}
const profile = (
  roundingMode: 'HALF_UP' | 'HALF_EVEN' = 'HALF_UP',
  moneyScale = 2,
): Extract<A02SalesSellerProfile, { kind: 'CONFIRMED' }> => ({
  kind: 'CONFIRMED',
  sellerRef: SELLER,
  profileVersionRef: PROFILE,
  calculationCurrency: 'DST',
  moneyScale,
  roundingMode,
  taxTreatmentPolicyVersionRef: TAX,
  costBasisPolicyVersionRef: BASIS,
  configurationEvidenceRef: id(900),
  ...valid,
});
const ruleScope = (n: number) => ({
  versionRef: id(1000 + n),
  sellerRef: SELLER,
  profileVersionRef: PROFILE,
  evidenceRef: id(1100 + n),
  ...valid,
});
const priceBase = (n: number) => ({
  ...ruleScope(n),
  eligibility: 'UNRESTRICTED' as const,
  currency: 'DST' as const,
});
const added = (n: number, r = p('1', '8')): A02SalesTreatment => ({
  ...ruleScope(n),
  taxTreatmentPolicyVersionRef: TAX,
  kind: 'TAX_ADDED',
  rateFraction: r,
});
const included = (n: number, r = p('1', '8')): A02SalesTreatment => ({
  ...ruleScope(n),
  taxTreatmentPolicyVersionRef: TAX,
  kind: 'TAX_INCLUDED',
  rateFraction: r,
});
const noCharge = (n: number): A02SalesTreatment => ({
  ...ruleScope(n),
  taxTreatmentPolicyVersionRef: TAX,
  kind: 'EXPLICIT_NOT_CHARGED',
  reason: 'Explicit fictional no component',
});
const fixed = (
  n: number,
  amount: string,
  authoritySide: 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL',
): A02SalesPriceRule => ({
  ...priceBase(n),
  method: 'FIXED',
  amount,
  amountMode: 'LINE_TOTAL',
  authoritySide,
});
const markup = (
  n: number,
  markupFraction = p('1', '4'),
): A02SalesPriceRule => ({ ...priceBase(n), method: 'MARKUP', markupFraction });
const target = (
  n: number,
  targetMarginFraction = p('3', '10'),
): A02SalesPriceRule => ({
  ...priceBase(n),
  method: 'TARGET_MARGIN',
  targetMarginFraction,
});
const discountPercent = (
  n: number,
  ordinal: number,
  targetSalesLineRefs: readonly string[],
  fraction = p('1', '10'),
): A02SalesDiscountStage => ({
  discountRef: id(1200 + n),
  versionRef: id(1300 + n),
  ordinal,
  targetSalesLineRefs,
  evidenceRef: id(1400 + n),
  method: 'PERCENT_ON_RUNNING_AUTHORITY',
  fraction,
});
const discountFixed = (
  n: number,
  ordinal: number,
  authoritySide: 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL',
  allocations: readonly {
    salesLineRef: string;
    amount: ReturnType<typeof p>;
  }[],
  totalAmount: ReturnType<typeof p>,
): A02SalesDiscountStage => ({
  discountRef: id(1200 + n),
  versionRef: id(1300 + n),
  ordinal,
  targetSalesLineRefs: allocations.map((a) => a.salesLineRef),
  evidenceRef: id(1400 + n),
  method: 'FIXED_ON_RUNNING_AUTHORITY',
  currency: 'DST',
  authoritySide,
  totalAmount,
  allocations,
});
const nA = {
  kind: 'EXPLICIT_NOT_APPLICABLE' as const,
  reason: 'Unrestricted synthetic rule',
  evidenceRef: id(1500),
};
function fixture(
  opts: {
    treatments?: readonly A02SalesTreatment[];
    prices?: readonly A02SalesPriceRule[];
    selected?: readonly [number, number];
    tSelected?: readonly [number, number];
    stages?: readonly A02SalesDiscountStage[];
    mode?: 'HALF_UP' | 'HALF_EVEN';
    scale?: number;
    partial?: boolean;
  } = {},
): A02SalesPricingInput {
  const c = composition(opts.partial),
    tr = opts.treatments ?? [added(1), noCharge(2)],
    rules = opts.prices ?? [markup(3), fixed(4, '20', 'BASE_AND_TOTAL')],
    p = profile(opts.mode, opts.scale);
  const lineDecisions: A02SalesLineDecision[] = c.coverage.salesLines.map(
    (l, i) => {
      const t = tr[opts.tSelected?.[i] ?? i]!,
        r = rules[opts.selected?.[i] ?? i]!;
      const side =
        t.kind === 'TAX_ADDED'
          ? 'BASE'
          : t.kind === 'TAX_INCLUDED'
            ? 'TOTAL'
            : 'BASE_AND_TOTAL';
      const compatible = rules.filter(
        (x) =>
          x.method !== 'FIXED' ||
          ((x.amountMode === 'LINE_TOTAL' || x.priceUnit === l.saleUnit) &&
            x.authoritySide === side),
      );
      // Deliberately malformed selected-method fixtures can supply that
      // incompatible selected ID; tests assert the specific method denial.
      const candidates = compatible.includes(r)
        ? compatible
        : [...compatible, r];
      return {
        salesLineRef: l.salesLineRef,
        treatmentChoice: {
          kind: 'SELECTED',
          salesLineRef: l.salesLineRef,
          draftVersionRef: DRAFT,
          treatmentRuleVersionRef: t.versionRef,
          ...known(20 + i),
        },
        ruleChoice: {
          kind: 'SELECTED',
          choiceVersionRef: id(1600 + i),
          salesLineRef: l.salesLineRef,
          draftVersionRef: DRAFT,
          candidateRuleVersionRefs: candidates.map((x) => x.versionRef),
          selectedRuleVersionRef: r.versionRef,
          eligibilitySnapshot: {
            sellerRef: SELLER,
            profileVersionRef: PROFILE,
            segment: nA,
            category: nA,
            brand: nA,
            saleQuantity: l.saleQuantity,
            saleUnit: l.saleUnit,
            checkedPredicates: candidates.map((x) => ({
              ruleVersionRef: x.versionRef,
              segment: 'UNRESTRICTED',
              category: 'UNRESTRICTED',
              brand: 'UNRESTRICTED',
            })),
          },
          reason: 'Explicit fictional rule choice',
          selectedAt: AT,
          selectedBy: ACTOR,
        },
      };
    },
  );
  return {
    kind: 'A02_SALES_ARITHMETIC_ONLY_V1',
    composition: c,
    profile: p,
    treatmentRules: tr,
    priceRules: rules,
    lineDecisions,
    discounts: {
      kind: 'CONFIRMED',
      draftVersionRef: DRAFT,
      profileVersionRef: PROFILE,
      stages: opts.stages ?? [],
      ...known(30),
    },
  };
}
const CALC = id(3000),
  WHOLE = id(3001),
  SET = id(3002),
  DECISION = id(3003);
const CALCULATED = '2028-02-29T12:00:00.654322Z',
  DECIDED = '2028-02-29T12:00:00.654323Z',
  ASSESSED = '2028-02-29T12:00:00.654324Z';
function marginInput(
  sales = fixture(),
  thresholds: readonly ReturnType<typeof p>[] = [
    p('1', '4'),
    p('1', '2'),
    p('1', '5'),
    p('1', '5'),
  ],
  complete = true,
): A03MarginInput {
  const requiredScopes = [
    { scopeKind: 'LINE' as const, scopeRef: A, salesLineRefs: [A] },
    { scopeKind: 'LINE' as const, scopeRef: B, salesLineRefs: [B] },
    { scopeKind: 'SECTION' as const, scopeRef: SECTION_A, salesLineRefs: [A] },
    { scopeKind: 'WHOLE' as const, scopeRef: WHOLE, salesLineRefs: [A, B] },
  ];
  const policies = requiredScopes.map(({ scopeKind, scopeRef }, i) => ({
    scopeKind,
    scopeRef,
    policyVersionRef: id(3010 + i),
    scopeSetVersionRef: SET,
    minimumMarginFraction: thresholds[i]!,
    evidenceRef: id(3020 + i),
    confirmedBy: ACTOR,
    confirmedAt: START,
    ...valid,
  }));
  const bindings = policies.map(
    ({ scopeKind, scopeRef, policyVersionRef, evidenceRef }, i) => ({
      scopeKind,
      scopeRef,
      policyVersionRef,
      evidenceRef,
      draftVersionRef: DRAFT,
      receiptRef: id(3030 + i),
      confirmedBy: ACTOR,
      confirmedAt: AT,
      reason: 'Explicit fictional margin policy',
    }),
  );
  return {
    kind: 'A03_MARGIN_CONTROL_ONLY_V1',
    calculationVersionRef: CALC,
    calculatedAt: CALCULATED,
    assessedAt: ASSESSED,
    sales,
    policySelection: {
      kind: 'SELECTED',
      scopeSet: {
        scopeSetVersionRef: SET,
        technicalBasisRef: TECH,
        sellerRef: SELLER,
        profileVersionRef: PROFILE,
        costBasisPolicyVersionRef: BASIS,
        currency: 'DST',
        evidenceRef: id(3040),
        confirmedBy: ACTOR,
        confirmedAt: START,
        requiredScopes,
        ...valid,
      },
      policies,
      bindings,
    },
    checkRefs: complete
      ? requiredScopes.map(({ scopeKind, scopeRef }, i) => ({
          scopeKind,
          scopeRef,
          checkRef: id(3050 + i),
        }))
      : [],
    decisions: [],
  };
}
function selected(input: A03MarginInput) {
  if (input.policySelection.kind !== 'SELECTED')
    throw new Error('test selection required');
  return input.policySelection;
}
function decide(
  c: A03MarginCheck,
  outcome: 'APPROVE' | 'REJECT' = 'APPROVE',
): A03MarginDecision {
  return {
    decisionRef: DECISION,
    checkRef: c.checkRef,
    calculationVersionRef: c.calculationVersionRef,
    policyVersionRef: c.policyVersionRef,
    checkDigest: c.checkDigest,
    outcome,
    reason: 'Separate fictional decision',
    decidedBy: ACTOR,
    decidedAt: DECIDED,
  };
}
function check(
  r: A03MarginResult,
  scopeKind: 'LINE' | 'SECTION' | 'WHOLE',
  scopeRef: string,
) {
  const c = r.checks.find(
    (c) => c.scopeKind === scopeKind && c.scopeRef === scopeRef,
  );
  if (!c) throw new Error('test check missing');
  return c;
}
function denied(code: A03MarginError['code'], input: unknown) {
  expect(() => evaluateA03MarginControl(input)).toThrow(
    expect.objectContaining({ code }),
  );
}
describe('A03 bounded exact margin and separate decision witness', () => {
  it('uses rounded net after ordered discounts, never gross, and independent unique scopes', () => {
    const sales = fixture({
      stages: [discountPercent(1, 1, [A], p('1', '10'))],
    });
    const r = evaluateA03MarginControl(marginInput(sales));
    expect(r.algorithmVersion).toBe(A03_MARGIN_ALGORITHM);
    expect(check(r, 'LINE', A)).toMatchObject({
      cost: p('180'),
      netRevenue: p('405', '2'),
      profit: p('45', '2'),
      actualMargin: p('1', '9'),
      actualMarkup: p('1', '8'),
      state: 'BELOW_THRESHOLD',
    });
    expect(check(r, 'SECTION', SECTION_A).netRevenue).toEqual(p('405', '2'));
    expect(check(r, 'WHOLE', WHOLE)).toMatchObject({
      cost: p('190'),
      netRevenue: p('445', '2'),
      profit: p('65', '2'),
      actualMargin: p('13', '89'),
    });
    expect(r.assessment.marginControlSatisfied).toBe(false);
    expect(r.salesResult.lines[0]?.pricing?.money.totalMinor).not.toEqual(
      r.salesResult.lines[0]?.pricing?.money.baseMinor,
    );
  });
  it('exact equality, line/section/whole all separate tests and no quote readiness', () => {
    const input = marginInput(fixture(), [
      p('1', '5'),
      p('1', '2'),
      p('1', '5'),
      p('11', '49'),
    ]);
    const r = evaluateA03MarginControl(input);
    expect(r.checks.map((c) => c.state)).toEqual([
      'PASS',
      'PASS',
      'PASS',
      'PASS',
    ]);
    expect(r.assessment).toMatchObject({
      state: 'MARGIN_CONTROL_SATISFIED',
      marginControlSatisfied: true,
      issues: [],
      applicableDecisionRefs: [],
    });
    expect(r.assessment).not.toHaveProperty('readyForQuote');
    expect(evaluateA03MarginControl(structuredClone(input))).toEqual(r);
    expect(Object.isFrozen(r.checks[0])).toBe(true);
  });
  it('pass elsewhere cannot exempt below threshold; separate immutable exact decision only', () => {
    const input = marginInput(),
      r = evaluateA03MarginControl(input),
      a = check(r, 'LINE', A),
      d = decide(a);
    expect(a.state).toBe('BELOW_THRESHOLD');
    expect(check(r, 'WHOLE', WHOLE).state).toBe('PASS');
    expect(r.assessment.state).toBe('NEEDS_MARGIN_DECISION');
    const approved = evaluateA03MarginControl({ ...input, decisions: [d] });
    expect(approved.assessment).toMatchObject({
      state: 'MARGIN_CONTROL_SATISFIED',
      applicableDecisionRefs: [DECISION],
    });
    expect(approved.checks).toEqual(r.checks);
    const rejected = evaluateA03MarginControl({
      ...input,
      decisions: [{ ...d, outcome: 'REJECT' }],
    });
    expect(rejected.assessment).toMatchObject({
      state: 'NEEDS_MARGIN_DECISION',
      applicableDecisionRefs: [DECISION],
      marginControlSatisfied: false,
    });
    for (const decisions of [
      [d, { ...d, decisionRef: id(3060), outcome: 'REJECT' as const }],
      [d, d],
      [{ ...d, checkDigest: 'f'.repeat(64) }],
    ]) {
      const x = evaluateA03MarginControl({ ...input, decisions });
      expect(x.assessment.marginControlSatisfied).toBe(false);
      expect(x.assessment.applicableDecisionRefs).toEqual([]);
      expect(x.assessment.issues).toContainEqual({
        code: 'MARGIN_DECISION_CONFLICT',
        affectedRef: a.checkRef,
      });
    }
    const newCalc = evaluateA03MarginControl({
      ...input,
      calculationVersionRef: id(3061),
      checkRefs: input.checkRefs.map((c, i) => ({
        ...c,
        checkRef: id(3070 + i),
      })),
      decisions: [d],
    });
    expect(newCalc.checks[0]?.checkDigest).not.toBe(a.checkDigest);
    expect(newCalc.assessment.marginControlSatisfied).toBe(false);
    expect(newCalc.assessment.applicableDecisionRefs).toEqual([]);
  });
  it('exact digest denies old approval when equal-money source, rule, policy binding or calculation instant changes under reused ids', () => {
    const input = marginInput(),
      before = evaluateA03MarginControl(input),
      a = check(before, 'LINE', A),
      d = decide(a),
      s = selected(input);
    expect(
      evaluateA03MarginControl({ ...input, decisions: [d] }).assessment
        .marginControlSatisfied,
    ).toBe(true);
    const changedRule = {
      ...input.sales,
      priceRules: input.sales.priceRules.map((v, i) =>
        i === 0 ? { ...v, evidenceRef: id(7770) } : v,
      ),
    };
    const changedSource = {
      ...input.sales,
      composition: {
        ...input.sales.composition,
        costing: {
          ...input.sales.composition.costing,
          procurement: {
            ...input.sales.composition.costing.procurement,
            occurrences:
              input.sales.composition.costing.procurement.occurrences.map(
                (o) =>
                  o.choice.kind === 'A02_CHOICE'
                    ? {
                        ...o,
                        choice: {
                          ...o.choice,
                          receipt: {
                            ...o.choice.receipt,
                            source: {
                              ...o.choice.receipt.source,
                              supplierVersionRef: id(7771),
                            },
                          },
                        },
                      }
                    : o,
              ),
          },
        },
      },
    };
    const changedPolicy = {
      ...s,
      bindings: s.bindings.map((v, i) =>
        i === 0
          ? { ...v, reason: 'Different exact explicit fictional adoption' }
          : v,
      ),
    };
    for (const variant of [
      { ...input, sales: changedRule },
      { ...input, sales: changedSource },
      { ...input, policySelection: changedPolicy },
      { ...input, calculatedAt: DECIDED },
    ]) {
      const x = evaluateA03MarginControl({ ...variant, decisions: [d] }),
        c = check(x, 'LINE', A);
      expect(c.cost).toEqual(a.cost);
      expect(c.netRevenue).toEqual(a.netRevenue);
      expect(c.actualMargin).toEqual(a.actualMargin);
      expect(c.checkRef).toBe(a.checkRef);
      expect(c.checkDigest).not.toBe(a.checkDigest);
      expect(x.assessment.applicableDecisionRefs).toEqual([]);
      expect(x.assessment.issues).toContainEqual({
        code: 'MARGIN_DECISION_CONFLICT',
        affectedRef: a.checkRef,
      });
      expect(x.assessment.marginControlSatisfied).toBe(false);
    }
  });
  it('direct L receipt chronology and selected rule/profile interval must fit calculation instant', () => {
    const input = marginInput(),
      sales = input.sales;
    if (
      sales.profile.kind !== 'CONFIRMED' ||
      sales.discounts.kind !== 'CONFIRMED'
    )
      throw new Error('test authority missing');
    denied('SELLER_PROFILE_CHANGED', {
      ...input,
      sales: {
        ...sales,
        profile: { ...sales.profile, validUntil: CALCULATED },
      },
    });
    denied('RULE_CHOICE_REQUIRED', {
      ...input,
      sales: {
        ...sales,
        priceRules: sales.priceRules.map((r, i) =>
          i === 0 ? { ...r, validUntil: CALCULATED } : r,
        ),
      },
    });
    denied('TREATMENT_UNRESOLVED', {
      ...input,
      sales: {
        ...sales,
        treatmentRules: sales.treatmentRules.map((r, i) =>
          i === 0 ? { ...r, validUntil: CALCULATED } : r,
        ),
      },
    });
    denied('DISCOUNT_INVALID', {
      ...input,
      sales: {
        ...sales,
        discounts: { ...sales.discounts, confirmedAt: ASSESSED },
      },
    });
  });
  it('UNDEFINED at zero net cannot be excepted; negative loss is exact', () => {
    const input = marginInput(
      fixture({
        prices: [fixed(3, '0', 'BASE'), fixed(4, '5', 'BASE_AND_TOTAL')],
      }),
    );
    const r = evaluateA03MarginControl(input),
      a = check(r, 'LINE', A),
      b = check(r, 'LINE', B);
    expect(a).toMatchObject({
      netRevenue: p('0'),
      profit: p('-180'),
      actualMargin: null,
      actualMarkup: p('-1'),
      state: 'UNDEFINED',
    });
    expect(b).toMatchObject({
      profit: p('-5'),
      actualMargin: p('-1'),
      actualMarkup: p('-1', '2'),
      state: 'BELOW_THRESHOLD',
    });
    expect(r.assessment.state).toBe('MARGIN_UNDEFINED');
    const invalid = evaluateA03MarginControl({
      ...input,
      decisions: [decide(a)],
    });
    expect(invalid.assessment.issues).toContainEqual({
      code: 'MARGIN_DECISION_CONFLICT',
      affectedRef: a.checkRef,
    });
    expect(invalid.assessment.marginControlSatisfied).toBe(false);
  });
  it('explicit zero cost has undefined markup but known positive margin; both zero leave margin undefined', () => {
    const withZeroService = (price: string): A02SalesPricingInput => {
      const sales = fixture({
        prices: [fixed(3, '240', 'BASE'), fixed(4, price, 'BASE_AND_TOTAL')],
      });
      const c = sales.composition.costing;
      return {
        ...sales,
        composition: {
          ...sales.composition,
          costing: {
            ...c,
            costInputs: c.costInputs.map((v) =>
              v.kind === 'FIXED_SERVICE' ? { ...v, amount: '0' } : v,
            ),
            allocations: c.allocations.map((v) =>
              v.salesLineRef === B ? { ...v, amount: p('0') } : v,
            ),
          },
        },
      };
    };
    const positive = check(
      evaluateA03MarginControl(marginInput(withZeroService('20'))),
      'LINE',
      B,
    );
    expect(positive).toMatchObject({
      cost: p('0'),
      netRevenue: p('20'),
      profit: p('20'),
      actualMarkup: null,
      actualMargin: p('1'),
      state: 'PASS',
    });
    const both = check(
      evaluateA03MarginControl(marginInput(withZeroService('0'))),
      'LINE',
      B,
    );
    expect(both).toMatchObject({
      cost: p('0'),
      netRevenue: p('0'),
      profit: p('0'),
      actualMarkup: null,
      actualMargin: null,
      state: 'UNDEFINED',
    });
  });
  it('a 4096-digit reduced threshold just above equality is below without visual rounding', () => {
    const d = 10n ** 4095n + 1n,
      n = d / 5n + 1n;
    const r = evaluateA03MarginControl(
      marginInput(fixture(), [
        p(n.toString(), d.toString()),
        p('1', '2'),
        p('1', '5'),
        p('11', '49'),
      ]),
    );
    const a = check(r, 'LINE', A);
    expect(a.actualMargin).toEqual(p('1', '5'));
    expect(a.state).toBe('BELOW_THRESHOLD');
    denied(
      'ARITHMETIC_LIMIT',
      marginInput(fixture(), [
        p('1', '1' + '0'.repeat(4096)),
        p('0'),
        p('0'),
        p('0'),
      ]),
    );
  });
  it('target method is not threshold approval; included authority and fixed discount retain exact post-rounding base', () => {
    const sales = fixture({
      treatments: [included(1), noCharge(2)],
      prices: [target(3), fixed(4, '20', 'BASE_AND_TOTAL')],
      stages: [
        discountFixed(
          1,
          1,
          'TOTAL',
          [{ salesLineRef: A, amount: p('1') }],
          p('1'),
        ),
      ],
    });
    const r = evaluateA03MarginControl(
      marginInput(sales, [p('3', '10'), p('1', '2'), p('0'), p('0')]),
    );
    const a = check(r, 'LINE', A);
    expect(a.actualMargin).not.toEqual(p('3', '10'));
    expect(a.state).toBe('BELOW_THRESHOLD');
    const base = BigInt(r.salesResult.lines[0]!.pricing!.money.baseMinor);
    expect(BigInt(a.netRevenue.numerator) * 100n).toBe(
      base * BigInt(a.netRevenue.denominator),
    );
  });
  it('unknown and partial predecessor retain issues and never invent a check', () => {
    const input = marginInput(),
      unknownPolicy = evaluateA03MarginControl({
        ...input,
        policySelection: unknown,
        checkRefs: [],
      });
    expect(unknownPolicy.assessment).toMatchObject({
      state: 'MARGIN_POLICY_UNRESOLVED',
      marginControlSatisfied: false,
    });
    expect(unknownPolicy.checks).toEqual([]);
    const partial = marginInput(fixture({ partial: true }), undefined, false),
      r = evaluateA03MarginControl(partial);
    expect(r.assessment.state).toBe('INCOMPLETE');
    expect(r.checks).toEqual([]);
    expect(r.assessment.issues).toEqual(r.salesResult.issues);
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...partial,
      checkRefs: input.checkRefs,
    });
  });
  it('closed scope/policy/choice and candidate coverage cannot be collapsed to a single passing scope', () => {
    const input = marginInput(),
      s = selected(input);
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        scopeSet: { ...s.scopeSet, requiredScopes: [] },
        policies: [],
        bindings: [],
      },
      checkRefs: [],
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: { ...s, bindings: s.bindings.slice(1) },
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        policies: [
          { ...s.policies[0]!, minimumMarginFraction: p('1') },
          ...s.policies.slice(1),
        ],
      },
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        bindings: [
          { ...s.bindings[0]!, evidenceRef: id(3099) },
          ...s.bindings.slice(1),
        ],
      },
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        scopeSet: {
          ...s.scopeSet,
          requiredScopes: s.scopeSet.requiredScopes.map((c) =>
            c.scopeKind === 'WHOLE' ? { ...c, salesLineRefs: [A] } : c,
          ),
        },
      },
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      checkRefs: input.checkRefs.map((c) => ({
        ...c,
        checkRef: input.checkRefs[0]!.checkRef,
      })),
    });
  });
  it('exact policy interval and historical decision, expired policy cannot satisfy current margin control', () => {
    const input = marginInput(),
      s = selected(input),
      d = decide(check(evaluateA03MarginControl(input), 'LINE', A));
    const expired = evaluateA03MarginControl({
      ...input,
      assessedAt: END,
      decisions: [d],
    });
    expect(expired.assessment).toMatchObject({
      state: 'RECALCULATE_REQUIRED',
      marginControlSatisfied: false,
      applicableDecisionRefs: [],
    });
    expect(expired.decisions).toEqual([d]);
    expect(expired.checks[0]?.state).toBe('BELOW_THRESHOLD');
    // Isolate policy cutoff from the independent seller/rule intervals.
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        scopeSet: { ...s.scopeSet, validUntil: CALCULATED },
      },
    });
    denied('SELLER_PROFILE_CHANGED', {
      ...input,
      calculatedAt: END,
      assessedAt: END,
    });
    denied('MARGIN_POLICY_UNRESOLVED', {
      ...input,
      policySelection: {
        ...s,
        scopeSet: { ...s.scopeSet, confirmedAt: ASSESSED },
      },
    });
    let getterCalled = false;
    const malformed = {
      ...input,
      get policySelection() {
        getterCalled = true;
        return s;
      },
    };
    denied('INVALID_EXACT_INPUT', malformed);
    expect(getterCalled).toBe(false);
  });
});
