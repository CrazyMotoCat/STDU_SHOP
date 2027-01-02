/**
 * A02-C1 LOCAL pure cost-occurrence coverage/allocation (§5.1–5.2 only).
 * All fixture identities, economics, policy and reasoned confirmations are
 * assumed to have been independently verified by the later authorized caller.
 * These labels and this result are not proof of technical authority, actor
 * permission, source currentness, seller configuration or a business approval.
 * Procurement-bearing fixture profile only: service-only costings or a fixed
 * service that replaces a required material purchase are not yet supported;
 * never create a fake procurement/zero to fit this profile.
 * No M3/M4 adapter, persistence, §5.3 sellable portions, sales/tax/rounding,
 * margin or quote readiness. The existing A02-P input is recomputed, not
 * replaced with a caller-provided total or a fabricated legacy cost basis.
 */
import type { ExactPair } from '../../../src/pricing/synthetic-rational-costing.js';
import {
  calculateA02Procurement,
  A02ProcurementError,
  type A02ProcurementInput,
  type A02ProcurementResult,
} from './procurement.js';

export const A02_COMMERCIAL_ALGORITHM =
  'A02_COST_ALLOCATION_RATIONAL_V1' as const;
export const A02_C_MAX_OCCURRENCES = 32;
export const A02_C_MAX_ALLOCATIONS = 128;
export const A02_C_MAX_RATIO_DIGITS = 4096;
const MAX_DECIMAL_LENGTH = 64;

type ScopeIdentity = Readonly<{
  costingRef: string;
  draftVersionRef: string;
  technicalBasisRef: string;
  sellerFinancialProfileVersionRef: string;
  costBasisPolicyVersionRef: string;
  currency: 'DST';
}>;
type EconomicKind =
  'PROCUREMENT' | 'WORK' | 'SERVICE' | 'OVERHEAD' | 'LOGISTICS';
export type A02EconomicContribution = Readonly<{
  economicContributionRef: string;
  kind: EconomicKind;
  sourceOccurrenceRefs: readonly string[];
}>;
export type A02AllocationRecipient = Readonly<{
  salesLineRef: string;
  kind: 'STANDARD' | 'DELIVERY';
}>;
export type A02EconomicBasis = ScopeIdentity &
  Readonly<{
    economicContributions: readonly A02EconomicContribution[];
    allocationRecipients: readonly A02AllocationRecipient[];
  }>;
export type A02CostVersionLink = Readonly<{
  costOccurrenceRef: string;
  costVersionRef: string;
}>;
export type A02CostConfirmation = ScopeIdentity &
  A02CostVersionLink &
  Readonly<{
    receiptRef: string;
    evidenceRef: string;
    confirmedBy: string;
    confirmedAt: string;
    reason: string;
  }>;
type CostCommon = A02CostVersionLink &
  Readonly<{
    basisPolicyVersionRef: string;
    currency: 'DST';
    coveredEconomicContributionRefs: readonly string[];
    basisOccurrenceRefs: readonly A02CostVersionLink[];
  }>;
export type A02ProcurementCost = CostCommon &
  Readonly<{
    kind: 'PROCUREMENT';
    procurementOccurrenceRef: string;
    procurementBindingRef: string;
    procurementReceiptRef: string | null;
  }>;
type ConfirmedCost = CostCommon &
  Readonly<{ confirmation: A02CostConfirmation }>;
export type A02LaborCost = ConfirmedCost &
  Readonly<{
    kind: 'LABOR';
    normVersionRef: string;
    rateVersionRef: string;
    quantityMode: 'COUNT_OF_OPERATIONS' | 'MEASURED_BASIS';
    normQuantity: string;
    normUnitRef: string;
    quantityUnitRef: string;
    normHoursPerUnit: string;
    complexityFactor: ExactPair;
    hourRate: string;
  }>;
type RateAuthority = Readonly<
  | { kind: 'VERSIONED_RATE'; rateVersionRef: string }
  | { kind: 'MANUAL_CONFIRMED' }
>;
export type A02FixedServiceCost = ConfirmedCost &
  Readonly<
    {
      kind: 'FIXED_SERVICE';
      amount: string;
      rateAuthority: RateAuthority;
    } & (
      | { priceBasis: 'LINE_TOTAL' }
      | { priceBasis: 'PER_CONFIRMED_UNIT'; quantity: string; unitRef: string }
    )
  >;
export type A02OverheadCost = ConfirmedCost &
  Readonly<
    {
      kind: 'OVERHEAD';
      policyVersionRef: string;
    } & (
      | { method: 'EXPLICIT_AMOUNT'; amount: string }
      | { method: 'EXPLICIT_RATE'; rateFraction: ExactPair }
    )
  >;
export type A02LogisticsCost = ConfirmedCost &
  Readonly<{
    kind: 'LOGISTICS';
    logisticsKind: 'DELIVERY' | 'PACKAGING' | 'ADDITIONAL';
    amount: string;
    conditionVersionRef: string;
  }>;
export type A02CostInput =
  | A02ProcurementCost
  | A02LaborCost
  | A02FixedServiceCost
  | A02OverheadCost
  | A02LogisticsCost;
export type A02CostAllocation = A02CostVersionLink &
  Readonly<{
    allocationRef: string;
    salesLineRef: string;
    amount: ExactPair;
    currency: 'DST';
    basisPolicyVersionRef: string;
    evidenceRef: string;
  }>;
