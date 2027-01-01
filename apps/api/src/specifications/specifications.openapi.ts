import type { OpenAPIObject } from '@nestjs/swagger';
type SchemaObject = NonNullable<
  NonNullable<OpenAPIObject['components']>['schemas']
>[string];
const str = (maxLength = 2048): SchemaObject => ({ type: 'string', maxLength });
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const num: SchemaObject = { type: 'integer', minimum: 0 };
const bool: SchemaObject = { type: 'boolean' };
const hash: SchemaObject = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const arr = (items: SchemaObject, maxItems = 2048): SchemaObject => ({
  type: 'array',
  items,
  maxItems,
});
const obj = (
  properties: Record<string, SchemaObject>,
  required = Object.keys(properties),
): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required.length ? { required } : {}),
});
const ref = (name: string): SchemaObject =>
  ({ $ref: '#/components/schemas/' + name }) as SchemaObject;
const e = (values: string[]): SchemaObject => ({
  type: 'string',
  enum: values,
});
const decimal: SchemaObject = {
  type: 'string',
  maxLength: 193,
  pattern: '^(0|[1-9][0-9]*)([.][0-9]+)?$',
};
export const SPEC_SCHEMAS: Record<string, SchemaObject> = {
  SpecCoordinate: obj({
    row_start: num,
    row_end: num,
    sheet: nullable(str(128)),
    page: nullable(num),
  }),
  SpecHierarchy: obj({
    level: e(['SECTION', 'SUBSECTION']),
    label: str(),
    coordinate: ref('SpecCoordinate'),
  }),
  SpecCell: obj({
    column: num,
    coordinate: str(64),
    value: nullable(str(8192)),
    kind: e(['TEXT', 'NUMBER', 'FORMULA', 'EMPTY', 'BOOLEAN', 'ERROR', 'DATE']),
  }),
  SpecCandidate: obj({
    ordinal: num,
    coordinate: ref('SpecCoordinate'),
    row_kind: e([
      'HEADER',
      'SECTION',
      'SUBSECTION',
      'DATA',
      'UNCLASSIFIED',
      'EMPTY',
    ]),
    hierarchy: arr(ref('SpecHierarchy'), 2),
    original_text: nullable(str(262144)),
    original_cells: arr(ref('SpecCell'), 32),
    parsed_fields: obj({
      name: nullable(str(8192)),
      sku: nullable(str(8192)),
      unit: nullable(str(8192)),
      quantity_decimal: nullable(str(2048)),
      notes: nullable(str(8192)),
    }),
    mapping_confidence: e([
      'EXPLICIT_COLUMNS',
      'PARTIAL',
      'UNMAPPED',
      'NOT_DATA',
    ]),
    warnings: arr(str(128), 128),
  }),
  SpecExtractionHeader: obj({
    contract_version: str(80),
    parser_version: str(80),
    original: obj({ sha256: hash, size_bytes: num, format: e(['CSV']) }),
    status: e(['CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW']),
    warnings: arr(str(128), 128),
    csv_encoding: e(['UTF-8']),
    csv_delimiter: e([',']),
    decimal_separator: e(['.']),
    sheet_names: arr(str(128), 0),
    page_count: nullable(num),
  }),
  SpecRun: obj({
    runId: uuid,
    documentId: uuid,
    state: e([
      'COMPLETE',
      'NEEDS_MANUAL_REVIEW',
      'IN_PROGRESS',
      'FAILED',
      'CANCELLED',
      'REVOKED',
      'EXPIRED',
    ]),
    candidateCount: num,
    createdAt: { type: 'string', format: 'date-time' },
    result: { allOf: [ref('SpecExtractionHeader')], nullable: true },
  }),
  SpecIdentity: obj({
    brandId: uuid,
    manufacturerName: str(200),
    originalPartNumber: str(160),
    modification: nullable(str(160)),
  }),
  SpecCatalogMatch: obj({
    productId: uuid,
    revisionId: uuid,
    identity: ref('SpecIdentity'),
    confirmationRef: str(128),
  }),
  SpecRowRef: obj({
    sourceDigest: hash,
    candidateDigest: hash,
    ordinal: num,
    coordinate: ref('SpecCoordinate'),
  }),
  SpecManualDecision: obj({
    kind: e(['MANUAL_IDENTIFICATION', 'MARK_UNRESOLVED']),
    productId: nullable(uuid),
    revisionId: nullable(uuid),
    reason: str(2048),
    actorId: uuid,
    decidedAt: { type: 'string', format: 'date-time' },
  }),
  SpecMatchRow: obj({
    ref: ref('SpecRowRef'),
    candidate: ref('SpecCandidate'),
    status: e(['NOT_DATA', 'EXACT_CONFIRMED', 'NEEDS_MANUAL_REVIEW']),
    reason: str(128),
    catalog: { allOf: [ref('SpecCatalogMatch')], nullable: true },
    rowConfirmationRef: nullable(str(128)),
    confirmedUnitLiteral: nullable(str(160)),
    skuCellCoordinate: nullable(str(64)),
    unitCellCoordinate: nullable(str(64)),
    quantityCellCoordinate: nullable(str(64)),
    notesCellCoordinate: nullable(str(64)),
    exactSkuCandidates: arr(ref('SpecCatalogMatch'), 12),
    exactSkuCandidateCount: num,
    manualDecision: { allOf: [ref('SpecManualDecision')], nullable: true },
  }),
  SpecPlan: obj({
    planId: uuid,
    runId: uuid,
    version: num,
    status: e(['PROPOSALS_ONLY']),
    rowCount: num,
    unresolvedCount: num,
    groupCount: num,
    selectedGroupIds: arr(hash),
    needsRefresh: bool,
    isHead: bool,
  }),
  SpecContribution: obj({
    section: obj({
      sheet: nullable(str(128)),
      page: nullable(num),
      hierarchy: arr(ref('SpecHierarchy'), 2),
    }),
    memberOrdinals: arr(num),
    quantityDecimal: decimal,
  }),
  SpecGroup: obj({
    id: hash,
    quantityDecimal: decimal,
    rawUnit: str(160),
    memberOrdinals: arr(num),
    contributions: arr(ref('SpecContribution')),
    selected: bool,
  }),
};
export function specEnvelope(
  name: string,
  page?: 'uuid' | 'ordinal' | 'hash',
): SchemaObject {
  const meta = page
    ? obj({
        requestId: uuid,
        nextCursor: nullable(
          page === 'ordinal' ? num : page === 'uuid' ? uuid : hash,
        ),
      })
    : obj({ requestId: uuid });
  return obj({ data: page ? arr(ref(name), 50) : ref(name), meta });
}
export const SPEC_EMPTY = obj({});
export const SPEC_SELECTION = obj({ selected: bool });
const decisionBase = {
  ordinal: { type: 'integer', minimum: 1, maximum: 2048 } as SchemaObject,
  rowDigest: hash,
  reason: { type: 'string', minLength: 1, maxLength: 2048 } as SchemaObject,
};
export const SPEC_DECISION: SchemaObject = {
  oneOf: [
    obj({
      ...decisionBase,
      kind: e(['MANUAL_IDENTIFICATION']),
      productId: uuid,
      revisionId: uuid,
      modificationEvidence: e(['SPECIFIED', 'CONFIRMED_NONE']),
      confirmedUnitLiteral: nullable(str(160)),
    }),
    obj({
      ...decisionBase,
      kind: e(['MARK_UNRESOLVED']),
      productId: { type: 'string', nullable: true, enum: [null] },
      revisionId: { type: 'string', nullable: true, enum: [null] },
      modificationEvidence: { type: 'string', nullable: true, enum: [null] },
      confirmedUnitLiteral: { type: 'string', nullable: true, enum: [null] },
    }),
  ],
};

