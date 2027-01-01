/**
 * Approved R1-014B domain arithmetic, exercised only on synthetic inputs.
 * No live seller, source, permission, actual tax policy or quote readiness.
 */
export type ExactPair = Readonly<{ numerator: string; denominator: string }>;
type ExactInput = string | ExactPair;
type R = Readonly<{ n: bigint; d: bigint }>;
type Currency = Readonly<{ kind: 'SYNTHETIC_KNOWN'; code: string }>;
type Side = 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL';
type Mode = 'HALF_UP' | 'HALF_EVEN';
type Failure =
  | 'INVALID_EXACT_INPUT'
  | 'ARITHMETIC_LIMIT'
  | 'UNIT_BASIS_UNRESOLVED'
  | 'BILLING_QUANTITY_UNRESOLVED'
  | 'PURCHASE_BASIS_UNRESOLVED'
  | 'FX_REQUIRED'
  | 'CURRENCY_OR_BASIS_MISMATCH'
  | 'COST_OCCURRENCE_DUPLICATE'
  | 'COST_COVERAGE_INCOMPLETE'
  | 'ROUNDING_POLICY_UNRESOLVED'
  | 'TREATMENT_UNRESOLVED'
  | 'PRICE_METHOD_INVALID'
  | 'DISCOUNT_INVALID'
  | 'MARGIN_POLICY_UNRESOLVED';

export class SyntheticRationalCostingError extends Error {
  constructor(readonly code: Failure) {
    super(code);
    this.name = 'SyntheticRationalCostingError';
  }
}
const LIMIT = 4096;
const ZERO: R = { n: 0n, d: 1n };
const ONE: R = { n: 1n, d: 1n };
const DECIMAL = /^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;
const UINT = /^(?:0|[1-9][0-9]*)$/;
const POSINT = /^[1-9][0-9]*$/;

function fail(code: Failure): never {
  throw new SyntheticRationalCostingError(code);
}
function label(v: string, c: Failure): string {
  if (typeof v !== 'string' || !v.length || v.length > 256 || v !== v.trim())
    fail(c);
  return v;
}
function currency(v: Currency): string {
  if (
    !v ||
    v.kind !== 'SYNTHETIC_KNOWN' ||
    typeof v.code !== 'string' ||
    v.code.length !== 3 ||
    !/^[A-Z]{3}$/.test(v.code)
  )
    fail('CURRENCY_OR_BASIS_MISMATCH');
  return v.code;
}
function abs(n: bigint): bigint {
  return n < 0n ? -n : n;
}
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b !== 0n) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a;
}
function reduced(n: bigint, d: bigint): R {
  if (d <= 0n) fail('INVALID_EXACT_INPUT');
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (abs(n).toString().length > LIMIT || d.toString().length > LIMIT)
    fail('ARITHMETIC_LIMIT');
  return { n, d };
}
function decimal(s: string, c: Failure): R {
  if (
    typeof s !== 'string' ||
    s.length > 64 ||
    s !== s.trim() ||
    !DECIMAL.test(s)
  )
    fail(c);
  const [whole, fraction = ''] = s.split('.');
  return reduced(BigInt(`${whole}${fraction}`), 10n ** BigInt(fraction.length));
}
function exact(v: ExactInput, c: Failure): R {
  if (typeof v === 'string') return decimal(v, c);
  if (!v || typeof v !== 'object') fail(c);
  const { numerator: n, denominator: d } = v;
  if (
    typeof n !== 'string' ||
    typeof d !== 'string' ||
    n !== n.trim() ||
    d !== d.trim() ||
    !UINT.test(n) ||
    !POSINT.test(d)
  )
    fail(c);
  if (n.length > LIMIT || d.length > LIMIT) fail('ARITHMETIC_LIMIT');
  const numerator = BigInt(n),
    denominator = BigInt(d);
  if (gcd(numerator, denominator) !== 1n) fail(c);
  return { n: numerator, d: denominator };
}
function pos(v: R, c: Failure): R {
  if (v.n <= 0n) fail(c);
  return v;
}
function add(a: R, b: R): R {
  return reduced(a.n * b.d + b.n * a.d, a.d * b.d);
}
function sub(a: R, b: R): R {
  return reduced(a.n * b.d - b.n * a.d, a.d * b.d);
}
function mul(a: R, b: R): R {
  return reduced(a.n * b.n, a.d * b.d);
}
function div(a: R, b: R): R {
  if (b.n <= 0n) fail('INVALID_EXACT_INPUT');
  return reduced(a.n * b.d, a.d * b.n);
}
function cmp(a: R, b: R): bigint {
  return a.n * b.d - b.n * a.d;
}
function pair(v: R): ExactPair {
  return Object.freeze({
    numerator: v.n.toString(),
    denominator: v.d.toString(),
  });
}
function ceil(v: R): R {
  if (v.n < 0n) fail('INVALID_EXACT_INPUT');
  return reduced((v.n + v.d - 1n) / v.d, 1n);
}
function nearest(v: R, mode: Mode): bigint {
  if (v.n < 0n) fail('INVALID_EXACT_INPUT');
  const floor = v.n / v.d,
    rem = 2n * (v.n % v.d);
  return rem > v.d || (rem === v.d && (mode === 'HALF_UP' || floor % 2n === 1n))
    ? floor + 1n
    : floor;
}
function fixed(v: bigint, s: number): string {
  if (s === 0) return v.toString();
  const digits = v.toString().padStart(s + 1, '0');
  return `${digits.slice(0, -s)}.${digits.slice(-s)}`;
}

