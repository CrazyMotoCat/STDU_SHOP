/** Independent synthetic A02-C1 cost/coverage/allocation oracle. No approved
 * source/actor authority, live storage, sellable portions, pricing or readiness. */
import assert from 'node:assert/strict';
import { afterAll, describe, it } from 'vitest';
import {
  calculateA02CommercialCosting,
  A02CommercialError,
} from './commercial.js';
import type { A02ProcurementInput } from './procurement.js';

type Pair = Readonly<{ numerator: string; denominator: string }>;
type Fraction = readonly [bigint, bigint];
type RationalInput = string | Pair;
const pair = (numerator: string, denominator = '1'): Pair => ({
  numerator,
  denominator,
});

// Separate exact oracle: binary GCD, integer quotient+remainder, and an
// exact reduced rational representation. No floating-point money operands.
function gcdBinary(x: bigint, y: bigint): bigint {
  assert(x >= 0n && y >= 0n);
  if (x === 0n) return y;
  if (y === 0n) return x;
  let twos = 0n;
  while (((x | y) & 1n) === 0n) {
    x >>= 1n;
    y >>= 1n;
    twos++;
  }
  while ((x & 1n) === 0n) x >>= 1n;
  do {
    while ((y & 1n) === 0n) y >>= 1n;
    if (x > y) [x, y] = [y, x];
    y -= x;
  } while (y !== 0n);
  return x << twos;
}
function rational(n: bigint, d = 1n): Fraction {
  assert(n >= 0n && d > 0n);
  const g = gcdBinary(n, d);
  return [n / g, d / g];
}
function read(v: RationalInput): Fraction {
  if (typeof v === 'string') {
    assert.match(v, /^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/);
    const [whole, fractional = ''] = v.split('.');
    return rational(
      BigInt(whole! + fractional),
      10n ** BigInt(fractional.length),
    );
  }
  return rational(BigInt(v.numerator), BigInt(v.denominator));
}
function write(f: Fraction): Pair {
  return pair(f[0].toString(), f[1].toString());
}
function plus(a: Fraction, b: Fraction): Fraction {
  const shared = gcdBinary(a[1], b[1]);
  const ad = a[1] / shared,
    bd = b[1] / shared;
  return rational(a[0] * bd + b[0] * ad, a[1] * bd);
}
function minus(a: Fraction, b: Fraction): Fraction {
  return rational(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
}
function times(a: Fraction, b: Fraction): Fraction {
  const p = gcdBinary(a[0], b[1]),
    q = gcdBinary(b[0], a[1]);
  return rational((a[0] / p) * (b[0] / q), (a[1] / q) * (b[1] / p));
}
const stats = {
  completeCalls: 0,
  costRows: 0,
  allocationRecipients: 0,
  exactAllocationRows: 0,
  incompleteCalls: 0,
  deniedCalls: 0,
  seededBatches: 0,
  seededCostRows: 0,
  detachedReplays: 0,
};
afterAll(() =>
  console.log(
    'A02_C1_INDEPENDENT_ORACLE_RECEIPT ' +
      JSON.stringify({
        scope: 'PURE_SYNTHETIC_COST_ALLOCATION_ONLY',
        ...stats,
      }),
  ),
);
const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const refs = {
  costingRef: id(1),
  draftVersionRef: id(2),
  technicalBasisRef: id(3),
  sellerFinancialProfileVersionRef: id(4),
  costBasisPolicyVersionRef: id(5),
} as const;
const sourceAt = '2020-01-01T00:00:00.123456Z',
  recordedAt = '2020-01-01T00:00:00.654321Z',
  expiry = '2099-12-31T23:59:59.987654Z';
const A = id(10),
  B = id(11),
  D = id(12);
type EconomicKind =
  'PROCUREMENT' | 'WORK' | 'SERVICE' | 'OVERHEAD' | 'LOGISTICS';
type Economic = {
  economicContributionRef: string;
  kind: EconomicKind;
  sourceOccurrenceRefs: string[];
};
type Recipient = { salesLineRef: string; kind: 'STANDARD' | 'DELIVERY' };
type Link = { costOccurrenceRef: string; costVersionRef: string };
type Common = Link & {
  basisPolicyVersionRef: string;
  currency: 'DST';
  coveredEconomicContributionRefs: string[];
  basisOccurrenceRefs: Link[];
};
type Confirmation = {
  receiptRef: string;
  evidenceRef: string;
  confirmedBy: string;
  confirmedAt: string;
  reason: string;
  costingRef: string;
  draftVersionRef: string;
  technicalBasisRef: string;
  sellerFinancialProfileVersionRef: string;
  costBasisPolicyVersionRef: string;
  costOccurrenceRef: string;
  costVersionRef: string;
  currency: 'DST';
};
type Cost = Common &
  (
    | {
        kind: 'PROCUREMENT';
        procurementOccurrenceRef: string;
        procurementBindingRef: string;
        procurementReceiptRef: string | null;
      }
    | ({ confirmation: Confirmation } & (
        | {
            kind: 'LABOR';
            normVersionRef: string;
            rateVersionRef: string;
            quantityMode: 'COUNT_OF_OPERATIONS' | 'MEASURED_BASIS';
            normQuantity: string;
            normUnitRef: string;
            quantityUnitRef: string;
            normHoursPerUnit: string;
            complexityFactor: Pair;
            hourRate: string;
          }
        | {
            kind: 'FIXED_SERVICE';
            priceBasis: 'LINE_TOTAL' | 'PER_CONFIRMED_UNIT';
            amount: string;
            rateAuthority:
              | { kind: 'VERSIONED_RATE'; rateVersionRef: string }
              | { kind: 'MANUAL_CONFIRMED' };
            quantity?: string;
            unitRef?: string;
          }
        | {
            kind: 'OVERHEAD';
            method: 'EXPLICIT_AMOUNT';
            amount: string;
            policyVersionRef: string;
          }
        | {
            kind: 'OVERHEAD';
            method: 'EXPLICIT_RATE';
            rateFraction: Pair;
            policyVersionRef: string;
          }
        | {
            kind: 'LOGISTICS';
            logisticsKind: 'DELIVERY' | 'PACKAGING' | 'ADDITIONAL';
            amount: string;
            conditionVersionRef: string;
          }
      ))
  );
type Allocation = Link & {
  allocationRef: string;
  salesLineRef: string;
  amount: Pair;
  currency: 'DST';
  basisPolicyVersionRef: string;
  evidenceRef: string;
};
type Plan = Link & {
  mode: 'SELF_PICKUP' | 'SEPARATE_LINE' | 'INCLUDED_ALLOCATIONS';
  evidenceRef: string;
  salesLineRefs: string[];
};
type Input = {
  kind: 'A02_COST_ALLOCATION_ONLY_V1';
  procurement: A02ProcurementInput;
  basis: typeof refs & {
    currency: 'DST';
    economicContributions: Economic[];
    allocationRecipients: Recipient[];
  };
  costInputs: Cost[];
  allocations: Allocation[];
  logisticsPlans: Plan[];
};
function procurement(identity = false): A02ProcurementInput {
  const occurrences = [0, 1].map((i) => {
    const b = 100 + 100 * i,
      occurrenceRef = id(b + 1),
      bindingRef = id(b + 2),
      quantity = identity ? '1' : i === 0 ? '2.125' : '7.5',
      quotedAmount = identity ? '1' : i === 0 ? '10.125' : '5.125',
      priceUnit = identity ? ('PCS' as const) : ('PACK' as const),
      currency = identity ? ('DST' as const) : ('SRC' as const);
    const source = {
      offerRef: id(b + 4),
      offerRevisionRef: id(b + 5),
      supplierRef: id(b + 6),
      supplierVersionRef: id(b + 7),
      effectiveMatchRef: id(b + 8),
      monetaryBasisRevisionRef: id(b + 9),
      productRef: id(6),
      productVersionRef: id(7),
      quotedAmount,
      currency,
      priceUnit,
      sourceObservedAt: sourceAt,
      recordedAt,
      expiresAt: expiry,
      cutoffAt: expiry,
    };
    return {
      occurrenceRef,
      ordinal: i + 1,
      productRef: source.productRef,
      productVersionRef: source.productVersionRef,
      quantity,
      requestedUnit: 'PCS' as const,
      bindingRef,
      choice: {
        kind: 'A02_CHOICE' as const,
        mode: 'NEW_CHOICE' as const,
        receipt: {
          receiptRef: id(b + 3),
          originalDraftVersionRef: refs.draftVersionRef,
          costingRef: refs.costingRef,
          technicalBasisRef: refs.technicalBasisRef,
          occurrenceRef,
          sellerFinancialProfileVersionRef:
            refs.sellerFinancialProfileVersionRef,
          costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
          requestedQuantity: quantity,
          requestedUnit: 'PCS' as const,
          source,
          unitConfirmation: identity
            ? {
                kind: 'IDENTICAL' as const,
                receiptRef: id(b + 10),
                evidenceRef: id(b + 11),
                requestedUnit: 'PCS' as const,
                priceUnit: 'PCS' as const,
              }
            : {
                kind: 'EXPLICIT_CONVERSION' as const,
                receiptRef: id(b + 10),
                evidenceRef: id(b + 11),
                requestedUnit: 'PCS' as const,
                priceUnit: 'PACK' as const,
                priceUnitsPerRequestedUnit:
                  i === 0 ? pair('2', '3') : pair('1', '7'),
              },
          billingConfirmation:
            identity || i === 1
              ? {
                  kind: 'AS_CONVERTED' as const,
                  receiptRef: id(b + 12),
                  evidenceRef: id(b + 13),
                }
              : {
                  kind: 'MINIMUM_AND_MULTIPLE' as const,
                  receiptRef: id(b + 12),
                  evidenceRef: id(b + 13),
                  minimumPriceUnits: '1.5',
                  multiplePriceUnits: '0.25',
                },
          amountBasisConfirmation: identity
            ? {
                operation: 'WHOLE_QUOTED' as const,
                sourceBasis: 'EXPLICIT_NO_COMPONENT' as const,
                receiptRef: id(b + 14),
                evidenceRef: id(b + 15),
                costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
              }
            : {
                operation:
                  i === 0
                    ? ('ADD_CONFIRMED_NONINCLUDED' as const)
                    : ('REMOVE_CONFIRMED_INCLUDED' as const),
                sourceBasis:
                  i === 0 ? ('NET_AMOUNT' as const) : ('GROSS_AMOUNT' as const),
                receiptRef: id(b + 14),
                evidenceRef: id(b + 15),
                costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
                componentPerPriceUnit: i === 0 ? '0.375' : '0.125',
                componentUnit: 'PACK' as const,
                componentCurrency: 'SRC' as const,
              },
          fxConfirmation: identity
            ? {
                kind: 'IDENTICAL_CURRENCY' as const,
                receiptRef: id(b + 16),
                evidenceRef: id(b + 17),
                fromCurrency: 'DST' as const,
                toCurrency: 'DST' as const,
              }
            : {
                kind: 'EXPLICIT_FX' as const,
                receiptRef: id(b + 16),
                evidenceRef: id(b + 17),
                fromCurrency: 'SRC' as const,
                toCurrency: 'DST' as const,
                targetUnitsPerSourceUnit:
                  i === 0 ? pair('5', '11') : pair('13', '9'),
                sourceRef: id(b + 18),
                rateObservedAt: sourceAt,
                validity: {
                  kind: 'EXPLICIT_UNTIL' as const,
                  policyVersionRef: id(b + 19),
                  validUntil: expiry,
                },
              },
        },
      },
    };
  });
  return {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    ...refs,
    calculationCurrency: 'DST',
    occurrences,
  };
}
function blank(p = procurement()): Input {
  return {
    kind: 'A02_COST_ALLOCATION_ONLY_V1',
    procurement: p,
    basis: {
      ...refs,
      currency: 'DST',
      economicContributions: [],
      allocationRecipients: [
        { salesLineRef: A, kind: 'STANDARD' },
        { salesLineRef: B, kind: 'STANDARD' },
        { salesLineRef: D, kind: 'DELIVERY' },
      ],
    },
    costInputs: [],
    allocations: [],
    logisticsPlans: [],
  };
}
function link(c: Link): Link {
  return {
    costOccurrenceRef: c.costOccurrenceRef,
    costVersionRef: c.costVersionRef,
  };
}
function common(
  n: number,
  economic: string,
  basisOccurrenceRefs: Link[] = [],
): Common {
  return {
    costOccurrenceRef: id(1000 + n * 30),
    costVersionRef: id(1001 + n * 30),
    basisPolicyVersionRef: refs.costBasisPolicyVersionRef,
    currency: 'DST',
    coveredEconomicContributionRefs: [economic],
    basisOccurrenceRefs,
  };
}
function confirm(n: number, c: Link): Confirmation {
  return {
    ...refs,
    ...link(c),
    currency: 'DST',
    receiptRef: id(1002 + n * 30),
    evidenceRef: id(1003 + n * 30),
    confirmedBy: id(8),
    confirmedAt: sourceAt,
    reason: 'Explicit fictional confirmed cost',
  };
}
function origin(
  p: Input,
  n: number,
  kind: EconomicKind,
  sourceRefs?: string[],
) {
  const e = id(9000 + n);
  p.basis.economicContributions.push({
    economicContributionRef: e,
    kind,
    sourceOccurrenceRefs: sourceRefs ?? [
      p.procurement.occurrences[n % p.procurement.occurrences.length]!
        .occurrenceRef,
    ],
  });
  return e;
}
function addProcurement(p: Input) {
  for (const [i, o] of p.procurement.occurrences.entries()) {
    p.basis.economicContributions.push({
      economicContributionRef: o.occurrenceRef,
      kind: 'PROCUREMENT',
      sourceOccurrenceRefs: [o.occurrenceRef],
    });
    p.costInputs.push({
      ...common(i, o.occurrenceRef),
      kind: 'PROCUREMENT',
      procurementOccurrenceRef: o.occurrenceRef,
      procurementBindingRef: o.bindingRef,
      procurementReceiptRef:
        o.choice.kind === 'UNKNOWN'
          ? null
          : o.choice.kind === 'LEGACY_A01'
            ? o.choice.receiptRef
            : o.choice.receipt.receiptRef,
    });
  }
}
function labor(
  p: Input,
  n: number,
  mode: 'COUNT_OF_OPERATIONS' | 'MEASURED_BASIS',
  quantity: string,
  hours: string,
  complexity: Pair,
  rate: string,
) {
  const c = common(n, origin(p, n, 'WORK'));
  const row: Cost = {
    ...c,
    kind: 'LABOR',
    confirmation: confirm(n, c),
    normVersionRef: id(1004 + n * 30),
    rateVersionRef: id(1005 + n * 30),
    quantityMode: mode,
    normQuantity: quantity,
    normUnitRef: id(1006 + n * 30),
    quantityUnitRef: id(1006 + n * 30),
    normHoursPerUnit: hours,
    complexityFactor: complexity,
    hourRate: rate,
  };
  p.costInputs.push(row);
  return row;
}
function service(p: Input, n: number, amount: string, quantity?: string) {
  const c = common(n, origin(p, n, 'SERVICE'));
  const row: Cost = {
    ...c,
    kind: 'FIXED_SERVICE',
    confirmation: confirm(n, c),
    priceBasis: quantity === undefined ? 'LINE_TOTAL' : 'PER_CONFIRMED_UNIT',
    amount,
    rateAuthority:
      quantity === undefined
        ? { kind: 'VERSIONED_RATE', rateVersionRef: id(1004 + n * 30) }
        : { kind: 'MANUAL_CONFIRMED' },
    ...(quantity === undefined ? {} : { quantity, unitRef: id(1006 + n * 30) }),
  };
  p.costInputs.push(row);
  return row;
}
function overhead(p: Input, n: number, rate: Pair | string, base: Link[] = []) {
  const c = common(n, origin(p, n, 'OVERHEAD'), base);
  const row: Cost =
    typeof rate === 'string'
      ? {
          ...c,
          kind: 'OVERHEAD',
          method: 'EXPLICIT_AMOUNT',
          amount: rate,
          policyVersionRef: id(1004 + n * 30),
          confirmation: confirm(n, c),
        }
      : {
          ...c,
          kind: 'OVERHEAD',
          method: 'EXPLICIT_RATE',
          rateFraction: rate,
          policyVersionRef: id(1004 + n * 30),
          confirmation: confirm(n, c),
        };
  p.costInputs.push(row);
  return row;
}
function logistics(
  p: Input,
  n: number,
  amount: string,
  mode: Plan['mode'],
  recipients: string[],
  kind: 'DELIVERY' | 'PACKAGING' | 'ADDITIONAL' = 'DELIVERY',
) {
  const c = common(n, origin(p, n, 'LOGISTICS'));
  const row: Cost = {
    ...c,
    kind: 'LOGISTICS',
    logisticsKind: kind,
    amount,
    conditionVersionRef: id(1004 + n * 30),
    confirmation: confirm(n, c),
  };
  p.costInputs.push(row);
  p.logisticsPlans.push({
    ...link(c),
    mode,
    evidenceRef: id(1008 + n * 30),
    salesLineRefs: recipients,
  });
  return row;
}
function allocation(p: Input, c: Link, salesLineRef: string, amount: Pair) {
  const n = p.allocations.length;
  p.allocations.push({
    ...link(c),
    allocationRef: id(20000 + 2 * n),
    salesLineRef,
    amount,
    currency: 'DST',
    basisPolicyVersionRef: refs.costBasisPolicyVersionRef,
    evidenceRef: id(20001 + 2 * n),
  });
}
// Oracle uses exact arithmetic independently of A02-P/C implementation. The
// upstream two fixed procurement fixture outcomes are pinned Python Fraction
// values, not results from an imported production/development calculator.
function oracleCost(
  p: Input,
  knownProc: readonly Pair[] = [pair('315', '44'), pair('325', '42')],
): Map<string, Fraction> {
  const cost = new Map<string, Fraction>(),
    pRows = p.costInputs.filter((c) => c.kind === 'PROCUREMENT');
  for (const c of p.costInputs) {
    let value: Fraction | undefined;
    if (c.kind === 'PROCUREMENT') {
      const index = p.procurement.occurrences.findIndex(
        (x) => x.occurrenceRef === c.procurementOccurrenceRef,
      );
      assert(index >= 0 && pRows.includes(c));
      value = read(knownProc[index]!);
    } else if (c.kind === 'LABOR')
      value = times(
        times(read(c.normQuantity), read(c.normHoursPerUnit)),
        times(read(c.complexityFactor), read(c.hourRate)),
      );
    else if (c.kind === 'FIXED_SERVICE')
      value =
        c.priceBasis === 'LINE_TOTAL'
          ? read(c.amount)
          : times(read(c.amount), read(c.quantity!));
    else if (c.kind === 'LOGISTICS') value = read(c.amount);
    else if (c.method === 'EXPLICIT_AMOUNT') value = read(c.amount);
    if (value !== undefined) cost.set(c.costOccurrenceRef, value);
  }
  for (const c of p.costInputs) {
    if (c.kind === 'OVERHEAD' && c.method === 'EXPLICIT_RATE') {
      const basis = c.basisOccurrenceRefs.reduce<Fraction>(
        (total, x) => plus(total, cost.get(x.costOccurrenceRef)!),
        [0n, 1n],
      );
      cost.set(c.costOccurrenceRef, times(basis, read(c.rateFraction)));
    }
  }
  assert.equal(cost.size, p.costInputs.length);
  return cost;
}
function allocate(
  p: Input,
  expected: Map<string, Fraction>,
  spec: Map<string, readonly [string, Pair][]>,
) {
  for (const c of p.costInputs) {
    const shares = spec.get(c.costOccurrenceRef);
    assert(shares && shares.length > 0);
    for (const [recipient, ratio] of shares)
      allocation(
        p,
        c,
        recipient,
        write(times(expected.get(c.costOccurrenceRef)!, read(ratio))),
      );
  }
}
function mixed(values?: {
  labor1: [string, string, Pair, string];
  labor2: [string, string, Pair, string];
  service1: string;
  service2: [string, string];
  overheadRate: Pair;
  overheadAmount: string;
  logisticsSeparate: string;
  logisticsIncluded: string;
}): Input {
  const p = blank();
  addProcurement(p);
  const l1 = values?.labor1 ?? ['3', '0.125', pair('7', '3'), '19.2'],
    l2 = values?.labor2 ?? ['2.125', '0.25', pair('5', '7'), '12.5'];
  const a = labor(p, 2, 'COUNT_OF_OPERATIONS', ...l1),
    b = labor(p, 3, 'MEASURED_BASIS', ...l2),
    s1 = service(p, 4, values?.service1 ?? '2.75'),
    s2 = service(p, 5, ...(values?.service2 ?? ['0.8', '1.5'])),
    h = overhead(p, 6, values?.overheadRate ?? pair('1', '7'), [
      link(p.costInputs[0]!),
      link(a),
      link(s1),
    ]),
    h2 = overhead(p, 7, values?.overheadAmount ?? '0.3'),
    d = logistics(p, 8, values?.logisticsSeparate ?? '1.125', 'SEPARATE_LINE', [
      D,
    ]),
    i = logistics(
      p,
      9,
      values?.logisticsIncluded ?? '0.75',
      'INCLUDED_ALLOCATIONS',
      [A, B],
    ),
    z = logistics(p, 10, '0', 'SELF_PICKUP', [A]);
  const w = pair('1'),
    spec = new Map<string, readonly [string, Pair][]>();
  for (const c of [p.costInputs[0]!, a, s1, h2, z])
    spec.set(c.costOccurrenceRef, [[A, w]]);
  for (const c of [p.costInputs[1]!, b, s2])
    spec.set(c.costOccurrenceRef, [[B, w]]);
  spec.set(h.costOccurrenceRef, [
    [A, pair('2', '3')],
    [B, pair('1', '3')],
  ]);
  spec.set(d.costOccurrenceRef, [[D, w]]);
  spec.set(i.costOccurrenceRef, [
    [A, pair('1', '3')],
    [B, pair('2', '3')],
  ]);
  allocate(p, oracleCost(p), spec);
  return p;
}
function forbiddenCommercialFields(result: unknown) {
  const keys = new Set([
    'salesTotal',
    'salePrice',
    'rounded',
    'roundedTotal',
    'roundedBase',
    'tax',
    'margin',
    'markup',
    'quoteReadiness',
    'readyForQuoteDraft',
    'displayMoney',
    'discounts',
    'roundingMode',
    'scale',
    'coveragePortions',
    'sellableContributionRefs',
  ]);
  function visit(v: unknown) {
    if (v && typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) {
        assert(!keys.has(k), 'Unexpected out-of-scope field ' + k);
        visit(item);
      }
    } else if (typeof v === 'string')
      assert(
        ![
          'READY_FOR_QUOTE_DRAFT',
          'READY_FOR_QUOTE',
          'MARGIN_PASS',
          'APPROVED',
        ].includes(v),
      );
  }
  visit(result);
}
function check(p: Input, knownProc?: readonly Pair[]) {
  const before = structuredClone(p),
    expected = oracleCost(p, knownProc),
    r = calculateA02CommercialCosting(p);
  assert.deepEqual(p, before, 'caller inputs must not be rewritten');
  assert.equal(r.state, 'CALCULATED');
  assert.deepEqual(r.issues, []);
  assert.equal(r.costLines.length, p.costInputs.length);
  assert.equal(r.recipientCosts.length, p.basis.allocationRecipients.length);
  const costIds = new Set<string>();
  for (const c of r.costLines) {
    assert(!costIds.has(c.costOccurrenceRef));
    costIds.add(c.costOccurrenceRef);
    const input = p.costInputs.find(
      (x) => x.costOccurrenceRef === c.costOccurrenceRef,
    )!;
    assert(input);
    assert.equal(c.costVersionRef, input.costVersionRef);
    assert.equal(c.kind, input.kind);
    assert.deepEqual(
      c.coveredEconomicContributionRefs,
      input.coveredEconomicContributionRefs,
    );
    assert.deepEqual(c.basisOccurrenceRefs, input.basisOccurrenceRefs);
    assert.deepEqual(c.exactCost, write(expected.get(c.costOccurrenceRef)!));
  }
  const sums = new Map<string, Fraction>();
  const recipientSums = new Map<string, Fraction>();
  for (const a of p.allocations) {
    sums.set(
      a.costOccurrenceRef,
      plus(sums.get(a.costOccurrenceRef) ?? [0n, 1n], read(a.amount)),
    );
    recipientSums.set(
      a.salesLineRef,
      plus(recipientSums.get(a.salesLineRef) ?? [0n, 1n], read(a.amount)),
    );
  }
  for (const [k, v] of expected)
    assert.deepEqual(
      write(sums.get(k)!),
      write(v),
      'exact allocation conservation',
    );
  for (const row of r.recipientCosts) {
    assert(recipientSums.has(row.salesLineRef));
    assert.deepEqual(
      row.exactCost,
      write(recipientSums.get(row.salesLineRef)!),
    );
  }
  const total = write(
    [...expected.values()].reduce(plus, [0n, 1n] as Fraction),
  );
  assert.deepEqual(
    write([...recipientSums.values()].reduce(plus, [0n, 1n] as Fraction)),
    total,
  );
  assert.deepEqual(r.scope, {
    kind: 'COST_ALLOCATION_ONLY',
    currency: 'DST',
    costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
    exactCost: total,
  });
  forbiddenCommercialFields(r);
  stats.completeCalls++;
  stats.costRows += p.costInputs.length;
  stats.allocationRecipients += p.basis.allocationRecipients.length;
  stats.exactAllocationRows += p.allocations.length;
  return r;
}
type Path = readonly (string | number)[];
const del = Symbol('remove');
function alter(input: unknown, path: Path, value: unknown): unknown {
  const c = structuredClone(input) as Record<string | number, unknown>;
  let parent = c;
  for (const k of path.slice(0, -1)) {
    const v = parent[k];
    assert(v && typeof v === 'object');
    parent = v as Record<string | number, unknown>;
  }
  const last = path.at(-1);
  assert(last !== undefined);
  if (value === del) delete parent[last];
  else parent[last] = value;
  return c;
}
const row = (i: number, ...path: Path): Path => ['costInputs', i, ...path];
const alloc = (i: number, ...path: Path): Path => ['allocations', i, ...path];
const plan = (i: number, ...path: Path): Path => ['logisticsPlans', i, ...path];
function denied(input: unknown, code?: string) {
  assert.throws(
    () => calculateA02CommercialCosting(input),
    (e: unknown) =>
      e instanceof A02CommercialError && (!code || e.code === code),
  );
  stats.deniedCalls++;
}
function incomplete(input: unknown, code?: string) {
  const before = structuredClone(input),
    r = calculateA02CommercialCosting(input);
  assert.deepEqual(input, before);
  assert.equal(r.state, 'INCOMPLETE');
  assert.equal(r.scope.exactCost, null);
  assert(r.issues.length > 0);
  if (code)
    assert(
      r.issues.some((x) => x.code === code),
      'Expected ' + code + ' got ' + r.issues.map((x) => x.code),
    );
  forbiddenCommercialFields(r);
  stats.incompleteCalls++;
  return r;
}
function canonicalDecimal(units: number, scale: number): string {
  assert(Number.isSafeInteger(units) && units >= 0);
  if (scale === 0) return String(units);
  const digits = String(units).padStart(scale + 1, '0'),
    fraction = digits.slice(-scale).replace(/0+$/, '');
  return digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}
