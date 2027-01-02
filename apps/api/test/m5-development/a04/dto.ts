/** Closed 07 user intent only. Exact immutable calculation and sealed witness
 * refs are checked natively. No caller-supplied amounts, actor or display IDs. */
import { closed, invalid, uuid } from '../costing.dto.js';
import { reason } from '../a02/l/dto.js';
export {
  canonical,
  digest,
  invalid,
  uuid,
  requireHeaders,
  listQuery,
  emptyQuery,
  sourcePermissions,
} from '../costing.dto.js';

export const quoteRead = 'quotes.read',
  quoteHistory = 'quotes.history.read',
  quoteWrite = 'quotes.drafts.write',
  quoteApprove = 'quotes.approve';
export type QuoteIntent = {
  costingId: string;
  calculationVersionRef: string;
  costingVersion: number;
  assessmentVersionRef: string;
  technicalWitnessVersionRef: string;
  sellerQuoteProfileVersionRef: string;
  displayWitnessVersionRef: string;
  terms: { versionRef: string; evidenceRef: string };
  presentation: 'LINE' | 'SUMMARY' | 'MIXED';
  detailSectionRefs: string[];
  parts: { sectionRefs: string[] }[];
  expiresAt: string;
  reason: string;
};
const baseKeys = [
  'costingId',
  'calculationVersionRef',
  'costingVersion',
  'assessmentVersionRef',
  'technicalWitnessVersionRef',
  'sellerQuoteProfileVersionRef',
  'displayWitnessVersionRef',
  'terms',
  'presentation',
  'detailSectionRefs',
  'parts',
  'expiresAt',
  'reason',
] as const;
export type CreateInput = QuoteIntent & { inquiryId: string };
export type SuccessorInput = QuoteIntent & { parentDraftVersionRef: string };
export type NewRevisionInput = SuccessorInput & {
  predecessorRevisionRef: string;
};
export type ApprovalInput = { draftVersionRef: string };
function refs(v: unknown, min: number, max: number): string[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) return invalid();
  const a = v.map(uuid);
  if (new Set(a).size !== a.length) return invalid();
  return a;
}
export function stamp(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length !== 27 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v) ||
    v.startsWith('0000-')
  )
    return invalid();
  const millis = v.slice(0, 23) + 'Z',
    d = new Date(millis);
  if (!Number.isFinite(d.getTime()) || d.toISOString() !== millis)
    return invalid();
  return v;
}
function intent(x: Record<string, unknown>): QuoteIntent {
  const { presentation, costingVersion } = x;
  if (
    presentation !== 'LINE' &&
    presentation !== 'SUMMARY' &&
    presentation !== 'MIXED'
  )
    return invalid();
  if (
    typeof costingVersion !== 'number' ||
    !Number.isInteger(costingVersion) ||
    costingVersion < 1 ||
    costingVersion > 2147483647
  )
    return invalid();
  const details = refs(x.detailSectionRefs, 0, 32);
  if (presentation === 'MIXED' ? details.length < 1 : details.length !== 0)
    return invalid();
  if (!Array.isArray(x.parts) || x.parts.length < 1 || x.parts.length > 32)
    return invalid();
  const parts = x.parts.map((p) => ({
    sectionRefs: refs(closed(p, ['sectionRefs']).sectionRefs, 1, 32),
  }));
  const all = parts.flatMap((p) => p.sectionRefs);
  if (
    all.length > 32 ||
    new Set(all).size !== all.length ||
    details.some((s) => !all.includes(s)) ||
    (presentation === 'MIXED' && details.length === all.length)
  )
    return invalid();
  const t = closed(x.terms, ['versionRef', 'evidenceRef']);
  return {
    costingId: uuid(x.costingId),
    calculationVersionRef: uuid(x.calculationVersionRef),
    costingVersion,
    assessmentVersionRef: uuid(x.assessmentVersionRef),
    technicalWitnessVersionRef: uuid(x.technicalWitnessVersionRef),
    sellerQuoteProfileVersionRef: uuid(x.sellerQuoteProfileVersionRef),
    displayWitnessVersionRef: uuid(x.displayWitnessVersionRef),
    terms: { versionRef: uuid(t.versionRef), evidenceRef: uuid(t.evidenceRef) },
    presentation,
    detailSectionRefs: details,
    parts,
    expiresAt: stamp(x.expiresAt),
    reason: reason(x.reason),
  };
}
export function parseCreate(value: unknown): CreateInput {
  const x = closed(value, [...baseKeys, 'inquiryId']);
  return { ...intent(x), inquiryId: uuid(x.inquiryId) };
}
export function parseSuccessor(value: unknown): SuccessorInput {
  const x = closed(value, [...baseKeys, 'parentDraftVersionRef']);
  return { ...intent(x), parentDraftVersionRef: uuid(x.parentDraftVersionRef) };
}
export function parseNewRevision(value: unknown): NewRevisionInput {
  const x = closed(value, [
    ...baseKeys,
    'parentDraftVersionRef',
    'predecessorRevisionRef',
  ]);
  return {
    ...intent(x),
    parentDraftVersionRef: uuid(x.parentDraftVersionRef),
    predecessorRevisionRef: uuid(x.predecessorRevisionRef),
  };
}
export function parseApproval(value: unknown): ApprovalInput {
  const x = closed(value, ['draftVersionRef']);
  return { draftVersionRef: uuid(x.draftVersionRef) };
}