type Conversion =
  | Readonly<{
      kind: 'IDENTICAL';
      receiptRef: string;
      from: string;
      to: string;
    }>
  | Readonly<{
      kind: 'EXPLICIT';
      receiptRef: string;
      from: string;
      to: string;
      targetPerSource: ExactInput;
    }>
  | Readonly<{ kind: 'UNKNOWN' }>;
type Billing =
  | Readonly<{ kind: 'AS_CONVERTED'; receiptRef: string }>
  | Readonly<{
      kind: 'MINIMUM_AND_MULTIPLE';
      receiptRef: string;
      minimum: string;
      multiple: string;
    }>
  | Readonly<{ kind: 'UNKNOWN' }>;
type SourceBasis = 'NET_AMOUNT' | 'GROSS_AMOUNT' | 'EXPLICIT_NO_COMPONENT';
type Basis =
  | Readonly<{
      kind: 'WHOLE_QUOTED';
      receiptRef: string;
      policyRef: string;
      sourceBasis: SourceBasis;
    }>
  | Readonly<{
      kind: 'ADD_CONFIRMED_NONINCLUDED' | 'REMOVE_CONFIRMED_INCLUDED';
      receiptRef: string;
      policyRef: string;
      sourceBasis: SourceBasis;
      component: string;
      componentUnit: string;
      componentCurrency: string;
    }>
  | Readonly<{ kind: 'UNKNOWN' }>;
export type SyntheticProcurementInput = Readonly<{
  occurrenceRef: string;
  contributionRef: string;
  offerFixtureRef: string;
  quantity: string;
  requestedUnit: string;
  quotePrice: string;
  priceUnit: string;
  sourceCurrency: Currency;
  calculationCurrency: Currency;
  units: Conversion;
  billing: Billing;
  basis: Basis;
  fx: Conversion;
}>;
export type SyntheticCostContribution = Readonly<{
  contributionRef: string;
  kind: 'PROCUREMENT' | 'OTHER_EXPLICIT';
  economicContributionRef: string;
  exactCost: ExactInput;
  currency: Currency;
  basisPolicyRef: string;
}>;