function randomGenerator(seed: bigint) {
  let state = seed;
  return (limit: number) => {
    state =
      (state * 6364136223846793005n + 1442695040888963407n) &
      ((1n << 64n) - 1n);
    return Number((state >> 32n) % BigInt(limit));
  };
}

describe('A02-C1 independent exact cost composition and allocation conservation', () => {
  it('matches independent pinned Fraction goldens over mixed procurement, two labor modes, service, overhead and logistics', () => {
    const p = mixed(),
      r = check(p);
    assert.deepEqual(r.scope.exactCost, pair('3428489', '73920'));
    assert.deepEqual(
      r.costLines.map((x) => x.costOccurrenceRef),
      p.costInputs.map((x) => x.costOccurrenceRef),
    );
    assert.deepEqual(
      r.recipientCosts.map((x) => x.salesLineRef),
      p.basis.allocationRecipients.map((x) => x.salesLineRef),
    );
    assert.deepEqual(
      r.costLines.map((x) => x.exactCost),
      [
        pair('315', '44'),
        pair('325', '42'),
        pair('84', '5'),
        pair('2125', '448'),
        pair('11', '4'),
        pair('6', '5'),
        pair('1469', '385'),
        pair('3', '10'),
        pair('9', '8'),
        pair('3', '4'),
        pair('0'),
      ],
    );
    assert.deepEqual(
      r.recipientCosts.map((x) => x.exactCost),
      [pair('137689', '4620'), pair('228461', '14784'), pair('9', '8')],
    );
    assert.deepEqual(
      p.allocations
        .filter(
          (x) => x.costOccurrenceRef === p.costInputs[6]!.costOccurrenceRef,
        )
        .map((x) => x.amount),
      [pair('2938', '1155'), pair('1469', '1155')],
    );
    assert.equal(
      new Set(r.costLines.flatMap((x) => x.coveredEconomicContributionRefs))
        .size,
      p.basis.economicContributions.length,
    );
  });
  it('reproduces only the accepted W-01 internal cost portion 289.2+10, without a sales rule or rounding', () => {
    let input: unknown = procurement();
    for (const [path, value] of [
      [['occurrences'], [procurement().occurrences[0]]],
      [['occurrences', 0, 'quantity'], '10'],
      [['occurrences', 0, 'choice', 'receipt', 'requestedQuantity'], '10'],
      [['occurrences', 0, 'choice', 'receipt', 'source', 'quotedAmount'], '30'],
      [
        [
          'occurrences',
          0,
          'choice',
          'receipt',
          'unitConfirmation',
          'priceUnitsPerRequestedUnit',
        ],
        pair('1', '4'),
      ],
      [
        [
          'occurrences',
          0,
          'choice',
          'receipt',
          'billingConfirmation',
          'minimumPriceUnits',
        ],
        '1',
      ],
      [
        [
          'occurrences',
          0,
          'choice',
          'receipt',
          'billingConfirmation',
          'multiplePriceUnits',
        ],
        '1',
      ],
      [
        ['occurrences', 0, 'choice', 'receipt', 'amountBasisConfirmation'],
        {
          operation: 'WHOLE_QUOTED',
          sourceBasis: 'NET_AMOUNT',
          receiptRef: id(114),
          evidenceRef: id(115),
          costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
        },
      ],
      [
        [
          'occurrences',
          0,
          'choice',
          'receipt',
          'fxConfirmation',
          'targetUnitsPerSourceUnit',
        ],
        pair('2'),
      ],
    ] as [Path, unknown][])
      input = alter(input, path, value);
    const p = blank(input as A02ProcurementInput);
    p.basis.allocationRecipients = [
      { salesLineRef: A, kind: 'STANDARD' },
      { salesLineRef: B, kind: 'STANDARD' },
    ];
    addProcurement(p);
    const l = labor(
        p,
        2,
        'COUNT_OF_OPERATIONS',
        '2',
        '1.5',
        pair('6', '5'),
        '20',
      ),
      o = overhead(p, 3, pair('1', '10'), [link(p.costInputs[0]!), link(l)]),
      t = logistics(p, 4, '12', 'INCLUDED_ALLOCATIONS', [A]),
      svc = service(p, 5, '10');
    const expected = oracleCost(p, [pair('180')]);
    allocate(
      p,
      expected,
      new Map([
        [p.costInputs[0]!.costOccurrenceRef, [[A, pair('1')]]],
        [l.costOccurrenceRef, [[A, pair('1')]]],
        [o.costOccurrenceRef, [[A, pair('1')]]],
        [t.costOccurrenceRef, [[A, pair('1')]]],
        [svc.costOccurrenceRef, [[B, pair('1')]]],
      ]),
    );
    const r = check(p, [pair('180')]);
    assert.deepEqual(
      r.costLines.map((x) => x.exactCost),
      [pair('180'), pair('72'), pair('126', '5'), pair('12'), pair('10')],
    );
    assert.deepEqual(
      r.recipientCosts.map((x) => x.exactCost),
      [pair('1446', '5'), pair('10')],
    );
    assert.deepEqual(r.scope.exactCost, pair('1496', '5'));
  });
  it('distinguishes explicit zero labor hours/rate, zero service/overhead/self-pickup and an actual zero-only recipient from absent inputs', () => {
    const p = mixed({
      labor1: ['3', '0', pair('7', '3'), '19.2'],
      labor2: ['2.125', '0.25', pair('5', '7'), '0'],
      service1: '0',
      service2: ['0', '1.5'],
      overheadRate: pair('0'),
      overheadAmount: '0',
      logisticsSeparate: '1.125',
      logisticsIncluded: '0',
    });
    const zeroRecipient = id(13);
    p.basis.allocationRecipients.push({
      salesLineRef: zeroRecipient,
      kind: 'STANDARD',
    });
    const explicitZero = service(p, 11, '0');
    allocation(p, explicitZero, zeroRecipient, pair('0'));
    const r = check(p);
    assert.deepEqual(
      r.recipientCosts.find((x) => x.salesLineRef === zeroRecipient)!.exactCost,
      pair('0'),
    );
    for (const i of [2, 3, 4, 5, 6, 7, 9, 10, 11])
      assert.deepEqual(r.costLines[i]!.exactCost, pair('0'));
    denied(
      alter(
        p,
        ['allocations'],
        p.allocations.filter((a) => a.salesLineRef !== zeroRecipient),
      ),
      'ALLOCATION_MISMATCH',
    );
  });
  it('rejects phantom zero recipients from zero shares of positive costs but permits explicit zero input and zero share on a positive recipient', () => {
    const p = mixed(),
      z = id(13);
    p.basis.allocationRecipients.push({ salesLineRef: z, kind: 'STANDARD' });
    allocation(p, p.costInputs[0]!, z, pair('0'));
    denied(p, 'ALLOCATION_MISMATCH');
    const explicit = service(p, 11, '0');
    allocation(p, explicit, z, pair('0'));
    const accepted = check(p);
    assert.deepEqual(
      accepted.recipientCosts.find((x) => x.salesLineRef === z)!.exactCost,
      pair('0'),
    );
    const positive = mixed();
    allocation(positive, positive.costInputs[0]!, B, pair('0'));
    check(positive);
  });
  it('accepts distinct explicit separate delivery cost entries sharing one dedicated recipient, without counting one delivery twice', () => {
    const p = mixed(),
      d2 = logistics(p, 11, '2.125', 'SEPARATE_LINE', [D]);
    allocation(p, d2, D, pair('17', '8'));
    const r = check(p);
    assert.deepEqual(
      r.recipientCosts.find((x) => x.salesLineRef === D)!.exactCost,
      pair('13', '4'),
    );
    denied(
      alter(p, ['logisticsPlans', 3, 'mode'], 'INCLUDED_ALLOCATIONS'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
  });
  it('checks independent seeded 128 mixed batches and all exact allocations/recipient totals', () => {
    const next = randomGenerator(0x87f95e167103c2b9n),
      frac = () => write(rational(BigInt(1 + next(37)), BigInt(1 + next(31))));
    for (let i = 0; i < 128; i++) {
      const p = mixed({
        labor1: [
          String(1 + next(20)),
          canonicalDecimal(next(900000), 4),
          frac(),
          canonicalDecimal(next(999999), 3),
        ],
        labor2: [
          canonicalDecimal(1 + next(900000), 5),
          canonicalDecimal(next(900000), 4),
          frac(),
          canonicalDecimal(next(999999), 3),
        ],
        service1: canonicalDecimal(next(900000), 4),
        service2: [
          canonicalDecimal(next(900000), 4),
          canonicalDecimal(1 + next(900000), 4),
        ],
        overheadRate: i % 9 === 0 ? pair('0') : frac(),
        overheadAmount: canonicalDecimal(next(900000), 4),
        logisticsSeparate: canonicalDecimal(1 + next(900000), 4),
        logisticsIncluded: canonicalDecimal(next(900000), 4),
      });
      check(p);
      stats.seededBatches++;
      stats.seededCostRows += p.costInputs.length;
    }
  });
  it('keeps huge input rational exact beyond binary Number and respects 4096-digit canonical bounds', () => {
    const p = mixed({
      labor1: ['3', '0.125', pair('7', '3'), '19.2'],
      labor2: [
        '9007199254740993.000001',
        '0.125',
        pair('11', '7'),
        '9007199254740993.000003',
      ],
      service1: '2.75',
      service2: ['0.8', '1.5'],
      overheadRate: pair('1', '7'),
      overheadAmount: '0.3',
      logisticsSeparate: '1.125',
      logisticsIncluded: '0.75',
    });
    assert.deepEqual(
      check(p).costLines[3]!.exactCost,
      pair('892426022560673696812458977653747603692000033', '56000000000000'),
    );
    const bound = blank(procurement(true));
    bound.basis.allocationRecipients = [
      { salesLineRef: A, kind: 'STANDARD' },
      { salesLineRef: B, kind: 'STANDARD' },
    ];
    addProcurement(bound);
    const huge = '1' + '0'.repeat(4095),
      l = labor(bound, 2, 'MEASURED_BASIS', '1', '1', pair(huge), '1');
    allocation(bound, bound.costInputs[0]!, A, pair('1'));
    allocation(bound, bound.costInputs[1]!, B, pair('1'));
    allocation(bound, l, A, pair(huge));
    const x = check(bound, [pair('1'), pair('1')]);
    assert.deepEqual(x.scope.exactCost, pair((BigInt(huge) + 2n).toString()));
    const tooLarge = alter(
      bound,
      row(2, 'complexityFactor', 'numerator'),
      '1' + huge,
    );
    denied(tooLarge, 'ARITHMETIC_LIMIT');
  });
  it('permits 32 cost and 32 recipient rows with exactly 128 conserved allocations, denies counts beyond limit', () => {
    const p = blank(procurement(true));
    p.basis.allocationRecipients = Array.from({ length: 32 }, (_, i) => ({
      salesLineRef: id(40000 + i),
      kind: 'STANDARD',
    }));
    addProcurement(p);
    for (let n = 2; n < 32; n++)
      labor(p, n, 'COUNT_OF_OPERATIONS', '1', '1', pair('1'), '1');
    const known = oracleCost(p, [pair('1'), pair('1')]);
    const specs = new Map<string, readonly [string, Pair][]>();
    for (const [i, c] of p.costInputs.entries())
      specs.set(
        c.costOccurrenceRef,
        Array.from({ length: 4 }, (_, j) => [
          p.basis.allocationRecipients[(i + j) % 32]!.salesLineRef,
          pair('1', '4'),
        ]),
      );
    allocate(p, known, specs);
    const r = check(p, [pair('1'), pair('1')]);
    assert.equal(p.allocations.length, 128);
    assert.deepEqual(r.scope.exactCost, pair('32'));
    assert(
      r.recipientCosts.every(
        (x) =>
          x.exactCost?.numerator === '1' && x.exactCost?.denominator === '1',
      ),
    );
    denied(
      alter(p, ['allocations'], [...p.allocations, p.allocations[0]]),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(p, ['costInputs'], [...p.costInputs, p.costInputs[0]]),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions'],
        [...p.basis.economicContributions, p.basis.economicContributions[0]],
      ),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        p,
        ['basis', 'allocationRecipients'],
        [
          ...p.basis.allocationRecipients,
          { salesLineRef: id(99990), kind: 'STANDARD' },
        ],
      ),
      'ARITHMETIC_LIMIT',
    );
  });
  it('permits a deliberately declared fixed-service covered work+service set and separate legitimate packaging/additional cost', () => {
    const p = mixed();
    const other = origin(p, 11, 'WORK', [
      p.procurement.occurrences[0]!.occurrenceRef,
    ]);
    p.costInputs[4]!.coveredEconomicContributionRefs.push(other);
    let variant = alter(p, row(9, 'logisticsKind'), 'PACKAGING') as Input;
    const r = check(variant);
    assert.deepEqual(
      r.costLines[4]!.coveredEconomicContributionRefs,
      p.costInputs[4]!.coveredEconomicContributionRefs,
    );
    variant = alter(p, row(9, 'logisticsKind'), 'ADDITIONAL') as Input;
    check(variant);
  });
  it('retains explicit UNKNOWN/legacy A01 and known unaffected recipient without manufacturing complete totals', () => {
    const p = mixed();
    let unknown = alter(p, ['procurement', 'occurrences', 0, 'choice'], {
      kind: 'UNKNOWN',
    });
    unknown = alter(unknown, row(0, 'procurementReceiptRef'), null);
    const r = incomplete(unknown, 'COST_INPUT_UNRESOLVED');
    assert.equal(r.costLines[0]!.exactCost, null);
    assert.equal(r.costLines[6]!.exactCost, null);
    assert.deepEqual(r.costLines[1]!.exactCost, pair('325', '42'));
    assert.equal(
      r.recipientCosts.find((x) => x.salesLineRef === A)!.exactCost,
      null,
    );
    assert.equal(
      r.recipientCosts.find((x) => x.salesLineRef === B)!.exactCost,
      null,
    );
    assert.deepEqual(
      r.recipientCosts.find((x) => x.salesLineRef === D)!.exactCost,
      pair('9', '8'),
    );
    assert(
      r.issues.some(
        (x) => x.affectedRef === p.costInputs[0]!.costOccurrenceRef,
      ),
    );
    let legacy = alter(p, ['procurement', 'occurrences', 0, 'choice'], {
      kind: 'LEGACY_A01',
      receiptRef: id(999999),
    });
    legacy = alter(legacy, row(0, 'procurementReceiptRef'), id(999999));
    const l = incomplete(legacy, 'COST_INPUT_UNRESOLVED');
    assert.equal(l.costLines[0]!.exactCost, null);
    assert.equal(
      l.recipientCosts.find((x) => x.salesLineRef === A)!.exactCost,
      null,
    );
    assert.deepEqual(l.costLines[1]!.exactCost, pair('325', '42'));
    const invalid = alter(
      p,
      [
        'procurement',
        'occurrences',
        0,
        'choice',
        'receipt',
        'source',
        'quotedAmount',
      ],
      '0',
    );
    const q = incomplete(invalid, 'COST_INPUT_UNRESOLVED');
    assert.equal(q.costLines[0]!.exactCost, null);
    assert.equal(q.scope.exactCost, null);
  });
  it('returns deterministic detached cost/coverage/allocation result without changing original inputs', () => {
    const p = mixed(),
      r = calculateA02CommercialCosting(p),
      saved = structuredClone(r);
    assert.deepEqual(calculateA02CommercialCosting(p), saved);
    const l = p.costInputs[2]!;
    assert(l.kind === 'LABOR');
    l.hourRate = '999';
    p.allocations[0]!.amount = pair('0');
    assert.deepEqual(r, saved);
    stats.detachedReplays++;
  });
});

