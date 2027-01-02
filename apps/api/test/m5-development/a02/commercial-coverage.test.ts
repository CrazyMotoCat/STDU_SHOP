import { describe, expect, it } from 'vitest';
import type {
  CoveragePortion,
  SyntheticConfirmedPortion,
} from '../../../src/pricing/synthetic-economic-coverage.js';
import type { A02ChoiceReceipt, A02ProcurementInput } from './procurement.js';
import type {
  A02CommercialInput,
  A02CostAllocation,
  A02CostConfirmation,
  A02CostInput,
} from './commercial.js';
import {
  calculateA02CommercialCoverage,
  A02CommercialCoverageError,
  A02_C2_ALGORITHM,
  type A02CommercialCoverageInput,
  type A02ExplicitCoverage,
  type A02SellableContribution,
} from './commercial-coverage.js';
const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const p = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
const ROOT = id(1),
  DRAFT = id(2),
  TECH = id(3),
  SELLER = id(4),
  BASIS = id(5),
  PROC = id(6),
  PRODUCT = id(7),
  PRODUCT_VERSION = id(8),
  BINDING = id(9),
  PURCHASE = id(10),
  ACTOR = id(11),
  UNIT = id(12),
  A = id(13),
  B = id(14),
  D = id(15),
  C = id(16),
  WORK = id(17),
  SERVICE = id(18),
  DELIVERY = id(19),
  SERVICE_SOURCE = id(20),
  DELIVERY_SOURCE = id(21),
  FINISHED = id(22),
  S1 = id(23),
  S2 = id(24),
  G1 = id(25),
  G2 = id(26),
  V1 = id(27),
  V2 = id(28);
const AT = '2028-02-29T11:30:01.123456Z',
  RECORDED = '2028-02-29T12:00:00.654321Z',
  EXPIRY = '2028-03-01T12:00:00.000001Z';
const scope = {
  costingRef: ROOT,
  draftVersionRef: DRAFT,
  technicalBasisRef: TECH,
  sellerFinancialProfileVersionRef: SELLER,
  costBasisPolicyVersionRef: BASIS,
  currency: 'DST' as const,
};
const costRef = (n: number) => id(n * 100),
  versionRef = (n: number) => id(n * 100 + 1),
  link = (n: number) => ({
    costOccurrenceRef: costRef(n),
    costVersionRef: versionRef(n),
  });