// Additive R1-013 isolated technical review. Existing 13 operation schemas
// and all FROZEN contracts are byte-for-byte unchanged.
const dt: SchemaObject = { type: 'string', format: 'date-time' };
const nref = (name: string): SchemaObject => ({
  allOf: [ref(name)],
  nullable: true,
});
const changeKinds = [
  'TECHNICAL_EDIT',
  'MANUAL_IDENTIFICATION',
  'MANUAL_SUBSTITUTION',
  'MARK_UNRESOLVED',
];
const headBase = { planId: uuid, revisionDigest: nullable(hash) };
const edit = obj({
  ordinal: { type: 'integer', minimum: 1, maximum: 2048 },
  rowDigest: hash,
  kind: e(changeKinds),
  productId: nullable(uuid),
  revisionId: nullable(uuid),
  quantityDecimal: nullable(decimal),
  unitLiteral: nullable(str(160)),
  technicalNote: nullable(str()),
  reason: str(),
});
const command = (kind: string, fields: Record<string, SchemaObject>) =>
  obj({ ...headBase, kind: e([kind]), ...fields });
const revise = command('REVISE', {
  reason: str(),
  resetSource: bool,
  changes: arr(edit, 8),
});
const approval = command('APPROVE', { reason: str() });
Object.assign(SPEC_SCHEMAS, {
  SpecEngineeringHead: obj({
    version: num,
    eventHeadDigest: nullable(hash),
    revisionId: nullable(uuid),
    revisionNumber: nullable(num),
    revisionDigest: nullable(hash),
    planId: nullable(uuid),
    currentPlanId: nullable(uuid),
    status: e(['NONE', 'DRAFT', 'IN_REVIEW', 'RETURNED', 'APPROVED']),
    needsRefresh: bool,
    isHead: bool,
    blockingWarningCodes: arr(str(160)),
    unresolvedCount: num,
    blockingDiscussionCount: num,
    approval: {
      ...obj({ actorId: uuid, at: dt, revisionDigest: hash }),
      nullable: true,
    },
    capabilities: obj({ review: bool, approve: bool }),
    authoredBy: nullable(uuid),
    authoredAt: nullable(dt),
    reason: nullable(str()),
  }),
  SpecTechnicalLine: obj({
    row: ref('SpecRowRef'),
    originGroupId: nullable(hash),
    resolution: e([
      'UNRESOLVED',
      'EXACT_STAGE_PROPOSAL',
      'MANUAL_IDENTIFICATION',
      'MANUAL_SUBSTITUTION',
    ]),
    catalog: nref('SpecCatalogMatch'),
    quantityDecimal: nullable(decimal),
    unitLiteral: nullable(str(160)),
    technicalNote: nullable(str()),
    unresolved: arr(str(128), 3),
    lastManualChange: {
      ...obj({
        kind: e(changeKinds),
        actorId: uuid,
        atMs: num,
        manualRef: str(128),
        reason: str(),
        priorCatalog: nref('SpecCatalogMatch'),
      }),
      nullable: true,
    },
  }),
  SpecEngineeringCompare: obj({
    ordinal: num,
    before: ref('SpecTechnicalLine'),
    after: ref('SpecTechnicalLine'),
    changedFields: arr(str(40), 10),
  }),
  SpecEngineeringDiscussion: obj({
    discussionId: uuid,
    revisionDigest: hash,
    row: nref('SpecRowRef'),
    kind: e(['COMMENT', 'QUESTION', 'REMARK', 'CHECK_ITEM']),
    blocking: bool,
    text: str(),
    authorId: uuid,
    at: dt,
    sequence: num,
    responses: arr(
      obj({ actorId: uuid, at: dt, text: str(), revisionDigest: hash }),
      128,
    ),
    resolution: {
      ...obj({ actorId: uuid, at: dt, reason: str(), revisionDigest: hash }),
      nullable: true,
    },
  }),
  SpecEngineeringEvent: obj({
    sequence: num,
    action: e([
      'CREATE',
      'SUBMIT',
      'RETURN',
      'REVISE',
      'APPROVE',
      'ADD_DISCUSSION',
      'RESPOND',
      'RESOLVE_DISCUSSION',
    ]),
    actorId: uuid,
    at: dt,
    revisionId: uuid,
    revisionDigest: hash,
    reason: nullable(str()),
  }),
  SpecEngineeringRevise: revise,
  SpecEngineeringApproval: approval,
  SpecEngineeringCommand: {
    oneOf: [
      command('CREATE', { reason: str() }),
      command('SUBMIT', { reason: str() }),
      command('RETURN', { reason: str() }),
      ref('SpecEngineeringRevise'),
      command('ADD_DISCUSSION', {
        discussionKind: e(['COMMENT', 'QUESTION', 'REMARK', 'CHECK_ITEM']),
        blocking: bool,
        ordinal: nullable(num),
        rowDigest: nullable(hash),
        text: str(),
      }),
      command('RESPOND', { discussionId: uuid, text: str() }),
      command('RESOLVE_DISCUSSION', { discussionId: uuid, reason: str() }),
    ],
  },
});
export const ENG_COMMAND = ref('SpecEngineeringCommand');
export const ENG_APPROVAL = ref('SpecEngineeringApproval');