describe('A02-C1 independent fail-closed economic identity and typed cost/allocation behavior', () => {
  it('refuses missing, duplicate, foreign or mismatched economic contribution identities, including labor covered by fixed service', () => {
    const p = mixed(),
      work = p.costInputs[2]!.coveredEconomicContributionRefs[0]!,
      svc = p.costInputs[4]!.coveredEconomicContributionRefs[0]!;
    denied(
      alter(p, row(4, 'coveredEconomicContributionRefs'), [svc, work]),
      'COST_OCCURRENCE_DUPLICATE',
    );
    denied(
      alter(p, row(4, 'coveredEconomicContributionRefs'), [svc, svc]),
      'COST_OCCURRENCE_DUPLICATE',
    );
    denied(
      alter(p, row(4, 'coveredEconomicContributionRefs'), [svc, id(99999)]),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(p, row(2, 'coveredEconomicContributionRefs'), [svc]),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(p, row(2, 'coveredEconomicContributionRefs'), []),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(2, 'coveredEconomicContributionRefs'), [work, svc]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(
        p,
        ['costInputs'],
        p.costInputs.filter((_, i) => i !== 4),
      ),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions'],
        p.basis.economicContributions.filter((_, i) => i !== 4),
      ),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions', 3, 'economicContributionRef'],
        p.basis.economicContributions[2]!.economicContributionRef,
      ),
      'COST_OCCURRENCE_DUPLICATE',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions', 1, 'sourceOccurrenceRefs'],
        [p.procurement.occurrences[0]!.occurrenceRef],
      ),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions', 2, 'sourceOccurrenceRefs'],
        [],
      ),
      'COST_COVERAGE_INCOMPLETE',
    );
    denied(
      alter(
        p,
        ['basis', 'economicContributions', 2, 'sourceOccurrenceRefs'],
        [
          p.procurement.occurrences[0]!.occurrenceRef,
          p.procurement.occurrences[0]!.occurrenceRef,
        ],
      ),
      'COST_OCCURRENCE_DUPLICATE',
    );
    denied(
      alter(p, row(3, 'costOccurrenceRef'), p.costInputs[2]!.costOccurrenceRef),
      'COST_OCCURRENCE_DUPLICATE',
    );
    denied(
      alter(p, row(3, 'costVersionRef'), p.costInputs[2]!.costVersionRef),
      'COST_OCCURRENCE_DUPLICATE',
    );
    const first = p.costInputs[0]!,
      second = p.costInputs[1]!;
    assert(first.kind === 'PROCUREMENT' && second.kind === 'PROCUREMENT');
    for (const field of [
      'procurementOccurrenceRef',
      'procurementBindingRef',
      'procurementReceiptRef',
    ] as const)
      denied(alter(p, row(0, field), second[field]), 'COST_INPUT_UNRESOLVED');
    denied(
      alter(p, row(0, 'procurementReceiptRef'), null),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(0, 'coveredEconomicContributionRefs'), [
        second.procurementOccurrenceRef,
      ]),
      'COST_INPUT_UNRESOLVED',
    );
  });
  it('preserves one exact common basis/currency/seller and ties every typed confirmation to its cost and version', () => {
    const p = mixed();
    for (const field of [
      'costingRef',
      'draftVersionRef',
      'technicalBasisRef',
      'sellerFinancialProfileVersionRef',
    ]) {
      denied(alter(p, ['basis', field], id(99999)), 'COST_INPUT_UNRESOLVED');
      denied(
        alter(p, row(2, 'confirmation', field), id(99999)),
        'COST_INPUT_UNRESOLVED',
      );
    }
    denied(
      alter(p, ['basis', 'costBasisPolicyVersionRef'], id(99999)),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    denied(
      alter(p, row(2, 'basisPolicyVersionRef'), id(99999)),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    denied(
      alter(p, row(2, 'confirmation', 'costBasisPolicyVersionRef'), id(99999)),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    denied(
      alter(p, alloc(0, 'basisPolicyVersionRef'), id(99999)),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    for (const path of [
      ['basis', 'currency'],
      row(2, 'currency'),
      row(2, 'confirmation', 'currency'),
      alloc(0, 'currency'),
    ] as Path[])
      denied(alter(p, path, 'SRC'), 'CURRENCY_OR_BASIS_MISMATCH');
    for (const field of ['costOccurrenceRef', 'costVersionRef'])
      denied(
        alter(p, row(2, 'confirmation', field), id(99999)),
        'COST_INPUT_UNRESOLVED',
      );
    const l = p.costInputs[2]!;
    assert(l.kind === 'LABOR');
    denied(
      alter(p, row(3, 'confirmation', 'receiptRef'), l.confirmation.receiptRef),
      'COST_OCCURRENCE_DUPLICATE',
    );
    for (const field of ['receiptRef', 'evidenceRef', 'confirmedBy'])
      denied(
        alter(p, row(2, 'confirmation', field), 'invalid-id'),
        'INVALID_EXACT_INPUT',
      );
    for (const reason of [
      '',
      ' padded',
      'tail ',
      'x\u200dy',
      'x\nline',
      'x'.repeat(161),
    ])
      denied(
        alter(p, row(2, 'confirmation', 'reason'), reason),
        'COST_INPUT_UNRESOLVED',
      );
    for (const date of [
      '2020-02-30T00:00:00.123456Z',
      '2020-01-01T00:00:00.123Z',
      '2020-01-01T01:00:00.123456+01:00',
      'invalid',
    ])
      denied(
        alter(p, row(2, 'confirmation', 'confirmedAt'), date),
        'INVALID_EXACT_INPUT',
      );
  });
  it('rejects invalid units, operation counts, missing or noncanonical explicit labor and service inputs', () => {
    const p = mixed();
    denied(alter(p, row(2, 'normQuantity'), '1.5'), 'COST_INPUT_UNRESOLVED');
    denied(
      alter(p, row(3, 'quantityUnitRef'), id(99999)),
      'COST_INPUT_UNRESOLVED',
    );
    for (const value of ['0', '00', '01', '1.0', '1e3', '-1', '+1', ' 1', '1 '])
      denied(alter(p, row(3, 'normQuantity'), value), 'COST_INPUT_UNRESOLVED');
    for (const field of ['normHoursPerUnit', 'hourRate']) {
      for (const value of ['-1', '0.0', '01', '1e3', '+1', ' 1', '1.0'])
        denied(alter(p, row(2, field), value), 'COST_INPUT_UNRESOLVED');
      denied(alter(p, row(2, field), del), 'INVALID_EXACT_INPUT');
    }
    for (const ratio of [
      pair('0'),
      pair('2', '4'),
      pair('01'),
      pair('1', '0'),
      pair('1', '01'),
      pair('-1'),
      pair('1', '-1'),
      pair('1.5'),
    ])
      denied(
        alter(p, row(2, 'complexityFactor'), ratio),
        'COST_INPUT_UNRESOLVED',
      );
    denied(
      alter(p, row(2, 'normQuantity'), '1'.repeat(65)),
      'ARITHMETIC_LIMIT',
    );
    denied(alter(p, row(2, 'normVersionRef'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(2, 'rateVersionRef'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(2, 'confirmation'), del), 'INVALID_EXACT_INPUT');
    for (const i of [4, 5])
      for (const amount of ['-1', '0.0', '01', '1e3', ' 1'])
        denied(alter(p, row(i, 'amount'), amount), 'COST_INPUT_UNRESOLVED');
    denied(alter(p, row(4, 'quantity'), '1'), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(4, 'unitRef'), id(99)), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(5, 'quantity'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(5, 'unitRef'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(5, 'quantity'), '0'), 'COST_INPUT_UNRESOLVED');
    denied(
      alter(p, row(4, 'rateAuthority', 'rateVersionRef'), del),
      'INVALID_EXACT_INPUT',
    );
    denied(
      alter(p, row(5, 'rateAuthority', 'rateVersionRef'), id(99999)),
      'INVALID_EXACT_INPUT',
    );
    denied(alter(p, row(5, 'priceBasis'), 'INFERRED'), 'INVALID_EXACT_INPUT');
  });
  it('prevents overhead duplicate/foreign/cyclic or recursive bases, and rejects implied or omitted exact rate/amount', () => {
    const p = mixed(),
      h = p.costInputs[6]!,
      h2 = p.costInputs[7]!,
      base = h.basisOccurrenceRefs[0]!;
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), []),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), [base, base]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), [link(h)]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), [link(h2)]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), [
        { ...base, costVersionRef: id(99999) },
      ]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(6, 'basisOccurrenceRefs'), [
        { costOccurrenceRef: id(99999), costVersionRef: id(99998) },
      ]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(7, 'basisOccurrenceRefs'), [base]),
      'COST_INPUT_UNRESOLVED',
    );
    denied(
      alter(p, row(2, 'basisOccurrenceRefs'), [base]),
      'COST_INPUT_UNRESOLVED',
    );
    for (const ratio of [
      pair('0', '2'),
      pair('2', '4'),
      pair('-1'),
      pair('1', '0'),
      pair('01'),
    ])
      denied(alter(p, row(6, 'rateFraction'), ratio), 'COST_INPUT_UNRESOLVED');
    denied(alter(p, row(6, 'rateFraction'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(6, 'amount'), '1'), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(7, 'rateFraction'), pair('1')), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(7, 'amount'), del), 'INVALID_EXACT_INPUT');
    denied(alter(p, row(7, 'amount'), '-1'), 'COST_INPUT_UNRESOLVED');
    denied(alter(p, row(6, 'policyVersionRef'), del), 'INVALID_EXACT_INPUT');
  });
  it('requires per-version exact allocation conservation, no duplicate cost/recipient or phantom zero recipient', () => {
    const p = mixed(),
      a = p.allocations[0]!,
      other = p.allocations[1]!;
    for (const field of ['allocationRef'] as const)
      denied(alter(p, alloc(1, field), a[field]), 'ALLOCATION_MISMATCH');
    denied(
      alter(
        p,
        ['allocations'],
        [...p.allocations, { ...a, allocationRef: id(99999) }],
      ),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(p, alloc(0, 'costOccurrenceRef'), id(99999)),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(p, alloc(0, 'costVersionRef'), id(99999)),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(p, alloc(0, 'costVersionRef'), other.costVersionRef),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(p, alloc(0, 'salesLineRef'), id(99999)),
      'ALLOCATION_MISMATCH',
    );
    const above = write(plus(read(a.amount), read(pair('1', '1000000000000')))),
      below = write(minus(read(a.amount), read(pair('1', '1000000000000'))));
    for (const v of [above, below, pair('0')])
      denied(alter(p, alloc(0, 'amount'), v), 'ALLOCATION_MISMATCH');
    for (const v of [
      pair('0', '2'),
      pair('2', '4'),
      pair('1', '0'),
      pair('-1'),
      pair('01'),
    ])
      denied(alter(p, alloc(0, 'amount'), v), 'ALLOCATION_MISMATCH');
    denied(
      alter(p, ['allocations'], p.allocations.slice(1)),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(
        p,
        ['basis', 'allocationRecipients'],
        [
          ...p.basis.allocationRecipients,
          { salesLineRef: id(99999), kind: 'STANDARD' },
        ],
      ),
      'ALLOCATION_MISMATCH',
    );
    denied(
      alter(p, ['basis', 'allocationRecipients', 1, 'salesLineRef'], A),
      'ALLOCATION_MISMATCH',
    );
    denied(alter(p, alloc(0, 'evidenceRef'), del), 'INVALID_EXACT_INPUT');
  });
  it('enforces explicit SELF_PICKUP, INCLUDED_ALLOCATIONS and SEPARATE_LINE logistics without double charge', () => {
    const p = mixed(),
      separate = p.logisticsPlans[0]!,
      included = p.logisticsPlans[1]!,
      pickup = p.logisticsPlans[2]!;
    denied(
      alter(p, ['logisticsPlans'], p.logisticsPlans.slice(1)),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, ['logisticsPlans'], [...p.logisticsPlans, separate]),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, plan(0, 'costVersionRef'), id(99999)),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(
        p,
        plan(0, 'costOccurrenceRef'),
        p.costInputs[2]!.costOccurrenceRef,
      ),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(alter(p, plan(0, 'salesLineRefs'), []), 'LOGISTICS_PLAN_UNRESOLVED');
    denied(
      alter(p, plan(0, 'salesLineRefs'), [A]),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, plan(1, 'salesLineRefs'), [A, A, B]),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, plan(1, 'salesLineRefs'), [D]),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, plan(1, 'mode'), 'SEPARATE_LINE'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, plan(0, 'mode'), 'INCLUDED_ALLOCATIONS'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, row(8, 'logisticsKind'), 'PACKAGING'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, row(10, 'logisticsKind'), 'ADDITIONAL'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    denied(
      alter(p, ['basis', 'allocationRecipients', 2, 'kind'], 'STANDARD'),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    // Nonzero self-pickup with its matching exact allocation still fails the
    // explicit no-charged-delivery rule, not merely sum conservation.
    const pickupAlloc = p.allocations.findIndex(
      (x) => x.costOccurrenceRef === pickup.costOccurrenceRef,
    );
    let bad = alter(p, row(10, 'amount'), '0.1');
    bad = alter(bad, alloc(pickupAlloc, 'amount'), pair('1', '10'));
    denied(bad, 'LOGISTICS_PLAN_UNRESOLVED');
    // A second cost routed to the separately designated delivery line cannot
    // masquerade as an independent allocation. Source cost amount conserved.
    denied(alter(p, alloc(0, 'salesLineRef'), D), 'LOGISTICS_PLAN_UNRESOLVED');
    // One included plan cannot include the already separate delivery cost again.
    denied(
      alter(p, plan(1, 'costOccurrenceRef'), separate.costOccurrenceRef),
      'LOGISTICS_PLAN_UNRESOLVED',
    );
    assert.notEqual(included.costOccurrenceRef, separate.costOccurrenceRef);
  });
  it('rejects closed shape, unexpected commercial output inputs, malformed UUIDs, sparse arrays and absent typed evidence', () => {
    const p = mixed();
    for (const [path, value] of [
      [['salesPrice'], '1'],
      [['ready'], true],
      [['kind'], 'A02_PROCUREMENT_ONLY_V1'],
      [['basis', 'sellerFinancialProfileVersionRef'], 'not-a-uuid'],
      [row(0, 'exactCost'), pair('1')],
      [row(2, 'normHoursPerUnit'), 1],
      [row(2, 'quantityMode'), 'IMPLIED'],
      [row(2, 'confirmation', 'actorId'), id(9)],
      [row(2, 'confirmation', 'confirmedAt'), del],
      [row(2, 'confirmation', 'reason'), del],
      [row(4, 'rateAuthority', 'kind'), 'DEFAULT'],
      [row(8, 'logisticsKind'), 'AUTO'],
      [plan(0, 'mode'), 'IMPLICIT'],
      [alloc(0, 'currency'), null],
    ] as [Path, unknown][])
      denied(alter(p, path, value), 'INVALID_EXACT_INPUT');
    for (const v of [null, undefined, [], 1, '{}'])
      denied(v, 'INVALID_EXACT_INPUT');
    denied(alter(p, alloc(0, 'amount', 'numerator'), 1), 'ALLOCATION_MISMATCH');
    denied(alter(p, ['costInputs', 0], del), 'INVALID_EXACT_INPUT');
    denied(alter(p, ['allocations', 0], del), 'INVALID_EXACT_INPUT');
    denied(alter(p, ['costInputs'], []), 'COST_COVERAGE_INCOMPLETE');
    let accessed = false;
    const malformed = mixed();
    Object.defineProperty(malformed, 'basis', {
      enumerable: true,
      get() {
        accessed = true;
        throw Error('must not evaluate accessor');
      },
    });
    denied(malformed, 'INVALID_EXACT_INPUT');
    assert.equal(accessed, false);
  });
  it('denies derived and aggregate nonprocurement arithmetic overflow despite bounded input fractions', () => {
    const p = blank(procurement(true));
    p.basis.allocationRecipients = [
      { salesLineRef: A, kind: 'STANDARD' },
      { salesLineRef: B, kind: 'STANDARD' },
    ];
    addProcurement(p);
    const max = '9'.repeat(4096),
      l = labor(p, 2, 'MEASURED_BASIS', '10', '1', pair(max), '1');
    allocation(p, p.costInputs[0]!, A, pair('1'));
    allocation(p, p.costInputs[1]!, B, pair('1'));
    allocation(p, l, A, pair('1'));
    denied(p, 'ARITHMETIC_LIMIT');
    const q = blank(procurement(true));
    q.basis.allocationRecipients = [
      { salesLineRef: A, kind: 'STANDARD' },
      { salesLineRef: B, kind: 'STANDARD' },
    ];
    addProcurement(q);
    const n = '8' + '0'.repeat(4095),
      a = labor(q, 2, 'MEASURED_BASIS', '1', '1', pair(n), '1'),
      b = labor(q, 3, 'MEASURED_BASIS', '1', '1', pair(n), '1');
    allocation(q, q.costInputs[0]!, A, pair('1'));
    allocation(q, q.costInputs[1]!, B, pair('1'));
    allocation(q, a, A, pair(n));
    allocation(q, b, B, pair(n));
    denied(q, 'ARITHMETIC_LIMIT');
  });
});
