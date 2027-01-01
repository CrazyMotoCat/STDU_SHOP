import { describe, expect, it } from 'vitest';
import {
  calculateSyntheticRationalLine,
  extendSyntheticRationalProcurement,
  SyntheticRationalCostingError,
  type SyntheticCostContribution,
  type SyntheticProcurementInput,
  type SyntheticLineInput,
} from '../src/pricing/synthetic-rational-costing.js';
import { roundSyntheticLine } from '../src/pricing/synthetic-line-rounding.js';

const DST = { kind: 'SYNTHETIC_KNOWN', code: 'DST' } as const;
const SRC = { kind: 'SYNTHETIC_KNOWN', code: 'SRC' } as const;
const BASIS = 'fictional-basis';
const q = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
function procurement(
  overrides: Partial<SyntheticProcurementInput> = {},
): SyntheticProcurementInput {
  return {
    occurrenceRef: 'origin',
    contributionRef: 'procurement',
    offerFixtureRef: 'fixture-offer',
    quantity: '10',
    requestedUnit: 'piece',
    quotePrice: '30',
    priceUnit: 'pack',
    sourceCurrency: SRC,
    calculationCurrency: DST,
    units: {
      kind: 'EXPLICIT',
      receiptRef: 'u',
      from: 'piece',
      to: 'pack',
      targetPerSource: q('1', '4'),
    },
    billing: {
      kind: 'MINIMUM_AND_MULTIPLE',
      receiptRef: 'b',
      minimum: '1',
      multiple: '1',
    },
    basis: {
      kind: 'WHOLE_QUOTED',
      receiptRef: 'basis',
      policyRef: BASIS,
      sourceBasis: 'NET_AMOUNT',
    },
    fx: {
      kind: 'EXPLICIT',
      receiptRef: 'fx',
      from: 'SRC',
      to: 'DST',
      targetPerSource: '2',
    },
    ...overrides,
  };
}
function cost(
  ref: string,
  amount: SyntheticCostContribution['exactCost'],
): SyntheticCostContribution {
  return {
    contributionRef: ref,
    kind: 'OTHER_EXPLICIT',
    economicContributionRef: ref,
    exactCost: amount,
    currency: DST,
    basisPolicyRef: BASIS,
  };
}
type Profile = SyntheticLineInput['profile'];
function line(
  overrides: Partial<SyntheticLineInput> = {},
  profile: Partial<Profile> = {},
): SyntheticLineInput {
  return {
    salesLineRef: 'fixture-line',
    saleQuantity: '1',
    saleUnit: 'finished-item',
    costs: [cost('labor', '100')],
    price: { kind: 'MARKUP', versionRef: 'rule', fraction: '0.25' },
    discounts: [],
    marginPolicy: { versionRef: 'margin', minimum: '0.1' },
    ...overrides,
    profile: {
      versionRef: 'profile',
      currency: DST,
      basisPolicyRef: BASIS,
      scale: 2,
      roundingMode: 'HALF_UP',
      treatment: {
        kind: 'SYNTHETIC_NOT_CHARGED',
        versionRef: 't',
        reason: 'fictional',
      },
      ...profile,
    },
  };
}
function rejects(run: () => unknown, c: SyntheticRationalCostingError['code']) {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(SyntheticRationalCostingError);
    expect(e).toMatchObject({ code: c });
    return;
  }
  throw new Error(`Expected rejection ${c}`);
}

