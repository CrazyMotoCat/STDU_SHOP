/**
 * A04-Q isolated synthetic-only private quote witness and allowlist.
 * Recomputes the exact earlier A03 input; no supplied money or ready flag.
 * The future authorized native caller independently establishes current
 * inquiry/basis/source/assessment, role/session, actual manager and original
 * TEST fixture witness. This pure adapter creates no real engineering
 * signature, commercial readiness, public grant, document or notification.
 */
import { createHash } from 'node:crypto';
import {
  evaluateA03MarginControl,
  A03MarginError,
  type A03MarginInput,
  type A03MarginResult,
  type A03MarginIssue,
} from '../a03/margin-assessment.js';
import type {
  A02SalesMoney,
  A02SalesPricingResult,
} from '../a02/sales-pricing.js';

export const A04_QUOTE_ALGORITHM =
  'A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1' as const;
const authority = 'M5_OWNED_SYNTHETIC_TEST_ONLY' as const;
const liveBlockingIssues = [
  'TECHNICAL_BASIS_UNAVAILABLE',
  'SELLER_QUOTE_PROFILE_INCOMPLETE',
] as const;
type Validity = Readonly<{ validFrom: string; validUntil: string }>;
type Evidence = Validity &
  Readonly<{ evidenceRef: string; confirmedBy: string; confirmedAt: string }>;
type Presentation = 'LINE' | 'SUMMARY' | 'MIXED';
type Occurrence = Readonly<{
  occurrenceRef: string;
  ordinal: number;
  productRef: string;
  productVersionRef: string;
  quantity: string;
  requestedUnit: string;
}>;
export type A04QuoteContext = Readonly<{
  inquiryRef: string;
  costingRef: string;
  draftVersionRef: string;
  calculationVersionRef: string;
  assessmentVersionRef: string;
  costingGeneration: number;
  technicalBasisRef: string;
  technicalBasisDigest: string;
  compositionPlanVersionRef: string;
  pricingPlanVersionRef: string;
  salesInputDigest: string;
  marginInputDigest: string;
  assessmentDigest: string;
}>;
export type A04TechnicalWitness = Validity &
  Readonly<{
    kind: 'M5_TEST_OWNED_WHOLE_BASIS';
    witnessVersionRef: string;
    inquiryRef: string;
    technicalBasisRef: string;
    technicalBasisDigest: string;
    occurrences: readonly Occurrence[];
    membershipDigest: string;
    engineerRef: string;
    evidenceRef: string;
    confirmedAt: string;
    reason: string;
  }>;
export type A04SellerQuoteProfile = Evidence &
  Readonly<{
    kind: 'TEST_ONLY_SELLER_QUOTE_PROFILE';
    versionRef: string;
    sellerRef: string;
    profileVersionRef: string;
    costBasisPolicyVersionRef: string;
    currency: 'DST';
    legalIdentityVersionRef: string;
    bankDetailsVersionRef: string;
    displayName: string;
    legalLabel: string;
    bankLabel: string;
    componentLabel: string;
  }>;
export type A04TermsWitness = Evidence &
  Readonly<{
    kind: 'TEST_ONLY_TERMS';
    versionRef: string;
    sellerQuoteProfileVersionRef: string;
    publicTerms: string;
  }>;
export type A04DisplayWitness = Evidence &
  Readonly<{
    kind: 'TEST_ONLY_DISPLAY_BASIS';
    versionRef: string;
    sellerQuoteProfileVersionRef: string;
    technicalBasisRef: string;
    compositionPlanVersionRef: string;
    compositionInputDigest: string;
    sections: readonly Readonly<{
      sectionRef: string;
      title: string;
      evidenceRef: string;
    }>[];
    lines: readonly Readonly<{
      salesLineRef: string;
      sectionRef: string;
      title: string;
      quantity: string;
      confirmedUnit: string;
      displayUnitLabel: string;
      evidenceRef: string;
    }>[];
  }>;
export type A04QuoteIntent = Readonly<{
  managerRef: string;
  capturedAt: string;
  expiresAt: string;
  presentation: Presentation;
  detailSectionRefs: readonly string[];
  parts: readonly Readonly<{
    partRef: string;
    sectionRefs: readonly string[];
  }>[];
  selectedTermsVersionRef: string;
  selectedTermsEvidenceRef: string;
  reason: string;
}>;
export type A04DisplayRefs = Readonly<{
  quoteRef: string;
  parts: readonly Readonly<{ partRef: string; displayRef: string }>[];
  sections: readonly Readonly<{ sectionRef: string; displayRef: string }>[];
  lines: readonly Readonly<{ salesLineRef: string; displayRef: string }>[];
}>;
export type A04QuoteDraftInput = Readonly<{
  kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1';
  packageRef: string;
  quoteDraftRef: string;
  quoteDraftNo: number;
  parentDraftRef: string | null;
  predecessorRevisionRef: string | null;
  context: A04QuoteContext;
  marginInput: A03MarginInput;
  technicalWitness: A04TechnicalWitness;
  sellerProfile: A04SellerQuoteProfile;
  termsWitness: A04TermsWitness;
  displayWitness: A04DisplayWitness;
  intent: A04QuoteIntent;
  displayRefs: A04DisplayRefs;
}>;
export type A04QuoteApprovalInput = Readonly<{
  kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1';
  draft: A04QuoteDraftInput;
  expectedDraftDigest: string;
  approvalRef: string;
  revisionNo: number;
  approvedBy: string;
  approvedAt: string;
  currentContext: A04QuoteContext;
  displayRefs: A04DisplayRefs;
}>;
type Code =
  | A03MarginIssue['code']
  | 'TECHNICAL_BASIS_UNAVAILABLE'
  | 'TECHNICAL_BASIS_CHANGED'
  | 'SELLER_QUOTE_PROFILE_INCOMPLETE'
  | 'QUOTE_TERMS_UNRESOLVED'
  | 'RECALCULATE_REQUIRED'
  | 'CALCULATION_CONFLICT'
  | 'PROCUREMENT_CHOICE_REQUIRED';
