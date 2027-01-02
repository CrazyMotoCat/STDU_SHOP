/** Independent synthetic C2 sellable coverage and non-additive cost projection oracle. No real source authority, DB, pricing, readiness. */
import assert from 'node:assert/strict';
import { afterAll, describe, it } from 'vitest';
import {
  calculateA02CommercialCoverage,
  A02CommercialCoverageError,
  type A02CommercialCoverageInput,
} from './commercial-coverage.js';
import type { A02ProcurementInput } from './procurement.js';
import type {
  CoveragePortion,
  SyntheticConfirmedPortion,
  SyntheticSalesLine,
  SyntheticSellableContribution,
} from '../../../src/pricing/synthetic-economic-coverage.js';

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
function times(a: Fraction, b: Fraction): Fraction {
  const p = gcdBinary(a[0], b[1]),
    q = gcdBinary(b[0], a[1]);
  return rational((a[0] / p) * (b[0] / q), (a[1] / q) * (b[1] / p));
}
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
const stats = {
  completeCalls: 0,
  validatedContributions: 0,
  validatedPortions: 0,
  confirmedLines: 0,
  sectionTotals: 0,
  groupTotals: 0,
  nonAdditiveProjectionTotals: 0,
  exactAllocationRows: 0,
  incompleteCalls: 0,
  deniedCalls: 0,
  seededBatches: 0,
  detachedReplays: 0,
};
afterAll(() =>
  console.log(
    'A02_C2_INDEPENDENT_ORACLE_RECEIPT ' +
      JSON.stringify({
        scope: 'PURE_SYNTHETIC_SELLABLE_COVERAGE_AND_COST_PROJECTION_ONLY',
        ...stats,
      }),
  ),
);
const C = id(14),
  Z = id(15),
  scope = { ...refs, currency: 'DST' as const };
type Owned = {
  kind: 'COST_OWNED';
  costOccurrenceRef: string;
  costVersionRef: string;
};
type Anchor = {
  kind: 'CONFIRMED_FINISHED_PRODUCT';
  evidenceRef: string;
  confirmedBy: string;
  confirmedAt: string;
  reason: string;
};
type Contribution = SyntheticSellableContribution & {
  costOrigin: Owned | Anchor;
};
type Explicit = {
  kind: 'EXPLICIT';
  basis: typeof scope & {
    technicalOccurrences: {
      occurrenceRef: string;
      sellableContributionRefs: string[];
    }[];
    contributions: Contribution[];
  };
  commercialCoveragePlan: typeof scope & { portions: CoveragePortion[] };
  salesLines: SyntheticSalesLine[];
  sections: { sectionRef: string; salesLineRefs: string[] }[];
  quoteGroups: { quoteGroupRef: string; sectionRefs: string[] }[];
  projections: { projectionRef: string; salesLineRefs: string[] }[];
};
type C2 = {
  kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1';
  costing: Input;
  coverage:
    | Explicit
    | {
        kind: 'UNKNOWN';
        scope: typeof scope;
        reason: string;
        evidenceRef: string;
      };
};
function econFor(c: Cost) {
  assert.equal(c.coveredEconomicContributionRefs.length, 1);
  return c.coveredEconomicContributionRefs[0]!;
}
function part(
  n: number,
  contributionRef: string,
  salesLineRef: string,
  quantity: Pair,
  unit: string,
  start = pair('0'),
  extra: Partial<SyntheticConfirmedPortion> = {},
): SyntheticConfirmedPortion {
  return {
    portionRef: id(50000 + n * 10),
    contributionRef,
    exactQuantity: quantity,
    confirmedUnit: unit,
    treatment: 'DIRECT_PRICED',
    salesLineRef,
    coverageEvidenceRef: id(50001 + n * 10),
    confirmedBy: id(8),
    confirmedAt: sourceAt,
    startQuantity: start,
    ...extra,
  };
}
function owned(
  p: Input,
  c: Cost,
  n: number,
  kind: 'MATERIAL' | 'WORK' | 'SERVICE',
  quantity: Pair,
  unit: string,
  create: (ref: string) => SyntheticConfirmedPortion[],
): Contribution {
  const economicOccurrenceRef = econFor(c),
    fixture = p.basis.economicContributions.find(
      (x) => x.economicContributionRef === economicOccurrenceRef,
    )!;
  assert(fixture);
  const sellableContributionRef = id(60000 + n);
  return {
    sellableContributionRef,
    economicOccurrenceRef,
    kind,
    sourceOccurrenceRefs: [...fixture.sourceOccurrenceRefs],
    exactQuantity: quantity,
    confirmedUnit: unit,
    confirmedPortions: create(sellableContributionRef),
    costOrigin: { kind: 'COST_OWNED', ...link(c) },
  };
}
function anchor(n: number, sources: string[], recipient: string): Contribution {
  const sellableContributionRef = id(60000 + n);
  return {
    sellableContributionRef,
    economicOccurrenceRef: id(61000 + n),
    kind: 'FINISHED_PRODUCT',
    sourceOccurrenceRefs: sources,
    exactQuantity: pair('1'),
    confirmedUnit: 'CABINET',
    confirmedPortions: [
      part(n, sellableContributionRef, recipient, pair('1'), 'CABINET'),
    ],
    costOrigin: {
      kind: 'CONFIRMED_FINISHED_PRODUCT',
      evidenceRef: id(61500 + n),
      confirmedBy: id(8),
      confirmedAt: sourceAt,
      reason: 'Explicit fictional finished-product anchor',
    },
  };
}
function salesLine(
  salesLineRef: string,
  sectionRef: string,
  sources: string[],
  saleQuantity: string,
  saleUnit: string,
  kind: 'DIRECT' | 'BUNDLE' = 'DIRECT',
): SyntheticSalesLine {
  return {
    salesLineRef,
    sectionRef,
    sourceOccurrenceRefs: sources,
    saleQuantity,
    saleUnit,
    kind,
  };
}
function unstart(p: SyntheticConfirmedPortion): CoveragePortion {
  const { startQuantity: _start, ...rest } = p;
  void _start;
  return structuredClone(rest);
}
function assemble(
  p: Input,
  contributions: Contribution[],
  lines: SyntheticSalesLine[],
  groups?: { quoteGroupRef: string; sectionRefs: string[] }[],
  projections?: { projectionRef: string; salesLineRefs: string[] }[],
): C2 {
  const origins = new Map<string, string[]>(),
    sections = new Map<string, string[]>();
  for (const c of contributions)
    for (const o of c.sourceOccurrenceRefs) {
      const a = origins.get(o) ?? [];
      a.push(c.sellableContributionRef);
      origins.set(o, a);
    }
  for (const l of lines) {
    const a = sections.get(l.sectionRef) ?? [];
    a.push(l.salesLineRef);
    sections.set(l.sectionRef, a);
  }
  const sectionRows = [...sections.entries()].map(
    ([sectionRef, salesLineRefs]) => ({ sectionRef, salesLineRefs }),
  );
  return {
    kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1',
    costing: p,
    coverage: {
      kind: 'EXPLICIT',
      basis: {
        ...scope,
        technicalOccurrences: [...origins.entries()].map(
          ([occurrenceRef, sellableContributionRefs]) => ({
            occurrenceRef,
            sellableContributionRefs,
          }),
        ),
        contributions,
      },
      commercialCoveragePlan: {
        ...scope,
        portions: contributions.flatMap((c) =>
          c.confirmedPortions.map(unstart),
        ),
      },
      salesLines: lines,
      sections: sectionRows,
      quoteGroups:
        groups ??
        sectionRows.map((s, i) => ({
          quoteGroupRef: id(63000 + i),
          sectionRefs: [s.sectionRef],
        })),
      projections: projections ?? [
        {
          projectionRef: id(64001),
          salesLineRefs: lines.map((x) => x.salesLineRef),
        },
        {
          projectionRef: id(64002),
          salesLineRefs: lines.map((x) => x.salesLineRef),
        },
      ],
    },
  };
}
const p1 = pair('315', '44'),
  p2 = pair('325', '42'),
  work = pair('84', '5'),
  delivery = pair('9', '8'),
  bundleTotal = pair('303277', '9240');
