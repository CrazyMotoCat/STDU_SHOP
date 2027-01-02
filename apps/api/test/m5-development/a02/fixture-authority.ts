/** Sealed owner-fixture data only; all authority locks and native time checks
 * precede use, never transform old A01 amounts into a new policy. */
import { Prisma } from '../../../src/generated/prisma/client.js';
import { StaffError } from '../../../src/identity/errors.js';
import { randomUUID } from 'node:crypto';
import { canonical, type NewChoice } from './dto.js';
import type { Basis, Seller, Occurrence } from '../fixture-authority.js';
export {
  lockedBasis,
  lockedSeller,
  technicalOccurrences,
  stale,
  type Basis,
  type Seller,
  type Occurrence,
} from '../fixture-authority.js';
import type {
  A02SourceSnapshot,
  A02UnitConfirmation,
  A02BillingConfirmation,
  A02AmountBasisConfirmation,
  A02FxConfirmation,
  A02ChoiceReceipt,
} from './procurement.js';
type Tx = Prisma.TransactionClient;
type WithoutRef<T> = T extends unknown ? Omit<T, 'receiptRef'> : never;
export type Policy = { id: string; sellerProfileRef: string; current: boolean };
export type Authority = {
  revisionRef: string;
  offerRef: string;
  sellerProfileRef: string;
  policyRef: string;
  productRef: string;
  productVersionRef: string;
  requestedUnit: string;
  source: A02SourceSnapshot;
  unitConfirmation: WithoutRef<A02UnitConfirmation>;
  billingConfirmation: WithoutRef<A02BillingConfirmation>;
  amountBasisConfirmation: WithoutRef<A02AmountBasisConfirmation>;
  fxConfirmation: WithoutRef<A02FxConfirmation>;
};
const columns = Prisma.sql`revision_ref::text AS "revisionRef",offer_ref::text AS "offerRef",seller_profile_ref::text AS "sellerProfileRef",cost_basis_policy_ref::text AS "policyRef",product_ref::text AS "productRef",product_version_ref::text AS "productVersionRef",requested_unit AS "requestedUnit",source_snapshot AS source,unit_confirmation AS "unitConfirmation",billing_confirmation AS "billingConfirmation",amount_basis_confirmation AS "amountBasisConfirmation",fx_confirmation AS "fxConfirmation"`;
export function recalc(): never {
  throw new StaffError('VERSION_CONFLICT', [
    { field: 'draftVersionRef', code: 'RECALCULATE_REQUIRED' },
  ]);
}
export function unresolvedLegacy(): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [
    { field: 'costBasisPolicyVersionRef', code: 'PURCHASE_BASIS_UNRESOLVED' },
  ]);
}
export async function lockedPolicy(
  tx: Tx,
  id: string,
  seller: Seller,
): Promise<Policy> {
  const [p] = await tx.$queryRaw<
    Policy[]
  >`SELECT id::text id,seller_profile_ref::text AS "sellerProfileRef",is_current AS "current" FROM m5dev.fixture_a02_policy WHERE id=${id}::uuid FOR SHARE`;
  if (!p || !p.current || p.sellerProfileRef !== seller.id) return recalc();
  return p;
}
export async function lockedAuthority(
  tx: Tx,
  revisionRef: string,
): Promise<Authority> {
  const [a] = await tx.$queryRaw<Authority[]>(
    Prisma.sql`SELECT ${columns} FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=${revisionRef}::uuid FOR SHARE`,
  );
  if (!a) return recalc();
  return a;
}
export async function lockedAuthorities(
  tx: Tx,
  seller: Seller,
  policy: Policy,
  o: Occurrence,
) {
  const rows = await tx.$queryRaw<Authority[]>(
    Prisma.sql`SELECT ${columns} FROM m5dev.fixture_a02_offer_revision WHERE seller_profile_ref=${seller.id}::uuid AND cost_basis_policy_ref=${policy.id}::uuid AND product_ref=${o.productRef}::uuid AND product_version_ref=${o.productVersionRef}::uuid AND requested_unit=${o.unit} AND is_current ORDER BY revision_ref LIMIT 51 FOR SHARE`,
  );
  if (rows.length > 50) return recalc();
  return rows;
}
/** Caller holds authority row and profile locks. Single native UTC6 decision
 * instant was sampled after all waits (also used for session expiry). */
