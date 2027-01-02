import { describe, expect, it } from 'vitest';
import {
  A02ProcurementError,
  calculateA02Procurement,
  A02_MAX_RATIO_DIGITS,
  type A02AmountBasisConfirmation,
  type A02BillingConfirmation,
  type A02ChoiceReceipt,
  type A02FxConfirmation,
  type A02Occurrence,
  type A02ProcurementInput,
  type A02SourceSnapshot,
  type A02UnitConfirmation,
} from './procurement.js';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const COST = id(1),
  DRAFT = id(2),
  TECH = id(3),
  SELLER = id(4),
  BASIS = id(5),
  PRODUCT = id(6),
  PRODUCT_VERSION = id(7);
const AT = '2028-02-29T11:30:01.123456Z',
  RECORDED = '2028-02-29T12:00:00.654321Z',
  EXPIRY = '2028-03-01T12:00:00.000001Z';
const q = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
function fixtureReceipt(ordinal: number): A02ChoiceReceipt {
  const offset = 100 * ordinal;
  return {
    receiptRef: id(offset + 1),
    originalDraftVersionRef: DRAFT,
    costingRef: COST,
    technicalBasisRef: TECH,
    occurrenceRef: id(offset + 2),
    sellerFinancialProfileVersionRef: SELLER,
    costBasisPolicyVersionRef: BASIS,
    requestedQuantity: '1.5',
    requestedUnit: 'PCS',
    source: {
      offerRef: id(offset + 3),
      offerRevisionRef: id(offset + 4),
      supplierRef: id(8),
      supplierVersionRef: id(9),
      effectiveMatchRef: id(offset + 5),
      monetaryBasisRevisionRef: id(offset + 4),
      productRef: PRODUCT,
      productVersionRef: PRODUCT_VERSION,
      quotedAmount: '30',
      currency: 'DST',
      priceUnit: 'PCS',
      sourceObservedAt: AT,
      recordedAt: RECORDED,
      expiresAt: EXPIRY,
      cutoffAt: EXPIRY,
    },
    unitConfirmation: {
      kind: 'IDENTICAL',
      receiptRef: id(offset + 6),
      evidenceRef: id(11),
      requestedUnit: 'PCS',
      priceUnit: 'PCS',
    },
    billingConfirmation: {
      kind: 'AS_CONVERTED',
      receiptRef: id(offset + 7),
      evidenceRef: id(12),
    },
    amountBasisConfirmation: {
      operation: 'WHOLE_QUOTED',
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      receiptRef: id(offset + 8),
      evidenceRef: id(13),
      costBasisPolicyVersionRef: BASIS,
    },
    fxConfirmation: {
      kind: 'IDENTICAL_CURRENCY',
      receiptRef: id(offset + 9),
      evidenceRef: id(14),
      fromCurrency: 'DST',
      toCurrency: 'DST',
    },
  };
}
function occurrence(
  ordinal: number,
  r = fixtureReceipt(ordinal),
): A02Occurrence {
  return {
    occurrenceRef: id(100 * ordinal + 2),
    ordinal,
    productRef: PRODUCT,
    productVersionRef: PRODUCT_VERSION,
    quantity: r.requestedQuantity,
    requestedUnit: r.requestedUnit,
    bindingRef: id(100 * ordinal + 10),
    choice: { kind: 'A02_CHOICE', mode: 'NEW_CHOICE', receipt: r },
  };
}
function input(...occurrences: A02Occurrence[]): A02ProcurementInput {
  return {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    costingRef: COST,
    draftVersionRef: DRAFT,
    technicalBasisRef: TECH,
    sellerFinancialProfileVersionRef: SELLER,
    calculationCurrency: 'DST',
    costBasisPolicyVersionRef: BASIS,
    occurrences,
  };
}
function source(
  r: A02ChoiceReceipt,
  patch: Partial<A02SourceSnapshot>,
): A02ChoiceReceipt {
  return { ...r, source: { ...r.source, ...patch } };
}
function pack(
  ordinal: number,
  qty: string,
  price: string,
  ratio = q('1', '4'),
  currency: 'SRC' | 'DST' = 'SRC',
) {
  const r = source(fixtureReceipt(ordinal), {
    priceUnit: 'PACK',
    currency,
    quotedAmount: price,
  });
  return {
    ...r,
    requestedQuantity: qty,
    unitConfirmation: {
      ...r.unitConfirmation,
      kind: 'EXPLICIT_CONVERSION',
      requestedUnit: 'PCS',
      priceUnit: 'PACK',
      priceUnitsPerRequestedUnit: ratio,
    } as A02UnitConfirmation,
    fxConfirmation:
      currency === 'DST'
        ? r.fxConfirmation
        : ({
            ...r.fxConfirmation,
            kind: 'EXPLICIT_FX',
            fromCurrency: 'SRC',
            toCurrency: 'DST',
            targetUnitsPerSourceUnit: q('2'),
            sourceRef: id(20),
            rateObservedAt: RECORDED,
            validity: {
              kind: 'EXPLICIT_UNTIL',
              policyVersionRef: id(21),
              validUntil: EXPIRY,
            },
          } as A02FxConfirmation),
  };
}
function explicitFx(
  r: A02ChoiceReceipt,
  ratio: ReturnType<typeof q>,
): A02FxConfirmation {
  return {
    ...r.fxConfirmation,
    kind: 'EXPLICIT_FX',
    fromCurrency: 'SRC',
    toCurrency: 'DST',
    targetUnitsPerSourceUnit: ratio,
    sourceRef: id(20),
    rateObservedAt: RECORDED,
    validity: {
      kind: 'EXPLICIT_UNTIL',
      policyVersionRef: id(21),
      validUntil: EXPIRY,
    },
  };
}
function bill(
  r: A02ChoiceReceipt,
  min: string,
  multiple: string,
): A02BillingConfirmation {
  return {
    ...r.billingConfirmation,
    kind: 'MINIMUM_AND_MULTIPLE',
    minimumPriceUnits: min,
    multiplePriceUnits: multiple,
  };
}
function basisAdjustment(
  r: A02ChoiceReceipt,
  op: 'ADD_CONFIRMED_NONINCLUDED' | 'REMOVE_CONFIRMED_INCLUDED',
  component: string,
): A02AmountBasisConfirmation {
  return {
    ...r.amountBasisConfirmation,
    operation: op,
    sourceBasis:
      op === 'ADD_CONFIRMED_NONINCLUDED' ? 'NET_AMOUNT' : 'GROSS_AMOUNT',
    componentPerPriceUnit: component,
    componentUnit: r.source.priceUnit,
    componentCurrency: r.source.currency,
  };
}
function denied(code: A02ProcurementError['code'], value: unknown) {
  let err: unknown;
  try {
    calculateA02Procurement(value);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(A02ProcurementError);
  expect(err).toMatchObject({
    name: 'A02ProcurementError',
    message: code,
    code,
  });
}
function blocked(r: A02ChoiceReceipt, expected: string) {
  const out = calculateA02Procurement(input(occurrence(1, r)));
  expect(out.state).toBe('INCOMPLETE');
  expect(out.scope.exactCost).toBeNull();
  expect(out.lines[0]?.result).toBeNull();
  expect(out.issues.map((x) => x.code)).toContain(expected);
}

describe('A02-P synthetic exact procurement only', () => {
  it('sums distinct same-product occurrences once, even with shared upstream evidence/offer revision', () => {
    const r1 = fixtureReceipt(1),
      r2 = {
        ...fixtureReceipt(2),
        requestedQuantity: '2',
        source: { ...r1.source, quotedAmount: '30' },
      };
    // Same exact source facts and evidence, separate human selections and occurrences.
    const out = calculateA02Procurement(
      input(occurrence(1, r1), occurrence(2, r2)),
    );
    expect(out.state).toBe('CALCULATED');
    expect(out.algorithmVersion).toBe('A02_PROCUREMENT_RATIONAL_V1');
    expect(out.lines.map((l) => l.result?.targetExtension)).toEqual([
      q('45'),
      q('60'),
    ]);
    expect(out.scope).toEqual({
      kind: 'PROCUREMENT_ONLY',
      currency: 'DST',
      costBasisPolicyVersionRef: BASIS,
      occurrenceRefs: [r1.occurrenceRef, r2.occurrenceRef],
      exactCost: q('105'),
    });
    expect(out.lines[0]?.result).toMatchObject({
      originalQuantity: q('3', '2'),
      requiredPriceUnits: q('3', '2'),
      billedPriceUnits: q('3', '2'),
      extraBilledUnits: q('0'),
      normalisedUnitCost: q('30'),
      sourceExtension: q('45'),
      fxRatio: q('1'),
    });
    expect(out.issues).toEqual([]);
  });
  it('W-01 exact directed packaging and FX plus irreducible fractional row', () => {
    let a = pack(1, '10', '30');
    a = { ...a, billingConfirmation: bill(a, '0', '1') };
    let b = pack(2, '1', '1', q('1', '3'));
    b = { ...b, fxConfirmation: explicitFx(b, q('7', '3')) };
    const out = calculateA02Procurement(
      input(occurrence(1, a), occurrence(2, b)),
    );
    expect(out.state).toBe('CALCULATED');
    expect(out.lines[0]?.result).toMatchObject({
      originalQuantity: q('10'),
      unitRatio: q('1', '4'),
      requiredPriceUnits: q('5', '2'),
      billedPriceUnits: q('3'),
      extraBilledUnits: q('1', '2'),
      sourceExtension: q('90'),
      fxRatio: q('2'),
      targetExtension: q('180'),
      unitReceiptRef: a.unitConfirmation.receiptRef,
      billingReceiptRef: a.billingConfirmation.receiptRef,
      basisReceiptRef: a.amountBasisConfirmation.receiptRef,
      fxReceiptRef: a.fxConfirmation.receiptRef,
    });
    expect(out.lines[1]?.result).toMatchObject({
      requiredPriceUnits: q('1', '3'),
      sourceExtension: q('1', '3'),
      fxRatio: q('7', '3'),
      targetExtension: q('7', '9'),
    });
    expect(out.scope.exactCost).toEqual(q('1627', '9'));
  });
  it('least billed price multiple and confirmed amount-basis adjustment', () => {
    let r = pack(1, '7', '100', q('1', '3'));
    r = {
      ...r,
      billingConfirmation: bill(r, '2.5', '0.3'),
      amountBasisConfirmation: basisAdjustment(
        r,
        'ADD_CONFIRMED_NONINCLUDED',
        '5',
      ),
      fxConfirmation: explicitFx(r, q('2', '3')),
    };
    const out = calculateA02Procurement(input(occurrence(1, r)));
    expect(out.lines[0]?.result).toMatchObject({
      requiredPriceUnits: q('7', '3'),
      billedPriceUnits: q('27', '10'),
      extraBilledUnits: q('11', '30'),
      normalisedUnitCost: q('105'),
      basisAdjustment: q('5'),
      sourceExtension: q('567', '2'),
      targetExtension: q('189'),
    });
    expect(out.scope.exactCost).toEqual(q('189'));
  });
  it.each([
    ['5.999999', '6'],
    ['6', '6'],
    ['6.000001', '9'],
  ])('bills exact least integer multiple at boundary %s', (qty, units) => {
    let r = { ...fixtureReceipt(1), requestedQuantity: qty! };
    r = {
      ...source(r, { quotedAmount: '1' }),
      billingConfirmation: bill(r, '0', '3'),
    };
    const out = calculateA02Procurement(input(occurrence(1, r)));
    expect(out.scope.exactCost).toEqual(q(units!));
  });
  it('separate confirmed add/remove/zero component are not tax defaults', () => {
    let a = {
      ...source(fixtureReceipt(1), { quotedAmount: '100' }),
      requestedQuantity: '2',
    };
    a = {
      ...a,
      amountBasisConfirmation: basisAdjustment(
        a,
        'ADD_CONFIRMED_NONINCLUDED',
        '5',
      ),
    };
    let b = {
      ...source(fixtureReceipt(2), { quotedAmount: '100' }),
      requestedQuantity: '2',
    };
    b = {
      ...b,
      amountBasisConfirmation: basisAdjustment(
        b,
        'REMOVE_CONFIRMED_INCLUDED',
        '20',
      ),
    };
    let c = {
      ...source(fixtureReceipt(3), { quotedAmount: '100' }),
      requestedQuantity: '1',
    };
    c = {
      ...c,
      amountBasisConfirmation: basisAdjustment(
        c,
        'ADD_CONFIRMED_NONINCLUDED',
        '0',
      ),
    };
    const out = calculateA02Procurement(
      input(occurrence(1, a), occurrence(2, b), occurrence(3, c)),
    );
    expect(out.lines.map((l) => l.result?.targetExtension)).toEqual([
      q('210'),
      q('160'),
      q('100'),
    ]);
    expect(out.lines.map((l) => l.result?.basisAdjustment)).toEqual([
      q('5'),
      q('20'),
      q('0'),
    ]);
    expect(out.scope.exactCost).toEqual(q('470'));
    blocked(
      {
        ...b,
        amountBasisConfirmation: basisAdjustment(
          b,
          'REMOVE_CONFIRMED_INCLUDED',
          '100',
        ),
      },
      'PROCUREMENT_CHOICE_REQUIRED',
    ); // wrong occurrence in independent root
    const base = source(fixtureReceipt(1), { quotedAmount: '100' });
    blocked(
      {
        ...base,
        amountBasisConfirmation: basisAdjustment(
          base,
          'REMOVE_CONFIRMED_INCLUDED',
          '100',
        ),
      },
      'PURCHASE_BASIS_UNRESOLVED',
    );
  });
  it('keeps huge input money and half-cent fractions exact without sales rounding', () => {
    const large = {
      ...source(fixtureReceipt(1), {
        quotedAmount: '9007199254740993.000000000000000001',
      }),
      requestedQuantity: '3',
    };
    const a = calculateA02Procurement(input(occurrence(1, large)));
    expect(a.scope.exactCost).toEqual(
      q('27021597764222979000000000000000003', '1000000000000000000'),
    );
    const r1 = {
      ...source(fixtureReceipt(1), { quotedAmount: '0.005' }),
      requestedQuantity: '1',
    };
    const r2 = {
      ...source(fixtureReceipt(2), { quotedAmount: '0.005' }),
      requestedQuantity: '1',
    };
    const out = calculateA02Procurement(
      input(occurrence(1, r1), occurrence(2, r2)),
    );
    expect(out.lines.map((l) => l.result?.targetExtension)).toEqual([
      q('1', '200'),
      q('1', '200'),
    ]);
    expect(out.scope.exactCost).toEqual(q('1', '100'));
    const keys = JSON.stringify(out);
    for (const key of [
      'readyForQuote',
      'roundingMode',
      'roundedTotal',
      'margin',
      'tax',
      'discount',
      'markup',
      'approval',
    ])
      expect(keys).not.toContain(key);
  });
  it('keeps explicit rebind original receipt identity and no manufactured new decision', () => {
    const r = { ...fixtureReceipt(1), originalDraftVersionRef: id(999) };
    const row = {
      ...occurrence(1, r),
      choice: {
        kind: 'A02_CHOICE' as const,
        mode: 'REBIND' as const,
        parentBindingRef: id(998),
        receipt: r,
      },
    };
    const out = calculateA02Procurement(input(row));
    expect(out.lines[0]?.receiptRef).toBe(r.receiptRef);
    expect(out.lines[0]?.bindingRef).toBe(row.bindingRef);
    expect(out.scope.exactCost).toEqual(q('45'));
  });
  it('UNKNOWN and legacy missing policy stay explicit incomplete; known row retained, no misleading aggregate', () => {
    const a = { ...occurrence(1), choice: { kind: 'UNKNOWN' as const } };
    const b = {
      ...occurrence(2),
      choice: { kind: 'LEGACY_A01' as const, receiptRef: id(901) },
    };
    const c = occurrence(3);
    const out = calculateA02Procurement(input(a, b, c));
    expect(out.state).toBe('INCOMPLETE');
    expect(out.scope.exactCost).toBeNull();
    expect(out.lines.map((l) => l.state)).toEqual([
      'INCOMPLETE',
      'INCOMPLETE',
      'CALCULATED',
    ]);
    expect(out.lines[0]?.result).toBeNull();
    expect(out.lines[1]?.result).toBeNull();
    expect(out.lines[2]?.result?.targetExtension).toEqual(q('45'));
    expect(out.issues.map((i) => i.code)).toEqual([
      'PROCUREMENT_CHOICE_REQUIRED',
      'PURCHASE_BASIS_UNRESOLVED',
    ]);
  });
  it('scope overflow independently blocks otherwise complete rows', () => {
    const huge = '9'.repeat(A02_MAX_RATIO_DIGITS);
    const a = pack(1, '1', '1', q(huge), 'DST');
    const b = pack(2, '1', '1', q(huge), 'DST');
    const out = calculateA02Procurement(
      input(occurrence(1, a), occurrence(2, b)),
    );
    expect(out.lines.map((l) => l.state)).toEqual(['CALCULATED', 'CALCULATED']);
    expect(out.lines[0]?.result?.targetExtension).toEqual(q(huge));
    expect(out.scope.exactCost).toBeNull();
    expect(out.issues).toEqual([
      {
        code: 'ARITHMETIC_LIMIT',
        stage: 'ARITHMETIC',
        affectedRef: DRAFT,
        inputPath: 'scope.exactCost',
      },
    ]);
  });
  it('bounds individual rational input digits and arithmetic extension', () => {
    blocked(
      pack(1, '1', '1', q('9'.repeat(A02_MAX_RATIO_DIGITS + 1)), 'DST'),
      'ARITHMETIC_LIMIT',
    );
    blocked(
      pack(1, '2', '1', q('9'.repeat(A02_MAX_RATIO_DIGITS)), 'DST'),
      'ARITHMETIC_LIMIT',
    );
  });
  it('detaches output from input, freezes exact result and repeats deterministically', () => {
    const r = fixtureReceipt(1),
      v = input(occurrence(1, r));
    const a = calculateA02Procurement(v);
    expect(calculateA02Procurement(structuredClone(v))).toEqual(a);
    Object.assign(r.source, { quotedAmount: '99' });
    expect(a.scope.exactCost).toEqual(q('45'));
    expect(a.lines[0]?.result?.quotedUnitPrice).toEqual(q('30'));
    for (const value of [
      a,
      a.lines,
      a.lines[0],
      a.lines[0]?.result,
      a.scope,
      a.scope.exactCost,
      a.lines[0]?.result?.targetExtension,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });
});
describe('A02-P closed pure boundary, no inferred source authority', () => {
  it('rejects structural shape, extra fields, no accessors, symbols, duplicate refs, sparse arrays and bounds', () => {
    const v = input(occurrence(1));
    for (const bad of [
      null,
      {},
      [],
      { ...v, ready: true },
      { ...v, calculationCurrency: 'RUB' },
      { ...v, costBasisPolicyVersionRef: null },
      { ...v, occurrences: [{ ...occurrence(1), actor: 'invented' }] },
      {
        ...v,
        occurrences: [
          { ...occurrence(1), choice: { kind: 'UNKNOWN', receiptRef: id(99) } },
        ],
      },
      {
        ...v,
        occurrences: [
          {
            ...occurrence(1),
            choice: {
              kind: 'A02_CHOICE',
              mode: 'NEW_CHOICE',
              receipt: {
                ...fixtureReceipt(1),
                amountBasisConfirmation: {
                  ...fixtureReceipt(1).amountBasisConfirmation,
                  componentPerPriceUnit: '1',
                },
              },
            },
          },
        ],
      },
      { ...v, occurrences: [{ ...occurrence(1), ordinal: 1.2 }] },
      { ...v, occurrences: [occurrence(2), occurrence(1)] },
      { ...v, occurrences: Array(1) },
      { ...v, [Symbol('hidden')]: true },
      Object.create(v) as unknown,
    ])
      denied('INVALID_EXACT_INPUT', bad);
    let getterCalls = 0;
    const unsafe = Object.defineProperty({ ...v }, 'kind', {
      enumerable: true,
      get() {
        getterCalls++;
        return v.kind;
      },
    });
    denied('INVALID_EXACT_INPUT', unsafe);
    expect(getterCalls).toBe(0);
    denied('COST_COVERAGE_INCOMPLETE', input());
    denied(
      'ARITHMETIC_LIMIT',
      input(...Array.from({ length: 33 }, (_, i) => occurrence(i + 1))),
    );
    denied('COST_OCCURRENCE_DUPLICATE', input(occurrence(1), occurrence(1)));
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      input(occurrence(1), {
        ...occurrence(2),
        bindingRef: occurrence(1).bindingRef,
      }),
    );
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      input(
        occurrence(1),
        occurrence(2, {
          ...fixtureReceipt(2),
          receiptRef: fixtureReceipt(1).receiptRef,
        }),
      ),
    );
    const full = calculateA02Procurement(
      input(...Array.from({ length: 32 }, (_, i) => occurrence(i + 1))),
    );
    expect(full.state).toBe('CALCULATED');
    expect(full.scope.exactCost).toEqual(q('1440'));
  });
  it('rejects repeated immutable typed receipt IDs across distinct choices, even when evidence may be shared', () => {
    const first = fixtureReceipt(1),
      second = fixtureReceipt(2);
    for (const kind of [
      'unitConfirmation',
      'billingConfirmation',
      'amountBasisConfirmation',
      'fxConfirmation',
    ] as const) {
      // Same typed ID may not be copied into a second occurrence, even if its
      // values and evidence are individually valid and happen to agree.
      denied(
        'COST_OCCURRENCE_DUPLICATE',
        input(
          occurrence(1, first),
          occurrence(2, {
            ...second,
            [kind]: { ...second[kind], receiptRef: first[kind].receiptRef },
          }),
        ),
      );
    }
    // Contradictory individually valid confirmation values under one ID
    // must not yield two numeric lines either.
    const converted = pack(2, '10', '30', q('1', '4'), 'DST');
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      input(
        occurrence(1, first),
        occurrence(2, {
          ...converted,
          unitConfirmation: {
            ...converted.unitConfirmation,
            receiptRef: first.unitConfirmation.receiptRef,
          },
        }),
      ),
    );
    // Child receipt identity is typed; shared evidence/source refs remain
    // allowed, not an incorrect global uniqueness requirement.
    const out = calculateA02Procurement(
      input(
        occurrence(1, first),
        occurrence(2, {
          ...second,
          source: first.source,
          unitConfirmation: {
            ...second.unitConfirmation,
            receiptRef: first.billingConfirmation.receiptRef,
            evidenceRef: first.unitConfirmation.evidenceRef,
          },
        }),
      ),
    );
    expect(out.state).toBe('CALCULATED');
    expect(out.scope.exactCost).toEqual(q('90'));
  });
  it('requires a distinct prior binding and typed original receipts for each explicit REBIND', () => {
    const rebind = (
      ordinal: number,
      parentBindingRef: string,
      r = fixtureReceipt(ordinal),
    ): A02Occurrence => ({
      ...occurrence(ordinal, r),
      choice: {
        kind: 'A02_CHOICE',
        mode: 'REBIND',
        parentBindingRef,
        receipt: { ...r, originalDraftVersionRef: id(990) },
      },
    });
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      input(rebind(1, id(991)), rebind(2, id(991))),
    );
    const first = fixtureReceipt(1),
      second = fixtureReceipt(2);
    denied(
      'COST_OCCURRENCE_DUPLICATE',
      input(
        occurrence(1, first),
        rebind(2, id(992), {
          ...second,
          fxConfirmation: {
            ...second.fxConfirmation,
            receiptRef: first.fxConfirmation.receiptRef,
          },
        }),
      ),
    );
    const out = calculateA02Procurement(
      input(rebind(1, id(991)), rebind(2, id(992))),
    );
    expect(out.state).toBe('CALCULATED');
    expect(out.lines.map((l) => l.receiptRef)).toEqual([
      first.receiptRef,
      second.receiptRef,
    ]);
    expect(out.scope.exactCost).toEqual(q('90'));
  });
  it('fails closed on cross-root/draft/occurrence/profile and mismatched immutable policy, requested unit or product', () => {
    const r = fixtureReceipt(1);
    for (const patch of [
      { costingRef: id(910) },
      { technicalBasisRef: id(911) },
      { occurrenceRef: id(912) },
      { originalDraftVersionRef: id(913) },
      { sellerFinancialProfileVersionRef: id(914) },
    ])
      blocked({ ...r, ...patch }, 'PROCUREMENT_CHOICE_REQUIRED');
    blocked(
      { ...r, costBasisPolicyVersionRef: id(915) },
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    blocked(
      {
        ...r,
        amountBasisConfirmation: {
          ...r.amountBasisConfirmation,
          costBasisPolicyVersionRef: id(916),
        },
      },
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    blocked(
      source(r, { productVersionRef: id(917) }),
      'PROCUREMENT_LINK_INVALID',
    );
    blocked(
      {
        ...r,
        unitConfirmation: { ...r.unitConfirmation, requestedUnit: 'PACK' },
      },
      'UNIT_BASIS_UNRESOLVED',
    );
    const o = { ...occurrence(1, r), quantity: '2' };
    expect(
      calculateA02Procurement(input(o)).issues.map((i) => i.code),
    ).toContain('UNIT_BASIS_UNRESOLVED');
    const selfRebind = {
      ...occurrence(1, r),
      choice: {
        kind: 'A02_CHOICE' as const,
        mode: 'REBIND' as const,
        parentBindingRef: occurrence(1, r).bindingRef,
        receipt: { ...r, originalDraftVersionRef: id(918) },
      },
    };
    expect(
      calculateA02Procurement(input(selfRebind)).issues.map((i) => i.code),
    ).toContain('PROCUREMENT_CHOICE_REQUIRED');
  });
  it('rejects malformed, zero, noncanonical and contradictory economics with explicit blockers', () => {
    const r = fixtureReceipt(1);
    for (const price of [
      '',
      '0',
      '0.0',
      '-1',
      '1.00',
      '1e3',
      '1\n',
      ' '.repeat(2) + '1',
      '9'.repeat(65),
    ])
      blocked(
        source(r, { quotedAmount: price }),
        'PROCUREMENT_PRICE_UNAVAILABLE',
      );
    for (const qty of ['0', '-1', '01', '1.0', '1e2', '9'.repeat(65)])
      blocked({ ...r, requestedQuantity: qty }, 'UNIT_BASIS_UNRESOLVED');
    for (const bad of [
      q('0', '1'),
      q('1', '0'),
      q('2', '4'),
      q('01'),
      q('1\n'),
      q('1e3'),
    ])
      blocked(pack(1, '1', '1', bad), 'UNIT_BASIS_UNRESOLVED');
    const p = pack(1, '1', '1');
    // Use real closed variants: no accidental extra ratio field when switching type.
    blocked(
      {
        ...p,
        unitConfirmation: {
          kind: 'IDENTICAL',
          receiptRef: id(106),
          evidenceRef: id(11),
          requestedUnit: 'PCS',
          priceUnit: 'PACK',
        },
      },
      'UNIT_BASIS_UNRESOLVED',
    );
    for (const [min, multiple] of [
      ['-1', '1'],
      ['0', '0'],
      ['1.00', '1'],
      ['0', '0.10'],
    ])
      blocked(
        { ...p, billingConfirmation: bill(p, min!, multiple!) },
        'BILLING_QUANTITY_UNRESOLVED',
      );
    blocked(
      {
        ...p,
        amountBasisConfirmation: {
          ...basisAdjustment(p, 'ADD_CONFIRMED_NONINCLUDED', '1'),
          operation: 'ADD_CONFIRMED_NONINCLUDED',
          componentPerPriceUnit: '1',
          componentUnit: 'PCS',
          componentCurrency: p.source.currency,
        },
      },
      'PURCHASE_BASIS_UNRESOLVED',
    );
    blocked(
      { ...p, fxConfirmation: { ...explicitFx(p, q('1', '0')) } },
      'FX_REQUIRED',
    );
    blocked(
      {
        ...p,
        fxConfirmation: { ...explicitFx(p, q('2')), fromCurrency: 'DST' },
      },
      'FX_REQUIRED',
    );
  });
  it('requires canonical source timestamps/effective cutoff, and explicit FX validity policy without reading current time', () => {
    const r = fixtureReceipt(1);
    for (const patch of [
      { sourceObservedAt: '2027-02-29T11:30:01.123456Z' },
      { recordedAt: '2028-02-29T12:00:00.654Z' },
      { cutoffAt: '2028-03-01T12:00:00.000002Z' },
      {
        expiresAt: '2028-02-01T12:00:00.000001Z',
        cutoffAt: '2028-02-01T12:00:00.000001Z',
      },
    ])
      blocked(source(r, patch), 'PROCUREMENT_PRICE_UNAVAILABLE');
    const p = pack(1, '1', '1');
    const bad = {
      ...explicitFx(p, q('2')),
      validity: {
        kind: 'EXPLICIT_UNTIL' as const,
        policyVersionRef: id(21),
        validUntil: '2028-02-01T00:00:00.000001Z',
      },
    };
    blocked({ ...p, fxConfirmation: bad }, 'FX_REQUIRED');
    const explicitNoExpiry = {
      ...explicitFx(p, q('2')),
      validity: {
        kind: 'EXPLICIT_NO_EXPIRY_REQUIRED' as const,
        policyVersionRef: id(21),
      },
    };
    const out = calculateA02Procurement(
      input(occurrence(1, { ...p, fxConfirmation: explicitNoExpiry })),
    );
    expect(out.scope.exactCost).toEqual(q('1', '2'));
    // UTC dates long past are still just original facts, not a pure kernel
    // declaration of freshness; actual time/currentness belongs to service.
    const old = source(r, {
      sourceObservedAt: '2020-01-01T00:00:00.000000Z',
      recordedAt: '2020-01-02T00:00:00.000000Z',
      expiresAt: '2020-01-03T00:00:00.000000Z',
      cutoffAt: '2020-01-03T00:00:00.000000Z',
    });
    expect(
      calculateA02Procurement(input(occurrence(1, old))).scope.exactCost,
    ).toEqual(q('45'));
  });
});