function bundle(
  options: { secondDelivery?: boolean; zeroLine?: boolean } = {},
): C2 {
  const p = blank();
  addProcurement(p);
  const l = labor(
      p,
      2,
      'COUNT_OF_OPERATIONS',
      '3',
      '0.125',
      pair('7', '3'),
      '19.2',
    ),
    d = logistics(p, 3, '1.125', 'SEPARATE_LINE', [D]);
  allocation(p, p.costInputs[0]!, A, p1);
  allocation(p, p.costInputs[1]!, B, p2);
  allocation(p, l, A, work);
  allocation(p, d, D, delivery);
  const source1 = p.procurement.occurrences[0]!.occurrenceRef,
    source2 = p.procurement.occurrences[1]!.occurrenceRef,
    material = owned(
      p,
      p.costInputs[0]!,
      1,
      'MATERIAL',
      pair('17', '8'),
      'PCS',
      (r) => [
        part(1, r, A, pair('17', '8'), 'PCS', pair('0'), {
          treatment: 'INCLUDED_IN_BUNDLE',
        }),
      ],
    ),
    other = owned(
      p,
      p.costInputs[1]!,
      2,
      'MATERIAL',
      pair('15', '2'),
      'PCS',
      (r) => [part(2, r, B, pair('15', '2'), 'PCS')],
    );
  const lSource = p.basis.economicContributions.find(
      (e) => e.economicContributionRef === econFor(l),
    )!.sourceOccurrenceRefs,
    dSource = p.basis.economicContributions.find(
      (e) => e.economicContributionRef === econFor(d),
    )!.sourceOccurrenceRefs;
  const labour = owned(p, l, 3, 'WORK', pair('3'), 'OP', (r) => [
      part(3, r, A, pair('3'), 'OP', pair('0'), {
        treatment: 'INCLUDED_IN_BUNDLE',
      }),
    ]),
    shipping = owned(p, d, 4, 'SERVICE', pair('1'), 'DELIVERY', (r) => [
      part(4, r, D, pair('1'), 'DELIVERY'),
    ]);
  const cabinetSources = [...new Set([source1, ...lSource])],
    cabinet = anchor(5, cabinetSources, A),
    contributions = [material, other, labour, shipping, cabinet],
    lines = [
      salesLine(A, id(62001), cabinetSources, '1', 'CABINET', 'BUNDLE'),
      salesLine(B, id(62001), [source2], '7.5', 'PCS'),
      salesLine(D, id(62002), dSource, '1', 'DELIVERY'),
    ];
  if (options.secondDelivery) {
    const d2 = logistics(p, 4, '2.125', 'SEPARATE_LINE', [D]);
    allocation(p, d2, D, pair('17', '8'));
  }
  if (options.zeroLine) {
    p.basis.allocationRecipients.push({ salesLineRef: Z, kind: 'STANDARD' });
    const z = labor(p, 5, 'COUNT_OF_OPERATIONS', '1', '0', pair('1'), '20');
    allocation(p, z, Z, pair('0'));
    const src = p.basis.economicContributions.find(
      (e) => e.economicContributionRef === econFor(z),
    )!.sourceOccurrenceRefs;
    contributions.push(
      owned(p, z, 6, 'WORK', pair('1'), 'OP', (r) => [
        part(6, r, Z, pair('1'), 'OP'),
      ]),
    );
    lines.push(salesLine(Z, id(62003), src, '1', 'OP'));
  }
  return assemble(p, contributions, lines);
}
function decimalOf(f: Fraction): string {
  const [n, d] = f;
  let scale = 0n,
    k = 1n;
  while (k % d !== 0n && scale < 64n) {
    scale++;
    k *= 10n;
  }
  assert(k % d === 0n);
  const digits = ((n * k) / d).toString().padStart(Number(scale) + 1, '0');
  if (scale === 0n) return digits;
  const s = Number(scale),
    tail = digits.slice(-s).replace(/0+$/, '');
  return digits.slice(0, -s) + (tail ? '.' + tail : '');
}
function split(k = 8, reverse = false): C2 {
  assert(k > 0 && k < 17);
  const p = blank();
  p.basis.allocationRecipients = [
    { salesLineRef: A, kind: 'STANDARD' },
    { salesLineRef: B, kind: 'STANDARD' },
    { salesLineRef: C, kind: 'STANDARD' },
  ];
  addProcurement(p);
  const q1 = write(rational(BigInt(k), 8n)),
    q2 = write(rational(BigInt(17 - k), 8n)),
    share1 = write(rational(BigInt(k), 17n)),
    share2 = write(rational(BigInt(17 - k), 17n));
  allocation(p, p.costInputs[0]!, A, write(times(read(p1), read(share1))));
  allocation(p, p.costInputs[0]!, B, write(times(read(p1), read(share2))));
  allocation(p, p.costInputs[1]!, C, p2);
  const source1 = p.procurement.occurrences[0]!.occurrenceRef,
    source2 = p.procurement.occurrences[1]!.occurrenceRef;
  const conversion = {
    saleUnit: 'BOX',
    saleUnitsPerConfirmedUnit: pair('2'),
    coverageEvidenceRef: id(65001),
    confirmedBy: id(8),
    confirmedAt: sourceAt,
  };
  const mat = owned(
      p,
      p.costInputs[0]!,
      1,
      'MATERIAL',
      pair('17', '8'),
      'PCS',
      (r) => [
        part(1, r, A, q1, 'PCS', pair('0'), { conversion }),
        part(2, r, B, q2, 'PCS', q1, {
          conversion: { ...conversion, coverageEvidenceRef: id(65002) },
        }),
      ],
    ),
    other = owned(
      p,
      p.costInputs[1]!,
      2,
      'MATERIAL',
      pair('15', '2'),
      'PCS',
      (r) => [part(3, r, C, pair('15', '2'), 'PCS')],
    );
  const lines = [
    salesLine(
      A,
      id(62001),
      [source1],
      decimalOf(times(read(q1), [2n, 1n])),
      'BOX',
    ),
    salesLine(
      B,
      id(62001),
      [source1],
      decimalOf(times(read(q2), [2n, 1n])),
      'BOX',
    ),
    salesLine(C, id(62002), [source2], '7.5', 'PCS'),
  ];
  const projections = [
    { projectionRef: id(64001), salesLineRefs: [A, B, C] },
    { projectionRef: id(64002), salesLineRefs: [A, B] },
    { projectionRef: id(64003), salesLineRefs: [B, C] },
  ];
  return assemble(
    p,
    [mat, other],
    reverse ? [...lines].reverse() : lines,
    undefined,
    projections,
  );
}
function explicit(p: C2): Explicit {
  assert(p.coverage.kind === 'EXPLICIT');
  return p.coverage;
}
function sameSet(a: readonly string[], b: readonly string[]) {
  assert.equal(new Set(a).size, a.length);
  assert.equal(new Set(b).size, b.length);
  assert.deepEqual([...a].sort(), [...b].sort());
}
function cmp(a: Fraction, b: Fraction): number {
  const n = a[0] * b[1] - b[0] * a[1];
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}
// Independently assert exact interval partition, unique consumption and
// directed quantity, without calling the existing coverage implementation.
function oracleCoverage(c: Explicit) {
  const trusted = new Map<
      string,
      { part: SyntheticConfirmedPortion; contribution: Contribution }
    >(),
    seenEconomics = new Set<string>();
  for (const x of c.basis.contributions) {
    assert(!seenEconomics.has(x.economicOccurrenceRef));
    seenEconomics.add(x.economicOccurrenceRef);
    const intervals = [...x.confirmedPortions].sort((a, b) =>
      cmp(read(a.startQuantity), read(b.startQuantity)),
    );
    let end: Fraction = [0n, 1n];
    for (const p of intervals) {
      assert.deepEqual(read(p.startQuantity), end);
      assert.equal(p.contributionRef, x.sellableContributionRef);
      assert.equal(p.confirmedUnit, x.confirmedUnit);
      const q = read(p.exactQuantity);
      assert(q[0] > 0n);
      end = plus(end, q);
      assert(!trusted.has(p.portionRef));
      trusted.set(p.portionRef, { part: p, contribution: x });
    }
    assert.deepEqual(end, read(x.exactQuantity));
  }
  const consumed = new Set<string>(),
    usage = new Map<
      string,
      { direct: number; included: number; origins: Set<string> }
    >();
  for (const l of c.salesLines) {
    assert(!usage.has(l.salesLineRef));
    usage.set(l.salesLineRef, { direct: 0, included: 0, origins: new Set() });
  }
  for (const p of c.commercialCoveragePlan.portions) {
    assert(!consumed.has(p.portionRef));
    consumed.add(p.portionRef);
    const stored = trusted.get(p.portionRef)!;
    assert(stored);
    assert.deepEqual(p, unstart(stored.part));
    const l = c.salesLines.find((x) => x.salesLineRef === p.salesLineRef)!;
    assert(l);
    const u = usage.get(l.salesLineRef)!;
    for (const o of stored.contribution.sourceOccurrenceRefs) u.origins.add(o);
    if (p.treatment === 'DIRECT_PRICED') {
      u.direct++;
      const q = read(p.exactQuantity);
      assert.equal(
        cmp(
          p.conversion
            ? times(q, read(p.conversion.saleUnitsPerConfirmedUnit))
            : q,
          read(l.saleQuantity),
        ),
        0,
      );
      if (p.conversion) assert.equal(p.conversion.saleUnit, l.saleUnit);
      else assert.equal(p.confirmedUnit, l.saleUnit);
    } else {
      u.included++;
      assert.equal(l.kind, 'BUNDLE');
    }
  }
  sameSet([...consumed], [...trusted.keys()]);
  for (const l of c.salesLines) {
    const u = usage.get(l.salesLineRef)!;
    assert.equal(u.direct, 1);
    if (l.kind === 'BUNDLE') assert(u.included > 0);
    sameSet([...u.origins], l.sourceOccurrenceRefs);
  }
  sameSet(
    c.sections.flatMap((s) => s.salesLineRefs),
    c.salesLines.map((l) => l.salesLineRef),
  );
  for (const s of c.sections)
    for (const id of s.salesLineRefs)
      assert.equal(
        c.salesLines.find((l) => l.salesLineRef === id)!.sectionRef,
        s.sectionRef,
      );
  sameSet(
    c.quoteGroups.flatMap((g) => g.sectionRefs),
    c.sections.map((s) => s.sectionRef),
  );
  for (const p of c.projections) {
    assert.equal(p.salesLineRefs.length, new Set(p.salesLineRefs).size);
    assert(p.salesLineRefs.every((x) => usage.has(x)));
  }
  return trusted;
}
function recipientsFromAllocations(p: Input, unknown = new Set<string>()) {
  const aggregate = new Map<string, Fraction | null>();
  for (const a of p.allocations) {
    if (unknown.has(a.costOccurrenceRef)) {
      aggregate.set(a.salesLineRef, null);
      continue;
    }
    const old = aggregate.get(a.salesLineRef);
    if (old !== null)
      aggregate.set(a.salesLineRef, plus(old ?? [0n, 1n], read(a.amount)));
  }
  return aggregate;
}
function sumLines(
  ids: readonly string[],
  cost: Map<string, Fraction | null>,
): Pair | null {
  let total: Fraction = [0n, 1n];
  for (const k of ids) {
    assert(cost.has(k));
    const v = cost.get(k)!;
    if (v === null) return null;
    total = plus(total, v);
  }
  return write(total);
}
function forbidCommercial(result: unknown) {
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
  ]);
  function visit(v: unknown) {
    if (v && typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) {
        assert(!keys.has(k), 'Unexpected ' + k);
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
function check(p: C2, unknownCost = new Set<string>()) {
  const c = explicit(p),
    expected = oracleCoverage(c),
    before = structuredClone(p),
    r = calculateA02CommercialCoverage(p as A02CommercialCoverageInput),
    lines = recipientsFromAllocations(p.costing, unknownCost),
    total = sumLines(
      c.salesLines.map((l) => l.salesLineRef),
      lines,
    );
  assert.deepEqual(p, before);
  assert.equal(r.state, unknownCost.size ? 'INCOMPLETE' : 'CALCULATED');
  assert.equal(r.coverageState, 'VALIDATED');
  assert(r.coverage);
  sameSet(
    r.coverage.coveredContributionRefs,
    c.basis.contributions.map((x) => x.sellableContributionRef),
  );
  assert.deepEqual(
    r.coverage.additiveSalesLineRefs,
    c.salesLines.map((x) => x.salesLineRef),
  );
  assert.equal(r.coverage.portions.length, expected.size);
  for (const x of r.coverage.portions) {
    const ref = expected.get(x.portionRef)!;
    assert(ref);
    assert.deepEqual(x, {
      ...ref.part,
      economicOccurrenceRef: ref.contribution.economicOccurrenceRef,
      costOrigin: ref.contribution.costOrigin,
    });
  }
  for (const x of r.costResult.recipientCosts) {
    assert(lines.has(x.salesLineRef));
    const v = lines.get(x.salesLineRef)!;
    assert.deepEqual(x.exactCost, v === null ? null : write(v));
  }
  assert.deepEqual(
    r.coverage.sections,
    c.sections.map((s) => ({
      ...s,
      exactCost: sumLines(s.salesLineRefs, lines),
    })),
  );
  assert.deepEqual(
    r.coverage.quoteGroups,
    c.quoteGroups.map((g) => {
      const salesLineRefs = g.sectionRefs.flatMap(
        (s) => c.sections.find((x) => x.sectionRef === s)!.salesLineRefs,
      );
      return {
        quoteGroupRef: g.quoteGroupRef,
        salesLineRefs,
        exactCost: sumLines(salesLineRefs, lines),
      };
    }),
  );
  assert.deepEqual(
    r.coverage.projections,
    c.projections.map((p) => ({
      ...p,
      kind: 'NON_ADDITIVE',
      exactCost: sumLines(p.salesLineRefs, lines),
    })),
  );
  assert.deepEqual(r.scope, {
    kind: 'COST_AND_SELLABLE_COVERAGE_ONLY',
    currency: 'DST',
    costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
    exactCost: total,
  });
  assert.deepEqual(r.costResult.scope.exactCost, total);
  if (!unknownCost.size) assert.deepEqual(r.issues, []);
  else assert(r.issues.length > 0);
  forbidCommercial(r);
  if (unknownCost.size) stats.incompleteCalls++;
  else stats.completeCalls++;
  stats.validatedContributions += c.basis.contributions.length;
  stats.validatedPortions += expected.size;
  stats.confirmedLines += c.salesLines.length;
  stats.sectionTotals += c.sections.length;
  stats.groupTotals += c.quoteGroups.length;
  stats.nonAdditiveProjectionTotals += c.projections.length;
  stats.exactAllocationRows += p.costing.allocations.length;
  return r;
}
function denied(input: unknown, code?: string) {
  assert.throws(
    () => calculateA02CommercialCoverage(input),
    (e: unknown) =>
      e instanceof A02CommercialCoverageError && (!code || e.code === code),
  );
  stats.deniedCalls++;
}
const contribution = (i: number, ...path: Path): Path => [
  'coverage',
  'basis',
  'contributions',
  i,
  ...path,
];
const confirmed = (c: number, p: number, ...path: Path): Path =>
  contribution(c, 'confirmedPortions', p, ...path);
const proposed = (i: number, ...path: Path): Path => [
  'coverage',
  'commercialCoveragePlan',
  'portions',
  i,
  ...path,
];
const line = (i: number, ...path: Path): Path => [
  'coverage',
  'salesLines',
  i,
  ...path,
];
const cost = (i: number, ...path: Path): Path => [
  'costing',
  'costInputs',
  i,
  ...path,
];

describe('A02-C2 independent confirmed portions and exact non-additive cost projection oracle', () => {
  it('binds distinct procurement/work/finished cabinet and direct delivery anchors without a second component sale', () => {
    const p = bundle(),
      r = check(p);
    assert.deepEqual(
      r.costResult.recipientCosts.map((x) => x.exactCost),
      [pair('5271', '220'), pair('325', '42'), pair('9', '8')],
    );
    assert.deepEqual(r.scope.exactCost, bundleTotal);
    const c = explicit(p);
    const cabinet = c.basis.contributions.find(
      (x) => x.kind === 'FINISHED_PRODUCT',
    )!;
    assert.equal(cabinet.costOrigin.kind, 'CONFIRMED_FINISHED_PRODUCT');
    assert.equal(r.costResult.costLines.length, 4);
    assert(
      !r.costResult.costLines.some((x) =>
        x.coveredEconomicContributionRefs.includes(
          cabinet.economicOccurrenceRef,
        ),
      ),
    );
    assert.equal(c.salesLines[0]!.saleQuantity, '1');
    assert.equal(c.basis.contributions[0]!.exactQuantity.numerator, '17');
    assert.equal(c.basis.contributions[0]!.confirmedUnit, 'PCS');
    assert.deepEqual(
      r.coverage!.projections.map((x) => x.exactCost),
      [r.scope.exactCost, r.scope.exactCost],
    );
  });
  it('accepts exact disjoint directed material portions and conserved cost allocations across two sales lines', () => {
    const p = split(8),
      r = check(p);
    assert.deepEqual(
      r.costResult.recipientCosts.map((x) => x.exactCost),
      [pair('630', '187'), pair('2835', '748'), pair('325', '42')],
    );
    assert.deepEqual(r.scope.exactCost, pair('13765', '924'));
    assert.deepEqual(r.coverage!.sections[0]!.exactCost, p1);
    assert.deepEqual(r.coverage!.projections[0]!.exactCost, r.scope.exactCost);
    assert.deepEqual(r.coverage!.projections[1]!.exactCost, p1);
    const mat = explicit(p).basis.contributions[0]!;
    assert.deepEqual(
      mat.confirmedPortions.map((x) => x.startQuantity),
      [pair('0'), pair('1')],
    );
    assert.deepEqual(
      mat.confirmedPortions.map((x) => x.exactQuantity),
      [pair('1'), pair('9', '8')],
    );
    assert.deepEqual(
      explicit(p).salesLines.map((x) => x.saleQuantity),
      ['2', '2.25', '7.5'],
    );
  });
  it('compares 64 deterministic distinct split/section/projection cases with an independent interval and rational oracle', () => {
    for (let i = 0; i < 64; i++) {
      const k = 1 + ((i * 7) % 16),
        p = split(k, i % 2 === 1),
        c = explicit(p);
      if (i % 3 === 0)
        c.quoteGroups = [
          {
            quoteGroupRef: id(63000),
            sectionRefs: c.sections.map((x) => x.sectionRef),
          },
        ];
      if (i % 5 === 0)
        c.projections.push({ projectionRef: id(64100), salesLineRefs: [A, C] });
      const r = check(p);
      assert.deepEqual(r.scope.exactCost, pair('13765', '924'));
      stats.seededBatches++;
    }
  });
  it('allows separately confirmed distinct delivery costs on the one actual delivery recipient and an explicit zero-only work line', () => {
    const p = bundle({ secondDelivery: true, zeroLine: true }),
      r = check(p);
    assert.deepEqual(
      r.costResult.recipientCosts.find((x) => x.salesLineRef === D)!.exactCost,
      pair('13', '4'),
    );
    assert.deepEqual(
      r.costResult.recipientCosts.find((x) => x.salesLineRef === Z)!.exactCost,
      pair('0'),
    );
    const d = explicit(p).basis.contributions.filter((x) =>
      x.confirmedPortions.some((p) => p.salesLineRef === D),
    );
    assert.equal(d.length, 1);
    assert.equal(d[0]!.kind, 'SERVICE');
    assert.equal(d[0]!.costOrigin.kind, 'COST_OWNED');
  });
  it('keeps UNKNOWN sellable coverage separate and refuses any complete combined scope even with fully computed C1 costs', () => {
    const p = bundle(),
      x = {
        ...p,
        coverage: {
          kind: 'UNKNOWN',
          scope,
          reason: 'Explicitly not yet confirmed',
          evidenceRef: id(99990),
        },
      },
      r = calculateA02CommercialCoverage(x);
    assert.equal(r.state, 'INCOMPLETE');
    assert.equal(r.coverageState, 'UNKNOWN');
    assert.equal(r.coverage, null);
    assert.equal(r.scope.exactCost, null);
    assert.equal(r.costResult.state, 'CALCULATED');
    assert.deepEqual(r.costResult.scope.exactCost, bundleTotal);
    assert(
      r.issues.some(
        (x) =>
          x.code === 'SALES_LINE_COVERAGE_MISMATCH' &&
          x.affectedRef === refs.draftVersionRef,
      ),
    );
    forbidCommercial(r);
    stats.incompleteCalls++;
  });
  it('validates explicit coverage independently of unresolved procurement; affected totals null, unaffected exact', () => {
    for (const kind of ['UNKNOWN', 'LEGACY_A01'] as const) {
      const p = bundle(),
        c = p.costing.costInputs[0]!;
      assert(c.kind === 'PROCUREMENT');
      const receiptRef = kind === 'UNKNOWN' ? null : id(99990);
      let x = alter(
        p,
        ['costing', 'procurement', 'occurrences', 0, 'choice'],
        kind === 'UNKNOWN' ? { kind } : { kind, receiptRef },
      );
      x = alter(x, cost(0, 'procurementReceiptRef'), receiptRef) as C2;
      const r = check(x as C2, new Set([c.costOccurrenceRef]));
      assert.equal(r.coverageState, 'VALIDATED');
      assert.equal(r.scope.exactCost, null);
      assert.equal(
        r.costResult.recipientCosts.find((x) => x.salesLineRef === A)!
          .exactCost,
        null,
      );
      assert.deepEqual(
        r.costResult.recipientCosts.find((x) => x.salesLineRef === B)!
          .exactCost,
        p2,
      );
      assert.deepEqual(
        r.costResult.recipientCosts.find((x) => x.salesLineRef === D)!
          .exactCost,
        delivery,
      );
      assert.equal(r.coverage!.sections[0]!.exactCost, null);
      assert.deepEqual(r.coverage!.sections[1]!.exactCost, delivery);
      assert(r.coverage!.projections.every((x) => x.exactCost === null));
    }
  });
  it('accepts 32 exact additive recipient lines, 32 sections/groups/projections and bounded explicit split', () => {
    const p = blank();
    p.basis.allocationRecipients = Array.from({ length: 32 }, (_, i) => ({
      salesLineRef: id(80000 + i),
      kind: 'STANDARD',
    }));
    addProcurement(p);
    const first = p.costInputs[0]!,
      second = p.costInputs[1]!,
      o = p.procurement.occurrences;
    const q = pair('1', '1000'),
      qLast = pair('419', '200'),
      firstShares: Pair[] = Array.from({ length: 31 }, (_, i) =>
        i < 30 ? pair('1', '2125') : write(read(pair('2095', '2125'))),
      );
    const lines: SyntheticSalesLine[] = [],
      parts: (ref: string) => SyntheticConfirmedPortion[] = (ref) => {
        const out: SyntheticConfirmedPortion[] = [];
        let start: Fraction = [0n, 1n];
        for (let i = 0; i < 31; i++) {
          const exact = i < 30 ? q : qLast,
            recipient = p.basis.allocationRecipients[i]!.salesLineRef;
          out.push(part(i + 1, ref, recipient, exact, 'PCS', write(start)));
          lines.push(
            salesLine(
              recipient,
              id(82000 + i),
              [o[0]!.occurrenceRef],
              decimalOf(read(exact)),
              'PCS',
            ),
          );
          start = plus(start, read(exact));
          allocation(
            p,
            first,
            recipient,
            write(times(read(p1), read(firstShares[i]!))),
          );
        }
        assert.deepEqual(write(start), pair('17', '8'));
        return out;
      };
    const c1 = owned(p, first, 1, 'MATERIAL', pair('17', '8'), 'PCS', parts),
      recipient = p.basis.allocationRecipients[31]!.salesLineRef,
      c2 = owned(p, second, 2, 'MATERIAL', pair('15', '2'), 'PCS', (r) => [
        part(32, r, recipient, pair('15', '2'), 'PCS'),
      ]);
    allocation(p, second, recipient, p2);
    lines.push(
      salesLine(recipient, id(82031), [o[1]!.occurrenceRef], '7.5', 'PCS'),
    );
    const x = assemble(
        p,
        [c1, c2],
        lines,
        undefined,
        lines.map((l, i) => ({
          projectionRef: id(83000 + i),
          salesLineRefs: [l.salesLineRef],
        })),
      ),
      r = check(x);
    assert.deepEqual(r.scope.exactCost, pair('13765', '924'));
    assert.equal(r.coverage!.sections.length, 32);
    assert.equal(r.coverage!.quoteGroups.length, 32);
    assert.equal(r.coverage!.projections.length, 32);
    denied(
      alter(x, ['coverage', 'salesLines'], [...lines, lines[0]]),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        x,
        ['coverage', 'sections'],
        [...explicit(x).sections, explicit(x).sections[0]],
      ),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        x,
        ['coverage', 'quoteGroups'],
        [...explicit(x).quoteGroups, explicit(x).quoteGroups[0]],
      ),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        x,
        ['coverage', 'projections'],
        [...explicit(x).projections, explicit(x).projections[0]],
      ),
      'ARITHMETIC_LIMIT',
    );
  });
  it('is deterministic and detached; no historical or proposed input changes mutate the returned snapshot', () => {
    const p = bundle(),
      r = calculateA02CommercialCoverage(p),
      copy = structuredClone(r);
    assert.deepEqual(calculateA02CommercialCoverage(p), copy);
    p.costing.allocations[0]!.amount = pair('1');
    const c = explicit(p);
    c.commercialCoveragePlan.portions.splice(0, 1);
    c.salesLines.splice(0, 1);
    assert.deepEqual(r, copy);
    stats.detachedReplays++;
  });
});
describe('C2 independent ordinary fail-closed sellable scope, portion, recipient and projection cases', () => {
  it('requires exact trusted partition intervals, unique portion and economic identity, and no partial hidden coverage', () => {
    const p = split(),
      c = explicit(p),
      mat = c.basis.contributions[0]!,
      parts = c.commercialCoveragePlan.portions;
    for (const start of [pair('7', '8'), pair('9', '8'), pair('0')])
      denied(
        alter(p, confirmed(0, 1, 'startQuantity'), start),
        'SALES_LINE_COVERAGE_MISMATCH',
      );
    for (const q of [
      pair('0'),
      pair('2', '4'),
      pair('1', '0'),
      pair('01'),
      pair('-1'),
    ])
      denied(
        alter(p, confirmed(0, 0, 'exactQuantity'), q),
        'SALES_LINE_COVERAGE_MISMATCH',
      );
    denied(
      alter(p, contribution(0, 'exactQuantity'), pair('17', '8' + '0')),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        confirmed(0, 1, 'portionRef'),
        mat.confirmedPortions[0]!.portionRef,
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        ['coverage', 'commercialCoveragePlan', 'portions'],
        parts.slice(1),
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        ['coverage', 'commercialCoveragePlan', 'portions'],
        [...parts, parts[0]],
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    for (const field of [
      'portionRef',
      'contributionRef',
      'coverageEvidenceRef',
      'confirmedBy',
      'salesLineRef',
    ])
      denied(
        alter(p, proposed(0, field), id(99991)),
        'SALES_LINE_COVERAGE_MISMATCH',
      );
    denied(
      alter(p, proposed(0, 'exactQuantity'), pair('2')),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, proposed(0, 'confirmedAt'), '2020-01-01T00:00:00.123457Z'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        contribution(1, 'economicOccurrenceRef'),
        mat.economicOccurrenceRef,
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        contribution(1, 'sellableContributionRef'),
        mat.sellableContributionRef,
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        [
          'coverage',
          'basis',
          'technicalOccurrences',
          0,
          'sellableContributionRefs',
        ],
        [],
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
  });
  it('ties requested procurement quantity/unit rather than billed pack, and exact cost-owned source/version/recipient', () => {
    const p = bundle(),
      c = explicit(p),
      mat = c.basis.contributions[0]!;
    // Coherent but wrong billed quantity in the independent witness differs from requested17/8.
    let wrong = alter(p, contribution(0, 'exactQuantity'), pair('3', '2'));
    wrong = alter(wrong, confirmed(0, 0, 'exactQuantity'), pair('3', '2'));
    wrong = alter(wrong, proposed(0, 'exactQuantity'), pair('3', '2'));
    denied(wrong, 'SALES_LINE_COVERAGE_MISMATCH');
    let unit = alter(p, contribution(0, 'confirmedUnit'), 'PACK');
    unit = alter(unit, confirmed(0, 0, 'confirmedUnit'), 'PACK');
    unit = alter(unit, proposed(0, 'confirmedUnit'), 'PACK');
    denied(unit, 'SALES_LINE_COVERAGE_MISMATCH');
    for (const field of ['costOccurrenceRef', 'costVersionRef'])
      denied(
        alter(p, contribution(0, 'costOrigin', field), id(99999)),
        'SALES_LINE_COVERAGE_MISMATCH',
      );
    denied(
      alter(p, contribution(0, 'economicOccurrenceRef'), id(99999)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, contribution(0, 'kind'), 'WORK'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    const mismatch = alter(
      p,
      contribution(0, 'sourceOccurrenceRefs'),
      c.basis.contributions[1]!.sourceOccurrenceRefs,
    );
    denied(mismatch, 'SALES_LINE_COVERAGE_MISMATCH');
    const s = split();
    let swapped = alter(s, ['costing', 'allocations', 0, 'salesLineRef'], C);
    swapped = alter(swapped, ['costing', 'allocations', 2, 'salesLineRef'], A);
    denied(swapped, 'SALES_LINE_COVERAGE_MISMATCH');
    const extras = alter(
      p,
      ['coverage', 'basis', 'contributions'],
      [
        { ...mat, sellableContributionRef: id(99998) },
        ...c.basis.contributions,
      ],
    );
    denied(extras, 'SALES_LINE_COVERAGE_MISMATCH');
  });
  it('requires explicit directed conversion and positive quantity, forbids duplicate direct pricing and component-only bundle anchors', () => {
    const p = split();
    denied(
      alter(p, line(0, 'saleQuantity'), '0'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, line(0, 'saleQuantity'), '1'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, line(0, 'saleUnit'), 'PCS'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, proposed(0, 'conversion'), del),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        proposed(0, 'conversion', 'saleUnitsPerConfirmedUnit'),
        pair('1', '2'),
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, proposed(0, 'conversion', 'coverageEvidenceRef'), id(99999)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    const b = bundle(),
      cab = explicit(b).basis.contributions[4]!;
    denied(alter(b, line(0, 'kind'), 'DIRECT'), 'SALES_LINE_COVERAGE_MISMATCH');
    let direct = alter(b, confirmed(0, 0, 'treatment'), 'DIRECT_PRICED');
    direct = alter(direct, proposed(0, 'treatment'), 'DIRECT_PRICED');
    denied(direct, 'SALES_LINE_COVERAGE_MISMATCH');
    denied(
      alter(
        b,
        contribution(4, 'economicOccurrenceRef'),
        econFor(b.costing.costInputs[0]!),
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(b, contribution(4, 'sourceOccurrenceRefs'), [id(99999)]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(b, contribution(4, 'costOrigin'), {
        kind: 'COST_OWNED',
        ...link(b.costing.costInputs[0]!),
      }),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    assert(cab.kind === 'FINISHED_PRODUCT');
  });
  it('binds exact allocation recipient set and separate delivery anchor, rejects unrelated or duplicate commercial line', () => {
    const p = bundle(),
      c = explicit(p);
    denied(alter(p, line(2, 'kind'), 'BUNDLE'), 'SALES_LINE_COVERAGE_MISMATCH');
    denied(
      alter(p, contribution(3, 'kind'), 'WORK'),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, contribution(3, 'costOrigin'), {
        kind: 'COST_OWNED',
        ...link(p.costing.costInputs[2]!),
      }),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        contribution(3, 'economicOccurrenceRef'),
        econFor(p.costing.costInputs[2]!),
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'salesLines'], c.salesLines.slice(1)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'salesLines'], [...c.salesLines, c.salesLines[0]]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, line(0, 'salesLineRef'), id(99999)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    // C1 still validates its own exact allocation conservation, but cannot create a sellable recipient.
    const z = bundle({ zeroLine: true });
    const absent = alter(
      z,
      ['coverage', 'salesLines'],
      explicit(z).salesLines.filter((x) => x.salesLineRef !== Z),
    );
    denied(absent, 'SALES_LINE_COVERAGE_MISMATCH');
  });
  it('requires one additive section and one group per line; non-additive projections cannot introduce or duplicate members', () => {
    const p = split(),
      c = explicit(p);
    denied(
      alter(p, ['coverage', 'sections', 0, 'salesLineRefs'], [A, A, B]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'sections', 0, 'salesLineRefs'], [A]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'sections', 0, 'salesLineRefs'], [A, B, C]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'sections'], c.sections.slice(1)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        ['coverage', 'quoteGroups', 0, 'sectionRefs'],
        [c.sections[0]!.sectionRef, c.sections[1]!.sectionRef],
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'quoteGroups'], c.quoteGroups.slice(1)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'projections', 0, 'salesLineRefs'], [A, A]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, ['coverage', 'projections', 0, 'salesLineRefs'], [id(99999)]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(
        p,
        ['coverage', 'projections', 1, 'projectionRef'],
        c.projections[0]!.projectionRef,
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    const repeats = alter(
      p,
      ['coverage', 'projections'],
      [
        ...c.projections,
        { projectionRef: id(99995), salesLineRefs: [A, B, C] },
      ],
    ) as C2;
    assert.deepEqual(check(repeats).scope.exactCost, pair('13765', '924'));
  });
  it('checks exact scope, explicitly unknown shape, canonical IDs/ratio limits, and rejects extraneous output fields', () => {
    const p = bundle();
    for (const section of ['basis', 'commercialCoveragePlan']) {
      for (const field of [
        'costingRef',
        'draftVersionRef',
        'technicalBasisRef',
        'sellerFinancialProfileVersionRef',
      ])
        denied(
          alter(p, ['coverage', section, field], id(99999)),
          'SALES_LINE_COVERAGE_MISMATCH',
        );
      denied(
        alter(p, ['coverage', section, 'costBasisPolicyVersionRef'], id(99999)),
        'CURRENCY_OR_BASIS_MISMATCH',
      );
    }
    denied(
      alter(p, ['coverage', 'basis', 'currency'], 'SRC'),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    for (const [path, value] of [
      [['ready'], true],
      [['coverage', 'salesPrice'], '1'],
      [line(0, 'roundedCost'), pair('1')],
      [contribution(0, 'costOrigin', 'actorId'), id(1)],
      [proposed(0, 'startQuantity'), pair('0')],
      [line(0, 'saleQuantity'), 1],
      [confirmed(0, 0, 'confirmedAt'), 'invalid'],
      [line(0, 'salesLineRef'), 'not-a-uuid'],
    ] as [Path, unknown][])
      denied(alter(p, path, value), 'INVALID_EXACT_INPUT');
    const unknown = {
      ...p,
      coverage: {
        kind: 'UNKNOWN',
        scope,
        reason: 'Not yet known',
        evidenceRef: id(99990),
      },
    };
    denied(alter(unknown, ['coverage', 'reason'], ''));
    denied(alter(unknown, ['coverage', 'basis'], {}), 'INVALID_EXACT_INPUT');
    denied(
      alter(unknown, ['coverage', 'scope', 'draftVersionRef'], id(99999)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(p, confirmed(0, 0, 'exactQuantity', 'numerator'), '1'.repeat(4097)),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        p,
        ['coverage', 'commercialCoveragePlan', 'portions'],
        Array.from(
          { length: 129 },
          () => explicit(p).commercialCoveragePlan.portions[0],
        ),
      ),
      'ARITHMETIC_LIMIT',
    );
    denied(
      alter(
        p,
        ['coverage', 'basis', 'contributions'],
        Array.from({ length: 65 }, () => explicit(p).basis.contributions[0]),
      ),
      'ARITHMETIC_LIMIT',
    );
    denied(alter(p, ['coverage', 'salesLines', 0], del), 'INVALID_EXACT_INPUT');
  });
});
