import { describe, expect, it } from 'vitest';
import type {
  A02ChoiceReceipt,
  A02Occurrence,
  A02ProcurementInput,
} from './procurement.js';
import {
  calculateA02CommercialCosting,
  A02CommercialError,
  A02_COMMERCIAL_ALGORITHM,
  type A02CommercialInput,
  type A02CostInput,
  type A02CostAllocation,
  type A02EconomicContribution,
  type A02LogisticsPlan,
  type A02CostConfirmation,
} from './commercial.js';
const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const pair = (numerator: string, denominator = '1') => ({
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
  D = id(15);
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
      offerRef: id(20),
      offerRevisionRef: id(21),
      supplierRef: id(22),
      supplierVersionRef: id(23),
      effectiveMatchRef: id(24),
      monetaryBasisRevisionRef: id(21),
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
      receiptRef: id(25),
      evidenceRef: id(30),
      requestedUnit: 'PCS',
      priceUnit: 'PACK',
      priceUnitsPerRequestedUnit: pair('1', '4'),
    },
    billingConfirmation: {
      kind: 'MINIMUM_AND_MULTIPLE',
      receiptRef: id(26),
      evidenceRef: id(31),
      minimumPriceUnits: '0',
      multiplePriceUnits: '1',
    },
    amountBasisConfirmation: {
      operation: 'WHOLE_QUOTED',
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      receiptRef: id(27),
      evidenceRef: id(32),
      costBasisPolicyVersionRef: BASIS,
    },
    fxConfirmation: {
      kind: 'EXPLICIT_FX',
      receiptRef: id(28),
      evidenceRef: id(33),
      fromCurrency: 'SRC',
      toCurrency: 'DST',
      targetUnitsPerSourceUnit: pair('2'),
      sourceRef: id(34),
      rateObservedAt: RECORDED,
      validity: {
        kind: 'EXPLICIT_UNTIL',
        policyVersionRef: id(35),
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
const costRef = (n: number) => id(100 * n),
  versionRef = (n: number) => id(100 * n + 1),
  econRef = (n: number) => (n === 1 ? PROC : id(100 * n + 2));
const link = (n: number) => ({
  costOccurrenceRef: costRef(n),
  costVersionRef: versionRef(n),
});
const costCommon = (n: number) => ({
  ...link(n),
  basisPolicyVersionRef: BASIS,
  currency: 'DST' as const,
  coveredEconomicContributionRefs: [econRef(n)],
  basisOccurrenceRefs: [],
});
const confirmation = (n: number): A02CostConfirmation => ({
  ...scope,
  ...link(n),
  receiptRef: id(100 * n + 3),
  evidenceRef: id(999),
  confirmedBy: ACTOR,
  confirmedAt: RECORDED,
  reason: 'Explicit fictional cost basis',
});
const expected = (
  n: number,
  kind: A02EconomicContribution['kind'],
  sources: readonly string[] = [PROC],
): A02EconomicContribution => ({
  economicContributionRef: econRef(n),
  kind,
  sourceOccurrenceRefs: sources,
});
const purchase = () => ({
  ...costCommon(1),
  kind: 'PROCUREMENT' as const,
  procurementOccurrenceRef: PROC,
  procurementBindingRef: BINDING,
  procurementReceiptRef: PURCHASE,
});
const labor = () => ({
  ...costCommon(2),
  confirmation: confirmation(2),
  kind: 'LABOR' as const,
  normVersionRef: id(240),
  rateVersionRef: id(241),
  quantityMode: 'COUNT_OF_OPERATIONS' as const,
  normQuantity: '2',
  normUnitRef: UNIT,
  quantityUnitRef: UNIT,
  normHoursPerUnit: '1.5',
  complexityFactor: pair('6', '5'),
  hourRate: '20',
});
const overhead = () => ({
  ...costCommon(3),
  confirmation: confirmation(3),
  kind: 'OVERHEAD' as const,
  method: 'EXPLICIT_RATE' as const,
  policyVersionRef: id(340),
  rateFraction: pair('1', '10'),
  basisOccurrenceRefs: [link(1), link(2)],
});
const logistics = () => ({
  ...costCommon(4),
  confirmation: confirmation(4),
  kind: 'LOGISTICS' as const,
  logisticsKind: 'DELIVERY' as const,
  amount: '12',
  conditionVersionRef: id(440),
});
const service = () => ({
  ...costCommon(5),
  confirmation: confirmation(5),
  kind: 'FIXED_SERVICE' as const,
  priceBasis: 'LINE_TOTAL' as const,
  amount: '10',
  rateAuthority: { kind: 'MANUAL_CONFIRMED' as const },
});
function allocate(
  n: number,
  recipient: string,
  amount: ReturnType<typeof pair>,
  idx = 0,
): A02CostAllocation {
  return {
    ...link(n),
    allocationRef: id(100 * n + 50 + idx),
    salesLineRef: recipient,
    amount,
    currency: 'DST',
    basisPolicyVersionRef: BASIS,
    evidenceRef: id(100 * n + 60 + idx),
  };
}
function plan(
  n: number,
  mode: A02LogisticsPlan['mode'],
  ...salesLineRefs: string[]
): A02LogisticsPlan {
  return { ...link(n), mode, evidenceRef: id(100 * n + 70), salesLineRefs };
}
function fixture(): A02CommercialInput {
  return {
    kind: 'A02_COST_ALLOCATION_ONLY_V1',
    procurement: procurement(),
    basis: {
      ...scope,
      economicContributions: [
        expected(1, 'PROCUREMENT'),
        expected(2, 'WORK'),
        expected(3, 'OVERHEAD'),
        expected(4, 'LOGISTICS'),
        expected(5, 'SERVICE'),
      ],
      allocationRecipients: [
        { salesLineRef: A, kind: 'STANDARD' },
        { salesLineRef: B, kind: 'STANDARD' },
      ],
    },
    costInputs: [purchase(), labor(), overhead(), logistics(), service()],
    allocations: [
      allocate(1, A, pair('180')),
      allocate(2, A, pair('72')),
      allocate(3, A, pair('126', '5')),
      allocate(4, A, pair('12')),
      allocate(5, B, pair('10')),
    ],
    logisticsPlans: [plan(4, 'INCLUDED_ALLOCATIONS', A)],
  };
}
function costAt(
  input: A02CommercialInput,
  n: number,
  cost: A02CostInput,
): A02CommercialInput {
  return {
    ...input,
    costInputs: input.costInputs.map((c) =>
      c.costOccurrenceRef === costRef(n) ? cost : c,
    ),
  };
}
function allocAt(
  input: A02CommercialInput,
  n: number,
  ...a: A02CostAllocation[]
): A02CommercialInput {
  return {
    ...input,
    allocations: [
      ...input.allocations.filter((x) => x.costOccurrenceRef !== costRef(n)),
      ...a,
    ],
  };
}
function denied(code: A02CommercialError['code'], input: unknown) {
  let error: unknown;
  try {
    calculateA02CommercialCosting(input);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(A02CommercialError);
  expect(error).toMatchObject({ code });
}

describe('A02-C1 owned exact non-procurement cost and allocations, NOT commercial pricing', () => {
  it('recomputes purchased amount and exact W01 component costs, unique total and allocations', () => {
    const out = calculateA02CommercialCosting(fixture());
    expect(out.state).toBe('CALCULATED');
    expect(out.algorithmVersion).toBe(A02_COMMERCIAL_ALGORITHM);
    expect(out.costLines.map((x) => x.exactCost)).toEqual([
      pair('180'),
      pair('72'),
      pair('126', '5'),
      pair('12'),
      pair('10'),
    ]);
    expect(out.recipientCosts).toEqual([
      { salesLineRef: A, exactCost: pair('1446', '5') },
      { salesLineRef: B, exactCost: pair('10') },
    ]);
    expect(out.scope).toEqual({
      kind: 'COST_ALLOCATION_ONLY',
      currency: 'DST',
      costBasisPolicyVersionRef: BASIS,
      exactCost: pair('1496', '5'),
    });
    expect(out.costLines[2]?.coveredEconomicContributionRefs).toEqual([
      econRef(3),
    ]);
    expect(out.costLines[2]?.basisOccurrenceRefs).toEqual([link(1), link(2)]);
    expect(out.issues).toEqual([]);
    const text = JSON.stringify(out);
    for (const field of [
      'readyForQuote',
      'salePrice',
      'rounded',
      'discount',
      'markup',
      'margin',
      'tax',
      'approval',
      'commercialCoverage',
    ])
      expect(text).not.toContain(field);
  });
  it('exact explicit measured labor, per-unit fixed service, and non-recursive overhead amount', () => {
    let input = fixture();
    input = costAt(input, 2, {
      ...labor(),
      quantityMode: 'MEASURED_BASIS',
      normQuantity: '2.125',
      normHoursPerUnit: '0.25',
      complexityFactor: pair('5', '7'),
      hourRate: '12.5',
    });
    input = allocAt(input, 2, allocate(2, A, pair('2125', '448')));
    input = costAt(input, 3, {
      ...costCommon(3),
      confirmation: confirmation(3),
      kind: 'OVERHEAD',
      method: 'EXPLICIT_AMOUNT',
      policyVersionRef: id(340),
      amount: '0.3',
    });
    input = allocAt(input, 3, allocate(3, A, pair('3', '10')));
    input = costAt(input, 5, {
      ...costCommon(5),
      confirmation: confirmation(5),
      kind: 'FIXED_SERVICE',
      priceBasis: 'PER_CONFIRMED_UNIT',
      amount: '0.8',
      quantity: '1.5',
      unitRef: UNIT,
      rateAuthority: { kind: 'VERSIONED_RATE', rateVersionRef: id(541) },
    });
    input = allocAt(input, 5, allocate(5, B, pair('6', '5')));
    const out = calculateA02CommercialCosting(input);
    expect(out.costLines.map((x) => x.exactCost)).toEqual([
      pair('180'),
      pair('2125', '448'),
      pair('3', '10'),
      pair('12'),
      pair('6', '5'),
    ]);
    expect(out.scope.exactCost).toEqual(pair('88813', '448'));
  });
  it('split allocations preserve nonterminating fractions without rounding', () => {
    const input = allocAt(
      allocAt(
        fixture(),
        3,
        allocate(3, A, pair('84', '5')),
        allocate(3, B, pair('42', '5'), 1),
      ),
      4,
      allocate(4, A, pair('4')),
      allocate(4, B, pair('8'), 1),
    );
    const out = calculateA02CommercialCosting({
      ...input,
      logisticsPlans: [plan(4, 'INCLUDED_ALLOCATIONS', A, B)],
    });
    expect(out.recipientCosts.map((x) => x.exactCost)).toEqual([
      pair('1364', '5'),
      pair('132', '5'),
    ]);
    expect(out.scope.exactCost).toEqual(pair('1496', '5'));
  });
  it('validates explicit self-pickup zero and separate delivery, no double included charge', () => {
    let input = costAt(fixture(), 4, { ...logistics(), amount: '0' });
    input = allocAt(input, 4, allocate(4, A, pair('0')));
    const pickup = { ...input, logisticsPlans: [plan(4, 'SELF_PICKUP', A)] };
    expect(calculateA02CommercialCosting(pickup).scope.exactCost).toEqual(
      pair('1436', '5'),
    );
    denied('LOGISTICS_PLAN_UNRESOLVED', { ...pickup, logisticsPlans: [] });
    denied('LOGISTICS_PLAN_UNRESOLVED', {
      ...fixture(),
      logisticsPlans: [plan(4, 'SELF_PICKUP', A)],
    });
    const v = fixture();
    const separate = allocAt(
      {
        ...v,
        basis: {
          ...v.basis,
          allocationRecipients: [
            ...v.basis.allocationRecipients,
            { salesLineRef: D, kind: 'DELIVERY' },
          ],
        },
        logisticsPlans: [plan(4, 'SEPARATE_LINE', D)],
      },
      4,
      allocate(4, D, pair('12')),
    );
    expect(
      calculateA02CommercialCosting(separate).recipientCosts.map(
        (x) => x.exactCost,
      ),
    ).toEqual([pair('1386', '5'), pair('10'), pair('12')]);
    denied('LOGISTICS_PLAN_UNRESOLVED', {
      ...separate,
      logisticsPlans: [plan(4, 'INCLUDED_ALLOCATIONS', D)],
    });
    denied(
      'LOGISTICS_PLAN_UNRESOLVED',
      allocAt(
        separate,
        5,
        allocate(5, B, pair('5')),
        allocate(5, D, pair('5'), 1),
      ),
    );
    denied(
      'LOGISTICS_PLAN_UNRESOLVED',
      costAt(separate, 4, { ...logistics(), logisticsKind: 'PACKAGING' }),
    );
  });
  it('explicit zero labor/rate/service/overhead still requires exact covered contribution and zero allocation', () => {
    let v = costAt(fixture(), 2, { ...labor(), hourRate: '0' });
    v = allocAt(v, 2, allocate(2, A, pair('0')));
    v = costAt(v, 3, { ...overhead(), rateFraction: pair('0') });
    v = allocAt(v, 3, allocate(3, A, pair('0')));
    v = costAt(v, 5, { ...service(), amount: '0' });
    v = allocAt(v, 5, allocate(5, B, pair('0')));
    const out = calculateA02CommercialCosting(v);
    expect(out.scope.exactCost).toEqual(pair('192'));
    expect(out.recipientCosts[1]?.exactCost).toEqual(pair('0'));
    denied('ALLOCATION_MISMATCH', allocAt(v, 5));
    denied('COST_INPUT_UNRESOLVED', costAt(v, 2, { ...labor(), hourRate: '' }));
  });
  it('a zero allocated share of a positive cost is not an explicit zero economic basis for a recipient', () => {
    const v = fixture();
    const toA = allocAt(
      v,
      5,
      allocate(5, A, pair('10')),
      allocate(5, B, pair('0'), 1),
    );
    denied('ALLOCATION_MISMATCH', toA);
    const explicitZero = allocAt(
      costAt(v, 5, { ...service(), amount: '0' }),
      5,
      allocate(5, B, pair('0')),
    );
    expect(
      calculateA02CommercialCosting(explicitZero).recipientCosts[1]?.exactCost,
    ).toEqual(pair('0'));
    // Zero split shares may coexist with positive costs on the same recipient.
    const extraZeroShare = allocAt(
      v,
      1,
      allocate(1, A, pair('180')),
      allocate(1, B, pair('0'), 1),
    );
    expect(
      calculateA02CommercialCosting(extraZeroShare).recipientCosts[1]
        ?.exactCost,
    ).toEqual(pair('10'));
  });
  it('distinct separately designated delivery costs may share a dedicated recipient without duplicate ownership', () => {
    const v = fixture();
    const extra = {
      ...costCommon(6),
      confirmation: confirmation(6),
      kind: 'LOGISTICS' as const,
      logisticsKind: 'DELIVERY' as const,
      amount: '0.75',
      conditionVersionRef: id(640),
    };
    const base = allocAt(
      {
        ...v,
        basis: {
          ...v.basis,
          economicContributions: [
            ...v.basis.economicContributions,
            expected(6, 'LOGISTICS'),
          ],
          allocationRecipients: [
            ...v.basis.allocationRecipients,
            { salesLineRef: D, kind: 'DELIVERY' },
          ],
        },
        costInputs: [...v.costInputs, extra],
        logisticsPlans: [
          plan(4, 'SEPARATE_LINE', D),
          plan(6, 'SEPARATE_LINE', D),
        ],
      },
      4,
      allocate(4, D, pair('12')),
    );
    const shared = {
      ...base,
      allocations: [...base.allocations, allocate(6, D, pair('3', '4'))],
    };
    expect(
      calculateA02CommercialCosting(shared).recipientCosts[2]?.exactCost,
    ).toEqual(pair('51', '4'));
    denied('LOGISTICS_PLAN_UNRESOLVED', {
      ...shared,
      logisticsPlans: [
        plan(4, 'SEPARATE_LINE', D),
        plan(6, 'INCLUDED_ALLOCATIONS', D),
      ],
    });
  });
  it('cannot cover already owned labor through another service; distinct source origins may overlap', () => {
    const v = fixture();
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      costAt(v, 5, {
        ...service(),
        coveredEconomicContributionRefs: [econRef(5), econRef(2)],
      }),
    );
    denied(
      'COST_COVERAGE_INCOMPLETE',
      costAt(v, 5, {
        ...service(),
        coveredEconomicContributionRefs: [id(9999)],
      }),
    );
    denied('COST_COVERAGE_INCOMPLETE', {
      ...v,
      costInputs: v.costInputs.filter((c) => c.kind !== 'LABOR'),
    });
    const serviceCoversWork = allocAt(
      {
        ...v,
        costInputs: [
          purchase(),
          { ...overhead(), basisOccurrenceRefs: [link(1), link(5)] },
          logistics(),
          {
            ...service(),
            coveredEconomicContributionRefs: [econRef(5), econRef(2)],
          },
        ],
        allocations: v.allocations.filter(
          (a) => a.costOccurrenceRef !== costRef(2),
        ),
      },
      3,
      allocate(3, A, pair('19')),
    );
    expect(
      calculateA02CommercialCosting(serviceCoversWork).scope.exactCost,
    ).toEqual(pair('221'));
  });
  it('no rate base recursion, implicit base, duplicated base/version, or amount+rate combination', () => {
    const v = fixture();
    for (const bases of [
      [],
      [link(1), link(1)],
      [link(3)],
      [{ ...link(1), costVersionRef: id(9999) }],
      [link(999)],
    ])
      denied(
        'COST_INPUT_UNRESOLVED',
        costAt(v, 3, { ...overhead(), basisOccurrenceRefs: bases }),
      );
    denied(
      'INVALID_EXACT_INPUT',
      costAt(v, 3, { ...overhead(), amount: '1' } as unknown as A02CostInput),
    );
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, { ...labor(), normQuantity: '1.5' }),
    );
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, { ...labor(), quantityUnitRef: id(9999) }),
    );
  });
  it('unknown and historical legacy procurement cannot borrow a new basis or fabricate subtotal', () => {
    const v = fixture(),
      old = v.procurement.occurrences[0]!;
    for (const choice of [
      { kind: 'UNKNOWN' } as const,
      { kind: 'LEGACY_A01', receiptRef: id(777) } as const,
    ]) {
      const src: A02Occurrence = { ...old, choice };
      const input = costAt(
        { ...v, procurement: { ...v.procurement, occurrences: [src] } },
        1,
        {
          ...purchase(),
          procurementReceiptRef:
            choice.kind === 'UNKNOWN' ? null : choice.receiptRef,
        },
      );
      const out = calculateA02CommercialCosting(input);
      expect(out.state).toBe('INCOMPLETE');
      expect(out.costLines.map((x) => x.exactCost)).toEqual([
        null,
        pair('72'),
        null,
        pair('12'),
        pair('10'),
      ]);
      expect(out.scope.exactCost).toBeNull();
      expect(out.recipientCosts).toEqual([
        { salesLineRef: A, exactCost: null },
        { salesLineRef: B, exactCost: pair('10') },
      ]);
      expect(out.issues).toEqual([
        { code: 'COST_INPUT_UNRESOLVED', affectedRef: costRef(1) },
        { code: 'COST_INPUT_UNRESOLVED', affectedRef: costRef(3) },
      ]);
    }
  });
  it('failed provenance, receipt aliases, wrong version/policy, duplicate IDs and coverage mismatch deny', () => {
    const v = fixture();
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 1, { ...purchase(), procurementBindingRef: id(888) }),
    );
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, {
        ...labor(),
        confirmation: { ...confirmation(2), draftVersionRef: id(888) },
      }),
    );
    denied(
      'CURRENCY_OR_BASIS_MISMATCH',
      costAt(v, 2, { ...labor(), basisPolicyVersionRef: id(888) }),
    );
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      costAt(v, 5, {
        ...service(),
        confirmation: {
          ...confirmation(5),
          receiptRef: confirmation(2).receiptRef,
        },
      }),
    );
    denied('COST_OCCURRENCE_DUPLICATE', {
      ...v,
      costInputs: [...v.costInputs, purchase()],
    });
    denied('COST_COVERAGE_INCOMPLETE', {
      ...v,
      basis: {
        ...v.basis,
        economicContributions: v.basis.economicContributions.slice(1),
      },
    });
    denied('COST_OCCURRENCE_DUPLICATE', {
      ...v,
      basis: {
        ...v.basis,
        economicContributions: [
          ...v.basis.economicContributions,
          expected(2, 'WORK'),
        ],
      },
    });
  });
  it('exact allocation rejects over/under/duplicate pair/ref/orphan target and mismatched money scope', () => {
    const v = fixture();
    for (const amount of [pair('179'), pair('181')])
      denied('ALLOCATION_MISMATCH', allocAt(v, 1, allocate(1, A, amount)));
    denied(
      'ALLOCATION_MISMATCH',
      allocAt(v, 1, allocate(1, A, pair('90')), allocate(1, A, pair('90'), 1)),
    );
    denied(
      'ALLOCATION_MISMATCH',
      allocAt(v, 1, {
        ...allocate(1, A, pair('180')),
        costVersionRef: id(777),
      }),
    );
    denied(
      'ALLOCATION_MISMATCH',
      allocAt(v, 1, allocate(1, id(777), pair('180'))),
    );
    denied(
      'ALLOCATION_MISMATCH',
      allocAt(v, 1, {
        ...allocate(1, A, pair('180')),
        allocationRef: v.allocations[1]!.allocationRef,
      }),
    );
    denied(
      'CURRENCY_OR_BASIS_MISMATCH',
      allocAt(v, 1, {
        ...allocate(1, A, pair('180')),
        basisPolicyVersionRef: id(777),
      }),
    );
    denied(
      'ALLOCATION_MISMATCH',
      allocAt(v, 1, allocate(1, A, pair('360', '2'))),
    );
  });
  it('large exact values beyond Number and bounded reduced rational intermediates', () => {
    let v = costAt(fixture(), 5, {
      ...service(),
      amount: '9007199254740993.000000000000000001',
    });
    v = allocAt(
      v,
      5,
      allocate(
        5,
        B,
        pair('9007199254740993000000000000000001', '1000000000000000000'),
      ),
    );
    const out = calculateA02CommercialCosting(v);
    expect(out.recipientCosts[1]?.exactCost).toEqual(
      pair('9007199254740993000000000000000001', '1000000000000000000'),
    );
    denied(
      'ARITHMETIC_LIMIT',
      costAt(v, 2, { ...labor(), complexityFactor: pair('9'.repeat(4096)) }),
    );
    denied(
      'ARITHMETIC_LIMIT',
      costAt(v, 2, { ...labor(), complexityFactor: pair('9'.repeat(4097)) }),
    );
  });
  it('strict closed shape, malformed decimals/ratios and detached immutable results', () => {
    const v = fixture();
    for (const x of [
      null,
      {},
      [],
      { ...v, ready: true },
      { ...v, costInputs: [...v.costInputs, undefined] },
      Object.create(v),
      { ...v, [Symbol('hidden')]: true },
      { ...v, allocations: Array(1) },
    ])
      denied('INVALID_EXACT_INPUT', x);
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, { ...labor(), hourRate: '0.0' }),
    );
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, { ...labor(), complexityFactor: pair('0') }),
    );
    denied(
      'COST_INPUT_UNRESOLVED',
      costAt(v, 2, { ...labor(), complexityFactor: pair('2', '2') }),
    );
    denied(
      'INVALID_EXACT_INPUT',
      costAt(v, 5, { ...service(), quantity: '1' } as unknown as A02CostInput),
    );
    let accesses = 0;
    const crafted = Object.defineProperty({ ...v }, 'basis', {
      enumerable: true,
      get() {
        accesses++;
        return v.basis;
      },
    });
    denied('INVALID_EXACT_INPUT', crafted);
    expect(accesses).toBe(0);
    const out = calculateA02CommercialCosting(v);
    const encoded = JSON.stringify(out);
    (v.costInputs[0]!.coveredEconomicContributionRefs as string[]).push(
      id(999),
    );
    expect(JSON.stringify(out)).toBe(encoded);
    expect(
      Object.isFrozen(out.costLines[0]?.coveredEconomicContributionRefs),
    ).toBe(true);
    expect(Object.isFrozen(out.scope)).toBe(true);
  });
});