const common = (n: number, economic: string) => ({
  ...link(n),
  currency: 'DST' as const,
  basisPolicyVersionRef: BASIS,
  coveredEconomicContributionRefs: [economic],
  basisOccurrenceRefs: [],
});
const confirm = (n: number): A02CostConfirmation => ({
  ...scope,
  ...link(n),
  receiptRef: id(n * 100 + 2),
  evidenceRef: id(999),
  confirmedBy: ACTOR,
  confirmedAt: RECORDED,
  reason: 'Explicit fictional cost basis',
});
const allocate = (
  n: number,
  line: string,
  amount: ReturnType<typeof p>,
  i = 0,
): A02CostAllocation => ({
  ...link(n),
  allocationRef: id(n * 100 + 40 + i),
  salesLineRef: line,
  amount,
  currency: 'DST',
  basisPolicyVersionRef: BASIS,
  evidenceRef: id(n * 100 + 50 + i),
});
function procurement(): A02ProcurementInput {
  const receipt: A02ChoiceReceipt = {
    receiptRef: PURCHASE,
    originalDraftVersionRef: DRAFT,
    costingRef: ROOT,
    technicalBasisRef: TECH,
    occurrenceRef: PROC,
    sellerFinancialProfileVersionRef: SELLER,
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
      sourceObservedAt: AT,
      recordedAt: RECORDED,
      expiresAt: EXPIRY,
      cutoffAt: EXPIRY,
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
      rateObservedAt: RECORDED,
      validity: {
        kind: 'EXPLICIT_UNTIL',
        policyVersionRef: id(45),
        validUntil: EXPIRY,
      },
    },
  };
  return {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    costingRef: ROOT,
    draftVersionRef: DRAFT,
    technicalBasisRef: TECH,
    sellerFinancialProfileVersionRef: SELLER,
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
function costing(): A02CommercialInput {
  const costs: A02CostInput[] = [
    {
      ...common(1, PROC),
      kind: 'PROCUREMENT',
      procurementOccurrenceRef: PROC,
      procurementBindingRef: BINDING,
      procurementReceiptRef: PURCHASE,
    },
    {
      ...common(2, WORK),
      kind: 'LABOR',
      confirmation: confirm(2),
      normVersionRef: id(2010),
      rateVersionRef: id(2011),
      quantityMode: 'COUNT_OF_OPERATIONS',
      normQuantity: '2',
      normUnitRef: UNIT,
      quantityUnitRef: UNIT,
      normHoursPerUnit: '1.5',
      complexityFactor: p('6', '5'),
      hourRate: '20',
    },
    {
      ...common(3, SERVICE),
      kind: 'FIXED_SERVICE',
      confirmation: confirm(3),
      priceBasis: 'LINE_TOTAL',
      amount: '10',
      rateAuthority: { kind: 'MANUAL_CONFIRMED' },
    },
    {
      ...common(4, DELIVERY),
      kind: 'LOGISTICS',
      confirmation: confirm(4),
      logisticsKind: 'DELIVERY',
      amount: '12',
      conditionVersionRef: id(4010),
    },
  ];
  return {
    kind: 'A02_COST_ALLOCATION_ONLY_V1',
    procurement: procurement(),
    basis: {
      ...scope,
      economicContributions: [
        {
          economicContributionRef: PROC,
          kind: 'PROCUREMENT',
          sourceOccurrenceRefs: [PROC],
        },
        {
          economicContributionRef: WORK,
          kind: 'WORK',
          sourceOccurrenceRefs: [PROC],
        },
        {
          economicContributionRef: SERVICE,
          kind: 'SERVICE',
          sourceOccurrenceRefs: [SERVICE_SOURCE],
        },
        {
          economicContributionRef: DELIVERY,
          kind: 'LOGISTICS',
          sourceOccurrenceRefs: [DELIVERY_SOURCE],
        },
      ],
      allocationRecipients: [
        { salesLineRef: A, kind: 'STANDARD' },
        { salesLineRef: B, kind: 'STANDARD' },
        { salesLineRef: D, kind: 'DELIVERY' },
      ],
    },
    costInputs: costs,
    allocations: [
      allocate(1, A, p('180')),
      allocate(2, A, p('72')),
      allocate(3, B, p('10')),
      allocate(4, D, p('12')),
    ],
    logisticsPlans: [
      {
        ...link(4),
        mode: 'SEPARATE_LINE',
        evidenceRef: id(4050),
        salesLineRefs: [D],
      },
    ],
  };
}
const contributionRef = (n: number) => id(5000 + n),
  portionRef = (n: number) => id(6000 + n),
  owned = (n: number) => ({ kind: 'COST_OWNED' as const, ...link(n) });
const confirmedFinished = {
  kind: 'CONFIRMED_FINISHED_PRODUCT' as const,
  evidenceRef: id(7000),
  confirmedBy: ACTOR,
  confirmedAt: RECORDED,
  reason: 'Explicit separate finished product anchor',
};
function part(
  n: number,
  c: number,
  amount: ReturnType<typeof p>,
  confirmedUnit: string,
  treatment: CoveragePortion['treatment'],
  line: string,
  start = p('0'),
  conversion?: CoveragePortion['conversion'],
): SyntheticConfirmedPortion {
  return {
    portionRef: portionRef(n),
    contributionRef: contributionRef(c),
    exactQuantity: amount,
    confirmedUnit,
    treatment,
    salesLineRef: line,
    coverageEvidenceRef: id(8000 + n),
    confirmedBy: ACTOR,
    confirmedAt: RECORDED,
    startQuantity: start,
    ...(conversion ? { conversion } : {}),
  };
}
function unpartition(v: SyntheticConfirmedPortion): CoveragePortion {
  const { startQuantity: _start, ...rest } = v;
  void _start;
  return rest;
}
function coverage(): A02ExplicitCoverage {
  const contributions: A02SellableContribution[] = [
    {
      sellableContributionRef: contributionRef(1),
      economicOccurrenceRef: PROC,
      kind: 'MATERIAL',
      sourceOccurrenceRefs: [PROC],
      exactQuantity: p('10'),
      confirmedUnit: 'PCS',
      confirmedPortions: [part(1, 1, p('10'), 'PCS', 'INCLUDED_IN_BUNDLE', A)],
      costOrigin: owned(1),
    },
    {
      sellableContributionRef: contributionRef(2),
      economicOccurrenceRef: WORK,
      kind: 'WORK',
      sourceOccurrenceRefs: [PROC],
      exactQuantity: p('2'),
      confirmedUnit: 'OPERATION',
      confirmedPortions: [
        part(2, 2, p('2'), 'OPERATION', 'INCLUDED_IN_BUNDLE', A),
      ],
      costOrigin: owned(2),
    },
    {
      sellableContributionRef: contributionRef(3),
      economicOccurrenceRef: FINISHED,
      kind: 'FINISHED_PRODUCT',
      sourceOccurrenceRefs: [PROC],
      exactQuantity: p('1'),
      confirmedUnit: 'CABINET',
      confirmedPortions: [part(3, 3, p('1'), 'CABINET', 'DIRECT_PRICED', A)],
      costOrigin: confirmedFinished,
    },
    {
      sellableContributionRef: contributionRef(4),
      economicOccurrenceRef: SERVICE,
      kind: 'SERVICE',
      sourceOccurrenceRefs: [SERVICE_SOURCE],
      exactQuantity: p('1'),
      confirmedUnit: 'SERVICE',
      confirmedPortions: [part(4, 4, p('1'), 'SERVICE', 'DIRECT_PRICED', B)],
      costOrigin: owned(3),
    },
    {
      sellableContributionRef: contributionRef(5),
      economicOccurrenceRef: DELIVERY,
      kind: 'SERVICE',
      sourceOccurrenceRefs: [DELIVERY_SOURCE],
      exactQuantity: p('1'),
      confirmedUnit: 'SERVICE',
      confirmedPortions: [part(5, 5, p('1'), 'SERVICE', 'DIRECT_PRICED', D)],
      costOrigin: owned(4),
    },
  ];
  return {
    kind: 'EXPLICIT',
    basis: {
      ...scope,
      technicalOccurrences: [
        {
          occurrenceRef: PROC,
          sellableContributionRefs: [
            contributionRef(1),
            contributionRef(2),
            contributionRef(3),
          ],
        },
        {
          occurrenceRef: SERVICE_SOURCE,
          sellableContributionRefs: [contributionRef(4)],
        },
        {
          occurrenceRef: DELIVERY_SOURCE,
          sellableContributionRefs: [contributionRef(5)],
        },
      ],
      contributions,
    },
    commercialCoveragePlan: {
      ...scope,
      portions: contributions.flatMap((x) =>
        x.confirmedPortions.map(unpartition),
      ),
    },
    salesLines: [
      {
        salesLineRef: A,
        sectionRef: S1,
        sourceOccurrenceRefs: [PROC],
        kind: 'BUNDLE',
        saleQuantity: '1',
        saleUnit: 'CABINET',
      },
      {
        salesLineRef: B,
        sectionRef: S1,
        sourceOccurrenceRefs: [SERVICE_SOURCE],
        kind: 'DIRECT',
        saleQuantity: '1',
        saleUnit: 'SERVICE',
      },
      {
        salesLineRef: D,
        sectionRef: S2,
        sourceOccurrenceRefs: [DELIVERY_SOURCE],
        kind: 'DIRECT',
        saleQuantity: '1',
        saleUnit: 'SERVICE',
      },
    ],
    sections: [
      { sectionRef: S1, salesLineRefs: [A, B] },
      { sectionRef: S2, salesLineRefs: [D] },
    ],
    quoteGroups: [
      { quoteGroupRef: G1, sectionRefs: [S1] },
      { quoteGroupRef: G2, sectionRefs: [S2] },
    ],
    projections: [
      { projectionRef: V1, salesLineRefs: [A, D] },
      { projectionRef: V2, salesLineRefs: [A, B] },
    ],
  };
}
function fixture(): A02CommercialCoverageInput & {
  coverage: A02ExplicitCoverage;
} {
  return {
    kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1',
    costing: costing(),
    coverage: coverage(),
  };
}
function editContribution(
  v: A02ExplicitCoverage,
  n: number,
  c: A02SellableContribution,
): A02ExplicitCoverage {
  const contributions = v.basis.contributions.map((x) =>
    x.sellableContributionRef === contributionRef(n) ? c : x,
  );
  return {
    ...v,
    basis: { ...v.basis, contributions },
    commercialCoveragePlan: {
      ...v.commercialCoveragePlan,
      portions: contributions.flatMap((x) =>
        x.confirmedPortions.map(unpartition),
      ),
    },
  };
}
function denied(code: A02CommercialCoverageError['code'], input: unknown) {
  let error: unknown;
  try {
    calculateA02CommercialCoverage(input);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(A02CommercialCoverageError);
  expect(error).toMatchObject({ code });
}
function splitFixture() {
  const v = fixture(),
    old = v.coverage.basis.contributions[0]!,
    conversion = {
      coverageEvidenceRef: id(9001),
      confirmedBy: ACTOR,
      confirmedAt: RECORDED,
      saleUnit: 'BOX',
      saleUnitsPerConfirmedUnit: p('1', '2'),
    };
  const edited = editContribution(v.coverage, 1, {
    ...old,
    confirmedPortions: [
      part(1, 1, p('4'), 'PCS', 'INCLUDED_IN_BUNDLE', A),
      part(6, 1, p('6'), 'PCS', 'DIRECT_PRICED', C, p('4'), conversion),
    ],
  });
  return {
    ...v,
    costing: {
      ...v.costing,
      basis: {
        ...v.costing.basis,
        allocationRecipients: [
          ...v.costing.basis.allocationRecipients,
          { salesLineRef: C, kind: 'STANDARD' as const },
        ],
      },
      allocations: [
        ...v.costing.allocations.filter(
          (a) => a.costOccurrenceRef !== costRef(1),
        ),
        allocate(1, A, p('72')),
        allocate(1, C, p('108'), 1),
      ],
    },
    coverage: {
      ...edited,
      salesLines: [
        ...edited.salesLines,
        {
          salesLineRef: C,
          sectionRef: S1,
          sourceOccurrenceRefs: [PROC],
          kind: 'DIRECT' as const,
          saleQuantity: '3',
          saleUnit: 'BOX',
        },
      ],
      sections: [
        { sectionRef: S1, salesLineRefs: [A, B, C] },
        { sectionRef: S2, salesLineRefs: [D] },
      ],
      projections: [
        { projectionRef: V1, salesLineRefs: [A, C, D] },
        { projectionRef: V2, salesLineRefs: [C, B] },
      ],
    },
  };
}

describe('A02-C2 bound sellable partitions and non-additive exact views', () => {
  it('recomputes exact C1 costs once, preserves trusted finished/material/work/standalone delivery provenance', () => {
    const out = calculateA02CommercialCoverage(fixture());
    expect(out.state).toBe('CALCULATED');
    expect(out.algorithmVersion).toBe(A02_C2_ALGORITHM);
    expect(out.coverageState).toBe('VALIDATED');
    expect(out.scope.exactCost).toEqual(p('274'));
    expect(out.costResult.costLines.map((x) => x.exactCost)).toEqual([
      p('180'),
      p('72'),
      p('10'),
      p('12'),
    ]);
    expect(out.coverage?.sections.map((x) => x.exactCost)).toEqual([
      p('262'),
      p('12'),
    ]);
    expect(out.coverage?.quoteGroups.map((x) => x.exactCost)).toEqual([
      p('262'),
      p('12'),
    ]);
    expect(out.coverage?.projections.map((x) => [x.kind, x.exactCost])).toEqual(
      [
        ['NON_ADDITIVE', p('264')],
        ['NON_ADDITIVE', p('262')],
      ],
    );
    expect(
      out.coverage?.portions.map((x) => [
        x.economicOccurrenceRef,
        x.costOrigin.kind,
        x.startQuantity,
      ]),
    ).toEqual([
      [PROC, 'COST_OWNED', p('0')],
      [WORK, 'COST_OWNED', p('0')],
      [FINISHED, 'CONFIRMED_FINISHED_PRODUCT', p('0')],
      [SERVICE, 'COST_OWNED', p('0')],
      [DELIVERY, 'COST_OWNED', p('0')],
    ]);
    expect(out.coverage?.additiveSalesLineRefs).toEqual([A, B, D]);
    for (const key of [
      'readyForQuote',
      'salePrice',
      'rounded',
      'discount',
      'markup',
      'margin',
      'tax',
      'approval',
    ])
      expect(JSON.stringify(out)).not.toContain(key);
  });
  it('a confirmed material interval can be divided between bundle and direct line with independent directed sale conversion; costs are not re-extended', () => {
    const out = calculateA02CommercialCoverage(splitFixture());
    expect(out.scope.exactCost).toEqual(p('274'));
    expect(
      out.costResult.recipientCosts.map((x) => [x.salesLineRef, x.exactCost]),
    ).toEqual([
      [A, p('144')],
      [B, p('10')],
      [D, p('12')],
      [C, p('108')],
    ]);
    const direct = out.coverage?.portions.find(
      (x) => x.portionRef === portionRef(6),
    );
    expect(direct).toMatchObject({
      startQuantity: p('4'),
      exactQuantity: p('6'),
      salesLineRef: C,
      conversion: { saleUnit: 'BOX', saleUnitsPerConfirmedUnit: p('1', '2') },
    });
    expect(out.coverage?.projections.map((x) => x.exactCost)).toEqual([
      p('264'),
      p('118'),
    ]);
  });
  it('rejects overlapping or gapped trusted partitions, uncovered/minted/duplicated plan portions and changed confirmation', () => {
    const v = splitFixture(),
      old = v.coverage.basis.contributions[0]!,
      part2 = old.confirmedPortions[1]!;
    for (const start of [p('3'), p('5')])
      denied('SALES_LINE_COVERAGE_MISMATCH', {
        ...v,
        coverage: editContribution(v.coverage, 1, {
          ...old,
          confirmedPortions: [
            old.confirmedPortions[0]!,
            { ...part2, startQuantity: start },
          ],
        }),
      });
    const plan = v.coverage.commercialCoveragePlan;
    for (const portions of [
      plan.portions.slice(1),
      [...plan.portions, plan.portions[0]!],
      [
        ...plan.portions.slice(0, -1),
        { ...plan.portions.at(-1)!, portionRef: id(99999) },
      ],
      [
        { ...plan.portions[0]!, confirmedBy: id(77777) },
        ...plan.portions.slice(1),
      ],
    ])
      denied('SALES_LINE_COVERAGE_MISMATCH', {
        ...v,
        coverage: {
          ...v.coverage,
          commercialCoveragePlan: { ...plan, portions },
        },
      });
  });
  it('direct quantities and units must match explicitly directed witnessed conversion, not the billed pack count or fabricated quantity', () => {
    const v = splitFixture();
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        salesLines: v.coverage.salesLines.map((x) =>
          x.salesLineRef === C ? { ...x, saleQuantity: '6' } : x,
        ),
      },
    });
    const base = fixture(),
      old = base.coverage.basis.contributions[0]!;
    const falseUse = {
      ...old,
      exactQuantity: p('12'),
      confirmedPortions: [
        { ...old.confirmedPortions[0]!, exactQuantity: p('12') },
      ],
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...base,
      coverage: editContribution(base.coverage, 1, falseUse),
    });
    const badRef = {
      ...old,
      confirmedUnit: 'PACK',
      confirmedPortions: [
        { ...old.confirmedPortions[0]!, confirmedUnit: 'PACK' },
      ],
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...base,
      coverage: editContribution(base.coverage, 1, badRef),
    });
  });
  it('cost ownership root, economic source, version and C1 recipient allocation must match independently; finished anchor cannot become own cost', () => {
    const v = fixture(),
      old = v.coverage.basis.contributions[0]!;
    for (const bad of [
      { ...old, costOrigin: { ...owned(1), costVersionRef: id(9999) } },
      { ...old, costOrigin: owned(2) },
      { ...old, economicOccurrenceRef: id(9988) },
      { ...old, costOrigin: confirmedFinished },
    ])
      denied('SALES_LINE_COVERAGE_MISMATCH', {
        ...v,
        coverage: editContribution(v.coverage, 1, bad),
      });
    const finished = v.coverage.basis.contributions[2]!;
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: editContribution(v.coverage, 3, {
        ...finished,
        costOrigin: owned(1),
      }),
    });
    const misplaced = {
      ...v,
      costing: {
        ...v.costing,
        allocations: v.costing.allocations.map((a) =>
          a.costOccurrenceRef === costRef(1) ? { ...a, salesLineRef: B } : a,
        ),
      },
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', misplaced);
  });
  it('cannot silently exclude a required material, mint economic duplicates or add sales recipients', () => {
    const v = fixture(),
      first = v.coverage.basis.contributions[0]!,
      without = v.coverage.basis.contributions.slice(1);
    const hidden = {
      ...v,
      coverage: {
        ...v.coverage,
        basis: {
          ...v.coverage.basis,
          contributions: without,
          technicalOccurrences: v.coverage.basis.technicalOccurrences.map(
            (o) =>
              o.occurrenceRef === PROC
                ? {
                    ...o,
                    sellableContributionRefs: o.sellableContributionRefs.filter(
                      (r) => r !== first.sellableContributionRef,
                    ),
                  }
                : o,
          ),
        },
        commercialCoveragePlan: {
          ...v.coverage.commercialCoveragePlan,
          portions: v.coverage.commercialCoveragePlan.portions.slice(1),
        },
      },
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', hidden);
    const clone = {
      ...first,
      sellableContributionRef: id(9999),
      confirmedPortions: [
        {
          ...first.confirmedPortions[0]!,
          portionRef: id(9998),
          contributionRef: id(9999),
        },
      ],
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        basis: {
          ...v.coverage.basis,
          contributions: [...v.coverage.basis.contributions, clone],
        },
      },
    });
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        salesLines: [
          ...v.coverage.salesLines,
          { ...v.coverage.salesLines[1]!, salesLineRef: C },
        ],
      },
    });
  });
  it('standalone DELIVERY requires a genuine cost-owned logistics service anchor, not an ordinary service', () => {
    const v = fixture(),
      delivery = v.coverage.basis.contributions[4]!;
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: editContribution(v.coverage, 5, {
        ...delivery,
        costOrigin: owned(3),
      }),
    });
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: editContribution(v.coverage, 5, { ...delivery, kind: 'WORK' }),
    });
    const v2 = {
      ...v,
      costing: {
        ...v.costing,
        basis: {
          ...v.costing.basis,
          allocationRecipients: v.costing.basis.allocationRecipients.map((r) =>
            r.salesLineRef === D ? { ...r, kind: 'STANDARD' as const } : r,
          ),
        },
        logisticsPlans: v.costing.logisticsPlans.map((l) => ({
          ...l,
          mode: 'INCLUDED_ALLOCATIONS' as const,
        })),
      },
    };
    denied('SALES_LINE_COVERAGE_MISMATCH', v2);
  });
  it('each additive line occurs in one section/quote group; duplicate/missing group members and duplicate projection members deny', () => {
    const v = fixture();
    for (const sections of [
      [
        { sectionRef: S1, salesLineRefs: [A, B, D] },
        { sectionRef: S2, salesLineRefs: [D] },
      ],
      [
        { sectionRef: S1, salesLineRefs: [A] },
        { sectionRef: S2, salesLineRefs: [D] },
      ],
    ])
      denied('SALES_LINE_COVERAGE_MISMATCH', {
        ...v,
        coverage: { ...v.coverage, sections },
      });
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        quoteGroups: [
          { quoteGroupRef: G1, sectionRefs: [S1, S2] },
          { quoteGroupRef: G2, sectionRefs: [S2] },
        ],
      },
    });
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        projections: [{ projectionRef: V1, salesLineRefs: [A, A] }],
      },
    });
  });
  it('explicit unknown coverage retains only internal C1 result, and incomplete procurement has no combined total or affected view', () => {
    const v = fixture();
    const unknown = calculateA02CommercialCoverage({
      ...v,
      coverage: {
        kind: 'UNKNOWN',
        scope,
        evidenceRef: id(777),
        reason: 'Independent sellable basis unresolved',
      },
    });
    expect(unknown.state).toBe('INCOMPLETE');
    expect(unknown.coverageState).toBe('UNKNOWN');
    expect(unknown.coverage).toBeNull();
    expect(unknown.scope.exactCost).toBeNull();
    expect(unknown.costResult.scope.exactCost).toEqual(p('274'));
    const q = v.costing.procurement.occurrences[0]!;
    const partial = calculateA02CommercialCoverage({
      ...v,
      costing: {
        ...v.costing,
        procurement: {
          ...v.costing.procurement,
          occurrences: [{ ...q, choice: { kind: 'UNKNOWN' } }],
        },
        costInputs: v.costing.costInputs.map((c) =>
          c.kind === 'PROCUREMENT' ? { ...c, procurementReceiptRef: null } : c,
        ),
      },
    });
    expect(partial.state).toBe('INCOMPLETE');
    expect(partial.coverageState).toBe('VALIDATED');
    expect(partial.scope.exactCost).toBeNull();
    expect(partial.coverage?.sections.map((s) => s.exactCost)).toEqual([
      null,
      p('12'),
    ]);
    expect(partial.coverage?.projections.map((s) => s.exactCost)).toEqual([
      null,
      null,
    ]);
  });
  it('strict closed shape, scope and bounded snapshots; underlying C1 conflict not swallowed', () => {
    const v = fixture();
    denied('SALES_LINE_COVERAGE_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        basis: { ...v.coverage.basis, draftVersionRef: id(9000) },
      },
    });
    denied('CURRENCY_OR_BASIS_MISMATCH', {
      ...v,
      coverage: {
        ...v.coverage,
        commercialCoveragePlan: {
          ...v.coverage.commercialCoveragePlan,
          costBasisPolicyVersionRef: id(9000),
        },
      },
    });
    denied('ALLOCATION_MISMATCH', {
      ...v,
      costing: {
        ...v.costing,
        allocations: v.costing.allocations.map((a) =>
          a.costOccurrenceRef === costRef(1) ? { ...a, amount: p('179') } : a,
        ),
      },
    });
    for (const malformed of [
      null,
      {},
      [],
      { ...v, ready: true },
      { ...v, coverage: { ...v.coverage, price: '1' } },
      { ...v, coverage: { ...v.coverage, projections: Array(1) } },
    ])
      denied('INVALID_EXACT_INPUT', malformed);
    denied('ARITHMETIC_LIMIT', {
      ...v,
      coverage: {
        ...v.coverage,
        basis: {
          ...v.coverage.basis,
          contributions: Array.from(
            { length: 65 },
            () => v.coverage.basis.contributions[0],
          ),
        },
      },
    });
    let accesses = 0;
    const bad = Object.defineProperty({ ...v.costing }, 'basis', {
      enumerable: true,
      get() {
        accesses++;
        return v.costing.basis;
      },
    });
    denied('INVALID_EXACT_INPUT', { ...v, costing: bad });
    expect(accesses).toBe(0);
    const out = calculateA02CommercialCoverage(v),
      encoded = JSON.stringify(out);
    (v.coverage.commercialCoveragePlan.portions as CoveragePortion[]).pop();
    expect(JSON.stringify(out)).toBe(encoded);
    expect(Object.isFrozen(out.coverage?.portions)).toBe(true);
    expect(Object.isFrozen(out.coverage?.portions[0]?.exactQuantity)).toBe(
      true,
    );
  });
});
