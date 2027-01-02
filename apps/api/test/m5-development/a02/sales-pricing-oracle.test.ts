/** Independent exact A02-L authority-first sales arithmetic oracle. Synthetic fixtures only; no real source authority, margin assessment, or readiness. */
import assert from 'node:assert/strict';
import { afterAll, describe, it } from 'vitest';
import {
  calculateA02SalesPricing,
  A02SalesPricingError,
  type A02SalesPricingInput,
  type A02SalesPricingResult,
  type A02SalesPriceRule,
  type A02SalesTreatment,
  type A02SalesLineDecision,
  type A02SalesRuleChoice,
  type A02SalesSellerProfile,
  type A02SalesDiscountStage,
  type A02SalesDiscounts,
  type A02SalesMoney,
  type A02SalesTreatmentBreakdown,
} from './sales-pricing.js';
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

// Exact sales oracle uses independent nonnegative BigInt fractions and the
// accepted authority-first rounding sequence. This is not a real tax engine.
function minus(a: Fraction, b: Fraction): Fraction {
  const n = a[0] * b[1] - b[0] * a[1];
  assert(n >= 0n);
  return rational(n, a[1] * b[1]);
}
function divide(a: Fraction, b: Fraction): Fraction {
  assert(b[0] > 0n);
  return times(a, [b[1], b[0]]);
}
const rzero: Fraction = [0n, 1n],
  rone: Fraction = [1n, 1n];
type RMode = 'HALF_UP' | 'HALF_EVEN';
type RSide = 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL';
function nearest(a: Fraction, mode: RMode): bigint {
  const q = a[0] / a[1],
    rem = a[0] % a[1],
    double = 2n * rem;
  return (
    q +
    (double > a[1] || (double === a[1] && (mode === 'HALF_UP' || q % 2n === 1n))
      ? 1n
      : 0n)
  );
}
function fixed(minor: bigint, scale: number): string {
  assert(minor >= 0n);
  const d = minor.toString().padStart(scale + 1, '0');
  return scale === 0 ? d : d.slice(0, -scale) + '.' + d.slice(-scale);
}
function money(b: bigint, t: bigint, g: bigint, s: number): A02SalesMoney {
  assert(b + t === g && b >= 0n && t >= 0n && g >= 0n);
  return {
    baseMinor: b.toString(),
    componentMinor: t.toString(),
    totalMinor: g.toString(),
    base: fixed(b, s),
    component: fixed(t, s),
    total: fixed(g, s),
  };
}
function roundMoney(
  a: Fraction,
  t: A02SalesTreatment,
  scale: number,
  mode: RMode,
) {
  const u = nearest(times(a, [10n ** BigInt(scale), 1n]), mode);
  if (t.kind === 'EXPLICIT_NOT_CHARGED')
    return { u, amount: money(u, 0n, u, scale) };
  const rate = read(t.rateFraction);
  if (t.kind === 'TAX_ADDED') {
    const part = nearest(times([u, 1n], rate), mode);
    return { u, amount: money(u, part, u + part, scale) };
  }
  const part = nearest(times([u, 1n], divide(rate, plus(rone, rate))), mode);
  return { u, amount: money(u - part, part, u, scale) };
}
function authority(t: A02SalesTreatment): RSide {
  return t.kind === 'TAX_ADDED'
    ? 'BASE'
    : t.kind === 'TAX_INCLUDED'
      ? 'TOTAL'
      : 'BASE_AND_TOTAL';
}
type Profile = Extract<A02SalesSellerProfile, { kind: 'CONFIRMED' }>;
type RuleChoice = Extract<A02SalesRuleChoice, { kind: 'SELECTED' }>;
type TreatmentChoice = Extract<
  A02SalesLineDecision['treatmentChoice'],
  { kind: 'SELECTED' }
>;
type DiscountConfig = Extract<A02SalesDiscounts, { kind: 'CONFIRMED' }>;
type PriceSpec =
  | {
      method: 'FIXED';
      amount: string;
      amountMode: 'LINE_TOTAL';
      authoritySide: RSide;
    }
  | {
      method: 'FIXED';
      amount: string;
      amountMode: 'PER_SALE_UNIT';
      priceUnit: string;
      authoritySide: RSide;
    }
  | { method: 'MARKUP'; markupFraction: Pair }
  | { method: 'TARGET_MARGIN'; targetMarginFraction: Pair };
type TreatmentSpec =
  | { kind: 'TAX_ADDED' | 'TAX_INCLUDED'; rateFraction: Pair }
  | { kind: 'EXPLICIT_NOT_CHARGED'; reason: string };
type Spec = { price: PriceSpec; treatment: TreatmentSpec };
type MutableInput = {
  kind: 'A02_SALES_ARITHMETIC_ONLY_V1';
  composition: C2;
  profile: A02SalesSellerProfile;
  treatmentRules: A02SalesTreatment[];
  priceRules: A02SalesPriceRule[];
  lineDecisions: A02SalesLineDecision[];
  discounts: A02SalesDiscounts;
};
const seller = id(90001),
  taxPolicy = id(90002),
  configurationEvidence = id(90003),
  selectedAt = '2022-01-02T03:04:05.678901Z';
