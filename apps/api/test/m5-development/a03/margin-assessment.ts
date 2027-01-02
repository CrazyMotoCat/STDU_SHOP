/**
 * A03 synthetic-only margin arithmetic and historical decision assessment.
 * Recompute pinned A02-L input; no supplied cost/net/total. Trusted caller
 * independently verifies immutable source/authority, actual policy applicability
 * and currentness, actor/permission and native calculation/decision instant.
 * Pure witness, not authorization, commercial readiness or a quote handoff.
 */
import { createHash } from 'node:crypto';
import type { ExactPair } from '../../../src/pricing/synthetic-rational-costing.js';
import {
  calculateA02SalesPricing,
  A02SalesPricingError,
  type A02SalesPricingInput,
  type A02SalesPricingResult,
  type A02SalesPricingIssue,
} from '../a02/sales-pricing.js';

export const A03_MARGIN_ALGORITHM = 'A03_MARGIN_CONTROL_RATIONAL_V1' as const;
export const A03_MAX_SCOPES = 65;
export const A03_MAX_RATIO_DIGITS = 4096;
type ScopeKind = 'LINE' | 'SECTION' | 'WHOLE';
type ScopeKey = Readonly<{ scopeKind: ScopeKind; scopeRef: string }>;
type RequiredScope = ScopeKey & Readonly<{ salesLineRefs: readonly string[] }>;
type Validity = Readonly<{ validFrom: string; validUntil: string | null }>;
type SourceEvidence = Readonly<{
  evidenceRef: string;
  confirmedBy: string;
  confirmedAt: string;
}>;
export type A03MarginScopeSet = Validity &
  SourceEvidence &
  Readonly<{
    scopeSetVersionRef: string;
    technicalBasisRef: string;
    sellerRef: string;
    profileVersionRef: string;
    costBasisPolicyVersionRef: string;
    currency: 'DST';
    requiredScopes: readonly RequiredScope[];
  }>;
export type A03MarginPolicy = Validity &
  SourceEvidence &
  ScopeKey &
  Readonly<{
    policyVersionRef: string;
    scopeSetVersionRef: string;
    minimumMarginFraction: ExactPair;
  }>;
export type A03MarginBinding = ScopeKey &
  SourceEvidence &
  Readonly<{
    policyVersionRef: string;
    draftVersionRef: string;
    receiptRef: string;
    reason: string;
  }>;
export type A03MarginSelection =
  | Readonly<{ kind: 'UNKNOWN'; reason: string; evidenceRef: string }>
  | Readonly<{
      kind: 'SELECTED';
      scopeSet: A03MarginScopeSet;
      policies: readonly A03MarginPolicy[];
      bindings: readonly A03MarginBinding[];
    }>;
export type A03MarginCheckRef = ScopeKey & Readonly<{ checkRef: string }>;
export type A03MarginDecision = Readonly<{
  decisionRef: string;
  checkRef: string;
  calculationVersionRef: string;
  policyVersionRef: string;
  checkDigest: string;
  outcome: 'APPROVE' | 'REJECT';
  reason: string;
  decidedBy: string;
  decidedAt: string;
}>;
export type A03MarginInput = Readonly<{
  kind: 'A03_MARGIN_CONTROL_ONLY_V1';
  calculationVersionRef: string;
  calculatedAt: string;
  assessedAt: string;
  sales: A02SalesPricingInput;
  policySelection: A03MarginSelection;
  checkRefs: readonly A03MarginCheckRef[];
  decisions: readonly A03MarginDecision[];
}>;
type Code =
  | A02SalesPricingIssue['code']
  | 'MARGIN_POLICY_UNRESOLVED'
  | 'MARGIN_UNDEFINED'
  | 'MARGIN_EXCEPTION_REQUIRED'
  | 'MARGIN_DECISION_CONFLICT';