export type A02LogisticsPlan = A02CostVersionLink &
  Readonly<{
    mode: 'SELF_PICKUP' | 'SEPARATE_LINE' | 'INCLUDED_ALLOCATIONS';
    evidenceRef: string;
    salesLineRefs: readonly string[];
  }>;
export type A02CommercialInput = Readonly<{
  kind: 'A02_COST_ALLOCATION_ONLY_V1';
  procurement: A02ProcurementInput;
  basis: A02EconomicBasis;
  costInputs: readonly A02CostInput[];
  allocations: readonly A02CostAllocation[];
  logisticsPlans: readonly A02LogisticsPlan[];
}>;
type Code =
  | 'INVALID_EXACT_INPUT'
  | 'ARITHMETIC_LIMIT'
  | 'COST_OCCURRENCE_DUPLICATE'
  | 'COST_COVERAGE_INCOMPLETE'
  | 'COST_INPUT_UNRESOLVED'
  | 'CURRENCY_OR_BASIS_MISMATCH'
  | 'ALLOCATION_MISMATCH'
  | 'LOGISTICS_PLAN_UNRESOLVED';
export class A02CommercialError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A02CommercialError';
  }
}
export type A02CommercialIssue = Readonly<{ code: Code; affectedRef: string }>;
export type A02CommercialCostLine = A02CostVersionLink &
  Readonly<{
    kind: A02CostInput['kind'];
    coveredEconomicContributionRefs: readonly string[];
    basisOccurrenceRefs: readonly A02CostVersionLink[];
    exactCost: ExactPair | null;
  }>;
export type A02CommercialResult = Readonly<{
  kind: 'A02_COST_ALLOCATION_ONLY_V1';
  algorithmVersion: typeof A02_COMMERCIAL_ALGORITHM;
  state: 'CALCULATED' | 'INCOMPLETE';
  costingRef: string;
  draftVersionRef: string;
  technicalBasisRef: string;
  sellerFinancialProfileVersionRef: string;
  costLines: readonly A02CommercialCostLine[];
  recipientCosts: readonly Readonly<{
    salesLineRef: string;
    exactCost: ExactPair | null;
  }>[];
  scope: Readonly<{
    kind: 'COST_ALLOCATION_ONLY';
    currency: 'DST';
    costBasisPolicyVersionRef: string;
    exactCost: ExactPair | null;
  }>;
  issues: readonly A02CommercialIssue[];
}>;

