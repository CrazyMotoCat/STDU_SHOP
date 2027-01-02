import { Prisma } from '../../src/generated/prisma/client.js';
import { StaffError } from '../../src/identity/errors.js';
import {
  canonical,
  MAX_CANDIDATES,
  MAX_OCCURRENCES,
  type Confirmation,
} from './costing.dto.js';

type Tx = Prisma.TransactionClient;
export const stale = (): never => {
  throw new StaffError('VERSION_CONFLICT');
};
export type Basis = {
  id: string;
  inquiryId: string;
  digest: string;
  current: boolean;
};
export type Seller = {
  id: string;
  sellerRef: string;
  currency: string;
  current: boolean;
};
export type Occurrence = {
  occurrenceRef: string;
  ordinal: number;
  productRef: string;
  productVersionRef: string;
  quantity: string;
  unit: string;
};
export type Offer = {
  revisionRef: string;
  offerRef: string;
  supplierRef: string;
  supplierVersionRef: string;
  sellerProfileRef: string;
  productRef: string;
  productVersionRef: string;
  effectiveMatchRef: string;
  monetaryBasisRevisionRef: string;
  amount: string;
  currency: string;
  unit: string;
  sourceObservedAt: string;
  recordedAt: string;
  expiresAt: string;
  cutoffAt: string;
  current: boolean;
  supplierActive: boolean;
  offerActive: boolean;
  matchCurrent: boolean;
  unitEvidenceRef: string;
  billingEvidenceRef: string;
  amountBasisEvidenceRef: string;
  fxEvidenceRef: string;
};
export type SourceSnapshot = Confirmation & {
  offerRef: string;
  offerRevisionRef: string;
  supplierRef: string;
  supplierVersionRef: string;
  sellerFinancialProfileVersionRef: string;
  productRef: string;
  productVersionRef: string;
  effectiveMatchRef: string;
  monetaryBasisRevisionRef: string;
  quotedAmount: string;
  currency: 'DST';
  priceUnit: 'PCS';
  requestedUnit: 'PCS';
  requestedQuantity: string;
  sourceObservedAt: string;
  recordedAt: string;
  expiresAt: string;
  cutoffAt: string;
};
const exactDecimal = /^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;
const utc6 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
export async function lockedBasis(
  tx: Tx,
  basisId: string,
  inquiryId: string,
): Promise<Basis> {
  const [basis] = await tx.$queryRaw<
    Basis[]
  >`SELECT id::text AS id, inquiry_id::text AS "inquiryId",digest,is_current AS "current" FROM m5dev.fixture_basis WHERE id=${basisId}::uuid FOR SHARE`;
  if (
    !basis ||
    !basis.current ||
    basis.inquiryId !== inquiryId ||
    !/^[a-f0-9]{64}$/.test(basis.digest)
  )
    return stale();
  return basis;
}
export async function lockedSeller(
  tx: Tx,
  sellerId: string,
  currency: string,
): Promise<Seller> {
  const [seller] = await tx.$queryRaw<
    Seller[]
  >`SELECT id::text AS id,seller_ref::text AS "sellerRef",currency,is_current AS "current" FROM m5dev.fixture_seller_profile WHERE id=${sellerId}::uuid FOR SHARE`;
  if (
    !seller ||
    !seller.current ||
    seller.currency !== currency ||
    currency !== 'DST'
  )
    return stale();
  return seller;
}
export async function technicalOccurrences(
  tx: Tx,
  basisId: string,
): Promise<Occurrence[]> {
  const rows = await tx.$queryRaw<
    Occurrence[]
  >`SELECT occurrence_ref::text AS "occurrenceRef",ordinal,product_ref::text AS "productRef",product_version_ref::text AS "productVersionRef",quantity,unit
 FROM m5dev.fixture_occurrence WHERE basis_id=${basisId}::uuid ORDER BY ordinal,occurrence_ref LIMIT ${MAX_OCCURRENCES + 1}`;
  if (
    rows.length < 1 ||
    rows.length > MAX_OCCURRENCES ||
    rows.some(
      (x) =>
        x.unit !== 'PCS' ||
        x.quantity.length > 64 ||
        !exactDecimal.test(x.quantity),
    )
  )
    return stale();
  return rows;
}
const offerColumns = Prisma.sql`revision_ref::text AS "revisionRef",offer_ref::text AS "offerRef",supplier_ref::text AS "supplierRef",supplier_version_ref::text AS "supplierVersionRef",seller_profile_ref::text AS "sellerProfileRef",
 product_ref::text AS "productRef",product_version_ref::text AS "productVersionRef",effective_match_ref::text AS "effectiveMatchRef",monetary_basis_revision_ref::text AS "monetaryBasisRevisionRef",amount,currency,unit,
 to_char(source_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sourceObservedAt",
 to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt",
 to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
 to_char(cutoff_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cutoffAt",
 is_current AS "current",supplier_active AS "supplierActive",offer_active AS "offerActive",match_current AS "matchCurrent",
 unit_evidence_ref::text AS "unitEvidenceRef",billing_evidence_ref::text AS "billingEvidenceRef",amount_basis_evidence_ref::text AS "amountBasisEvidenceRef",fx_evidence_ref::text AS "fxEvidenceRef"`;