export class A04QuoteError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A04QuoteError';
  }
}
export type A04QuoteProjection = Readonly<{
  kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1';
  quoteRef: string;
  revisionNo: number | null;
  seller: Readonly<{
    name: string;
    legalLabel: string;
    bankLabel: string;
    componentLabel: string;
  }>;
  expiresAt: string;
  currency: 'DST';
  scale: number;
  presentation: Presentation;
  publicTerms: string;
  parts: readonly Readonly<{
    ref: string;
    sectionRefs: readonly string[];
    money: A02SalesMoney;
  }>[];
  sections: readonly (Readonly<{
    ref: string;
    title: string;
    money: A02SalesMoney;
  }> &
    Readonly<
      | { mode: 'SUMMARY' }
      | {
          mode: 'DETAIL';
          lines: readonly Readonly<{
            ref: string;
            title: string;
            quantity: string;
            unit: string;
            money: A02SalesMoney;
          }>[];
        }
    >)[];
  totals: A02SalesMoney;
}>;
// Digests are INTERNAL immutable persistence proofs, not fields of the safe
// quote staff/public projection. Return only `.projection` to quote readers.
type WitnessResult = Readonly<{
  algorithmVersion: typeof A04_QUOTE_ALGORITHM;
  authority: typeof authority;
  fullDomainState: 'INCOMPLETE';
  liveBlockingIssues: typeof liveBlockingIssues;
  draftDigest: string;
  projectionDigest: string;
  projection: A04QuoteProjection;
}>;
export type A04QuoteDraftResult = WitnessResult &
  Readonly<{ kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1' }>;
export type A04QuoteApprovalResult = WitnessResult &
  Readonly<{
    kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1';
    approvalDigest: string;
  }>;

type Data = Record<string, unknown>;
const fail = (code: Code = 'INVALID_EXACT_INPUT'): never => {
  throw new A04QuoteError(code);
};
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** One bounded detached input; do not invoke accessors or inherited data. */
function detach(raw: unknown): unknown {
  let nodes = 0,
    chars = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++nodes > 76_000 || depth > 32) return fail('ARITHMETIC_LIMIT');
    if (typeof v === 'string') {
      chars += v.length;
      if (v.length > 4097 || chars > 9_000_000) return fail('ARITHMETIC_LIMIT');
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
      const xs: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !d.enumerable || !('value' in d)) return fail();
        xs.push(copy(d.value, depth + 1));
      }
      return Object.freeze(xs);
    }
    if (
      Object.getPrototypeOf(v) !== Object.prototype &&
      Object.getPrototypeOf(v) !== null
    )
      return fail();
    const keys = Reflect.ownKeys(v);
    if (keys.length > 32) return fail('ARITHMETIC_LIMIT');
    const o = Object.create(null) as Data;
    for (const k of keys) {
      if (
        typeof k !== 'string' ||
        k.length > 64 ||
        ['__proto__', 'constructor', 'prototype'].includes(k)
      )
        return fail();
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d || !d.enumerable || !('value' in d)) return fail();
      o[k] = copy(d.value, depth + 1);
    }
    return Object.freeze(o);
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
function digestText(v: unknown, code: Code = 'INVALID_EXACT_INPUT'): string {
  if (typeof v !== 'string' || v.length !== 64 || !/^[a-f0-9]{64}$/.test(v))
    return fail(code);
  return v;
}
function num(
  v: unknown,
  min: number,
  max: number,
  code: Code = 'INVALID_EXACT_INPUT',
): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max)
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
/** Closed fixture labels only, not a general customer-facing text validator.
 * No numeric/identifier/contact/URL tokens can enter from fixture labels. */