function convert(receipt: Conversion, from: string, to: string, c: Failure): R {
  if (
    !receipt ||
    receipt.kind === 'UNKNOWN' ||
    receipt.from !== from ||
    receipt.to !== to
  )
    fail(c);
  label(receipt.receiptRef, c);
  if (receipt.kind === 'IDENTICAL') {
    if (from !== to || 'targetPerSource' in receipt) fail(c);
    return ONE;
  }
  if (receipt.kind !== 'EXPLICIT' || from === to) fail(c);
  return pos(exact(receipt.targetPerSource, c), c);
}
function bill(mode: Billing, required: R): R {
  if (!mode || mode.kind === 'UNKNOWN') fail('BILLING_QUANTITY_UNRESOLVED');
  label(mode.receiptRef, 'BILLING_QUANTITY_UNRESOLVED');
  if (mode.kind === 'AS_CONVERTED') {
    if ('minimum' in mode || 'multiple' in mode)
      fail('BILLING_QUANTITY_UNRESOLVED');
    return required;
  }
  if (mode.kind !== 'MINIMUM_AND_MULTIPLE') fail('BILLING_QUANTITY_UNRESOLVED');
  const min = decimal(mode.minimum, 'BILLING_QUANTITY_UNRESOLVED');
  const multiple = pos(
    decimal(mode.multiple, 'BILLING_QUANTITY_UNRESOLVED'),
    'BILLING_QUANTITY_UNRESOLVED',
  );
  return mul(
    ceil(div(cmp(required, min) >= 0n ? required : min, multiple)),
    multiple,
  );
}
function basisChoice(receipt: Basis, quoted: R, unit: string, cur: string) {
  const c = 'PURCHASE_BASIS_UNRESOLVED';
  if (!receipt || receipt.kind === 'UNKNOWN') fail(c);
  const policyRef = label(receipt.policyRef, c);
  label(receipt.receiptRef, c);
  if (
    receipt.sourceBasis !== 'NET_AMOUNT' &&
    receipt.sourceBasis !== 'GROSS_AMOUNT' &&
    receipt.sourceBasis !== 'EXPLICIT_NO_COMPONENT'
  )
    fail(c);
  if (receipt.kind === 'WHOLE_QUOTED') {
    if ('component' in receipt) fail(c);
    return { normalised: quoted, policyRef, component: null };
  }
  if (
    (receipt.kind !== 'ADD_CONFIRMED_NONINCLUDED' &&
      receipt.kind !== 'REMOVE_CONFIRMED_INCLUDED') ||
    receipt.componentUnit !== unit ||
    receipt.componentCurrency !== cur ||
    (receipt.kind === 'REMOVE_CONFIRMED_INCLUDED' &&
      receipt.sourceBasis !== 'GROSS_AMOUNT')
  )
    fail(c);
  const component = decimal(receipt.component, c);
  return {
    normalised: pos(
      receipt.kind === 'ADD_CONFIRMED_NONINCLUDED'
        ? add(quoted, component)
        : sub(quoted, component),
      c,
    ),
    policyRef,
    component,
  };
}

