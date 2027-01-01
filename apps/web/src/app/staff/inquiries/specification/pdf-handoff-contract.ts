// Actual generated PDF 10 DTOs; server owns receipt issuance and immutable
// approving-event validation. The browser never creates or grants authority.
import type { components } from '@stdu/staff-client/pdf-technical-schema';
import {
  hash,
  matching,
  num,
  one,
  shape,
  str,
  uuid,
  type Check,
} from './contract';
import { head, type Head } from './engineering-contract';
import {
  PDF_MANIFEST_2,
  PDF_OVERLAP_WARNING,
  pdfRun,
  type PdfRun,
} from './pdf-contract';
type Schema = components['schemas'];
export type PdfHandoffRequest = Schema['SpecHandoffRequest'];
type Origin = Schema['SpecPdfPhysicalOrigin'];
export type PdfHandoffLine = Schema['SpecPdfHandoffLine'];
type PdfHandoffSource = Schema['SpecPdfHandoffSource'];
export type PdfHandoff = Schema['SpecPdfTechnicalHandoff'];
const lowerUuid: Check<string> = matching(uuid, (s) => s === s.toLowerCase());
const nrange = (min: number, max: number): Check<number> =>
  matching(num, (n) => n >= min && n <= max);
const nil: Check<null> = (x): x is null => x === null;
const no: Check<false> = (x): x is false => x === false;
const date: Check<string> = matching(
  str,
  (s) =>
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString() === s,
);
const qty: Check<string> = matching(
  str,
  (s) =>
    /^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/u.test(s) && /[1-9]/u.test(s),
);
const unit: Check<string> = matching(
  str,
  (s) =>
    !!s.trim() &&
    Array.from(s).length <= 160 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) &&
    !/^[=+@-]/u.test(s.trimStart()),
);
const closed = <T extends object>(checks: {
  [K in keyof T]-?: Check<T[K]>;
}): Check<T> => {
  const check = shape<T>(checks);
  return (x): x is T =>
    !!x &&
    typeof x === 'object' &&
    !Array.isArray(x) &&
    Object.getPrototypeOf(x) === Object.prototype &&
    Object.getOwnPropertyNames(x).length === Object.keys(x).length &&
    Object.getOwnPropertySymbols(x).length === 0 &&
    Object.values(Object.getOwnPropertyDescriptors(x)).every((d) =>
      Object.hasOwn(d, 'value'),
    ) &&
    check(x);
};
const originShape = closed<Origin>({
  page: nrange(1, 2),
  rowStart: nrange(2, 2),
  rowEnd: nrange(2, 2),
  streamOrdinal: nrange(1, 2),
  objectId: nrange(1, 256),
  rawOffset: nrange(0, 967),
  rawSize: nrange(1, 967),
  rawSha256: hash,
  decodedSize: nrange(1, 262144),
  decodedSha256: hash,
});
// Exact physical positive fixture manifest is already bound by server. The
// checks below guard a mismatched persisted row on the display boundary; they
// do not substitute a row or qualify source bytes.
const twoPageOrigins: readonly Origin[] = [
  {
    page: 1,
    rowStart: 2,
    rowEnd: 2,
    streamOrdinal: 1,
    objectId: 5,
    rawOffset: 355,
    rawSize: 88,
    rawSha256:
      '056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59',
    decodedSize: 88,
    decodedSha256:
      '056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59',
  },
  {
    page: 2,
    rowStart: 2,
    rowEnd: 2,
    streamOrdinal: 2,
    objectId: 7,
    rawOffset: 640,
    rawSize: 86,
    rawSha256:
      '1b9e75a25334749b23191c1fbcbc2762cd58ee8486b185f8eea8a02efecd2eb4',
    decodedSize: 88,
    decodedSha256:
      '8606fb8da35d4a20b8ead71298e9a6a3326ef34338d4fcd339d27a654b5b6ac3',
  },
];
const line = closed<PdfHandoffLine>({
  ordinal: (x): x is 2 | 4 => x === 2 || x === 4,
  rowRefDigest: hash,
  candidateDigest: hash,
  originGroupId: nil,
  productId: lowerUuid,
  productRevisionId: lowerUuid,
  quantityDecimal: qty,
  unitLiteral: unit,
  origin: originShape,
});
const twoLines: Check<PdfHandoffLine[]> = (x): x is PdfHandoffLine[] => {
  if (
    !Array.isArray(x) ||
    Object.getPrototypeOf(x) !== Array.prototype ||
    x.length !== 2 ||
    Object.keys(x).length !== 2 ||
    Object.getOwnPropertyNames(x).length !== 3 ||
    Object.getOwnPropertySymbols(x).length !== 0
  )
    return false;
  return [0, 1].every((i) => {
    const d = Object.getOwnPropertyDescriptor(x, String(i)),
      expected = twoPageOrigins[i];
    if (!d || !Object.hasOwn(d, 'value') || !line(d.value) || !expected)
      return false;
    return (
      d.value.ordinal === (i + 1) * 2 &&
      Object.entries(expected).every(
        ([k, v]) => d.value.origin[k as keyof Origin] === v,
      )
    );
  });
};
// Canonical ordered inventory includes BOTH repeated header rows and both
// data rows, independently fixed by the sealed source's physical manifest.
const twoPageRowOriginDigest =
  '19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff';