// Additive 1.2 technical-only handoff. Prior 23 operations and component
// schemas remain exact; no quote-ready inference or original download.
const range = (minimum: number, maximum: number): SchemaObject => ({
  type: 'integer',
  minimum,
  maximum,
});
Object.assign(SPEC_SCHEMAS, {
  SpecHandoffRequest: obj({
    revisionId: uuid,
    revisionDigest: hash,
    planId: uuid,
    eventHeadDigest: hash,
    inquiryVersion: range(1, 999999999),
  }),
  SpecHandoffSource: obj({
    sha256: hash,
    sizeBytes: range(1, 262144),
    format: e(['CSV']),
    profile: e(['CSV-ASCII-1']),
    policy: e(['spec-processing-v1']),
    extractionDigest: hash,
    candidateCount: range(1, 2048),
  }),
  SpecHandoffLine: obj({
    ordinal: range(1, 2048),
    rowRefDigest: hash,
    candidateDigest: hash,
    originGroupId: nullable(hash),
    productId: uuid,
    productRevisionId: uuid,
    quantityDecimal: {
      type: 'string',
      minLength: 1,
      maxLength: 193,
      pattern: '^(?=.*[1-9])(?:0|[1-9][0-9]{0,95})(?:[.][0-9]{1,96})?$',
    },
    unitLiteral: { type: 'string', minLength: 1, maxLength: 160 },
  }),
  SpecTechnicalHandoff: obj({
    schema: e(['R1-013-technical-handoff-isolated-v1']),
    scope: e(['SINGLE_EXTRACTION_RUN']),
    wholeInquiryCoverage: e(['NOT_ESTABLISHED']),
    eligibleForQuote: { type: 'boolean', enum: [false] },
    handoffId: uuid,
    inquiryId: uuid,
    inquiryVersion: range(1, 999999999),
    runId: uuid,
    documentId: uuid,
    source: ref('SpecHandoffSource'),
    planId: uuid,
    planDigest: hash,
    catalogDigest: hash,
    revisionId: uuid,
    revisionNumber: range(1, 32),
    revisionDigest: hash,
    approvalEventDigest: hash,
    eventHeadDigest: hash,
    eventSequence: range(1, 128),
    issuedAt: dt,
    lines: { ...arr(ref('SpecHandoffLine'), 2048), minItems: 1 },
    handoffDigest: hash,
  }),
});
export const HANDOFF_REQUEST = ref('SpecHandoffRequest');