// Closed data extraction does not execute accessors or read inherited keys.
type Data = Record<string, unknown>;
const fail = (code: Code = 'INVALID_EXACT_INPUT'): never => {
  throw new A02CommercialError(code);
};
function peek(v: object, k: string): unknown {
  const d = Object.getOwnPropertyDescriptor(v, k);
  if (!d || !d.enumerable || !('value' in d)) return fail();
  return d.value;
}
function record(v: unknown, keys: readonly string[]): Data {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  const proto = Object.getPrototypeOf(v);
  if (
    (proto !== Object.prototype && proto !== null) ||
    Reflect.ownKeys(v).length !== keys.length
  )
    return fail();
  const d = Object.create(null) as Data;
  for (const k of keys) d[k] = peek(v, k);
  return d;
}
function tag(v: unknown, k: string): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  return peek(v, k);
}
function oneOf<const T extends readonly string[]>(
  v: unknown,
  values: T,
): T[number] {
  if (typeof v !== 'string' || !values.includes(v)) return fail();
  return v as T[number];
}
function ref(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length !== 36 ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)
  )
    return fail();
  return v;
}
function amountText(v: unknown, positive = false): string {
  if (typeof v !== 'string') return fail();
  if (v.length > MAX_DECIMAL_LENGTH) return fail('ARITHMETIC_LIMIT');
  if (
    v !== v.trim() ||
    (!positive && v === '0'
      ? false
      : !/^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(v))
  )
    return fail('COST_INPUT_UNRESOLVED');
  return v;
}
function reason(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length > 320 ||
    v !== v.trim() ||
    Array.from(v).length < 1 ||
    Array.from(v).length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)
  )
    return fail('COST_INPUT_UNRESOLVED');
  return v;
}
function utc6(v: unknown): string {
  if (typeof v !== 'string' || v.length !== 27) return fail();
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/.exec(v);
  if (!m || m[0] !== v) return fail();
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3]),
    h = Number(m[4]),
    mi = Number(m[5]),
    s = Number(m[6]);
  const days = [
    31,
    y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    y < 1 ||
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > days[mo - 1]! ||
    h > 23 ||
    mi > 59 ||
    s > 59
  )
    return fail();
  return v;
}
function list<T>(
  v: unknown,
  max: number,
  parse: (x: unknown) => T,
): readonly T[] {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype)
    return fail();
  const length = Object.getOwnPropertyDescriptor(v, 'length')?.value as unknown;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)
    return fail();
  if (length > max) return fail('ARITHMETIC_LIMIT');
  if (Reflect.ownKeys(v).length !== length + 1) return fail();
  const out: T[] = [];
  for (let i = 0; i < length; i++) out.push(parse(peek(v, String(i))));
  return Object.freeze(out);
}
function refs(v: unknown, max = A02_C_MAX_OCCURRENCES): readonly string[] {
  return list(v, max, ref);
}
const scopeKeys = [
  'costingRef',
  'draftVersionRef',
  'technicalBasisRef',
  'sellerFinancialProfileVersionRef',
  'costBasisPolicyVersionRef',
  'currency',
] as const;
const costLinkKeys = ['costOccurrenceRef', 'costVersionRef'] as const;
function dst(v: unknown): 'DST' {
  if (v === 'DST') return v;
  if (typeof v === 'string') return fail('CURRENCY_OR_BASIS_MISMATCH');
  return fail();
}
function scope(x: Data): ScopeIdentity {
  return {
    costingRef: ref(x.costingRef),
    draftVersionRef: ref(x.draftVersionRef),
    technicalBasisRef: ref(x.technicalBasisRef),
    sellerFinancialProfileVersionRef: ref(x.sellerFinancialProfileVersionRef),
    costBasisPolicyVersionRef: ref(x.costBasisPolicyVersionRef),
    currency: dst(x.currency),
  };
}
function costLink(x: Data): A02CostVersionLink {
  return {
    costOccurrenceRef: ref(x.costOccurrenceRef),
    costVersionRef: ref(x.costVersionRef),
  };
}
function link(v: unknown) {
  return Object.freeze(costLink(record(v, costLinkKeys)));
}
function parseBasis(v: unknown): A02EconomicBasis {
  const x = record(v, [
    ...scopeKeys,
    'economicContributions',
    'allocationRecipients',
  ]);
  return {
    ...scope(x),
    economicContributions: list(
      x.economicContributions,
      A02_C_MAX_OCCURRENCES,
      (v) => {
        const c = record(v, [
          'economicContributionRef',
          'kind',
          'sourceOccurrenceRefs',
        ]);
        return {
          economicContributionRef: ref(c.economicContributionRef),
          kind: oneOf(c.kind, [
            'PROCUREMENT',
            'WORK',
            'SERVICE',
            'OVERHEAD',
            'LOGISTICS',
          ] as const),
          sourceOccurrenceRefs: refs(c.sourceOccurrenceRefs),
        };
      },
    ),
    allocationRecipients: list(
      x.allocationRecipients,
      A02_C_MAX_OCCURRENCES,
      (v) => {
        const r = record(v, ['salesLineRef', 'kind']);
        return {
          salesLineRef: ref(r.salesLineRef),
          kind: oneOf(r.kind, ['STANDARD', 'DELIVERY'] as const),
        };
      },
    ),
  };
}
function parseConfirmation(v: unknown): A02CostConfirmation {
  const x = record(v, [
    ...scopeKeys,
    ...costLinkKeys,
    'receiptRef',
    'evidenceRef',
    'confirmedBy',
    'confirmedAt',
    'reason',
  ]);
  return {
    ...scope(x),
    ...costLink(x),
    receiptRef: ref(x.receiptRef),
    evidenceRef: ref(x.evidenceRef),
    confirmedBy: ref(x.confirmedBy),
    confirmedAt: utc6(x.confirmedAt),
    reason: reason(x.reason),
  };
}
const commonKeys = [
  ...costLinkKeys,
  'kind',
  'basisPolicyVersionRef',
  'currency',
  'coveredEconomicContributionRefs',
  'basisOccurrenceRefs',
] as const;
function costCommon(x: Data): CostCommon {
  return {
    ...costLink(x),
    basisPolicyVersionRef: ref(x.basisPolicyVersionRef),
    currency: dst(x.currency),
    coveredEconomicContributionRefs: refs(x.coveredEconomicContributionRefs),
    basisOccurrenceRefs: list(
      x.basisOccurrenceRefs,
      A02_C_MAX_OCCURRENCES,
      link,
    ),
  };
}
function parseRate(v: unknown): RateAuthority {
  const k = oneOf(tag(v, 'kind'), [
    'VERSIONED_RATE',
    'MANUAL_CONFIRMED',
  ] as const);
  const x = record(
    v,
    k === 'VERSIONED_RATE' ? ['kind', 'rateVersionRef'] : ['kind'],
  );
  return k === 'VERSIONED_RATE'
    ? { kind: k, rateVersionRef: ref(x.rateVersionRef) }
    : { kind: k };
}
function parseCost(v: unknown): A02CostInput {
  const kind = oneOf(tag(v, 'kind'), [
    'PROCUREMENT',
    'LABOR',
    'FIXED_SERVICE',
    'OVERHEAD',
    'LOGISTICS',
  ] as const);
  if (kind === 'PROCUREMENT') {
    const x = record(v, [
      ...commonKeys,
      'procurementOccurrenceRef',
      'procurementBindingRef',
      'procurementReceiptRef',
    ]);
    return {
      ...costCommon(x),
      kind,
      procurementOccurrenceRef: ref(x.procurementOccurrenceRef),
      procurementBindingRef: ref(x.procurementBindingRef),
      procurementReceiptRef:
        x.procurementReceiptRef === null ? null : ref(x.procurementReceiptRef),
    };
  }
  const confirmed = (x: Data) => ({
    ...costCommon(x),
    confirmation: parseConfirmation(x.confirmation),
  });
  const keys = [...commonKeys, 'confirmation'];
  if (kind === 'LABOR') {
    const x = record(v, [
      ...keys,
      'normVersionRef',
      'rateVersionRef',
      'quantityMode',
      'normQuantity',
      'normUnitRef',
      'quantityUnitRef',
      'normHoursPerUnit',
      'complexityFactor',
      'hourRate',
    ]);
    return {
      ...confirmed(x),
      kind,
      normVersionRef: ref(x.normVersionRef),
      rateVersionRef: ref(x.rateVersionRef),
      quantityMode: oneOf(x.quantityMode, [
        'COUNT_OF_OPERATIONS',
        'MEASURED_BASIS',
      ] as const),
      normQuantity: amountText(x.normQuantity, true),
      normUnitRef: ref(x.normUnitRef),
      quantityUnitRef: ref(x.quantityUnitRef),
      normHoursPerUnit: amountText(x.normHoursPerUnit),
      complexityFactor: parsePair(
        x.complexityFactor,
        true,
        'COST_INPUT_UNRESOLVED',
      ),
      hourRate: amountText(x.hourRate),
    };
  }
  if (kind === 'FIXED_SERVICE') {
    const p = oneOf(tag(v, 'priceBasis'), [
      'LINE_TOTAL',
      'PER_CONFIRMED_UNIT',
    ] as const);
    const x = record(v, [
      ...keys,
      'priceBasis',
      'amount',
      'rateAuthority',
      ...(p === 'PER_CONFIRMED_UNIT' ? ['quantity', 'unitRef'] : []),
    ]);
    const common = {
      ...confirmed(x),
      kind,
      amount: amountText(x.amount),
      rateAuthority: parseRate(x.rateAuthority),
    } as const;
    return p === 'LINE_TOTAL'
      ? { ...common, priceBasis: p }
      : {
          ...common,
          priceBasis: p,
          quantity: amountText(x.quantity, true),
          unitRef: ref(x.unitRef),
        };
  }
  if (kind === 'OVERHEAD') {
    const m = oneOf(tag(v, 'method'), [
      'EXPLICIT_AMOUNT',
      'EXPLICIT_RATE',
    ] as const);
    const x = record(v, [
      ...keys,
      'method',
      'policyVersionRef',
      m === 'EXPLICIT_AMOUNT' ? 'amount' : 'rateFraction',
    ]);
    const common = {
      ...confirmed(x),
      kind,
      policyVersionRef: ref(x.policyVersionRef),
    } as const;
    return m === 'EXPLICIT_AMOUNT'
      ? { ...common, method: m, amount: amountText(x.amount) }
      : {
          ...common,
          method: m,
          rateFraction: parsePair(
            x.rateFraction,
            false,
            'COST_INPUT_UNRESOLVED',
          ),
        };
  }
  const x = record(v, [
    ...keys,
    'logisticsKind',
    'amount',
    'conditionVersionRef',
  ]);
  return {
    ...confirmed(x),
    kind,
    logisticsKind: oneOf(x.logisticsKind, [
      'DELIVERY',
      'PACKAGING',
      'ADDITIONAL',
    ] as const),
    amount: amountText(x.amount),
    conditionVersionRef: ref(x.conditionVersionRef),
  };
}
function parseAllocation(v: unknown): A02CostAllocation {
  const x = record(v, [
    ...costLinkKeys,
    'allocationRef',
    'salesLineRef',
    'amount',
    'currency',
    'basisPolicyVersionRef',
    'evidenceRef',
  ]);
  return {
    ...costLink(x),
    allocationRef: ref(x.allocationRef),
    salesLineRef: ref(x.salesLineRef),
    amount: parsePair(x.amount, false, 'ALLOCATION_MISMATCH'),
    currency: dst(x.currency),
    basisPolicyVersionRef: ref(x.basisPolicyVersionRef),
    evidenceRef: ref(x.evidenceRef),
  };
}
function parseLogistics(v: unknown): A02LogisticsPlan {
  const x = record(v, [
    ...costLinkKeys,
    'mode',
    'evidenceRef',
    'salesLineRefs',
  ]);
  return {
    ...costLink(x),
    mode: oneOf(x.mode, [
      'SELF_PICKUP',
      'SEPARATE_LINE',
      'INCLUDED_ALLOCATIONS',
    ] as const),
    evidenceRef: ref(x.evidenceRef),
    salesLineRefs: refs(x.salesLineRefs),
  };
}

