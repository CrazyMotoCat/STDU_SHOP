/**
 * Isolated CALC-01 exercise. All source, match, unit and financial facts are
 * owned by this M5 fixture. Nothing here reads M3/M4, grants a permission,
 * consumes a handoff, or establishes a real supplier price.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  extendSyntheticRationalProcurement,
  type SyntheticCostContribution,
} from '../pricing/synthetic-rational-costing.js';
import type { LabActor } from './types.js';

type Failure = 'INVALID_INPUT' | 'FORBIDDEN' | 'CONFLICT';
export class LabProcurementError extends Error {
  constructor(readonly code: Failure) {
    super(code);
    this.name = 'LabProcurementError';
  }
}
function requireThat(value: unknown, code: Failure): asserts value {
  if (!value) throw new LabProcurementError(code);
}

export type LabProcurementContext = Readonly<{
  inquiryId: string;
  technicalRevisionId: string;
  occurrenceId: string;
  quantity: string;
  unit: string;
  sellerId: string;
  sellerProfileVersion: string;
  actor: LabActor;
  at: string;
}>;
const SUBJECT = {
  inquiryId: 'lab-inquiry-1',
  technicalRevisionId: 'lab-technical-revision-1',
  occurrenceId: 'line-1',
  quantity: '2',
  unit: 'шт.',
  productRevisionId: 'lab-control-module-r1',
} as const;
const CURRENCY = { kind: 'SYNTHETIC_KNOWN', code: 'DST' } as const;
const BASIS_POLICY = 'lab-basis-v1';
// Stable, explicitly imaginary dates. The lab rejects observations outside this
// interval; it does not pretend to implement live M3 monetary-age windows.
const OBSERVED = '2020-01-01T00:00:00.000Z';
const EXPIRES = '2100-01-01T00:00:00.000Z';
type LabSeller = 'seller-a' | 'seller-b';
type SyntheticOffer = {
  seller: LabSeller;
  supplierId: string;
  supplierRevisionId: string;
  offerId: string;
  offerRevisionId: string;
  currentRevisionId: string;
  matchId: string;
  currentMatchId: string | null;
  matchState: 'APPROVED' | 'PENDING';
  productRevisionId: string;
  supplierActive: boolean;
  offerActive: boolean;
  unitPrice: string | null;
  priceUnit: string | null;
  currency: string | null;
  sourceBasis: 'EXPLICIT_NO_COMPONENT' | null;
  observedAt: string | null;
  expiresAt: string | null;
};

function source(seller: LabSeller, price: '50' | '60'): SyntheticOffer {
  const tag = seller === 'seller-a' ? 'a' : 'b';
  const offerId = 'lab-offer-' + tag + '-' + price;
  // Our selling entity and the fictional external supplier are different roots.
  const supplierId =
    price === '50' ? 'fictional-source-one' : 'fictional-source-two';
  const matchId = offerId + '-approved-match-1';
  return {
    seller,
    supplierId,
    supplierRevisionId: supplierId + '-profile-v1',
    offerId,
    offerRevisionId: offerId + '-r1',
    currentRevisionId: offerId + '-r1',
    matchId,
    currentMatchId: matchId,
    matchState: 'APPROVED',
    productRevisionId: SUBJECT.productRevisionId,
    supplierActive: true,
    offerActive: true,
    unitPrice: price,
    priceUnit: SUBJECT.unit,
    currency: CURRENCY.code,
    sourceBasis: 'EXPLICIT_NO_COMPONENT',
    observedAt: OBSERVED,
    expiresAt: EXPIRES,
  };
}
const first = source('seller-a', '50');
// Preserved historical observation of the SAME offer. Although it was an exact
// DST 40 quote from the same supplier, its current pointer is now r1 (DST 50).
// It must never be shown in the choice menu, selected, or used to repair a draft.
const superseded: SyntheticOffer = {
  ...first,
  offerRevisionId: 'lab-offer-a-50-r0',
  unitPrice: '40',
};
const sources: readonly SyntheticOffer[] = [
  superseded,
  first,
  source('seller-a', '60'),
  source('seller-b', '50'),
  source('seller-b', '60'),
];

function stamp(value: unknown, code: Failure): string {
  requireThat(typeof value === 'string' && value.length <= 24, code);
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(
    value,
  );
  requireThat(m && m[0] === value && m[1] && !m[1].startsWith('0000-'), code);
  const canonical = m[1] + '.' + (m[2] ?? '').padEnd(3, '0') + 'Z';
  const n = Date.parse(canonical);
  requireThat(
    Number.isFinite(n) && new Date(n).toISOString() === canonical,
    code,
  );
  return canonical;
}
function exactInput(
  v: unknown,
): v is { offerRevisionId: string; reason: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  if (proto !== null && proto !== Object.prototype) return false;
  const keys = Reflect.ownKeys(v);
  return (
    keys.length === 2 &&
    ['offerRevisionId', 'reason'].every((key) => {
      const d = Object.getOwnPropertyDescriptor(v, key);
      return (
        !!d &&
        d.enumerable &&
        Object.hasOwn(d, 'value') &&
        typeof d.value === 'string'
      );
    })
  );
}
function validLabel(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= 96 &&
    !/[^A-Za-z0-9._:-]/.test(s)
  );
}
function validReason(s: string): boolean {
  if (s.length > 256 || !s.trim()) return false;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 32 || (cp >= 127 && cp <= 159) || (cp >= 0xd800 && cp <= 0xdfff))
      return false;
  }
  return true;
}
function validateContext(c: LabProcurementContext) {
  requireThat(
    c &&
      typeof c === 'object' &&
      c.actor?.role === 'MANAGER' &&
      validLabel(c.actor.id),
    'FORBIDDEN',
  );
  requireThat(
    c.inquiryId === SUBJECT.inquiryId &&
      c.technicalRevisionId === SUBJECT.technicalRevisionId &&
      c.occurrenceId === SUBJECT.occurrenceId &&
      c.quantity === SUBJECT.quantity &&
      c.unit === SUBJECT.unit &&
      (c.sellerId === 'seller-a' || c.sellerId === 'seller-b') &&
      c.sellerProfileVersion === c.sellerId + '-v1',
    'CONFLICT',
  );
  return stamp(c.at, 'INVALID_INPUT');
}

/** UI hints only. Listing an offer is neither selection nor a current receipt. */
export function listLabProcurementOffers(sellerId: string) {
  return sources
    .filter(
      (s) => s.seller === sellerId && s.offerRevisionId === s.currentRevisionId,
    )
    .map((s) => ({
      offerRevisionId: s.offerRevisionId,
      label: s.unitPrice === '50' ? 'Учебный источник 1' : 'Учебный источник 2',
      unitPrice: s.unitPrice!,
      unit: s.priceUnit!,
      currency: CURRENCY.code,
    }));
}