function makeProfile(scale = 2, mode: RMode = 'HALF_UP'): Profile {
  return {
    kind: 'CONFIRMED',
    sellerRef: seller,
    profileVersionRef: refs.sellerFinancialProfileVersionRef,
    calculationCurrency: 'DST',
    moneyScale: scale,
    roundingMode: mode,
    taxTreatmentPolicyVersionRef: taxPolicy,
    costBasisPolicyVersionRef: refs.costBasisPolicyVersionRef,
    configurationEvidenceRef: configurationEvidence,
    validFrom: sourceAt,
    validUntil: expiry,
  };
}
const terms = (versionRef: string, evidenceRef: string) => ({
  versionRef,
  evidenceRef,
  sellerRef: seller,
  profileVersionRef: refs.sellerFinancialProfileVersionRef,
  validFrom: sourceAt,
  validUntil: expiry,
});
function newTreatment(n: number, spec: TreatmentSpec): A02SalesTreatment {
  return {
    ...terms(id(91000 + 2 * n), id(91001 + 2 * n)),
    taxTreatmentPolicyVersionRef: taxPolicy,
    ...spec,
  };
}
function newRule(n: number, spec: PriceSpec): A02SalesPriceRule {
  return {
    ...terms(id(92000 + 2 * n), id(92001 + 2 * n)),
    eligibility: 'UNRESTRICTED',
    currency: 'DST',
    ...spec,
  };
}
const nA = (n: number) => ({
  kind: 'EXPLICIT_NOT_APPLICABLE' as const,
  reason: 'Explicitly unrestricted synthetic applicability',
  evidenceRef: id(93000 + n),
});
function maker(n: number) {
  return {
    receiptRef: id(94000 + n),
    evidenceRef: id(95000 + n),
    confirmedBy: id(8),
    confirmedAt: selectedAt,
    reason: 'Explicit fictional selection',
  };
}
function candidates(
  prices: A02SalesPriceRule[],
  line: SyntheticSalesLine,
  treatment: A02SalesTreatment | null,
  at = selectedAt,
) {
  return prices
    .filter(
      (r) => r.validFrom <= at && (r.validUntil === null || at < r.validUntil),
    )
    .filter(
      (r) =>
        r.method !== 'FIXED' ||
        ((r.amountMode !== 'PER_SALE_UNIT' || r.priceUnit === line.saleUnit) &&
          (treatment === null || r.authoritySide === authority(treatment))),
    )
    .map((x) => x.versionRef);
}
function receiptCandidates(c: RuleChoice, ids: string[]): RuleChoice {
  return {
    ...c,
    candidateRuleVersionRefs: ids,
    eligibilitySnapshot: {
      ...c.eligibilitySnapshot,
      checkedPredicates: ids.map((ruleVersionRef) => ({
        ruleVersionRef,
        segment: 'UNRESTRICTED',
        category: 'UNRESTRICTED',
        brand: 'UNRESTRICTED',
      })),
    },
  };
}
function synchronizeCandidates(i: MutableInput) {
  const lines = explicit(i.composition).salesLines;
  i.lineDecisions = i.lineDecisions.map((d) => {
    if (d.ruleChoice.kind !== 'SELECTED') return d;
    const line = lines.find((x) => x.salesLineRef === d.salesLineRef)!;
    assert(line);
    const t =
      d.treatmentChoice.kind === 'SELECTED'
        ? i.treatmentRules.find(
            (x) =>
              x.versionRef ===
              (d.treatmentChoice as TreatmentChoice).treatmentRuleVersionRef,
          )!
        : null;
    return {
      ...d,
      ruleChoice: receiptCandidates(
        d.ruleChoice,
        candidates(i.priceRules, line, t, d.ruleChoice.selectedAt),
      ),
    };
  });
}
function ruleChoice(
  n: number,
  line: SyntheticSalesLine,
  selected: string,
  priceRules: A02SalesPriceRule[],
  treatment: A02SalesTreatment | null,
): RuleChoice {
  const ids = candidates(priceRules, line, treatment);
  return {
    kind: 'SELECTED',
    choiceVersionRef: id(96000 + n),
    salesLineRef: line.salesLineRef,
    draftVersionRef: refs.draftVersionRef,
    candidateRuleVersionRefs: ids,
    selectedRuleVersionRef: selected,
    eligibilitySnapshot: {
      sellerRef: seller,
      profileVersionRef: refs.sellerFinancialProfileVersionRef,
      segment: nA(n * 3),
      category: nA(n * 3 + 1),
      brand: nA(n * 3 + 2),
      saleQuantity: line.saleQuantity,
      saleUnit: line.saleUnit,
      checkedPredicates: ids.map((ruleVersionRef) => ({
        ruleVersionRef,
        segment: 'UNRESTRICTED',
        category: 'UNRESTRICTED',
        brand: 'UNRESTRICTED',
      })),
    },
    reason: 'Explicit choice among fictional candidates',
    selectedAt,
    selectedBy: id(8),
  };
}
function treatmentChoice(
  n: number,
  line: SyntheticSalesLine,
  t: string,
): TreatmentChoice {
  return {
    kind: 'SELECTED',
    ...maker(n),
    salesLineRef: line.salesLineRef,
    draftVersionRef: refs.draftVersionRef,
    treatmentRuleVersionRef: t,
  };
}
const noCharge: TreatmentSpec = {
  kind: 'EXPLICIT_NOT_CHARGED',
  reason: 'Explicit synthetic no-charge treatment',
};
const fixedRule = (amount: string, authoritySide: RSide): PriceSpec => ({
  method: 'FIXED',
  amount,
  amountMode: 'LINE_TOTAL',
  authoritySide,
});
const marked = (r: Pair): PriceSpec => ({
  method: 'MARKUP',
  markupFraction: r,
});
const margin = (r: Pair): PriceSpec => ({
  method: 'TARGET_MARGIN',
  targetMarginFraction: r,
});
function confirmedDiscounts(
  stages: A02SalesDiscountStage[] = [],
): DiscountConfig {
  return {
    kind: 'CONFIRMED',
    ...maker(999),
    draftVersionRef: refs.draftVersionRef,
    profileVersionRef: refs.sellerFinancialProfileVersionRef,
    stages,
  };
}
function percent(
  n: number,
  ordinal: number,
  targets: string[],
  fraction: Pair,
): A02SalesDiscountStage {
  return {
    discountRef: id(97000 + n * 3),
    versionRef: id(97001 + n * 3),
    ordinal,
    targetSalesLineRefs: targets,
    evidenceRef: id(97002 + n * 3),
    method: 'PERCENT_ON_RUNNING_AUTHORITY',
    fraction,
  };
}
function fixedDiscount(
  n: number,
  ordinal: number,
  side: RSide,
  allocations: { salesLineRef: string; amount: Pair }[],
): A02SalesDiscountStage {
  return {
    discountRef: id(97000 + n * 3),
    versionRef: id(97001 + n * 3),
    ordinal,
    targetSalesLineRefs: allocations.map((x) => x.salesLineRef),
    evidenceRef: id(97002 + n * 3),
    method: 'FIXED_ON_RUNNING_AUTHORITY',
    currency: 'DST',
    authoritySide: side,
    totalAmount: write(
      allocations.reduce((a, x) => plus(a, read(x.amount)), rzero),
    ),
    allocations,
  };
}
const unknown = (
  n: number,
  reason = 'Explicit synthetic evidence unavailable',
) => ({ kind: 'UNKNOWN' as const, reason, evidenceRef: id(98900 + n) });
function buildSales(
  composition: C2,
  specs: Spec[],
  opts: {
    scale?: number;
    mode?: RMode;
    stages?: A02SalesDiscountStage[];
    additionalRule?: boolean;
  } = {},
): MutableInput {
  const c = explicit(composition);
  assert.equal(c.salesLines.length, specs.length);
  const treatmentRules = specs.map((s, i) => newTreatment(i, s.treatment)),
    priceRules = specs.map((s, i) => newRule(i, s.price));
  if (opts.additionalRule !== false)
    priceRules.push(newRule(50, marked(pair('0'))));
  return {
    kind: 'A02_SALES_ARITHMETIC_ONLY_V1',
    composition,
    profile: makeProfile(opts.scale, opts.mode),
    treatmentRules,
    priceRules,
    lineDecisions: c.salesLines.map((l, i) => ({
      salesLineRef: l.salesLineRef,
      treatmentChoice: treatmentChoice(i, l, treatmentRules[i]!.versionRef),
      ruleChoice: ruleChoice(
        i,
        l,
        priceRules[i]!.versionRef,
        priceRules,
        treatmentRules[i]!,
      ),
    })),
    discounts: confirmedDiscounts(opts.stages),
  };
}
function sample(mode: RMode = 'HALF_UP') {
  return buildSales(
    bundle(),
    [
      {
        treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '2') },
        price: fixedRule('0.025', 'BASE'),
      },
      {
        treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('1', '2') },
        price: {
          method: 'FIXED',
          amount: '0.01',
          amountMode: 'PER_SALE_UNIT',
          priceUnit: 'PCS',
          authoritySide: 'TOTAL',
        },
      },
      { treatment: noCharge, price: marked(pair('1', '3')) },
    ],
    { mode },
  );
}
function initialAmount(
  r: A02SalesPriceRule,
  t: A02SalesTreatment,
  cost: Fraction,
  line: SyntheticSalesLine,
): Fraction {
  if (r.method === 'FIXED')
    return r.amountMode === 'LINE_TOTAL'
      ? read(r.amount)
      : times(read(r.amount), read(line.saleQuantity));
  const base =
    r.method === 'MARKUP'
      ? times(cost, plus(rone, read(r.markupFraction)))
      : divide(cost, minus(rone, read(r.targetMarginFraction)));
  return t.kind === 'TAX_INCLUDED'
    ? times(base, plus(rone, read(t.rateFraction)))
    : base;
}
type ExactPricing = NonNullable<
  A02SalesPricingResult['lines'][number]['pricing']
