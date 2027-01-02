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
import { createHash } from 'node:crypto';
import {
  evaluateA03MarginControl,
  type A03MarginInput,
} from '../a03/margin-assessment.js';
import {
  evaluateA04QuoteDraft,
  evaluateA04QuoteApproval,
  A04_QUOTE_ALGORITHM,
  type A04QuoteDraftInput,
  type A04QuoteApprovalInput,
  type A04DisplayRefs,
  A04QuoteError,
} from './quote-projection.js';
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
  SET = id(3002);
const CALCULATED = '2028-02-29T12:00:00.654322Z',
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
const CAPTURED = '2028-02-29T12:00:00.654325Z',
  APPROVED = '2028-02-29T12:00:00.654326Z',
  EXPIRES = '2028-03-01T10:00:00.000001Z';
const INQUIRY = id(4000),
  PACKAGE = id(4001),
  QUOTE = id(4002),
  ENGINEER = id(4003),
  WITNESS = id(4004),
  QSELLER = id(4005),
  TERMS = id(4006),
  DISPLAY = id(4007),
  PART_A = id(4008),
  PART_B = id(4009);
const proof = {
  ...valid,
  confirmedBy: id(4010),
  confirmedAt: START,
  evidenceRef: id(4011),
};
function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v !== null && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map(
          (k) =>
            JSON.stringify(k) + ':' + stable((v as Record<string, unknown>)[k]),
        )
        .join(',') +
      '}'
    );
  return JSON.stringify(v);
}
const digest = (v: unknown) =>
  createHash('sha256').update(stable(v)).digest('hex');
const fulfilled = (sales = fixture()) =>
  marginInput(sales, [p('0'), p('0'), p('0'), p('0')]);
