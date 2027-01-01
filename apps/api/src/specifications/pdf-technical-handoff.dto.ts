import { canonicalDigest } from './specification-match-types.js';
import { HEX } from './specifications.dto.js';
const SEALED_TWO_PAGE_ORIGINS = [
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
] as const;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const quantity = /^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/u;
const keys = (
  value: unknown,
  fields: readonly string[],
): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Object.keys(value).length === fields.length &&
  fields.every((k) => Object.hasOwn(value, k));
const int = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= min &&
  value <= max;
const isHash = (value: unknown): value is string =>
  typeof value === 'string' && HEX.test(value);
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);
export type PdfTechnicalHandoffLine = {
  ordinal: number;
  rowRefDigest: string;
  candidateDigest: string;
  originGroupId: null;
  origin: {
    page: number;
    rowStart: number;
    rowEnd: number;
    streamOrdinal: number;
    objectId: number;
    rawOffset: number;
    rawSize: number;
    rawSha256: string;
    decodedSize: number;
    decodedSha256: string;
  };
  productId: string;
  productRevisionId: string;
  quantityDecimal: string;
  unitLiteral: string;
};
export type PdfTechnicalHandoff = {
  schema: 'R1-013-pdf-technical-handoff-isolated-v1';
  scope: 'SINGLE_EXTRACTION_RUN';
  wholeInquiryCoverage: 'NOT_ESTABLISHED';
  eligibleForQuote: false;
  handoffId: string;
  inquiryId: string;
  inquiryVersion: number;
  runId: string;
  documentId: string;
  source: {
    sha256: string;
    sizeBytes: number;
    format: 'PDF';
    profile: 'PDF-TEXT-1';
    policy: 'spec-processing-v1';
    extractionDigest: string;
    scanReceiptSha256: string;
    manifestSha256: string;
    rowOriginDigest: string;
    candidateCount: number;
  };
  planId: string;
  planDigest: string;
  catalogDigest: string;
  revisionId: string;
  revisionNumber: number;
  revisionDigest: string;
  approvalEventDigest: string;
  eventHeadDigest: string;
  eventSequence: number;
  issuedAt: string;
  lines: PdfTechnicalHandoffLine[];
  handoffDigest: string;
};
const fail = (): never => {
  throw new Error('INVALID_PERSISTED_TECHNICAL_HANDOFF');
};
/** The DB owns issuance and authority. This closed, bounded response check is
 * additional defence against leaking an unexpected projection. On issue it
 * runs within the transaction, before the immutable receipt can commit. */
function checkedOrigin(ordinal: unknown, value: unknown) {
  if (
    !keys(value, [
      'page',
      'rowStart',
      'rowEnd',
      'streamOrdinal',
      'objectId',
      'rawOffset',
      'rawSize',
      'rawSha256',
      'decodedSize',
      'decodedSha256',
    ])
  )
    return false;
  const origins = SEALED_TWO_PAGE_ORIGINS;
  return (
    (ordinal === 2 || ordinal === 4) &&
    canonicalDigest(value) === canonicalDigest(origins[ordinal === 2 ? 0 : 1])
  );
}
export function checkedPdfHandoff(value: unknown): PdfTechnicalHandoff {
  if (
    !keys(value, [
      'schema',
      'scope',
      'wholeInquiryCoverage',
      'eligibleForQuote',
      'handoffId',
      'inquiryId',
      'inquiryVersion',
      'runId',
      'documentId',
      'source',
      'planId',
      'planDigest',
      'catalogDigest',
      'revisionId',
      'revisionNumber',
      'revisionDigest',
      'approvalEventDigest',
      'eventHeadDigest',
      'eventSequence',
      'issuedAt',
      'lines',
      'handoffDigest',
    ])
  )
    return fail();
  if (
    value.schema !== 'R1-013-pdf-technical-handoff-isolated-v1' ||
    value.scope !== 'SINGLE_EXTRACTION_RUN' ||
    value.wholeInquiryCoverage !== 'NOT_ESTABLISHED' ||
    value.eligibleForQuote !== false ||
    ![
      value.handoffId,
      value.inquiryId,
      value.runId,
      value.documentId,
      value.planId,
      value.revisionId,
    ].every(isUuid) ||
    ![
      value.planDigest,
      value.catalogDigest,
      value.revisionDigest,
      value.approvalEventDigest,
      value.eventHeadDigest,
      value.handoffDigest,
    ].every(isHash) ||
    !int(value.inquiryVersion, 1, 999_999_999) ||
    !int(value.revisionNumber, 1, 32) ||
    !int(value.eventSequence, 1, 128) ||
    typeof value.issuedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.issuedAt) ||
    !Number.isFinite(Date.parse(value.issuedAt)) ||
    new Date(value.issuedAt).toISOString() !== value.issuedAt
  )
    return fail();
  const source = value.source;
  if (
    !keys(source, [
      'sha256',
      'sizeBytes',
      'format',
      'profile',
      'policy',
      'extractionDigest',
      'candidateCount',
      'scanReceiptSha256',
      'manifestSha256',
      'rowOriginDigest',
    ]) ||
    !isHash(source.sha256) ||
    !isHash(source.extractionDigest) ||
    source.sizeBytes !== 967 ||
    source.candidateCount !== 4 ||
    source.sha256 !==
      '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1' ||
    !isHash(source.scanReceiptSha256) ||
    source.manifestSha256 !==
      '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd' ||
    source.rowOriginDigest !==
      '19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff' ||
    source.format !== 'PDF' ||
    source.profile !== 'PDF-TEXT-1' ||
    source.policy !== 'spec-processing-v1'
  )
    return fail();
  if (!Array.isArray(value.lines) || value.lines.length !== 2) return fail();
  let prior = 0;
  for (const line of value.lines) {
    if (
      !keys(line, [
        'ordinal',
        'rowRefDigest',
        'candidateDigest',
        'originGroupId',
        'origin',
        'productId',
        'productRevisionId',
        'quantityDecimal',
        'unitLiteral',
      ]) ||
      !int(line.ordinal, prior + 1, source.candidateCount) ||
      line.ordinal !== prior + 2 ||
      !isHash(line.rowRefDigest) ||
      !isHash(line.candidateDigest) ||
      line.originGroupId !== null ||
      !checkedOrigin(line.ordinal, line.origin) ||
      !isUuid(line.productId) ||
      !isUuid(line.productRevisionId) ||
      typeof line.quantityDecimal !== 'string' ||
      !quantity.test(line.quantityDecimal) ||
      !/[1-9]/u.test(line.quantityDecimal) ||
      typeof line.unitLiteral !== 'string' ||
      !line.unitLiteral.trim() ||
      Array.from(line.unitLiteral).length > 160 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(line.unitLiteral) ||
      /^[=+@-]/u.test(line.unitLiteral.trimStart())
    )
      return fail();
    prior = line.ordinal;
  }
  const { handoffDigest, ...body } = value;
  if (
    canonicalDigest(body) !== handoffDigest ||
    Buffer.byteLength(JSON.stringify(value), 'utf8') > 2 * 1024 * 1024
  )
    return fail();
  return value as unknown as PdfTechnicalHandoff;
}