>;
type ExpectedLine = {
  cost: Fraction | null;
  line: SyntheticSalesLine;
  pricing: ExactPricing | null;
};
const metrics = {
  completeCalls: 0,
  incompleteCalls: 0,
  pricedLines: 0,
  incompleteLines: 0,
  exactDiscountTraceRows: 0,
  sectionTotals: 0,
  groupTotals: 0,
  nonAdditiveProjectionTotals: 0,
  roundingTieCases: 0,
  deniedCalls: 0,
  seededBatches: 0,
  detachedReplays: 0,
};
afterAll(() =>
  console.log(
    'A02_L_INDEPENDENT_ORACLE_RECEIPT ' +
      JSON.stringify({
        scope: 'PURE_SYNTHETIC_SALES_ARITHMETIC_ONLY',
        ...metrics,
      }),
  ),
);
function expectedPricing(
  line: SyntheticSalesLine,
  c: Fraction,
  r: A02SalesPriceRule,
  t: A02SalesTreatment,
  rc: RuleChoice,
  tc: TreatmentChoice,
  profile: Profile,
  stages: A02SalesDiscountStage[],
): ExactPricing {
  let at = initialAmount(r, t, c, line);
  const base = write(at);
  const discountStages = stages
    .filter((s) => s.targetSalesLineRefs.includes(line.salesLineRef))
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((s) => {
      const before = at,
        deduction =
          s.method === 'PERCENT_ON_RUNNING_AUTHORITY'
            ? times(before, read(s.fraction))
            : read(
                s.allocations.find((x) => x.salesLineRef === line.salesLineRef)!
                  .amount,
              );
      at = minus(before, deduction);
      return {
        discountRef: s.discountRef,
        versionRef: s.versionRef,
        ordinal: s.ordinal,
        method: s.method,
        evidenceRef: s.evidenceRef,
        before: write(before),
        deduction: write(deduction),
        after: write(at),
      };
    });
  const rounded = roundMoney(at, t, profile.moneyScale, profile.roundingMode);
  metrics.exactDiscountTraceRows += discountStages.length;
  return {
    choiceVersionRef: rc.choiceVersionRef,
    selectedRuleVersionRef: r.versionRef,
    priceMethod: r.method,
    treatmentChoiceReceiptRef: tc.receiptRef,
    treatmentRuleVersionRef: t.versionRef,
    treatment: t.kind,
    rateFraction: t.kind === 'EXPLICIT_NOT_CHARGED' ? null : t.rateFraction,
    noChargeReason: t.kind === 'EXPLICIT_NOT_CHARGED' ? t.reason : null,
    authoritySide: authority(t),
    preDiscountAuthority: base,
    discountStages,
    finalAuthority: write(at),
    roundedAuthorityMinor: rounded.u.toString(),
    money: rounded.amount,
  };
}
function aggregateRows(
  refs: string[],
  rows: Map<string, ExpectedLine>,
  scale: number | null,
) {
  const costs = new Map([...rows].map(([k, v]) => [k, v.cost]));
  const exactCost = sumLines(refs, costs);
  if (scale === null || refs.some((id) => !rows.get(id)?.pricing))
    return { exactCost, money: null, treatmentBreakdown: null };
  let b = 0n,
    t = 0n,
    g = 0n;
  type Acc = {
    pricing: ExactPricing;
    ids: string[];
    b: bigint;
    t: bigint;
    g: bigint;
  };
  const byVersion = new Map<string, Acc>();
  for (const id of refs) {
    const r = rows.get(id)!.pricing!,
      m = r.money,
      bi = BigInt(m.baseMinor),
      ti = BigInt(m.componentMinor),
      gi = BigInt(m.totalMinor);
    b += bi;
    t += ti;
    g += gi;
    const key = r.treatmentRuleVersionRef,
      old = byVersion.get(key) ?? { pricing: r, ids: [], b: 0n, t: 0n, g: 0n };
    old.ids.push(id);
    old.b += bi;
    old.t += ti;
    old.g += gi;
    byVersion.set(key, old);
  }
  const treatmentBreakdown: [string, A02SalesTreatmentBreakdown][] = [
    ...byVersion,
  ].map(([id, a]) => [
    id,
    {
      ...money(a.b, a.t, a.g, scale),
      treatmentRuleVersionRef: id,
      treatment: a.pricing.treatment,
      rateFraction: a.pricing.rateFraction,
      noChargeReason: a.pricing.noChargeReason,
      salesLineRefs: a.ids,
    },
  ]);
  return {
    exactCost,
    money: money(b, t, g, scale),
    treatmentBreakdown: treatmentBreakdown
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, row]) => row),
  };
}
function comparableBreakdowns(v: readonly A02SalesTreatmentBreakdown[] | null) {
  if (v === null) return null;
  return [...v]
    .sort((a, b) =>
      a.treatmentRuleVersionRef < b.treatmentRuleVersionRef
        ? -1
        : a.treatmentRuleVersionRef > b.treatmentRuleVersionRef
          ? 1
          : 0,
    )
    .map((row) => ({ ...row, salesLineRefs: [...row.salesLineRefs].sort() }));
}
function assertAggregate(
  actual: {
    exactCost: Pair | null;
    money: A02SalesMoney | null;
    treatmentBreakdown: readonly A02SalesTreatmentBreakdown[] | null;
  },
  expected: ReturnType<typeof aggregateRows>,
) {
  assert.deepEqual(actual.exactCost, expected.exactCost);
  assert.deepEqual(actual.money, expected.money);
  assert.deepEqual(
    comparableBreakdowns(actual.treatmentBreakdown),
    comparableBreakdowns(expected.treatmentBreakdown),
  );
}
function noReleaseFields(value: unknown) {
  const bad = new Set([
    'actualMargin',
    'marginAssessment',
    'marginThreshold',
    'minimumMargin',
    'needsMarginApproval',
    'approved',
    'published',
    'readyForQuote',
    'eligibleForQuote',
    'pdfHash',
    'customerEmail',
    'legalIdentity',
    'bankDetails',
  ]);
  function walk(v: unknown) {
    if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        assert(
          !bad.has(k),
          'Unexpected commercial readiness/approval field: ' + k,
        );
        walk(x);
      }
  }
  walk(value);
}
function check(
  input: MutableInput,
  options: { unknownCost?: Set<string>; forcedIncomplete?: Set<string> } = {},
) {
  const result = calculateA02SalesPricing(
    input as unknown as A02SalesPricingInput,
  );
  assert.equal(result.kind, 'A02_SALES_ARITHMETIC_ONLY_V1');
  assert.equal(result.algorithmVersion, 'A02_SALES_ARITHMETIC_RATIONAL_V1');
  const { composition: c } = input;
  if (c.coverage.kind !== 'EXPLICIT') {
    assert.equal(result.state, 'INCOMPLETE');
    assert.equal(result.scope.money, null);
    assert.equal(result.scope.exactCost, null);
    assert.equal(result.scope.treatmentBreakdown, null);
    assert.equal(result.lines.length, 0);
    assert.equal(result.sections.length, 0);
    assert.equal(result.quoteGroups.length, 0);
    assert.equal(result.projections.length, 0);
    assert(result.issues.length > 0);
    noReleaseFields(result);
    metrics.incompleteCalls++;
    return result;
  }
  const cover = c.coverage,
    profile = input.profile.kind === 'CONFIRMED' ? input.profile : null,
    discounts =
      input.discounts.kind === 'CONFIRMED' ? [...input.discounts.stages] : null;
  const costs = recipientsFromAllocations(c.costing, options.unknownCost),
    rows = new Map<string, ExpectedLine>();
  for (const line of cover.salesLines) {
    const cost = costs.get(line.salesLineRef);
    assert(cost !== undefined);
    const decision = input.lineDecisions.find(
      (x) => x.salesLineRef === line.salesLineRef,
    );
    let computed: ExactPricing | null = null;
    if (
      cost !== null &&
      profile &&
      discounts &&
      decision?.ruleChoice.kind === 'SELECTED' &&
      decision.treatmentChoice.kind === 'SELECTED' &&
      !options.forcedIncomplete?.has(line.salesLineRef)
    ) {
      const rc = decision.ruleChoice,
        tc = decision.treatmentChoice,
        r = input.priceRules.find(
          (x) => x.versionRef === rc.selectedRuleVersionRef,
        )!,
        t = input.treatmentRules.find(
          (x) => x.versionRef === tc.treatmentRuleVersionRef,
        )!;
      assert(r && t);
      computed = expectedPricing(line, cost, r, t, rc, tc, profile, discounts);
    }
    rows.set(line.salesLineRef, { cost, line, pricing: computed });
  }
  assert.equal(result.lines.length, rows.size);
  assert.equal(
    new Set(result.lines.map((x) => x.salesLineRef)).size,
    rows.size,
  );
  for (const v of result.lines) {
    const expected = rows.get(v.salesLineRef)!;
    assert(expected);
    assert.equal(v.sectionRef, expected.line.sectionRef);
    assert.equal(v.saleQuantity, expected.line.saleQuantity);
    assert.equal(v.saleUnit, expected.line.saleUnit);
    assert.deepEqual(
      v.exactCost,
      expected.cost === null ? null : write(expected.cost),
    );
    assert.equal(
      v.state,
      expected.pricing === null ? 'INCOMPLETE' : 'CALCULATED',
    );
    assert.deepEqual(v.pricing, expected.pricing);
    if (expected.pricing) {
      assert.equal(v.issues.length, 0);
      metrics.pricedLines++;
    } else {
      assert(v.issues.length > 0);
      metrics.incompleteLines++;
    }
  }
  const expectedState = [...rows.values()].every((x) => x.pricing !== null)
    ? 'CALCULATED'
    : 'INCOMPLETE';
  assert.equal(result.state, expectedState);
  assert.equal(result.scope.kind, 'SALES_ARITHMETIC_ONLY');
  assert.equal(result.scope.currency, 'DST');
  assert.equal(
    result.scope.profileVersionRef,
    refs.sellerFinancialProfileVersionRef,
  );
  assert.equal(
    result.scope.costBasisPolicyVersionRef,
    refs.costBasisPolicyVersionRef,
  );
  assert.equal(result.scope.moneyScale, profile?.moneyScale ?? null);
  const allRefs = cover.salesLines.map((x) => x.salesLineRef),
    scale = profile?.moneyScale ?? null;
  assertAggregate(result.scope, aggregateRows(allRefs, rows, scale));
  assert.equal(result.sections.length, cover.sections.length);
  assert.equal(result.quoteGroups.length, cover.quoteGroups.length);
  assert.equal(result.projections.length, cover.projections.length);
  for (const s of cover.sections) {
    const v = result.sections.find((x) => x.sectionRef === s.sectionRef)!;
    assert(v);
    assert.deepEqual(v.salesLineRefs, s.salesLineRefs);
    assertAggregate(v, aggregateRows([...s.salesLineRefs], rows, scale));
    metrics.sectionTotals++;
  }
  for (const g of cover.quoteGroups) {
    const refs = g.sectionRefs.flatMap(
      (r) => cover.sections.find((s) => s.sectionRef === r)!.salesLineRefs,
    );
    const v = result.quoteGroups.find(
      (x) => x.quoteGroupRef === g.quoteGroupRef,
    )!;
    assert(v);
    assert.deepEqual(v.salesLineRefs, refs);
    assertAggregate(v, aggregateRows([...refs], rows, scale));
    metrics.groupTotals++;
  }
  for (const p of cover.projections) {
    const v = result.projections.find(
      (x) => x.projectionRef === p.projectionRef,
    )!;
    assert(v);
    assert.equal(v.kind, 'NON_ADDITIVE');
    assert.deepEqual(v.salesLineRefs, p.salesLineRefs);
    assertAggregate(v, aggregateRows([...p.salesLineRefs], rows, scale));
    metrics.nonAdditiveProjectionTotals++;
  }
  assert.deepEqual(
    result.scope.exactCost,
    result.compositionResult.scope.exactCost,
  );
  if (expectedState === 'CALCULATED') {
    assert.deepEqual(result.issues, []);
    metrics.completeCalls++;
  } else {
    assert(result.issues.length > 0);
    metrics.incompleteCalls++;
  }
  noReleaseFields(result);
  return result;
}
function denied(input: unknown, code?: string) {
  assert.throws(
    () => calculateA02SalesPricing(input),
    (e: unknown) =>
      e instanceof A02SalesPricingError && (!code || e.code === code),
  );
  metrics.deniedCalls++;
}
const profilePath = (...x: Path): Path => ['profile', ...x],
  rulePath = (i: number, ...x: Path): Path => ['priceRules', i, ...x],
  treatmentPath = (i: number, ...x: Path): Path => ['treatmentRules', i, ...x],
  choicePath = (i: number, ...x: Path): Path => [
    'lineDecisions',
    i,
    'ruleChoice',
    ...x,
  ],
  treatChoicePath = (i: number, ...x: Path): Path => [
    'lineDecisions',
    i,
    'treatmentChoice',
    ...x,
  ],
  discountPath = (i: number, ...x: Path): Path => [
    'discounts',
    'stages',
    i,
    ...x,
  ];