const source = closed<PdfHandoffSource>({
  sha256: one(
    '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
  ),
  sizeBytes: (x): x is 967 => x === 967,
  format: one('PDF'),
  profile: one('PDF-TEXT-1'),
  policy: one('spec-processing-v1'),
  extractionDigest: hash,
  candidateCount: (x): x is 4 => x === 4,
  scanReceiptSha256: hash,
  manifestSha256: matching(hash, (d) => d === PDF_MANIFEST_2),
  rowOriginDigest: matching(hash, (d) => d === twoPageRowOriginDigest),
});
export const pdfHandoff: Check<PdfHandoff> = closed<PdfHandoff>({
  schema: one('R1-013-pdf-technical-handoff-isolated-v1'),
  scope: one('SINGLE_EXTRACTION_RUN'),
  wholeInquiryCoverage: one('NOT_ESTABLISHED'),
  eligibleForQuote: no,
  handoffId: lowerUuid,
  inquiryId: lowerUuid,
  inquiryVersion: nrange(1, 999999999),
  runId: lowerUuid,
  documentId: lowerUuid,
  source,
  planId: lowerUuid,
  planDigest: hash,
  catalogDigest: hash,
  revisionId: lowerUuid,
  revisionNumber: nrange(1, 32),
  revisionDigest: hash,
  approvalEventDigest: hash,
  eventHeadDigest: hash,
  eventSequence: nrange(1, 128),
  issuedAt: date,
  lines: twoLines,
  handoffDigest: hash,
});
/** Source warning is independently retained in validated extraction response.
 * A NONE head may not have a revision snapshot yet. No overlap revision may
 * display fabricated current approval or omit the required blocker. */
export function pdfReviewHeadAllowed(run: PdfRun, h: Head): boolean {
  if (
    !pdfRun(run) ||
    !run.result ||
    !head(h) ||
    !h.isHead ||
    h.unresolvedCount > run.candidateCount / 2
  )
    return false;
  const warned = run.result.page_count === 16;
  if (warned)
    return (
      h.status === 'NONE' ||
      (h.status !== 'APPROVED' &&
        h.approval === null &&
        h.blockingWarningCodes.includes(PDF_OVERLAP_WARNING))
    );
  return !h.blockingWarningCodes.includes(PDF_OVERLAP_WARNING);
}
export type PdfHandoffScope = {
  inquiryId: string;
  inquiryVersion: number;
  run: PdfRun;
  head: Head;
  freshPlanId: string | null;
  actorId: string;
};
export type PdfHandoffCommand = { body: PdfHandoffRequest; version: number };
/** Local affordance only. POST always asks the server to check the current
 * exact revision, assignment, proof and scope atomically. */
