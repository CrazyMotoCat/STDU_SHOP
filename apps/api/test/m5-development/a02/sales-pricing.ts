/**
 * A02-L LOCAL pure sales arithmetic (§§6.1–7.2, accepted draft.2).
 * Recompute exact C2 cost and sellable coverage; no supplied totals.
 * All profile, rule, eligibility and receipt facts are independently verified
 * synthetic input from the future authorized caller. This module cannot
 * authenticate a user, historical evidence, source currentness, seller or tax
 * applicability. The supported rule-candidate profile is explicitly
 * unrestricted; category/brand/segment-specific rules are not inferred.
 * No actual margin assessment/threshold/approval, legal/financial settings,
 * quote readiness, persistence, real M3/M4, commercial sale or production.
 */
import type { ExactPair } from '../../../src/pricing/synthetic-rational-costing.js';
import {
  calculateA02CommercialCoverage,
  A02CommercialCoverageError,
  type A02CommercialCoverageInput,
  type A02CommercialCoverageResult,
  type A02CoverageIssue,
} from './commercial-coverage.js';

export const A02_L_ALGORITHM = 'A02_SALES_ARITHMETIC_RATIONAL_V1' as const;
export const A02_L_MAX_LINES = 32;
export const A02_L_MAX_RULE_VERSIONS = 128;
export const A02_L_MAX_DISCOUNT_STAGES = 128;
export const A02_L_MAX_LINE_DISCOUNTS = 32;
export const A02_L_MAX_RATIO_DIGITS = 4096;
type Mode = 'HALF_UP' | 'HALF_EVEN';
type Side = 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL';
type Unknown = Readonly<{
  kind: 'UNKNOWN';
  reason: string;
  evidenceRef: string;
}>;
type Validity = Readonly<{ validFrom: string; validUntil: string | null }>;
type ActorEvidence = Readonly<{
  receiptRef: string;
  evidenceRef: string;
  confirmedBy: string;
  confirmedAt: string;
  reason: string;
}>;
export type A02SalesSellerProfile =
  | (Readonly<{
      kind: 'CONFIRMED';
      sellerRef: string;
      profileVersionRef: string;
      calculationCurrency: 'DST';
      moneyScale: number;
      roundingMode: Mode;
      taxTreatmentPolicyVersionRef: string;
      costBasisPolicyVersionRef: string;
      configurationEvidenceRef: string;
    }> &
      Validity)
  | (Unknown & Readonly<{ profileVersionRef: string }>);
type RuleScope = Readonly<{
  versionRef: string;
  sellerRef: string;
  profileVersionRef: string;
  evidenceRef: string;
}> &
  Validity;
export type A02SalesTreatment =
  | (RuleScope &
      Readonly<{
        taxTreatmentPolicyVersionRef: string;
        kind: 'TAX_ADDED' | 'TAX_INCLUDED';
        rateFraction: ExactPair;
      }>)
  | (RuleScope &
      Readonly<{
        taxTreatmentPolicyVersionRef: string;
        kind: 'EXPLICIT_NOT_CHARGED';
        reason: string;
      }>);
export type A02SalesPriceRule = RuleScope &
  Readonly<{ eligibility: 'UNRESTRICTED'; currency: 'DST' }> &
  (
    | Readonly<{
        method: 'FIXED';
        amount: string;
        amountMode: 'LINE_TOTAL';
        authoritySide: Side;
      }>
    | Readonly<{
        method: 'FIXED';
        amount: string;
        amountMode: 'PER_SALE_UNIT';
        priceUnit: string;
        authoritySide: Side;
      }>
    | Readonly<{ method: 'MARKUP'; markupFraction: ExactPair }>
    | Readonly<{ method: 'TARGET_MARGIN'; targetMarginFraction: ExactPair }>
  );
type NotApplicable = Readonly<{
  kind: 'EXPLICIT_NOT_APPLICABLE';
  reason: string;
  evidenceRef: string;
}>;
export type A02SalesRuleChoice =
  | Unknown
  | Readonly<{
      kind: 'SELECTED';
      choiceVersionRef: string;
      salesLineRef: string;
      draftVersionRef: string;
      candidateRuleVersionRefs: readonly string[];
      selectedRuleVersionRef: string;
      eligibilitySnapshot: Readonly<{
        sellerRef: string;
        profileVersionRef: string;
        segment: NotApplicable;
        category: NotApplicable;
        brand: NotApplicable;
        saleQuantity: string;
        saleUnit: string;
        checkedPredicates: readonly Readonly<{
          ruleVersionRef: string;
          segment: 'UNRESTRICTED';
          category: 'UNRESTRICTED';
          brand: 'UNRESTRICTED';
        }>[];
      }>;
      reason: string;
      selectedAt: string;
      selectedBy: string;
    }>;
export type A02SalesTreatmentChoice =
  | Unknown
  | (ActorEvidence &
      Readonly<{
        kind: 'SELECTED';
        salesLineRef: string;
        draftVersionRef: string;
        treatmentRuleVersionRef: string;
      }>);
export type A02SalesLineDecision = Readonly<{
  salesLineRef: string;
  treatmentChoice: A02SalesTreatmentChoice;
  ruleChoice: A02SalesRuleChoice;
}>;
type DiscountCommon = Readonly<{
  discountRef: string;
  versionRef: string;
  ordinal: number;
  targetSalesLineRefs: readonly string[];
  evidenceRef: string;
}>;
export type A02SalesDiscountStage =
  | (DiscountCommon &
      Readonly<{
        method: 'PERCENT_ON_RUNNING_AUTHORITY';
        fraction: ExactPair;
      }>)
  | (DiscountCommon &
      Readonly<{
        method: 'FIXED_ON_RUNNING_AUTHORITY';
        currency: 'DST';
        authoritySide: Side;
        totalAmount: ExactPair;
        allocations: readonly Readonly<{
          salesLineRef: string;
          amount: ExactPair;
        }>[];
      }>);
export type A02SalesDiscounts =
  | Unknown
  | (ActorEvidence &
      Readonly<{
        kind: 'CONFIRMED';
        draftVersionRef: string;
        profileVersionRef: string;
        stages: readonly A02SalesDiscountStage[];
      }>);
export type A02SalesPricingInput = Readonly<{
  kind: 'A02_SALES_ARITHMETIC_ONLY_V1';
  composition: A02CommercialCoverageInput;
  profile: A02SalesSellerProfile;
  treatmentRules: readonly A02SalesTreatment[];
  priceRules: readonly A02SalesPriceRule[];
  lineDecisions: readonly A02SalesLineDecision[];
  discounts: A02SalesDiscounts;
}>;
type Code =
  | A02CoverageIssue['code']
  | 'INVALID_EXACT_INPUT'
  | 'ARITHMETIC_LIMIT'
  | 'SELLER_ARITHMETIC_PROFILE_INCOMPLETE'
  | 'SELLER_PROFILE_CHANGED'
  | 'TREATMENT_UNRESOLVED'
  | 'ROUNDING_POLICY_UNRESOLVED'
  | 'RULE_CHOICE_REQUIRED'
  | 'PRICE_METHOD_INVALID'
  | 'DISCOUNT_INVALID'
  | 'COST_INPUT_UNRESOLVED'
  | 'SALES_LINE_COVERAGE_MISMATCH'
  | 'CURRENCY_OR_BASIS_MISMATCH';