function displayMap(
  d: Pick<A04QuoteDraftInput, 'intent' | 'displayWitness'>,
  base: number,
): A04DisplayRefs {
  return {
    quoteRef: id(base),
    parts: d.intent.parts.map((x, i) => ({
      partRef: x.partRef,
      displayRef: id(base + 1 + i),
    })),
    sections: d.displayWitness.sections.map((x, i) => ({
      sectionRef: x.sectionRef,
      displayRef: id(base + 100 + i),
    })),
    lines: d.displayWitness.lines.map((x, i) => ({
      salesLineRef: x.salesLineRef,
      displayRef: id(base + 200 + i),
    })),
  };
}
function quoteInput(
  mi = fulfilled(),
  presentation: A04QuoteDraftInput['intent']['presentation'] = 'LINE',
): A04QuoteDraftInput {
  const cov = mi.sales.composition.coverage;
  if (cov.kind !== 'EXPLICIT') throw Error('fixture coverage');
  const technicalBasisDigest = digest({ TECH });
  const occurrences = mi.sales.composition.costing.procurement.occurrences.map(
    ({
      occurrenceRef,
      ordinal,
      productRef,
      productVersionRef,
      quantity,
      requestedUnit,
    }) => ({
      occurrenceRef,
      ordinal,
      productRef,
      productVersionRef,
      quantity,
      requestedUnit,
    }),
  );
  const context = {
    inquiryRef: INQUIRY,
    costingRef: ROOT,
    draftVersionRef: DRAFT,
    calculationVersionRef: CALC,
    assessmentVersionRef: id(4012),
    costingGeneration: 2,
    technicalBasisRef: TECH,
    technicalBasisDigest,
    compositionPlanVersionRef: id(4013),
    pricingPlanVersionRef: id(4014),
    salesInputDigest: digest(mi.sales),
    marginInputDigest: digest(mi),
    assessmentDigest: digest(evaluateA03MarginControl(mi).assessment),
  };
  const intent = {
    managerRef: ACTOR,
    capturedAt: CAPTURED,
    expiresAt: EXPIRES,
    presentation,
    detailSectionRefs: presentation === 'MIXED' ? [SECTION_A] : [],
    parts: [
      { partRef: PART_A, sectionRefs: [SECTION_A] },
      { partRef: PART_B, sectionRefs: [SECTION_B] },
    ],
    selectedTermsVersionRef: TERMS,
    selectedTermsEvidenceRef: id(4015),
    reason: 'Explicit fictional private quote',
  };
  const displayWitness: A04QuoteDraftInput['displayWitness'] = {
    ...proof,
    kind: 'TEST_ONLY_DISPLAY_BASIS',
    versionRef: DISPLAY,
    sellerQuoteProfileVersionRef: QSELLER,
    technicalBasisRef: TECH,
    compositionPlanVersionRef: context.compositionPlanVersionRef,
    compositionInputDigest: digest(mi.sales.composition),
    sections: cov.sections.map((x, i) => ({
      sectionRef: x.sectionRef,
      title: i === 0 ? 'TEST_ONLY Equipment' : 'TEST_ONLY Service',
      evidenceRef: id(4020 + i),
    })),
    lines: cov.salesLines.map((x, i) => ({
      salesLineRef: x.salesLineRef,
      sectionRef: x.sectionRef,
      title: i === 0 ? 'TEST_ONLY Material' : 'TEST_ONLY Work',
      quantity: x.saleQuantity,
      confirmedUnit: x.saleUnit,
      displayUnitLabel:
        i === 0 ? 'TEST_ONLY Pieces' : 'TEST_ONLY Service units',
      evidenceRef: id(4030 + i),
    })),
  };
  return {
    kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
    packageRef: PACKAGE,
    quoteDraftRef: QUOTE,
    quoteDraftNo: 1,
    parentDraftRef: null,
    predecessorRevisionRef: null,
    context,
    marginInput: mi,
    technicalWitness: {
      kind: 'M5_TEST_OWNED_WHOLE_BASIS',
      witnessVersionRef: WITNESS,
      inquiryRef: INQUIRY,
      technicalBasisRef: TECH,
      technicalBasisDigest,
      occurrences,
      membershipDigest: digest(occurrences),
      engineerRef: ENGINEER,
      evidenceRef: id(4040),
      confirmedAt: START,
      reason: 'Explicit fictional whole technical membership',
      ...valid,
    },
    sellerProfile: {
      ...proof,
      kind: 'TEST_ONLY_SELLER_QUOTE_PROFILE',
      versionRef: QSELLER,
      sellerRef: SELLER,
      profileVersionRef: PROFILE,
      costBasisPolicyVersionRef: BASIS,
      currency: 'DST',
      legalIdentityVersionRef: id(4041),
      bankDetailsVersionRef: id(4042),
      displayName: 'TEST_ONLY Seller Alpha',
      legalLabel: 'TEST_ONLY Fictional legal label',
      bankLabel: 'TEST_ONLY Fictional bank label',
      componentLabel: 'TEST_ONLY Fictional component',
    },
    termsWitness: {
      ...proof,
      kind: 'TEST_ONLY_TERMS',
      versionRef: TERMS,
      sellerQuoteProfileVersionRef: QSELLER,
      publicTerms: 'TEST_ONLY Fictional terms Alpha',
      evidenceRef: intent.selectedTermsEvidenceRef,
    },
    displayWitness,
    intent,
    displayRefs: displayMap({ intent, displayWitness }, 5000),
  };
}
function approval(d = quoteInput()): A04QuoteApprovalInput {
  return {
    kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
    draft: d,
    expectedDraftDigest: evaluateA04QuoteDraft(d).draftDigest,
    approvalRef: id(4050),
    revisionNo: d.predecessorRevisionRef === null ? 1 : 2,
    approvedBy: ACTOR,
    approvedAt: APPROVED,
    currentContext: d.context,
    displayRefs: displayMap(d, 6000),
  };
}
describe('A04 synthetic private quote witness', () => {
  it('projects exact rounded sale amounts, parts and opaque references only', () => {
    const d = quoteInput(),
      r = evaluateA04QuoteDraft(d),
      out = r.projection;
    expect(r.fullDomainState).toBe('INCOMPLETE');
    expect(r.liveBlockingIssues).toEqual([
      'TECHNICAL_BASIS_UNAVAILABLE',
      'SELLER_QUOTE_PROFILE_INCOMPLETE',
    ]);
    expect(out.totals).toEqual({
      baseMinor: '24500',
      componentMinor: '2813',
      totalMinor: '27313',
      base: '245.00',
      component: '28.13',
      total: '273.13',
    });
    expect(out.parts.map((x) => x.money.totalMinor)).toEqual(['25313', '2000']);
    expect(out.sections.map((x) => x.mode)).toEqual(['DETAIL', 'DETAIL']);
    expect(r.projectionDigest).toBe(digest(out));
    expect(r.draftDigest).toBe(
      digest({
        algorithmVersion: A04_QUOTE_ALGORITHM,
        draft: d,
        projectionDigest: r.projectionDigest,
      }),
    );
    const serialized = JSON.stringify(out);
    for (const key of [
      ROOT,
      PROC,
      PRODUCT,
      PROFILE,
      PURCHASE,
      ACTOR,
      ENGINEER,
      INQUIRY,
      SECTION_A,
      A,
      PART_A,
      'costBasis',
      'margin',
      'token',
      'sourceObservedAt',
      'bankDetailsVersionRef',
    ])
      expect(serialized).not.toContain(key);
    expect(Object.isFrozen(out.sections)).toBe(true);
  });
  it('omits detail from summary rather than merely hiding it', () => {
    for (const presentation of ['SUMMARY', 'MIXED'] as const) {
      const out = evaluateA04QuoteDraft(
        quoteInput(fulfilled(), presentation),
      ).projection;
      expect(out.totals.totalMinor).toBe('27313');
      expect(out.sections.map((x) => Object.hasOwn(x, 'lines'))).toEqual(
        presentation === 'SUMMARY' ? [false, false] : [true, false],
      );
    }
  });
  it('binds immutable approval to exact earlier draft, separate opaque refs and context', () => {
    const a = approval(),
      r = evaluateA04QuoteApproval(a);
    expect(r.projection.revisionNo).toBe(1);
    expect(r.draftDigest).toBe(a.expectedDraftDigest);
    expect(r.approvalDigest).toBe(
      digest({
        algorithmVersion: A04_QUOTE_ALGORITHM,
        approval: a,
        projectionDigest: r.projectionDigest,
      }),
    );
    expect(r.projection.quoteRef).not.toBe(a.draft.displayRefs.quoteRef);
    expect(evaluateA04QuoteApproval(structuredClone(a))).toEqual(r);
    expect(() =>
      evaluateA04QuoteApproval({ ...a, expectedDraftDigest: '0'.repeat(64) }),
    ).toThrow('CALCULATION_CONFLICT');
    expect(() =>
      evaluateA04QuoteApproval({
        ...a,
        currentContext: { ...a.currentContext, costingGeneration: 3 },
      }),
    ).toThrow('CALCULATION_CONFLICT');
    expect(() =>
      evaluateA04QuoteApproval({ ...a, approvedBy: ENGINEER }),
    ).toThrow('CALCULATION_CONFLICT');
    expect(() =>
      evaluateA04QuoteApproval({ ...a, displayRefs: a.draft.displayRefs }),
    ).toThrow(A04QuoteError);
    expect(() =>
      evaluateA04QuoteApproval({ ...a, approvedAt: EXPIRES }),
    ).toThrow('QUOTE_TERMS_UNRESOLVED');
  });
  it('rejects duplicate parts, mapping alias, display leaks and mismatched quantity', () => {
    const d = quoteInput();
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        intent: {
          ...d.intent,
          parts: [
            d.intent.parts[0],
            { partRef: PART_B, sectionRefs: [SECTION_A] },
          ],
        },
      }),
    ).toThrow(A04QuoteError);
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        displayRefs: { ...d.displayRefs, quoteRef: ROOT },
      }),
    ).toThrow(A04QuoteError);
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        displayWitness: {
          ...d.displayWitness,
          lines: d.displayWitness.lines.map((x) => ({
            ...x,
            title: 'TEST_ONLY ' + PROC,
          })),
        },
      }),
    ).toThrow(A04QuoteError);
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        displayWitness: {
          ...d.displayWitness,
          lines: d.displayWitness.lines.map((x) => ({
            ...x,
            quantity: '1000',
          })),
        },
      }),
    ).toThrow('SALES_LINE_COVERAGE_MISMATCH');
  });
  it('rejects technical, seller, terms and assessment authority mismatches', () => {
    const d = quoteInput();
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        technicalWitness: {
          ...d.technicalWitness,
          kind: 'SINGLE_EXTRACTION_RUN',
        },
      }),
    ).toThrow('TECHNICAL_BASIS_UNAVAILABLE');
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        technicalWitness: { ...d.technicalWitness, engineerRef: ACTOR },
      }),
    ).toThrow('TECHNICAL_BASIS_CHANGED');
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        technicalWitness: {
          ...d.technicalWitness,
          membershipDigest: '0'.repeat(64),
        },
      }),
    ).toThrow('TECHNICAL_BASIS_CHANGED');
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        sellerProfile: { ...d.sellerProfile, sellerRef: id(9000) },
      }),
    ).toThrow('SELLER_PROFILE_CHANGED');
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        termsWitness: { ...d.termsWitness, evidenceRef: id(9001) },
      }),
    ).toThrow('QUOTE_TERMS_UNRESOLVED');
    expect(() =>
      evaluateA04QuoteDraft({
        ...d,
        context: { ...d.context, assessmentDigest: '0'.repeat(64) },
      }),
    ).toThrow('CALCULATION_CONFLICT');
  });
  it('never promotes below-threshold, unknown policy or partial economics', () => {
    expect(() => evaluateA04QuoteDraft(quoteInput(marginInput()))).toThrow(
      'MARGIN_EXCEPTION_REQUIRED',
    );
    expect(() =>
      evaluateA04QuoteDraft(
        quoteInput({ ...fulfilled(), policySelection: unknown, checkRefs: [] }),
      ),
    ).toThrow('MARGIN_POLICY_UNRESOLVED');
    expect(() =>
      evaluateA04QuoteDraft(
        quoteInput(marginInput(fixture({ partial: true }), undefined, false)),
      ),
    ).toThrow(A04QuoteError);
  });
  it('rejects earlier procurement expiry at exact equality even after valid calculation', () => {
    const sales = fixture(),
      proc = sales.composition.costing.procurement;
    const changed: A02SalesPricingInput = {
      ...sales,
      composition: {
        ...sales.composition,
        costing: {
          ...sales.composition.costing,
          procurement: {
            ...proc,
            occurrences: proc.occurrences.map((o) =>
              o.choice.kind === 'A02_CHOICE'
                ? {
                    ...o,
                    choice: {
                      ...o.choice,
                      receipt: {
                        ...o.choice.receipt,
                        source: {
                          ...o.choice.receipt.source,
                          expiresAt: CAPTURED,
                          cutoffAt: CAPTURED,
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
    expect(() => evaluateA04QuoteDraft(quoteInput(fulfilled(changed)))).toThrow(
      'RECALCULATE_REQUIRED',
    );
  });
  it('retains existing rounding and ordered discount results at zero and sixty-four decimals', () => {
    for (const scale of [0, 64]) {
      const mi = fulfilled(
        fixture({
          scale,
          treatments: [included(1), noCharge(2)],
          prices: [target(3), fixed(4, '20', 'BASE_AND_TOTAL')],
          stages: [
            discountPercent(1, 0, [A], p('1', '10')),
            discountFixed(
              2,
              1,
              'TOTAL',
              [{ salesLineRef: A, amount: p('1') }],
              p('1'),
            ),
          ],
        }),
      );
      const out = evaluateA04QuoteDraft(quoteInput(mi)).projection;
      expect(out.totals).toEqual(
        evaluateA03MarginControl(mi).salesResult.scope.money,
      );
      expect(out.scale).toBe(scale);
    }
  });
  it('rejects accessors without invoking user code', () => {
    let invoked = false;
    const d = quoteInput();
    const hostile = Object.defineProperty({ ...d }, 'packageRef', {
      enumerable: true,
      get() {
        invoked = true;
        return PACKAGE;
      },
    });
    expect(() => evaluateA04QuoteDraft(hostile)).toThrow('INVALID_EXACT_INPUT');
    expect(invoked).toBe(false);
  });
});
