/** Independent exact synthetic A03 arithmetic and assessment oracle. No real policy or actor authority. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterAll, describe, it } from 'vitest';
import {
  evaluateA03MarginControl,
  A03MarginError,
  type A03MarginInput,
  type A03MarginCheck,
  type A03MarginResult,
  type A03MarginDecision,
  type A03MarginSelection,
} from './margin-assessment.js';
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
  calculateA02SalesPricing,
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
const add = (a: F, b: F) => reduced(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const sub = (a: F, b: F) => reduced(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
const div = (a: F, b: F) => reduced(a[0] * b[1], a[1] * b[0]);
const mul = (a: F, b: F) => reduced(a[0] * b[0], a[1] * b[1]);
const sum = (values: F[]) => values.reduce(add, reduced(0n));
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
function selected(
  f: A03MarginInput,
): Extract<A03MarginSelection, { kind: 'SELECTED' }> {
  assert(f.policySelection.kind === 'SELECTED');
  return f.policySelection;
}
type Path = (string | number)[];
function change(input: unknown, path: Path, value: unknown): A03MarginInput {
  const obj = structuredClone(input) as Record<string, unknown>;
  let x = obj;
  for (const k of path.slice(0, -1)) {
    x = x[String(k)] as Record<string, unknown>;
    assert(x);
  }
  x[String(path.at(-1))] = value;
  return obj as unknown as A03MarginInput;
}
const tally = {
  cases: 0,
  checks: 0,
  pass: 0,
  below: 0,
  undefined: 0,
  denied: 0,
  conflict: 0,
  seeded: 0,
};
function run(f: A03MarginInput): A03MarginResult {
  tally.cases++;
  const input = plain(f);
  const r = evaluateA03MarginControl(f);
  assert.deepEqual(plain(f), input, 'pure input mutation');
  assert.equal(r.calculationVersionRef, f.calculationVersionRef);
  assert.equal(r.algorithmVersion, 'A03_MARGIN_CONTROL_RATIONAL_V1');
  assert.equal(r.assessment.assessedAt, f.assessedAt);
  assert.equal(Object.hasOwn(r, 'readyForQuote'), false);
  assert.equal(Object.hasOwn(r.assessment, 'readyForQuote'), false);
  return r;
}
function checkArithmetic(
  f: A03MarginInput,
  o: Opt,
  r = run(f),
): A03MarginResult {
  const sel = selected(f);
  const costA = q(o.costA ?? '289.2'),
    costB = q(o.costB ?? '10'),
    scale = o.scale ?? 2,
    mode = o.mode ?? 'HALF_UP';
  const rawA = o.target
    ? mul(div(costA, q(p('7', '10'))), q(p('9', '10')))
    : q(o.netA ?? '320');
  const aMinor = rounded(rawA, scale, mode),
    bMinor = rounded(q(o.netB ?? '20'), scale, mode),
    factor = 10n ** BigInt(scale);
  const aComponent = rounded(
    mul(reduced(aMinor, factor), q(o.component ?? p('1', '8'))),
    scale,
    mode,
  );
  const lines = new Map([
    [
      A,
      {
        cost: costA,
        net: reduced(aMinor, factor),
        baseMinor: aMinor,
        totalMinor: aMinor + aComponent,
      },
    ],
    [
      B,
      {
        cost: costB,
        net: reduced(bMinor, factor),
        baseMinor: bMinor,
        totalMinor: bMinor,
      },
    ],
  ]);
  assert.equal(r.salesResult.state, 'CALCULATED');
  for (const row of r.salesResult.lines) {
    const expected = lines.get(row.salesLineRef)!;
    assert(expected && row.pricing);
    assert.deepEqual(row.exactCost, out(expected.cost));
    assert.equal(row.pricing.money.baseMinor, String(expected.baseMinor));
    assert.equal(row.pricing.money.totalMinor, String(expected.totalMinor));
  }
  assert.equal(r.checks.length, sel.scopeSet.requiredScopes.length);
  for (const [i, rs] of sel.scopeSet.requiredScopes.entries()) {
    const c = r.checks[i]!,
      pol = sel.policies.find(
        (k) => k.scopeKind === rs.scopeKind && k.scopeRef === rs.scopeRef,
      )!,
      b = sel.bindings.find(
        (k) => k.scopeKind === rs.scopeKind && k.scopeRef === rs.scopeRef,
      )!,
      ref = f.checkRefs.find(
        (k) => k.scopeKind === rs.scopeKind && k.scopeRef === rs.scopeRef,
      )!;
    assert(c && pol && b && ref);
    const member = rs.salesLineRefs.map((k) => lines.get(k)!);
    const cost = sum(member.map((x) => x.cost)),
      net = sum(member.map((x) => x.net)),
      profit = sub(net, cost),
      margin = net[0] === 0n ? null : div(profit, net),
      markup = cost[0] === 0n ? null : div(profit, cost),
      t = q(pol.minimumMarginFraction);
    const state =
      margin === null
        ? 'UNDEFINED'
        : margin[0] * t[1] >= t[0] * margin[1]
          ? 'PASS'
          : 'BELOW_THRESHOLD';
    const expected: Omit<A03MarginCheck, 'checkDigest'> = {
      checkRef: ref.checkRef,
      calculationVersionRef: f.calculationVersionRef,
      algorithmVersion: 'A03_MARGIN_CONTROL_RATIONAL_V1',
      calculatedAt: f.calculatedAt,
      salesInputDigest: digest(f.sales),
      policySelectionDigest: digest(f.policySelection),
      scopeSetVersionRef: SET,
      scopeKind: rs.scopeKind,
      scopeRef: rs.scopeRef,
      salesLineRefs: rs.salesLineRefs,
      policyVersionRef: pol.policyVersionRef,
      bindingReceiptRef: b.receiptRef,
      currency: 'DST',
      costBasisPolicyVersionRef: basis,
      profileVersionRef: profile,
      moneyScale: scale,
      cost: out(cost),
      netRevenue: out(net),
      profit: out(profit),
      actualMargin: margin === null ? null : out(margin),
      actualMarkup: markup === null ? null : out(markup),
      minimumMarginFraction: pol.minimumMarginFraction,
      state,
    };
    assert.deepEqual(plain(c), { ...expected, checkDigest: digest(expected) });
    tally.checks++;
    if (state === 'PASS') tally.pass++;
    else if (state === 'BELOW_THRESHOLD') tally.below++;
    else tally.undefined++;
  }
  return r;
}
function d(
  c: A03MarginCheck,
  n = 0,
  outcome: 'APPROVE' | 'REJECT' = 'APPROVE',
  by = financier,
): A03MarginDecision {
  return {
    decisionRef: id(8000 + n),
    checkRef: c.checkRef,
    calculationVersionRef: c.calculationVersionRef,
    policyVersionRef: c.policyVersionRef,
    checkDigest: c.checkDigest,
    outcome,
    reason: 'Explicit separate fictional decision',
    decidedBy: by,
    decidedAt: DECIDED,
  };
}
function assess(
  f: A03MarginInput,
  decisions: A03MarginDecision[],
): A03MarginResult {
  return run({ ...f, decisions });
}
function issue(r: A03MarginResult, code: string, ref?: string) {
  assert(
    r.assessment.issues.some(
      (x) => x.code === code && (!ref || x.affectedRef === ref),
    ),
    `Missing ${code} ${ref ?? ''}`,
  );
}
function rejected(f: unknown, code?: string) {
  tally.denied++;
  assert.throws(
    () => evaluateA03MarginControl(f),
    (e) => e instanceof A03MarginError && (!code || e.code === code),
  );
}
function conflict(r: A03MarginResult, ref: string) {
  tally.conflict++;
  issue(r, 'MARGIN_DECISION_CONFLICT', ref);
  assert.equal(r.assessment.marginControlSatisfied, false);
}
afterAll(() =>
  console.log('A03_MARGIN_INDEPENDENT_ORACLE', JSON.stringify(tally)),
);

describe('A03 exact independent signed net margin and explicit scope controls', () => {
  it('W01: independently sealed line/section/whole scopes; gross is not revenue and passing whole does not cover failed line', () => {
    const f = fixture(),
      r = checkArithmetic(f, {});
    assert.deepEqual(r.checks[0]!.profit, p('154', '5'));
    assert.deepEqual(r.checks[0]!.actualMargin, p('77', '800'));
    assert.deepEqual(r.checks[4]!.actualMargin, p('3', '25'));
    assert.equal(r.salesResult.scope.money?.totalMinor, '38000');
    assert.deepEqual(
      r.checks.map((c) => c.state),
      ['BELOW_THRESHOLD', 'PASS', 'BELOW_THRESHOLD', 'PASS', 'PASS'],
    );
    assert.equal(r.assessment.state, 'NEEDS_MARGIN_DECISION');
    issue(r, 'MARGIN_EXCEPTION_REQUIRED', r.checks[0]!.checkRef);
    issue(r, 'MARGIN_EXCEPTION_REQUIRED', r.checks[2]!.checkRef);
    const alt = fixture({ oneSection: true }),
      ar = checkArithmetic(alt, { oneSection: true });
    assert.equal(ar.checks[2]!.state, 'PASS');
    assert.equal(ar.checks[3]!.state, 'PASS');
    assert.equal(ar.assessment.state, 'NEEDS_MARGIN_DECISION');
  });
  it('W02: TARGET_MARGIN method does not equal realized after-discount rounded net margin', () => {
    const o: Opt = {
      costA: '100',
      target: true,
      thresholds: [p('1', '4'), p('0'), p('1', '4'), p('0'), p('0')],
    };
    const r = checkArithmetic(fixture(o), o);
    assert.equal(r.salesResult.lines[0]!.pricing?.money.baseMinor, '12857');
    assert.equal(r.salesResult.lines[0]!.pricing?.money.totalMinor, '14464');
    assert.deepEqual(r.checks[0]!.profit, p('2857', '100'));
    assert.deepEqual(r.checks[0]!.actualMargin, p('2857', '12857'));
    assert.equal(r.checks[0]!.state, 'BELOW_THRESHOLD');
  });
  it('exact equality, immediately lower/higher threshold including 4096-digit rational (not floating point)', () => {
    const den = 10n ** 4095n;
    const justAbove = reduced(77n * (den / 800n) + 1n, den),
      justBelow = reduced(77n * (den / 800n) - 1n, den);
    assert.equal(String(justAbove[1]).length, 4096);
    const o: Opt = {
      thresholds: [
        p('77', '800'),
        p('1', '2'),
        out(justAbove),
        p('1', '2'),
        p('3', '25'),
      ],
    };
    const r = checkArithmetic(fixture(o), o);
    assert.deepEqual(
      r.checks.map((c) => c.state),
      ['PASS', 'PASS', 'BELOW_THRESHOLD', 'PASS', 'PASS'],
    );
    const lower = {
      ...o,
      thresholds: [
        out(justBelow),
        p('1', '2'),
        p('77', '800'),
        p('1', '2'),
        p('3', '25'),
      ],
    };
    const all = checkArithmetic(fixture(lower), lower);
    assert.equal(all.assessment.state, 'MARGIN_CONTROL_SATISFIED');
    assert(all.checks.every((c) => c.state === 'PASS'));
  });
  it('negative signed profit, zero revenue, zero cost and explicit known zero line retain undefined ratios', () => {
    const z: Opt = {
      costA: '10',
      netA: '0',
      costB: '0',
      netB: '0',
      thresholds: Array.from({ length: 5 }, () => p('0')),
    };
    const zr = checkArithmetic(fixture(z), z);
    assert.deepEqual(zr.checks[0]!.profit, p('-10'));
    assert.equal(zr.checks[0]!.actualMargin, null);
    assert.deepEqual(zr.checks[0]!.actualMarkup, p('-1'));
    assert.equal(zr.checks[1]!.actualMarkup, null);
    assert.equal(zr.checks[1]!.actualMargin, null);
    assert.equal(zr.assessment.state, 'MARGIN_UNDEFINED');
    const n: Opt = {
      costA: '10',
      netA: '3',
      costB: '0',
      netB: '4',
      thresholds: Array.from({ length: 5 }, () => p('0')),
    };
    const nr = checkArithmetic(fixture(n), n);
    assert.deepEqual(nr.checks[0]!.actualMargin, p('-7', '3'));
    assert.deepEqual(nr.checks[0]!.actualMarkup, p('-7', '10'));
    assert.equal(nr.checks[0]!.state, 'BELOW_THRESHOLD');
    assert.deepEqual(nr.checks[1]!.actualMargin, p('1'));
    assert.equal(nr.checks[1]!.actualMarkup, null);
    assert.equal(nr.checks[1]!.state, 'PASS');
  });
  it('authority-first rounded base at both tie modes, scales 0 and 64, rational C not rounded', () => {
    for (const scale of [0, 2, 64])
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        const n: Opt = {
          costA: p('1', '3'),
          netA:
            scale === 0
              ? '2.5'
              : scale === 2
                ? '0.025'
                : `0.${'0'.repeat(60)}15`,
          costB: '0',
          netB: '0.5',
          scale,
          mode,
          thresholds: Array.from({ length: 5 }, () => p('0')),
        };
        const r = checkArithmetic(fixture(n), n);
        assert.deepEqual(r.checks[0]!.cost, p('1', '3'));
        if (scale === 0)
          assert.equal(
            r.salesResult.lines[0]!.pricing?.money.baseMinor,
            mode === 'HALF_UP' ? '3' : '2',
          );
      }
  });
  it('4096-digit reduced realized ratio accepted, larger derived margin fails without clipping even when L arithmetic is complete', () => {
    const denominator = '1' + '0'.repeat(4095);
    const o: Opt = {
      costA: p('1', denominator),
      costB: '0',
      netA: '1',
      netB: '0',
      thresholds: Array.from({ length: 5 }, () => p('0')),
    };
    const r = checkArithmetic(fixture(o), o);
    assert.equal(r.checks[0]!.actualMargin?.denominator.length, 4096);
    assert.deepEqual(
      r.checks[0]!.actualMargin,
      p(String(BigInt(denominator) - 1n), denominator),
    );
    const overflow = fixture({ ...o, netA: '10' });
    assert.equal(calculateA02SalesPricing(overflow.sales).state, 'CALCULATED');
    rejected(overflow, 'ARITHMETIC_LIMIT');
  });
  it('explicit mandatory set can be narrower but missing or altered independently required checks cannot be inferred', () => {
    const f = fixture(),
      cfg = selected(f);
    const sel = {
      ...cfg,
      scopeSet: {
        ...cfg.scopeSet,
        requiredScopes: [cfg.scopeSet.requiredScopes[4]!],
      },
      policies: [cfg.policies[4]!],
      bindings: [cfg.bindings[4]!],
    };
    const only = {
      ...f,
      policySelection: sel,
      checkRefs: [f.checkRefs[4]!],
    } as A03MarginInput;
    assert.equal(run(only).assessment.state, 'MARGIN_CONTROL_SATISFIED');
    const paths: [Path, unknown][] = [
      [['policySelection', 'scopeSet', 'requiredScopes'], []],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 0, 'salesLineRefs'],
        [A, B],
      ],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 4, 'salesLineRefs'],
        [B, A],
      ],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 4, 'salesLineRefs'],
        [A, A],
      ],
      [['policySelection', 'scopeSet', 'requiredScopes', 4, 'scopeRef'], SA],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 2, 'scopeRef'],
        id(5405),
      ],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 0, 'scopeRef'],
        id(9999),
      ],
      [['policySelection', 'policies'], cfg.policies.slice(1)],
      [['policySelection', 'bindings'], cfg.bindings.slice(1)],
      [['checkRefs'], f.checkRefs.slice(1)],
      [
        ['policySelection', 'scopeSet', 'requiredScopes', 1],
        cfg.scopeSet.requiredScopes[0],
      ],
      [
        ['policySelection', 'policies', 1, 'policyVersionRef'],
        cfg.policies[0]!.policyVersionRef,
      ],
      [
        ['policySelection', 'bindings', 1, 'receiptRef'],
        cfg.bindings[0]!.receiptRef,
      ],
      [['checkRefs', 1, 'checkRef'], f.checkRefs[0]!.checkRef],
    ];
    for (const [path, value] of paths)
      rejected(change(f, path, value), 'MARGIN_POLICY_UNRESOLVED');
  });
  it('strict independent authority identity, evidence, chronology and canonical threshold type, no caller money/state', () => {
    const f = fixture();
    for (const key of [
      'scopeSetVersionRef',
      'technicalBasisRef',
      'sellerRef',
      'profileVersionRef',
      'costBasisPolicyVersionRef',
    ])
      rejected(
        change(f, ['policySelection', 'scopeSet', key], id(9999)),
        'MARGIN_POLICY_UNRESOLVED',
      );
    for (const key of ['policyVersionRef', 'draftVersionRef', 'evidenceRef'])
      rejected(
        change(f, ['policySelection', 'bindings', 0, key], id(9999)),
        'MARGIN_POLICY_UNRESOLVED',
      );
    for (const v of [
      p('-1', '10'),
      p('0', '2'),
      p('01', '2'),
      p('1', '0'),
      p('2', '4'),
      p('1', '1'),
      p('2', '1'),
    ])
      rejected(
        change(
          f,
          ['policySelection', 'policies', 0, 'minimumMarginFraction'],
          v,
        ),
        'MARGIN_POLICY_UNRESOLVED',
      );
    rejected(
      change(
        f,
        ['policySelection', 'policies', 0, 'minimumMarginFraction'],
        p('1', '1' + '0'.repeat(4096)),
      ),
      'ARITHMETIC_LIMIT',
    );
    rejected(
      change(f, ['policySelection', 'bindings', 0, 'confirmedAt'], START),
      'MARGIN_POLICY_UNRESOLVED',
    );
    rejected(
      change(f, ['policySelection', 'bindings', 0, 'confirmedAt'], DECIDED),
      'MARGIN_POLICY_UNRESOLVED',
    );
    rejected(
      change(f, ['policySelection', 'scopeSet', 'currency'], 'SRC'),
      'MARGIN_POLICY_UNRESOLVED',
    );
    rejected(
      change(
        f,
        ['sales', 'lineDecisions', 0, 'ruleChoice', 'selectedAt'],
        DECIDED,
      ),
      'RULE_CHOICE_REQUIRED',
    );
    rejected(
      change(
        f,
        ['sales', 'lineDecisions', 0, 'treatmentChoice', 'confirmedAt'],
        DECIDED,
      ),
      'TREATMENT_UNRESOLVED',
    );
    rejected(
      change(f, ['sales', 'discounts', 'confirmedAt'], DECIDED),
      'DISCOUNT_INVALID',
    );
    rejected({ ...f, netRevenue: p('999') }, 'INVALID_EXACT_INPUT');
    rejected({ ...f, assessedAt: START }, 'INVALID_EXACT_INPUT');
  });
  it('unknown policy and incomplete arithmetic do not produce check or phantom zero', () => {
    const f = fixture(),
      unknown = {
        ...f,
        policySelection: {
          kind: 'UNKNOWN' as const,
          reason: 'Explicit missing fictional policy',
          evidenceRef: id(9000),
        },
        checkRefs: [],
      };
    const u = run(unknown);
    assert.equal(u.assessment.state, 'MARGIN_POLICY_UNRESOLVED');
    assert.equal(u.checks.length, 0);
    issue(u, 'MARGIN_POLICY_UNRESOLVED', CALC);
    const i = run(fixture({ partial: true }));
    assert.equal(i.assessment.state, 'INCOMPLETE');
    assert.equal(i.checks.length, 0);
    assert.equal(i.salesResult.lines[0]!.exactCost, null);
    assert(i.salesResult.issues.length > 0);
    for (const j of i.salesResult.issues) issue(i, j.code, j.affectedRef);
    rejected(
      { ...unknown, checkRefs: f.checkRefs },
      'MARGIN_POLICY_UNRESOLVED',
    );
  });
  it('bare APPROVE cannot cover distinct required failing scope; exact separate approvals and REJECT semantics', () => {
    const f = fixture(),
      r = run(f),
      [a, , s] = r.checks;
    assert(a && s);
    const da = d(a, 0),
      ds = d(s, 1, 'APPROVE', manager);
    const one = assess(f, [da]);
    assert.equal(one.assessment.state, 'NEEDS_MARGIN_DECISION');
    issue(one, 'MARGIN_EXCEPTION_REQUIRED', s.checkRef);
    assert.deepEqual(one.assessment.applicableDecisionRefs, [da.decisionRef]);
    const approved = assess(f, [ds, da]);
    assert.equal(approved.assessment.state, 'MARGIN_CONTROL_SATISFIED');
    assert.deepEqual(approved.assessment.applicableDecisionRefs, [
      da.decisionRef,
      ds.decisionRef,
    ]);
    assert.deepEqual(plain(approved.checks), plain(r.checks));
    const rejectedDecision = d(s, 2, 'REJECT');
    const denied = assess(f, [da, rejectedDecision]);
    assert.equal(denied.assessment.state, 'NEEDS_MARGIN_DECISION');
    assert.deepEqual(denied.assessment.applicableDecisionRefs, [
      da.decisionRef,
      rejectedDecision.decisionRef,
    ]);
    issue(denied, 'MARGIN_EXCEPTION_REQUIRED', s.checkRef);
  });
  it('decision conflicts never prefer an apparent APPROVE, including replay duplicate, foreign check and illegal PASS/UNDEFINED', () => {
    const f = fixture(),
      r = run(f),
      a = r.checks[0]!,
      s = r.checks[2]!,
      good = d(a, 0),
      other = d(s, 1);
    const cases: A03MarginDecision[][] = [
      [good, good],
      [good, d(a, 2, 'REJECT')],
      [{ ...good, checkDigest: 'f'.repeat(64) }],
      [{ ...good, calculationVersionRef: id(9999) }],
      [{ ...good, policyVersionRef: id(9999) }],
      [{ ...good, decidedAt: ADOPT }],
      [{ ...good, decidedAt: END }],
    ];
    for (const bad of cases) {
      const z = assess(f, [...bad, other]);
      conflict(z, a.checkRef);
      assert.deepEqual(z.assessment.applicableDecisionRefs, [
        other.decisionRef,
      ]);
    }
    const duplicate = assess(f, [
      good,
      { ...other, decisionRef: good.decisionRef },
    ]);
    conflict(duplicate, a.checkRef);
    conflict(duplicate, s.checkRef);
    assert.deepEqual(duplicate.assessment.applicableDecisionRefs, []);
    const alien = assess(f, [{ ...good, checkRef: id(9999) }]);
    conflict(alien, id(9999));
    const pass = assess(f, [good, other, d(r.checks[1]!, 3)]);
    conflict(pass, r.checks[1]!.checkRef);
    assert.equal(pass.assessment.state, 'MARGIN_DECISION_CONFLICT');
    const z = fixture({ netA: '0' }),
      zr = run(z);
    const undef = assess(z, [d(zr.checks[0]!)]);
    conflict(undef, zr.checks[0]!.checkRef);
    assert.equal(undef.assessment.state, 'MARGIN_UNDEFINED');
  });
  it('exact cutoff microsecond and historical records retain original checks but applicability clears', () => {
    const f = fixture(),
      edge = '2024-06-01T10:05:00.000002Z',
      timed = change(f, ['policySelection', 'scopeSet', 'validUntil'], edge),
      r = run(timed),
      approve = [d(r.checks[0]!, 0), d(r.checks[2]!, 1)];
    assert.equal(
      assess(timed, approve).assessment.state,
      'MARGIN_CONTROL_SATISFIED',
    );
    const later = assess({ ...timed, assessedAt: edge }, approve);
    assert.equal(later.assessment.state, 'RECALCULATE_REQUIRED');
    assert.deepEqual(later.assessment.applicableDecisionRefs, []);
    assert.deepEqual(plain(later.checks), plain(r.checks));
    assert.deepEqual(plain(later.decisions), approve);
    issue(later, 'MARGIN_POLICY_UNRESOLVED', SET);
    const post = assess(
      { ...timed, assessedAt: '2024-06-01T10:05:00.000003Z' },
      [{ ...approve[0]!, decidedAt: edge }],
    );
    conflict(post, r.checks[0]!.checkRef);
    assert.equal(post.assessment.state, 'RECALCULATE_REQUIRED');
  });
  it('digest binds complete input, exact policy evidence, algorithm and calculation instant, not only money or IDs', () => {
    const f = fixture(),
      r = run(f),
      original = d(r.checks[0]!);
    const alterations: [Path, unknown][] = [
      [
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
          'offerRevisionRef',
        ],
        id(9001),
      ],
      [['sales', 'priceRules', 0, 'evidenceRef'], id(9002)],
      [
        ['policySelection', 'bindings', 0, 'reason'],
        'Different explicit fictional reason',
      ],
      [['calculatedAt'], '2024-06-01T10:03:00.000002Z'],
    ];
    for (const [path, v] of alterations) {
      const nf = change(f, path, v),
        nr = run(nf);
      assert.deepEqual(nr.checks[0]!.cost, r.checks[0]!.cost);
      assert.deepEqual(nr.checks[0]!.netRevenue, r.checks[0]!.netRevenue);
      assert.notEqual(nr.checks[0]!.checkDigest, r.checks[0]!.checkDigest);
      const x = assess(nf, [original]);
      conflict(x, r.checks[0]!.checkRef);
      assert.deepEqual(x.assessment.applicableDecisionRefs, []);
    }
    const newCalc = {
      ...f,
      calculationVersionRef: id(9100),
      checkRefs: f.checkRefs.map((v, i) => ({ ...v, checkRef: id(9200 + i) })),
    };
    const fresh = assess(newCalc, [original]);
    conflict(fresh, original.checkRef);
    assert(
      fresh.checks.every((v, i) => v.checkDigest !== r.checks[i]!.checkDigest),
    );
  });
  it('deterministic seeded signed fractional amounts, explicit zero service costs and non-averaged scope totals', () => {
    let seed = 0x4c18a2n;
    const next = () => {
      seed = (1103515245n * seed + 12345n) % 2147483648n;
      return seed;
    };
    for (let i = 0; i < 64; i++) {
      const o: Opt = {
        costA: p(String(1n + (next() % 97n)), String(1n + (next() % 29n))),
        costB: String(next() % 19n),
        netA: String(next() % 35n),
        netB: String(next() % 35n),
        scale: [0, 2, 6, 64][i % 4]!,
        mode: i % 2 === 0 ? 'HALF_UP' : 'HALF_EVEN',
        oneSection: i % 3 === 0,
      };
      o.costA = out(q(o.costA!));
      o.thresholds = Array.from({ length: o.oneSection ? 4 : 5 }, () =>
        out(reduced(next() % 11n, 11n)),
      );
      const r = checkArithmetic(fixture(o), o);
      const expected = r.checks.some((c) => c.state === 'UNDEFINED')
        ? 'MARGIN_UNDEFINED'
        : r.checks.some((c) => c.state === 'BELOW_THRESHOLD')
          ? 'NEEDS_MARGIN_DECISION'
          : 'MARGIN_CONTROL_SATISFIED';
      assert.equal(r.assessment.state, expected);
      tally.seeded++;
    }
  });
});