/** Receipt labels here are fixture identities, not actual supplier decisions. */
export function extendSyntheticRationalProcurement(
  input: SyntheticProcurementInput,
) {
  if (!input || typeof input !== 'object') fail('INVALID_EXACT_INPUT');
  const occurrenceRef = label(input.occurrenceRef, 'INVALID_EXACT_INPUT');
  const contributionRef = label(input.contributionRef, 'INVALID_EXACT_INPUT');
  const offerFixtureRef = label(input.offerFixtureRef, 'INVALID_EXACT_INPUT');
  const quantity = pos(
    decimal(input.quantity, 'UNIT_BASIS_UNRESOLVED'),
    'UNIT_BASIS_UNRESOLVED',
  );
  const quoted = pos(
    decimal(input.quotePrice, 'PURCHASE_BASIS_UNRESOLVED'),
    'PURCHASE_BASIS_UNRESOLVED',
  );
  const requestedUnit = label(input.requestedUnit, 'UNIT_BASIS_UNRESOLVED'),
    priceUnit = label(input.priceUnit, 'UNIT_BASIS_UNRESOLVED');
  const from = currency(input.sourceCurrency),
    to = currency(input.calculationCurrency);
  const unitRatio = convert(
    input.units,
    requestedUnit,
    priceUnit,
    'UNIT_BASIS_UNRESOLVED',
  );
  const required = mul(quantity, unitRatio),
    billed = bill(input.billing, required);
  const { normalised, policyRef, component } = basisChoice(
    input.basis,
    quoted,
    priceUnit,
    from,
  );
  const fxRatio = convert(input.fx, from, to, 'FX_REQUIRED');
  const sourceExtension = mul(billed, normalised),
    targetExtension = mul(sourceExtension, fxRatio);
  const contribution: SyntheticCostContribution = Object.freeze({
    contributionRef,
    kind: 'PROCUREMENT',
    economicContributionRef: occurrenceRef,
    exactCost: pair(targetExtension),
    currency: Object.freeze({ kind: 'SYNTHETIC_KNOWN', code: to }),
    basisPolicyRef: policyRef,
  });
  return Object.freeze({
    occurrenceRef,
    offerFixtureRef,
    originalQuantity: pair(quantity),
    requestedUnit,
    priceUnit,
    quotedUnitPrice: pair(quoted),
    sourceCurrency: from,
    calculationCurrency: to,
    unitRatio: pair(unitRatio),
    requiredPriceUnits: pair(required),
    billedPriceUnits: pair(billed),
    extraBilledUnits: pair(sub(billed, required)),
    normalisedUnitCost: pair(normalised),
    basisAdjustment: component === null ? null : pair(component),
    fxRatio: pair(fxRatio),
    sourceExtension: pair(sourceExtension),
    targetExtension: pair(targetExtension),
    contribution,
    unitReceiptRef:
      input.units.kind === 'UNKNOWN'
        ? fail('UNIT_BASIS_UNRESOLVED')
        : input.units.receiptRef,
    billingReceiptRef:
      input.billing.kind === 'UNKNOWN'
        ? fail('BILLING_QUANTITY_UNRESOLVED')
        : input.billing.receiptRef,
    basisReceiptRef:
      input.basis.kind === 'UNKNOWN'
        ? fail('PURCHASE_BASIS_UNRESOLVED')
        : input.basis.receiptRef,
    sourceBasis:
      input.basis.kind === 'UNKNOWN'
        ? fail('PURCHASE_BASIS_UNRESOLVED')
        : input.basis.sourceBasis,
    normalisation: input.basis.kind,
    fxReceiptRef:
      input.fx.kind === 'UNKNOWN' ? fail('FX_REQUIRED') : input.fx.receiptRef,
  });
}

type Treatment =
  | Readonly<{
      kind: 'SYNTHETIC_ADDED' | 'SYNTHETIC_INCLUDED';
      versionRef: string;
      rate: ExactInput;
    }>
  | Readonly<{
      kind: 'SYNTHETIC_NOT_CHARGED';
      versionRef: string;
      reason: string;
    }>
  | Readonly<{ kind: 'UNKNOWN' }>;
type Price =
  | Readonly<{
      kind: 'FIXED';
      versionRef: string;
      amount: string;
      amountMode: 'LINE_TOTAL' | 'PER_SALE_UNIT';
      priceUnit?: string;
      currency: Currency;
      authority: Side;
    }>
  | Readonly<{ kind: 'MARKUP'; versionRef: string; fraction: ExactInput }>
  | Readonly<{
      kind: 'TARGET_MARGIN';
      versionRef: string;
      fraction: ExactInput;
    }>
  | Readonly<{ kind: 'UNKNOWN' }>;
