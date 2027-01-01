// Isolated sealed PDF v1 DTO validation only. These helpers classify server
// responses; they do not prove admission, matching or technical approval and
// never create a candidate. Keep the existing CSV transport contract intact.
import type {
  components,
  operations,
} from '@stdu/staff-client/pdf-specification-schema';
import {
  hash,
  matching,
  nullable,
  num,
  one,
  shape,
  str,
  uuid,
  type Check,
} from './contract';

type Schema = components['schemas'];
export type PdfRun = Schema['SpecPdfRun'];
export type PdfHeader = Schema['SpecPdfExtractionHeader'];
export type PdfCandidate = Schema['SpecPdfCandidate'];
type PdfCell = Schema['SpecPdfCell'];
type PdfCoordinate = Schema['SpecPdfCoordinate'];
export type PdfRunEnvelope =
  operations['getPdfSpecificationExtraction']['responses'][200]['content']['application/json'];
export type PdfRunListEnvelope =
  operations['listPdfSpecificationExtractions']['responses'][200]['content']['application/json'];
export type PdfCandidateListEnvelope =
  operations['listPdfSpecificationCandidates']['responses'][200]['content']['application/json'];

// These are the only published, independently verified source identities of
// the sealed v1 contract, not application-side source permissions.
export const PDF_MANIFEST_2 =
  '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd';
export const PDF_MANIFEST_16 =
  '607f42c6bf8ab3f0041f4c5178b44141bda58117f82b93ab1a124866302c9302';
const sources = {
  2: {
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    rows: 4,
    manifest: PDF_MANIFEST_2,
  },
  16: {
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    rows: 64,
    manifest: PDF_MANIFEST_16,
  },
} as const;
export const PDF_OVERLAP_WARNING = 'PDF_OVERLAPPING_STREAMS' as const;
const nil: Check<null> = (x): x is null => x === null;
const lowerUuid: Check<string> = matching(uuid, (x) => x === x.toLowerCase());
const nrange = (min: number, max: number): Check<number> =>
  matching(num, (x) => x >= min && x <= max);
const size: Check<967 | 8351> = (x): x is 967 | 8351 => x === 967 || x === 8351;
const pages: Check<2 | 16> = (x): x is 2 | 16 => x === 2 || x === 16;
const ascii: Check<string> = matching(
  str,
  (s) => s.length >= 1 && s.length <= 128 && /^[\x20-\x7e]+$/.test(s),
);
const instant: Check<string> = matching(
  str,
  (s) =>
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString() === s,
);

// JSON response values should contain only ordinary closed data objects, no
// application-side getters, prototype payloads or sparse arrays.
function closed<T extends object>(checks: {
  [K in keyof T]-?: Check<T[K]>;
}): Check<T> {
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
}
function boundedArray<T>(
  check: Check<T>,
  min: number,
  max: number,
): Check<T[]> {
  return (x): x is T[] =>
    Array.isArray(x) &&
    Object.getPrototypeOf(x) === Array.prototype &&
    x.length >= min &&
    x.length <= max &&
    Object.keys(x).length === x.length &&
    Object.getOwnPropertyNames(x).length === x.length + 1 &&
    Object.getOwnPropertySymbols(x).length === 0 &&
    Array.from({ length: x.length }, (_, i) =>
      Object.getOwnPropertyDescriptor(x, String(i)),
    ).every((d) => !!d && Object.hasOwn(d, 'value') && check(d.value));
}
const empty = boundedArray(str, 0, 0);
const warning = boundedArray(one(PDF_OVERLAP_WARNING), 0, 1);
const headerShape = closed<PdfHeader>({
  contract_version: one('R1-011-synthetic-candidates-draft.1'),
  parser_version: one('specification-extraction/0.1.0'),
  original: closed<PdfHeader['original']>({
    sha256: hash,
    size_bytes: size,
    format: one('PDF'),
  }),
  status: one('CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW'),
  warnings: warning,
  csv_encoding: nil,
  csv_delimiter: nil,
  decimal_separator: one('.'),
  sheet_names: empty,
  page_count: pages,
});
export const pdfHeader: Check<PdfHeader> = matching(headerShape, (h) => {
  const expected = sources[h.page_count];
  return (
    h.original.sha256 === expected.sha &&
    h.original.size_bytes === expected.size &&
    (h.page_count === 2
      ? h.status === 'CANDIDATES_ONLY' && h.warnings.length === 0
      : h.status === 'NEEDS_MANUAL_REVIEW' &&
        h.warnings.length === 1 &&
        h.warnings[0] === PDF_OVERLAP_WARNING)
  );
});