export class A03MarginError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A03MarginError';
  }
}
export type A03MarginIssue = Readonly<{ code: Code; affectedRef: string }>;
export type A03MarginCheck = ScopeKey &
  Readonly<{
    checkRef: string;
    calculationVersionRef: string;
    algorithmVersion: typeof A03_MARGIN_ALGORITHM;
    calculatedAt: string;
    salesInputDigest: string;
    policySelectionDigest: string;
    scopeSetVersionRef: string;
    salesLineRefs: readonly string[];
    policyVersionRef: string;
    bindingReceiptRef: string;
    currency: 'DST';
    costBasisPolicyVersionRef: string;
    profileVersionRef: string;
    moneyScale: number;
    cost: ExactPair;
    netRevenue: ExactPair;
    profit: ExactPair;
    actualMargin: ExactPair | null;
    actualMarkup: ExactPair | null;
    minimumMarginFraction: ExactPair;
    state: 'PASS' | 'BELOW_THRESHOLD' | 'UNDEFINED';
    checkDigest: string;
  }>;
export type A03MarginResult = Readonly<{
  kind: 'A03_MARGIN_CONTROL_ONLY_V1';
  algorithmVersion: typeof A03_MARGIN_ALGORITHM;
  calculationVersionRef: string;
  salesResult: A02SalesPricingResult;
  policySelection: A03MarginSelection;
  checks: readonly A03MarginCheck[];
  decisions: readonly A03MarginDecision[];
  assessment: Readonly<{
    assessedAt: string;
    state:
      | 'INCOMPLETE'
      | 'MARGIN_POLICY_UNRESOLVED'
      | 'MARGIN_UNDEFINED'
      | 'NEEDS_MARGIN_DECISION'
      | 'MARGIN_CONTROL_SATISFIED'
      | 'RECALCULATE_REQUIRED'
      | 'MARGIN_DECISION_CONFLICT';
    marginControlSatisfied: boolean;
    applicableDecisionRefs: readonly string[];
    issues: readonly A03MarginIssue[];
  }>;
}>;
type Data = Record<string, unknown>;
type R = Readonly<{ n: bigint; d: bigint }>;
const zero: R = { n: 0n, d: 1n },
  policyError = 'MARGIN_POLICY_UNRESOLVED';