export class A02SalesPricingError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A02SalesPricingError';
  }
}
export type A02SalesPricingIssue = Readonly<{
  code: Code;
  affectedRef: string;
}>;
export type A02SalesMoney = Readonly<{
  baseMinor: string;
  componentMinor: string;
  totalMinor: string;
  base: string;
  component: string;
  total: string;
}>;
export type A02SalesTreatmentBreakdown = A02SalesMoney &
  Readonly<{
    treatmentRuleVersionRef: string;
    treatment: A02SalesTreatment['kind'];
    rateFraction: ExactPair | null;
    noChargeReason: string | null;
    salesLineRefs: readonly string[];
  }>;
export type A02SalesDiscountTrace = Readonly<{
  discountRef: string;
  versionRef: string;
  ordinal: number;
  method: A02SalesDiscountStage['method'];
  evidenceRef: string;
  before: ExactPair;
  deduction: ExactPair;
  after: ExactPair;
}>;
export type A02SalesLinePricing = Readonly<{
  choiceVersionRef: string;
  selectedRuleVersionRef: string;
  priceMethod: A02SalesPriceRule['method'];
  treatmentChoiceReceiptRef: string;
  treatmentRuleVersionRef: string;
  treatment: A02SalesTreatment['kind'];
  rateFraction: ExactPair | null;
  noChargeReason: string | null;
  authoritySide: Side;
  preDiscountAuthority: ExactPair;
  discountStages: readonly A02SalesDiscountTrace[];
  finalAuthority: ExactPair;
  roundedAuthorityMinor: string;
  money: A02SalesMoney;
}>;
export type A02SalesLineResult = Readonly<{
  salesLineRef: string;
  sectionRef: string;
  saleQuantity: string;
  saleUnit: string;
  exactCost: ExactPair | null;
  state: 'CALCULATED' | 'INCOMPLETE';
  pricing: A02SalesLinePricing | null;
  issues: readonly A02SalesPricingIssue[];
}>;
type Aggregate = Readonly<{
  exactCost: ExactPair | null;
  money: A02SalesMoney | null;
  treatmentBreakdown: readonly A02SalesTreatmentBreakdown[] | null;
}>;
type View = Aggregate & Readonly<{ salesLineRefs: readonly string[] }>;
export type A02SalesPricingResult = Readonly<{
  kind: 'A02_SALES_ARITHMETIC_ONLY_V1';
  algorithmVersion: typeof A02_L_ALGORITHM;
  state: 'CALCULATED' | 'INCOMPLETE';
  compositionResult: A02CommercialCoverageResult;
  lines: readonly A02SalesLineResult[];
  sections: readonly (View & Readonly<{ sectionRef: string }>)[];
  quoteGroups: readonly (View & Readonly<{ quoteGroupRef: string }>)[];
  projections: readonly (View &
    Readonly<{ projectionRef: string; kind: 'NON_ADDITIVE' }>)[];
  scope: Aggregate &
    Readonly<{
      kind: 'SALES_ARITHMETIC_ONLY';
      currency: 'DST';
      profileVersionRef: string;
      costBasisPolicyVersionRef: string;
      moneyScale: number | null;
    }>;
  issues: readonly A02SalesPricingIssue[];
}>;

