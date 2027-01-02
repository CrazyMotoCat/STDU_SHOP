import { describe, expect, it } from 'vitest';
import type { A02ChoiceReceipt, A02ProcurementInput } from './procurement.js';
import type {
  A02CommercialCoverageInput,
  A02ExplicitCoverage,
  A02SellableContribution,
} from './commercial-coverage.js';
import {
  A02_L_ALGORITHM,
  A02SalesPricingError,
  calculateA02SalesPricing,
  type A02SalesPricingInput,
  type A02SalesSellerProfile,
  type A02SalesTreatment,
  type A02SalesPriceRule,
  type A02SalesDiscountStage,
  type A02SalesLineDecision,
} from './sales-pricing.js';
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
function denied(code: A02SalesPricingError['code'], input: unknown) {
  try {
    calculateA02SalesPricing(input);
    expect.fail('expected denial');
  } catch (e) {
    expect(e).toBeInstanceOf(A02SalesPricingError);
    expect(e).toMatchObject({ code });
  }
}
describe('A02-L bounded synthetic pricing and rounded same-line views', () => {
  it('exact markup, ordered discounts, component after authority, and independent cost+views', () => {
    const input = fixture({
      stages: [
        discountFixed(
          1,
          2,
          'BASE',
          [{ salesLineRef: A, amount: p('5', '2') }],
          p('5', '2'),
        ),
        discountPercent(2, 1, [A]),
      ],
    });
    const result = calculateA02SalesPricing(input);
    expect(result.algorithmVersion).toBe(A02_L_ALGORITHM);
    expect(result.state).toBe('CALCULATED');
    expect(result.lines[0]).toMatchObject({
      exactCost: p('180'),
      pricing: {
        preDiscountAuthority: p('225'),
        finalAuthority: p('200'),
        money: { base: '200.00', component: '25.00', total: '225.00' },
      },
    });
    expect(
      result.lines[0]!.pricing!.discountStages.map((s) => s.after),
    ).toEqual([p('405', '2'), p('200')]);
    expect(result.lines[1]).toMatchObject({
      exactCost: p('10'),
      pricing: { money: { base: '20.00', component: '0.00', total: '20.00' } },
    });
    expect(result.scope).toMatchObject({
      exactCost: p('190'),
      money: {
        baseMinor: '22000',
        componentMinor: '2500',
        totalMinor: '24500',
        total: '245.00',
      },
    });
    expect(result.sections[0]!.money!.total).toBe('225.00');
    expect(result.quoteGroups[1]!.money!.total).toBe('20.00');
    expect(result.projections[0]!.money).toEqual(result.scope.money);
    expect(result.projections[1]!.money!.total).toBe('225.00');
    expect(result.scope.treatmentBreakdown).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('marginPolicy');
  });
  it('nonterminating TARGET_MARGIN method and included component (not an actual margin assessment)', () => {
    const r = calculateA02SalesPricing(
      fixture({
        treatments: [included(1), noCharge(2)],
        prices: [target(3), fixed(4, '20', 'BASE_AND_TOTAL')],
        stages: [discountPercent(1, 0, [A])],
      }),
    );
    expect(r.lines[0]!.pricing).toMatchObject({
      preDiscountAuthority: p('2025', '7'),
      finalAuthority: p('3645', '14'),
      money: { base: '231.43', component: '28.93', total: '260.36' },
    });
  });
  it('rounds authority first, distinguishes both half modes and included component', () => {
    for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
      const r = calculateA02SalesPricing(
        fixture({
          mode,
          treatments: [added(1, p('1', '2')), included(2, p('1'))],
          prices: [fixed(3, '1.005', 'BASE'), fixed(4, '1.01', 'TOTAL')],
        }),
      );
      expect(r.lines[0]!.pricing!.money).toMatchObject(
        mode === 'HALF_UP'
          ? { base: '1.01', component: '0.51', total: '1.52' }
          : { base: '1.00', component: '0.50', total: '1.50' },
      );
      expect(r.lines[1]!.pricing!.money).toMatchObject(
        mode === 'HALF_UP'
          ? { base: '0.50', component: '0.51', total: '1.01' }
          : { base: '0.51', component: '0.50', total: '1.01' },
      );
    }
  });
  it('fixed per confirmed sale unit, explicit shared fixed split, same-version breakdown', () => {
    const t = added(1, p('0'));
    const r = calculateA02SalesPricing(
      fixture({
        treatments: [t],
        tSelected: [0, 0],
        prices: [
          {
            ...priceBase(3),
            method: 'FIXED',
            amount: '2',
            amountMode: 'PER_SALE_UNIT',
            priceUnit: 'PCS',
            authoritySide: 'BASE',
          },
          fixed(4, '10', 'BASE'),
        ],
        stages: [
          discountFixed(
            1,
            0,
            'BASE',
            [
              { salesLineRef: A, amount: p('1') },
              { salesLineRef: B, amount: p('1', '2') },
            ],
            p('3', '2'),
          ),
        ],
      }),
    );
    expect(r.lines[0]!.pricing!.preDiscountAuthority).toEqual(p('20'));
    expect(r.scope.money!.base).toBe('28.50');
    expect(r.scope.treatmentBreakdown).toEqual([
      expect.objectContaining({
        treatment: 'TAX_ADDED',
        rateFraction: p('0'),
        salesLineRefs: [A, B],
        base: '28.50',
      }),
    ]);
  });
  it('explicit zero price and no component are not absence of cost or treatment', () => {
    const r = calculateA02SalesPricing(
      fixture({
        treatments: [added(1, p('0')), noCharge(2)],
        prices: [fixed(3, '0', 'BASE'), fixed(4, '0', 'BASE_AND_TOTAL')],
      }),
    );
    expect(r.state).toBe('CALCULATED');
    expect(r.scope.exactCost).toEqual(p('190'));
    expect(r.scope.money!.total).toBe('0.00');
    expect(
      r.scope.treatmentBreakdown!.map((x) => [
        x.treatment,
        x.rateFraction,
        x.noChargeReason,
      ]),
    ).toEqual([
      ['TAX_ADDED', p('0'), null],
      ['EXPLICIT_NOT_CHARGED', null, 'Explicit fictional no component'],
    ]);
  });
  it('partial C2, missing treatment, missing discount confirmation, and unknown profile only retain known line facts', () => {
    const partial = calculateA02SalesPricing(
      fixture({
        partial: true,
        prices: [fixed(3, '25', 'BASE'), fixed(4, '20', 'BASE_AND_TOTAL')],
      }),
    );
    expect(partial.state).toBe('INCOMPLETE');
    expect(partial.scope.money).toBeNull();
    expect(partial.lines[0]!.pricing).toBeNull();
    expect(partial.lines[1]!.pricing!.money.total).toBe('20.00');
    expect(partial.sections[1]!.money!.total).toBe('20.00');
    const v = fixture(),
      unknownT = {
        ...v,
        lineDecisions: v.lineDecisions.map((x, i) => {
          if (i !== 0) return x;
          if (x.ruleChoice.kind !== 'SELECTED') throw Error('fixture');
          // New explicit UNKNOWN treatment retains possible fixed sides, not
          // an old candidate subset derived from the known previous side.
          const c = v.priceRules;
          return {
            ...x,
            treatmentChoice: unknown,
            ruleChoice: {
              ...x.ruleChoice,
              candidateRuleVersionRefs: c.map((r) => r.versionRef),
              eligibilitySnapshot: {
                ...x.ruleChoice.eligibilitySnapshot,
                checkedPredicates: c.map((r) => ({
                  ruleVersionRef: r.versionRef,
                  segment: 'UNRESTRICTED' as const,
                  category: 'UNRESTRICTED' as const,
                  brand: 'UNRESTRICTED' as const,
                })),
              },
            },
          };
        }),
      };
    const t = calculateA02SalesPricing(unknownT);
    expect(t.lines[0]!.issues).toContainEqual({
      code: 'TREATMENT_UNRESOLVED',
      affectedRef: A,
    });
    expect(t.scope.money).toBeNull();
    const d = calculateA02SalesPricing({ ...v, discounts: unknown });
    expect(d.state).toBe('INCOMPLETE');
    expect(d.lines.every((x) => x.pricing === null)).toBe(true);
    const q = calculateA02SalesPricing({
      ...v,
      profile: { ...unknown, profileVersionRef: PROFILE },
      treatmentRules: [],
      priceRules: [],
      lineDecisions: [],
      discounts: unknown,
    });
    expect(q.scope.moneyScale).toBeNull();
    expect(q.scope.exactCost).toEqual(p('190'));
    expect(q.lines.every((l) => l.pricing === null)).toBe(true);
    const u = calculateA02SalesPricing({
      ...v,
      composition: { ...v.composition, coverage: { ...unknown, scope } },
      treatmentRules: [],
      priceRules: [],
      lineDecisions: [],
      discounts: unknown,
    });
    expect(u.lines).toEqual([]);
    expect(u.scope.money).toBeNull();
  });
  it('wrong profile, unsealed rule choice, method side/unit conflicts and invalid discounts fail closed', () => {
    const v = fixture();
    denied('SELLER_PROFILE_CHANGED', {
      ...v,
      profile: { ...v.profile, profileVersionRef: id(6000) },
    });
    const a = v.lineDecisions[0]!;
    if (a.ruleChoice.kind !== 'SELECTED') throw Error('fixture');
    denied('RULE_CHOICE_REQUIRED', {
      ...v,
      lineDecisions: [
        {
          ...a,
          ruleChoice: { ...a.ruleChoice, selectedRuleVersionRef: id(6001) },
        },
        v.lineDecisions[1],
      ],
    });
    denied('RULE_CHOICE_REQUIRED', {
      ...v,
      lineDecisions: [
        { ...a, ruleChoice: { ...a.ruleChoice, selectedAt: END } },
        v.lineDecisions[1],
      ],
    });
    denied(
      'PRICE_METHOD_INVALID',
      fixture({
        prices: [fixed(3, '1', 'TOTAL'), fixed(4, '20', 'BASE_AND_TOTAL')],
      }),
    );
    denied(
      'PRICE_METHOD_INVALID',
      fixture({
        prices: [
          {
            ...priceBase(3),
            method: 'FIXED',
            amountMode: 'PER_SALE_UNIT',
            amount: '1',
            priceUnit: 'PACK',
            authoritySide: 'BASE',
          },
          fixed(4, '20', 'BASE_AND_TOTAL'),
        ],
      }),
    );
    denied(
      'DISCOUNT_INVALID',
      fixture({
        stages: [
          discountFixed(
            1,
            0,
            'BASE',
            [{ salesLineRef: A, amount: p('226') }],
            p('226'),
          ),
        ],
      }),
    );
    denied(
      'DISCOUNT_INVALID',
      fixture({
        stages: [
          discountFixed(
            1,
            0,
            'BASE',
            [{ salesLineRef: A, amount: p('1') }],
            p('2'),
          ),
        ],
      }),
    );
    denied(
      'DISCOUNT_INVALID',
      fixture({
        stages: [discountPercent(1, 0, [A]), discountPercent(2, 0, [A])],
      }),
    );
    denied(
      'DISCOUNT_INVALID',
      fixture({
        stages: [
          discountFixed(
            1,
            0,
            'BASE',
            [
              { salesLineRef: A, amount: p('1') },
              { salesLineRef: B, amount: p('1') },
            ],
            p('2'),
          ),
        ],
      }),
    );
  });
  it('exact candidate sets exclude incompatible sale units and known authority sides, not another implicit winner', () => {
    const wrongUnit: A02SalesPriceRule = {
      ...priceBase(5),
      method: 'FIXED',
      amount: '1',
      amountMode: 'PER_SALE_UNIT',
      priceUnit: 'PACK',
      authoritySide: 'BASE',
    };
    const wrongSide = fixed(6, '1', 'TOTAL');
    const v = fixture({
      prices: [
        markup(3),
        fixed(4, '20', 'BASE_AND_TOTAL'),
        wrongUnit,
        wrongSide,
      ],
    });
    const r = calculateA02SalesPricing(v);
    expect(r.state).toBe('CALCULATED');
    const a = v.lineDecisions[0]!;
    if (a.ruleChoice.kind !== 'SELECTED') throw Error('fixture');
    expect(a.ruleChoice.candidateRuleVersionRefs).toEqual([
      v.priceRules[0]!.versionRef,
    ]);
    for (const incompatible of [wrongUnit, wrongSide]) {
      denied('RULE_CHOICE_REQUIRED', {
        ...v,
        lineDecisions: [
          {
            ...a,
            ruleChoice: {
              ...a.ruleChoice,
              candidateRuleVersionRefs: [
                ...a.ruleChoice.candidateRuleVersionRefs,
                incompatible.versionRef,
              ],
              eligibilitySnapshot: {
                ...a.ruleChoice.eligibilitySnapshot,
                checkedPredicates: [
                  ...a.ruleChoice.eligibilitySnapshot.checkedPredicates,
                  {
                    ruleVersionRef: incompatible.versionRef,
                    segment: 'UNRESTRICTED',
                    category: 'UNRESTRICTED',
                    brand: 'UNRESTRICTED',
                  },
                ],
              },
            },
          },
          v.lineDecisions[1],
        ],
      });
    }
  });
  it('detaches once, rejects accessors and malformed rational or rounded scales', () => {
    const v = fixture();
    const first = calculateA02SalesPricing(v);
    const copy = structuredClone(v);
    const result = calculateA02SalesPricing(copy);
    expect(result).toEqual(first);
    expect(Object.isFrozen(result.scope.money)).toBe(true);
    const trap = { ...v };
    Object.defineProperty(trap, 'profile', {
      get: () => {
        throw Error('must not read getter');
      },
      enumerable: true,
    });
    denied('INVALID_EXACT_INPUT', trap);
    denied(
      'PRICE_METHOD_INVALID',
      fixture({
        prices: [markup(3, p('2', '4')), fixed(4, '20', 'BASE_AND_TOTAL')],
      }),
    );
    denied('ROUNDING_POLICY_UNRESOLVED', {
      ...v,
      profile: { ...v.profile, moneyScale: 65 },
    });
    denied(
      'ARITHMETIC_LIMIT',
      fixture({
        prices: [
          markup(3, p('9'.repeat(4097))),
          fixed(4, '20', 'BASE_AND_TOTAL'),
        ],
      }),
    );
  });
});