const fail = (code: Code = 'INVALID_EXACT_INPUT'): never => {
  throw new A03MarginError(code);
};
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** One bounded detached input, no accessors/sparse arrays/foreign prototypes. */
function detach(raw: unknown): unknown {
  let nodes = 0,
    chars = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++nodes > 70_000 || depth > 28) return fail('ARITHMETIC_LIMIT');
    if (typeof v === 'string') {
      chars += v.length;
      if (v.length > A03_MAX_RATIO_DIGITS + 1 || chars > 8_000_000)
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
    if (
      Object.getPrototypeOf(v) !== Object.prototype &&
      Object.getPrototypeOf(v) !== null
    )
      return fail();
    const keys = Reflect.ownKeys(v);
    if (keys.length > 32) return fail('ARITHMETIC_LIMIT');
    const out = Object.create(null) as Data;
    for (const k of keys) {
      if (
        typeof k !== 'string' ||
        k.length > 64 ||
        ['__proto__', 'constructor', 'prototype'].includes(k)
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
function freeze<T>(v: T): T {
  if (v !== null && typeof v === 'object') {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
}
function rec(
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
function choice<const T extends readonly string[]>(
  v: unknown,
  opts: T,
  code: Code = 'INVALID_EXACT_INPUT',
): T[number] {
  if (typeof v !== 'string' || !opts.includes(v)) return fail(code);
  return v as T[number];
}
function ref(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (typeof v !== 'string' || v.length !== 36 || !uuid.test(v))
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
  const ms = v.slice(0, 23) + 'Z',
    d = new Date(ms);
  if (!Number.isFinite(d.getTime()) || d.toISOString() !== ms)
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
  return v.map(parse);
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
const abs = (n: bigint) => (n < 0n ? -n : n);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}
function bounded(n: bigint, d: bigint): R {
  if (d <= 0n) return fail();
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (
    abs(n).toString().length > A03_MAX_RATIO_DIGITS ||
    d.toString().length > A03_MAX_RATIO_DIGITS
  )
    return fail('ARITHMETIC_LIMIT');
  return { n, d };
}
function pair(v: unknown, code: Code = policyError): ExactPair {
  const x = rec(v, ['numerator', 'denominator'], code),
    n = x.numerator,
    d = x.denominator;
  if (typeof n !== 'string' || typeof d !== 'string') return fail(code);
  if (n.length > A03_MAX_RATIO_DIGITS || d.length > A03_MAX_RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  if (
    !/^(0|[1-9][0-9]*)$/.test(n) ||
    !/^[1-9][0-9]*$/.test(d) ||
    gcd(BigInt(n), BigInt(d)) !== 1n
  )
    return fail(code);
  return { numerator: n, denominator: d };
}
const ratio = (p: ExactPair): R => ({
    n: BigInt(p.numerator),
    d: BigInt(p.denominator),
  }),
  exact = (r: R): ExactPair => ({
    numerator: r.n.toString(),
    denominator: r.d.toString(),
  });
function add(a: R, b: R): R {
  const g = gcd(a.d, b.d);
  return bounded(a.n * (b.d / g) + b.n * (a.d / g), a.d * (b.d / g));
}
function sub(a: R, b: R): R {
  return add(a, { n: -b.n, d: b.d });
}
function div(a: R, b: R): R {
  if (b.n <= 0n) return fail();
  return bounded(a.n * b.d, a.d * b.n);
}
const cmp = (a: R, b: R) => a.n * b.d - b.n * a.d,
  eq = (a: R, b: R) => a.n === b.n && a.d === b.d;
function threshold(v: unknown): ExactPair {
  const p = pair(v);
  if (BigInt(p.numerator) >= BigInt(p.denominator)) return fail(policyError);
  return p;
}
const validKeys = ['validFrom', 'validUntil'] as const,
  evidenceKeys = ['evidenceRef', 'confirmedBy', 'confirmedAt'] as const,
  scopeKeys = ['scopeKind', 'scopeRef'] as const;
function validity(x: Data): Validity {
  const validFrom = stamp(x.validFrom, policyError),
    validUntil =
      x.validUntil === null ? null : stamp(x.validUntil, policyError);
  if (validUntil !== null && validUntil <= validFrom) return fail(policyError);
  return { validFrom, validUntil };
}
function within(v: Validity, t: string): boolean {
  return t >= v.validFrom && (v.validUntil === null || t < v.validUntil);
}
function evidence(x: Data): SourceEvidence {
  return {
    evidenceRef: ref(x.evidenceRef, policyError),
    confirmedBy: ref(x.confirmedBy, policyError),
    confirmedAt: stamp(x.confirmedAt, policyError),
  };
}
function scopeKey(x: Data): ScopeKey {
  return {
    scopeKind: choice(
      x.scopeKind,
      ['LINE', 'SECTION', 'WHOLE'] as const,
      policyError,
    ),
    scopeRef: ref(x.scopeRef, policyError),
  };
}
const key = (x: ScopeKey) => `${x.scopeKind}:${x.scopeRef}`;
function required(v: unknown): RequiredScope {
  const x = rec(v, [...scopeKeys, 'salesLineRefs'], policyError);
  const salesLineRefs = array(
    x.salesLineRefs,
    32,
    (v) => ref(v, policyError),
    policyError,
    1,
  );
  index(salesLineRefs, (v) => v, policyError);
  return { ...scopeKey(x), salesLineRefs };
}
function scopeSet(v: unknown): A03MarginScopeSet {
  const x = rec(
    v,
    [
      'scopeSetVersionRef',
      'technicalBasisRef',
      'sellerRef',
      'profileVersionRef',
      'costBasisPolicyVersionRef',
      'currency',
      'requiredScopes',
      ...validKeys,
      ...evidenceKeys,
    ],
    policyError,
  );
  const requiredScopes = array(
    x.requiredScopes,
    A03_MAX_SCOPES,
    required,
    policyError,
    1,
  );
  index(requiredScopes, key, policyError);
  if (requiredScopes.filter((s) => s.scopeKind === 'WHOLE').length > 1)
    return fail(policyError);
  return {
    scopeSetVersionRef: ref(x.scopeSetVersionRef, policyError),
    technicalBasisRef: ref(x.technicalBasisRef, policyError),
    sellerRef: ref(x.sellerRef, policyError),
    profileVersionRef: ref(x.profileVersionRef, policyError),
    costBasisPolicyVersionRef: ref(x.costBasisPolicyVersionRef, policyError),
    currency: choice(x.currency, ['DST'] as const, policyError),
    requiredScopes,
    ...evidence(x),
    ...validity(x),
  };
}
function policy(v: unknown): A03MarginPolicy {
  const x = rec(
    v,
    [
      ...scopeKeys,
      'policyVersionRef',
      'scopeSetVersionRef',
      'minimumMarginFraction',
      ...validKeys,
      ...evidenceKeys,
    ],
    policyError,
  );
  return {
    ...scopeKey(x),
    policyVersionRef: ref(x.policyVersionRef, policyError),
    scopeSetVersionRef: ref(x.scopeSetVersionRef, policyError),
    minimumMarginFraction: threshold(x.minimumMarginFraction),
    ...evidence(x),
    ...validity(x),
  };
}
function binding(v: unknown): A03MarginBinding {
  const x = rec(
    v,
    [
      ...scopeKeys,
      'policyVersionRef',
      'draftVersionRef',
      'receiptRef',
      'reason',
      ...evidenceKeys,
    ],
    policyError,
  );
  return {
    ...scopeKey(x),
    policyVersionRef: ref(x.policyVersionRef, policyError),
    draftVersionRef: ref(x.draftVersionRef, policyError),
    receiptRef: ref(x.receiptRef, policyError),
    reason: reason(x.reason, policyError),
    ...evidence(x),
  };
}
function selection(v: unknown): A03MarginSelection {
  const kind = choice(
    tag(v, 'kind'),
    ['UNKNOWN', 'SELECTED'] as const,
    policyError,
  );
  if (kind === 'UNKNOWN') {
    const x = rec(v, ['kind', 'reason', 'evidenceRef'], policyError);
    return {
      kind,
      reason: reason(x.reason, policyError),
      evidenceRef: ref(x.evidenceRef, policyError),
    };
  }
  const x = rec(v, ['kind', 'scopeSet', 'policies', 'bindings'], policyError);
  return {
    kind,
    scopeSet: scopeSet(x.scopeSet),
    policies: array(x.policies, A03_MAX_SCOPES, policy, policyError, 1),
    bindings: array(x.bindings, A03_MAX_SCOPES, binding, policyError, 1),
  };
}
function checkRef(v: unknown): A03MarginCheckRef {
  const x = rec(v, [...scopeKeys, 'checkRef']);
  return { ...scopeKey(x), checkRef: ref(x.checkRef) };
}
function digest(v: unknown): string {
  // Recursively sorted property names, preserved array order; validated closed JSON only.
  const canonical = (x: unknown): string => {
    if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
    if (x !== null && typeof x === 'object')
      return (
        '{' +
        Object.keys(x)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canonical((x as Data)[k]))
          .join(',') +
        '}'
      );
    return JSON.stringify(x);
  };
  return createHash('sha256').update(canonical(v), 'utf8').digest('hex');
}
function decision(v: unknown): A03MarginDecision {
  const x = rec(v, [
    'decisionRef',
    'checkRef',
    'calculationVersionRef',
    'policyVersionRef',
    'checkDigest',
    'outcome',
    'reason',
    'decidedBy',
    'decidedAt',
  ]);
  if (
    typeof x.checkDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(x.checkDigest)
  )
    return fail();
  return {
    decisionRef: ref(x.decisionRef),
    checkRef: ref(x.checkRef),
    calculationVersionRef: ref(x.calculationVersionRef),
    policyVersionRef: ref(x.policyVersionRef),
    checkDigest: x.checkDigest,
    outcome: choice(x.outcome, ['APPROVE', 'REJECT'] as const),
    reason: reason(x.reason),
    decidedBy: ref(x.decidedBy),
    decidedAt: stamp(x.decidedAt),
  };
}
const ordered = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
/** Captured direct L evidence must precede the calculation and its selected
 * rule/profile intervals must contain that instant. This checks only visible
 * immutable snapshot facts, not actual current catalog/source authority. */
function validateSalesCapture(
  sales: A02SalesPricingInput,
  calculatedAt: string,
): void {
  if (
    sales.profile.kind === 'CONFIRMED' &&
    !within(sales.profile, calculatedAt)
  )
    return fail('SELLER_PROFILE_CHANGED');
  for (const line of sales.lineDecisions) {
    if (line.treatmentChoice.kind === 'SELECTED') {
      const receipt = line.treatmentChoice;
      const rule = sales.treatmentRules.find(
        (r) => r.versionRef === receipt.treatmentRuleVersionRef,
      );
      if (
        receipt.confirmedAt > calculatedAt ||
        !rule ||
        !within(rule, calculatedAt)
      )
        return fail('TREATMENT_UNRESOLVED');
    }
    if (line.ruleChoice.kind === 'SELECTED') {
      const receipt = line.ruleChoice;
      const rule = sales.priceRules.find(
        (r) => r.versionRef === receipt.selectedRuleVersionRef,
      );
      if (
        receipt.selectedAt > calculatedAt ||
        !rule ||
        !within(rule, calculatedAt)
      )
        return fail('RULE_CHOICE_REQUIRED');
    }
  }
  if (
    sales.discounts.kind === 'CONFIRMED' &&
    sales.discounts.confirmedAt > calculatedAt
  )
    return fail('DISCOUNT_INVALID');
}
/** Deterministic strictly scoped historical calculation assessment only. */
export function evaluateA03MarginControl(raw: unknown): A03MarginResult {
  try {
    return freeze(evaluate(detach(raw)));
  } catch (e) {
    if (e instanceof A03MarginError) throw e;
    if (e instanceof A02SalesPricingError) return fail(e.code);
    return fail();
  }
}
function evaluate(raw: unknown): A03MarginResult {
  const x = rec(raw, [
    'kind',
    'calculationVersionRef',
    'calculatedAt',
    'assessedAt',
    'sales',
    'policySelection',
    'checkRefs',
    'decisions',
  ]);
  const kind = choice(x.kind, ['A03_MARGIN_CONTROL_ONLY_V1'] as const),
    calculationVersionRef = ref(x.calculationVersionRef),
    calculatedAt = stamp(x.calculatedAt),
    assessedAt = stamp(x.assessedAt);
  if (assessedAt < calculatedAt) return fail();
  const salesResult = calculateA02SalesPricing(x.sales),
    sales = x.sales as A02SalesPricingInput;
  validateSalesCapture(sales, calculatedAt);
  const salesInputDigest = digest(sales);
  const cfg = selection(x.policySelection),
    ids = array(x.checkRefs, A03_MAX_SCOPES, checkRef),
    decisions = array(x.decisions, 128, decision);
  const policySelectionDigest = digest(cfg);
  const checks: A03MarginCheck[] = [],
    issues: A03MarginIssue[] = [...salesResult.issues],
    applicableDecisionRefs: string[] = [];
  const issue = (code: Code, affectedRef: string) => {
    if (!issues.some((i) => i.code === code && i.affectedRef === affectedRef))
      issues.push({ code, affectedRef });
  };
  const complete = salesResult.state === 'CALCULATED',
    cr = salesResult.compositionResult.costResult;
  let stale = false;
  const policyByScope = new Map<string, A03MarginPolicy>();
  if (cfg.kind === 'UNKNOWN') {
    if (ids.length) return fail(policyError);
    issue(policyError, calculationVersionRef);
  } else {
    const ss = cfg.scopeSet,
      p = sales.profile,
      coverage = sales.composition.coverage;
    if (
      p.kind !== 'CONFIRMED' ||
      coverage.kind !== 'EXPLICIT' ||
      salesResult.compositionResult.coverageState !== 'VALIDATED' ||
      ss.sellerRef !== p.sellerRef ||
      ss.profileVersionRef !== cr.sellerFinancialProfileVersionRef ||
      ss.technicalBasisRef !== cr.technicalBasisRef ||
      ss.costBasisPolicyVersionRef !==
        salesResult.scope.costBasisPolicyVersionRef ||
      !within(ss, calculatedAt) ||
      ss.confirmedAt > calculatedAt
    )
      return fail(policyError);
    const scopes = index(ss.requiredScopes, key, policyError),
      policies = index(cfg.policies, key, policyError),
      bindings = index(cfg.bindings, key, policyError),
      checkIds = index(ids, key, policyError);
    index(cfg.policies, (v) => v.policyVersionRef, policyError);
    index(cfg.bindings, (v) => v.receiptRef, policyError);
    index(ids, (v) => v.checkRef, policyError);
    if (
      policies.size !== scopes.size ||
      bindings.size !== scopes.size ||
      checkIds.size !== (complete ? scopes.size : 0)
    )
      return fail(policyError);
    const allLineRefs = coverage.salesLines.map((l) => l.salesLineRef),
      lineById = index(salesResult.lines, (l) => l.salesLineRef, policyError),
      sectionById = index(coverage.sections, (s) => s.sectionRef, policyError);
    if (!within(ss, assessedAt)) {
      stale = true;
      issue(policyError, ss.scopeSetVersionRef);
    }
    for (const s of ss.requiredScopes) {
      const k = key(s),
        v = policies.get(k),
        b = bindings.get(k),
        c = checkIds.get(k);
      const expectedMembers =
        s.scopeKind === 'LINE'
          ? allLineRefs.includes(s.scopeRef)
            ? [s.scopeRef]
            : null
          : s.scopeKind === 'SECTION'
            ? (sectionById.get(s.scopeRef)?.salesLineRefs ?? null)
            : !allLineRefs.includes(s.scopeRef) && !sectionById.has(s.scopeRef)
              ? allLineRefs
              : null;
      if (
        !expectedMembers ||
        !ordered(s.salesLineRefs, expectedMembers) ||
        !v ||
        !b ||
        v.scopeSetVersionRef !== ss.scopeSetVersionRef ||
        b.policyVersionRef !== v.policyVersionRef ||
        b.draftVersionRef !== cr.draftVersionRef ||
        b.evidenceRef !== v.evidenceRef ||
        b.confirmedAt < ss.confirmedAt ||
        b.confirmedAt < v.confirmedAt ||
        b.confirmedAt > calculatedAt ||
        !within(ss, b.confirmedAt) ||
        !within(v, b.confirmedAt) ||
        !within(v, calculatedAt)
      )
        return fail(policyError);
      policyByScope.set(k, v);
      if (!within(v, assessedAt)) {
        stale = true;
        issue(policyError, v.policyVersionRef);
      }
      if (!complete) continue;
      if (!c || salesResult.scope.moneyScale === null) return fail(policyError);
      let cost = zero,
        baseMinor = 0n;
      for (const id of s.salesLineRefs) {
        const row = lineById.get(id);
        if (
          !row ||
          row.exactCost === null ||
          row.pricing === null ||
          row.state !== 'CALCULATED'
        )
          return fail('COST_INPUT_UNRESOLVED');
        cost = add(cost, ratio(row.exactCost));
        baseMinor += BigInt(row.pricing.money.baseMinor);
        if (baseMinor.toString().length > A03_MAX_RATIO_DIGITS)
          return fail('ARITHMETIC_LIMIT');
      }
      const moneyScale = salesResult.scope.moneyScale,
        netRevenue = bounded(baseMinor, 10n ** BigInt(moneyScale)),
        profit = sub(netRevenue, cost),
        actualMarkup = cost.n === 0n ? null : div(profit, cost),
        actualMargin = netRevenue.n === 0n ? null : div(profit, netRevenue);
      const aggregate =
        s.scopeKind === 'WHOLE'
          ? salesResult.scope
          : s.scopeKind === 'SECTION'
            ? salesResult.sections.find((z) => z.sectionRef === s.scopeRef)
            : null;
      if (
        s.scopeKind !== 'LINE' &&
        (!aggregate ||
          aggregate.exactCost === null ||
          aggregate.money === null ||
          !eq(cost, ratio(aggregate.exactCost)) ||
          baseMinor.toString() !== aggregate.money.baseMinor)
      )
        return fail('ALLOCATION_MISMATCH');
      const state: A03MarginCheck['state'] =
        actualMargin === null
          ? 'UNDEFINED'
          : cmp(actualMargin, ratio(v.minimumMarginFraction)) >= 0n
            ? 'PASS'
            : 'BELOW_THRESHOLD';
      const snapshot: Omit<A03MarginCheck, 'checkDigest'> = {
        checkRef: c.checkRef,
        calculationVersionRef,
        algorithmVersion: A03_MARGIN_ALGORITHM,
        calculatedAt,
        salesInputDigest,
        policySelectionDigest,
        scopeSetVersionRef: ss.scopeSetVersionRef,
        scopeKind: s.scopeKind,
        scopeRef: s.scopeRef,
        salesLineRefs: s.salesLineRefs,
        policyVersionRef: v.policyVersionRef,
        bindingReceiptRef: b.receiptRef,
        currency: 'DST',
        costBasisPolicyVersionRef: ss.costBasisPolicyVersionRef,
        profileVersionRef: ss.profileVersionRef,
        moneyScale,
        cost: exact(cost),
        netRevenue: exact(netRevenue),
        profit: exact(profit),
        actualMargin: actualMargin === null ? null : exact(actualMargin),
        actualMarkup: actualMarkup === null ? null : exact(actualMarkup),
        minimumMarginFraction: v.minimumMarginFraction,
        state,
      };
      checks.push({ ...snapshot, checkDigest: digest(snapshot) });
    }
  }
  // Conflicted observations are diagnostics, never selected by first/latest or apparent approval. Native verifies actual duty/uniqueness.
  const byCheck = new Map<string, A03MarginDecision[]>(),
    byId = new Map<string, number>(),
    checkById = index(checks, (c) => c.checkRef, policyError);
  for (const d of decisions) {
    const ds = byCheck.get(d.checkRef) ?? [];
    ds.push(d);
    byCheck.set(d.checkRef, ds);
    byId.set(d.decisionRef, (byId.get(d.decisionRef) ?? 0) + 1);
  }
  const validDecisions = new Map<string, A03MarginDecision>();
  for (const [checkRef, ds] of byCheck) {
    const c = checkById.get(checkRef),
      d = ds[0],
      p = c ? policyByScope.get(key(c)) : undefined;
    if (
      ds.length !== 1 ||
      !d ||
      !c ||
      !p ||
      cfg.kind !== 'SELECTED' ||
      (byId.get(d.decisionRef) ?? 0) !== 1 ||
      c.state !== 'BELOW_THRESHOLD' ||
      d.calculationVersionRef !== calculationVersionRef ||
      d.policyVersionRef !== c.policyVersionRef ||
      d.checkDigest !== c.checkDigest ||
      d.decidedAt < calculatedAt ||
      d.decidedAt > assessedAt ||
      !within(cfg.scopeSet, d.decidedAt) ||
      !within(p, d.decidedAt)
    ) {
      issue('MARGIN_DECISION_CONFLICT', checkRef);
      continue;
    }
    if (!stale) validDecisions.set(checkRef, d);
  }
  for (const c of checks) {
    const d = validDecisions.get(c.checkRef);
    if (d) applicableDecisionRefs.push(d.decisionRef);
    if (c.state === 'UNDEFINED') issue('MARGIN_UNDEFINED', c.checkRef);
    else if (c.state === 'BELOW_THRESHOLD' && d?.outcome !== 'APPROVE')
      issue('MARGIN_EXCEPTION_REQUIRED', c.checkRef);
  }
  const state: A03MarginResult['assessment']['state'] = stale
    ? 'RECALCULATE_REQUIRED'
    : !complete
      ? 'INCOMPLETE'
      : cfg.kind === 'UNKNOWN'
        ? 'MARGIN_POLICY_UNRESOLVED'
        : issues.some((i) => i.code === 'MARGIN_UNDEFINED')
          ? 'MARGIN_UNDEFINED'
          : issues.some((i) => i.code === 'MARGIN_EXCEPTION_REQUIRED')
            ? 'NEEDS_MARGIN_DECISION'
            : issues.some((i) => i.code === 'MARGIN_DECISION_CONFLICT')
              ? 'MARGIN_DECISION_CONFLICT'
              : 'MARGIN_CONTROL_SATISFIED';
  return {
    kind,
    algorithmVersion: A03_MARGIN_ALGORITHM,
    calculationVersionRef,
    salesResult,
    policySelection: cfg,
    checks,
    decisions,
    assessment: {
      assessedAt,
      state,
      marginControlSatisfied: state === 'MARGIN_CONTROL_SATISFIED',
      applicableDecisionRefs,
      issues,
    },
  };
}