type Data = Record<string, unknown>;
type R = Readonly<{ n: bigint; d: bigint }>;
type ConfirmedProfile = Extract<A02SalesSellerProfile, { kind: 'CONFIRMED' }>;
type SelectedRule = Extract<A02SalesRuleChoice, { kind: 'SELECTED' }>;
type SelectedTreatment = Extract<A02SalesTreatmentChoice, { kind: 'SELECTED' }>;
const zero: R = { n: 0n, d: 1n },
  one: R = { n: 1n, d: 1n };
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const modes = ['HALF_UP', 'HALF_EVEN'] as const;
const sides = ['BASE', 'TOTAL', 'BASE_AND_TOTAL'] as const;
const fail = (code: Code = 'INVALID_EXACT_INPUT'): never => {
  throw new A02SalesPricingError(code);
};
function record(
  v: unknown,
  keys: readonly string[],
  code: Code = 'INVALID_EXACT_INPUT',
): Data {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Reflect.ownKeys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k))
  )
    return fail(code);
  return v as Data;
}
function tag(v: unknown, k: string): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  return (v as Data)[k];
}
function choose<const T extends readonly string[]>(
  v: unknown,
  choices: T,
  code: Code = 'INVALID_EXACT_INPUT',
): T[number] {
  if (typeof v !== 'string' || !choices.includes(v)) return fail(code);
  return v as T[number];
}
function ref(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (typeof v !== 'string' || v.length !== 36 || !uuid.test(v))
    return fail(code);
  return v;
}
function unit(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (
    typeof v !== 'string' ||
    v.trim() !== v ||
    !(
      (v.length === 36 && uuid.test(v)) ||
      (v.length <= 32 && /^[A-Z][A-Z0-9_]*$/.test(v))
    )
  )
    return fail(code);
  return v;
}
function reason(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (
    typeof v !== 'string' ||
    v.length > 320 ||
    v.trim() !== v ||
    Array.from(v).length < 1 ||
    Array.from(v).length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)
  )
    return fail(code);
  return v;
}
function stamp(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (
    typeof v !== 'string' ||
    v.length !== 27 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v) ||
    v.startsWith('0000-')
  )
    return fail(code);
  const millis = v.slice(0, 23) + 'Z';
  const d = new Date(millis);
  if (!Number.isFinite(d.getTime()) || d.toISOString() !== millis)
    return fail(code);
  return v;
}
function array<T>(
  v: unknown,
  max: number,
  parse: (x: unknown) => T,
  code: Code = 'INVALID_EXACT_INPUT',
  min = 0,
): readonly T[] {
  if (!Array.isArray(v) || v.length < min) return fail(code);
  if (v.length > max) return fail('ARITHMETIC_LIMIT');
  return Object.freeze(v.map(parse));
}
function index<T>(
  values: readonly T[],
  key: (v: T) => string,
  code: Code,
): Map<string, T> {
  const out = new Map<string, T>();
  for (const v of values) {
    const k = key(v);
    if (out.has(k)) return fail(code);
    out.set(k, v);
  }
  return out;
}
function refs(v: unknown, max: number, code: Code, min = 1): readonly string[] {
  const xs = array(v, max, (x) => ref(x, code), code, min);
  index(xs, (x) => x, code);
  return xs;
}
function sameSet(a: Iterable<string>, b: Iterable<string>): boolean {
  const x = new Set(a),
    y = new Set(b);
  return x.size === y.size && [...x].every((k) => y.has(k));
}
function gcd(a: bigint, b: bigint): bigint {
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}
function bounded(n: bigint, d: bigint): R {
  if (n < 0n || d <= 0n) return fail('INVALID_EXACT_INPUT');
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (
    n.toString().length > A02_L_MAX_RATIO_DIGITS ||
    d.toString().length > A02_L_MAX_RATIO_DIGITS
  )
    return fail('ARITHMETIC_LIMIT');
  return { n, d };
}
function pair(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): ExactPair {
  const x = record(v, ['numerator', 'denominator'], code),
    n = x.numerator,
    d = x.denominator;
  if (typeof n !== 'string' || typeof d !== 'string') return fail(code);
  if (n.length > A02_L_MAX_RATIO_DIGITS || d.length > A02_L_MAX_RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  if (
    n.trim() !== n ||
    d.trim() !== d ||
    !/^(0|[1-9][0-9]*)$/.test(n) ||
    !/^[1-9][0-9]*$/.test(d) ||
    gcd(BigInt(n), BigInt(d)) !== 1n
  )
    return fail(code);
  return Object.freeze({ numerator: n, denominator: d });
}
const ratio = (p: ExactPair): R => ({
  n: BigInt(p.numerator),
  d: BigInt(p.denominator),
});
const exact = (r: R): ExactPair =>
  Object.freeze({ numerator: r.n.toString(), denominator: r.d.toString() });
function decimal(v: unknown, code: Code, positive = false): string {
  if (typeof v !== 'string') return fail(code);
  if (v.length > 64) return fail('ARITHMETIC_LIMIT');
  if (
    v.trim() !== v ||
    !/^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(v) ||
    (positive && v === '0')
  )
    return fail(code);
  return v;
}
function decimalRatio(v: string): R {
  const [w, f = ''] = v.split('.');
  return bounded(BigInt(w! + f), 10n ** BigInt(f.length));
}
function add(a: R, b: R): R {
  const g = gcd(a.d, b.d);
  return bounded(a.n * (b.d / g) + b.n * (a.d / g), a.d * (b.d / g));
}
function sub(a: R, b: R): R {
  const g = gcd(a.d, b.d);
  return bounded(a.n * (b.d / g) - b.n * (a.d / g), a.d * (b.d / g));
}
function mul(a: R, b: R): R {
  return bounded(a.n * b.n, a.d * b.d);
}
function div(a: R, b: R): R {
  return bounded(a.n * b.d, a.d * b.n);
}
function cmp(a: R, b: R): bigint {
  return a.n * b.d - b.n * a.d;
}
function same(a: R, b: R): boolean {
  return a.n === b.n && a.d === b.d;
}
function fraction(
  v: unknown,
  code: Code,
  range: 'NONNEGATIVE' | 'AT_MOST_ONE' | 'BELOW_ONE',
): ExactPair {
  const x = pair(v, code),
    c = cmp(ratio(x), one);
  if ((range === 'AT_MOST_ONE' && c > 0n) || (range === 'BELOW_ONE' && c >= 0n))
    return fail(code);
  return x;
}
function valid(x: Data, code: Code): Validity {
  const validFrom = stamp(x.validFrom, code),
    validUntil = x.validUntil === null ? null : stamp(x.validUntil, code);
  if (validUntil !== null && validUntil <= validFrom) return fail(code);
  return { validFrom, validUntil };
}
function within(v: Validity, at: string): boolean {
  return at >= v.validFrom && (v.validUntil === null || at < v.validUntil);
}
function knownActor(x: Data, code: Code): ActorEvidence {
  return {
    receiptRef: ref(x.receiptRef, code),
    evidenceRef: ref(x.evidenceRef, code),
    confirmedBy: ref(x.confirmedBy, code),
    confirmedAt: stamp(x.confirmedAt, code),
    reason: reason(x.reason, code),
  };
}
const actorKeys = [
  'receiptRef',
  'evidenceRef',
  'confirmedBy',
  'confirmedAt',
  'reason',
] as const;
const scopeKeys = [
  'versionRef',
  'sellerRef',
  'profileVersionRef',
  'evidenceRef',
  'validFrom',
  'validUntil',
] as const;
function unknown(v: unknown, code: Code): Unknown {
  const x = record(v, ['kind', 'reason', 'evidenceRef'], code);
  if (x.kind !== 'UNKNOWN') return fail(code);
  return {
    kind: 'UNKNOWN',
    reason: reason(x.reason, code),
    evidenceRef: ref(x.evidenceRef, code),
  };
}
function profile(v: unknown): A02SalesSellerProfile {
  const code = 'SELLER_ARITHMETIC_PROFILE_INCOMPLETE' as const;
  const kind = choose(tag(v, 'kind'), ['CONFIRMED', 'UNKNOWN'] as const, code);
  if (kind === 'UNKNOWN') {
    const x = record(
      v,
      ['kind', 'reason', 'evidenceRef', 'profileVersionRef'],
      code,
    );
    return {
      kind,
      reason: reason(x.reason, code),
      evidenceRef: ref(x.evidenceRef, code),
      profileVersionRef: ref(x.profileVersionRef, code),
    };
  }
  const x = record(
    v,
    [
      'kind',
      'sellerRef',
      'profileVersionRef',
      'calculationCurrency',
      'moneyScale',
      'roundingMode',
      'taxTreatmentPolicyVersionRef',
      'costBasisPolicyVersionRef',
      'configurationEvidenceRef',
      'validFrom',
      'validUntil',
    ],
    code,
  );
  if (x.calculationCurrency !== 'DST')
    return fail('CURRENCY_OR_BASIS_MISMATCH');
  if (
    typeof x.moneyScale !== 'number' ||
    !Number.isInteger(x.moneyScale) ||
    x.moneyScale < 0 ||
    x.moneyScale > 64
  )
    return fail('ROUNDING_POLICY_UNRESOLVED');
  return {
    kind,
    sellerRef: ref(x.sellerRef, code),
    profileVersionRef: ref(x.profileVersionRef, code),
    calculationCurrency: 'DST',
    moneyScale: x.moneyScale,
    roundingMode: choose(x.roundingMode, modes, 'ROUNDING_POLICY_UNRESOLVED'),
    taxTreatmentPolicyVersionRef: ref(x.taxTreatmentPolicyVersionRef, code),
    costBasisPolicyVersionRef: ref(x.costBasisPolicyVersionRef, code),
    configurationEvidenceRef: ref(x.configurationEvidenceRef, code),
    ...valid(x, code),
  };
}
function ruleScope(x: Data, code: Code): RuleScope {
  return {
    versionRef: ref(x.versionRef, code),
    sellerRef: ref(x.sellerRef, code),
    profileVersionRef: ref(x.profileVersionRef, code),
    evidenceRef: ref(x.evidenceRef, code),
    ...valid(x, code),
  };
}
function treatment(v: unknown): A02SalesTreatment {
  const code = 'TREATMENT_UNRESOLVED' as const;
  const kind = choose(
    tag(v, 'kind'),
    ['TAX_ADDED', 'TAX_INCLUDED', 'EXPLICIT_NOT_CHARGED'] as const,
    code,
  );
  const x = record(
    v,
    [
      ...scopeKeys,
      'kind',
      'taxTreatmentPolicyVersionRef',
      kind === 'EXPLICIT_NOT_CHARGED' ? 'reason' : 'rateFraction',
    ],
    code,
  );
  const common = {
    ...ruleScope(x, code),
    taxTreatmentPolicyVersionRef: ref(x.taxTreatmentPolicyVersionRef, code),
  };
  if (kind === 'EXPLICIT_NOT_CHARGED')
    return { ...common, kind, reason: reason(x.reason, code) };
  return {
    ...common,
    kind,
    rateFraction: fraction(x.rateFraction, code, 'NONNEGATIVE'),
  };
}
function priceRule(v: unknown): A02SalesPriceRule {
  const code = 'PRICE_METHOD_INVALID' as const;
  const method = choose(
    tag(v, 'method'),
    ['FIXED', 'MARKUP', 'TARGET_MARGIN'] as const,
    code,
  );
  const keys = [...scopeKeys, 'eligibility', 'currency', 'method'];
  const mode =
    method === 'FIXED'
      ? choose(
          tag(v, 'amountMode'),
          ['LINE_TOTAL', 'PER_SALE_UNIT'] as const,
          code,
        )
      : null;
  const x = record(
    v,
    method === 'FIXED'
      ? [
          ...keys,
          'amount',
          'amountMode',
          'authoritySide',
          ...(mode === 'PER_SALE_UNIT' ? ['priceUnit'] : []),
        ]
      : [
          ...keys,
          method === 'MARKUP' ? 'markupFraction' : 'targetMarginFraction',
        ],
    code,
  );
  if (x.eligibility !== 'UNRESTRICTED' || x.currency !== 'DST')
    return fail(code);
  const common = {
    ...ruleScope(x, code),
    eligibility: 'UNRESTRICTED' as const,
    currency: 'DST' as const,
  };
  if (method === 'FIXED') {
    const fixed = {
      ...common,
      method,
      amount: decimal(x.amount, code),
      authoritySide: choose(x.authoritySide, sides, code),
    };
    return mode === 'PER_SALE_UNIT'
      ? { ...fixed, amountMode: mode, priceUnit: unit(x.priceUnit, code) }
      : { ...fixed, amountMode: 'LINE_TOTAL' };
  }
  return method === 'MARKUP'
    ? {
        ...common,
        method,
        markupFraction: fraction(x.markupFraction, code, 'NONNEGATIVE'),
      }
    : {
        ...common,
        method,
        targetMarginFraction: fraction(
          x.targetMarginFraction,
          code,
          'BELOW_ONE',
        ),
      };
}
function notApplicable(v: unknown): NotApplicable {
  const code = 'RULE_CHOICE_REQUIRED' as const,
    x = record(v, ['kind', 'reason', 'evidenceRef'], code);
  if (x.kind !== 'EXPLICIT_NOT_APPLICABLE') return fail(code);
  return {
    kind: 'EXPLICIT_NOT_APPLICABLE',
    reason: reason(x.reason, code),
    evidenceRef: ref(x.evidenceRef, code),
  };
}
function ruleChoice(v: unknown): A02SalesRuleChoice {
  const code = 'RULE_CHOICE_REQUIRED' as const;
  if (tag(v, 'kind') === 'UNKNOWN') return unknown(v, code);
  const x = record(
    v,
    [
      'kind',
      'choiceVersionRef',
      'salesLineRef',
      'draftVersionRef',
      'candidateRuleVersionRefs',
      'selectedRuleVersionRef',
      'eligibilitySnapshot',
      'reason',
      'selectedAt',
      'selectedBy',
    ],
    code,
  );
  if (x.kind !== 'SELECTED') return fail(code);
  const e = record(
    x.eligibilitySnapshot,
    [
      'sellerRef',
      'profileVersionRef',
      'segment',
      'category',
      'brand',
      'saleQuantity',
      'saleUnit',
      'checkedPredicates',
    ],
    code,
  );
  const candidateRuleVersionRefs = refs(
    x.candidateRuleVersionRefs,
    A02_L_MAX_RULE_VERSIONS,
    code,
  );
  const checkedPredicates = array(
    e.checkedPredicates,
    A02_L_MAX_RULE_VERSIONS,
    (y) => {
      const p = record(
        y,
        ['ruleVersionRef', 'segment', 'category', 'brand'],
        code,
      );
      if (
        p.segment !== 'UNRESTRICTED' ||
        p.category !== 'UNRESTRICTED' ||
        p.brand !== 'UNRESTRICTED'
      )
        return fail(code);
      return {
        ruleVersionRef: ref(p.ruleVersionRef, code),
        segment: 'UNRESTRICTED' as const,
        category: 'UNRESTRICTED' as const,
        brand: 'UNRESTRICTED' as const,
      };
    },
    code,
    1,
  );
  // One independently enumerated predicate witness per candidate, no aliases.
  if (
    candidateRuleVersionRefs.length !== checkedPredicates.length ||
    candidateRuleVersionRefs.some(
      (r, i) => r !== checkedPredicates[i]?.ruleVersionRef,
    )
  )
    return fail(code);
  const selectedRuleVersionRef = ref(x.selectedRuleVersionRef, code);
  if (!candidateRuleVersionRefs.includes(selectedRuleVersionRef))
    return fail(code);
  return {
    kind: 'SELECTED',
    choiceVersionRef: ref(x.choiceVersionRef, code),
    salesLineRef: ref(x.salesLineRef, code),
    draftVersionRef: ref(x.draftVersionRef, code),
    candidateRuleVersionRefs,
    selectedRuleVersionRef,
    eligibilitySnapshot: {
      sellerRef: ref(e.sellerRef, code),
      profileVersionRef: ref(e.profileVersionRef, code),
      segment: notApplicable(e.segment),
      category: notApplicable(e.category),
      brand: notApplicable(e.brand),
      saleQuantity: decimal(e.saleQuantity, code, true),
      saleUnit: unit(e.saleUnit, code),
      checkedPredicates,
    },
    reason: reason(x.reason, code),
    selectedAt: stamp(x.selectedAt, code),
    selectedBy: ref(x.selectedBy, code),
  };
}
function treatmentChoice(v: unknown): A02SalesTreatmentChoice {
  const code = 'TREATMENT_UNRESOLVED' as const;
  if (tag(v, 'kind') === 'UNKNOWN') return unknown(v, code);
  const x = record(
    v,
    [
      'kind',
      'salesLineRef',
      'draftVersionRef',
      'treatmentRuleVersionRef',
      ...actorKeys,
    ],
    code,
  );
  if (x.kind !== 'SELECTED') return fail(code);
  return {
    kind: 'SELECTED',
    salesLineRef: ref(x.salesLineRef, code),
    draftVersionRef: ref(x.draftVersionRef, code),
    treatmentRuleVersionRef: ref(x.treatmentRuleVersionRef, code),
    ...knownActor(x, code),
  };
}
function lineDecision(v: unknown): A02SalesLineDecision {
  const x = record(v, ['salesLineRef', 'treatmentChoice', 'ruleChoice']);
  return {
    salesLineRef: ref(x.salesLineRef),
    treatmentChoice: treatmentChoice(x.treatmentChoice),
    ruleChoice: ruleChoice(x.ruleChoice),
  };
}
function discountStage(v: unknown): A02SalesDiscountStage {
  const code = 'DISCOUNT_INVALID' as const,
    method = choose(
      tag(v, 'method'),
      ['PERCENT_ON_RUNNING_AUTHORITY', 'FIXED_ON_RUNNING_AUTHORITY'] as const,
      code,
    );
  const x = record(
    v,
    [
      'discountRef',
      'versionRef',
      'ordinal',
      'targetSalesLineRefs',
      'evidenceRef',
      'method',
      ...(method === 'PERCENT_ON_RUNNING_AUTHORITY'
        ? ['fraction']
        : ['currency', 'authoritySide', 'totalAmount', 'allocations']),
    ],
    code,
  );
  if (
    typeof x.ordinal !== 'number' ||
    !Number.isSafeInteger(x.ordinal) ||
    x.ordinal < 0
  )
    return fail(code);
  const common = {
    discountRef: ref(x.discountRef, code),
    versionRef: ref(x.versionRef, code),
    ordinal: x.ordinal,
    targetSalesLineRefs: refs(x.targetSalesLineRefs, A02_L_MAX_LINES, code),
    evidenceRef: ref(x.evidenceRef, code),
  };
  if (method === 'PERCENT_ON_RUNNING_AUTHORITY')
    return {
      ...common,
      method,
      fraction: fraction(x.fraction, code, 'AT_MOST_ONE'),
    };
  if (x.currency !== 'DST') return fail(code);
  const allocations = array(
    x.allocations,
    A02_L_MAX_LINES,
    (y) => {
      const a = record(y, ['salesLineRef', 'amount'], code);
      return {
        salesLineRef: ref(a.salesLineRef, code),
        amount: pair(a.amount, code),
      };
    },
    code,
    1,
  );
  const alloc = index(allocations, (a) => a.salesLineRef, code);
  if (!sameSet(alloc.keys(), common.targetSalesLineRefs)) return fail(code);
  const totalAmount = pair(x.totalAmount, code);
  // Preserve the supplied explicit allocation order. No proportional defaults.
  let sum = zero;
  for (const a of allocations) sum = add(sum, ratio(a.amount));
  if (!same(sum, ratio(totalAmount))) return fail(code);
  return {
    ...common,
    method,
    currency: 'DST',
    authoritySide: choose(x.authoritySide, sides, code),
    totalAmount,
    allocations,
  };
}
function discounts(v: unknown): A02SalesDiscounts {
  const code = 'DISCOUNT_INVALID' as const;
  if (tag(v, 'kind') === 'UNKNOWN') return unknown(v, code);
  const x = record(
    v,
    ['kind', 'draftVersionRef', 'profileVersionRef', 'stages', ...actorKeys],
    code,
  );
  if (x.kind !== 'CONFIRMED') return fail(code);
  const stages = array(
    x.stages,
    A02_L_MAX_DISCOUNT_STAGES,
    discountStage,
    code,
  );
  // This fixture represents each logical discount once with its whole target
  // set. A duplicated reference/immutable version is never another stage.
  index(stages, (s) => s.discountRef, code);
  index(stages, (s) => s.versionRef, code);
  return {
    kind: 'CONFIRMED',
    draftVersionRef: ref(x.draftVersionRef, code),
    profileVersionRef: ref(x.profileVersionRef, code),
    stages,
    ...knownActor(x, code),
  };
}

/** One detached bounded snapshot, including C2, before any authority check or
 * arithmetic. No getters, prototypes, sparse arrays, symbols, cyclic/unbounded
 * objects or binary-number monetary values are admitted. */
function detach(raw: unknown): unknown {
  let nodes = 0,
    chars = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++nodes > 65_536 || depth > 24) return fail('ARITHMETIC_LIMIT');
    if (typeof v === 'string') {
      chars += v.length;
      if (v.length > A02_L_MAX_RATIO_DIGITS || chars > 6_000_000)
        return fail('ARITHMETIC_LIMIT');
      return v;
    }
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isSafeInteger(v) || Object.is(v, -0)) return fail();
      return v;
    }
    if (!v || typeof v !== 'object') return fail();
    if (Array.isArray(v)) {
      if (v.length > 128) return fail('ARITHMETIC_LIMIT');
      if (
        Object.getPrototypeOf(v) !== Array.prototype ||
        Reflect.ownKeys(v).length !== v.length + 1
      )
        return fail();
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !('value' in d) || !d.enumerable) return fail();
        out.push(copy(d.value, depth + 1));
      }
      return Object.freeze(out);
    }
    const p = Object.getPrototypeOf(v);
    if (p !== Object.prototype && p !== null) return fail();
    const keys = Reflect.ownKeys(v);
    if (keys.length > 32) return fail('ARITHMETIC_LIMIT');
    const out = Object.create(null) as Data;
    for (const k of keys) {
      if (
        typeof k !== 'string' ||
        k.length > 64 ||
        k === '__proto__' ||
        k === 'constructor' ||
        k === 'prototype'
      )
        return fail();
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d || !('value' in d) || !d.enumerable) return fail();
      out[k] = copy(d.value, depth + 1);
    }
    return Object.freeze(out);
  }
  return copy(raw, 0);
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const x of Object.values(value)) freeze(x);
    Object.freeze(value);
  }
  return value;
}
const issue = (code: Code, affectedRef: string): A02SalesPricingIssue => ({
  code,
  affectedRef,
});
function authority(t: A02SalesTreatment): Side {
  return t.kind === 'TAX_ADDED'
    ? 'BASE'
    : t.kind === 'TAX_INCLUDED'
      ? 'TOTAL'
      : 'BASE_AND_TOTAL';
}
function rate(t: A02SalesTreatment): R | null {
  return t.kind === 'EXPLICIT_NOT_CHARGED' ? null : ratio(t.rateFraction);
}
function verifyScope(r: RuleScope, p: ConfirmedProfile, code: Code) {
  if (
    r.sellerRef !== p.sellerRef ||
    r.profileVersionRef !== p.profileVersionRef
  )
    return fail(code);
}
function verifyRuleChoice(
  c: SelectedRule,
  line: Readonly<{
    salesLineRef: string;
    saleQuantity: string;
    saleUnit: string;
  }>,
  draft: string,
  p: ConfirmedProfile,
  prices: ReadonlyMap<string, A02SalesPriceRule>,
  selectedTreatment: A02SalesTreatment | null,
): A02SalesPriceRule {
  const code = 'RULE_CHOICE_REQUIRED' as const,
    e = c.eligibilitySnapshot;
  if (
    c.salesLineRef !== line.salesLineRef ||
    c.draftVersionRef !== draft ||
    e.sellerRef !== p.sellerRef ||
    e.profileVersionRef !== p.profileVersionRef ||
    e.saleQuantity !== line.saleQuantity ||
    e.saleUnit !== line.saleUnit ||
    !within(p, c.selectedAt)
  )
    return fail(code);
  const x = prices.get(c.selectedRuleVersionRef);
  if (!x || !within(x, c.selectedAt)) return fail(code);
  const compatible = (r: A02SalesPriceRule) =>
    r.method !== 'FIXED' ||
    ((r.amountMode === 'LINE_TOTAL' || r.priceUnit === line.saleUnit) &&
      (selectedTreatment === null ||
        r.authoritySide === authority(selectedTreatment)));
  // All admitted catalogued versions are expressly unrestricted, but
  // validity alone is NOT applicability: a fixed per-unit rule must match
  // the exact confirmed selling unit and, with an explicit treatment, the
  // exact authority side. An unknown treatment leaves only possible sides;
  // the line remains INCOMPLETE (never priced) until the side is resolved.
  // The actual seller rule catalog/currentness remains external authority.
  if (!compatible(x)) return fail('PRICE_METHOD_INVALID');
  const available = [...prices.values()]
    .filter((r) => within(r, c.selectedAt) && compatible(r))
    .map((r) => r.versionRef);
  if (!sameSet(c.candidateRuleVersionRefs, available)) return fail(code);
  return x;
}
function verifyTreatmentChoice(
  c: SelectedTreatment,
  lineRef: string,
  draft: string,
  p: ConfirmedProfile,
  treatments: ReadonlyMap<string, A02SalesTreatment>,
): A02SalesTreatment {
  const code = 'TREATMENT_UNRESOLVED' as const,
    t = treatments.get(c.treatmentRuleVersionRef);
  if (
    !t ||
    c.salesLineRef !== lineRef ||
    c.draftVersionRef !== draft ||
    !within(p, c.confirmedAt) ||
    !within(t, c.confirmedAt)
  )
    return fail(code);
  return t;
}
function roundMinor(a: R, mode: Mode): bigint {
  const floor = a.n / a.d,
    twice = (a.n % a.d) * 2n;
  const u =
    twice > a.d || (twice === a.d && (mode === 'HALF_UP' || floor % 2n === 1n))
      ? floor + 1n
      : floor;
  if (u.toString().length > A02_L_MAX_RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  return u;
}
function fixed(u: bigint, scale: number): string {
  if (scale === 0) return u.toString();
  const digits = u.toString().padStart(scale + 1, '0');
  return digits.slice(0, -scale) + '.' + digits.slice(-scale);
}
function money(
  base: bigint,
  component: bigint,
  total: bigint,
  scale: number,
): A02SalesMoney {
  if (base < 0n || component < 0n || total < 0n || base + component !== total)
    return fail('INVALID_EXACT_INPUT');
  if (
    [base, component, total].some(
      (v) => v.toString().length > A02_L_MAX_RATIO_DIGITS,
    )
  )
    return fail('ARITHMETIC_LIMIT');
  return {
    baseMinor: base.toString(),
    componentMinor: component.toString(),
    totalMinor: total.toString(),
    base: fixed(base, scale),
    component: fixed(component, scale),
    total: fixed(total, scale),
  };
}
function amountBeforeDiscount(
  rule: A02SalesPriceRule,
  t: A02SalesTreatment,
  cost: R,
  quantity: string,
  saleUnit: string,
): R {
  const code = 'PRICE_METHOD_INVALID' as const,
    side = authority(t),
    r = rate(t);
  if (rule.method === 'FIXED') {
    if (rule.authoritySide !== side) return fail(code);
    const a = decimalRatio(rule.amount);
    if (rule.amountMode === 'LINE_TOTAL') return a;
    if (rule.priceUnit !== saleUnit) return fail(code);
    return mul(a, decimalRatio(quantity));
  }
  let net: R;
  if (rule.method === 'MARKUP')
    net = mul(cost, add(one, ratio(rule.markupFraction)));
  else {
    if (cost.n <= 0n) return fail(code);
    net = div(cost, sub(one, ratio(rule.targetMarginFraction)));
  }
  return side === 'TOTAL' && r !== null ? mul(net, add(one, r)) : net;
}
function deriveLine(
  sale: Readonly<{
    salesLineRef: string;
    saleQuantity: string;
    saleUnit: string;
  }>,
  cost: ExactPair,
  p: ConfirmedProfile,
  t: A02SalesTreatment,
  tc: SelectedTreatment,
  r: A02SalesPriceRule,
  rc: SelectedRule,
  stages: readonly A02SalesDiscountStage[],
): A02SalesLinePricing {
  const before = amountBeforeDiscount(
    r,
    t,
    ratio(cost),
    sale.saleQuantity,
    sale.saleUnit,
  );
  let current = before;
  const trace: A02SalesDiscountTrace[] = [];
  for (const s of [...stages].sort((a, b) =>
    a.ordinal < b.ordinal ? -1 : a.ordinal > b.ordinal ? 1 : 0,
  )) {
    const old = current;
    let deduction: R;
    if (s.method === 'PERCENT_ON_RUNNING_AUTHORITY')
      deduction = mul(old, ratio(s.fraction));
    else {
      const a = s.allocations.find((x) => x.salesLineRef === sale.salesLineRef);
      if (!a || s.authoritySide !== authority(t))
        return fail('DISCOUNT_INVALID');
      deduction = ratio(a.amount);
    }
    if (cmp(deduction, old) > 0n) return fail('DISCOUNT_INVALID');
    current = sub(old, deduction);
    trace.push({
      discountRef: s.discountRef,
      versionRef: s.versionRef,
      ordinal: s.ordinal,
      method: s.method,
      evidenceRef: s.evidenceRef,
      before: exact(old),
      deduction: exact(deduction),
      after: exact(current),
    });
  }
  const rFraction = rate(t),
    factor = 10n ** BigInt(p.moneyScale);
  const u = roundMinor(mul(current, { n: factor, d: 1n }), p.roundingMode);
  let base = u,
    component = 0n,
    total = u;
  if (t.kind === 'TAX_ADDED' && rFraction !== null) {
    component = roundMinor(mul({ n: base, d: 1n }, rFraction), p.roundingMode);
    total = base + component;
  } else if (t.kind === 'TAX_INCLUDED' && rFraction !== null) {
    component = roundMinor(
      mul({ n: total, d: 1n }, div(rFraction, add(one, rFraction))),
      p.roundingMode,
    );
    base = total - component;
  }
  return {
    choiceVersionRef: rc.choiceVersionRef,
    selectedRuleVersionRef: r.versionRef,
    priceMethod: r.method,
    treatmentChoiceReceiptRef: tc.receiptRef,
    treatmentRuleVersionRef: t.versionRef,
    treatment: t.kind,
    rateFraction: rFraction === null ? null : exact(rFraction),
    noChargeReason: t.kind === 'EXPLICIT_NOT_CHARGED' ? t.reason : null,
    authoritySide: authority(t),
    preDiscountAuthority: exact(before),
    discountStages: trace,
    finalAuthority: exact(current),
    roundedAuthorityMinor: u.toString(),
    money: money(base, component, total, p.moneyScale),
  };
}
function sumMoney(
  rows: readonly A02SalesMoney[],
  scale: number,
): A02SalesMoney {
  let b = 0n,
    t = 0n,
    g = 0n;
  for (const r of rows) {
    b += BigInt(r.baseMinor);
    t += BigInt(r.componentMinor);
    g += BigInt(r.totalMinor);
    // Preserve the same bounded whole minor-unit domain at every addition.
    money(b, t, g, scale);
  }
  return money(b, t, g, scale);
}
function aggregate(
  ids: readonly string[],
  cost: ExactPair | null,
  lines: ReadonlyMap<string, A02SalesLineResult>,
  scale: number | null,
): Aggregate {
  const items = ids.map((id) => {
    const row = lines.get(id);
    if (!row) return fail('SALES_LINE_COVERAGE_MISMATCH');
    return row;
  });
  const expected = new Set(ids);
  if (ids.length !== expected.size) return fail('SALES_LINE_COVERAGE_MISMATCH');
  if (scale === null || items.some((x) => x.pricing === null))
    return { exactCost: cost, money: null, treatmentBreakdown: null };
  // Every item was independently calculated; preserve C2 cost identity, not
  // an extended price or new allocation. No monetary rounding at this level.
  if (cost === null)
    return { exactCost: null, money: null, treatmentBreakdown: null };
  let exactTotal = zero;
  const groups = new Map<
    string,
    { t: A02SalesLinePricing; rows: A02SalesMoney[]; refs: string[] }
  >();
  const allMoney: A02SalesMoney[] = [];
  for (const x of items) {
    if (x.exactCost === null || x.pricing === null)
      return fail('COST_INPUT_UNRESOLVED');
    exactTotal = add(exactTotal, ratio(x.exactCost));
    const a = x.pricing;
    allMoney.push(a.money);
    const row = groups.get(a.treatmentRuleVersionRef) ?? {
      t: a,
      rows: [],
      refs: [],
    };
    row.rows.push(a.money);
    row.refs.push(x.salesLineRef);
    groups.set(a.treatmentRuleVersionRef, row);
  }
  if (!same(exactTotal, ratio(cost))) return fail('ALLOCATION_MISMATCH');
  const summed = sumMoney(allMoney, scale);
  const treatmentBreakdown = [...groups.values()].map((g) => ({
    ...sumMoney(g.rows, scale),
    treatmentRuleVersionRef: g.t.treatmentRuleVersionRef,
    treatment: g.t.treatment,
    rateFraction: g.t.rateFraction,
    noChargeReason: g.t.noChargeReason,
    salesLineRefs: g.refs,
  }));
  const breakdownTotal = sumMoney(treatmentBreakdown, scale);
  if (
    breakdownTotal.baseMinor !== summed.baseMinor ||
    breakdownTotal.componentMinor !== summed.componentMinor ||
    breakdownTotal.totalMinor !== summed.totalMinor
  )
    return fail('INVALID_EXACT_INPUT');
  return { exactCost: cost, money: summed, treatmentBreakdown };
}

/** One local numeric witness. No supplied total or margin-policy argument. */
export function calculateA02SalesPricing(raw: unknown): A02SalesPricingResult {
  try {
    return freeze(calculate(raw));
  } catch (e) {
    if (e instanceof A02SalesPricingError) throw e;
    if (e instanceof A02CommercialCoverageError) return fail(e.code);
    return fail();
  }
}
function calculate(raw: unknown): A02SalesPricingResult {
  const x = record(detach(raw), [
    'kind',
    'composition',
    'profile',
    'treatmentRules',
    'priceRules',
    'lineDecisions',
    'discounts',
  ]);
  const kind = choose(x.kind, ['A02_SALES_ARITHMETIC_ONLY_V1'] as const);
  // C2 independently validates the single detached input, recomputes unique
  // economic allocation and authoritative sellable coverage. Re-read only
  // this detached snapshot for exact sale quantity/unit/section identities.
  const compositionResult = calculateA02CommercialCoverage(x.composition);
  const composition = x.composition as A02CommercialCoverageInput;
  const cr = compositionResult.costResult;
  const p = profile(x.profile);
  if (p.profileVersionRef !== cr.sellerFinancialProfileVersionRef)
    return fail('SELLER_PROFILE_CHANGED');
  const scale = p.kind === 'CONFIRMED' ? p.moneyScale : null;
  if (
    p.kind === 'CONFIRMED' &&
    p.costBasisPolicyVersionRef !== cr.scope.costBasisPolicyVersionRef
  )
    return fail('CURRENCY_OR_BASIS_MISMATCH');
  const treatments = index(
    array(x.treatmentRules, A02_L_MAX_RULE_VERSIONS, treatment),
    (t) => t.versionRef,
    'TREATMENT_UNRESOLVED',
  );
  const prices = index(
    array(x.priceRules, A02_L_MAX_RULE_VERSIONS, priceRule),
    (r) => r.versionRef,
    'RULE_CHOICE_REQUIRED',
  );
  const decisions = index(
    array(x.lineDecisions, A02_L_MAX_LINES, lineDecision),
    (d) => d.salesLineRef,
    'SALES_LINE_COVERAGE_MISMATCH',
  );
  const discount = discounts(x.discounts);
  const issues: A02SalesPricingIssue[] = [...compositionResult.issues];
  const baseScope = {
    kind: 'SALES_ARITHMETIC_ONLY' as const,
    currency: 'DST' as const,
    profileVersionRef: p.profileVersionRef,
    costBasisPolicyVersionRef: cr.scope.costBasisPolicyVersionRef,
    moneyScale: scale,
  };
  const base = { kind, algorithmVersion: A02_L_ALGORITHM, compositionResult };
  if (p.kind === 'UNKNOWN') {
    // Explicit UNKNOWN profile is not a weak "partially configured" profile.
    // No seller/treatment/rule fields or implicit preselected discount facts.
    if (
      treatments.size ||
      prices.size ||
      decisions.size ||
      discount.kind !== 'UNKNOWN'
    )
      return fail('SELLER_ARITHMETIC_PROFILE_INCOMPLETE');
    issues.push(
      issue('SELLER_ARITHMETIC_PROFILE_INCOMPLETE', cr.draftVersionRef),
    );
  } else {
    for (const t of treatments.values()) {
      verifyScope(t, p, 'TREATMENT_UNRESOLVED');
      if (t.taxTreatmentPolicyVersionRef !== p.taxTreatmentPolicyVersionRef)
        return fail('TREATMENT_UNRESOLVED');
    }
    for (const r of prices.values()) verifyScope(r, p, 'RULE_CHOICE_REQUIRED');
    if (
      discount.kind === 'CONFIRMED' &&
      (discount.draftVersionRef !== cr.draftVersionRef ||
        discount.profileVersionRef !== p.profileVersionRef ||
        !within(p, discount.confirmedAt))
    )
      return fail('DISCOUNT_INVALID');
  }
  if (
    composition.coverage.kind === 'UNKNOWN' ||
    compositionResult.coverageState === 'UNKNOWN' ||
    compositionResult.coverage === null
  ) {
    if (
      treatments.size ||
      prices.size ||
      decisions.size ||
      (discount.kind === 'CONFIRMED' && discount.stages.length)
    )
      return fail('SALES_LINE_COVERAGE_MISMATCH');
    if (discount.kind === 'UNKNOWN')
      issues.push(issue('DISCOUNT_INVALID', cr.draftVersionRef));
    return {
      ...base,
      state: 'INCOMPLETE',
      lines: [],
      sections: [],
      quoteGroups: [],
      projections: [],
      scope: {
        ...baseScope,
        exactCost: compositionResult.scope.exactCost,
        money: null,
        treatmentBreakdown: null,
      },
      issues,
    };
  }
  const verified = compositionResult.coverage;
  const saleLines = index(
    composition.coverage.salesLines,
    (l) => l.salesLineRef,
    'SALES_LINE_COVERAGE_MISMATCH',
  );
  if (!sameSet(saleLines.keys(), verified.additiveSalesLineRefs))
    return fail('SALES_LINE_COVERAGE_MISMATCH');
  const recipients = index(
    cr.recipientCosts,
    (r) => r.salesLineRef,
    'SALES_LINE_COVERAGE_MISMATCH',
  );
  if (!sameSet(saleLines.keys(), recipients.keys()))
    return fail('SALES_LINE_COVERAGE_MISMATCH');
  if (p.kind === 'CONFIRMED' && !sameSet(saleLines.keys(), decisions.keys()))
    return fail('SALES_LINE_COVERAGE_MISMATCH');
  type VerifiedDecision = {
    td: A02SalesTreatmentChoice;
    rd: A02SalesRuleChoice;
    t: A02SalesTreatment | null;
    r: A02SalesPriceRule | null;
  };
  const checked = new Map<string, VerifiedDecision>();
  const tcIds = new Set<string>(),
    rcIds = new Set<string>();
  if (p.kind === 'CONFIRMED') {
    for (const [id, line] of saleLines) {
      const d = decisions.get(id);
      if (!d) return fail('SALES_LINE_COVERAGE_MISMATCH');
      const td = d.treatmentChoice,
        rd = d.ruleChoice;
      let t: A02SalesTreatment | null = null,
        r: A02SalesPriceRule | null = null;
      if (td.kind === 'SELECTED') {
        if (tcIds.has(td.receiptRef)) return fail('TREATMENT_UNRESOLVED');
        tcIds.add(td.receiptRef);
        t = verifyTreatmentChoice(td, id, cr.draftVersionRef, p, treatments);
      }
      if (rd.kind === 'SELECTED') {
        if (rcIds.has(rd.choiceVersionRef)) return fail('RULE_CHOICE_REQUIRED');
        rcIds.add(rd.choiceVersionRef);
        r = verifyRuleChoice(rd, line, cr.draftVersionRef, p, prices, t);
      }
      // A malformed selected method is not masked simply because another input
      // is UNKNOWN. Validate fixed unit/authority whenever those facts exist.
      if (r?.method === 'FIXED') {
        if (r.amountMode === 'PER_SALE_UNIT' && r.priceUnit !== line.saleUnit)
          return fail('PRICE_METHOD_INVALID');
        if (t !== null && r.authoritySide !== authority(t))
          return fail('PRICE_METHOD_INVALID');
      } else if (r?.method === 'TARGET_MARGIN') {
        const c = recipients.get(id)?.exactCost;
        if (c !== null && c !== undefined && ratio(c).n === 0n)
          return fail('PRICE_METHOD_INVALID');
      }
      checked.set(id, { td, rd, t, r });
    }
  }
  const byLine = new Map<string, A02SalesDiscountStage[]>(),
    blockedFixed = new Set<string>();
  if (discount.kind === 'CONFIRMED') {
    for (const stage of discount.stages) {
      let treatmentUnknown = false;
      for (const id of stage.targetSalesLineRefs) {
        if (!saleLines.has(id)) return fail('DISCOUNT_INVALID');
        const list = byLine.get(id) ?? [];
        if (list.length >= A02_L_MAX_LINE_DISCOUNTS)
          return fail('ARITHMETIC_LIMIT');
        if (list.some((s) => s.ordinal === stage.ordinal))
          return fail('DISCOUNT_INVALID');
        list.push(stage);
        byLine.set(id, list);
        if (stage.method === 'FIXED_ON_RUNNING_AUTHORITY') {
          const t = checked.get(id)?.t;
          if (!t) treatmentUnknown = true;
          else if (authority(t) !== stage.authoritySide)
            return fail('DISCOUNT_INVALID');
        }
      }
      // A multi-target fixed amount is not valid across potentially different
      // authorities. No independently guessed distribution or partial approval.
      if (stage.method === 'FIXED_ON_RUNNING_AUTHORITY' && treatmentUnknown)
        for (const id of stage.targetSalesLineRefs) blockedFixed.add(id);
    }
  }
  const lines: A02SalesLineResult[] = [];
  for (const id of verified.additiveSalesLineRefs) {
    const l = saleLines.get(id),
      rec = recipients.get(id);
    if (!l || !rec) return fail('SALES_LINE_COVERAGE_MISMATCH');
    const exactCost = rec.exactCost;
    const lineIssues: A02SalesPricingIssue[] = [];
    const d = checked.get(id);
    if (p.kind === 'UNKNOWN')
      lineIssues.push(issue('SELLER_ARITHMETIC_PROFILE_INCOMPLETE', id));
    else if (!d) return fail('SALES_LINE_COVERAGE_MISMATCH');
    else {
      if (d.t === null) lineIssues.push(issue('TREATMENT_UNRESOLVED', id));
      if (d.r === null) lineIssues.push(issue('RULE_CHOICE_REQUIRED', id));
    }
    if (exactCost === null) lineIssues.push(issue('COST_INPUT_UNRESOLVED', id));
    if (discount.kind === 'UNKNOWN' || blockedFixed.has(id))
      lineIssues.push(issue('DISCOUNT_INVALID', id));
    let pricing: A02SalesLinePricing | null = null;
    if (!lineIssues.length) {
      if (
        p.kind !== 'CONFIRMED' ||
        !d ||
        d.t === null ||
        d.r === null ||
        d.td.kind !== 'SELECTED' ||
        d.rd.kind !== 'SELECTED' ||
        exactCost === null ||
        discount.kind !== 'CONFIRMED'
      )
        return fail('INVALID_EXACT_INPUT');
      pricing = deriveLine(
        l,
        exactCost,
        p,
        d.t,
        d.td,
        d.r,
        d.rd,
        byLine.get(id) ?? [],
      );
    }
    lines.push({
      salesLineRef: id,
      sectionRef: l.sectionRef,
      saleQuantity: l.saleQuantity,
      saleUnit: l.saleUnit,
      exactCost,
      state: pricing === null ? 'INCOMPLETE' : 'CALCULATED',
      pricing,
      issues: lineIssues,
    });
    issues.push(...lineIssues);
  }
  const lineMap = index(
    lines,
    (r) => r.salesLineRef,
    'SALES_LINE_COVERAGE_MISMATCH',
  );
  const sections = verified.sections.map((v) => ({
    sectionRef: v.sectionRef,
    salesLineRefs: v.salesLineRefs,
    ...aggregate(v.salesLineRefs, v.exactCost, lineMap, scale),
  }));
  const quoteGroups = verified.quoteGroups.map((v) => ({
    quoteGroupRef: v.quoteGroupRef,
    salesLineRefs: v.salesLineRefs,
    ...aggregate(v.salesLineRefs, v.exactCost, lineMap, scale),
  }));
  const projections = verified.projections.map((v) => ({
    projectionRef: v.projectionRef,
    kind: 'NON_ADDITIVE' as const,
    salesLineRefs: v.salesLineRefs,
    ...aggregate(v.salesLineRefs, v.exactCost, lineMap, scale),
  }));
  const complete =
    compositionResult.state === 'CALCULATED' &&
    issues.length === 0 &&
    lines.every((l) => l.pricing !== null);
  const total = complete
    ? aggregate(
        verified.additiveSalesLineRefs,
        compositionResult.scope.exactCost,
        lineMap,
        scale,
      )
    : {
        exactCost: compositionResult.scope.exactCost,
        money: null,
        treatmentBreakdown: null,
      };
  if (complete) {
    if (total.money === null || scale === null)
      return fail('INVALID_EXACT_INPUT');
    const collect = (views: readonly View[]) =>
      views.map((v) => v.money ?? fail('INVALID_EXACT_INPUT'));
    for (const v of [sections, quoteGroups]) {
      const summed = sumMoney(collect(v), scale);
      if (
        summed.baseMinor !== total.money.baseMinor ||
        summed.componentMinor !== total.money.componentMinor ||
        summed.totalMinor !== total.money.totalMinor
      )
        return fail('SALES_LINE_COVERAGE_MISMATCH');
    }
  }
  return {
    ...base,
    state: complete ? 'CALCULATED' : 'INCOMPLETE',
    lines,
    sections,
    quoteGroups,
    projections,
    scope: { ...baseScope, ...total },
    issues,
  };
}