export function pdfHandoffCommand(
  scope: PdfHandoffScope,
): PdfHandoffCommand | null {
  const {
    inquiryId,
    inquiryVersion,
    run,
    head: h,
    freshPlanId,
    actorId,
  } = scope;
  if (
    !lowerUuid(inquiryId) ||
    !lowerUuid(actorId) ||
    !nrange(1, 999999999)(inquiryVersion) ||
    !pdfRun(run) ||
    run.result?.page_count !== 2 ||
    run.manifestSha256 !== PDF_MANIFEST_2 ||
    run.state !== 'COMPLETE' ||
    !pdfReviewHeadAllowed(run, h) ||
    h.needsRefresh ||
    h.status !== 'APPROVED' ||
    !h.capabilities.approve ||
    !h.capabilities.review ||
    !lowerUuid(h.planId) ||
    h.currentPlanId !== h.planId ||
    freshPlanId !== h.planId ||
    !lowerUuid(h.revisionId) ||
    !hash(h.revisionDigest) ||
    !hash(h.eventHeadDigest) ||
    !nrange(1, 32)(h.revisionNumber) ||
    !nrange(1, 128)(h.version) ||
    h.blockingWarningCodes.length !== 0 ||
    h.unresolvedCount !== 0 ||
    h.blockingDiscussionCount !== 0 ||
    h.approval?.actorId !== actorId ||
    h.approval.revisionDigest !== h.revisionDigest
  )
    return null;
  return {
    version: h.version,
    body: {
      revisionId: h.revisionId,
      revisionDigest: h.revisionDigest,
      planId: h.planId,
      eventHeadDigest: h.eventHeadDigest,
      inquiryVersion,
    },
  };
}
export function pdfHandoffFor(scope: PdfHandoffScope): Check<PdfHandoff> {
  const command = pdfHandoffCommand(scope),
    run = scope.run,
    h = scope.head;
  // Capture immutable scalar context at request initiation, not mutable state.
  const captured = {
    inquiryId: scope.inquiryId,
    inquiryVersion: scope.inquiryVersion,
    runId: run.runId,
    documentId: run.documentId,
    sourceSha: run.result?.original.sha256,
    sourceSize: run.result?.original.size_bytes,
    count: run.candidateCount,
    scanReceiptSha256: run.scanReceiptSha256,
    manifestSha256: run.manifestSha256,
    revisionNumber: h.revisionNumber,
    revisionId: h.revisionId,
    revisionDigest: h.revisionDigest,
    planId: h.planId,
    eventHeadDigest: h.eventHeadDigest,
    eventSequence: h.version,
    approvedAt: h.approval?.at,
  };
  return matching(
    pdfHandoff,
    (r) =>
      !!command &&
      r.inquiryId === captured.inquiryId &&
      r.inquiryVersion === captured.inquiryVersion &&
      r.runId === captured.runId &&
      r.documentId === captured.documentId &&
      r.source.sha256 === captured.sourceSha &&
      r.source.sizeBytes === captured.sourceSize &&
      r.source.candidateCount === captured.count &&
      r.source.scanReceiptSha256 === captured.scanReceiptSha256 &&
      r.source.manifestSha256 === captured.manifestSha256 &&
      r.revisionNumber === captured.revisionNumber &&
      r.revisionId === captured.revisionId &&
      r.revisionDigest === captured.revisionDigest &&
      r.planId === captured.planId &&
      r.eventHeadDigest === captured.eventHeadDigest &&
      // A later nonblocking discussion can advance the event head. The
      // approval digest is the server-verified immutable historical event,
      // not necessarily the latest event.
      r.eventSequence === captured.eventSequence &&
      !!captured.approvedAt &&
      date(captured.approvedAt) &&
      r.issuedAt >= captured.approvedAt,
  );
}
export type PdfHandoffEnvelope = {
  data: PdfHandoff;
  meta: { requestId: string };
};
export function pdfHandoffEnvelopeFor(
  scope: PdfHandoffScope,
): Check<PdfHandoffEnvelope> {
  return closed<PdfHandoffEnvelope>({
    data: pdfHandoffFor(scope),
    meta: closed<PdfHandoffEnvelope['meta']>({ requestId: lowerUuid }),
  });
}
