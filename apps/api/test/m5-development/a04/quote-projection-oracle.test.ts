/** Independent A04-Q synthetic-only private projection, partition and immutable witness oracle. Prior fixture builder reuses own independent A03 data, not its evaluator for expected quote money. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterAll, describe, it } from 'vitest';
import {
  evaluateA03MarginControl,
  type A03MarginInput,
  type A03MarginDecision,
} from '../a03/margin-assessment.js';
import {
  evaluateA04QuoteDraft,
  evaluateA04QuoteApproval,
  A04QuoteError,
  type A04QuoteDraftInput,
  type A04QuoteApprovalInput,
  type A04DisplayRefs,
  type A04QuoteProjection,
} from './quote-projection.js';
import type {
  A02ProcurementInput,
  A02ChoiceReceipt,
} from '../a02/procurement.js';
import type {
  A02CommercialCoverageInput,
  A02SellableContribution,
  A02ExplicitCoverage,
} from '../a02/commercial-coverage.js';
import {
  type A02SalesPricingInput,
  type A02SalesPriceRule,
  type A02SalesTreatment,
  type A02SalesLineDecision,
  type A02SalesDiscountStage,
} from '../a02/sales-pricing.js';

type Pair = { numerator: string; denominator: string };
type F = readonly [bigint, bigint];
const p = (n: string, d = '1'): Pair => ({ numerator: n, denominator: d });
function reduced(n: bigint, d = 1n): F {
  assert(d > 0n);
  let a = n < 0n ? -n : n,
    b = d;
  while (b !== 0n) {
    const r = a % b;
    a = b;
    b = r;
  }
  return [n / a, d / a];
}
function q(v: Pair | string): F {
  if (typeof v !== 'string')
    return reduced(BigInt(v.numerator), BigInt(v.denominator));
  assert.match(v, /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/);
  const [integer, fraction = ''] = v.split('.');
  return reduced(BigInt(integer! + fraction), 10n ** BigInt(fraction.length));
}
const out = (v: F) => p(String(v[0]), String(v[1]));
const div = (a: F, b: F) => reduced(a[0] * b[1], a[1] * b[0]);
const mul = (a: F, b: F) => reduced(a[0] * b[0], a[1] * b[1]);
function rounded(v: F, scale: number, mode: 'HALF_EVEN' | 'HALF_UP'): bigint {
  assert(v[0] >= 0n);
  const product = v[0] * 10n ** BigInt(scale),
    whole = product / v[1],
    remainder = product % v[1];
  return (
    whole +
    (2n * remainder > v[1] ||
    (2n * remainder === v[1] && (mode === 'HALF_UP' || whole % 2n === 1n))
      ? 1n
      : 0n)
  );
}
// Independently canonicalize by constructing recursively sorted plain JSON records,
// then using the standard encoder (not the adapter's hash or digest helper).
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v !== null && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sorted(x)]),
    );
  return v;
}
const digest = (v: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(sorted(v)))
    .digest('hex');
const id = (n: number) =>
  `10000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const root = id(1),
  draft = id(2),
  tech = id(3),
  profile = id(4),
  basis = id(5),
  seller = id(6),
  tax = id(7),
  actor = id(8),
  manager = id(9),
  financier = id(10),
  proc = id(11),
  service = id(12),
  product = id(13),
  productVersion = id(14),
  purchase = id(15),
  binding = id(16),
  A = id(17),
  B = id(18),
  SA = id(19),
  SB = id(20),
  WHOLE = id(21),
  CALC = id(22),
  SET = id(23);
const START = '2024-06-01T10:00:00.000000Z',
  SOURCE = '2024-06-01T10:01:00.123456Z',
  ADOPT = '2024-06-01T10:02:00.654321Z',
  CALCULATED = '2024-06-01T10:03:00.000001Z',
  DECIDED = '2024-06-01T10:04:00.000001Z',
  ASSESSED = '2024-06-01T10:05:00.000001Z',
  END = '2030-07-01T00:00:00.000000Z';
const scope = {
  costingRef: root,
  draftVersionRef: draft,
  technicalBasisRef: tech,
  sellerFinancialProfileVersionRef: profile,
  costBasisPolicyVersionRef: basis,
  currency: 'DST' as const,
};
const validity = { validFrom: START, validUntil: END };
const evidence = (n: number) => ({
  receiptRef: id(1000 + n),
  evidenceRef: id(2000 + n),
  confirmedBy: actor,
  confirmedAt: SOURCE,
  reason: 'Explicit fictional evidence',
});
const link = (n: number) => ({
  costOccurrenceRef: id(3000 + n),
  costVersionRef: id(4000 + n),
});
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
type Opt = {
  costA?: string | Pair;
  costB?: string;
  netA?: string;
  netB?: string;
  scale?: number;
  mode?: 'HALF_UP' | 'HALF_EVEN';
  target?: boolean;
  component?: Pair;
  partial?: boolean;
  oneSection?: boolean;
  thresholds?: Pair[];
};
function composition(
  o: Opt,
): A02CommercialCoverageInput & { coverage: A02ExplicitCoverage } {
  const fractional = typeof o.costA === 'object';
  const ac = q(o.costA ?? '289.2'),
    bc = q(o.costB ?? '10');
  const receipt: A02ChoiceReceipt = {
    receiptRef: purchase,
    originalDraftVersionRef: draft,
    costingRef: root,
    technicalBasisRef: tech,
    occurrenceRef: proc,
    sellerFinancialProfileVersionRef: profile,
    costBasisPolicyVersionRef: basis,
    requestedQuantity: '1',
    requestedUnit: 'PCS',
    source: {
      offerRef: id(24),
      offerRevisionRef: id(25),
      supplierRef: id(26),
      supplierVersionRef: id(27),
      effectiveMatchRef: id(28),
      monetaryBasisRevisionRef: id(25),
      productRef: product,
      productVersionRef: productVersion,
      quotedAmount:
        typeof o.costA === 'string' ? o.costA : fractional ? '1' : '289.2',
      currency: fractional ? 'SRC' : 'DST',
      priceUnit: 'PCS',
      sourceObservedAt: START,
      recordedAt: SOURCE,
      expiresAt: END,
      cutoffAt: END,
    },
    unitConfirmation: {
      kind: 'IDENTICAL',
      receiptRef: id(31),
      evidenceRef: id(32),
      requestedUnit: 'PCS',
      priceUnit: 'PCS',
    },
    billingConfirmation: {
      kind: 'AS_CONVERTED',
      receiptRef: id(33),
      evidenceRef: id(34),
    },
    amountBasisConfirmation: {
      operation: 'WHOLE_QUOTED',
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      receiptRef: id(35),
      evidenceRef: id(36),
      costBasisPolicyVersionRef: basis,
    },
    fxConfirmation: fractional
      ? {
          kind: 'EXPLICIT_FX',
          receiptRef: id(37),
          evidenceRef: id(38),
          fromCurrency: 'SRC',
          toCurrency: 'DST',
          targetUnitsPerSourceUnit: o.costA as Pair,
          sourceRef: id(39),
          rateObservedAt: SOURCE,
          validity: {
            kind: 'EXPLICIT_UNTIL',
            policyVersionRef: id(40),
            validUntil: END,
          },
        }
      : {
          kind: 'IDENTICAL_CURRENCY',
          receiptRef: id(37),
          evidenceRef: id(38),
          fromCurrency: 'DST',
          toCurrency: 'DST',
        },
  };
  const pInput: A02ProcurementInput = {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    costingRef: root,
    draftVersionRef: draft,
    technicalBasisRef: tech,
    sellerFinancialProfileVersionRef: profile,
    costBasisPolicyVersionRef: basis,
    calculationCurrency: 'DST',
    occurrences: [
      {
        occurrenceRef: proc,
        ordinal: 1,
        productRef: product,
        productVersionRef: productVersion,
        quantity: '1',
        requestedUnit: 'PCS',
        bindingRef: binding,
        choice: o.partial
          ? { kind: 'UNKNOWN' }
          : { kind: 'A02_CHOICE', mode: 'NEW_CHOICE', receipt },
      },
    ],
  };
  const common = (n: number, ref: string) => ({
    ...link(n),
    basisPolicyVersionRef: basis,
    currency: 'DST' as const,
    coveredEconomicContributionRefs: [ref],
    basisOccurrenceRefs: [],
  });
  const entries = [
    { economic: proc, line: A, unit: 'PCS', kind: 'MATERIAL' as const },
    { economic: service, line: B, unit: 'SERVICE', kind: 'SERVICE' as const },
  ];
  const contributions: A02SellableContribution[] = entries.map((x, i) => ({
    sellableContributionRef: id(5000 + i),
    economicOccurrenceRef: x.economic,
    kind: x.kind,
    sourceOccurrenceRefs: [x.economic],
    exactQuantity: p('1'),
    confirmedUnit: x.unit,
    costOrigin: { kind: 'COST_OWNED', ...link(i + 1) },
    confirmedPortions: [
      {
        portionRef: id(5100 + i),
        contributionRef: id(5000 + i),
        startQuantity: p('0'),
        exactQuantity: p('1'),
        confirmedUnit: x.unit,
        treatment: 'DIRECT_PRICED',
        salesLineRef: x.line,
        coverageEvidenceRef: id(5200 + i),
        confirmedBy: actor,
        confirmedAt: SOURCE,
      },
    ],
  }));
  const allocations = [
    {
      ...link(1),
      allocationRef: id(5301),
      salesLineRef: A,
      amount: out(ac),
      currency: 'DST' as const,
      basisPolicyVersionRef: basis,
      evidenceRef: id(5401),
    },
    {
      ...link(2),
      allocationRef: id(5302),
      salesLineRef: B,
      amount: out(bc),
      currency: 'DST' as const,
      basisPolicyVersionRef: basis,
      evidenceRef: id(5402),
    },
  ];
  return {
    kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1',
    costing: {
      kind: 'A02_COST_ALLOCATION_ONLY_V1',
      procurement: pInput,
      basis: {
        ...scope,
        economicContributions: [
          {
            economicContributionRef: proc,
            kind: 'PROCUREMENT',
            sourceOccurrenceRefs: [proc],
          },
          {
            economicContributionRef: service,
            kind: 'SERVICE',
            sourceOccurrenceRefs: [service],
          },
        ],
        allocationRecipients: [
          { salesLineRef: A, kind: 'STANDARD' },
          { salesLineRef: B, kind: 'STANDARD' },
        ],
      },
      costInputs: [
        {
          ...common(1, proc),
          kind: 'PROCUREMENT',
          procurementOccurrenceRef: proc,
          procurementBindingRef: binding,
          procurementReceiptRef: o.partial ? null : purchase,
        },
        {
          ...common(2, service),
          kind: 'FIXED_SERVICE',
          confirmation: { ...scope, ...link(2), ...evidence(1) },
          priceBasis: 'LINE_TOTAL',
          amount: o.costB ?? '10',
          rateAuthority: { kind: 'MANUAL_CONFIRMED' },
        },
      ],
      allocations,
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
          c.confirmedPortions.map(({ startQuantity, ...portion }) => {
            void startQuantity;
            return portion;
          }),
        ),
      },
      salesLines: [
        {
          salesLineRef: A,
          sectionRef: SA,
          sourceOccurrenceRefs: [proc],
          saleQuantity: '1',
          saleUnit: 'PCS',
          kind: 'DIRECT',
        },
        {
          salesLineRef: B,
          sectionRef: o.oneSection ? SA : SB,
          sourceOccurrenceRefs: [service],
          saleQuantity: '1',
          saleUnit: 'SERVICE',
          kind: 'DIRECT',
        },
      ],
      sections: o.oneSection
        ? [{ sectionRef: SA, salesLineRefs: [A, B] }]
        : [
            { sectionRef: SA, salesLineRefs: [A] },
            { sectionRef: SB, salesLineRefs: [B] },
          ],
      quoteGroups: o.oneSection
        ? [{ quoteGroupRef: id(5403), sectionRefs: [SA] }]
        : [
            { quoteGroupRef: id(5403), sectionRefs: [SA] },
            { quoteGroupRef: id(5404), sectionRefs: [SB] },
          ],
      projections: [
        { projectionRef: id(5405), salesLineRefs: [A, B] },
        { projectionRef: id(5406), salesLineRefs: [A] },
      ],
    },
  };
}
function sales(o: Opt): A02SalesPricingInput {
  const c = composition(o),
    common = (n: number) => ({
      versionRef: id(6000 + n),
      sellerRef: seller,
      profileVersionRef: profile,
      evidenceRef: id(6100 + n),
      ...validity,
    });
  const treatmentRules: A02SalesTreatment[] = [
    {
      ...common(1),
      taxTreatmentPolicyVersionRef: tax,
      kind: 'TAX_ADDED',
      rateFraction: o.component ?? p('1', '8'),
    },
    {
      ...common(2),
      taxTreatmentPolicyVersionRef: tax,
      kind: 'EXPLICIT_NOT_CHARGED',
      reason: 'Fictional noncharged component',
    },
  ];
  const priceRules: A02SalesPriceRule[] = [
    o.target
      ? {
          ...common(3),
          eligibility: 'UNRESTRICTED',
          currency: 'DST',
          method: 'TARGET_MARGIN',
          targetMarginFraction: p('3', '10'),
        }
      : {
          ...common(3),
          eligibility: 'UNRESTRICTED',
          currency: 'DST',
          method: 'FIXED',
          amount: o.netA ?? '320',
          amountMode: 'LINE_TOTAL',
          authoritySide: 'BASE',
        },
    {
      ...common(4),
      eligibility: 'UNRESTRICTED',
      currency: 'DST',
      method: 'FIXED',
      amount: o.netB ?? '20',
      amountMode: 'LINE_TOTAL',
      authoritySide: 'BASE_AND_TOTAL',
    },
  ];
  const na = {
    kind: 'EXPLICIT_NOT_APPLICABLE' as const,
    reason: 'Fictional unrestricted rule',
    evidenceRef: id(6200),
  };
  const lineDecisions: A02SalesLineDecision[] = c.coverage.salesLines.map(
    (l, i) => {
      const candidates = priceRules.filter(
        (r) =>
          r.method !== 'FIXED' ||
          r.authoritySide === (i === 0 ? 'BASE' : 'BASE_AND_TOTAL'),
      );
      return {
        salesLineRef: l.salesLineRef,
        treatmentChoice: {
          kind: 'SELECTED',
          salesLineRef: l.salesLineRef,
          draftVersionRef: draft,
          treatmentRuleVersionRef: treatmentRules[i]!.versionRef,
          ...evidence(20 + i),
        },
        ruleChoice: {
          kind: 'SELECTED',
          choiceVersionRef: id(6300 + i),
          salesLineRef: l.salesLineRef,
          draftVersionRef: draft,
          candidateRuleVersionRefs: candidates.map((r) => r.versionRef),
          selectedRuleVersionRef: priceRules[i]!.versionRef,
          eligibilitySnapshot: {
            sellerRef: seller,
            profileVersionRef: profile,
            segment: na,
            category: na,
            brand: na,
            saleQuantity: l.saleQuantity,
            saleUnit: l.saleUnit,
            checkedPredicates: candidates.map((r) => ({
              ruleVersionRef: r.versionRef,
              segment: 'UNRESTRICTED',
              category: 'UNRESTRICTED',
              brand: 'UNRESTRICTED',
            })),
          },
          reason: 'Explicit fictional price version',
          selectedAt: ADOPT,
          selectedBy: manager,
        },
      };
    },
  );
  const stages: A02SalesDiscountStage[] = o.target
    ? [
        {
          discountRef: id(6401),
          versionRef: id(6402),
          ordinal: 1,
          targetSalesLineRefs: [A],
          evidenceRef: id(6403),
          method: 'PERCENT_ON_RUNNING_AUTHORITY',
          fraction: p('1', '10'),
        },
      ]
    : [];
  return {
    kind: 'A02_SALES_ARITHMETIC_ONLY_V1',
    composition: c,
    profile: {
      kind: 'CONFIRMED',
      sellerRef: seller,
      profileVersionRef: profile,
      calculationCurrency: 'DST',
      moneyScale: o.scale ?? 2,
      roundingMode: o.mode ?? 'HALF_UP',
      taxTreatmentPolicyVersionRef: tax,
      costBasisPolicyVersionRef: basis,
      configurationEvidenceRef: id(6500),
      ...validity,
    },
    treatmentRules,
    priceRules,
    lineDecisions,
    discounts: {
      kind: 'CONFIRMED',
      draftVersionRef: draft,
      profileVersionRef: profile,
      stages,
      ...evidence(30),
    },
  };
}
function fixture(o: Opt = {}): A03MarginInput {
  const s = sales(o),
    requiredScopes = [
      { scopeKind: 'LINE' as const, scopeRef: A, salesLineRefs: [A] },
      { scopeKind: 'LINE' as const, scopeRef: B, salesLineRefs: [B] },
      {
        scopeKind: 'SECTION' as const,
        scopeRef: SA,
        salesLineRefs: o.oneSection ? [A, B] : [A],
      },
      ...(o.oneSection
        ? []
        : [
            { scopeKind: 'SECTION' as const, scopeRef: SB, salesLineRefs: [B] },
          ]),
      { scopeKind: 'WHOLE' as const, scopeRef: WHOLE, salesLineRefs: [A, B] },
    ];
  const thresholds =
    o.thresholds ??
    (o.oneSection
      ? [p('1', '10'), p('0'), p('11', '100'), p('11', '100')]
      : [p('1', '10'), p('0'), p('1', '10'), p('0'), p('11', '100')]);
  return {
    kind: 'A03_MARGIN_CONTROL_ONLY_V1',
    calculationVersionRef: CALC,
    calculatedAt: CALCULATED,
    assessedAt: ASSESSED,
    sales: s,
    policySelection: {
      kind: 'SELECTED',
      scopeSet: {
        scopeSetVersionRef: SET,
        technicalBasisRef: tech,
        sellerRef: seller,
        profileVersionRef: profile,
        costBasisPolicyVersionRef: basis,
        currency: 'DST',
        evidenceRef: id(7000),
        confirmedBy: actor,
        confirmedAt: SOURCE,
        ...validity,
        requiredScopes,
      },
      policies: requiredScopes.map(({ scopeKind, scopeRef }, i) => ({
        scopeKind,
        scopeRef,
        policyVersionRef: id(7100 + i),
        scopeSetVersionRef: SET,
        minimumMarginFraction: thresholds[i]!,
        evidenceRef: id(7200 + i),
        confirmedBy: actor,
        confirmedAt: SOURCE,
        ...validity,
      })),
      bindings: requiredScopes.map(({ scopeKind, scopeRef }, i) => ({
        scopeKind,
        scopeRef,
        policyVersionRef: id(7100 + i),
        draftVersionRef: draft,
        receiptRef: id(7300 + i),
        evidenceRef: id(7200 + i),
        confirmedBy: manager,
        confirmedAt: ADOPT,
        reason: 'Explicit fictional selected margin policy',
      })),
    },
    checkRefs: o.partial
      ? []
      : requiredScopes.map(({ scopeKind, scopeRef }, i) => ({
          scopeKind,
          scopeRef,
          checkRef: id(7400 + i),
        })),
    decisions: [],
  };
}

type Presentation = A04QuoteDraftInput['intent']['presentation'];
type QOpt = Opt & {
  presentation?: Presentation;
  twoProc?: boolean;
  twoParts?: boolean;
};
const CAPTURE = '2024-06-01T10:06:00.000001Z',
  APPROVE = '2024-06-01T10:07:00.000001Z',
  EXPIRY = '2024-06-02T10:00:00.000001Z';
const QALG = 'A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const qp = (o: QOpt = {}): QOpt => ({
  costA: '100',
  costB: '10',
  netA: '320',
  netB: '20',
  ...o,
});
type MutableJson = Record<string, unknown>;
const obj = (x: unknown) => x as MutableJson;
function alter<T>(input: T, path: (string | number)[], value: unknown): T {
  const copy = structuredClone(input);
  let x = obj(copy);
  for (const k of path.slice(0, -1)) {
    x = obj(x[String(k)]);
    assert(x);
  }
  x[String(path.at(-1))] = value;
  return copy;
}
function replaceRefs<T>(input: T, refs: ReadonlyMap<string, string>): T {
  const f = (v: unknown): unknown =>
    typeof v === 'string'
      ? (refs.get(v) ?? v)
      : Array.isArray(v)
        ? v.map(f)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)]))
          : v;
  return f(input) as T;
}
// Distinct material occurrence, independently confirmed input and authority;
// preserve each root's own receipts and coverage rather than duplicate one.
function twoProcurement(mi: A03MarginInput, o: QOpt): A03MarginInput {
  const m = plain(mi),
    s = obj(m.sales),
    c = obj(s.composition),
    k = obj(c.costing),
    pr = obj(k.procurement),
    raw = pr.occurrences as MutableJson[],
    a = raw[0]!,
    ar = obj(obj(a.choice).receipt),
    source = obj(ar.source),
    newOcc = service,
    newProduct = id(9050),
    newVersion = id(9051),
    newBinding = id(9052),
    newReceipt = id(9053);
  assert(typeof o.costB === 'string' && q(o.costB)[0] > 0n);
  const other = {
    occurrenceRef: newOcc,
    ordinal: 2,
    productRef: newProduct,
    productVersionRef: newVersion,
    quantity: '1',
    requestedUnit: 'PCS',
    bindingRef: newBinding,
    choice: {
      kind: 'A02_CHOICE',
      mode: 'NEW_CHOICE',
      receipt: {
        ...ar,
        receiptRef: newReceipt,
        occurrenceRef: newOcc,
        source: {
          ...source,
          offerRef: id(9054),
          offerRevisionRef: id(9055),
          supplierRef: id(9056),
          supplierVersionRef: id(9057),
          effectiveMatchRef: id(9058),
          monetaryBasisRevisionRef: id(9055),
          productRef: newProduct,
          productVersionRef: newVersion,
          quotedAmount: o.costB,
          currency: 'DST',
        },
        unitConfirmation: { ...obj(ar.unitConfirmation), receiptRef: id(9060) },
        billingConfirmation: {
          ...obj(ar.billingConfirmation),
          receiptRef: id(9061),
        },
        amountBasisConfirmation: {
          ...obj(ar.amountBasisConfirmation),
          receiptRef: id(9062),
        },
        fxConfirmation: {
          kind: 'IDENTICAL_CURRENCY',
          receiptRef: id(9063),
          evidenceRef: id(9064),
          fromCurrency: 'DST',
          toCurrency: 'DST',
        },
      },
    },
  };
  raw.push(other);
  const econ = obj(k.basis).economicContributions as MutableJson[];
  econ[1]!.kind = 'PROCUREMENT';
  const costs = k.costInputs as MutableJson[],
    old = costs[1]!;
  costs[1] = {
    kind: 'PROCUREMENT',
    costOccurrenceRef: old.costOccurrenceRef,
    costVersionRef: old.costVersionRef,
    basisPolicyVersionRef: old.basisPolicyVersionRef,
    currency: old.currency,
    coveredEconomicContributionRefs: old.coveredEconomicContributionRefs,
    basisOccurrenceRefs: old.basisOccurrenceRefs,
    procurementOccurrenceRef: newOcc,
    procurementBindingRef: newBinding,
    procurementReceiptRef: newReceipt,
  };
  const cov = obj(c.coverage),
    contrib = (obj(cov.basis).contributions as MutableJson[])[1]!;
  contrib.kind = 'MATERIAL';
  contrib.confirmedUnit = 'PCS';
  (contrib.confirmedPortions as MutableJson[])[0]!.confirmedUnit = 'PCS';
  (
    obj(cov.commercialCoveragePlan).portions as MutableJson[]
  )[1]!.confirmedUnit = 'PCS';
  (cov.salesLines as MutableJson[])[1]!.saleUnit = 'PCS';
  obj(
    obj((s.lineDecisions as MutableJson[])[1]!.ruleChoice).eligibilitySnapshot,
  ).saleUnit = 'PCS';
  return m;
}
function positiveMargin(o: QOpt = {}) {
  const opts = qp(o);
  let mi = fixture(opts);
  if (opts.twoProc) mi = twoProcurement(mi, opts);
  return mi;
}
function approvedMargin(mi: A03MarginInput): A03MarginInput {
  const base = evaluateA03MarginControl(mi);
  const decisions: A03MarginDecision[] = base.checks
    .filter((c) => c.state === 'BELOW_THRESHOLD')
    .map((c, i) => ({
      decisionRef: id(9100 + i),
      checkRef: c.checkRef,
      calculationVersionRef: c.calculationVersionRef,
      policyVersionRef: c.policyVersionRef,
      checkDigest: c.checkDigest,
      outcome: 'APPROVE',
      reason: 'PRIVATE FINANCIAL DECISION FIXTURE',
      decidedBy: financier,
      decidedAt: DECIDED,
    }));
  assert(decisions.length > 0);
  return { ...mi, decisions };
}
function opaque(
  d: Pick<A04QuoteDraftInput, 'displayWitness' | 'intent'>,
  offset = 0,
): A04DisplayRefs {
  return {
    quoteRef: id(12000 + offset),
    parts: d.intent.parts.map((x, i) => ({
      partRef: x.partRef,
      displayRef: id(12100 + offset + i),
    })),
    sections: d.displayWitness.sections.map((x, i) => ({
      sectionRef: x.sectionRef,
      displayRef: id(12200 + offset + i),
    })),
    lines: d.displayWitness.lines.map((x, i) => ({
      salesLineRef: x.salesLineRef,
      displayRef: id(12300 + offset + i),
    })),
  };
}
function build(
  mi: A03MarginInput,
  opts: QOpt = {},
  offset = 0,
): A04QuoteDraftInput {
  const pp = mi.sales.profile;
  assert(pp.kind === 'CONFIRMED');
  const proc = mi.sales.composition.costing.procurement,
    cov = mi.sales.composition.coverage;
  assert(cov.kind === 'EXPLICIT');
  const mr = evaluateA03MarginControl(mi);
  const context = {
    inquiryRef: id(10000),
    costingRef: proc.costingRef,
    draftVersionRef: proc.draftVersionRef,
    calculationVersionRef: mi.calculationVersionRef,
    assessmentVersionRef: id(10001 + offset),
    costingGeneration: 3 + mi.decisions.length,
    technicalBasisRef: proc.technicalBasisRef,
    technicalBasisDigest: digest({ fictionalBasis: proc.technicalBasisRef }),
    compositionPlanVersionRef: id(10002 + offset),
    pricingPlanVersionRef: id(10003 + offset),
    salesInputDigest: digest(mi.sales),
    marginInputDigest: digest(mi),
    assessmentDigest: digest(mr.assessment),
  };
  const occurrenceKeys = proc.occurrences.map(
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
  const common = (n: number) => ({
    evidenceRef: id(10400 + n + offset),
    confirmedBy: actor,
    confirmedAt: SOURCE,
    ...validity,
  });
  const sellerProfile = {
    kind: 'TEST_ONLY_SELLER_QUOTE_PROFILE' as const,
    versionRef: id(10010 + offset),
    sellerRef: pp.sellerRef,
    profileVersionRef: pp.profileVersionRef,
    costBasisPolicyVersionRef: pp.costBasisPolicyVersionRef,
    currency: 'DST' as const,
    legalIdentityVersionRef: id(10011 + offset),
    bankDetailsVersionRef: id(10012 + offset),
    displayName: offset ? 'TEST_ONLY Seller Beta' : 'TEST_ONLY Seller Alpha',
    legalLabel: 'TEST_ONLY Fictional Legal Identity',
    bankLabel: 'TEST_ONLY Fictional Bank Label',
    componentLabel: 'TEST_ONLY Explicit Component',
    ...common(1),
  };
  const termsWitness = {
    kind: 'TEST_ONLY_TERMS' as const,
    versionRef: id(10013 + offset),
    sellerQuoteProfileVersionRef: sellerProfile.versionRef,
    publicTerms: offset ? 'TEST_ONLY Terms Beta' : 'TEST_ONLY Terms Alpha',
    ...common(2),
  };
  const displayWitness = {
    kind: 'TEST_ONLY_DISPLAY_BASIS' as const,
    versionRef: id(10014 + offset),
    sellerQuoteProfileVersionRef: sellerProfile.versionRef,
    technicalBasisRef: context.technicalBasisRef,
    compositionPlanVersionRef: context.compositionPlanVersionRef,
    compositionInputDigest: digest(mi.sales.composition),
    sections: cov.sections.map((s, i) => ({
      sectionRef: s.sectionRef,
      title: i === 0 ? 'TEST_ONLY Section Alpha' : 'TEST_ONLY Section Beta',
      evidenceRef: id(10020 + i + offset),
    })),
    lines: cov.salesLines.map((l, i) => ({
      salesLineRef: l.salesLineRef,
      sectionRef: l.sectionRef,
      title: i === 0 ? 'TEST_ONLY Detail Alpha' : 'TEST_ONLY Detail Beta',
      quantity: l.saleQuantity,
      confirmedUnit: l.saleUnit,
      displayUnitLabel: i === 0 ? 'TEST_ONLY Pieces' : 'TEST_ONLY Work Units',
      evidenceRef: id(10030 + i + offset),
    })),
    ...common(3),
  };
  const sections = cov.sections.map((x) => x.sectionRef),
    presentation = opts.presentation ?? 'LINE',
    parts =
      opts.twoParts === false || sections.length === 1
        ? [
            {
              partRef: id(10100 + offset),
              sectionRefs: [...sections].reverse(),
            },
          ]
        : [...sections].reverse().map((s, i) => ({
            partRef: id(10100 + i + offset),
            sectionRefs: [s],
          }));
  const intent = {
    managerRef: manager,
    capturedAt: CAPTURE,
    expiresAt: EXPIRY,
    presentation,
    detailSectionRefs: presentation === 'MIXED' ? [sections[0]!] : [],
    parts,
    selectedTermsVersionRef: termsWitness.versionRef,
    selectedTermsEvidenceRef: termsWitness.evidenceRef,
    reason: 'PRIVATE MANAGER REMARK FIXTURE',
  };
  const draft: A04QuoteDraftInput = {
    kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
    packageRef: id(10005),
    quoteDraftRef: id(10006 + offset),
    quoteDraftNo: 1,
    parentDraftRef: null,
    predecessorRevisionRef: null,
    context,
    marginInput: mi,
    technicalWitness: {
      kind: 'M5_TEST_OWNED_WHOLE_BASIS',
      witnessVersionRef: id(10007 + offset),
      inquiryRef: context.inquiryRef,
      technicalBasisRef: context.technicalBasisRef,
      technicalBasisDigest: context.technicalBasisDigest,
      occurrences: occurrenceKeys,
      membershipDigest: digest(occurrenceKeys),
      engineerRef: actor,
      evidenceRef: id(10008 + offset),
      confirmedAt: SOURCE,
      ...validity,
      reason: 'PRIVATE ENGINEER WITNESS FIXTURE',
    },
    sellerProfile,
    termsWitness,
    displayWitness,
    intent,
    displayRefs: opaque({ displayWitness, intent }, offset),
  };
  return draft;
}
function qDraft(o: QOpt = {}): A04QuoteDraftInput {
  return build(positiveMargin(o), o);
}
type Amount = {
  baseMinor: string;
  componentMinor: string;
  totalMinor: string;
  base: string;
  component: string;
  total: string;
};
function amount(b: bigint, t: bigint, scale: number): Amount {
  const fmt = (x: bigint) => {
    const s = String(x).padStart(scale + 1, '0');
    return scale === 0 ? s : s.slice(0, -scale) + '.' + s.slice(-scale);
  };
  return {
    baseMinor: String(b),
    componentMinor: String(t),
    totalMinor: String(b + t),
    base: fmt(b),
    component: fmt(t),
    total: fmt(b + t),
  };
}
function addAmounts(xs: readonly Amount[], scale: number) {
  return amount(
    xs.reduce((a, x) => a + BigInt(x.baseMinor), 0n),
    xs.reduce((a, x) => a + BigInt(x.componentMinor), 0n),
    scale,
  );
}
// Independent oracle: from the explicit fixture input (not predecessor output,
// and never from the projected data), derive actual rounded B,T,G once.
function goldenAmounts(o: QOpt = {}): Map<string, Amount> {
  const opts = qp(o),
    scale = opts.scale ?? 2,
    mode = opts.mode ?? 'HALF_UP',
    cost = q(opts.costA!),
    a = opts.target
      ? mul(div(cost, q(p('7', '10'))), q(p('9', '10')))
      : q(opts.netA!),
    b = q(opts.netB!),
    aMinor = rounded(a, scale, mode),
    bMinor = rounded(b, scale, mode),
    component = rounded(
      mul(
        reduced(aMinor, 10n ** BigInt(scale)),
        q(opts.component ?? p('1', '8')),
      ),
      scale,
      mode,
    );
  return new Map([
    [A, amount(aMinor, component, scale)],
    [B, amount(bMinor, 0n, scale)],
  ]);
}
function expectedProjection(
  d: A04QuoteDraftInput,
  opts: QOpt = {},
  r: number | null = null,
  displayRefs = d.displayRefs,
): A04QuoteProjection {
  const pp = d.marginInput.sales.profile;
  assert(pp.kind === 'CONFIRMED');
  const scale = pp.moneyScale,
    cov = d.marginInput.sales.composition.coverage;
  assert(cov.kind === 'EXPLICIT');
  const amounts = goldenAmounts(opts);
  const sections: A04QuoteProjection['sections'][number][] = cov.sections.map(
    (s) => {
      const title = d.displayWitness.sections.find(
        (v) => v.sectionRef === s.sectionRef,
      )!;
      const ref = displayRefs.sections.find(
        (v) => v.sectionRef === s.sectionRef,
      )!.displayRef;
      const total = addAmounts(
        s.salesLineRefs.map((key) => amounts.get(key)!),
        scale,
      );
      if (
        d.intent.presentation === 'LINE' ||
        d.intent.detailSectionRefs.includes(s.sectionRef)
      ) {
        return {
          ref,
          title: title.title,
          mode: 'DETAIL',
          money: total,
          lines: s.salesLineRefs.map((k) => {
            const a = d.displayWitness.lines.find((x) => x.salesLineRef === k)!,
              m = displayRefs.lines.find((x) => x.salesLineRef === k)!;
            return {
              ref: m.displayRef,
              title: a.title,
              quantity: a.quantity,
              unit: a.displayUnitLabel,
              money: amounts.get(k)!,
            };
          }),
        };
      }
      return { ref, title: title.title, mode: 'SUMMARY', money: total };
    },
  );
  const parts = d.intent.parts.map((p) => {
    const ref = displayRefs.parts.find(
        (v) => v.partRef === p.partRef,
      )!.displayRef,
      sectionRefs = p.sectionRefs.map(
        (s) => displayRefs.sections.find((x) => x.sectionRef === s)!.displayRef,
      );
    return {
      ref,
      sectionRefs,
      money: addAmounts(
        sectionRefs.map((id) => sections.find((s) => s.ref === id)!.money),
        scale,
      ),
    };
  });
  return {
    kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1',
    quoteRef: displayRefs.quoteRef,
    revisionNo: r,
    seller: {
      name: d.sellerProfile.displayName,
      legalLabel: d.sellerProfile.legalLabel,
      bankLabel: d.sellerProfile.bankLabel,
      componentLabel: d.sellerProfile.componentLabel,
    },
    expiresAt: d.intent.expiresAt,
    currency: 'DST',
    scale,
    presentation: d.intent.presentation,
    publicTerms: d.termsWitness.publicTerms,
    parts,
    sections,
    totals: addAmounts([...amounts.values()], scale),
  };
}
const counts = {
  drafts: 0,
  approvals: 0,
  sections: 0,
  lines: 0,
  parts: 0,
  summarySections: 0,
  denied: 0,
  seeded: 0,
};
function ids(v: unknown, arr = new Set<string>()): Set<string> {
  if (typeof v === 'string') {
    if (uuid.test(v)) arr.add(v);
  } else if (v !== null && typeof v === 'object')
    for (const x of Object.values(v)) ids(x, arr);
  return arr;
}
function displayIdSet(v: A04DisplayRefs): Set<string> {
  return new Set([
    v.quoteRef,
    ...v.parts.map((x) => x.displayRef),
    ...v.sections.map((x) => x.displayRef),
    ...v.lines.map((x) => x.displayRef),
  ]);
}
function verifySafe(
  d: A04QuoteDraftInput,
  projection: A04QuoteProjection,
  m: A04DisplayRefs,
  approval?: A04QuoteApprovalInput,
) {
  const serial = JSON.stringify(projection),
    allowed = displayIdSet(m),
    privateRefs = ids(d);
  if (approval) ids(approval, privateRefs);
  for (const id of allowed) privateRefs.delete(id);
  for (const ref of ids(projection)) assert(allowed.has(ref));
  for (const ref of privateRefs)
    assert(!serial.includes(ref), `Leaked private fixture ID ${ref}`);
  for (const forbidden of [
    'PRIVATE MANAGER REMARK',
    'PRIVATE ENGINEER WITNESS',
    'PRIVATE FINANCIAL DECISION',
    'costingRef',
    'calculationVersionRef',
    'assessmentVersionRef',
    'actualMargin',
    'actualMarkup',
    'purchase',
    'supplier',
    'technicalBasis',
    'checkDigest',
    'discountStages',
    'profileVersionRef',
    'confirmedBy',
    'confirmedAt',
    'sourceSnapshot',
    'readyForQuote',
    'token',
    'issueAt',
    'filename',
    'audit',
  ])
    assert(!serial.includes(forbidden));
  assert.equal(projection.kind, 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1');
  for (const s of projection.sections) {
    counts.sections++;
    if (s.mode === 'SUMMARY') {
      assert(!Object.hasOwn(s, 'lines'));
      counts.summarySections++;
    } else {
      counts.lines += s.lines.length;
      assert(s.lines.length > 0);
    }
  }
  counts.parts += projection.parts.length;
  const verifyMoney = (a: Amount) => {
    assert.equal(
      BigInt(a.baseMinor) + BigInt(a.componentMinor),
      BigInt(a.totalMinor),
    );
    assert.deepEqual(
      a,
      amount(BigInt(a.baseMinor), BigInt(a.componentMinor), projection.scale),
    );
  };
  for (const part of projection.parts) verifyMoney(part.money);
  for (const s of projection.sections) {
    verifyMoney(s.money);
    if (s.mode === 'DETAIL') for (const l of s.lines) verifyMoney(l.money);
  }
  assert.deepEqual(
    projection.totals,
    addAmounts(
      projection.parts.map((p) => p.money),
      projection.scale,
    ),
  );
  assert.deepEqual(
    projection.totals,
    addAmounts(
      projection.sections.map((s) => s.money),
      projection.scale,
    ),
  );
}
const witnessFields = {
  algorithmVersion: QALG,
  authority: 'M5_OWNED_SYNTHETIC_TEST_ONLY',
  fullDomainState: 'INCOMPLETE',
  liveBlockingIssues: [
    'TECHNICAL_BASIS_UNAVAILABLE',
    'SELLER_QUOTE_PROFILE_INCOMPLETE',
  ],
};
function expectDraft(d: A04QuoteDraftInput, o: QOpt = {}) {
  const before = plain(d),
    r = evaluateA04QuoteDraft(d);
  counts.drafts++;
  assert.deepEqual(plain(d), before);
  const projection = expectedProjection(d, o),
    projectionDigest = digest(projection);
  assert.deepEqual(plain(r), {
    kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
    ...witnessFields,
    projectionDigest,
    draftDigest: digest({ algorithmVersion: QALG, draft: d, projectionDigest }),
    projection,
  });
  verifySafe(d, r.projection, d.displayRefs);
  assert(
    Object.isFrozen(r) &&
      Object.isFrozen(r.projection) &&
      Object.isFrozen(r.projection.sections),
  );
  return r;
}
function approvalInput(
  d: A04QuoteDraftInput,
  expectedDraftDigest: string,
  o: { revision?: number; offset?: number; approvedAt?: string } = {},
): A04QuoteApprovalInput {
  return {
    kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
    draft: d,
    expectedDraftDigest,
    approvalRef: id(15000 + (o.offset ?? 0)),
    revisionNo: o.revision ?? 1,
    approvedBy: d.intent.managerRef,
    approvedAt: o.approvedAt ?? APPROVE,
    currentContext: plain(d.context),
    displayRefs: opaque(d, 1000 + (o.offset ?? 0)),
  };
}
function expectApproval(a: A04QuoteApprovalInput, o: QOpt = {}) {
  const before = plain(a),
    r = evaluateA04QuoteApproval(a);
  counts.approvals++;
  assert.deepEqual(plain(a), before);
  const projection = expectedProjection(
      a.draft,
      o,
      a.revisionNo,
      a.displayRefs,
    ),
    projectionDigest = digest(projection);
  assert.deepEqual(plain(r), {
    kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
    ...witnessFields,
    draftDigest: a.expectedDraftDigest,
    approvalDigest: digest({
      algorithmVersion: QALG,
      approval: a,
      projectionDigest,
    }),
    projectionDigest,
    projection,
  });
  verifySafe(a.draft, r.projection, a.displayRefs, a);
  for (const ref of displayIdSet(a.displayRefs))
    assert(!displayIdSet(a.draft.displayRefs).has(ref));
  return r;
}
function denied(d: unknown, code?: string) {
  counts.denied++;
  assert.throws(
    () => evaluateA04QuoteDraft(d),
    (e) => e instanceof A04QuoteError && (!code || e.code === code),
    code,
  );
}
function denyApproval(a: unknown, code?: string) {
  counts.denied++;
  assert.throws(
    () => evaluateA04QuoteApproval(a),
    (e) => e instanceof A04QuoteError && (!code || e.code === code),
    code,
  );
}
function alterMargin(
  d: A04QuoteDraftInput,
  path: (string | number)[],
  v: unknown,
  opts: QOpt = {},
): A04QuoteDraftInput {
  return build(alter(d.marginInput, path, v), opts);
}
const policyError = 'MARGIN_EXCEPTION_REQUIRED',
  coverageError = 'SALES_LINE_COVERAGE_MISMATCH',
  conflict = 'CALCULATION_CONFLICT',
  techError = 'TECHNICAL_BASIS_CHANGED',
  termsError = 'QUOTE_TERMS_UNRESOLVED',
  sellerError = 'SELLER_QUOTE_PROFILE_INCOMPLETE';
afterAll(() =>
  console.log('A04_QUOTE_INDEPENDENT_ORACLE', JSON.stringify(counts)),
);

describe('A04 private synthetic quote witness independent exact projection/allowlist', () => {
  it('LINE/SUMMARY/MIXED complete independent two-part partition; opaque refs and exact B/T/G', () => {
    for (const presentation of ['LINE', 'SUMMARY', 'MIXED'] as const) {
      const o: QOpt = { presentation, twoProc: true },
        d = qDraft(o),
        r = expectDraft(d, o);
      assert.equal(d.technicalWitness.occurrences.length, 2);
      assert.equal(r.projection.parts.length, 2);
      assert.equal(r.projection.totals.base, '340.00');
      assert.equal(r.projection.totals.component, '40.00');
      assert.equal(r.projection.totals.total, '380.00');
      assert.deepEqual(
        r.projection.parts.map((p) => p.money.total),
        ['20.00', '360.00'],
      );
      const a = approvalInput(d, r.draftDigest),
        ar = expectApproval(a, o);
      assert.deepEqual(ar.projection.totals, r.projection.totals);
      assert.equal(ar.projection.revisionNo, 1);
      if (presentation === 'SUMMARY')
        assert(ar.projection.sections.every((s) => !Object.hasOwn(s, 'lines')));
      if (presentation === 'MIXED')
        assert.deepEqual(
          ar.projection.sections.map((s) => s.mode),
          ['DETAIL', 'SUMMARY'],
        );
    }
  });
  it('actual post-discount target-method authority, scale 0 and 64 and explicit component tie without repricing', () => {
    const cases: QOpt[] = [
      { costA: '100', target: true, presentation: 'MIXED' },
      {
        costA: p('1', '3'),
        costB: '0',
        netA: '2.5',
        netB: '3.5',
        mode: 'HALF_EVEN',
        scale: 0,
        thresholds: Array.from({ length: 5 }, () => p('0')),
      },
      {
        costA: p('1', '3'),
        costB: '0',
        netA: '2.5',
        netB: '3.5',
        mode: 'HALF_UP',
        scale: 0,
        thresholds: Array.from({ length: 5 }, () => p('0')),
      },
      {
        costA: '100',
        costB: '0',
        netA: '9'.repeat(63),
        netB: '0.125',
        scale: 64,
      },
      {
        costA: '100',
        costB: '10',
        netA: '320',
        netB: '20',
        oneSection: true,
        presentation: 'LINE',
      },
    ];
    for (const o of cases) {
      const d = qDraft(o),
        r = expectDraft(d, o);
      expectApproval(approvalInput(d, r.draftDigest), o);
      if (o.target) {
        assert.equal(r.projection.sections[0]!.money.base, '128.57');
        assert.equal(r.projection.sections[0]!.money.component, '16.07');
        assert.equal(r.projection.sections[0]!.money.total, '144.64');
      }
      if (o.scale === 64)
        assert.equal(r.projection.totals.total.split('.')[1]?.length, 64);
      if (o.oneSection) {
        assert.equal(r.projection.sections.length, 1);
        assert.equal(r.projection.parts.length, 1);
        assert.equal(r.projection.sections[0]!.mode, 'DETAIL');
      }
    }
  });
  it('explicit valid separate APPROVE for every required failed margin allows only synthetic witness, REJECT and missing do not', () => {
    const o: QOpt = { costA: '289.2', costB: '10', netA: '320', netB: '20' };
    const raw = positiveMargin(o),
      incomplete = build(raw, o);
    denied(incomplete, policyError);
    const valid = approvedMargin(raw),
      d = build(valid, o),
      r = expectDraft(d, o);
    assert.equal(r.fullDomainState, 'INCOMPLETE');
    expectApproval(approvalInput(d, r.draftDigest), o);
    assert.equal(valid.decisions.length, 2);
    denied(
      build({ ...valid, decisions: valid.decisions.slice(0, 1) }, o),
      policyError,
    );
    denied(
      build(
        {
          ...valid,
          decisions: valid.decisions.map((x, i) =>
            i === 0 ? { ...x, outcome: 'REJECT' as const } : x,
          ),
        },
        o,
      ),
      policyError,
    );
    denied(
      build(
        { ...valid, decisions: [...valid.decisions, valid.decisions[0]!] },
        o,
      ),
      'MARGIN_DECISION_CONFLICT',
    );
  });
  it('unknown and partially calculated predecessor cannot produce fake projection or readiness', () => {
    const f = positiveMargin();
    const unknown = {
      ...f,
      policySelection: {
        kind: 'UNKNOWN' as const,
        reason: 'Explicit unknown fictional policy',
        evidenceRef: id(9900),
      },
      checkRefs: [],
    };
    denied(build(unknown), 'MARGIN_POLICY_UNRESOLVED');
    const partial = positiveMargin({ partial: true });
    denied(build(partial));
    const zero = positiveMargin({ netA: '0' });
    denied(build(zero), 'MARGIN_UNDEFINED');
    const missing = alter(f, ['sales', 'lineDecisions', 0, 'treatmentChoice'], {
      kind: 'UNKNOWN',
      reason: 'Explicit unknown fictional treatment',
      evidenceRef: id(9901),
    });
    const partialTreatment = {
      ...alter(missing, ['sales', 'lineDecisions', 0, 'ruleChoice'], {
        kind: 'UNKNOWN',
        reason: 'Explicit unknown fictional rule',
        evidenceRef: id(9902),
      }),
      checkRefs: [],
    };
    denied(build(partialTreatment));
    denied(
      { ...qDraft(), syntheticWitnessEligible: true },
      'INVALID_EXACT_INPUT',
    );
    denied({ ...qDraft(), projection: {} }, 'INVALID_EXACT_INPUT');
  });
  it('exact independent technical witness covers ordered complete current fixture occurrences, not run metadata or actor assignment alone', () => {
    const d = qDraft({ twoProc: true }),
      m = d.technicalWitness.occurrences;
    const cases: [(string | number)[], unknown, string?][] = [
      [
        ['technicalWitness', 'kind'],
        'SINGLE_EXTRACTION_RUN',
        'TECHNICAL_BASIS_UNAVAILABLE',
      ],
      [['technicalWitness', 'inquiryRef'], id(9900), techError],
      [['technicalWitness', 'technicalBasisRef'], id(9901), techError],
      [['technicalWitness', 'technicalBasisDigest'], '1'.repeat(64), techError],
      [['technicalWitness', 'engineerRef'], d.intent.managerRef, techError],
      [
        ['technicalWitness', 'confirmedAt'],
        APPROVE,
        'TECHNICAL_BASIS_UNAVAILABLE',
      ],
      [['technicalWitness', 'membershipDigest'], 'f'.repeat(64), techError],
      [
        ['technicalWitness', 'occurrences', 0, 'productVersionRef'],
        id(9902),
        techError,
      ],
      [['technicalWitness', 'occurrences', 0, 'quantity'], '2', techError],
      [
        ['technicalWitness', 'occurrences', 0, 'requestedUnit'],
        'PACK',
        techError,
      ],
    ];
    for (const [path, v, code] of cases) denied(alter(d, path, v), code);
    for (const occurrences of [
      m.slice(0, 1),
      [...m].reverse(),
      [m[0]!, m[0]!],
      [...m, { ...m[0]!, occurrenceRef: id(9903), ordinal: 3 }],
    ])
      denied({
        ...d,
        technicalWitness: {
          ...d.technicalWitness,
          occurrences,
          membershipDigest: digest(occurrences),
        },
      });
    denied(
      {
        ...d,
        technicalWitness: { ...d.technicalWitness, eligibleForQuote: true },
      },
      'TECHNICAL_BASIS_UNAVAILABLE',
    );
  });
  it('fictional commercial/legal/bank and terms explicit exact version evidence, closed safe labels', () => {
    const d = qDraft();
    const paths: [(string | number)[], unknown, string][] = [
      [['sellerProfile', 'sellerRef'], id(9900), 'SELLER_PROFILE_CHANGED'],
      [
        ['sellerProfile', 'profileVersionRef'],
        id(9901),
        'SELLER_PROFILE_CHANGED',
      ],
      [
        ['sellerProfile', 'costBasisPolicyVersionRef'],
        id(9902),
        'SELLER_PROFILE_CHANGED',
      ],
      [
        ['sellerProfile', 'legalIdentityVersionRef'],
        d.sellerProfile.bankDetailsVersionRef,
        sellerError,
      ],
      [['sellerProfile', 'currency'], 'SRC', sellerError],
      [
        ['sellerProfile', 'displayName'],
        'Unlabelled organization',
        sellerError,
      ],
      [['sellerProfile', 'bankLabel'], 'TEST_ONLY Bank 123', sellerError],
      [['sellerProfile', 'legalLabel'], 'TEST_ONLY Label\nNext', sellerError],
      [['sellerProfile', 'componentLabel'], 'TEST_ONLY <Tag>', sellerError],
      [
        ['termsWitness', 'publicTerms'],
        'TEST_ONLY contact@example.invalid',
        termsError,
      ],
      [['termsWitness', 'sellerQuoteProfileVersionRef'], id(9903), termsError],
      [['intent', 'selectedTermsVersionRef'], id(9904), termsError],
      [['intent', 'selectedTermsEvidenceRef'], id(9905), termsError],
      [['intent', 'expiresAt'], CAPTURE, termsError],
      [['termsWitness', 'confirmedAt'], APPROVE, termsError],
      [['sellerProfile', 'validUntil'], CAPTURE, sellerError],
    ];
    for (const [path, v, code] of paths) denied(alter(d, path, v), code);
    for (const v of [
      'TEST_ONLY A ',
      'TEST_ONLY -Alpha',
      'TEST_ONLY Alpha/Bravo',
      'TEST_ONLY Αlpha',
      'TEST_ONLY ' + 'A'.repeat(121),
    ])
      denied(
        alter(d, ['displayWitness', 'sections', 0, 'title'], v),
        coverageError,
      );
  });
  it('trusted display exact coverage, ordered membership, part partition and explicit presentation', () => {
    const d = qDraft(),
      sections = d.displayWitness.sections,
      lines = d.displayWitness.lines,
      parts = d.intent.parts;
    const paths: [(string | number)[], unknown][] = [
      [['displayWitness', 'compositionInputDigest'], '0'.repeat(64)],
      [['displayWitness', 'compositionPlanVersionRef'], id(9900)],
      [['displayWitness', 'technicalBasisRef'], id(9901)],
      [['displayWitness', 'sellerQuoteProfileVersionRef'], id(9902)],
      [['displayWitness', 'sections'], sections.slice(1)],
      [['displayWitness', 'sections'], [...sections].reverse()],
      [['displayWitness', 'lines'], lines.slice(1)],
      [['displayWitness', 'lines'], [...lines].reverse()],
      [['displayWitness', 'lines', 0, 'sectionRef'], lines[1]!.sectionRef],
      [['displayWitness', 'lines', 0, 'quantity'], '1.5'],
      [['displayWitness', 'lines', 0, 'confirmedUnit'], 'PACK'],
      [['displayWitness', 'lines', 0, 'displayUnitLabel'], 'TEST_ONLY SKU 1'],
      [['intent', 'parts'], parts.slice(1)],
      [
        ['intent', 'parts'],
        [
          {
            partRef: parts[0]!.partRef,
            sectionRefs: [
              sections[0]!.sectionRef,
              sections[0]!.sectionRef,
              sections[1]!.sectionRef,
            ],
          },
        ],
      ],
      [['intent', 'parts', 0, 'sectionRefs'], []],
      [['intent', 'parts', 0, 'sectionRefs'], [id(9903)]],
      [['intent', 'parts', 1, 'partRef'], parts[0]!.partRef],
      [['intent', 'presentation'], 'MIXED'],
      [['intent', 'detailSectionRefs'], [sections[0]!.sectionRef]],
    ];
    for (const [path, v] of paths) denied(alter(d, path, v), coverageError);
    const m = qDraft({ presentation: 'MIXED' });
    denied(
      alter(
        m,
        ['intent', 'detailSectionRefs'],
        sections.map((s) => s.sectionRef),
      ),
      coverageError,
    );
    denied(
      alter(m, ['intent', 'detailSectionRefs'], [id(9904)]),
      coverageError,
    );
    const summary = qDraft({ presentation: 'SUMMARY' });
    denied(
      alter(
        summary,
        ['intent', 'detailSectionRefs'],
        [sections[0]!.sectionRef],
      ),
      coverageError,
    );
  });
  it('opaque complete mapping no private references or reused draft display identity in approved projection', () => {
    const d = qDraft(),
      m = d.displayRefs;
    for (const [path, v] of [
      [['displayRefs', 'quoteRef'], d.context.costingRef],
      [
        ['displayRefs', 'lines', 0, 'displayRef'],
        d.marginInput.sales.composition.costing.procurement.occurrences[0]!
          .productRef,
      ],
      [['displayRefs', 'parts', 0, 'displayRef'], m.quoteRef],
      [['displayRefs', 'sections', 0, 'displayRef'], m.lines[0]!.displayRef],
      [['displayRefs', 'lines'], m.lines.slice(1)],
      [['displayRefs', 'parts'], m.parts.slice(1)],
      [['displayRefs', 'sections', 0, 'sectionRef'], id(9900)],
    ] as [(string | number)[], unknown][])
      denied(alter(d, path, v), coverageError);
    const r = expectDraft(d),
      a = approvalInput(d, r.draftDigest);
    denyApproval({ ...a, displayRefs: d.displayRefs }, coverageError);
    denyApproval(
      alter(a, ['displayRefs', 'quoteRef'], a.approvalRef),
      coverageError,
    );
    denyApproval(
      alter(
        a,
        ['displayRefs', 'lines', 0, 'displayRef'],
        d.displayRefs.sections[1]!.displayRef,
      ),
      coverageError,
    );
    expectApproval(a);
  });
  it('strict current input/assessment digest, exact same-manager approval, previous draft generation and revision identity', () => {
    const d = qDraft(),
      r = expectDraft(d),
      a = approvalInput(d, r.draftDigest);
    for (const key of [
      'costingRef',
      'draftVersionRef',
      'calculationVersionRef',
      'technicalBasisRef',
    ])
      denied(alter(d, ['context', key], id(9900)), conflict);
    for (const key of [
      'salesInputDigest',
      'marginInputDigest',
      'assessmentDigest',
    ])
      denied(alter(d, ['context', key], 'f'.repeat(64)), conflict);
    for (const key of [
      'costingRef',
      'draftVersionRef',
      'calculationVersionRef',
      'assessmentVersionRef',
      'technicalBasisRef',
      'compositionPlanVersionRef',
      'pricingPlanVersionRef',
    ])
      denyApproval(alter(a, ['currentContext', key], id(9901)), conflict);
    denyApproval(
      alter(a, ['currentContext', 'costingGeneration'], 4),
      conflict,
    );
    denyApproval({ ...a, expectedDraftDigest: 'f'.repeat(64) }, conflict);
    denyApproval({ ...a, approvedBy: financier }, conflict);
    denyApproval({ ...a, approvalRef: d.quoteDraftRef }, conflict);
    denyApproval({ ...a, revisionNo: 2 }, conflict);
    denyApproval(
      { ...a, approvedAt: CAPTURE.replace('000001', '000000') },
      termsError,
    );
    denied({ ...d, quoteDraftNo: 2 }, conflict);
    denied({ ...d, parentDraftRef: id(9902) }, conflict);
    denied({ ...d, predecessorRevisionRef: id(9903) }, conflict);
    denied({ ...d, quoteDraftRef: d.packageRef }, conflict);
    const changed = alter(
      d,
      ['marginInput', 'sales', 'priceRules', 0, 'evidenceRef'],
      id(9904),
    );
    denied(changed, conflict);
  });
  it('native-visible exact source cutoff at approval; original witness history remains immutable and no live authority inferred', () => {
    const orig = qDraft(),
      d = alter(
        orig.marginInput,
        [
          'sales',
          'composition',
          'costing',
          'procurement',
          'occurrences',
          0,
          'choice',
          'receipt',
          'source',
          'expiresAt',
        ],
        APPROVE,
      ); // cutoff must match explicit expiry
    const mi = alter(
        d,
        [
          'sales',
          'composition',
          'costing',
          'procurement',
          'occurrences',
          0,
          'choice',
          'receipt',
          'source',
          'cutoffAt',
        ],
        APPROVE,
      ),
      pinned = build(mi),
      r = expectDraft(pinned),
      before = approvalInput(pinned, r.draftDigest, {
        approvedAt: APPROVE.replace('000001', '000000'),
      });
    expectApproval(before);
    denyApproval({ ...before, approvedAt: APPROVE }, 'RECALCULATE_REQUIRED');
    for (const draft of [
      alter(orig, ['termsWitness', 'validUntil'], APPROVE),
      alter(orig, ['technicalWitness', 'validUntil'], APPROVE),
      alter(orig, ['sellerProfile', 'validUntil'], APPROVE),
      alter(orig, ['displayWitness', 'validUntil'], APPROVE),
    ]) {
      const old = expectDraft(draft),
        a = approvalInput(draft, old.draftDigest);
      denyApproval(a);
    }
    const policy = alterMargin(
        orig,
        ['policySelection', 'scopeSet', 'validUntil'],
        APPROVE,
      ),
      pr = expectDraft(policy);
    denyApproval(approvalInput(policy, pr.draftDigest), 'RECALCULATE_REQUIRED');
    const lp = alterMargin(orig, ['sales', 'profile', 'validUntil'], APPROVE),
      lr = expectDraft(lp);
    denyApproval(approvalInput(lp, lr.draftDigest), 'RECALCULATE_REQUIRED');
    const a = approvalInput(orig, expectDraft(orig).draftDigest, {
      approvedAt: EXPIRY,
    });
    denyApproval(a, termsError);
  });
  it('new seller uses distinct costing root, exact own immutable input and newly approved projection; old approved bytes unchanged', () => {
    const d = qDraft({ presentation: 'MIXED', twoProc: true }),
      r = expectDraft(d, { presentation: 'MIXED', twoProc: true }),
      a = approvalInput(d, r.draftDigest),
      old = expectApproval(a, { presentation: 'MIXED', twoProc: true }),
      snapshot = JSON.stringify(old);
    const opt: QOpt = {
      costA: '120',
      netA: '300',
      netB: '30',
      costB: '12',
      presentation: 'SUMMARY',
      twoProc: true,
    };
    const fresh = positiveMargin(opt),
      mi = replaceRefs(
        fresh,
        new Map([
          [root, id(17001)],
          [draft, id(17002)],
          [CALC, id(17003)],
          [profile, id(17004)],
          [basis, id(17005)],
          [seller, id(17006)],
          [SET, id(17007)],
          [purchase, id(17008)],
          [binding, id(17009)],
        ]),
      );
    const next = build(mi, opt, 5000),
      future = {
        ...next,
        packageRef: d.packageRef,
        quoteDraftNo: 2,
        parentDraftRef: d.quoteDraftRef,
        predecessorRevisionRef: a.approvalRef,
      };
    assert.equal(future.context.inquiryRef, d.context.inquiryRef);
    assert.equal(future.context.technicalBasisRef, d.context.technicalBasisRef);
    assert.notEqual(future.context.costingRef, d.context.costingRef);
    assert.notEqual(future.sellerProfile.sellerRef, d.sellerProfile.sellerRef);
    const nr = expectDraft(future, opt),
      na = approvalInput(future, nr.draftDigest, { revision: 2, offset: 5000 }),
      n = expectApproval(na, opt);
    assert.equal(n.projection.revisionNo, 2);
    assert.notEqual(n.projection.seller.name, old.projection.seller.name);
    assert.notDeepEqual(n.projection.totals, old.projection.totals);
    assert.notEqual(n.approvalDigest, old.approvalDigest);
    denyApproval({ ...a, currentContext: future.context }, conflict);
    assert.equal(JSON.stringify(old), snapshot);
    assert.deepEqual(plain(evaluateA04QuoteApproval(a)), plain(old));
  });
  it('detached result, immutable canonical digest, deterministic seeded ordinary exact parts and presentation values', () => {
    let seed = 0x1872b1n;
    const next = () => {
      seed = (1103515245n * seed + 12345n) % 2147483648n;
      return seed;
    };
    for (let i = 0; i < 64; i++) {
      const o: QOpt = {
        costA: p('1', String(2n + (next() % 19n))),
        costB: '0',
        netA: String(3n + (next() % 97n)),
        netB: String(2n + (next() % 49n)),
        scale: [0, 2, 6, 64][i % 4]!,
        mode: i % 2 === 0 ? 'HALF_UP' : 'HALF_EVEN',
        presentation: (['LINE', 'SUMMARY', 'MIXED'] as const)[i % 3]!,
        twoParts: i % 4 !== 0,
        thresholds: Array.from({ length: 5 }, () => p('0')),
      };
      const d = qDraft(o),
        r = expectDraft(d, o),
        a = approvalInput(d, r.draftDigest);
      expectApproval(a, o);
      counts.seeded++;
    }
    const d = qDraft(),
      r = expectDraft(d),
      snapshot = JSON.stringify(r);
    (d.sellerProfile as { displayName: string }).displayName =
      'TEST_ONLY Changed Fixture';
    assert.equal(JSON.stringify(r), snapshot);
    assert.notEqual(evaluateA04QuoteDraft(d).draftDigest, r.draftDigest);
    assert.throws(
      () => Object.assign(r.projection, { publicTerms: 'Changed' }),
      TypeError,
    );
  });
});
