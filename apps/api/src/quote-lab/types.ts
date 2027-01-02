import type { LabProcurementSelection } from './procurement.js';
import type { LabNotificationEvent } from './notification-receiver.js';

/** Isolated, synthetic-only contract. Never imported by the production application. */
export type LabRole = 'ENGINEER' | 'MANAGER';
export type LabActor = { role: LabRole; id: string };
export type LabPresentation = 'LINE' | 'SUMMARY' | 'MIXED';
export type LabSection = { id: string; title: string };
export type LabSeller = {
  id: string;
  profileVersion: string;
  name: string;
  bankDetails: string;
  taxLabel: string;
};
export type LabLine = {
  id: string;
  sectionId: string;
  title: string;
  quantity: string;
  unit: string;
  // A technical-only equipment row has no assumed money. Only its manual basis fills these four.
  baseMinor: string | null;
  taxMinor: string | null;
  totalMinor: string | null;
  internalCostMinor: string | null;
  internalSource: string;
};
export type LabCalculation = {
  id: string;
  sellerId: string;
  sellerProfileVersion: string;
  technicalRevisionId: string;
  currency: 'DST';
  scale: 2;
  ready: boolean;
  lines: LabLine[];
};
export type LabFixture = {
  kind: 'SYNTHETIC_ONLY';
  inquiryId: string;
  technicalRevisionId: string;
  sections: LabSection[];
  sellers: LabSeller[];
  calculations: LabCalculation[];
};
export type LabPart = { id: string; sectionIds: string[] };
export type LabDraftInput = {
  sellerId: string;
  expiresAt: string;
  presentation: LabPresentation;
  detailSectionIds: string[];
  parts: LabPart[];
  terms: string;
  predecessorRevisionId: string | null;
};
export type LabProcurementRow = {
  id: string;
  sellerId: string;
  version: number;
  technicalEvidence: { actorId: string; at: string; technicalSubject: string };
  selection: LabProcurementSelection;
};
export type LabDraft = {
  // Absent on historical v1 snapshots. Never synthesize a selection for those.
  procurement?: LabProcurementRow;
  id: string;
  version: number;
  inquiryId: string;
  technicalRevisionId: string;
  calculation: LabCalculation;
  seller: LabSeller;
  sections: LabSection[];
  expiresAt: string;
  presentation: LabPresentation;
  detailSectionIds: string[];
  parts: LabPart[];
  terms: string;
  predecessorRevisionId: string | null;
  createdAt: string;
};
export type PublicLine = {
  id: string;
  title: string;
  quantity: string;
  unit: string;
  baseMinor: string;
  taxMinor: string;
  totalMinor: string;
};
export type PublicSection = {
  id: string;
  title: string;
  detail: boolean;
  lines: PublicLine[];
  baseMinor: string;
  taxMinor: string;
  totalMinor: string;
};
export type PublicQuote = {
  revisionId: string;
  revisionNo: number;
  seller: { name: string; bankDetails: string; taxLabel: string };
  expiresAt: string;
  currency: 'DST';
  scale: 2;
  presentation: LabPresentation;
  terms: string;
  parts: LabPart[];
  sections: PublicSection[];
  totals: { baseMinor: string; taxMinor: string; totalMinor: string };
};
export type LabRevision = {
  id: string;
  number: number;
  draftId: string;
  draftVersion: number;
  predecessorRevisionId: string | null;
  approvedAt: string;
  approvedBy: string;
  snapshot: LabDraft;
  publicQuote: PublicQuote;
  snapshotHash: string;
};
export type LabAccess = {
  id: string;
  revisionId: string;
  tokenHash: string;
  partIds: string[];
  issuedAt: string;
  revokedAt: string | null;
};
export type LabReplacement = {
  previousRevisionId: string;
  nextRevisionId: string;
  replacedAt: string;
  actorId: string;
};
export type LabFeedbackInput = {
  eventId: string;
  kind: 'INTEREST' | 'REVISION_REQUESTED';
  message?: string;
};
export type LabFeedback = {
  eventId: string;
  accessId: string;
  revisionId: string;
  kind: 'INTEREST' | 'REVISION_REQUESTED';
  message: string;
  at: string;
};
export type LabAudit = {
  action: string;
  subjectId: string;
  actorId: string;
  at: string;
};
export type LabNotificationOutcome =
  'IN_FLIGHT' | 'UNAVAILABLE' | 'ACK_UNKNOWN' | 'ACCEPTED' | 'LEASE_EXPIRED';
export type LabNotificationAttempt = {
  number: number;
  startedAt: string;
  leaseExpiresAt: string;
  actorId: string;
  finishedAt: string | null;
  outcome: LabNotificationOutcome;
  ackDigest: string | null;
};
export type LabNotificationRow = {
  event: LabNotificationEvent;
  attempts: LabNotificationAttempt[];
};
export type LabNotificationOutbox = {
  /** Exact prefix of accesses that predated the outbox. Never backfill those. */
  legacyIssuedRevisionIds: string[];
  events: LabNotificationRow[];
};
export type LabNotificationView = LabNotificationRow & {
  status:
    | 'PENDING'
    | 'IN_FLIGHT'
    | 'RETRY_WAIT'
    | 'READY'
    | 'DELIVERED'
    | 'EXHAUSTED';
  nextAttemptAt: string | null;
};
export type LabState = {
  schemaVersion: 1 | 2 | 3;
  notificationOutbox?: LabNotificationOutbox;
  // The envelope becomes v2 only on first persisted choice. Historical revision bytes stay unchanged.
  procurementSelections?: LabProcurementRow[];
  technicalApproval: {
    technicalRevisionId: string;
    actorId: string;
    at: string;
  } | null;
  drafts: LabDraft[];
  revisions: LabRevision[];
  accesses: LabAccess[];
  replacements: LabReplacement[];
  feedback: LabFeedback[];
  audit: LabAudit[];
};
