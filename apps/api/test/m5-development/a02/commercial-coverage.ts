/**
 * A02-C2 LOCAL pure §5.3 fixture coverage, composed with actual C1 pure cost
 * allocation. Cost ownership, sellable contribution identity, confirmed
 * portion partition and presentation membership remain distinct. All source
 * facts/confirmations are independently trusted synthetic fixture inputs; this
 * cannot authenticate an actor, receipt, source currentness, seller or M4 basis.
 * Narrow procurement-bearing profile: each required purchase has an exact
 * confirmed MATERIAL contribution (direct or included); cost-only/excluded
 * purchased materials, service-only inputs and wider bundle source identity
 * require a separately agreed authoritative basis, never fake procurement.
 * FINISHED_PRODUCT is an independently confirmed distinct sellable anchor
 * over known technical provenance, not another cost or an inferred BOM.
 * No price, sale rounding, tax, margin, PDF, readiness, persistence or live API.
 */
import type { ExactPair } from '../../../src/pricing/synthetic-rational-costing.js';
import {
  validateSyntheticEconomicCoverage,
  SyntheticEconomicCoverageError,
  type CoveragePortion,
  type SyntheticCommercialBasis,
  type SyntheticConfirmedPortion,
  type SyntheticCoverageInput,
  type SyntheticCoverageResult,
  type SyntheticSalesLine,
  type SyntheticSellableContribution,
} from '../../../src/pricing/synthetic-economic-coverage.js';
import {
  calculateA02CommercialCosting,
  A02CommercialError,
  type A02CommercialInput,
  type A02CommercialResult,
  type A02CostVersionLink,
} from './commercial.js';
export const A02_C2_ALGORITHM =
  'A02_COST_AND_SELLABLE_COVERAGE_RATIONAL_V1' as const;
export const A02_C2_MAX_CONTRIBUTIONS = 64;
export const A02_C2_MAX_PORTIONS = 128;
export const A02_C2_MAX_LINES = 32;
const RATIO_DIGITS = 4096;
type Scope = Readonly<{
  costingRef: string;
  draftVersionRef: string;
  technicalBasisRef: string;
  sellerFinancialProfileVersionRef: string;
  costBasisPolicyVersionRef: string;
  currency: 'DST';
}>;
export type A02SellableCostOrigin = Readonly<
  | ({ kind: 'COST_OWNED' } & A02CostVersionLink)
  | {
      kind: 'CONFIRMED_FINISHED_PRODUCT';
      evidenceRef: string;
      confirmedBy: string;
      confirmedAt: string;
      reason: string;
    }
>;
export type A02SellableContribution = SyntheticSellableContribution &
  Readonly<{ costOrigin: A02SellableCostOrigin }>;
export type A02SellableBasis = Scope &
  Readonly<{
    technicalOccurrences: SyntheticCommercialBasis['technicalOccurrences'];
    contributions: readonly A02SellableContribution[];
  }>;
export type A02ExplicitCoverage = Readonly<{
  kind: 'EXPLICIT';
  basis: A02SellableBasis;
  commercialCoveragePlan: Scope &
    Readonly<{ portions: readonly CoveragePortion[] }>;
  salesLines: SyntheticCoverageInput['salesLines'];
  sections: SyntheticCoverageInput['sections'];
  quoteGroups: SyntheticCoverageInput['quoteGroups'];
  projections: SyntheticCoverageInput['projections'];
}>;
export type A02UnknownCoverage = Readonly<{
  kind: 'UNKNOWN';
  scope: Scope;
  reason: string;
  evidenceRef: string;
}>;
export type A02CommercialCoverageInput = Readonly<{
  kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1';
  costing: A02CommercialInput;
  coverage: A02ExplicitCoverage | A02UnknownCoverage;
}>;
type Code = A02CommercialError['code'] | 'SALES_LINE_COVERAGE_MISMATCH';
export class A02CommercialCoverageError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A02CommercialCoverageError';
  }
}
export type A02CoverageIssue = Readonly<{ code: Code; affectedRef: string }>;
export type A02BoundPortion = SyntheticConfirmedPortion &
  Readonly<{
    economicOccurrenceRef: string;
    costOrigin: A02SellableCostOrigin;
  }>;