describe('A02-L independent exact authority-first price and ordered discount oracle', () => {
  it('rounds chosen authority first, then component on rounded authority, distinguishing exact HALF_UP/HALF_EVEN ties', () => {
    const up = check(sample('HALF_UP')),
      even = check(sample('HALF_EVEN'));
    const aUp = up.lines.find((x) => x.salesLineRef === A)!,
      aEven = even.lines.find((x) => x.salesLineRef === A)!;
    assert.deepEqual(aUp.pricing?.money, {
      baseMinor: '3',
      componentMinor: '2',
      totalMinor: '5',
      base: '0.03',
      component: '0.02',
      total: '0.05',
    });
    assert.deepEqual(aEven.pricing?.money, {
      baseMinor: '2',
      componentMinor: '1',
      totalMinor: '3',
      base: '0.02',
      component: '0.01',
      total: '0.03',
    });
    const bUp = up.lines.find((x) => x.salesLineRef === B)!;
    assert.deepEqual(bUp.pricing?.preDiscountAuthority, pair('3', '40'));
    assert.deepEqual(bUp.pricing?.money, money(5n, 3n, 8n, 2));
    assert.deepEqual(
      up.lines.find((x) => x.salesLineRef === D)?.pricing?.money,
      money(150n, 0n, 150n, 2),
    );
    assert.deepEqual(up.scope.money, money(158n, 5n, 163n, 2));
    assert.deepEqual(even.scope.money, money(157n, 4n, 161n, 2));
    assert.deepEqual(up.scope.exactCost, bundleTotal);
    const included = sample('HALF_UP');
    included.priceRules[1] = newRule(1, fixedRule('0.05', 'TOTAL'));
    included.treatmentRules[1] = newTreatment(1, {
      kind: 'TAX_INCLUDED',
      rateFraction: pair('1'),
    });
    const includedUp = check(included);
    included.profile = makeProfile(2, 'HALF_EVEN');
    const includedEven = check(included);
    assert.deepEqual(
      includedUp.lines.find((x) => x.salesLineRef === B)?.pricing?.money,
      money(2n, 3n, 5n, 2),
    );
    assert.deepEqual(
      includedEven.lines.find((x) => x.salesLineRef === B)?.pricing?.money,
      money(3n, 2n, 5n, 2),
    );
    metrics.roundingTieCases += 4;
  });
  it('uses exact markup and target margin method separately, including TAX_INCLUDED conversion before discount and price-unit sale quantity', () => {
    const input = buildSales(bundle(), [
      {
        treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('1', '5') },
        price: marked(pair('1', '4')),
      },
      {
        treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('1', '5') },
        price: margin(pair('1', '3')),
      },
      { treatment: noCharge, price: fixedRule('0', 'BASE_AND_TOTAL') },
    ]);
    const r = check(input);
    assert.deepEqual(
      r.lines.find((x) => x.salesLineRef === A)?.pricing?.preDiscountAuthority,
      pair('15813', '440'),
    );
    assert.deepEqual(
      r.lines.find((x) => x.salesLineRef === B)?.pricing?.preDiscountAuthority,
      pair('195', '14'),
    );
    assert.deepEqual(
      r.lines.find((x) => x.salesLineRef === D)?.pricing?.money,
      money(0n, 0n, 0n, 2),
    );
    assert.deepEqual(
      r.lines.find((x) => x.salesLineRef === D)?.exactCost,
      pair('9', '8'),
    );
    // Exact explicit one-rule choice still required even when its catalog contains one.
    const single = buildSales(
      bundle(),
      [
        { treatment: noCharge, price: marked(pair('0')) },
        { treatment: noCharge, price: marked(pair('0')) },
        { treatment: noCharge, price: marked(pair('0')) },
      ],
      { additionalRule: false },
    );
    single.priceRules = [single.priceRules[0]!];
    single.lineDecisions = explicit(single.composition).salesLines.map(
      (line, i) => ({
        ...single.lineDecisions[i]!,
        ruleChoice: ruleChoice(
          i,
          line,
          single.priceRules[0]!.versionRef,
          single.priceRules,
          single.treatmentRules[i]!,
        ),
      }),
    );
    check(single);
    const inclusive = sample();
    assert.equal(inclusive.profile.kind, 'CONFIRMED');
    inclusive.profile = {
      ...inclusive.profile,
      validFrom: selectedAt,
      validUntil: null,
    };
    inclusive.priceRules = inclusive.priceRules.map((x) => ({
      ...x,
      validFrom: selectedAt,
      validUntil: null,
    }));
    inclusive.treatmentRules = inclusive.treatmentRules.map((x) => ({
      ...x,
      validFrom: selectedAt,
      validUntil: null,
    }));
    check(inclusive);
  });
  it('applies noncommutative ordered percentage/fixed stages and exact shared explicit allocation, never rounded-stage deductions', () => {
    const input = buildSales(
      bundle(),
      [
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: fixedRule('10.035', 'BASE'),
        },
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: {
            method: 'FIXED',
            amount: '2.75',
            amountMode: 'PER_SALE_UNIT',
            priceUnit: 'PCS',
            authoritySide: 'BASE',
          },
        },
        {
          treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('1', '3') },
          price: fixedRule('3.125', 'TOTAL'),
        },
      ],
      {
        stages: [
          percent(3, 30, [A, B], pair('1', '4')),
          fixedDiscount(2, 20, 'BASE', [
            { salesLineRef: A, amount: pair('1', '7') },
            { salesLineRef: B, amount: pair('2', '7') },
          ]),
          percent(1, 10, [A, B], pair('1', '3')),
          fixedDiscount(4, 20, 'TOTAL', [
            { salesLineRef: D, amount: pair('1', '8') },
          ]),
        ],
      },
    );
    const r = check(input),
      a = r.lines.find((x) => x.salesLineRef === A)!.pricing!,
      b = r.lines.find((x) => x.salesLineRef === B)!.pricing!,
      d = r.lines.find((x) => x.salesLineRef === D)!.pricing!;
    assert.deepEqual(
      a.discountStages.map((s) => s.ordinal),
      [10, 20, 30],
    );
    assert.deepEqual(
      b.discountStages.map((s) => s.ordinal),
      [10, 20, 30],
    );
    assert.deepEqual(
      d.discountStages.map((s) => s.ordinal),
      [20],
    );
    assert.deepEqual(
      write(
        plus(
          read(a.discountStages[1]!.deduction),
          read(b.discountStages[1]!.deduction),
        ),
      ),
      pair('3', '7'),
    );
    // Same percentages, different explicit order must not silently collapse to a sum or an implicit priority.
    const changed = structuredClone(input);
    assert.equal(changed.discounts.kind, 'CONFIRMED');
    changed.discounts = {
      ...changed.discounts,
      stages: changed.discounts.stages.map((s) =>
        s.ordinal === 10
          ? { ...s, ordinal: 30 }
          : s.ordinal === 30
            ? { ...s, ordinal: 10 }
            : s,
      ),
    };
    const r2 = check(changed);
    assert.notDeepEqual(
      r2.lines.find((x) => x.salesLineRef === A)?.pricing?.finalAuthority,
      a.finalAuthority,
    );
    assert.deepEqual(r.scope.exactCost, r2.scope.exactCost);
  });
  it('sums only rounded line minors, groups identical exact treatment version and never adds non-additive projections', () => {
    const i = buildSales(split(8), [
      {
        treatment: { kind: 'TAX_ADDED', rateFraction: pair('0') },
        price: fixedRule('0.005', 'BASE'),
      },
      {
        treatment: { kind: 'TAX_ADDED', rateFraction: pair('0') },
        price: fixedRule('0.005', 'BASE'),
      },
      { treatment: noCharge, price: fixedRule('0.005', 'BASE_AND_TOTAL') },
    ]);
    const a = i.treatmentRules[0]!;
    i.lineDecisions[1] = {
      ...i.lineDecisions[1]!,
      treatmentChoice: treatmentChoice(
        1,
        explicit(i.composition).salesLines[1]!,
        a.versionRef,
      ),
    };
    const r = check(i);
    assert.deepEqual(r.scope.money, money(3n, 0n, 3n, 2));
    assert.equal(r.scope.treatmentBreakdown?.length, 2);
    const same = r.scope.treatmentBreakdown?.find(
      (t) => t.treatmentRuleVersionRef === a.versionRef,
    );
    assert(same);
    assert.deepEqual(same.salesLineRefs, [A, B]);
    assert.equal(same.totalMinor, '2');
    assert.equal(same.treatment, 'TAX_ADDED');
    assert.deepEqual(same.rateFraction, pair('0'));
    assert.equal(same.noChargeReason, null);
    const no = r.scope.treatmentBreakdown?.find(
      (t) => t.treatment === 'EXPLICIT_NOT_CHARGED',
    );
    assert(no);
    assert.equal(no.rateFraction, null);
    assert.equal(
      no.noChargeReason,
      noCharge.kind === 'EXPLICIT_NOT_CHARGED' ? noCharge.reason : '',
    );
    assert.deepEqual(r.projections[0]?.money, r.scope.money);
    assert.deepEqual(r.projections[1]?.money, money(2n, 0n, 2n, 2));
    assert.deepEqual(r.projections[2]?.money, money(2n, 0n, 2n, 2));
    assert.equal(r.scope.money?.totalMinor, '3');
    metrics.roundingTieCases += 3;
  });
  it('keeps explicit zero sale and 100% discounts while retaining exact costs; zero-cost target-margin cannot be invented', () => {
    const i = buildSales(
      bundle({ zeroLine: true }),
      [
        { treatment: noCharge, price: fixedRule('100', 'BASE_AND_TOTAL') },
        {
          treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('1', '10') },
          price: margin(pair('3', '4')),
        },
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '100') },
          price: marked(pair('5')),
        },
        { treatment: noCharge, price: fixedRule('0', 'BASE_AND_TOTAL') },
      ],
      { stages: [percent(1, 0, [A, B, D, Z], pair('1'))] },
    );
    const r = check(i);
    assert.deepEqual(r.scope.money, money(0n, 0n, 0n, 2));
    assert.deepEqual(r.scope.exactCost, bundleTotal);
    assert.deepEqual(
      r.lines.find((x) => x.salesLineRef === Z)?.exactCost,
      pair('0'),
    );
    assert.equal(
      r.lines.find((x) => x.salesLineRef === Z)?.pricing?.finalAuthority
        .numerator,
      '0',
    );
    const bad = structuredClone(i);
    bad.priceRules[3] = newRule(3, margin(pair('1', '2')));
    synchronizeCandidates(bad);
    denied(bad, 'PRICE_METHOD_INVALID');
  });
  it('honors explicit unknown profile, rule, treatment, discounts, coverage and unresolved upstream cost without default pricing', () => {
    const missingRule = sample();
    missingRule.lineDecisions[0] = {
      ...missingRule.lineDecisions[0]!,
      ruleChoice: unknown(1),
    };
    const r = check(missingRule);
    assert.equal(r.scope.money, null);
    assert.deepEqual(r.scope.exactCost, bundleTotal);
    assert.equal(r.lines.find((x) => x.salesLineRef === A)?.pricing, null);
    assert(r.lines.find((x) => x.salesLineRef === B)?.pricing);
    assert(
      r.lines
        .find((x) => x.salesLineRef === A)
        ?.issues.some((x) => x.code === 'RULE_CHOICE_REQUIRED'),
    );
    const noDiscount = sample();
    noDiscount.discounts = unknown(2);
    const u = check(noDiscount);
    assert(u.lines.every((x) => x.pricing === null));
    assert.equal(u.scope.money, null);
    assert.deepEqual(u.scope.exactCost, bundleTotal);
    const noProfile = sample();
    noProfile.profile = {
      ...unknown(3),
      profileVersionRef: refs.sellerFinancialProfileVersionRef,
    };
    noProfile.priceRules = [];
    noProfile.treatmentRules = [];
    noProfile.lineDecisions = [];
    noProfile.discounts = unknown(4);
    const n = check(noProfile);
    assert.equal(n.scope.moneyScale, null);
    assert.equal(n.scope.money, null);
    assert.deepEqual(n.scope.exactCost, bundleTotal);
    const noCoverage = sample();
    noCoverage.composition.coverage = {
      kind: 'UNKNOWN',
      scope,
      reason: 'Explicitly unknown fictional sellable coverage',
      evidenceRef: id(98950),
    };
    noCoverage.priceRules = [];
    noCoverage.treatmentRules = [];
    noCoverage.lineDecisions = [];
    noCoverage.discounts = unknown(5);
    const v = check(noCoverage);
    assert.equal(v.compositionResult.coverageState, 'UNKNOWN');
    assert.deepEqual(
      v.compositionResult.costResult.scope.exactCost,
      bundleTotal,
    );
    const partial = sample();
    const p = partial.composition.costing;
    const occurrence = p.procurement.occurrences[0]!;
    p.procurement = {
      ...p.procurement,
      occurrences: p.procurement.occurrences.map((x, i) =>
        i === 0 ? { ...occurrence, choice: { kind: 'UNKNOWN' } } : x,
      ),
    };
    const cost = p.costInputs[0]!;
    assert(cost.kind === 'PROCUREMENT');
    p.costInputs[0] = { ...cost, procurementReceiptRef: null };
    const x = check(partial, {
      unknownCost: new Set([cost.costOccurrenceRef]),
    });
    assert.equal(x.lines.find((x) => x.salesLineRef === A)?.exactCost, null);
    assert.equal(x.lines.find((x) => x.salesLineRef === A)?.pricing, null);
    assert(x.lines.find((x) => x.salesLineRef === B)?.pricing);
    assert.equal(x.scope.money, null);
    assert.equal(x.scope.exactCost, null);
  });
  it('does not silently allocate a fixed shared discount when one target treatment authority is unknown', () => {
    const i = buildSales(
      bundle(),
      [
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: fixedRule('10', 'BASE'),
        },
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: fixedRule('20', 'BASE'),
        },
        { treatment: noCharge, price: fixedRule('1', 'BASE_AND_TOTAL') },
      ],
      {
        stages: [
          fixedDiscount(1, 0, 'BASE', [
            { salesLineRef: A, amount: pair('1') },
            { salesLineRef: B, amount: pair('2') },
          ]),
        ],
      },
    );
    i.lineDecisions[0] = {
      ...i.lineDecisions[0]!,
      treatmentChoice: unknown(6),
    };
    // The old exact known-authority candidate subset is not valid for a
    // later explicit UNKNOWN treatment. A new complete potential set (still
    // with exact unit restriction) is required; no sales amount is inferred.
    denied(i, 'RULE_CHOICE_REQUIRED');
    synchronizeCandidates(i);
    const potential = i.lineDecisions[0]!.ruleChoice;
    assert(potential.kind === 'SELECTED');
    assert(
      potential.candidateRuleVersionRefs.includes(i.priceRules[2]!.versionRef),
    );
    const r = check(i, { forcedIncomplete: new Set([A, B]) });
    assert.equal(r.scope.money, null);
    assert.equal(r.lines.find((x) => x.salesLineRef === B)?.pricing, null);
    assert(
      r.lines
        .find((x) => x.salesLineRef === B)
        ?.issues.some((x) => x.code === 'DISCOUNT_INVALID'),
    );
    assert(r.lines.find((x) => x.salesLineRef === D)?.pricing);
    assert.deepEqual(r.scope.exactCost, bundleTotal);
  });
  it('handles exact large decimal/fraction and 64-place display without Number money or speculative margin assessment', () => {
    const big = '9'.repeat(59) + '.1234';
    // Canonical <=64 characters: 59 whole + decimal separator +4 fractional; scale64 separately bounded.
    const i = buildSales(
      bundle(),
      [
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('19', '37') },
          price: fixedRule(big, 'BASE'),
        },
        {
          treatment: { kind: 'TAX_INCLUDED', rateFraction: pair('17', '23') },
          price: margin(pair('999999999999999999', '1000000000000000000')),
        },
        {
          treatment: noCharge,
          price: marked(pair('11223344455667788991', '89786756463524130191')),
        },
      ],
      { scale: 64, mode: 'HALF_EVEN' },
    );
    const r = check(i);
    assert(r.scope.money);
    assert.equal(r.scope.money.total.split('.')[1]?.length, 64);
    assert(BigInt(r.scope.money.totalMinor) > BigInt(Number.MAX_SAFE_INTEGER));
    assert.deepEqual(r.scope.exactCost, bundleTotal);
  });
  it('checks 128 deterministic rational fixtures across rounding modes/scales, selected methods, rule candidates, ordered discounts, split quantities and non-additive views', () => {
    const scales = [0, 1, 2, 3, 6, 64];
    for (let n = 0; n < 128; n++) {
      const c = split(1 + ((n * 7) % 16), n % 2 === 1),
        lines = explicit(c).salesLines;
      const specs: Spec[] = lines.map((l, i) => {
        const typ = (n + i) % 3,
          treatment: TreatmentSpec =
            typ === 0
              ? {
                  kind: 'TAX_ADDED',
                  rateFraction: pair(String((n + i) % 2), '7'),
                }
              : typ === 1
                ? { kind: 'TAX_INCLUDED', rateFraction: pair('2', '5') }
                : noCharge;
        // Zero rationals are canonical 0/1; all positive rates reduce independently.
        if (
          treatment.kind !== 'EXPLICIT_NOT_CHARGED' &&
          treatment.rateFraction.numerator === '0'
        )
          treatment.rateFraction = pair('0');
        const side: RSide =
          treatment.kind === 'TAX_ADDED'
            ? 'BASE'
            : treatment.kind === 'TAX_INCLUDED'
              ? 'TOTAL'
              : 'BASE_AND_TOTAL';
        const kind = (n + i) % 3;
        const price: PriceSpec =
          kind === 0
            ? {
                method: 'FIXED',
                amount: '1.237',
                amountMode: 'PER_SALE_UNIT',
                priceUnit: l.saleUnit,
                authoritySide: side,
              }
            : kind === 1
              ? marked(pair('2', '7'))
              : margin(pair('1', '3'));
        return { treatment, price };
      });
      const stages: A02SalesDiscountStage[] = [
        percent(
          1,
          2,
          lines.map((x) => x.salesLineRef),
          pair('1', '9'),
        ),
        percent(
          2,
          4,
          lines.map((x) => x.salesLineRef),
          pair('2', '13'),
        ),
      ];
      for (let i = 0; i < lines.length; i++) {
        const t = specs[i]!.treatment,
          side =
            t.kind === 'TAX_ADDED'
              ? 'BASE'
              : t.kind === 'TAX_INCLUDED'
                ? 'TOTAL'
                : 'BASE_AND_TOTAL';
        stages.push(
          fixedDiscount(10 + i, 3, side, [
            { salesLineRef: lines[i]!.salesLineRef, amount: pair('1', '1000') },
          ]),
        );
      }
      if (n % 2) stages.reverse();
      if (n % 4 === 0)
        explicit(c).projections.push({
          projectionRef: id(64100),
          salesLineRefs: [A, C],
        });
      const result = check(
        buildSales(c, specs, {
          scale: scales[n % scales.length],
          mode: n % 2 ? 'HALF_EVEN' : 'HALF_UP',
          stages,
        }),
      );
      assert.deepEqual(result.scope.exactCost, pair('13765', '924'));
      metrics.seededBatches++;
    }
  });
  it('keeps exact original input and returned results detached from later proposed changes', () => {
    const i = sample(),
      before = JSON.stringify(i),
      r = check(i),
      rBefore = JSON.stringify(r);
    assert.equal(JSON.stringify(i), before);
    assert.deepEqual(calculateA02SalesPricing(i), r);
    i.profile = makeProfile(0, 'HALF_EVEN');
    const next = check(i);
    assert.notDeepEqual(next.scope.money, r.scope.money);
    assert.equal(JSON.stringify(r), rBefore);
    metrics.detachedReplays++;
  });
});