describe('M5-14B exact rational synthetic arithmetic', () => {
  it('W-01: packaging, manual unit conversion, FX, source and target values', () => {
    const result = extendSyntheticRationalProcurement(procurement());
    expect(result).toMatchObject({
      originalQuantity: q('10'),
      unitRatio: q('1', '4'),
      requiredPriceUnits: q('5', '2'),
      billedPriceUnits: q('3'),
      extraBilledUnits: q('1', '2'),
      quotedUnitPrice: q('30'),
      sourceExtension: q('90'),
      fxRatio: q('2'),
      targetExtension: q('180'),
      contribution: {
        exactCost: q('180'),
        economicContributionRef: 'origin',
        kind: 'PROCUREMENT',
      },
    });
  });
  it('keeps nonterminating unit and FX conversions exact', () => {
    const p = extendSyntheticRationalProcurement(
      procurement({
        quantity: '1',
        quotePrice: '1',
        units: {
          kind: 'EXPLICIT',
          receiptRef: 'u',
          from: 'piece',
          to: 'pack',
          targetPerSource: q('1', '3'),
        },
        billing: { kind: 'AS_CONVERTED', receiptRef: 'b' },
        fx: {
          kind: 'EXPLICIT',
          receiptRef: 'fx',
          from: 'SRC',
          to: 'DST',
          targetPerSource: q('7', '3'),
        },
      }),
    );
    expect(p.requiredPriceUnits).toEqual(q('1', '3'));
    expect(p.targetExtension).toEqual(q('7', '9'));
  });
  it('selects smallest exact billing multiple respecting required quantity and minimum', () => {
    const p = extendSyntheticRationalProcurement(
      procurement({
        quantity: '7',
        units: {
          kind: 'EXPLICIT',
          receiptRef: 'u',
          from: 'piece',
          to: 'pack',
          targetPerSource: q('1', '3'),
        },
        billing: {
          kind: 'MINIMUM_AND_MULTIPLE',
          receiptRef: 'b',
          minimum: '2.5',
          multiple: '0.3',
        },
      }),
    );
    expect(p.requiredPriceUnits).toEqual(q('7', '3'));
    expect(p.billedPriceUnits).toEqual(q('27', '10'));
    expect(p.extraBilledUnits).toEqual(q('11', '30'));
  });
  it('requires explicit identical units, currency and AS_CONVERTED', () => {
    const p = extendSyntheticRationalProcurement(
      procurement({
        quantity: '1.5',
        requestedUnit: 'pack',
        sourceCurrency: DST,
        units: { kind: 'IDENTICAL', receiptRef: 'u', from: 'pack', to: 'pack' },
        billing: { kind: 'AS_CONVERTED', receiptRef: 'b' },
        fx: { kind: 'IDENTICAL', receiptRef: 'f', from: 'DST', to: 'DST' },
      }),
    );
    expect(p.targetExtension).toEqual(q('45'));
  });
  it('W-04: explicitly declared fictional basis adjustment', () => {
    const common = {
      receiptRef: 'b',
      policyRef: BASIS,
      componentUnit: 'pack',
      componentCurrency: 'SRC',
    };
    const a = extendSyntheticRationalProcurement(
      procurement({
        quotePrice: '100',
        basis: {
          ...common,
          kind: 'ADD_CONFIRMED_NONINCLUDED',
          sourceBasis: 'NET_AMOUNT',
          component: '5',
        },
      }),
    );
    const b = extendSyntheticRationalProcurement(
      procurement({
        quotePrice: '100',
        basis: {
          ...common,
          kind: 'REMOVE_CONFIRMED_INCLUDED',
          sourceBasis: 'GROSS_AMOUNT',
          component: '20',
        },
      }),
    );
    expect(a.normalisedUnitCost).toEqual(q('105'));
    expect(b.normalisedUnitCost).toEqual(q('80'));
    expect(a.basisAdjustment).toEqual(q('5'));
    expect(b.sourceBasis).toBe('GROSS_AMOUNT');
  });
  it('rejects unknown, incompatible, invalid or misdirected unit, billing, basis and FX declarations', () => {
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({ units: { kind: 'UNKNOWN' } }),
        ),
      'UNIT_BASIS_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            units: {
              kind: 'IDENTICAL',
              receiptRef: 'u',
              from: 'piece',
              to: 'pack',
            },
          }),
        ),
      'UNIT_BASIS_UNRESOLVED',
    );
    for (const ratio of ['0', '1e-3', q('2', '4'), q('1', '0')]) {
      rejects(
        () =>
          extendSyntheticRationalProcurement(
            procurement({
              units: {
                kind: 'EXPLICIT',
                receiptRef: 'u',
                from: 'piece',
                to: 'pack',
                targetPerSource: ratio,
              },
            }),
          ),
        'UNIT_BASIS_UNRESOLVED',
      );
    }
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({ billing: { kind: 'UNKNOWN' } }),
        ),
      'BILLING_QUANTITY_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            billing: {
              kind: 'MINIMUM_AND_MULTIPLE',
              receiptRef: 'b',
              minimum: '1',
              multiple: '0',
            },
          }),
        ),
      'BILLING_QUANTITY_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({ basis: { kind: 'UNKNOWN' } }),
        ),
      'PURCHASE_BASIS_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            basis: {
              kind: 'WHOLE_QUOTED',
              receiptRef: 'b',
              policyRef: BASIS,
            } as SyntheticProcurementInput['basis'],
          }),
        ),
      'PURCHASE_BASIS_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            basis: {
              kind: 'REMOVE_CONFIRMED_INCLUDED',
              receiptRef: 'b',
              policyRef: BASIS,
              sourceBasis: 'GROSS_AMOUNT',
              component: '30',
              componentUnit: 'pack',
              componentCurrency: 'SRC',
            },
          }),
        ),
      'PURCHASE_BASIS_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            basis: {
              kind: 'ADD_CONFIRMED_NONINCLUDED',
              receiptRef: 'b',
              policyRef: BASIS,
              sourceBasis: 'NET_AMOUNT',
              component: '1',
              componentUnit: 'piece',
              componentCurrency: 'SRC',
            },
          }),
        ),
      'PURCHASE_BASIS_UNRESOLVED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({ fx: { kind: 'UNKNOWN' } }),
        ),
      'FX_REQUIRED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            fx: {
              kind: 'EXPLICIT',
              receiptRef: 'f',
              from: 'DST',
              to: 'SRC',
              targetPerSource: '0.5',
            },
          }),
        ),
      'FX_REQUIRED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(
          procurement({
            fx: {
              kind: 'EXPLICIT',
              receiptRef: 'f',
              from: 'SRC',
              to: 'DST',
              targetPerSource: '0',
            },
          }),
        ),
      'FX_REQUIRED',
    );
    rejects(
      () =>
        extendSyntheticRationalProcurement(procurement({ quotePrice: '0' })),
      'PURCHASE_BASIS_UNRESOLVED',
    );
  });
  it('W-01: actual exact cost, explicit discount order and post-discount threshold', () => {
    const p = extendSyntheticRationalProcurement(procurement());
    const r = calculateSyntheticRationalLine(
      line(
        {
          costs: [
            p.contribution,
            cost('labor', '72'),
            cost('overhead', '25.2'),
            cost('delivery', '12'),
          ],
          discounts: [
            {
              kind: 'FIXED_ON_RUNNING_AUTHORITY',
              discountRef: 'fixed',
              ordinal: 2,
              amount: '5.35',
              authority: 'BASE',
              currency: DST,
            },
            {
              kind: 'PERCENT_ON_RUNNING_AUTHORITY',
              discountRef: 'percent',
              ordinal: 1,
              fraction: '0.1',
            },
          ],
        },
        {
          treatment: {
            kind: 'SYNTHETIC_ADDED',
            versionRef: 't',
            rate: q('1', '8'),
          },
        },
      ),
    );
    expect(r).toMatchObject({
      exactCost: q('1446', '5'),
      preDiscountAuthority: q('723', '2'),
      finalAuthority: q('320'),
      base: '320.00',
      component: '40.00',
      total: '360.00',
      margin: {
        netRevenue: q('320'),
        profit: q('154', '5'),
        actualMargin: q('77', '800'),
        state: 'BELOW_THRESHOLD',
      },
    });
    expect(r.discountStages.map((s) => s.discountRef)).toEqual([
      'percent',
      'fixed',
    ]);
    expect(r.discountStages[0]?.after).toEqual(q('6507', '20'));
  });
  it('W-02: no truncation for target margin and included component', () => {
    const r = calculateSyntheticRationalLine(
      line(
        {
          price: { kind: 'TARGET_MARGIN', versionRef: 'rule', fraction: '0.3' },
          discounts: [
            {
              kind: 'PERCENT_ON_RUNNING_AUTHORITY',
              discountRef: 'd',
              ordinal: 1,
              fraction: '0.1',
            },
          ],
          marginPolicy: { versionRef: 'margin', minimum: '0.25' },
        },
        {
          treatment: {
            kind: 'SYNTHETIC_INCLUDED',
            versionRef: 't',
            rate: '0.125',
          },
        },
      ),
    );
    expect(r).toMatchObject({
      preDiscountAuthority: q('1125', '7'),
      finalAuthority: q('2025', '14'),
      roundedAuthority: '144.64',
      base: '128.57',
      component: '16.07',
      total: '144.64',
      margin: { actualMargin: q('2857', '12857'), state: 'BELOW_THRESHOLD' },
    });
  });
  it('explicit fixed per-sale-unit pricing and exact margin', () => {
    const r = calculateSyntheticRationalLine(
      line({
        saleQuantity: '3',
        costs: [cost('service', '10')],
        price: {
          kind: 'FIXED',
          versionRef: 'rule',
          amount: '6.5',
          amountMode: 'PER_SALE_UNIT',
          priceUnit: 'finished-item',
          authority: 'BASE_AND_TOTAL',
          currency: DST,
        },
      }),
    );
    expect(r.total).toBe('19.50');
    expect(r.margin.actualMargin).toEqual(q('19', '39'));
  });
  it('W-03: finite inputs agree with the prior 14B-R candidate across modes and declarations', () => {
    for (const roundingMode of ['HALF_UP', 'HALF_EVEN'] as const) {
      for (const amount of [
        '0',
        '1.005',
        '1.01',
        '1.015',
        '123456789012345678901.995',
      ]) {
        for (const kind of ['SYNTHETIC_ADDED', 'SYNTHETIC_INCLUDED'] as const) {
          const authority = kind === 'SYNTHETIC_ADDED' ? 'BASE' : 'TOTAL';
          const r = calculateSyntheticRationalLine(
            line(
              {
                costs: [cost('c', '0')],
                price: {
                  kind: 'FIXED',
                  versionRef: 'r',
                  amount,
                  amountMode: 'LINE_TOTAL',
                  authority,
                  currency: DST,
                },
              },
              {
                roundingMode,
                treatment: { kind, versionRef: 't', rate: '0.5' },
              },
            ),
          );
          const old = roundSyntheticLine({
            occurrenceId: 'old',
            exactAuthoritativeAmount: amount,
            currency: DST,
            profile: {
              versionId: 'old',
              currency: DST,
              scale: 2,
              roundingMode,
              treatment: { kind, rateFraction: '0.5' },
            },
          });
          expect([r.base, r.component, r.total]).toEqual([
            old.base,
            old.component,
            old.total,
          ]);
        }
      }
    }
  });
  it('exact threshold equality passes, negative margin and undefined zero-revenue stay distinct', () => {
    const fixed = (amount: string) => ({
      kind: 'FIXED' as const,
      versionRef: 'r',
      amount,
      amountMode: 'LINE_TOTAL' as const,
      authority: 'BASE_AND_TOTAL' as const,
      currency: DST,
    });
    expect(
      calculateSyntheticRationalLine(
        line({
          costs: [cost('c', '80')],
          price: fixed('100'),
          marginPolicy: { versionRef: 'm', minimum: '0.2' },
        }),
      ).margin,
    ).toMatchObject({ actualMargin: q('1', '5'), state: 'PASS' });
    expect(
      calculateSyntheticRationalLine(
        line({ costs: [cost('c', '10')], price: fixed('5') }),
      ).margin,
    ).toMatchObject({
      actualMargin: q('-1'),
      actualMarkup: q('-1', '2'),
      state: 'BELOW_THRESHOLD',
    });
    expect(
      calculateSyntheticRationalLine(
        line({
          discounts: [
            {
              kind: 'PERCENT_ON_RUNNING_AUTHORITY',
              discountRef: 'all',
              ordinal: 1,
              fraction: '1',
            },
          ],
        }),
      ).margin,
    ).toMatchObject({
      actualMargin: null,
      actualMarkup: q('-1'),
      state: 'UNDEFINED',
    });
  });
  it('rejects missing cost entries in sparse arrays', () => {
    const emptySlots = new Array<SyntheticCostContribution>(1);
    const missingSecondCost = [cost('first', '25')];
    missingSecondCost.length = 2;

    for (const costs of [emptySlots, missingSecondCost]) {
      rejects(
        () => calculateSyntheticRationalLine(line({ costs })),
        'COST_COVERAGE_INCOMPLETE',
      );
    }
  });
  it('rejects incomplete or repeated costs and incompatible currency/basis', () => {
    const p = extendSyntheticRationalProcurement(procurement()).contribution;
    rejects(
      () => calculateSyntheticRationalLine(line({ costs: [] })),
      'COST_COVERAGE_INCOMPLETE',
    );
    rejects(
      () => calculateSyntheticRationalLine(line({ costs: [p, p] })),
      'COST_OCCURRENCE_DUPLICATE',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ costs: [p, { ...p, contributionRef: 'different-ref' }] }),
        ),
      'COST_OCCURRENCE_DUPLICATE',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            costs: [
              p,
              {
                ...p,
                contributionRef: 'different-kind-ref',
                kind: 'OTHER_EXPLICIT',
              },
            ],
          }),
        ),
      'COST_OCCURRENCE_DUPLICATE',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            costs: [
              cost('a', '1'),
              { ...cost('b', '2'), economicContributionRef: 'a' },
            ],
          }),
        ),
      'COST_OCCURRENCE_DUPLICATE',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ costs: [{ ...cost('a', '1'), currency: SRC }] }),
        ),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ costs: [{ ...cost('a', '1'), basisPolicyRef: 'other' }] }),
        ),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
  });
  it('rejects invalid price, authority, discount order, threshold and treatment', () => {
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            price: { kind: 'TARGET_MARGIN', versionRef: 'r', fraction: '1' },
          }),
        ),
      'PRICE_METHOD_INVALID',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            costs: [cost('c', '0')],
            price: { kind: 'TARGET_MARGIN', versionRef: 'r', fraction: '0.1' },
          }),
        ),
      'PRICE_METHOD_INVALID',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            price: {
              kind: 'FIXED',
              versionRef: 'r',
              amount: '2',
              amountMode: 'PER_SALE_UNIT',
              priceUnit: 'other',
              authority: 'BASE_AND_TOTAL',
              currency: DST,
            },
          }),
        ),
      'PRICE_METHOD_INVALID',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            price: {
              kind: 'FIXED',
              versionRef: 'r',
              amount: '2',
              amountMode: 'LINE_TOTAL',
              authority: 'TOTAL',
              currency: DST,
            },
          }),
        ),
      'PRICE_METHOD_INVALID',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            discounts: [
              {
                kind: 'FIXED_ON_RUNNING_AUTHORITY',
                discountRef: 'a',
                ordinal: 1,
                amount: '126',
                authority: 'BASE_AND_TOTAL',
                currency: DST,
              },
            ],
          }),
        ),
      'DISCOUNT_INVALID',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            discounts: [
              {
                kind: 'PERCENT_ON_RUNNING_AUTHORITY',
                discountRef: 'a',
                ordinal: 1,
                fraction: '1.01',
              },
            ],
          }),
        ),
      'DISCOUNT_INVALID',
    );
    for (const other of [
      { discountRef: 'a', ordinal: 2 },
      { discountRef: 'b', ordinal: 1 },
    ]) {
      rejects(
        () =>
          calculateSyntheticRationalLine(
            line({
              discounts: [
                {
                  kind: 'PERCENT_ON_RUNNING_AUTHORITY',
                  discountRef: 'a',
                  ordinal: 1,
                  fraction: '0.1',
                },
                {
                  kind: 'PERCENT_ON_RUNNING_AUTHORITY',
                  ...other,
                  fraction: '0.1',
                },
              ],
            }),
          ),
        'DISCOUNT_INVALID',
      );
    }
    rejects(
      () => calculateSyntheticRationalLine(line({ marginPolicy: undefined })),
      'MARGIN_POLICY_UNRESOLVED',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ marginPolicy: { versionRef: 'm', minimum: '1' } }),
        ),
      'MARGIN_POLICY_UNRESOLVED',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({}, { treatment: { kind: 'UNKNOWN' } }),
        ),
      'TREATMENT_UNRESOLVED',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(line({}, { roundingMode: undefined })),
      'ROUNDING_POLICY_UNRESOLVED',
    );
  });
  it('guards exact rationals and arithmetic size without truncation', () => {
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ costs: [cost('c', q('9'.repeat(4097)))] }),
        ),
      'ARITHMETIC_LIMIT',
    );
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({
            costs: [cost('c', q('9'.repeat(4096)))],
            price: { kind: 'MARKUP', versionRef: 'r', fraction: '9' },
          }),
        ),
      'ARITHMETIC_LIMIT',
    );
    for (const v of ['1.0', '-1', '1e2', q('0', '2'), q('1', '0'), q('2', '4')])
      rejects(
        () => calculateSyntheticRationalLine(line({ costs: [cost('c', v)] })),
        'COST_COVERAGE_INCOMPLETE',
      );
  });
  it('returns detached exact numeric result without quote readiness or approvals', () => {
    const c = { ...cost('c', '10') };
    const price = {
      kind: 'MARKUP' as const,
      versionRef: 'r',
      fraction: '0.25',
    };
    const inp = line({ costs: [c], price });
    const before = calculateSyntheticRationalLine(inp);
    expect(calculateSyntheticRationalLine(inp)).toEqual(before);
    c.exactCost = '20';
    price.fraction = '0.5';
    expect(before.exactCost).toEqual(q('10'));
    expect(before.total).toBe('12.50');
    expect(calculateSyntheticRationalLine(inp).total).toBe('30.00');
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.costContributions)).toBe(true);
    expect(Object.isFrozen(before.exactCost)).toBe(true);
    expect(before).not.toHaveProperty('readyForQuote');
    expect(before).not.toHaveProperty('approval');
  });
  it('checks a large bounded fixture', () => {
    const costs = Array.from({ length: 10000 }, (_, i) =>
      cost(`c-${i}`, '0.01'),
    );
    const r = calculateSyntheticRationalLine(line({ costs }));
    expect(r.exactCost).toEqual(q('100'));
    expect(r.total).toBe('125.00');
    rejects(
      () =>
        calculateSyntheticRationalLine(
          line({ costs: [...costs, cost('extra', '1')] }),
        ),
      'ARITHMETIC_LIMIT',
    );
  });
});