export async function lockedOffer(tx: Tx, revisionRef: string): Promise<Offer> {
  const [offer] = await tx.$queryRaw<Offer[]>(
    Prisma.sql`SELECT ${offerColumns} FROM m5dev.fixture_offer_revision WHERE revision_ref=${revisionRef}::uuid FOR SHARE`,
  );
  if (!offer) return stale();
  return offer;
}
export async function lockedCandidates(
  tx: Tx,
  seller: Seller,
  occurrence: Occurrence,
): Promise<Offer[]> {
  const rows = await tx.$queryRaw<
    Offer[]
  >(Prisma.sql`SELECT ${offerColumns} FROM m5dev.fixture_offer_revision
 WHERE seller_profile_ref=${seller.id}::uuid AND product_ref=${occurrence.productRef}::uuid AND product_version_ref=${occurrence.productVersionRef}::uuid AND is_current
 ORDER BY revision_ref LIMIT ${MAX_CANDIDATES + 1} FOR SHARE`);
  if (rows.length > MAX_CANDIDATES) return stale();
  return rows;
}
export function expectedConfirmation(offer: Offer): Confirmation {
  return {
    unitConfirmation: {
      kind: 'IDENTICAL',
      priceUnit: 'PCS',
      requestedUnit: 'PCS',
      evidenceRef: offer.unitEvidenceRef,
    },
    billingConfirmation: {
      kind: 'AS_CONVERTED',
      evidenceRef: offer.billingEvidenceRef,
    },
    amountBasisConfirmation: {
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      operation: 'WHOLE_QUOTED',
      evidenceRef: offer.amountBasisEvidenceRef,
    },
    fxConfirmation: {
      kind: 'IDENTICAL_CURRENCY',
      fromCurrency: 'DST',
      toCurrency: 'DST',
      evidenceRef: offer.fxEvidenceRef,
    },
  };
}
export async function sourceSnapshot(
  tx: Tx,
  offer: Offer,
  occurrence: Occurrence,
  seller: Seller,
  confirmation: Confirmation,
  at: string,
): Promise<SourceSnapshot> {
  if (
    !offer.current ||
    !offer.supplierActive ||
    !offer.offerActive ||
    !offer.matchCurrent ||
    offer.sellerProfileRef !== seller.id ||
    offer.productRef !== occurrence.productRef ||
    offer.productVersionRef !== occurrence.productVersionRef ||
    offer.currency !== 'DST' ||
    seller.currency !== 'DST' ||
    offer.unit !== 'PCS' ||
    occurrence.unit !== 'PCS' ||
    offer.amount.length > 64 ||
    !exactDecimal.test(offer.amount) ||
    ![
      offer.sourceObservedAt,
      offer.recordedAt,
      offer.expiresAt,
      offer.cutoffAt,
    ].every((x) => utc6.test(x)) ||
    canonical(confirmation) !== canonical(expectedConfirmation(offer))
  )
    return stale();
  // One final native UTC microsecond decision instant, already sampled after
  // authorized actor, inquiry, root and fixture source locks. Explicit expiry
  // is the only supported source age policy in A01.
  const [row] = await tx.$queryRaw<{ eligible: boolean }[]>`SELECT
 (expires_at=cutoff_at AND expires_at>${at}::timestamptz AND source_observed_at<=${at}::timestamptz AND recorded_at<=${at}::timestamptz) AS eligible
 FROM m5dev.fixture_offer_revision WHERE revision_ref=${offer.revisionRef}::uuid`;
  if (!row?.eligible) return stale();
  return {
    offerRef: offer.offerRef,
    offerRevisionRef: offer.revisionRef,
    supplierRef: offer.supplierRef,
    supplierVersionRef: offer.supplierVersionRef,
    sellerFinancialProfileVersionRef: seller.id,
    productRef: offer.productRef,
    productVersionRef: offer.productVersionRef,
    effectiveMatchRef: offer.effectiveMatchRef,
    monetaryBasisRevisionRef: offer.monetaryBasisRevisionRef,
    quotedAmount: offer.amount,
    currency: 'DST',
    priceUnit: 'PCS',
    requestedUnit: 'PCS',
    requestedQuantity: occurrence.quantity,
    sourceObservedAt: offer.sourceObservedAt,
    recordedAt: offer.recordedAt,
    expiresAt: offer.expiresAt,
    cutoffAt: offer.cutoffAt,
    ...confirmation,
  };
}