const runShape = closed<PdfRun>({
  runId: lowerUuid,
  documentId: lowerUuid,
  profile: one('PDF-TEXT-1'),
  scanReceiptSha256: hash,
  manifestSha256: one(PDF_MANIFEST_2, PDF_MANIFEST_16),
  state: one(
    'COMPLETE',
    'NEEDS_MANUAL_REVIEW',
    'FAILED',
    'CANCELLED',
    'REVOKED',
    'EXPIRED',
    'IN_PROGRESS',
  ),
  candidateCount: nrange(0, 64),
  createdAt: instant,
  result: nullable(pdfHeader),
});
export const pdfRun: Check<PdfRun> = matching(runShape, (r) => {
  if (r.result === null)
    return (
      r.candidateCount === 0 &&
      r.state !== 'COMPLETE' &&
      r.state !== 'NEEDS_MANUAL_REVIEW'
    );
  return (
    r.manifestSha256 === sources[r.result.page_count].manifest &&
    r.candidateCount === sources[r.result.page_count].rows &&
    r.state ===
      (r.result.status === 'CANDIDATES_ONLY'
        ? 'COMPLETE'
        : 'NEEDS_MANUAL_REVIEW')
  );
});

const coordinate = closed<PdfCoordinate>({
  row_start: nrange(1, 4),
  row_end: nrange(1, 4),
  sheet: nil,
  page: nrange(1, 16),
});
const cell = closed<PdfCell>({
  column: nrange(1, 3),
  coordinate: matching(str, (x) => /^P([1-9]|1[0-6]):L[1-4]:C[1-3]$/.test(x)),
  value: ascii,
  kind: one('TEXT'),
});
const candidateShape = closed<PdfCandidate>({
  ordinal: nrange(1, 64),
  coordinate,
  row_kind: one('HEADER', 'DATA'),
  hierarchy: empty,
  original_text: ascii,
  original_cells: boundedArray(cell, 3, 3),
  parsed_fields: closed<PdfCandidate['parsed_fields']>({
    name: nil,
    sku: nullable(ascii),
    unit: nullable(ascii),
    quantity_decimal: nullable(ascii),
    notes: nil,
  }),
  mapping_confidence: one('NOT_DATA', 'EXPLICIT_COLUMNS'),
  warnings: empty,
});
/** Validate exact source logical row, retaining every raw space and cell.
 * Page-local row numbers repeat across pages and cannot serve as ordinals.
 * No generated replacement row is ever returned. */
