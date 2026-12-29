import type {
  components,
  operations,
} from '@stdu/staff-client/specification-schema';

type Schema = components['schemas'];
export type Run = Schema['SpecRun'];
export type Plan = Schema['SpecPlan'];
export type Row = Schema['SpecMatchRow'];
export type Candidate = Schema['SpecCandidate'];
export type Target = Schema['SpecCatalogMatch'];
export type Group = Schema['SpecGroup'];
export type Body<K extends keyof operations> = operations[K] extends {
  requestBody: { content: { 'application/json': infer B } };
}
  ? B
  : never;
export type Check<T> = (x: unknown) => x is T;
export const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
export const str: Check<string> = (x): x is string => typeof x === 'string';
export const uuid: Check<string> = (x): x is string =>
  str(x) &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    x,
  );
export const hash: Check<string> = (x): x is string =>
  str(x) && /^[a-f0-9]{64}$/.test(x);
export const num: Check<number> = (x): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
export const bool: Check<boolean> = (x): x is boolean => typeof x === 'boolean';
export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (x): x is T | null =>
    x === null || check(x);
export const array =
  <T>(check: Check<T>): Check<T[]> =>
  (x): x is T[] =>
    Array.isArray(x) && x.every(check);
export const one =
  <const T extends string>(...allowed: T[]): Check<T> =>
  (x): x is T =>
    str(x) && (allowed as string[]).includes(x);
// Generated response DTOs are closed. Extra JSON keys must never surface in
// raw details or dynamic revision comparisons.
export const shape = <T extends object>(checks: {
  [K in keyof T]-?: Check<T[K]>;
}): Check<T> => {
  const fields = Object.entries(checks) as [string, Check<unknown>][];
  return (x): x is T =>
    record(x) &&
    Object.keys(x).length === fields.length &&
    fields.every(([key, check]) => Object.hasOwn(x, key) && check(x[key]));
};
const ns = nullable(str);
export const coord = shape<Schema['SpecCoordinate']>({
  row_start: num,
  row_end: num,
  sheet: ns,
  page: nullable(num),
});
const hierarchy = shape<Schema['SpecHierarchy']>({
  level: one('SECTION', 'SUBSECTION'),
  label: str,
  coordinate: coord,
});
export const candidate = shape<Candidate>({
  ordinal: num,
  coordinate: coord,
  row_kind: one(
    'HEADER',
    'SECTION',
    'SUBSECTION',
    'DATA',
    'UNCLASSIFIED',
    'EMPTY',
  ),
  hierarchy: array(hierarchy),
  original_text: ns,
  original_cells: array(
    shape<Schema['SpecCell']>({
      column: num,
      coordinate: str,
      value: ns,
      kind: one(
        'TEXT',
        'NUMBER',
        'FORMULA',
        'EMPTY',
        'BOOLEAN',
        'ERROR',
        'DATE',
      ),
    }),
  ),
  parsed_fields: shape<Candidate['parsed_fields']>({
    name: ns,
    sku: ns,
    unit: ns,
    quantity_decimal: ns,
    notes: ns,
  }),
  mapping_confidence: one(
    'EXPLICIT_COLUMNS',
    'PARTIAL',
    'UNMAPPED',
    'NOT_DATA',
  ),
  warnings: array(str),
});
const header = shape<Schema['SpecExtractionHeader']>({
  contract_version: str,
  parser_version: str,
  original: shape<Schema['SpecExtractionHeader']['original']>({
    sha256: hash,
    size_bytes: num,
    format: one('CSV'),
  }),
  status: one('CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW'),
  warnings: array(str),
  csv_encoding: one('UTF-8'),
  csv_delimiter: one(','),
  decimal_separator: one('.'),
  sheet_names: array(str),
  page_count: nullable(num),
});
export const run = shape<Run>({
  runId: uuid,
  documentId: uuid,
  state: one(
    'COMPLETE',
    'NEEDS_MANUAL_REVIEW',
    'IN_PROGRESS',
    'FAILED',
    'CANCELLED',
    'REVOKED',
    'EXPIRED',
  ),
  candidateCount: num,
  createdAt: str,
  result: nullable(header),
});
export const plan = shape<Plan>({
  planId: uuid,
  runId: uuid,
  version: num,
  status: one('PROPOSALS_ONLY'),
  rowCount: num,
  unresolvedCount: num,
  groupCount: num,
  selectedGroupIds: array(hash),
  needsRefresh: bool,
  isHead: bool,
});
export const target = shape<Target>({
  productId: uuid,
  revisionId: uuid,
  confirmationRef: str,
  identity: shape<Schema['SpecIdentity']>({
    brandId: uuid,
    originalPartNumber: str,
    manufacturerName: str,
    modification: ns,
  }),
});
export const ref = shape<Schema['SpecRowRef']>({
  sourceDigest: hash,
  candidateDigest: hash,
  ordinal: num,
  coordinate: coord,
});
export const row = shape<Row>({
  ref,
  candidate,
  status: one('NOT_DATA', 'EXACT_CONFIRMED', 'NEEDS_MANUAL_REVIEW'),
  reason: str,
  catalog: nullable(target),
  rowConfirmationRef: ns,
  confirmedUnitLiteral: ns,
  skuCellCoordinate: ns,
  unitCellCoordinate: ns,
  quantityCellCoordinate: ns,
  notesCellCoordinate: ns,
  exactSkuCandidates: array(target),
  exactSkuCandidateCount: num,
  manualDecision: nullable(
    shape<Schema['SpecManualDecision']>({
      kind: one('MANUAL_IDENTIFICATION', 'MARK_UNRESOLVED'),
      productId: nullable(uuid),
      revisionId: nullable(uuid),
      reason: str,
      actorId: uuid,
      decidedAt: str,
    }),
  ),
});
export const group = shape<Group>({
  id: hash,
  quantityDecimal: str,
  rawUnit: str,
  memberOrdinals: array(num),
  selected: bool,
  contributions: array(
    shape<Schema['SpecContribution']>({
      section: shape<Schema['SpecContribution']['section']>({
        sheet: ns,
        page: nullable(num),
        hierarchy: array(hierarchy),
      }),
      memberOrdinals: array(num),
      quantityDecimal: str,
    }),
  ),
});

export const matching =
  <T>(check: Check<T>, matches: (data: T) => boolean): Check<T> =>
  (x): x is T =>
    check(x) && matches(x);
export const planReceipt = (runId: string, previous: number) =>
  matching(
    plan,
    (p) => p.runId === runId && p.isHead && p.version === previous + 1,
  );