/** Pure eligibility, never an input channel for source facts. The command below
 * always uses the private, closed M5 catalog; this predicate cannot issue a receipt. */
export function isEligibleLabProcurementObservation(
  observations: readonly SyntheticOffer[],
  offerRevisionId: string,
  context: LabProcurementContext,
): boolean {
  const at = validateContext(context);
  const rows = observations.filter(
    (s) => s.offerRevisionId === offerRevisionId,
  );
  if (rows.length !== 1) return false;
  const s = rows[0]!;
  if (
    s.seller !== context.sellerId ||
    s.supplierActive !== true ||
    s.offerActive !== true ||
    s.supplierId === s.seller ||
    s.currentRevisionId !== s.offerRevisionId ||
    s.currentMatchId !== s.matchId ||
    s.matchState !== 'APPROVED' ||
    s.productRevisionId !== SUBJECT.productRevisionId ||
    !validLabel(s.offerId) ||
    !validLabel(s.offerRevisionId) ||
    !validLabel(s.supplierId) ||
    !validLabel(s.supplierRevisionId) ||
    !validLabel(s.matchId) ||
    typeof s.unitPrice !== 'string' ||
    s.unitPrice.length > 64 ||
    !/^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(s.unitPrice) ||
    s.unitPrice.trim() !== s.unitPrice ||
    s.priceUnit !== context.unit ||
    s.currency !== CURRENCY.code ||
    s.sourceBasis !== 'EXPLICIT_NO_COMPONENT' ||
    !s.observedAt ||
    !s.expiresAt
  )
    return false;
  try {
    return (
      stamp(s.observedAt, 'CONFLICT') <= at &&
      at < stamp(s.expiresAt, 'CONFLICT')
    );
  } catch {
    return false;
  }
}