type Discount =
  | Readonly<{
      kind: 'PERCENT_ON_RUNNING_AUTHORITY';
      discountRef: string;
      ordinal: number;
      fraction: ExactInput;
    }>
  | Readonly<{
      kind: 'FIXED_ON_RUNNING_AUTHORITY';
      discountRef: string;
      ordinal: number;
      amount: ExactInput;
      currency: Currency;
      authority: Side;
    }>;
export type SyntheticLineInput = Readonly<{
  salesLineRef: string;
  saleQuantity: string;
  saleUnit: string;
  costs: readonly SyntheticCostContribution[];
  profile: Readonly<{
    versionRef: string;
    currency: Currency;
    basisPolicyRef: string;
    scale: number;
    roundingMode: Mode;
    treatment: Treatment;
  }>;
  price: Price;
  discounts: readonly Discount[];
  marginPolicy: Readonly<{ versionRef: string; minimum: ExactInput }>;
}>;

function sumCosts(
  rows: readonly SyntheticCostContribution[],
  cur: string,
  basisRef: string,
) {
  if (!Array.isArray(rows) || !rows.length) fail('COST_COVERAGE_INCOMPLETE');
  if (rows.length > 10000) fail('ARITHMETIC_LIMIT');
  const refs = new Set<string>(),
    economic = new Set<string>();
  let total = ZERO;
  const snapshots = Array.from(rows, (row) => {
    if (!row || typeof row !== 'object') fail('COST_COVERAGE_INCOMPLETE');
    const ref = label(row.contributionRef, 'COST_COVERAGE_INCOMPLETE');
    const contributor = label(
      row.economicContributionRef,
      'COST_COVERAGE_INCOMPLETE',
    );
    if (row.kind !== 'PROCUREMENT' && row.kind !== 'OTHER_EXPLICIT')
      fail('COST_COVERAGE_INCOMPLETE');
    const key = contributor;
    if (refs.has(ref) || economic.has(key)) fail('COST_OCCURRENCE_DUPLICATE');
    refs.add(ref);
    economic.add(key);
    if (currency(row.currency) !== cur || row.basisPolicyRef !== basisRef)
      fail('CURRENCY_OR_BASIS_MISMATCH');
    const value = exact(row.exactCost, 'COST_COVERAGE_INCOMPLETE');
    total = add(total, value);
    return Object.freeze({
      contributionRef: ref,
      kind: row.kind,
      economicContributionRef: contributor,
      exactCost: pair(value),
    });
  });
  return { total, snapshots: Object.freeze(snapshots) };
}
function treatmentChoice(t: Treatment) {
  if (!t || t.kind === 'UNKNOWN') fail('TREATMENT_UNRESOLVED');
  const versionRef = label(t.versionRef, 'TREATMENT_UNRESOLVED');
  if (t.kind === 'SYNTHETIC_NOT_CHARGED') {
    if ('rate' in t) fail('TREATMENT_UNRESOLVED');
    return {
      kind: t.kind,
      versionRef,
      authority: 'BASE_AND_TOTAL' as const,
      rate: null,
      reason: label(t.reason, 'TREATMENT_UNRESOLVED'),
    };
  }
  if (t.kind !== 'SYNTHETIC_ADDED' && t.kind !== 'SYNTHETIC_INCLUDED')
    fail('TREATMENT_UNRESOLVED');
  return {
    kind: t.kind,
    versionRef,
    authority:
      t.kind === 'SYNTHETIC_ADDED' ? ('BASE' as const) : ('TOTAL' as const),
    rate: exact(t.rate, 'TREATMENT_UNRESOLVED'),
    reason: null,
  };
}
function priceAmount(
  p: Price,
  cost: R,
  qty: R,
  unit: string,
  cur: string,
  authority: Side,
  rate: R | null,
) {
  if (!p || p.kind === 'UNKNOWN') fail('PRICE_METHOD_INVALID');
  const versionRef = label(p.versionRef, 'PRICE_METHOD_INVALID');
  if (p.kind === 'FIXED') {
    if (currency(p.currency) !== cur || p.authority !== authority)
      fail('PRICE_METHOD_INVALID');
    const amount = decimal(p.amount, 'PRICE_METHOD_INVALID');
    if (p.amountMode === 'LINE_TOTAL') {
      if ('priceUnit' in p) fail('PRICE_METHOD_INVALID');
      return { amount, versionRef, kind: p.kind };
    }
    if (p.amountMode !== 'PER_SALE_UNIT' || p.priceUnit !== unit)
      fail('PRICE_METHOD_INVALID');
    return { amount: mul(amount, qty), versionRef, kind: p.kind };
  }
  let net: R;
  if (p.kind === 'MARKUP')
    net = mul(cost, add(ONE, exact(p.fraction, 'PRICE_METHOD_INVALID')));
  else if (p.kind === 'TARGET_MARGIN') {
    const f = exact(p.fraction, 'PRICE_METHOD_INVALID');
    if (cmp(f, ONE) >= 0n || cost.n <= 0n) fail('PRICE_METHOD_INVALID');
    net = div(cost, sub(ONE, f));
  } else fail('PRICE_METHOD_INVALID');
  return {
    amount:
      authority === 'TOTAL' && rate !== null ? mul(net, add(ONE, rate)) : net,
    versionRef,
    kind: p.kind,
  };
}
function applyDiscounts(
  discounts: readonly Discount[],
  initial: R,
  cur: string,
  authority: Side,
) {
  if (!Array.isArray(discounts)) fail('DISCOUNT_INVALID');
  if (discounts.length > 32) fail('ARITHMETIC_LIMIT');
  const refs = new Set<string>(),
    ordinals = new Set<number>();
  for (const s of discounts) {
    if (!s || typeof s !== 'object') fail('DISCOUNT_INVALID');
    label(s.discountRef, 'DISCOUNT_INVALID');
    if (
      refs.has(s.discountRef) ||
      ordinals.has(s.ordinal) ||
      !Number.isSafeInteger(s.ordinal) ||
      s.ordinal < 0
    )
      fail('DISCOUNT_INVALID');
    refs.add(s.discountRef);
    ordinals.add(s.ordinal);
  }
  let current = initial;
  const stages = [...discounts]
    .sort((a, b) =>
      a.ordinal < b.ordinal ? -1 : a.ordinal > b.ordinal ? 1 : 0,
    )
    .map((stage) => {
      const before = current;
      let deduction: R;
      if (stage.kind === 'PERCENT_ON_RUNNING_AUTHORITY') {
        const f = exact(stage.fraction, 'DISCOUNT_INVALID');
        if (cmp(f, ONE) > 0n) fail('DISCOUNT_INVALID');
        deduction = mul(before, f);
      } else if (stage.kind === 'FIXED_ON_RUNNING_AUTHORITY') {
        if (currency(stage.currency) !== cur || stage.authority !== authority)
          fail('DISCOUNT_INVALID');
        deduction = exact(stage.amount, 'DISCOUNT_INVALID');
      } else fail('DISCOUNT_INVALID');
      if (cmp(deduction, before) > 0n) fail('DISCOUNT_INVALID');
      current = sub(before, deduction);
      return Object.freeze({
        discountRef: stage.discountRef,
        ordinal: stage.ordinal,
        kind: stage.kind,
        before: pair(before),
        deduction: pair(deduction),
        after: pair(current),
      });
    });
  return { amount: current, stages: Object.freeze(stages) };
}