describe('A02-L ordinary fail-closed synthetic rule, treatment, discount and coverage inputs', () => {
  it('requires exact explicit captured rule candidate set, selected and uniquely identified receipt, scope, validity and unrestricted predicate evidence', () => {
    const i = sample(),
      choice = i.lineDecisions[0]!.ruleChoice;
    assert(choice.kind === 'SELECTED');
    const cs = [...choice.candidateRuleVersionRefs];
    denied(
      alter(i, choicePath(0, 'candidateRuleVersionRefs'), cs.slice(0, -1)),
      'RULE_CHOICE_REQUIRED',
    );
    const omitted = structuredClone(i);
    const r = omitted.lineDecisions[0]!.ruleChoice;
    assert(r.kind === 'SELECTED');
    omitted.lineDecisions[0] = {
      ...omitted.lineDecisions[0]!,
      ruleChoice: {
        ...r,
        candidateRuleVersionRefs: cs.slice(0, -1),
        eligibilitySnapshot: {
          ...r.eligibilitySnapshot,
          checkedPredicates: r.eligibilitySnapshot.checkedPredicates.slice(
            0,
            -1,
          ),
        },
      },
    };
    denied(omitted, 'RULE_CHOICE_REQUIRED');
    denied(
      alter(i, choicePath(0, 'candidateRuleVersionRefs'), [...cs, cs[0]]),
      'RULE_CHOICE_REQUIRED',
    );
    denied(
      alter(i, choicePath(0, 'selectedRuleVersionRef'), id(99999)),
      'RULE_CHOICE_REQUIRED',
    );
    denied(
      alter(
        i,
        choicePath(
          0,
          'eligibilitySnapshot',
          'checkedPredicates',
          0,
          'category',
        ),
        'ANY',
      ),
      'RULE_CHOICE_REQUIRED',
    );
    denied(
      alter(i, choicePath(0, 'eligibilitySnapshot', 'segment', 'reason'), ' '),
      'RULE_CHOICE_REQUIRED',
    );
    denied(
      alter(
        i,
        choicePath(0, 'eligibilitySnapshot', 'brand', 'kind'),
        'UNKNOWN',
      ),
      'RULE_CHOICE_REQUIRED',
    );
    for (const [path, value] of [
      [choicePath(0, 'salesLineRef'), id(99999)],
      [choicePath(0, 'draftVersionRef'), id(99999)],
      [choicePath(0, 'eligibilitySnapshot', 'saleQuantity'), '17'],
      [choicePath(0, 'eligibilitySnapshot', 'saleUnit'), 'PCS'],
      [choicePath(0, 'eligibilitySnapshot', 'sellerRef'), id(99999)],
      [choicePath(0, 'eligibilitySnapshot', 'profileVersionRef'), id(99999)],
      [choicePath(0, 'selectedAt'), expiry],
      [rulePath(0, 'validUntil'), selectedAt],
      [rulePath(0, 'sellerRef'), id(99999)],
    ] as const)
      denied(alter(i, path, value), 'RULE_CHOICE_REQUIRED');
    denied(
      alter(i, rulePath(0, 'eligibility'), 'SCOPED'),
      'PRICE_METHOD_INVALID',
    );
    const r2 = i.lineDecisions[1]!.ruleChoice;
    assert(r2.kind === 'SELECTED');
    denied(
      alter(i, choicePath(0, 'choiceVersionRef'), r2.choiceVersionRef),
      'RULE_CHOICE_REQUIRED',
    );
    denied(
      alter(i, rulePath(1, 'versionRef'), i.priceRules[0]!.versionRef),
      'RULE_CHOICE_REQUIRED',
    );
    const incompatibleCatalog = sample();
    const wrongUnit = newRule(60, {
      method: 'FIXED',
      amount: '1',
      amountMode: 'PER_SALE_UNIT',
      priceUnit: 'PCS',
      authoritySide: 'BASE',
    });
    const wrongAuthority = newRule(61, fixedRule('1', 'TOTAL'));
    incompatibleCatalog.priceRules.push(wrongUnit, wrongAuthority);
    synchronizeCandidates(incompatibleCatalog);
    const cap = incompatibleCatalog.lineDecisions[0]!.ruleChoice;
    assert(cap.kind === 'SELECTED');
    assert(!cap.candidateRuleVersionRefs.includes(wrongUnit.versionRef));
    assert(!cap.candidateRuleVersionRefs.includes(wrongAuthority.versionRef));
    check(incompatibleCatalog);
    for (const badRef of [wrongUnit.versionRef, wrongAuthority.versionRef]) {
      const falseInclusion = structuredClone(incompatibleCatalog),
        c = falseInclusion.lineDecisions[0]!.ruleChoice;
      assert(c.kind === 'SELECTED');
      falseInclusion.lineDecisions[0] = {
        ...falseInclusion.lineDecisions[0]!,
        ruleChoice: receiptCandidates(c, [
          ...c.candidateRuleVersionRefs,
          badRef,
        ]),
      };
      denied(falseInclusion, 'RULE_CHOICE_REQUIRED');
    }
    // An actually retained but expired version is explicitly excluded from the captured set.
    const old = structuredClone(i),
      expired = { ...newRule(66, marked(pair('1'))), validUntil: selectedAt };
    old.priceRules.push(expired);
    check(old);
    const oldChoice = old.lineDecisions[0]!.ruleChoice;
    assert(oldChoice.kind === 'SELECTED');
    const expiredClaim = {
      ...oldChoice,
      candidateRuleVersionRefs: [
        ...oldChoice.candidateRuleVersionRefs,
        expired.versionRef,
      ],
      eligibilitySnapshot: {
        ...oldChoice.eligibilitySnapshot,
        checkedPredicates: [
          ...oldChoice.eligibilitySnapshot.checkedPredicates,
          {
            ruleVersionRef: expired.versionRef,
            segment: 'UNRESTRICTED' as const,
            category: 'UNRESTRICTED' as const,
            brand: 'UNRESTRICTED' as const,
          },
        ],
      },
    };
    old.lineDecisions[0] = {
      ...old.lineDecisions[0]!,
      ruleChoice: expiredClaim,
    };
    denied(old, 'RULE_CHOICE_REQUIRED');
  });
  it('rejects wrong profile/cost/policy/rounding and exact treatment identity; explicit no-charge and zero-rate are distinct', () => {
    const i = sample();
    denied(
      alter(i, profilePath('profileVersionRef'), id(99999)),
      'SELLER_PROFILE_CHANGED',
    );
    denied(
      alter(i, profilePath('costBasisPolicyVersionRef'), id(99999)),
      'CURRENCY_OR_BASIS_MISMATCH',
    );
    for (const val of [-1, 65, '2'])
      denied(
        alter(i, profilePath('moneyScale'), val),
        'ROUNDING_POLICY_UNRESOLVED',
      );
    denied(alter(i, profilePath('moneyScale'), 1.5), 'INVALID_EXACT_INPUT');
    denied(
      alter(i, profilePath('roundingMode'), 'TRUNCATE'),
      'ROUNDING_POLICY_UNRESOLVED',
    );
    denied(
      alter(i, treatmentPath(0, 'taxTreatmentPolicyVersionRef'), id(99999)),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatmentPath(0, 'profileVersionRef'), id(99999)),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatmentPath(0, 'rateFraction'), del),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatmentPath(2, 'rateFraction'), pair('0')),
      'TREATMENT_UNRESOLVED',
    );
    denied(alter(i, treatmentPath(2, 'reason'), ''), 'TREATMENT_UNRESOLVED');
    denied(
      alter(i, treatChoicePath(0, 'treatmentRuleVersionRef'), id(99999)),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatChoicePath(0, 'draftVersionRef'), id(99999)),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatChoicePath(0, 'confirmedAt'), expiry),
      'TREATMENT_UNRESOLVED',
    );
    const other = i.lineDecisions[1]!.treatmentChoice;
    assert(other.kind === 'SELECTED');
    denied(
      alter(i, treatChoicePath(0, 'receiptRef'), other.receiptRef),
      'TREATMENT_UNRESOLVED',
    );
    denied(
      alter(i, treatmentPath(1, 'versionRef'), i.treatmentRules[0]!.versionRef),
      'TREATMENT_UNRESOLVED',
    );
  });
  it('rejects selected method mismatches, malformed exact decimal/ratio, unsupported method and target-margin bounds without fallback', () => {
    const i = sample();
    denied(
      alter(i, rulePath(0, 'authoritySide'), 'TOTAL'),
      'PRICE_METHOD_INVALID',
    );
    denied(alter(i, rulePath(1, 'priceUnit'), 'BOX'), 'PRICE_METHOD_INVALID');
    const candidate = i.lineDecisions[0]!.ruleChoice;
    assert(candidate.kind === 'SELECTED');
    const incompatible = structuredClone(i);
    const wrong = incompatible.lineDecisions[0]!.ruleChoice;
    assert(wrong.kind === 'SELECTED');
    const badRef = i.priceRules[1]!.versionRef;
    incompatible.lineDecisions[0] = {
      ...incompatible.lineDecisions[0]!,
      ruleChoice: {
        ...receiptCandidates(wrong, [
          ...wrong.candidateRuleVersionRefs,
          badRef,
        ]),
        selectedRuleVersionRef: badRef,
      },
    };
    denied(incompatible, 'PRICE_METHOD_INVALID');
    for (const value of ['-1', '1.00', '1e-2', 'NaN', 1])
      denied(alter(i, rulePath(0, 'amount'), value), 'PRICE_METHOD_INVALID');
    denied(alter(i, rulePath(0, 'priceUnit'), 'PCS'), 'PRICE_METHOD_INVALID');
    denied(alter(i, rulePath(0, 'method'), 'MIXED'), 'PRICE_METHOD_INVALID');
    denied(
      alter(i, rulePath(2, 'markupFraction'), pair('2', '4')),
      'PRICE_METHOD_INVALID',
    );
    const m = structuredClone(i);
    m.priceRules[2] = newRule(2, margin(pair('1')));
    denied(m, 'PRICE_METHOD_INVALID');
    m.priceRules[2] = newRule(2, margin(pair('3', '2')));
    denied(m, 'PRICE_METHOD_INVALID');
    m.priceRules[2] = newRule(2, margin(pair('1', '0')));
    denied(m, 'PRICE_METHOD_INVALID');
    denied(alter(i, rulePath(0, 'amount'), '9'.repeat(65)), 'ARITHMETIC_LIMIT');
    denied(
      alter(i, rulePath(2, 'markupFraction'), pair('9'.repeat(4097), '1')),
      'ARITHMETIC_LIMIT',
    );
  });
  it('requires explicit globally unique discount versions/ref, per-target order, exact fixed allocations and compatible authority; never rounds a stage', () => {
    const i = buildSales(
      bundle(),
      [
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: fixedRule('10', 'BASE'),
        },
        {
          treatment: { kind: 'TAX_ADDED', rateFraction: pair('1', '5') },
          price: fixedRule('20', 'BASE'),
        },
        { treatment: noCharge, price: fixedRule('3', 'BASE_AND_TOTAL') },
      ],
      {
        stages: [
          percent(1, 1, [A, B], pair('1', '4')),
          fixedDiscount(2, 2, 'BASE', [
            { salesLineRef: A, amount: pair('1') },
            { salesLineRef: B, amount: pair('2') },
          ]),
          percent(3, 2, [D], pair('0')),
        ],
      },
    );
    check(i);
    assert(i.discounts.kind === 'CONFIRMED');
    const s = i.discounts.stages;
    for (const [path, value] of [
      [discountPath(1, 'ordinal'), 1],
      [discountPath(0, 'ordinal'), -1],
      [discountPath(0, 'fraction'), pair('5', '4')],
      [discountPath(1, 'discountRef'), s[0]!.discountRef],
      [discountPath(1, 'versionRef'), s[0]!.versionRef],
      [discountPath(1, 'currency'), 'SRC'],
      [discountPath(1, 'authoritySide'), 'TOTAL'],
      [discountPath(1, 'totalAmount'), pair('4')],
      [discountPath(1, 'allocations', 0, 'amount'), pair('99')],
      [discountPath(1, 'allocations', 0, 'salesLineRef'), id(99999)],
      [discountPath(1, 'targetSalesLineRefs'), [A, D]],
      [discountPath(1, 'targetSalesLineRefs'), [A, A]],
      [discountPath(1, 'allocations'), []],
      [['discounts', 'draftVersionRef'], id(99999)],
      [['discounts', 'profileVersionRef'], id(99999)],
      [['discounts', 'confirmedAt'], expiry],
    ] as const)
      denied(alter(i, path, value), 'DISCOUNT_INVALID');
    const exceed = structuredClone(i);
    exceed.discounts = confirmedDiscounts([
      fixedDiscount(20, 0, 'BASE', [{ salesLineRef: A, amount: pair('11') }]),
    ]);
    denied(exceed, 'DISCOUNT_INVALID');
    const incompatible = structuredClone(i);
    incompatible.discounts = confirmedDiscounts([
      fixedDiscount(21, 0, 'BASE', [
        { salesLineRef: A, amount: pair('1') },
        { salesLineRef: D, amount: pair('1') },
      ]),
    ]);
    denied(incompatible, 'DISCOUNT_INVALID');
    const count = structuredClone(i);
    count.discounts = confirmedDiscounts(
      Array.from({ length: 32 }, (_, n) => percent(100 + n, n, [A], pair('0'))),
    );
    const bound = check(count);
    assert.equal(
      bound.lines.find((x) => x.salesLineRef === A)?.pricing?.discountStages
        .length,
      32,
    );
    count.discounts = confirmedDiscounts(
      Array.from({ length: 33 }, (_, n) => percent(100 + n, n, [A], pair('0'))),
    );
    denied(count, 'ARITHMETIC_LIMIT');
  });
  it('blocks absent/duplicate/foreign line decisions, unknown-profile supplied facts, unknown coverage supplied sales and unknown extra fields', () => {
    const i = sample();
    denied(
      alter(i, ['lineDecisions'], i.lineDecisions.slice(1)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(i, ['lineDecisions'], [...i.lineDecisions, i.lineDecisions[0]]),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(i, ['lineDecisions', 0, 'salesLineRef'], id(99999)),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(
      alter(i, ['profile'], {
        ...unknown(9),
        profileVersionRef: refs.sellerFinancialProfileVersionRef,
      }),
      'SELLER_ARITHMETIC_PROFILE_INCOMPLETE',
    );
    denied(
      alter(i, ['composition', 'coverage'], {
        kind: 'UNKNOWN',
        scope,
        reason: 'Unknown synthetic coverage',
        evidenceRef: id(98991),
      }),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
    denied(alter(i, ['state'], 'READY'), 'INVALID_EXACT_INPUT');
    denied(
      alter(i, ['priceRules', 0, 'actualMargin'], '1'),
      'PRICE_METHOD_INVALID',
    );
    denied(
      alter(
        i,
        ['composition', 'coverage', 'salesLines', 0, 'saleQuantity'],
        '999',
      ),
      'SALES_LINE_COVERAGE_MISMATCH',
    );
  });
});