function materialize(
  offerRevisionId: string,
  reason: string,
  c: LabProcurementContext,
) {
  const selectedAt = validateContext(c);
  requireThat(
    isEligibleLabProcurementObservation(sources, offerRevisionId, c),
    'CONFLICT',
  );
  const offer = sources.find((s) => s.offerRevisionId === offerRevisionId)!;
  // Pin independently sourced receipts; no amount, implied unit, VAT statement
  // or price/FX override supplied by a client can flow into this construction.
  const p = offerRevisionId + '-' + c.sellerProfileVersion;
  const exact = extendSyntheticRationalProcurement({
    occurrenceRef: c.occurrenceId,
    contributionRef: 'procurement-' + c.occurrenceId,
    offerFixtureRef: offerRevisionId,
    quantity: c.quantity,
    requestedUnit: c.unit,
    quotePrice: offer.unitPrice!,
    priceUnit: offer.priceUnit!,
    sourceCurrency: CURRENCY,
    calculationCurrency: CURRENCY,
    units: {
      kind: 'IDENTICAL',
      receiptRef: p + '-units',
      from: c.unit,
      to: offer.priceUnit!,
    },
    billing: { kind: 'AS_CONVERTED', receiptRef: p + '-billing' },
    basis: {
      kind: 'WHOLE_QUOTED',
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      policyRef: BASIS_POLICY,
      receiptRef: p + '-basis',
    },
    fx: {
      kind: 'IDENTICAL',
      receiptRef: p + '-fx',
      from: CURRENCY.code,
      to: CURRENCY.code,
    },
  });
  const numerator = BigInt(exact.targetExtension.numerator) * 100n;
  const denominator = BigInt(exact.targetExtension.denominator);
  requireThat(numerator % denominator === 0n, 'CONFLICT');
  // The LabLine monetary minor-unit field is an exact display/storage subset.
  // Never round a fractional procurement cost to make it fit a sale DTO.
  const targetCostMinor = (numerator / denominator).toString();
  return {
    kind: 'M5_FICTIONAL_PROCUREMENT_CHOICE' as const,
    inquiryId: c.inquiryId,
    technicalRevisionId: c.technicalRevisionId,
    occurrenceId: c.occurrenceId,
    quantity: c.quantity,
    unit: c.unit,
    sellerId: c.sellerId,
    sellerProfileVersion: c.sellerProfileVersion,
    selectedBy: c.actor.id,
    selectedAt,
    reason,
    offerRevisionId,
    source: { ...offer },
    unitEvidenceRef: p + '-unit-proof',
    amountEvidenceRef: p + '-amount-proof',
    eligibilityAtSelection: 'CURRENT' as const,
    exact,
    contribution: exact.contribution,
    targetCostMinor,
  };
}
export type LabProcurementSelection = ReturnType<typeof materialize>;

/** Called by the authenticated lab manager action; not by an engineer sign-off. */
export function selectLabProcurement(
  input: unknown,
  context: LabProcurementContext,
): LabProcurementSelection {
  validateContext(context);
  requireThat(
    exactInput(input) &&
      validLabel(input.offerRevisionId) &&
      validReason(input.reason),
    'INVALID_INPUT',
  );
  return materialize(input.offerRevisionId, input.reason, context);
}

/** For unapproved work only. The caller must also bind this exact receipt to its
 * persisted creation event/version; issuer identity is not proven by a POJO.
 * Historical approved quotes use immutable snapshots, not the current fixture. */
export function resolveLabProcurement(
  selection: LabProcurementSelection,
  context: LabProcurementContext,
): { contribution: SyntheticCostContribution; targetCostMinor: string } {
  const currentAt = validateContext(context);
  requireThat(
    selection &&
      typeof selection === 'object' &&
      validLabel(selection.offerRevisionId) &&
      validLabel(selection.selectedBy) &&
      typeof selection.reason === 'string' &&
      validReason(selection.reason),
    'CONFLICT',
  );
  const selectedAt = stamp(selection.selectedAt, 'CONFLICT');
  requireThat(
    selectedAt <= currentAt &&
      isEligibleLabProcurementObservation(
        sources,
        selection.offerRevisionId,
        context,
      ),
    'CONFLICT',
  );
  const rebuilt = materialize(selection.offerRevisionId, selection.reason, {
    ...context,
    at: selectedAt,
    actor: { role: 'MANAGER', id: selection.selectedBy },
  });
  requireThat(isDeepStrictEqual(selection, rebuilt), 'CONFLICT');
  return {
    contribution: rebuilt.contribution,
    targetCostMinor: rebuilt.targetCostMinor,
  };
}