export async function validateAuthority(
  tx: Tx,
  a: Authority,
  o: Occurrence,
  seller: Seller,
  policy: Policy,
  at: string,
) {
  if (
    a.sellerProfileRef !== seller.id ||
    a.policyRef !== policy.id ||
    a.productRef !== o.productRef ||
    a.productVersionRef !== o.productVersionRef ||
    a.requestedUnit !== o.unit ||
    a.source.offerRef !== a.offerRef ||
    a.source.offerRevisionRef !== a.revisionRef ||
    a.source.productRef !== o.productRef ||
    a.source.productVersionRef !== o.productVersionRef ||
    a.amountBasisConfirmation.costBasisPolicyVersionRef !== policy.id ||
    a.unitConfirmation.requestedUnit !== o.unit ||
    a.unitConfirmation.priceUnit !== a.source.priceUnit ||
    a.fxConfirmation.fromCurrency !== a.source.currency ||
    a.fxConfirmation.toCurrency !== 'DST'
  )
    return recalc();
  const [row] = await tx.$queryRaw<
    { valid: boolean }[]
  >`SELECT (is_current AND supplier_active AND offer_active AND match_current AND source_observed_at<=${at}::timestamptz AND recorded_at<=${at}::timestamptz AND expires_at>${at}::timestamptz AND cutoff_at=expires_at
 AND CASE WHEN fx_confirmation->>'kind'='IDENTICAL_CURRENCY' THEN fx_rate_observed_at IS NULL AND fx_valid_until IS NULL
 WHEN fx_confirmation->>'kind'='EXPLICIT_FX' THEN fx_rate_observed_at IS NOT NULL AND fx_rate_observed_at<=${at}::timestamptz AND CASE WHEN fx_confirmation->'validity'->>'kind'='EXPLICIT_UNTIL' THEN fx_valid_until IS NOT NULL AND fx_valid_until>${at}::timestamptz WHEN fx_confirmation->'validity'->>'kind'='EXPLICIT_NO_EXPIRY_REQUIRED' THEN fx_valid_until IS NULL ELSE false END ELSE false END) AS valid
 FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=${a.revisionRef}::uuid`;
  if (!row?.valid) return recalc();
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function addRef<T extends { evidenceRef: string }>(template: T) {
  return { ...template, receiptRef: randomUUID() };
}
function omitRef<T extends { receiptRef: string }>(value: T) {
  const { receiptRef: _ref, ...rest } = value;
  void _ref;
  return rest;
}
export function confirmedEvidence(a: Authority, choice: NewChoice) {
  if (
    choice.offerRef !== a.offerRef ||
    choice.offerRevisionRef !== a.revisionRef ||
    choice.unitEvidenceRef !== a.unitConfirmation.evidenceRef ||
    choice.billingEvidenceRef !== a.billingConfirmation.evidenceRef ||
    choice.amountBasisEvidenceRef !== a.amountBasisConfirmation.evidenceRef ||
    choice.fxEvidenceRef !== a.fxConfirmation.evidenceRef
  )
    return recalc();
}
export function materializeReceipt(
  a: Authority,
  o: Occurrence,
  rootId: string,
  draftId: string,
  basis: Basis,
  seller: Seller,
  policy: Policy,
): A02ChoiceReceipt {
  if (o.unit !== 'PCS') return recalc();
  return {
    receiptRef: randomUUID(),
    originalDraftVersionRef: draftId,
    costingRef: rootId,
    technicalBasisRef: basis.id,
    occurrenceRef: o.occurrenceRef,
    sellerFinancialProfileVersionRef: seller.id,
    costBasisPolicyVersionRef: policy.id,
    requestedQuantity: o.quantity,
    requestedUnit: 'PCS',
    source: a.source,
    unitConfirmation: addRef(a.unitConfirmation),
    billingConfirmation: addRef(a.billingConfirmation),
    amountBasisConfirmation: addRef(a.amountBasisConfirmation),
    fxConfirmation: addRef(a.fxConfirmation),
  } as A02ChoiceReceipt;
}
export function confirmHistoricalReceipt(
  r: A02ChoiceReceipt,
  a: Authority,
  o: Occurrence,
  rootId: string,
  basis: Basis,
  seller: Seller,
  policy: Policy,
) {
  if (
    r.costingRef !== rootId ||
    r.technicalBasisRef !== basis.id ||
    r.occurrenceRef !== o.occurrenceRef ||
    r.sellerFinancialProfileVersionRef !== seller.id ||
    r.costBasisPolicyVersionRef !== policy.id ||
    r.requestedQuantity !== o.quantity ||
    r.requestedUnit !== o.unit ||
    !same(r.source, a.source) ||
    !same(omitRef(r.unitConfirmation), a.unitConfirmation) ||
    !same(omitRef(r.billingConfirmation), a.billingConfirmation) ||
    !same(omitRef(r.amountBasisConfirmation), a.amountBasisConfirmation) ||
    !same(omitRef(r.fxConfirmation), a.fxConfirmation)
  )
    return recalc();
}
export function candidate(a: Authority) {
  return {
    offerRef: a.offerRef,
    offerRevisionRef: a.revisionRef,
    source: a.source,
    unitConfirmation: a.unitConfirmation,
    billingConfirmation: a.billingConfirmation,
    amountBasisConfirmation: a.amountBasisConfirmation,
    fxConfirmation: a.fxConfirmation,
  };
}