function label(v: unknown, code: Code): string {
  if (
    typeof v !== 'string' ||
    v.trim() !== v ||
    !/^TEST_ONLY [A-Za-z][A-Za-z -]{0,119}$/.test(v)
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
function refs(v: unknown, max: number, code: Code, min = 0): readonly string[] {
  const a = array(v, max, (x) => ref(x, code), code, min);
  index(a, (x) => x, code);
  return a;
}
function canonical(x: unknown): string {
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
  const v = JSON.stringify(x);
  if (typeof v !== 'string') return fail();
  return v;
}
const digest = (v: unknown): string =>
  createHash('sha256').update(canonical(v), 'utf8').digest('hex');
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
const ordered = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length &&
  new Set(a).size === a.length &&
  new Set(b).size === b.length &&
  a.every((x) => b.includes(x));
const validityKeys = ['validFrom', 'validUntil'] as const,
  evidenceKeys = [
    'evidenceRef',
    'confirmedBy',
    'confirmedAt',
    ...validityKeys,
  ] as const;
function validity(x: Data, code: Code): Validity {
  const validFrom = stamp(x.validFrom, code),
    validUntil = stamp(x.validUntil, code);
  if (validUntil <= validFrom) return fail(code);
  return { validFrom, validUntil };
}
function evidence(x: Data, code: Code): Evidence {
  return {
    ...validity(x, code),
    evidenceRef: ref(x.evidenceRef, code),
    confirmedBy: ref(x.confirmedBy, code),
    confirmedAt: stamp(x.confirmedAt, code),
  };
}
function atValid(
  v: { validFrom: string; validUntil: string | null },
  at: string,
): boolean {
  return at >= v.validFrom && (v.validUntil === null || at < v.validUntil);
}
function requireWitness(
  v: Validity & { confirmedAt: string },
  at: string,
  code: Code,
): void {
  if (v.confirmedAt > at || !atValid(v, at)) return fail(code);
}
const coverageError = 'SALES_LINE_COVERAGE_MISMATCH',
  techError = 'TECHNICAL_BASIS_UNAVAILABLE',
  sellerError = 'SELLER_QUOTE_PROFILE_INCOMPLETE',
  termsError = 'QUOTE_TERMS_UNRESOLVED',
  conflict = 'CALCULATION_CONFLICT';
function context(v: unknown): A04QuoteContext {
  const x = rec(
    v,
    [
      'inquiryRef',
      'costingRef',
      'draftVersionRef',
      'calculationVersionRef',
      'assessmentVersionRef',
      'costingGeneration',
      'technicalBasisRef',
      'technicalBasisDigest',
      'compositionPlanVersionRef',
      'pricingPlanVersionRef',
      'salesInputDigest',
      'marginInputDigest',
      'assessmentDigest',
    ],
    conflict,
  );
  return {
    inquiryRef: ref(x.inquiryRef, conflict),
    costingRef: ref(x.costingRef, conflict),
    draftVersionRef: ref(x.draftVersionRef, conflict),
    calculationVersionRef: ref(x.calculationVersionRef, conflict),
    assessmentVersionRef: ref(x.assessmentVersionRef, conflict),
    costingGeneration: num(x.costingGeneration, 2, 2147483647, conflict),
    technicalBasisRef: ref(x.technicalBasisRef, techError),
    technicalBasisDigest: digestText(x.technicalBasisDigest, techError),
    compositionPlanVersionRef: ref(x.compositionPlanVersionRef, coverageError),
    pricingPlanVersionRef: ref(x.pricingPlanVersionRef, conflict),
    salesInputDigest: digestText(x.salesInputDigest, conflict),
    marginInputDigest: digestText(x.marginInputDigest, conflict),
    assessmentDigest: digestText(x.assessmentDigest, conflict),
  };
}
function technical(v: unknown): A04TechnicalWitness {
  const x = rec(
    v,
    [
      'kind',
      'witnessVersionRef',
      'inquiryRef',
      'technicalBasisRef',
      'technicalBasisDigest',
      'occurrences',
      'membershipDigest',
      'engineerRef',
      'evidenceRef',
      'confirmedAt',
      'reason',
      ...validityKeys,
    ],
    techError,
  );
  const occurrences = array(
    x.occurrences,
    32,
    (o) => {
      const z = rec(
        o,
        [
          'occurrenceRef',
          'ordinal',
          'productRef',
          'productVersionRef',
          'quantity',
          'requestedUnit',
        ],
        techError,
      );
      if (typeof z.quantity !== 'string' || typeof z.requestedUnit !== 'string')
        return fail(techError);
      return {
        occurrenceRef: ref(z.occurrenceRef, techError),
        ordinal: num(z.ordinal, 1, 32, techError),
        productRef: ref(z.productRef, techError),
        productVersionRef: ref(z.productVersionRef, techError),
        quantity: z.quantity,
        requestedUnit: z.requestedUnit,
      };
    },
    techError,
    1,
  );
  index(occurrences, (o) => o.occurrenceRef, techError);
  return {
    kind: choice(x.kind, ['M5_TEST_OWNED_WHOLE_BASIS'] as const, techError),
    witnessVersionRef: ref(x.witnessVersionRef, techError),
    inquiryRef: ref(x.inquiryRef, techError),
    technicalBasisRef: ref(x.technicalBasisRef, techError),
    technicalBasisDigest: digestText(x.technicalBasisDigest, techError),
    occurrences,
    membershipDigest: digestText(x.membershipDigest, techError),
    engineerRef: ref(x.engineerRef, techError),
    evidenceRef: ref(x.evidenceRef, techError),
    confirmedAt: stamp(x.confirmedAt, techError),
    reason: reason(x.reason, techError),
    ...validity(x, techError),
  };
}
function seller(v: unknown): A04SellerQuoteProfile {
  const x = rec(
    v,
    [
      'kind',
      'versionRef',
      'sellerRef',
      'profileVersionRef',
      'costBasisPolicyVersionRef',
      'currency',
      'legalIdentityVersionRef',
      'bankDetailsVersionRef',
      'displayName',
      'legalLabel',
      'bankLabel',
      'componentLabel',
      ...evidenceKeys,
    ],
    sellerError,
  );
  return {
    kind: choice(
      x.kind,
      ['TEST_ONLY_SELLER_QUOTE_PROFILE'] as const,
      sellerError,
    ),
    versionRef: ref(x.versionRef, sellerError),
    sellerRef: ref(x.sellerRef, sellerError),
    profileVersionRef: ref(x.profileVersionRef, sellerError),
    costBasisPolicyVersionRef: ref(x.costBasisPolicyVersionRef, sellerError),
    currency: choice(x.currency, ['DST'] as const, sellerError),
    legalIdentityVersionRef: ref(x.legalIdentityVersionRef, sellerError),
    bankDetailsVersionRef: ref(x.bankDetailsVersionRef, sellerError),
    displayName: label(x.displayName, sellerError),
    legalLabel: label(x.legalLabel, sellerError),
    bankLabel: label(x.bankLabel, sellerError),
    componentLabel: label(x.componentLabel, sellerError),
    ...evidence(x, sellerError),
  };
}
function terms(v: unknown): A04TermsWitness {
  const x = rec(
    v,
    [
      'kind',
      'versionRef',
      'sellerQuoteProfileVersionRef',
      'publicTerms',
      ...evidenceKeys,
    ],
    termsError,
  );
  return {
    kind: choice(x.kind, ['TEST_ONLY_TERMS'] as const, termsError),
    versionRef: ref(x.versionRef, termsError),
    sellerQuoteProfileVersionRef: ref(
      x.sellerQuoteProfileVersionRef,
      termsError,
    ),
    publicTerms: label(x.publicTerms, termsError),
    ...evidence(x, termsError),
  };
}
function display(v: unknown): A04DisplayWitness {
  const x = rec(
    v,
    [
      'kind',
      'versionRef',
      'sellerQuoteProfileVersionRef',
      'technicalBasisRef',
      'compositionPlanVersionRef',
      'compositionInputDigest',
      'sections',
      'lines',
      ...evidenceKeys,
    ],
    coverageError,
  );
  const sections = array(
    x.sections,
    32,
    (s) => {
      const z = rec(s, ['sectionRef', 'title', 'evidenceRef'], coverageError);
      return {
        sectionRef: ref(z.sectionRef, coverageError),
        title: label(z.title, coverageError),
        evidenceRef: ref(z.evidenceRef, coverageError),
      };
    },
    coverageError,
    1,
  );
  const lines = array(
    x.lines,
    32,
    (l) => {
      const z = rec(
        l,
        [
          'salesLineRef',
          'sectionRef',
          'title',
          'quantity',
          'confirmedUnit',
          'displayUnitLabel',
          'evidenceRef',
        ],
        coverageError,
      );
      if (typeof z.quantity !== 'string' || typeof z.confirmedUnit !== 'string')
        return fail(coverageError);
      return {
        salesLineRef: ref(z.salesLineRef, coverageError),
        sectionRef: ref(z.sectionRef, coverageError),
        title: label(z.title, coverageError),
        quantity: z.quantity,
        confirmedUnit: z.confirmedUnit,
        displayUnitLabel: label(z.displayUnitLabel, coverageError),
        evidenceRef: ref(z.evidenceRef, coverageError),
      };
    },
    coverageError,
    1,
  );
  index(sections, (s) => s.sectionRef, coverageError);
  index(lines, (l) => l.salesLineRef, coverageError);
  return {
    kind: choice(x.kind, ['TEST_ONLY_DISPLAY_BASIS'] as const, coverageError),
    versionRef: ref(x.versionRef, coverageError),
    sellerQuoteProfileVersionRef: ref(
      x.sellerQuoteProfileVersionRef,
      coverageError,
    ),
    technicalBasisRef: ref(x.technicalBasisRef, coverageError),
    compositionPlanVersionRef: ref(x.compositionPlanVersionRef, coverageError),
    compositionInputDigest: digestText(x.compositionInputDigest, coverageError),
    sections,
    lines,
    ...evidence(x, coverageError),
  };
}
function intent(v: unknown): A04QuoteIntent {
  const x = rec(v, [
    'managerRef',
    'capturedAt',
    'expiresAt',
    'presentation',
    'detailSectionRefs',
    'parts',
    'selectedTermsVersionRef',
    'selectedTermsEvidenceRef',
    'reason',
  ]);
  const parts = array(
    x.parts,
    32,
    (p) => {
      const z = rec(p, ['partRef', 'sectionRefs'], coverageError);
      return {
        partRef: ref(z.partRef, coverageError),
        sectionRefs: refs(z.sectionRefs, 32, coverageError, 1),
      };
    },
    coverageError,
    1,
  );
  index(parts, (p) => p.partRef, coverageError);
  const capturedAt = stamp(x.capturedAt),
    expiresAt = stamp(x.expiresAt, termsError);
  if (expiresAt <= capturedAt) return fail(termsError);
  return {
    managerRef: ref(x.managerRef),
    capturedAt,
    expiresAt,
    presentation: choice(
      x.presentation,
      ['LINE', 'SUMMARY', 'MIXED'] as const,
      coverageError,
    ),
    detailSectionRefs: refs(x.detailSectionRefs, 32, coverageError),
    parts,
    selectedTermsVersionRef: ref(x.selectedTermsVersionRef, termsError),
    selectedTermsEvidenceRef: ref(x.selectedTermsEvidenceRef, termsError),
    reason: reason(x.reason),
  };
}
function maps(v: unknown): A04DisplayRefs {
  const x = rec(v, ['quoteRef', 'parts', 'sections', 'lines'], coverageError);
  const parts = array(
    x.parts,
    32,
    (p) => {
      const z = rec(p, ['partRef', 'displayRef'], coverageError);
      return {
        partRef: ref(z.partRef, coverageError),
        displayRef: ref(z.displayRef, coverageError),
      };
    },
    coverageError,
    1,
  );
  const sections = array(
    x.sections,
    32,
    (s) => {
      const z = rec(s, ['sectionRef', 'displayRef'], coverageError);
      return {
        sectionRef: ref(z.sectionRef, coverageError),
        displayRef: ref(z.displayRef, coverageError),
      };
    },
    coverageError,
    1,
  );
  const lines = array(
    x.lines,
    32,
    (l) => {
      const z = rec(l, ['salesLineRef', 'displayRef'], coverageError);
      return {
        salesLineRef: ref(z.salesLineRef, coverageError),
        displayRef: ref(z.displayRef, coverageError),
      };
    },
    coverageError,
    1,
  );
  index(parts, (p) => p.partRef, coverageError);
  index(sections, (s) => s.sectionRef, coverageError);
  index(lines, (l) => l.salesLineRef, coverageError);
  const quoteRef = ref(x.quoteRef, coverageError);
  index(
    [
      quoteRef,
      ...parts.map((p) => p.displayRef),
      ...sections.map((s) => s.displayRef),
      ...lines.map((l) => l.displayRef),
    ],
    (z) => z,
    coverageError,
  );
  return { quoteRef, parts, sections, lines };
}
function allRefs(v: unknown, out: Set<string>): void {
  if (typeof v === 'string') {
    if (uuid.test(v)) out.add(v);
    return;
  }
  if (v && typeof v === 'object')
    for (const z of Object.values(v)) allRefs(z, out);
}
function ensureMaps(
  m: A04DisplayRefs,
  d: A04QuoteDraftInput,
  extra?: unknown,
): void {
  if (
    !sameSet(
      m.parts.map((p) => p.partRef),
      d.intent.parts.map((p) => p.partRef),
    ) ||
    !sameSet(
      m.sections.map((s) => s.sectionRef),
      d.displayWitness.sections.map((s) => s.sectionRef),
    ) ||
    !sameSet(
      m.lines.map((l) => l.salesLineRef),
      d.displayWitness.lines.map((l) => l.salesLineRef),
    )
  )
    return fail(coverageError);
  const privateRefs = new Set<string>();
  const { displayRefs: _, ...privateInput } = d;
  void _;
  allRefs(privateInput, privateRefs);
  allRefs(extra, privateRefs);
  if (
    [
      m.quoteRef,
      ...m.parts.map((p) => p.displayRef),
      ...m.sections.map((s) => s.displayRef),
      ...m.lines.map((l) => l.displayRef),
    ].some((r) => privateRefs.has(r))
  )
    return fail(coverageError);
}
function parse(raw: unknown): A04QuoteDraftInput {
  const x = rec(raw, [
    'kind',
    'packageRef',
    'quoteDraftRef',
    'quoteDraftNo',
    'parentDraftRef',
    'predecessorRevisionRef',
    'context',
    'marginInput',
    'technicalWitness',
    'sellerProfile',
    'termsWitness',
    'displayWitness',
    'intent',
    'displayRefs',
  ]);
  const packageRef = ref(x.packageRef),
    quoteDraftRef = ref(x.quoteDraftRef),
    quoteDraftNo = num(x.quoteDraftNo, 1, 2147483647),
    parentDraftRef = x.parentDraftRef === null ? null : ref(x.parentDraftRef),
    predecessorRevisionRef =
      x.predecessorRevisionRef === null ? null : ref(x.predecessorRevisionRef);
  if (
    (quoteDraftNo === 1) !== (parentDraftRef === null) ||
    (quoteDraftNo === 1 && predecessorRevisionRef !== null)
  )
    return fail(conflict);
  const privateIds = [
    packageRef,
    quoteDraftRef,
    ...(parentDraftRef ? [parentDraftRef] : []),
    ...(predecessorRevisionRef ? [predecessorRevisionRef] : []),
  ];
  if (new Set(privateIds).size !== privateIds.length) return fail(conflict);
  const d: A04QuoteDraftInput = {
    kind: choice(x.kind, ['A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1'] as const),
    packageRef,
    quoteDraftRef,
    quoteDraftNo,
    parentDraftRef,
    predecessorRevisionRef,
    context: context(x.context),
    marginInput: x.marginInput as A03MarginInput,
    technicalWitness: technical(x.technicalWitness),
    sellerProfile: seller(x.sellerProfile),
    termsWitness: terms(x.termsWitness),
    displayWitness: display(x.displayWitness),
    intent: intent(x.intent),
    displayRefs: maps(x.displayRefs),
  };
  ensureMaps(d.displayRefs, d);
  return d;
}
function requireMargin(m: A03MarginResult): void {
  if (
    m.assessment.marginControlSatisfied &&
    m.assessment.state === 'MARGIN_CONTROL_SATISFIED' &&
    m.assessment.issues.length === 0 &&
    m.salesResult.state === 'CALCULATED' &&
    m.salesResult.compositionResult.coverageState === 'VALIDATED' &&
    m.salesResult.scope.money !== null
  )
    return;
  if (m.assessment.state === 'RECALCULATE_REQUIRED')
    return fail('RECALCULATE_REQUIRED');
  const relevant =
    m.assessment.issues.find((i) => i.code === 'MARGIN_DECISION_CONFLICT') ??
    m.assessment.issues[0];
  return fail(relevant?.code ?? coverageError);
}
/** Obvious immutable snapshot dates must hold; full actual P/C/L/M source
 * authority and applicable catalog membership are still native duties. */
function visiblePriorAt(mi: A03MarginInput, at: string): void {
  const s = mi.sales,
    p = s.composition.costing.procurement,
    calc = mi.calculatedAt;
  for (const o of p.occurrences) {
    if (o.choice.kind !== 'A02_CHOICE')
      return fail('PROCUREMENT_CHOICE_REQUIRED');
    const r = o.choice.receipt,
      src = r.source;
    if (
      src.sourceObservedAt > calc ||
      src.recordedAt > calc ||
      at >= src.expiresAt ||
      at >= src.cutoffAt
    )
      return fail('RECALCULATE_REQUIRED');
    const fx = r.fxConfirmation;
    if (
      fx.kind === 'EXPLICIT_FX' &&
      (fx.rateObservedAt > calc ||
        (fx.validity.kind === 'EXPLICIT_UNTIL' && at >= fx.validity.validUntil))
    )
      return fail('RECALCULATE_REQUIRED');
  }
  for (const c of s.composition.costing.costInputs)
    if (c.kind !== 'PROCUREMENT' && c.confirmation.confirmedAt > calc)
      return fail('RECALCULATE_REQUIRED');
  const cov = s.composition.coverage;
  if (cov.kind !== 'EXPLICIT') return fail(coverageError);
  for (const contribution of cov.basis.contributions) {
    if (
      contribution.costOrigin.kind === 'CONFIRMED_FINISHED_PRODUCT' &&
      contribution.costOrigin.confirmedAt > calc
    )
      return fail('RECALCULATE_REQUIRED');
    for (const z of contribution.confirmedPortions)
      if (
        z.confirmedAt > calc ||
        (z.conversion && z.conversion.confirmedAt > calc)
      )
        return fail('RECALCULATE_REQUIRED');
  }
  for (const z of cov.commercialCoveragePlan.portions)
    if (
      z.confirmedAt > calc ||
      (z.conversion && z.conversion.confirmedAt > calc)
    )
      return fail('RECALCULATE_REQUIRED');
  if (s.profile.kind !== 'CONFIRMED' || !atValid(s.profile, at))
    return fail('RECALCULATE_REQUIRED');
  for (const l of s.lineDecisions) {
    if (
      l.treatmentChoice.kind !== 'SELECTED' ||
      l.ruleChoice.kind !== 'SELECTED'
    )
      return fail(coverageError);
    const trId = l.treatmentChoice.treatmentRuleVersionRef,
      prId = l.ruleChoice.selectedRuleVersionRef;
    const tr = s.treatmentRules.find((r) => r.versionRef === trId),
      ru = s.priceRules.find((r) => r.versionRef === prId);
    if (!tr || !ru || !atValid(tr, at) || !atValid(ru, at))
      return fail('RECALCULATE_REQUIRED');
  }
}
function verifyAt(
  d: A04QuoteDraftInput,
  at: string,
  original: A03MarginResult,
): A02SalesPricingResult {
  const mi = d.marginInput,
    c = d.context,
    tw = d.technicalWitness,
    sp = d.sellerProfile,
    t = d.termsWitness,
    dw = d.displayWitness,
    i = d.intent;
  if (mi.assessedAt > i.capturedAt || at < i.capturedAt || at >= i.expiresAt)
    return fail(termsError);
  const live =
    at === mi.assessedAt
      ? original
      : evaluateA03MarginControl({ ...mi, assessedAt: at });
  requireMargin(live);
  visiblePriorAt(mi, at);
  // No real currentness asserted; compare actual caller-pinned exact refs/digests
  // and all independently enumerated TEST-ONLY source snapshots.
  const proc = mi.sales.composition.costing.procurement,
    cal = original.salesResult;
  if (
    c.costingRef !== proc.costingRef ||
    c.draftVersionRef !== proc.draftVersionRef ||
    c.calculationVersionRef !== mi.calculationVersionRef ||
    c.technicalBasisRef !== proc.technicalBasisRef ||
    c.salesInputDigest !== digest(mi.sales) ||
    c.marginInputDigest !== digest(mi) ||
    c.assessmentDigest !== digest(original.assessment)
  )
    return fail(conflict);
  requireWitness(tw, at, techError);
  if (
    tw.confirmedAt > i.capturedAt ||
    tw.inquiryRef !== c.inquiryRef ||
    tw.technicalBasisRef !== c.technicalBasisRef ||
    tw.technicalBasisDigest !== c.technicalBasisDigest ||
    tw.engineerRef === i.managerRef
  )
    return fail('TECHNICAL_BASIS_CHANGED');
  const members = proc.occurrences.map((o) => ({
    occurrenceRef: o.occurrenceRef,
    ordinal: o.ordinal,
    productRef: o.productRef,
    productVersionRef: o.productVersionRef,
    quantity: o.quantity,
    requestedUnit: o.requestedUnit,
  }));
  if (!same(tw.occurrences, members) || tw.membershipDigest !== digest(members))
    return fail('TECHNICAL_BASIS_CHANGED');
  requireWitness(sp, at, sellerError);
  const pp = mi.sales.profile;
  if (
    pp.kind !== 'CONFIRMED' ||
    sp.confirmedAt > i.capturedAt ||
    sp.sellerRef !== pp.sellerRef ||
    sp.profileVersionRef !== cal.scope.profileVersionRef ||
    sp.costBasisPolicyVersionRef !== cal.scope.costBasisPolicyVersionRef ||
    sp.currency !== cal.scope.currency
  )
    return fail('SELLER_PROFILE_CHANGED');
  if (sp.legalIdentityVersionRef === sp.bankDetailsVersionRef)
    return fail(sellerError);
  requireWitness(t, at, termsError);
  if (
    t.confirmedAt > i.capturedAt ||
    t.sellerQuoteProfileVersionRef !== sp.versionRef ||
    t.versionRef !== i.selectedTermsVersionRef ||
    t.evidenceRef !== i.selectedTermsEvidenceRef
  )
    return fail(termsError);
  requireWitness(dw, at, coverageError);
  if (
    dw.confirmedAt > i.capturedAt ||
    dw.sellerQuoteProfileVersionRef !== sp.versionRef ||
    dw.technicalBasisRef !== c.technicalBasisRef ||
    dw.compositionPlanVersionRef !== c.compositionPlanVersionRef ||
    dw.compositionInputDigest !== digest(mi.sales.composition)
  )
    return fail(coverageError);
  const cov = mi.sales.composition.coverage;
  if (cov.kind !== 'EXPLICIT') return fail(coverageError);
  if (
    !ordered(
      dw.sections.map((s) => s.sectionRef),
      cov.sections.map((s) => s.sectionRef),
    ) ||
    !ordered(
      dw.lines.map((l) => l.salesLineRef),
      cov.salesLines.map((l) => l.salesLineRef),
    )
  )
    return fail(coverageError);
  for (const [n, l] of dw.lines.entries()) {
    const x = cov.salesLines[n];
    if (
      !x ||
      l.salesLineRef !== x.salesLineRef ||
      l.sectionRef !== x.sectionRef ||
      l.quantity !== x.saleQuantity ||
      l.confirmedUnit !== x.saleUnit
    )
      return fail(coverageError);
  }
  const sectionRefs = dw.sections.map((s) => s.sectionRef),
    partition = i.parts.flatMap((p) => p.sectionRefs);
  if (
    !sameSet(partition, sectionRefs) ||
    i.detailSectionRefs.some((r) => !sectionRefs.includes(r))
  )
    return fail(coverageError);
  if (
    i.presentation === 'MIXED'
      ? i.detailSectionRefs.length === 0 ||
        i.detailSectionRefs.length >= sectionRefs.length
      : i.detailSectionRefs.length !== 0
  )
    return fail(coverageError);
  return cal;
}
const MAX_DIGITS = 4096;
function minor(v: string): bigint {
  if (typeof v !== 'string' || v.length > MAX_DIGITS)
    return fail('ARITHMETIC_LIMIT');
  if (!/^(0|[1-9][0-9]*)$/.test(v)) return fail(coverageError);
  return BigInt(v);
}
function boundedMinor(v: bigint): bigint {
  if (v < 0n) return fail(coverageError);
  if (v.toString().length > MAX_DIGITS) return fail('ARITHMETIC_LIMIT');
  return v;
}
function format(v: bigint, scale: number): string {
  const s = boundedMinor(v).toString();
  if (scale === 0) return s;
  const x = s.padStart(scale + 1, '0');
  return x.slice(0, -scale) + '.' + x.slice(-scale);
}
function money(b: bigint, t: bigint, scale: number): A02SalesMoney {
  const g = boundedMinor(b + t);
  return {
    baseMinor: boundedMinor(b).toString(),
    componentMinor: boundedMinor(t).toString(),
    totalMinor: g.toString(),
    base: format(b, scale),
    component: format(t, scale),
    total: format(g, scale),
  };
}
function checkedMoney(v: A02SalesMoney | null, scale: number): A02SalesMoney {
  if (v === null) return fail(coverageError);
  const rebuilt = money(minor(v.baseMinor), minor(v.componentMinor), scale);
  if (!same(rebuilt, v)) return fail(coverageError);
  return rebuilt;
}
function sumMoney(
  rows: readonly A02SalesMoney[],
  scale: number,
): A02SalesMoney {
  let b = 0n,
    t = 0n;
  for (const r of rows) {
    const v = checkedMoney(r, scale);
    b = boundedMinor(b + minor(v.baseMinor));
    t = boundedMinor(t + minor(v.componentMinor));
    boundedMinor(b + t);
  }
  return money(b, t, scale);
}
/** Build a constructive recipient-style allowlist from the already rounded
 * unique L line rows. No new rounding, no addition of overlapping views. */
function project(
  d: A04QuoteDraftInput,
  cal: A02SalesPricingResult,
  m: A04DisplayRefs,
  revisionNo: number | null,
): A04QuoteProjection {
  const cov = d.marginInput.sales.composition.coverage,
    scale = cal.scope.moneyScale;
  if (cov.kind !== 'EXPLICIT' || scale === null || cal.scope.currency !== 'DST')
    return fail(coverageError);
  num(scale, 0, 64, coverageError);
  const saleById = index(cal.lines, (l) => l.salesLineRef, coverageError),
    sectionById = index(cal.sections, (s) => s.sectionRef, coverageError),
    displayLines = index(
      d.displayWitness.lines,
      (l) => l.salesLineRef,
      coverageError,
    ),
    displaySections = index(
      d.displayWitness.sections,
      (s) => s.sectionRef,
      coverageError,
    );
  const lineIds = index(m.lines, (l) => l.salesLineRef, coverageError),
    secIds = index(m.sections, (s) => s.sectionRef, coverageError),
    partIds = index(m.parts, (p) => p.partRef, coverageError);
  if (
    !sameSet(
      cal.lines.map((l) => l.salesLineRef),
      cov.salesLines.map((l) => l.salesLineRef),
    ) ||
    !sameSet(
      cal.sections.map((s) => s.sectionRef),
      cov.sections.map((s) => s.sectionRef),
    )
  )
    return fail(coverageError);
  const sectionMoney = new Map<string, A02SalesMoney>();
  const covered: string[] = [];
  const sections: A04QuoteProjection['sections'][number][] = cov.sections.map(
    (s) => {
      const title = displaySections.get(s.sectionRef),
        map = secIds.get(s.sectionRef),
        stored = sectionById.get(s.sectionRef);
      if (
        !title ||
        !map ||
        !stored ||
        !ordered(stored.salesLineRefs, s.salesLineRefs)
      )
        return fail(coverageError);
      const lines = s.salesLineRefs.map((id) => {
        const l = saleById.get(id),
          info = displayLines.get(id),
          refEntry = lineIds.get(id);
        if (
          !l ||
          l.state !== 'CALCULATED' ||
          !l.pricing ||
          !info ||
          !refEntry ||
          l.sectionRef !== s.sectionRef ||
          info.quantity !== l.saleQuantity ||
          info.confirmedUnit !== l.saleUnit
        )
          return fail(coverageError);
        covered.push(id);
        return {
          ref: refEntry.displayRef,
          title: info.title,
          quantity: info.quantity,
          unit: info.displayUnitLabel,
          money: checkedMoney(l.pricing.money, scale),
        };
      });
      const amount = sumMoney(
        lines.map((l) => l.money),
        scale,
      );
      if (!same(amount, checkedMoney(stored.money, scale)))
        return fail(coverageError);
      sectionMoney.set(s.sectionRef, amount);
      const base = { ref: map.displayRef, title: title.title, money: amount };
      // SUMMARY HAS NO line field, never an empty/hideable detail payload.
      return d.intent.presentation === 'LINE' ||
        d.intent.detailSectionRefs.includes(s.sectionRef)
        ? { ...base, mode: 'DETAIL' as const, lines }
        : { ...base, mode: 'SUMMARY' as const };
    },
  );
  if (
    !sameSet(
      covered,
      cal.lines.map((l) => l.salesLineRef),
    )
  )
    return fail(coverageError);
  const parts = d.intent.parts.map((p) => {
    const mp = partIds.get(p.partRef);
    if (!mp) return fail(coverageError);
    const sectionRefs = p.sectionRefs.map((s) => {
      const r = secIds.get(s);
      if (!r) return fail(coverageError);
      return r.displayRef;
    });
    const amount = sumMoney(
      p.sectionRefs.map((s) => {
        const r = sectionMoney.get(s);
        if (!r) return fail(coverageError);
        return r;
      }),
      scale,
    );
    return { ref: mp.displayRef, sectionRefs, money: amount };
  });
  const totals = sumMoney(
    sections.map((s) => s.money),
    scale,
  );
  if (
    !same(totals, checkedMoney(cal.scope.money, scale)) ||
    !same(
      totals,
      sumMoney(
        parts.map((p) => p.money),
        scale,
      ),
    )
  )
    return fail(coverageError);
  return {
    kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1',
    quoteRef: m.quoteRef,
    revisionNo,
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
    totals,
  };
}
function draftFromDetached(raw: unknown): {
  d: A04QuoteDraftInput;
  original: A03MarginResult;
  result: A04QuoteDraftResult;
} {
  const d = parse(raw),
    original = evaluateA03MarginControl(d.marginInput);
  requireMargin(original);
  const cal = verifyAt(d, d.intent.capturedAt, original),
    projection = project(d, cal, d.displayRefs, null),
    projectionDigest = digest(projection);
  const draftDigest = digest({
    algorithmVersion: A04_QUOTE_ALGORITHM,
    draft: d,
    projectionDigest,
  });
  const result: A04QuoteDraftResult = {
    kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
    algorithmVersion: A04_QUOTE_ALGORITHM,
    authority,
    fullDomainState: 'INCOMPLETE',
    liveBlockingIssues,
    draftDigest,
    projectionDigest,
    projection,
  };
  return { d, original, result };
}
export function evaluateA04QuoteDraft(raw: unknown): A04QuoteDraftResult {
  try {
    return freeze(draftFromDetached(detach(raw)).result);
  } catch (e) {
    if (e instanceof A04QuoteError) throw e;
    if (e instanceof A03MarginError) return fail(e.code);
    return fail();
  }
}
export function evaluateA04QuoteApproval(raw: unknown): A04QuoteApprovalResult {
  try {
    const x = rec(detach(raw), [
      'kind',
      'draft',
      'expectedDraftDigest',
      'approvalRef',
      'revisionNo',
      'approvedBy',
      'approvedAt',
      'currentContext',
      'displayRefs',
    ]);
    const kind = choice(x.kind, [
        'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
      ] as const),
      draftResult = draftFromDetached(x.draft),
      d = draftResult.d;
    const expectedDraftDigest = digestText(x.expectedDraftDigest, conflict),
      approvalRef = ref(x.approvalRef, conflict),
      revisionNo = num(x.revisionNo, 1, 2147483647, conflict),
      approvedBy = ref(x.approvedBy, conflict),
      approvedAt = stamp(x.approvedAt),
      currentContext = context(x.currentContext),
      displayRefs = maps(x.displayRefs);
    if (
      expectedDraftDigest !== draftResult.result.draftDigest ||
      !same(currentContext, d.context) ||
      approvedBy !== d.intent.managerRef ||
      approvedBy === d.technicalWitness.engineerRef ||
      (revisionNo === 1) !== (d.predecessorRevisionRef === null)
    )
      return fail(conflict);
    const draftIds = new Set<string>();
    allRefs(d, draftIds);
    if (draftIds.has(approvalRef)) return fail(conflict);
    const approval: A04QuoteApprovalInput = {
      kind,
      draft: d,
      expectedDraftDigest,
      approvalRef,
      revisionNo,
      approvedBy,
      approvedAt,
      currentContext,
      displayRefs,
    };
    ensureMaps(displayRefs, d, {
      approvalRef,
      approvedBy,
      currentContext,
      priorDisplayRefs: d.displayRefs,
    });
    const cal = verifyAt(d, approvedAt, draftResult.original),
      projection = project(d, cal, displayRefs, revisionNo),
      projectionDigest = digest(projection);
    const approvalDigest = digest({
      algorithmVersion: A04_QUOTE_ALGORITHM,
      approval,
      projectionDigest,
    });
    return freeze({
      kind,
      algorithmVersion: A04_QUOTE_ALGORITHM,
      authority,
      fullDomainState: 'INCOMPLETE',
      liveBlockingIssues,
      draftDigest: expectedDraftDigest,
      projectionDigest,
      approvalDigest,
      projection,
    });
  } catch (e) {
    if (e instanceof A04QuoteError) throw e;
    if (e instanceof A03MarginError) return fail(e.code);
    return fail();
  }
}
