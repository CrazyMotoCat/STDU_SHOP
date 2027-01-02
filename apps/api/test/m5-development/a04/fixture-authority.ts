/** Exact predecessor authority and independently sealed Q witnesses. Native
 * owner profile reconstructs snapshots under prior P/C/L/M and Q locks. */
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../../src/generated/prisma/client.js';
import { StaffError } from '../../../src/identity/errors.js';
import { canonical, digest, type QuoteIntent } from './dto.js';
import { assertCandidateResponseBudget } from '../a02/c/fixture-authority.js';
import {
  evaluateA04QuoteDraft,
  evaluateA04QuoteApproval,
  A04QuoteError,
  type A04QuoteContext,
  type A04QuoteDraftInput,
  type A04QuoteApprovalInput,
  type A04TechnicalWitness,
  type A04SellerQuoteProfile,
  type A04TermsWitness,
  type A04DisplayWitness,
  type A04DisplayRefs,
} from './quote-projection.js';
import type { A03MarginInput } from '../a03/margin-assessment.js';
type Tx = Prisma.TransactionClient;
export type ContextSelection = {
  costingId: string;
  calculationVersionRef: string;
  assessmentVersionRef: string;
  costingVersion: number;
};
export type WitnessSelection = {
  technicalWitnessVersionRef: string;
  sellerQuoteProfileVersionRef: string;
  displayWitnessVersionRef: string;
  terms: { versionRef: string; evidenceRef: string };
};
export type ContextAuthority = {
  context: A04QuoteContext;
  marginInput: A03MarginInput;
};
export type WitnessAuthority = {
  technicalWitness: A04TechnicalWitness;
  sellerProfile: A04SellerQuoteProfile;
  termsWitness: A04TermsWitness;
  displayWitness: A04DisplayWitness;
};
export type QuoteAuthority = ContextAuthority & WitnessAuthority;
export const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export function stale(): never {
  throw new StaffError('VERSION_CONFLICT', [
    { field: 'calculationVersionRef', code: 'RECALCULATE_REQUIRED' },
  ]);
}
export function invalidState(field: string, code: string): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [{ field, code }]);
}
function requiredKeys(
  v: unknown,
  keys: readonly string[],
): asserts v is Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k))
  )
    throw new StaffError('DEPENDENCY_UNAVAILABLE');
}
// Keep room for fixed metadata/digests in the aggregate 8MiB private envelope.
export const STORED_PAIR_MAX = 8n * 1024n * 1024n - 4096n;
export function assertStoredTextBudget(bytes: bigint, reading = false) {
  if (bytes < 1n || bytes > STORED_PAIR_MAX) {
    if (reading) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return invalidState('draftVersionRef', 'ARITHMETIC_LIMIT');
  }
}
export async function assertPersistedPairBudget(
  tx: Tx,
  input: unknown,
  projection: unknown,
) {
  // PostgreSQL JSONB text adds separators/spaces. Check its actual serialized
  // size, not only JS canonical bytes, before persisting either immutable pair.
  const [r] = await tx.$queryRaw<
    { bytes: bigint }[]
  >`SELECT octet_length((${canonical(input)}::jsonb)::text)::bigint+octet_length((${canonical(projection)}::jsonb)::text)::bigint AS bytes`;
  if (!r) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  assertStoredTextBudget(r.bytes);
}
export async function nativeClock(tx: Tx): Promise<string> {
  const [x] = await tx.$queryRaw<
    { at: string }[]
  >`SELECT m5dev.utc_text(clock_timestamp()) AS at`;
  if (!x) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return x.at;
}
export async function lockCosting(
  tx: Tx,
  inquiryId: string,
  costingId: string,
) {
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id::text id FROM m5dev.costing_root WHERE id=${costingId}::uuid AND inquiry_id=${inquiryId}::uuid FOR SHARE`;
  if (!row) return stale();
}
export async function contextAuthority(
  tx: Tx,
  inquiryId: string,
  selection: ContextSelection,
  at: string,
): Promise<ContextAuthority> {
  // q_lock_context is a verified isolated native function. It independently
  // reconstructs exact current M assessment, immutable P/C/L proof and locks
  // all earlier source versions, including every applicable L rule candidate.
  const [r] = await tx.$queryRaw<
    { value: ContextAuthority }[]
  >`SELECT m5dev.q_lock_context(${inquiryId}::uuid,${selection.costingId}::uuid,${selection.calculationVersionRef}::uuid,${selection.assessmentVersionRef}::uuid,${selection.costingVersion}::integer,${at}::timestamptz) AS value`;
  if (!r) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  requiredKeys(r.value, ['context', 'marginInput']);
  assertCandidateResponseBudget(r.value);
  const { context: c, marginInput: m } = r.value;
  if (
    c.inquiryRef !== inquiryId ||
    c.costingRef !== selection.costingId ||
    c.calculationVersionRef !== selection.calculationVersionRef ||
    c.assessmentVersionRef !== selection.assessmentVersionRef ||
    c.costingGeneration !== selection.costingVersion ||
    c.marginInputDigest !== digest(m) ||
    c.salesInputDigest !== digest(m.sales)
  )
    return stale();
  return r.value;
}
export async function witnessAuthority(
  tx: Tx,
  c: A04QuoteContext,
  s: WitnessSelection,
  managerId: string,
  engineerId: string,
  at: string,
): Promise<WitnessAuthority> {
  const [r] = await tx.$queryRaw<
    { value: WitnessAuthority }[]
  >`SELECT m5dev.q_lock_witnesses(${canonical(c)}::jsonb,${s.technicalWitnessVersionRef}::uuid,${s.sellerQuoteProfileVersionRef}::uuid,${s.terms.versionRef}::uuid,${s.displayWitnessVersionRef}::uuid,${managerId}::uuid,${at}::timestamptz) AS value`;
  if (!r) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  requiredKeys(r.value, [
    'technicalWitness',
    'sellerProfile',
    'termsWitness',
    'displayWitness',
  ]);
  assertCandidateResponseBudget(r.value);
  const {
    technicalWitness: t,
    sellerProfile: p,
    termsWitness: u,
    displayWitness: d,
  } = r.value;
  if (
    t.witnessVersionRef !== s.technicalWitnessVersionRef ||
    t.engineerRef !== engineerId ||
    t.engineerRef === managerId ||
    p.versionRef !== s.sellerQuoteProfileVersionRef ||
    u.versionRef !== s.terms.versionRef ||
    u.evidenceRef !== s.terms.evidenceRef ||
    d.versionRef !== s.displayWitnessVersionRef
  )
    return stale();
  return r.value;
}
export async function lockAuthority(
  tx: Tx,
  inquiryId: string,
  s: ContextSelection & WitnessSelection,
  managerId: string,
  engineerId: string,
  at: string,
): Promise<QuoteAuthority> {
  const c = await contextAuthority(tx, inquiryId, s, at);
  const w = await witnessAuthority(tx, c.context, s, managerId, engineerId, at);
  return { ...c, ...w };
}
export function selectionFromDraft(
  d: A04QuoteDraftInput,
): ContextSelection & WitnessSelection {
  const c = d.context;
  return {
    costingId: c.costingRef,
    calculationVersionRef: c.calculationVersionRef,
    assessmentVersionRef: c.assessmentVersionRef,
    costingVersion: c.costingGeneration,
    technicalWitnessVersionRef: d.technicalWitness.witnessVersionRef,
    sellerQuoteProfileVersionRef: d.sellerProfile.versionRef,
    terms: {
      versionRef: d.termsWitness.versionRef,
      evidenceRef: d.termsWitness.evidenceRef,
    },
    displayWitnessVersionRef: d.displayWitness.versionRef,
  };
}
export function samePinnedAuthority(d: A04QuoteDraftInput, q: QuoteAuthority) {
  const pinned = {
    context: d.context,
    marginInput: d.marginInput,
    technicalWitness: d.technicalWitness,
    sellerProfile: d.sellerProfile,
    termsWitness: d.termsWitness,
    displayWitness: d.displayWitness,
  };
  if (!equal(pinned, q)) return stale();
}
export function displayRefs(
  q: Pick<A04QuoteDraftInput, 'displayWitness' | 'intent'>,
): A04DisplayRefs {
  return {
    quoteRef: randomUUID(),
    parts: q.intent.parts.map((p) => ({
      partRef: p.partRef,
      displayRef: randomUUID(),
    })),
    sections: q.displayWitness.sections.map((s) => ({
      sectionRef: s.sectionRef,
      displayRef: randomUUID(),
    })),
    lines: q.displayWitness.lines.map((l) => ({
      salesLineRef: l.salesLineRef,
      displayRef: randomUUID(),
    })),
  };
}
export function materializeDraft(
  input: QuoteIntent,
  q: QuoteAuthority,
  pin: {
    packageRef: string;
    quoteDraftRef: string;
    quoteDraftNo: number;
    parentDraftRef: string | null;
    predecessorRevisionRef: string | null;
    managerRef: string;
    capturedAt: string;
  },
): A04QuoteDraftInput {
  const intent = {
    managerRef: pin.managerRef,
    capturedAt: pin.capturedAt,
    expiresAt: input.expiresAt,
    presentation: input.presentation,
    detailSectionRefs: input.detailSectionRefs,
    parts: input.parts.map((p) => ({
      partRef: randomUUID(),
      sectionRefs: p.sectionRefs,
    })),
    selectedTermsVersionRef: input.terms.versionRef,
    selectedTermsEvidenceRef: input.terms.evidenceRef,
    reason: input.reason,
  };
  return {
    kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
    packageRef: pin.packageRef,
    quoteDraftRef: pin.quoteDraftRef,
    quoteDraftNo: pin.quoteDraftNo,
    parentDraftRef: pin.parentDraftRef,
    predecessorRevisionRef: pin.predecessorRevisionRef,
    ...q,
    intent,
    displayRefs: displayRefs({ displayWitness: q.displayWitness, intent }),
  };
}
function pureError(e: unknown): never {
  if (e instanceof A04QuoteError) {
    if (
      e.code === 'RECALCULATE_REQUIRED' ||
      e.code === 'CALCULATION_CONFLICT' ||
      e.code === 'TECHNICAL_BASIS_CHANGED' ||
      e.code === 'SELLER_PROFILE_CHANGED'
    )
      return stale();
    // Explicit closed business blocker, never raw internal value or source handle.
    return invalidState('draftVersionRef', e.code);
  }
  throw e;
}
export function evaluateDraft(d: A04QuoteDraftInput) {
  try {
    assertCandidateResponseBudget(d);
    const r = evaluateA04QuoteDraft(d);
    assertCandidateResponseBudget(r);
    if (
      r.fullDomainState !== 'INCOMPLETE' ||
      r.authority !== 'M5_OWNED_SYNTHETIC_TEST_ONLY' ||
      r.projectionDigest !== digest(r.projection)
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return r;
  } catch (e) {
    return pureError(e);
  }
}
export function evaluateApproval(d: A04QuoteApprovalInput) {
  try {
    assertCandidateResponseBudget(d);
    const r = evaluateA04QuoteApproval(d);
    assertCandidateResponseBudget(r);
    if (
      r.fullDomainState !== 'INCOMPLETE' ||
      r.authority !== 'M5_OWNED_SYNTHETIC_TEST_ONLY' ||
      r.draftDigest !== d.expectedDraftDigest ||
      r.projectionDigest !== digest(r.projection)
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return r;
  } catch (e) {
    return pureError(e);
  }
}
export { checkedProjection } from './safe-projection.js';