/** This is one numeric line and one numeric threshold assessment, not readiness. */
export function calculateSyntheticRationalLine(input: SyntheticLineInput) {
  if (!input || typeof input !== 'object') fail('INVALID_EXACT_INPUT');
  const salesLineRef = label(input.salesLineRef, 'INVALID_EXACT_INPUT');
  const qty = pos(
    decimal(input.saleQuantity, 'PRICE_METHOD_INVALID'),
    'PRICE_METHOD_INVALID',
  );
  const unit = label(input.saleUnit, 'PRICE_METHOD_INVALID');
  const p = input.profile;
  if (!p || typeof p !== 'object') fail('ROUNDING_POLICY_UNRESOLVED');
  const profileVersionRef = label(p.versionRef, 'ROUNDING_POLICY_UNRESOLVED');
  const cur = currency(p.currency),
    basisRef = label(p.basisPolicyRef, 'CURRENCY_OR_BASIS_MISMATCH');
  const { scale, roundingMode: mode } = p;
  if (
    !Number.isInteger(scale) ||
    scale < 0 ||
    scale > 64 ||
    (mode !== 'HALF_UP' && mode !== 'HALF_EVEN')
  )
    fail('ROUNDING_POLICY_UNRESOLVED');
  const t = treatmentChoice(p.treatment);
  const costs = sumCosts(input.costs, cur, basisRef);
  const price = priceAmount(
    input.price,
    costs.total,
    qty,
    unit,
    cur,
    t.authority,
    t.rate,
  );
  const after = applyDiscounts(input.discounts, price.amount, cur, t.authority);
  const factor = 10n ** BigInt(scale);
  const u = nearest(mul(after.amount, { n: factor, d: 1n }), mode);
  let base = u,
    component = 0n,
    total = u;
  if (t.kind === 'SYNTHETIC_ADDED' && t.rate !== null) {
    component = nearest(mul({ n: base, d: 1n }, t.rate), mode);
    total = base + component;
  } else if (t.kind === 'SYNTHETIC_INCLUDED' && t.rate !== null) {
    component = nearest(
      mul({ n: total, d: 1n }, div(t.rate, add(ONE, t.rate))),
      mode,
    );
    base = total - component;
  }
  const policy = input.marginPolicy;
  if (!policy || typeof policy !== 'object') fail('MARGIN_POLICY_UNRESOLVED');
  const policyVersionRef = label(policy.versionRef, 'MARGIN_POLICY_UNRESOLVED');
  const threshold = exact(policy.minimum, 'MARGIN_POLICY_UNRESOLVED');
  if (cmp(threshold, ONE) >= 0n) fail('MARGIN_POLICY_UNRESOLVED');
  const revenue = reduced(base, factor),
    profit = sub(revenue, costs.total);
  const actualMarkup = costs.total.n === 0n ? null : div(profit, costs.total);
  const actualMargin = revenue.n === 0n ? null : div(profit, revenue);
  const state =
    actualMargin === null
      ? 'UNDEFINED'
      : cmp(actualMargin, threshold) >= 0n
        ? 'PASS'
        : 'BELOW_THRESHOLD';
  reduced(component, factor);
  reduced(total, factor);
  return Object.freeze({
    salesLineRef,
    profileVersionRef,
    currency: cur,
    basisPolicyRef: basisRef,
    scale,
    roundingMode: mode,
    saleQuantity: pair(qty),
    saleUnit: unit,
    costContributions: costs.snapshots,
    exactCost: pair(costs.total),
    priceVersionRef: price.versionRef,
    priceMethod: price.kind,
    preDiscountAuthority: pair(price.amount),
    discountStages: after.stages,
    finalAuthority: pair(after.amount),
    treatmentVersionRef: t.versionRef,
    treatment: t.kind,
    rateFraction: t.rate === null ? null : pair(t.rate),
    noChargeReason: t.reason,
    authority: t.authority,
    roundedAuthority: fixed(u, scale),
    base: fixed(base, scale),
    component: fixed(component, scale),
    total: fixed(total, scale),
    margin: Object.freeze({
      policyVersionRef,
      netRevenue: pair(revenue),
      profit: pair(profit),
      actualMarkup: actualMarkup === null ? null : pair(actualMarkup),
      actualMargin: actualMargin === null ? null : pair(actualMargin),
      threshold: pair(threshold),
      state,
    }),
  });
}
