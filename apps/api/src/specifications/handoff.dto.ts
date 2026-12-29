import { StaffError } from '../identity/errors.js';
import { canonicalDigest } from './specification-match-types.js';
import {
  HEX,
  specificationUuid,
  specificationVersion,
} from './specifications.dto.js';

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
const invalid = (field: string): never => {
  throw new StaffError('VALIDATION_ERROR', [{ field, code: 'INVALID' }]);
};
export type HandoffCommand = {
  revisionId: string;
  revisionDigest: string;
  planId: string;
  eventHeadDigest: string;
  inquiryVersion: number;
};
export function handoffVersion(value: unknown): number {
  const n = specificationVersion(value);
  if (!int(n, 1, 128)) invalid('If-Match');
  return n;
}
export function handoffCommand(value: unknown): HandoffCommand {
  if (
    !keys(value, [
      'revisionId',
      'revisionDigest',
      'planId',
      'eventHeadDigest',
      'inquiryVersion',
    ])
  )
    return invalid('body');
  if (!isHash(value.revisionDigest)) return invalid('revisionDigest');
  if (!isHash(value.eventHeadDigest)) return invalid('eventHeadDigest');
  if (!int(value.inquiryVersion, 1, 999_999_999))
    return invalid('inquiryVersion');
  return {
    revisionId: specificationUuid(value.revisionId, 'revisionId'),
    revisionDigest: value.revisionDigest,
    planId: specificationUuid(value.planId, 'planId'),
    eventHeadDigest: value.eventHeadDigest,
    inquiryVersion: value.inquiryVersion,
  };
}
export type TechnicalHandoffLine = {
  ordinal: number;
  rowRefDigest: string;
  candidateDigest: string;
  originGroupId: string | null;
  productId: string;
  productRevisionId: string;
  quantityDecimal: string;
  unitLiteral: string;
};
export type TechnicalHandoff = {
  schema: 'R1-013-technical-handoff-isolated-v1';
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
    format: 'CSV';
    profile: 'CSV-ASCII-1';
    policy: 'spec-processing-v1';
    extractionDigest: string;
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
  lines: TechnicalHandoffLine[];
  handoffDigest: string;
};
const fail = (): never => {
  throw new Error('INVALID_PERSISTED_TECHNICAL_HANDOFF');
};
/** The DB owns issuance and authority. This closed, bounded response check is
 * additional defence against leaking an unexpected projection. On issue it
 * runs within the transaction, before the immutable receipt can commit. */
export function checkedHandoff(value: unknown): TechnicalHandoff {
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
    value.schema !== 'R1-013-technical-handoff-isolated-v1' ||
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
    ]) ||
    !isHash(source.sha256) ||
    !isHash(source.extractionDigest) ||
    !int(source.sizeBytes, 1, 262144) ||
    !int(source.candidateCount, 1, 2048) ||
    source.format !== 'CSV' ||
    source.profile !== 'CSV-ASCII-1' ||
    source.policy !== 'spec-processing-v1'
  )
    return fail();
  if (
    !Array.isArray(value.lines) ||
    value.lines.length < 1 ||
    value.lines.length > source.candidateCount
  )
    return fail();
  let prior = 0;
  for (const line of value.lines) {
    if (
      !keys(line, [
        'ordinal',
        'rowRefDigest',
        'candidateDigest',
        'originGroupId',
        'productId',
        'productRevisionId',
        'quantityDecimal',
        'unitLiteral',
      ]) ||
      !int(line.ordinal, prior + 1, source.candidateCount) ||
      !isHash(line.rowRefDigest) ||
      !isHash(line.candidateDigest) ||
      (line.originGroupId !== null && !isHash(line.originGroupId)) ||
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
  return value as unknown as TechnicalHandoff;
}