type ExactView = Readonly<{
  salesLineRefs: readonly string[];
  exactCost: ExactPair | null;
}>;
export type A02ValidatedCoverage = Readonly<{
  coveredContributionRefs: readonly string[];
  additiveSalesLineRefs: readonly string[];
  portions: readonly A02BoundPortion[];
  sections: readonly (ExactView & Readonly<{ sectionRef: string }>)[];
  quoteGroups: readonly (ExactView & Readonly<{ quoteGroupRef: string }>)[];
  projections: readonly (ExactView &
    Readonly<{ projectionRef: string; kind: 'NON_ADDITIVE' }>)[];
}>;
export type A02CommercialCoverageResult = Readonly<{
  kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1';
  algorithmVersion: typeof A02_C2_ALGORITHM;
  state: 'CALCULATED' | 'INCOMPLETE';
  costResult: A02CommercialResult;
  coverageState: 'VALIDATED' | 'UNKNOWN';
  coverage: A02ValidatedCoverage | null;
  scope: Readonly<{
    kind: 'COST_AND_SELLABLE_COVERAGE_ONLY';
    currency: 'DST';
    costBasisPolicyVersionRef: string;
    exactCost: ExactPair | null;
  }>;
  issues: readonly A02CoverageIssue[];
}>;

type Data = Record<string, unknown>;
const fail = (code: Code = 'INVALID_EXACT_INPUT'): never => {
  throw new A02CommercialCoverageError(code);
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
  const out = Object.create(null) as Data;
  for (const k of keys) out[k] = peek(v, k);
  return out;
}
function tag(v: unknown, k: string): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  return peek(v, k);
}
function own(v: unknown, k: string): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  return Object.hasOwn(v, k);
}
function choose<const T extends readonly string[]>(
  v: unknown,
  choices: T,
): T[number] {
  if (typeof v !== 'string' || !choices.includes(v)) return fail();
  return v as T[number];
}
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function ref(v: unknown): string {
  if (typeof v !== 'string' || v.length !== 36 || !uuid.test(v)) return fail();
  return v;
}
function unit(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v !== v.trim() ||
    !(
      (v.length === 36 && uuid.test(v)) ||
      (v.length <= 32 && /^[A-Z][A-Z0-9_]*$/.test(v))
    )
  )
    return fail();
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
    return fail();
  return v;
}
function instant(v: unknown): string {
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
  const n = Object.getOwnPropertyDescriptor(v, 'length')?.value as unknown;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return fail();
  if (n > max) return fail('ARITHMETIC_LIMIT');
  if (Reflect.ownKeys(v).length !== n + 1) return fail();
  const a: T[] = [];
  for (let i = 0; i < n; i++) a.push(parse(peek(v, String(i))));
  return Object.freeze(a);
}
const refs = (v: unknown, max = A02_C2_MAX_PORTIONS) => list(v, max, ref);
const scopeKeys = [
  'costingRef',
  'draftVersionRef',
  'technicalBasisRef',
  'sellerFinancialProfileVersionRef',
  'costBasisPolicyVersionRef',
  'currency',
] as const;
function scope(x: Data): Scope {
  if (x.currency !== 'DST')
    return fail(
      typeof x.currency === 'string'
        ? 'CURRENCY_OR_BASIS_MISMATCH'
        : 'INVALID_EXACT_INPUT',
    );
  return Object.freeze({
    costingRef: ref(x.costingRef),
    draftVersionRef: ref(x.draftVersionRef),
    technicalBasisRef: ref(x.technicalBasisRef),
    sellerFinancialProfileVersionRef: ref(x.sellerFinancialProfileVersionRef),
    costBasisPolicyVersionRef: ref(x.costBasisPolicyVersionRef),
    currency: 'DST',
  });
}
function sameScope(a: Scope, b: Scope): void {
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
    return fail('SALES_LINE_COVERAGE_MISMATCH');
}
function resultScope(r: A02CommercialResult): Scope {
  return {
    costingRef: r.costingRef,
    draftVersionRef: r.draftVersionRef,
    technicalBasisRef: r.technicalBasisRef,
    sellerFinancialProfileVersionRef: r.sellerFinancialProfileVersionRef,
    costBasisPolicyVersionRef: r.scope.costBasisPolicyVersionRef,
    currency: r.scope.currency,
  };
}
function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}
type R = Readonly<{ n: bigint; d: bigint }>;
const zero: R = { n: 0n, d: 1n };
function bounded(n: bigint, d: bigint): R {
  if (n < 0n || d <= 0n) return fail('SALES_LINE_COVERAGE_MISMATCH');
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (n.toString().length > RATIO_DIGITS || d.toString().length > RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  return { n, d };
}
function exact(v: unknown, positive = true): ExactPair {
  const x = record(v, ['numerator', 'denominator']);
  const n = x.numerator,
    d = x.denominator;
  if (typeof n !== 'string' || typeof d !== 'string') return fail();
  if (n.length > RATIO_DIGITS || d.length > RATIO_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  if (
    n !== n.trim() ||
    d !== d.trim() ||
    !/^(?:0|[1-9][0-9]*)$/.test(n) ||
    !/^[1-9][0-9]*$/.test(d) ||
    (positive && n === '0') ||
    gcd(BigInt(n), BigInt(d)) !== 1n
  )
    return fail('SALES_LINE_COVERAGE_MISMATCH');
  return Object.freeze({ numerator: n, denominator: d });
}
function positiveDecimal(v: unknown): string {
  if (typeof v !== 'string') return fail();
  if (v.length > 64) return fail('ARITHMETIC_LIMIT');
  if (
    v !== v.trim() ||
    !/^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(v)
  )
    return fail('SALES_LINE_COVERAGE_MISMATCH');
  return v;
}
function decimal(v: string): R {
  const [w, f = ''] = positiveDecimal(v).split('.');
  return bounded(BigInt(w! + f), 10n ** BigInt(f.length));
}
function ratio(v: ExactPair): R {
  return { n: BigInt(v.numerator), d: BigInt(v.denominator) };
}
function add(a: R, b: R): R {
  const g = gcd(a.d, b.d);
  return bounded(a.n * (b.d / g) + b.n * (a.d / g), a.d * (b.d / g));
}
function same(a: R, b: R): boolean {
  return a.n === b.n && a.d === b.d;
}
function pair(v: R | null): ExactPair | null {
  return v === null
    ? null
    : Object.freeze({ numerator: v.n.toString(), denominator: v.d.toString() });
}

// Snapshot the exact C1 input as own JSON-like data once. The existing strict C1
// parser runs on this detached value. Cross-checks below never re-read caller
// properties/proxy traps after that validation. Bounds preserve the existing
// 32-row/128-allocation fixture while refusing arbitrary object graphs.
function detachCosting(v: unknown): unknown {
  let nodes = 0,
    chars = 0;
  function copy(x: unknown, depth: number): unknown {
    if (++nodes > 32768 || depth > 16) return fail('ARITHMETIC_LIMIT');
    if (typeof x === 'string') {
      chars += x.length;
      if (x.length > RATIO_DIGITS || chars > 2_000_000)
        return fail('ARITHMETIC_LIMIT');
      return x;
    }
    if (x === null || typeof x === 'boolean') return x;
    if (typeof x === 'number') {
      if (!Number.isSafeInteger(x)) return fail();
      return x;
    }
    if (!x || typeof x !== 'object') return fail();
    if (Array.isArray(x)) return list(x, 128, (v) => copy(v, depth + 1));
    const proto = Object.getPrototypeOf(x);
    if (proto !== Object.prototype && proto !== null) return fail();
    const keys = Reflect.ownKeys(x);
    if (keys.length > 32) return fail('ARITHMETIC_LIMIT');
    const out = Object.create(null) as Data;
    for (const k of keys) {
      if (typeof k !== 'string' || k.length > 64) return fail();
      out[k] = copy(peek(x, k), depth + 1);
    }
    return Object.freeze(out);
  }
  return copy(v, 0);
}

function parentConfirmation(x: Data) {
  return {
    coverageEvidenceRef: ref(x.coverageEvidenceRef),
    confirmedBy: ref(x.confirmedBy),
    confirmedAt: instant(x.confirmedAt),
  };
}
function costOrigin(v: unknown): A02SellableCostOrigin {
  const kind = choose(tag(v, 'kind'), [
    'COST_OWNED',
    'CONFIRMED_FINISHED_PRODUCT',
  ] as const);
  if (kind === 'COST_OWNED') {
    const x = record(v, ['kind', 'costOccurrenceRef', 'costVersionRef']);
    return Object.freeze({
      kind,
      costOccurrenceRef: ref(x.costOccurrenceRef),
      costVersionRef: ref(x.costVersionRef),
    });
  }
  const x = record(v, [
    'kind',
    'evidenceRef',
    'confirmedBy',
    'confirmedAt',
    'reason',
  ]);
  return Object.freeze({
    kind,
    evidenceRef: ref(x.evidenceRef),
    confirmedBy: ref(x.confirmedBy),
    confirmedAt: instant(x.confirmedAt),
    reason: reason(x.reason),
  });
}
function parseConversion(
  v: unknown,
): NonNullable<CoveragePortion['conversion']> {
  const x = record(v, [
    'coverageEvidenceRef',
    'confirmedBy',
    'confirmedAt',
    'saleUnit',
    'saleUnitsPerConfirmedUnit',
  ]);
  return Object.freeze({
    ...parentConfirmation(x),
    saleUnit: unit(x.saleUnit),
    saleUnitsPerConfirmedUnit: exact(x.saleUnitsPerConfirmedUnit),
  });
}
function parsePortion(v: unknown, confirmed: false): CoveragePortion;
function parsePortion(v: unknown, confirmed: true): SyntheticConfirmedPortion;
function parsePortion(
  v: unknown,
  confirmed: boolean,
): CoveragePortion | SyntheticConfirmedPortion {
  const hasConversion = own(v, 'conversion');
  const keys = [
    'portionRef',
    'contributionRef',
    'exactQuantity',
    'confirmedUnit',
    'treatment',
    'salesLineRef',
    'coverageEvidenceRef',
    'confirmedBy',
    'confirmedAt',
    ...(hasConversion ? ['conversion'] : []),
    ...(confirmed ? ['startQuantity'] : []),
  ];
  const x = record(v, keys);
  const portion = {
    ...parentConfirmation(x),
    portionRef: ref(x.portionRef),
    contributionRef: ref(x.contributionRef),
    exactQuantity: exact(x.exactQuantity),
    confirmedUnit: unit(x.confirmedUnit),
    treatment: choose(x.treatment, [
      'DIRECT_PRICED',
      'INCLUDED_IN_BUNDLE',
    ] as const),
    salesLineRef: ref(x.salesLineRef),
    ...(hasConversion ? { conversion: parseConversion(x.conversion) } : {}),
  };
  return confirmed
    ? Object.freeze({
        ...portion,
        startQuantity: exact(x.startQuantity, false),
      })
    : Object.freeze(portion);
}
function parseContribution(v: unknown): A02SellableContribution {
  const x = record(v, [
    'sellableContributionRef',
    'economicOccurrenceRef',
    'kind',
    'sourceOccurrenceRefs',
    'exactQuantity',
    'confirmedUnit',
    'confirmedPortions',
    'costOrigin',
  ]);
  return Object.freeze({
    sellableContributionRef: ref(x.sellableContributionRef),
    economicOccurrenceRef: ref(x.economicOccurrenceRef),
    kind: choose(x.kind, [
      'MATERIAL',
      'FINISHED_PRODUCT',
      'WORK',
      'SERVICE',
    ] as const),
    sourceOccurrenceRefs: refs(
      x.sourceOccurrenceRefs,
      A02_C2_MAX_CONTRIBUTIONS,
    ),
    exactQuantity: exact(x.exactQuantity),
    confirmedUnit: unit(x.confirmedUnit),
    confirmedPortions: list(x.confirmedPortions, A02_C2_MAX_PORTIONS, (v) =>
      parsePortion(v, true),
    ),
    costOrigin: costOrigin(x.costOrigin),
  });
}
function parseBasis(v: unknown): A02SellableBasis {
  const x = record(v, [...scopeKeys, 'technicalOccurrences', 'contributions']);
  const contributions = list(
    x.contributions,
    A02_C2_MAX_CONTRIBUTIONS,
    parseContribution,
  );
  if (
    contributions.reduce((n, c) => n + c.confirmedPortions.length, 0) >
    A02_C2_MAX_PORTIONS
  )
    return fail('ARITHMETIC_LIMIT');
  return Object.freeze({
    ...scope(x),
    technicalOccurrences: list(
      x.technicalOccurrences,
      A02_C2_MAX_CONTRIBUTIONS,
      (v) => {
        const o = record(v, ['occurrenceRef', 'sellableContributionRefs']);
        return Object.freeze({
          occurrenceRef: ref(o.occurrenceRef),
          sellableContributionRefs: refs(
            o.sellableContributionRefs,
            A02_C2_MAX_CONTRIBUTIONS,
          ),
        });
      },
    ),
    contributions,
  });
}
function parseSalesLine(v: unknown): SyntheticSalesLine {
  const x = record(v, [
    'salesLineRef',
    'sectionRef',
    'sourceOccurrenceRefs',
    'saleQuantity',
    'saleUnit',
    'kind',
  ]);
  return Object.freeze({
    salesLineRef: ref(x.salesLineRef),
    sectionRef: ref(x.sectionRef),
    sourceOccurrenceRefs: refs(
      x.sourceOccurrenceRefs,
      A02_C2_MAX_CONTRIBUTIONS,
    ),
    saleQuantity: positiveDecimal(x.saleQuantity),
    saleUnit: unit(x.saleUnit),
    kind: choose(x.kind, ['DIRECT', 'BUNDLE'] as const),
  });
}
function parseExplicit(v: unknown): A02ExplicitCoverage {
  const x = record(v, [
    'kind',
    'basis',
    'commercialCoveragePlan',
    'salesLines',
    'sections',
    'quoteGroups',
    'projections',
  ]);
  const p = record(x.commercialCoveragePlan, [...scopeKeys, 'portions']);
  return Object.freeze({
    kind: 'EXPLICIT',
    basis: parseBasis(x.basis),
    commercialCoveragePlan: Object.freeze({
      ...scope(p),
      portions: list(p.portions, A02_C2_MAX_PORTIONS, (v) =>
        parsePortion(v, false),
      ),
    }),
    salesLines: list(x.salesLines, A02_C2_MAX_LINES, parseSalesLine),
    sections: list(x.sections, A02_C2_MAX_LINES, (v) => {
      const s = record(v, ['sectionRef', 'salesLineRefs']);
      return Object.freeze({
        sectionRef: ref(s.sectionRef),
        salesLineRefs: refs(s.salesLineRefs, A02_C2_MAX_LINES),
      });
    }),
    quoteGroups: list(x.quoteGroups, A02_C2_MAX_LINES, (v) => {
      const q = record(v, ['quoteGroupRef', 'sectionRefs']);
      return Object.freeze({
        quoteGroupRef: ref(q.quoteGroupRef),
        sectionRefs: refs(q.sectionRefs, A02_C2_MAX_LINES),
      });
    }),
    projections: list(x.projections, A02_C2_MAX_LINES, (v) => {
      const p = record(v, ['projectionRef', 'salesLineRefs']);
      return Object.freeze({
        projectionRef: ref(p.projectionRef),
        salesLineRefs: refs(p.salesLineRefs, A02_C2_MAX_LINES),
      });
    }),
  });
}
function parseUnknown(v: unknown): A02UnknownCoverage {
  const x = record(v, ['kind', 'scope', 'reason', 'evidenceRef']);
  return Object.freeze({
    kind: 'UNKNOWN',
    scope: scope(record(x.scope, scopeKeys)),
    reason: reason(x.reason),
    evidenceRef: ref(x.evidenceRef),
  });
}

function index<T>(values: readonly T[], key: (v: T) => string): Map<string, T> {
  const found = new Map<string, T>();
  for (const v of values) {
    const id = key(v);
    if (found.has(id)) return fail('SALES_LINE_COVERAGE_MISMATCH');
    found.set(id, v);
  }
  return found;
}
function set(values: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const id of values) {
    if (found.has(id)) return fail('SALES_LINE_COVERAGE_MISMATCH');
    found.add(id);
  }
  return found;
}
function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
const mismatch = () => fail('SALES_LINE_COVERAGE_MISMATCH');
function issue(code: Code, affectedRef: string): A02CoverageIssue {
  return Object.freeze({ code, affectedRef });
}

/** Validate the cross-layer identity, never convert a cost allocation into a
 * sellable portion or reverse that relation. The only required bridge is
 * explicit ownership/source identity for owned contributions, existing exact
 * recipient allocation and same draft/seller/currency/basis. A trusted
 * finished-product anchor is separate from cost economics; a new display row,
 * portion label or section cannot create a sellable or economic occurrence.
 */
function bindCoverage(
  costing: A02CommercialInput,
  costResult: A02CommercialResult,
  explicit: A02ExplicitCoverage,
  validated: SyntheticCoverageResult,
): readonly A02BoundPortion[] {
  const econ = index(
    costing.basis.economicContributions,
    (x) => x.economicContributionRef,
  );
  const ownerByEconomic = new Map<
    string,
    A02CommercialResult['costLines'][number]
  >();
  for (const c of costResult.costLines)
    for (const e of c.coveredEconomicContributionRefs) {
      if (ownerByEconomic.has(e)) return mismatch();
      ownerByEconomic.set(e, c);
    }
  if (!sameSet(new Set(ownerByEconomic.keys()), new Set(econ.keys())))
    return mismatch();
  const procurement = index(
    costing.procurement.occurrences,
    (x) => x.occurrenceRef,
  );
  const recipientBasis = index(
    costing.basis.allocationRecipients,
    (x) => x.salesLineRef,
  );
  const recipientResults = index(
    costResult.recipientCosts,
    (x) => x.salesLineRef,
  );
  const salesLines = index(explicit.salesLines, (x) => x.salesLineRef);
  if (
    !sameSet(new Set(recipientBasis.keys()), new Set(salesLines.keys())) ||
    !sameSet(new Set(recipientResults.keys()), new Set(salesLines.keys())) ||
    !sameSet(set(validated.additiveSalesLineRefs), new Set(salesLines.keys()))
  )
    return mismatch();
  const allKnownSources = new Set<string>();
  for (const e of econ.values())
    for (const source of e.sourceOccurrenceRefs) allKnownSources.add(source);
  const allocationsByCost = new Map<string, Set<string>>();
  for (const a of costing.allocations) {
    const owned =
      allocationsByCost.get(a.costOccurrenceRef) ?? new Set<string>();
    owned.add(a.salesLineRef);
    allocationsByCost.set(a.costOccurrenceRef, owned);
  }
  const plans = index(costing.logisticsPlans, (x) => x.costOccurrenceRef);
  const contributions = index(
    explicit.basis.contributions,
    (x) => x.sellableContributionRef,
  );
  const materialSeen = new Set<string>();
  const trustedPortions = new Map<
    string,
    {
      contribution: A02SellableContribution;
      portion: SyntheticConfirmedPortion;
    }
  >();
  for (const c of explicit.basis.contributions) {
    const origin = c.costOrigin;
    if (origin.kind === 'CONFIRMED_FINISHED_PRODUCT') {
      if (
        c.kind !== 'FINISHED_PRODUCT' ||
        ownerByEconomic.has(c.economicOccurrenceRef) ||
        !c.sourceOccurrenceRefs.length ||
        c.sourceOccurrenceRefs.some((r) => !allKnownSources.has(r))
      )
        return mismatch();
    } else {
      const e = econ.get(c.economicOccurrenceRef),
        owner = ownerByEconomic.get(c.economicOccurrenceRef);
      if (
        !e ||
        !owner ||
        owner.costOccurrenceRef !== origin.costOccurrenceRef ||
        owner.costVersionRef !== origin.costVersionRef ||
        !sameSet(set(c.sourceOccurrenceRefs), set(e.sourceOccurrenceRefs))
      )
        return mismatch();
      if (c.kind === 'MATERIAL') {
        const source = procurement.get(c.economicOccurrenceRef);
        // Sellable material is the originally required quantity, not the billed
        // quantity or purchased pack overhead. A directed sale-unit confirmation
        // belongs to the validated commercial portion, not this source identity.
        if (
          e.kind !== 'PROCUREMENT' ||
          owner.kind !== 'PROCUREMENT' ||
          !source ||
          c.confirmedUnit !== source.requestedUnit ||
          !same(ratio(c.exactQuantity), decimal(source.quantity)) ||
          materialSeen.has(e.economicContributionRef)
        )
          return mismatch();
        materialSeen.add(e.economicContributionRef);
      } else if (c.kind === 'WORK') {
        if (
          e.kind !== 'WORK' ||
          (owner.kind !== 'LABOR' && owner.kind !== 'FIXED_SERVICE')
        )
          return mismatch();
      } else if (c.kind === 'SERVICE') {
        if (e.kind === 'SERVICE') {
          if (owner.kind !== 'FIXED_SERVICE') return mismatch();
        } else if (e.kind === 'LOGISTICS') {
          const plan = plans.get(owner.costOccurrenceRef);
          if (
            owner.kind !== 'LOGISTICS' ||
            !plan ||
            plan.costVersionRef !== owner.costVersionRef ||
            plan.mode !== 'SEPARATE_LINE' ||
            plan.salesLineRefs.length !== 1
          )
            return mismatch();
        } else return mismatch();
      } else return mismatch();
    }
    for (const p of c.confirmedPortions) {
      if (trustedPortions.has(p.portionRef)) return mismatch();
      trustedPortions.set(p.portionRef, { contribution: c, portion: p });
    }
  }
  // This first procurement-bearing C2 profile admits all required purchases as
  // MATERIAL contributions, direct or included, never an omitted acquired item
  // or invented sellable material. Wider cost-only inputs need explicit scope.
  if (!sameSet(materialSeen, new Set(procurement.keys()))) return mismatch();
  const directDeliveryAnchors = new Set<string>();
  const portions: A02BoundPortion[] = [];
  for (const requested of explicit.commercialCoveragePlan.portions) {
    const trusted = trustedPortions.get(requested.portionRef),
      c = contributions.get(requested.contributionRef),
      line = salesLines.get(requested.salesLineRef),
      recipient = recipientBasis.get(requested.salesLineRef);
    if (!trusted || trusted.contribution !== c || !c || !line || !recipient)
      return mismatch();
    const origin = c.costOrigin;
    if (origin.kind === 'CONFIRMED_FINISHED_PRODUCT') {
      if (
        requested.treatment !== 'DIRECT_PRICED' ||
        line.kind !== 'BUNDLE' ||
        recipient.kind !== 'STANDARD'
      )
        return mismatch();
    } else {
      const e = econ.get(c.economicOccurrenceRef)!;
      if (
        !allocationsByCost.get(origin.costOccurrenceRef)?.has(line.salesLineRef)
      )
        return mismatch();
      if (e.kind === 'LOGISTICS') {
        const plan = plans.get(origin.costOccurrenceRef)!;
        if (
          c.kind !== 'SERVICE' ||
          requested.treatment !== 'DIRECT_PRICED' ||
          line.kind !== 'DIRECT' ||
          recipient.kind !== 'DELIVERY' ||
          plan.salesLineRefs[0] !== line.salesLineRef ||
          directDeliveryAnchors.has(line.salesLineRef)
        )
          return mismatch();
        directDeliveryAnchors.add(line.salesLineRef);
      } else if (recipient.kind === 'DELIVERY') return mismatch();
    }
    // Reuse the independent confirmed partition, not a plan-created identity or
    // replacement confirmation. The existing kernel proved full exact equality.
    portions.push(
      Object.freeze({
        ...trusted.portion,
        economicOccurrenceRef: c.economicOccurrenceRef,
        costOrigin: c.costOrigin,
      }),
    );
  }
  const allDelivery = new Set(
    costing.basis.allocationRecipients
      .filter((x) => x.kind === 'DELIVERY')
      .map((x) => x.salesLineRef),
  );
  if (!sameSet(directDeliveryAnchors, allDelivery)) return mismatch();
  return Object.freeze(portions);
}
function coverageSummary(
  costResult: A02CommercialResult,
  explicit: A02ExplicitCoverage,
  validated: SyntheticCoverageResult,
  portions: readonly A02BoundPortion[],
): A02ValidatedCoverage {
  const recipient = index(costResult.recipientCosts, (x) => x.salesLineRef);
  // Sum unique line costs only. Known unaffected projections remain exact; a
  // view containing any unavailable cost is explicitly incomplete, not zero.
  const aggregate = (refs: readonly string[]) => {
    const ids = set(refs);
    let total = zero,
      missing = false;
    for (const id of ids) {
      const line = recipient.get(id);
      if (!line) return mismatch();
      if (line.exactCost === null) {
        missing = true;
        continue;
      }
      total = add(total, ratio(line.exactCost));
    }
    return pair(missing ? null : total);
  };
  const sections = Object.freeze(
    validated.sections.map((s) =>
      Object.freeze({ ...s, exactCost: aggregate(s.salesLineRefs) }),
    ),
  );
  const quoteGroups = Object.freeze(
    validated.quoteGroups.map((g) =>
      Object.freeze({ ...g, exactCost: aggregate(g.salesLineRefs) }),
    ),
  );
  const projections = Object.freeze(
    validated.projections.map((p) =>
      Object.freeze({
        ...p,
        kind: 'NON_ADDITIVE' as const,
        exactCost: aggregate(p.salesLineRefs),
      }),
    ),
  );
  if (costResult.state === 'CALCULATED') {
    if (costResult.scope.exactCost === null) return mismatch();
    const expected = ratio(costResult.scope.exactCost);
    const addViews = (views: readonly ExactView[]) => {
      let total = zero;
      for (const v of views) {
        if (v.exactCost === null) return mismatch();
        total = add(total, ratio(v.exactCost));
      }
      return total;
    };
    const additive = aggregate(validated.additiveSalesLineRefs);
    if (
      additive === null ||
      !same(ratio(additive), expected) ||
      !same(addViews(sections), expected) ||
      !same(addViews(quoteGroups), expected)
    )
      return mismatch();
  }
  // Projection overlap is intentional and never feeds the additive totals.
  // Exact independent partition/source claims were checked in bindCoverage.
  if (portions.length !== explicit.commercialCoveragePlan.portions.length)
    return mismatch();
  return Object.freeze({
    coveredContributionRefs: validated.coveredContributionRefs,
    additiveSalesLineRefs: validated.additiveSalesLineRefs,
    portions,
    sections,
    quoteGroups,
    projections,
  });
}

export function calculateA02CommercialCoverage(
  input: unknown,
): A02CommercialCoverageResult {
  try {
    return calculate(input);
  } catch (e) {
    if (e instanceof A02CommercialCoverageError) throw e;
    if (
      e instanceof A02CommercialError ||
      e instanceof SyntheticEconomicCoverageError
    )
      return fail(e.code);
    return fail();
  }
}
function calculate(raw: unknown): A02CommercialCoverageResult {
  const x = record(raw, ['kind', 'costing', 'coverage']);
  const kind = choose(x.kind, ['A02_COST_AND_SELLABLE_COVERAGE_V1'] as const),
    coverageKind = choose(tag(x.coverage, 'kind'), [
      'EXPLICIT',
      'UNKNOWN',
    ] as const);
  const detached = detachCosting(x.costing);
  const costResult = calculateA02CommercialCosting(detached),
    costing = detached as A02CommercialInput;
  const auth = resultScope(costResult);
  const base = {
    kind,
    algorithmVersion: A02_C2_ALGORITHM,
    costResult,
  } as const;
  const scopeBase = {
    kind: 'COST_AND_SELLABLE_COVERAGE_ONLY',
    currency: auth.currency,
    costBasisPolicyVersionRef: auth.costBasisPolicyVersionRef,
  } as const;
  if (coverageKind === 'UNKNOWN') {
    const unknown = parseUnknown(x.coverage);
    sameScope(unknown.scope, auth);
    return Object.freeze({
      ...base,
      state: 'INCOMPLETE',
      coverageState: 'UNKNOWN',
      coverage: null,
      scope: Object.freeze({ ...scopeBase, exactCost: null }),
      issues: Object.freeze([
        ...costResult.issues,
        issue('SALES_LINE_COVERAGE_MISMATCH', auth.draftVersionRef),
      ]),
    });
  }
  const explicit = parseExplicit(x.coverage);
  sameScope(explicit.basis, auth);
  sameScope(explicit.commercialCoveragePlan, auth);
  // Existing reviewed coverage engine owns exact disjoint partition arithmetic,
  // direct conversion, origin/line equality and hierarchical memberships. Do
  // not substitute a weaker ad hoc checker or a second pricing engine.
  const originalBasis: SyntheticCommercialBasis = {
    draftVersionRef: explicit.basis.draftVersionRef,
    technicalBasisRef: explicit.basis.technicalBasisRef,
    technicalOccurrences: explicit.basis.technicalOccurrences,
    contributions: explicit.basis.contributions,
  };
  const checked = validateSyntheticEconomicCoverage({
    basis: originalBasis,
    commercialCoveragePlan: {
      draftVersionRef: explicit.commercialCoveragePlan.draftVersionRef,
      technicalBasisRef: explicit.commercialCoveragePlan.technicalBasisRef,
      portions: explicit.commercialCoveragePlan.portions,
    },
    salesLines: explicit.salesLines,
    sections: explicit.sections,
    quoteGroups: explicit.quoteGroups,
    projections: explicit.projections,
  });
  const portions = bindCoverage(costing, costResult, explicit, checked);
  const coverage = coverageSummary(costResult, explicit, checked, portions);
  return Object.freeze({
    ...base,
    state: costResult.state,
    coverageState: 'VALIDATED',
    coverage,
    scope: Object.freeze({
      ...scopeBase,
      exactCost:
        costResult.state === 'CALCULATED' ? costResult.scope.exactCost : null,
    }),
    issues: Object.freeze([...costResult.issues]),
  });
}