type R = Readonly<{ n: bigint; d: bigint }>;
const zero: R = { n: 0n, d: 1n };
function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    const r = a % b;
    a = b;
    b = r;
  }
  return a;
}
function parsePair(v: unknown, positive: boolean, error: Code): ExactPair {
  const x = record(v, ['numerator', 'denominator']);
  const n = x.numerator,
    d = x.denominator;
  if (typeof n !== 'string' || typeof d !== 'string') return fail(error);
  if (n.length > A02_C_MAX_RATIO_DIGITS || d.length > A02_C_MAX_RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  if (
    n !== n.trim() ||
    d !== d.trim() ||
    !/^(?:0|[1-9][0-9]*)$/.test(n) ||
    !/^[1-9][0-9]*$/.test(d) ||
    (positive && n === '0') ||
    gcd(BigInt(n), BigInt(d)) !== 1n
  )
    return fail(error);
  return Object.freeze({ numerator: n, denominator: d });
}
function bound(n: bigint, d: bigint): R {
  if (n < 0n || d <= 0n) return fail('COST_INPUT_UNRESOLVED');
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (
    n.toString().length > A02_C_MAX_RATIO_DIGITS ||
    d.toString().length > A02_C_MAX_RATIO_DIGITS
  )
    return fail('ARITHMETIC_LIMIT');
  return { n, d };
}
function ratio(v: ExactPair): R {
  return { n: BigInt(v.numerator), d: BigInt(v.denominator) };
}
function decimal(v: string): R {
  const [w, f = ''] = v.split('.');
  return bound(BigInt(w! + f), 10n ** BigInt(f.length));
}
function add(a: R, b: R): R {
  const g = gcd(a.d, b.d);
  return bound(a.n * (b.d / g) + b.n * (a.d / g), a.d * (b.d / g));
}
function multiply(a: R, b: R): R {
  return bound(a.n * b.n, a.d * b.d);
}
function equals(a: R, b: R): boolean {
  return a.n === b.n && a.d === b.d;
}
function pair(a: R | null): ExactPair | null {
  return a === null
    ? null
    : Object.freeze({ numerator: a.n.toString(), denominator: a.d.toString() });
}

function index<T>(
  values: readonly T[],
  id: (x: T) => string,
  error: Code,
): Map<string, T> {
  const found = new Map<string, T>();
  for (const value of values) {
    const key = id(value);
    if (found.has(key)) return fail(error);
    found.set(key, value);
  }
  return found;
}
function unique(values: readonly string[], error: Code): Set<string> {
  const found = new Set<string>();
  for (const v of values) {
    if (found.has(v)) return fail(error);
    found.add(v);
  }
  return found;
}
function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
function sameScope(a: ScopeIdentity, b: ScopeIdentity): void {
  if (
    a.costBasisPolicyVersionRef !== b.costBasisPolicyVersionRef ||
    a.currency !== b.currency
  )
    return fail('CURRENCY_OR_BASIS_MISMATCH');
  if (
    a.costingRef !== b.costingRef ||
    a.draftVersionRef !== b.draftVersionRef ||
    a.technicalBasisRef !== b.technicalBasisRef ||
    a.sellerFinancialProfileVersionRef !== b.sellerFinancialProfileVersionRef
  )
    return fail('COST_INPUT_UNRESOLVED');
}
function asScope(p: A02ProcurementResult): ScopeIdentity {
  return {
    costingRef: p.costingRef,
    draftVersionRef: p.draftVersionRef,
    technicalBasisRef: p.technicalBasisRef,
    sellerFinancialProfileVersionRef: p.sellerFinancialProfileVersionRef,
    costBasisPolicyVersionRef: p.costBasisPolicyVersionRef,
    currency: p.calculationCurrency,
  };
}
function ownKinds(c: A02CostInput): readonly EconomicKind[] {
  switch (c.kind) {
    case 'PROCUREMENT':
      return ['PROCUREMENT'];
    case 'LABOR':
      return ['WORK'];
    case 'FIXED_SERVICE':
      return ['WORK', 'SERVICE'];
    case 'OVERHEAD':
      return ['OVERHEAD'];
    case 'LOGISTICS':
      return ['LOGISTICS'];
  }
}
function issue(code: Code, affectedRef: string): A02CommercialIssue {
  return Object.freeze({ code, affectedRef });
}

/** Complete exact input and allocation evidence is your authority-side
 * responsibility. A CALCULATED result means the owned synthetic cost scope
 * and exact recipient allocations reconcile; it does not mean sellable coverage
 * (§5.3), sales pricing, readiness or even authorization to expose amounts.
 */
export function calculateA02CommercialCosting(
  input: unknown,
): A02CommercialResult {
  try {
    return calculate(input);
  } catch (e) {
    if (e instanceof A02CommercialError) throw e;
    if (e instanceof A02ProcurementError) {
      if (
        e.code === 'ARITHMETIC_LIMIT' ||
        e.code === 'INVALID_EXACT_INPUT' ||
        e.code === 'COST_OCCURRENCE_DUPLICATE' ||
        e.code === 'COST_COVERAGE_INCOMPLETE'
      )
        return fail(e.code);
      return fail('COST_INPUT_UNRESOLVED');
    }
    return fail();
  }
}
function calculate(raw: unknown): A02CommercialResult {
  const x = record(raw, [
    'kind',
    'procurement',
    'basis',
    'costInputs',
    'allocations',
    'logisticsPlans',
  ]);
  const kind = oneOf(x.kind, ['A02_COST_ALLOCATION_ONLY_V1'] as const);
  const basis = parseBasis(x.basis),
    costs = list(x.costInputs, A02_C_MAX_OCCURRENCES, parseCost),
    allocations = list(x.allocations, A02_C_MAX_ALLOCATIONS, parseAllocation),
    plans = list(x.logisticsPlans, A02_C_MAX_OCCURRENCES, parseLogistics);
  const procurement = calculateA02Procurement(x.procurement),
    auth = asScope(procurement);
  sameScope(basis, auth);
  if (
    !basis.economicContributions.length ||
    !basis.allocationRecipients.length ||
    !costs.length
  )
    return fail('COST_COVERAGE_INCOMPLETE');
  const econ = index(
    basis.economicContributions,
    (x) => x.economicContributionRef,
    'COST_OCCURRENCE_DUPLICATE',
  );
  const recipients = index(
    basis.allocationRecipients,
    (x) => x.salesLineRef,
    'ALLOCATION_MISMATCH',
  );
  const costMap = index(
    costs,
    (x) => x.costOccurrenceRef,
    'COST_OCCURRENCE_DUPLICATE',
  );
  unique(
    costs.map((x) => x.costVersionRef),
    'COST_OCCURRENCE_DUPLICATE',
  );
  const procMap = index(
    procurement.lines,
    (x) => x.occurrenceRef,
    'COST_OCCURRENCE_DUPLICATE',
  );
  const procurementOrigins = new Set<string>();
  for (const source of econ.values()) {
    if (!source.sourceOccurrenceRefs.length)
      return fail('COST_COVERAGE_INCOMPLETE');
    unique(source.sourceOccurrenceRefs, 'COST_OCCURRENCE_DUPLICATE');
    if (source.kind === 'PROCUREMENT') {
      if (
        source.sourceOccurrenceRefs.length !== 1 ||
        source.sourceOccurrenceRefs[0] !== source.economicContributionRef ||
        !procMap.has(source.economicContributionRef)
      )
        return fail('COST_COVERAGE_INCOMPLETE');
      procurementOrigins.add(source.economicContributionRef);
    }
  }
  if (!sameSet(procurementOrigins, new Set(procMap.keys())))
    return fail('COST_COVERAGE_INCOMPLETE');
  const owned = new Set<string>(),
    receiptIds = new Set<string>(),
    procCosts = new Set<string>();
  // The independently enumerated economic contributions, not labels created by
  // a cost row, define completeness. Sharing a technical origin does not mean
  // sharing an economic contribution (material and work can be distinct).
  for (const cost of costs) {
    if (
      cost.currency !== basis.currency ||
      cost.basisPolicyVersionRef !== basis.costBasisPolicyVersionRef
    )
      return fail('CURRENCY_OR_BASIS_MISMATCH');
    const covered = unique(
      cost.coveredEconomicContributionRefs,
      'COST_OCCURRENCE_DUPLICATE',
    );
    if (!covered.size || (cost.kind !== 'FIXED_SERVICE' && covered.size !== 1))
      return fail('COST_INPUT_UNRESOLVED');
    for (const id of covered) {
      const expected = econ.get(id);
      if (owned.has(id)) return fail('COST_OCCURRENCE_DUPLICATE');
      if (!expected || !ownKinds(cost).includes(expected.kind))
        return fail('COST_COVERAGE_INCOMPLETE');
      owned.add(id);
    }
    if (cost.kind === 'PROCUREMENT') {
      const src = procMap.get(cost.procurementOccurrenceRef);
      if (
        !src ||
        !covered.has(cost.procurementOccurrenceRef) ||
        src.bindingRef !== cost.procurementBindingRef ||
        src.receiptRef !== cost.procurementReceiptRef
      )
        return fail('COST_INPUT_UNRESOLVED');
      if (procCosts.has(cost.procurementOccurrenceRef))
        return fail('COST_OCCURRENCE_DUPLICATE');
      procCosts.add(cost.procurementOccurrenceRef);
    } else {
      const r = cost.confirmation;
      sameScope(r, basis);
      if (
        r.costOccurrenceRef !== cost.costOccurrenceRef ||
        r.costVersionRef !== cost.costVersionRef
      )
        return fail('COST_INPUT_UNRESOLVED');
      if (receiptIds.has(r.receiptRef))
        return fail('COST_OCCURRENCE_DUPLICATE');
      receiptIds.add(r.receiptRef);
    }
  }
  if (
    !sameSet(owned, new Set(econ.keys())) ||
    !sameSet(procCosts, new Set(procMap.keys()))
  )
    return fail('COST_COVERAGE_INCOMPLETE');
  for (const cost of costs) {
    if (cost.kind === 'OVERHEAD' && cost.method === 'EXPLICIT_RATE') {
      if (!cost.basisOccurrenceRefs.length)
        return fail('COST_INPUT_UNRESOLVED');
      unique(
        cost.basisOccurrenceRefs.map((x) => x.costOccurrenceRef),
        'COST_INPUT_UNRESOLVED',
      );
      for (const base of cost.basisOccurrenceRefs) {
        const source = costMap.get(base.costOccurrenceRef);
        if (
          !source ||
          source.kind === 'OVERHEAD' ||
          source.costVersionRef !== base.costVersionRef
        )
          return fail('COST_INPUT_UNRESOLVED');
      }
    } else if (cost.basisOccurrenceRefs.length)
      return fail('COST_INPUT_UNRESOLVED');
  }
  const exact = new Map<string, R | null>(),
    issues: A02CommercialIssue[] = [];
  for (const cost of costs) {
    let value: R | null;
    switch (cost.kind) {
      case 'PROCUREMENT': {
        const src = procMap.get(cost.procurementOccurrenceRef)!;
        if (src.state === 'CALCULATED' && src.result) {
          const contribution = src.result.contribution;
          if (
            contribution.economicContributionRef !==
              cost.procurementOccurrenceRef ||
            contribution.contributionRef !== cost.procurementBindingRef ||
            contribution.basisPolicyRef !== basis.costBasisPolicyVersionRef ||
            contribution.currency.code !== basis.currency ||
            typeof contribution.exactCost === 'string'
          )
            return fail('COST_INPUT_UNRESOLVED');
          value = ratio(
            parsePair(contribution.exactCost, true, 'COST_INPUT_UNRESOLVED'),
          );
        } else {
          value = null;
          issues.push(
            issue(
              src.issues.some((i) => i.code === 'ARITHMETIC_LIMIT')
                ? 'ARITHMETIC_LIMIT'
                : 'COST_INPUT_UNRESOLVED',
              cost.costOccurrenceRef,
            ),
          );
        }
        break;
      }
      case 'LABOR':
        if (
          cost.normUnitRef !== cost.quantityUnitRef ||
          (cost.quantityMode === 'COUNT_OF_OPERATIONS' &&
            !/^[1-9][0-9]*$/.test(cost.normQuantity))
        )
          return fail('COST_INPUT_UNRESOLVED');
        value = multiply(
          multiply(
            multiply(
              decimal(cost.normQuantity),
              decimal(cost.normHoursPerUnit),
            ),
            ratio(cost.complexityFactor),
          ),
          decimal(cost.hourRate),
        );
        break;
      case 'FIXED_SERVICE':
        value =
          cost.priceBasis === 'LINE_TOTAL'
            ? decimal(cost.amount)
            : multiply(decimal(cost.quantity), decimal(cost.amount));
        break;
      case 'LOGISTICS':
        value = decimal(cost.amount);
        break;
      case 'OVERHEAD':
        if (cost.method === 'EXPLICIT_RATE') continue;
        value = decimal(cost.amount);
        break;
    }
    exact.set(cost.costOccurrenceRef, value);
  }
  // Basis links do not own any referenced economic contributions a second time.
  // All component costs are computed first; only exact non-overhead versions
  // can form a rate base; no recursive operation or implicit aggregate.
  for (const cost of costs)
    if (cost.kind === 'OVERHEAD' && cost.method === 'EXPLICIT_RATE') {
      let base = zero,
        unresolved = false;
      for (const link of cost.basisOccurrenceRefs) {
        const value = exact.get(link.costOccurrenceRef);
        if (value === null || value === undefined) {
          unresolved = true;
          continue;
        }
        base = add(base, value);
      }
      if (unresolved) {
        exact.set(cost.costOccurrenceRef, null);
        issues.push(issue('COST_INPUT_UNRESOLVED', cost.costOccurrenceRef));
      } else
        exact.set(
          cost.costOccurrenceRef,
          multiply(base, ratio(cost.rateFraction)),
        );
    }
  // No known-line sum may be reported as the complete cost if the upstream
  // procurement-only scope had any unresolved result or bounded-total error.
  if (procurement.state === 'INCOMPLETE' && !issues.length)
    issues.push(
      issue(
        procurement.issues.some((i) => i.code === 'ARITHMETIC_LIMIT')
          ? 'ARITHMETIC_LIMIT'
          : 'COST_INPUT_UNRESOLVED',
        basis.draftVersionRef,
      ),
    );
  const allocByCost = new Map<string, A02CostAllocation[]>(),
    allocByRecipient = new Map<string, A02CostAllocation[]>();
  unique(
    allocations.map((x) => x.allocationRef),
    'ALLOCATION_MISMATCH',
  );
  const allocationPairs = new Set<string>();
  for (const a of allocations) {
    const c = costMap.get(a.costOccurrenceRef);
    if (
      !c ||
      c.costVersionRef !== a.costVersionRef ||
      !recipients.has(a.salesLineRef)
    )
      return fail('ALLOCATION_MISMATCH');
    if (
      a.currency !== basis.currency ||
      a.basisPolicyVersionRef !== basis.costBasisPolicyVersionRef
    )
      return fail('CURRENCY_OR_BASIS_MISMATCH');
    const key = a.costOccurrenceRef + ':' + a.salesLineRef;
    if (allocationPairs.has(key)) return fail('ALLOCATION_MISMATCH');
    allocationPairs.add(key);
    const byCost = allocByCost.get(a.costOccurrenceRef) ?? [];
    byCost.push(a);
    allocByCost.set(a.costOccurrenceRef, byCost);
    const byRecipient = allocByRecipient.get(a.salesLineRef) ?? [];
    byRecipient.push(a);
    allocByRecipient.set(a.salesLineRef, byRecipient);
  }
  for (const c of costs) {
    const allocations = allocByCost.get(c.costOccurrenceRef);
    if (!allocations?.length) return fail('ALLOCATION_MISMATCH');
    const expected = exact.get(c.costOccurrenceRef);
    if (expected === undefined) return fail('COST_INPUT_UNRESOLVED');
    if (expected === null) continue;
    let summed = zero;
    for (const a of allocations) summed = add(summed, ratio(a.amount));
    if (!equals(summed, expected)) return fail('ALLOCATION_MISMATCH');
  }
  for (const recipient of recipients.values())
    if (!allocByRecipient.get(recipient.salesLineRef)?.length)
      return fail('ALLOCATION_MISMATCH');
  const planMap = index(
      plans,
      (x) => x.costOccurrenceRef,
      'LOGISTICS_PLAN_UNRESOLVED',
    ),
    deliveryPlans = new Map<string, Set<string>>();
  for (const p of plans) {
    const cost = costMap.get(p.costOccurrenceRef);
    if (
      !cost ||
      cost.kind !== 'LOGISTICS' ||
      p.costVersionRef !== cost.costVersionRef
    )
      return fail('LOGISTICS_PLAN_UNRESOLVED');
    const targets = unique(p.salesLineRefs, 'LOGISTICS_PLAN_UNRESOLVED');
    const actual = allocByCost.get(cost.costOccurrenceRef)!;
    if (
      !targets.size ||
      !sameSet(targets, new Set(actual.map((a) => a.salesLineRef)))
    )
      return fail('LOGISTICS_PLAN_UNRESOLVED');
    if (p.mode === 'SEPARATE_LINE') {
      if (cost.logisticsKind !== 'DELIVERY' || targets.size !== 1)
        return fail('LOGISTICS_PLAN_UNRESOLVED');
      const ref = [...targets][0]!;
      if (recipients.get(ref)?.kind !== 'DELIVERY')
        return fail('LOGISTICS_PLAN_UNRESOLVED');
      // Independent delivery occurrences may explicitly share this dedicated
      // recipient; each has its own cost identity, plan and full allocation.
      const existing = deliveryPlans.get(ref) ?? new Set<string>();
      existing.add(cost.costOccurrenceRef);
      deliveryPlans.set(ref, existing);
    } else {
      if (
        p.mode === 'SELF_PICKUP' &&
        (cost.logisticsKind !== 'DELIVERY' || cost.amount !== '0')
      )
        return fail('LOGISTICS_PLAN_UNRESOLVED');
      for (const ref of targets)
        if (recipients.get(ref)?.kind !== 'STANDARD')
          return fail('LOGISTICS_PLAN_UNRESOLVED');
    }
  }
  for (const c of costs)
    if (c.kind === 'LOGISTICS' && !planMap.has(c.costOccurrenceRef))
      return fail('LOGISTICS_PLAN_UNRESOLVED');
  for (const r of recipients.values())
    if (r.kind === 'DELIVERY') {
      const valid = deliveryPlans.get(r.salesLineRef);
      if (
        !valid ||
        !sameSet(
          valid,
          new Set(
            allocByRecipient
              .get(r.salesLineRef)!
              .map((a) => a.costOccurrenceRef),
          ),
        )
      )
        return fail('LOGISTICS_PLAN_UNRESOLVED');
    }
  const recipientCosts = basis.allocationRecipients.map((r) => {
    const a = allocByRecipient.get(r.salesLineRef)!;
    // Incomplete cost inputs must not create useful recipient costs from a
    // guessed allocation. Unaffected independently verified recipients retain
    // their exact known values; complete scope stays unavailable.
    const incomplete = a.some((v) => exact.get(v.costOccurrenceRef) === null);
    let total = zero;
    if (!incomplete) {
      for (const portion of a) total = add(total, ratio(portion.amount));
      // A zero share of a positive cost is not an explicit zero-valued
      // economic basis. Truly zero recipients need a confirmed own zero cost
      // input and its actual allocation, not solely zero-valued split shares.
      if (
        total.n === 0n &&
        !a.some((portion) => exact.get(portion.costOccurrenceRef)?.n === 0n)
      )
        return fail('ALLOCATION_MISMATCH');
    }
    return Object.freeze({
      salesLineRef: r.salesLineRef,
      exactCost: pair(incomplete ? null : total),
    });
  });
  let total: R | null = null;
  if (!issues.length) {
    total = zero;
    for (const c of costs) {
      const n = exact.get(c.costOccurrenceRef);
      if (n === null || n === undefined) return fail('COST_INPUT_UNRESOLVED');
      total = add(total, n);
    }
    let recipientsTotal = zero;
    for (const c of recipientCosts) {
      if (c.exactCost === null) return fail('ALLOCATION_MISMATCH');
      recipientsTotal = add(recipientsTotal, ratio(c.exactCost));
    }
    if (!equals(total, recipientsTotal)) return fail('ALLOCATION_MISMATCH');
  }
  return Object.freeze({
    kind,
    algorithmVersion: A02_COMMERCIAL_ALGORITHM,
    state: total === null ? 'INCOMPLETE' : 'CALCULATED',
    costingRef: basis.costingRef,
    draftVersionRef: basis.draftVersionRef,
    technicalBasisRef: basis.technicalBasisRef,
    sellerFinancialProfileVersionRef: basis.sellerFinancialProfileVersionRef,
    costLines: Object.freeze(
      costs.map((c) =>
        Object.freeze({
          costOccurrenceRef: c.costOccurrenceRef,
          costVersionRef: c.costVersionRef,
          kind: c.kind,
          coveredEconomicContributionRefs: c.coveredEconomicContributionRefs,
          basisOccurrenceRefs: c.basisOccurrenceRefs,
          exactCost: pair(exact.get(c.costOccurrenceRef) ?? null),
        }),
      ),
    ),
    recipientCosts: Object.freeze(recipientCosts),
    scope: Object.freeze({
      kind: 'COST_ALLOCATION_ONLY' as const,
      currency: basis.currency,
      costBasisPolicyVersionRef: basis.costBasisPolicyVersionRef,
      exactCost: pair(total),
    }),
    issues: Object.freeze(issues),
  });
}