export const pdfCandidate: Check<PdfCandidate> = matching(
  candidateShape,
  (c) => {
    const { page, row_start: line, row_end: end } = c.coordinate;
    const possibleTwo =
      page <= 2 && line <= 2 && c.ordinal === (page - 1) * 2 + line;
    const possibleSixteen = c.ordinal === (page - 1) * 4 + line;
    if (line !== end || (!possibleTwo && !possibleSixteen)) return false;
    if (
      c.original_cells.some(
        (v, i) =>
          v.column !== i + 1 || v.coordinate !== `P${page}:L${line}:C${i + 1}`,
      )
    )
      return false;
    const raw = c.original_cells.map((v) => v.value);
    if (raw.join('|') !== c.original_text) return false;
    const f = c.parsed_fields;
    if (line % 2 === 1) {
      return (
        c.row_kind === 'HEADER' &&
        c.mapping_confidence === 'NOT_DATA' &&
        c.original_text === 'SKU | QUANTITY | UNIT' &&
        f.sku === null &&
        f.quantity_decimal === null &&
        f.unit === null
      );
    }
    // Only the two sealed recipes use this exact static three-column grammar.
    // Check actual returned data against this v1 contract rather than
    // normalizing/guessing missing values or constructing new rows.
    const stream = line <= 2 ? 0 : 1;
    return (
      c.row_kind === 'DATA' &&
      c.mapping_confidence === 'EXPLICIT_COLUMNS' &&
      raw[0] === `MX${page + 16}-${stream} ` &&
      raw[1] === ` ${page + stream}.125 ` &&
      raw[2] === ' pcs' &&
      f.sku === `MX${page + 16}-${stream}` &&
      f.quantity_decimal === `${page + stream}.125` &&
      f.unit === 'pcs'
    );
  },
);
export function pdfCandidateFor(run: PdfRun): Check<PdfCandidate> {
  // Freeze local scalar scope, not a mutable object or caller-supplied path.
  const pageCount = pdfRun(run) ? run.result?.page_count : undefined;
  const rowCount = pageCount === undefined ? 0 : sources[pageCount].rows;
  return matching(pdfCandidate, (c) => {
    if (pageCount === undefined) return false;
    const width = pageCount === 2 ? 2 : 4;
    return (
      c.ordinal <= rowCount &&
      c.coordinate.page <= pageCount &&
      c.coordinate.row_start <= width &&
      c.ordinal === (c.coordinate.page - 1) * width + c.coordinate.row_start
    );
  });
}

type DetailTarget = { runId?: string; documentId?: string };
export function pdfRunEnvelope(
  value: unknown,
  expected: DetailTarget = {},
): value is PdfRunEnvelope {
  const check = closed<PdfRunEnvelope>({
    data: pdfRun,
    meta: closed<PdfRunEnvelope['meta']>({ requestId: lowerUuid }),
  });
  return (
    check(value) &&
    (expected.runId === undefined ||
      (lowerUuid(expected.runId) && value.data.runId === expected.runId)) &&
    (expected.documentId === undefined ||
      (lowerUuid(expected.documentId) &&
        value.data.documentId === expected.documentId))
  );
}
const takeOk = nrange(1, 50);
type RunPageOptions = { after?: string | null; limit?: number };
export function pdfRunListEnvelope(
  value: unknown,
  { after = null, limit = 50 }: RunPageOptions = {},
): value is PdfRunListEnvelope {
  if (!takeOk(limit) || (after !== null && !lowerUuid(after))) return false;
  const check = closed<PdfRunListEnvelope>({
    data: boundedArray(pdfRun, 0, limit),
    meta: closed<PdfRunListEnvelope['meta']>({
      requestId: lowerUuid,
      nextCursor: nullable(lowerUuid),
    }),
  });
  if (!check(value)) return false;
  let previous = after;
  for (const r of value.data) {
    if (previous !== null && r.runId <= previous) return false;
    previous = r.runId;
  }
  return (
    value.meta.nextCursor === null ||
    (value.data.length === limit &&
      value.meta.nextCursor === value.data.at(-1)?.runId)
  );
}
type CandidatePageOptions = { after?: number; limit?: number };
export function pdfCandidateListEnvelope(
  value: unknown,
  run: PdfRun,
  { after = 0, limit = 50 }: CandidatePageOptions = {},
): value is PdfCandidateListEnvelope {
  if (!pdfRun(run) || !takeOk(limit) || !nrange(0, run.candidateCount)(after))
    return false;
  const expectedCount = Math.min(limit, run.candidateCount - after);
  const check = closed<PdfCandidateListEnvelope>({
    data: boundedArray(pdfCandidateFor(run), expectedCount, expectedCount),
    meta: closed<PdfCandidateListEnvelope['meta']>({
      requestId: lowerUuid,
      nextCursor: nullable(nrange(1, 64)),
    }),
  });
  if (!check(value) || !value.data.every((r, i) => r.ordinal === after + i + 1))
    return false;
  const end = after + expectedCount;
  return value.meta.nextCursor === (end < run.candidateCount ? end : null);
}
