import {
  EXTRACT_PARSER_VERSION,
  EXTRACT_VERSION,
  MATCH_VERSION,
  MAX_CANDIDATES,
  MAX_CATALOG_RECORDS,
  MAX_INPUT_BYTES,
  MAX_SOURCE_CELL_CHARS,
  MAX_SOURCE_CELLS,
  MAX_SOURCE_COLUMNS,
  MAX_SOURCE_RESULT_TEXT,
  SpecificationMatchFailure,
  canonicalDigest,
  immutableCopy,
  makeRowRef,
  type CanonicalIdentity,
  type CatalogMatch,
  type CatalogRecord,
  type CatalogSnapshot,
  type MatchingResult,
  type MatchRow,
  type MatchSource,
  type OfferedIdentity,
  type RowIdentityEvidence,
  type SourceCandidate,
  type SourceCell,
  type SourceCoordinate,
  type SourceExtraction,
  type SourceHierarchy,
} from './specification-match-types.js';

// Synthetic fixture domain boundary only. No live catalog query, product
// linking, state mutation, approval, role lookup or alternate recommendation.
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const FIXTURE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const HEADERS = new Map<string, Field>([
  ['name', 'name'],
  ['title', 'name'],
  ['description', 'name'],
  ['наименование', 'name'],
  ['описание', 'name'],
  ['sku', 'sku'],
  ['part number', 'sku'],
  ['part no', 'sku'],
  ['артикул', 'sku'],
  ['код товара', 'sku'],
  ['unit', 'unit'],
  ['uom', 'unit'],
  ['ед. изм.', 'unit'],
  ['единица измерения', 'unit'],
  ['единица', 'unit'],
  ['quantity', 'quantity_decimal'],
  ['qty', 'quantity_decimal'],
  ['количество', 'quantity_decimal'],
  ['кол-во', 'quantity_decimal'],
  ['notes', 'notes'],
  ['note', 'notes'],
  ['remark', 'notes'],
  ['примечание', 'notes'],
]);
const SECTIONS = new Map<string, SourceHierarchy['level']>([
  ['section', 'SECTION'],
  ['раздел', 'SECTION'],
  ['subsection', 'SUBSECTION'],
  ['подраздел', 'SUBSECTION'],
]);
type Field = keyof SourceCandidate['parsed_fields'];
type Header = ReadonlyMap<Field, number>;
type Located = Readonly<{
  candidate: SourceCandidate;
  header: Header;
}>;

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SpecificationMatchFailure(code);
}
function shape(value: unknown, fields: readonly string[], code: string): void {
  check(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    code,
  );
  const keys = Object.keys(value);
  check(
    keys.length === fields.length && fields.every((key) => keys.includes(key)),
    code,
  );
}
function isString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}
function isNullString(value: unknown, max: number): value is string | null {
  return value === null || isString(value, max);
}
function isId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function isRef(value: unknown): value is string {
  return typeof value === 'string' && FIXTURE_REF.test(value);
}
function positiveInt(value: unknown, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= max
  );
}
const same = (left: unknown, right: unknown) =>
  canonicalDigest(left) === canonicalDigest(right);

// R1-004 FROZEN: NFC, trim outer U+0020 only; preserve case, punctuation,
// internal whitespace, hyphens and all other Unicode characters. Do not reuse
// M4.2's broad display-field .strip() for product identity.
function canonicalIdentityText(
  value: string | null,
  max: number,
): string | null {
  if (
    typeof value !== 'string' ||
    value.length > max * 4 ||
    value.includes('\0')
  )
    return null;
  if (
    Array.from(value).some(
      (char) => char.length === 1 && /[\uD800-\uDFFF]/u.test(char),
    )
  )
    return null;
  const normalized = value.normalize('NFC').replace(/^ +| +$/g, '');
  return normalized && Array.from(normalized).length <= max ? normalized : null;
}
function validateIdentityShape(identity: OfferedIdentity, code: string): void {
  shape(
    identity,
    ['brandId', 'manufacturerName', 'originalPartNumber', 'modification'],
    code,
  );
  check(
    isNullString(identity.brandId, 36) &&
      isNullString(identity.manufacturerName, 800) &&
      isNullString(identity.originalPartNumber, 640) &&
      isNullString(identity.modification, 640),
    code,
  );
}
function identityKey(identity: OfferedIdentity): CanonicalIdentity | null {
  const manufacturerName = canonicalIdentityText(
    identity.manufacturerName,
    200,
  );
  const originalPartNumber = canonicalIdentityText(
    identity.originalPartNumber,
    160,
  );
  const modification =
    identity.modification === null
      ? null
      : canonicalIdentityText(identity.modification, 160);
  if (
    !isId(identity.brandId) ||
    manufacturerName === null ||
    originalPartNumber === null ||
    (identity.modification !== null && modification === null)
  )
    return null;
  return {
    brandId: identity.brandId,
    manufacturerName,
    originalPartNumber,
    modification,
  };
}
const identityDigest = (identity: CanonicalIdentity) =>
  canonicalDigest(identity);

function validateSnapshot(snapshot: CatalogSnapshot): {
  digest: string;
  catalog: ReadonlyMap<
    string,
    Readonly<{ record: CatalogRecord; identity: CanonicalIdentity }>
  >;
} {
  canonicalDigest(snapshot);
  const code = 'INVALID_CATALOG_SNAPSHOT';
  shape(snapshot, ['snapshotId', 'records'], code);
  check(
    isRef(snapshot.snapshotId) &&
      Array.isArray(snapshot.records) &&
      snapshot.records.length <= MAX_CATALOG_RECORDS,
    code,
  );
  const products = new Set<string>();
  const revisions = new Set<string>();
  const catalog = new Map<
    string,
    { record: CatalogRecord; identity: CanonicalIdentity }
  >();
  for (const record of snapshot.records) {
    shape(
      record,
      [
        'productId',
        'publishedRevisionId',
        'publicationState',
        'activeBrand',
        'rootIdentity',
        'revisionIdentity',
        'identityConfirmed',
        'confirmationRef',
      ],
      code,
    );
    check(
      isId(record.productId) && !products.has(record.productId),
      'CATALOG_PRODUCT_CONFLICT',
    );
    products.add(record.productId);
    check(
      ['DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'ARCHIVED'].includes(
        record.publicationState,
      ) &&
        typeof record.activeBrand === 'boolean' &&
        typeof record.identityConfirmed === 'boolean' &&
        (record.confirmationRef === null || isRef(record.confirmationRef)),
      code,
    );
    validateIdentityShape(record.rootIdentity, code);
    const identity = identityKey(record.rootIdentity);
    // The supplied confirmed-identity inventory is a full-tuple fixture, not
    // a general catalog dump. Incomplete/malformed records invalidate the
    // inventory rather than hiding potential conflicting matches.
    check(identity !== null, 'INCOMPLETE_CATALOG_IDENTITY');
    check(
      same(record.rootIdentity, identity),
      'NON_CANONICAL_CATALOG_IDENTITY',
    );
    if (record.publicationState === 'PUBLISHED') {
      check(
        isId(record.publishedRevisionId) && record.revisionIdentity !== null,
        code,
      );
      validateIdentityShape(record.revisionIdentity, code);
      const revisionIdentity = identityKey(record.revisionIdentity);
      check(
        revisionIdentity !== null &&
          same(record.revisionIdentity, revisionIdentity) &&
          same(identity, revisionIdentity),
        'CATALOG_REVISION_IDENTITY_CONFLICT',
      );
      check(
        !revisions.has(record.publishedRevisionId),
        'CATALOG_REVISION_CONFLICT',
      );
      revisions.add(record.publishedRevisionId);
    } else {
      check(
        record.publishedRevisionId === null && record.revisionIdentity === null,
        code,
      );
    }
    if (record.identityConfirmed) check(isRef(record.confirmationRef), code);
    const key = identityDigest(identity);
    // R1-004 complete identity root index is unique, including archived roots.
    check(!catalog.has(key), 'CATALOG_IDENTITY_CONFLICT');
    catalog.set(key, { record, identity });
  }
  const sorted = [...snapshot.records].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
  return {
    digest: canonicalDigest({
      snapshotId: snapshot.snapshotId,
      records: sorted,
    }),
    catalog,
  };
}

const heading = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/gu, ' ');
function headerInfo(candidate: SourceCandidate): {
  recognized: boolean;
  columns: Header;
} {
  const fields = new Map<Field, number>();
  const duplicate = new Set<Field>();
  for (const cell of candidate.original_cells) {
    if (cell.kind !== 'TEXT' || cell.value === null) continue;
    const field = HEADERS.get(heading(cell.value));
    if (!field) continue;
    if (fields.has(field)) duplicate.add(field);
    fields.set(field, cell.column);
  }
  const recognized =
    fields.size + duplicate.size >= 2 &&
    (fields.has('sku') || fields.has('name'));
  return {
    recognized,
    columns: recognized && !duplicate.size ? fields : new Map(),
  };
}
function sectionMarker(candidate: SourceCandidate): SourceHierarchy | null {
  const cells = candidate.original_cells.filter(
    (cell) => cell.value !== null && cell.value.trim(),
  );
  if (
    !cells.length ||
    cells.length > 2 ||
    cells.some((cell) => cell.kind !== 'TEXT')
  )
    return null;
  const first = cells[0]!.value!.trim();
  let marker: string;
  let label: string;
  if (cells.length === 1) {
    const colon = first.indexOf(':');
    if (colon < 0) return null;
    marker = first.slice(0, colon);
    label = first.slice(colon + 1).trim();
  } else {
    marker = first.replace(/:+$/u, '');
    label = cells[1]!.value!.trim();
  }
  const level = SECTIONS.get(heading(marker));
  return level && label
    ? { level, label, coordinate: candidate.coordinate }
    : null;
}
function excelColumn(column: number): string {
  let result = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
const coordContext = (coordinate: SourceCoordinate) =>
  JSON.stringify([coordinate.sheet, coordinate.page]);
function validateCoordinate(
  coordinate: SourceCoordinate,
  extraction: SourceExtraction,
): void {
  const code = 'INVALID_SOURCE_COORDINATE';
  shape(coordinate, ['row_start', 'row_end', 'sheet', 'page'], code);
  check(
    positiveInt(coordinate.row_start, MAX_INPUT_BYTES + 1) &&
      positiveInt(coordinate.row_end, MAX_INPUT_BYTES + 1) &&
      coordinate.row_end >= coordinate.row_start,
    code,
  );
  if (extraction.original.format === 'XLSX') {
    check(
      typeof coordinate.sheet === 'string' &&
        extraction.sheet_names.includes(coordinate.sheet) &&
        coordinate.page === null &&
        coordinate.row_start === coordinate.row_end &&
        coordinate.row_end <= 1_048_576,
      code,
    );
  } else if (extraction.original.format === 'PDF') {
    check(
      coordinate.sheet === null &&
        positiveInt(coordinate.page, extraction.page_count ?? 0) &&
        coordinate.row_start === coordinate.row_end,
      code,
    );
  } else {
    check(coordinate.sheet === null && coordinate.page === null, code);
  }
}
// M4.2 preserves the exact lexical CSV record and decoded cells. Reparse only
// this bounded record (not original bytes), using its explicit dialect, to
// reject a fixture which lies about one of its two available representations.
function csvRecord(
  text: string,
  delimiter: string,
): { values: string[]; span: number } {
  const code = 'SOURCE_LEXICAL_MISMATCH';
  check(text.length > 0, code);
  const hasTerminator = /(?:\r\n|\r|\n)$/u.test(text);
  const body = text.replace(/(?:\r\n|\r|\n)$/u, '');
  let span = hasTerminator ? 0 : 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r') {
      span++;
      if (text[i + 1] === '\n') i++;
    } else if (text[i] === '\n') span++;
  }
  if (!body.length) return { values: [], span };
  type State = 'START' | 'UNQUOTED' | 'QUOTED' | 'CLOSED';
  let state: State = 'START';
  let field = '';
  const values: string[] = [];
  function push() {
    values.push(field);
    check(values.length <= MAX_SOURCE_COLUMNS, code);
    field = '';
    state = 'START';
  }
  for (const char of body) {
    if (state === 'QUOTED') {
      if (char === '"') state = 'CLOSED';
      else field += char;
    } else if (char === '"') {
      check(state === 'START' || state === 'CLOSED', code);
      if (state === 'CLOSED') field += '"';
      state = 'QUOTED';
    } else if (char === delimiter) {
      push();
      state = 'START';
    } else {
      check(state !== 'CLOSED' && char !== '\r' && char !== '\n', code);
      field += char;
      state = 'UNQUOTED';
    }
    check(field.length <= 2 * MAX_SOURCE_CELL_CHARS, code);
  }
  check(state !== 'QUOTED', code);
  push();
  return { values, span };
}
function validateRawProjection(
  candidate: SourceCandidate,
  extraction: SourceExtraction,
): void {
  if (extraction.original.format === 'XLSX') return;
  const code = 'SOURCE_LEXICAL_MISMATCH';
  check(candidate.original_text !== null, code);
  if (extraction.original.format === 'CSV') {
    check(extraction.csv_delimiter !== null, code);
    const raw = csvRecord(candidate.original_text, extraction.csv_delimiter);
    check(
      raw.span ===
        candidate.coordinate.row_end - candidate.coordinate.row_start + 1 &&
        raw.values.length === candidate.original_cells.length &&
        raw.values.every(
          (value, i) =>
            candidate.original_cells[i]?.value === value &&
            candidate.original_cells[i]?.kind === 'TEXT',
        ),
      code,
    );
  } else {
    check(!/[\r\n]/u.test(candidate.original_text), code);
    // PDF projection consists of one logically extracted line, not visual
    // layout. Only pipe is an explicit separator in M4.2.
    const values = candidate.original_text.split('|', MAX_SOURCE_COLUMNS + 1);
    check(
      values.length === candidate.original_cells.length &&
        values.every(
          (value, i) =>
            candidate.original_cells[i]?.value === value &&
            candidate.original_cells[i]?.kind ===
              (value.length ? 'TEXT' : 'EMPTY'),
        ),
      code,
    );
  }
}

function validateExtraction(
  fixtureId: string,
  extraction: SourceExtraction,
): {
  source: MatchSource;
  digest: string;
  located: readonly Located[];
} {
  canonicalDigest(extraction);
  const code = 'INVALID_EXTRACTION_FIXTURE';
  check(isRef(fixtureId), code);
  shape(
    extraction,
    [
      'contract_version',
      'parser_version',
      'original',
      'status',
      'candidates',
      'warnings',
      'csv_encoding',
      'csv_delimiter',
      'decimal_separator',
      'sheet_names',
      'page_count',
    ],
    code,
  );
  check(
    extraction.contract_version === EXTRACT_VERSION &&
      extraction.parser_version === EXTRACT_PARSER_VERSION,
    'EXTRACTION_VERSION_UNSUPPORTED',
  );
  shape(extraction.original, ['sha256', 'size_bytes', 'format'], code);
  check(
    typeof extraction.original.sha256 === 'string' &&
      DIGEST.test(extraction.original.sha256) &&
      positiveInt(extraction.original.size_bytes, MAX_INPUT_BYTES) &&
      ['CSV', 'XLSX', 'PDF'].includes(extraction.original.format),
    'INVALID_SOURCE_IDENTITY',
  );
  check(
    ['CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW'].includes(extraction.status) &&
      Array.isArray(extraction.candidates) &&
      extraction.candidates.length <= MAX_CANDIDATES &&
      validWarnings(extraction.warnings) &&
      Array.isArray(extraction.sheet_names) &&
      extraction.sheet_names.length <= 32 &&
      extraction.sheet_names.every(
        (sheet) =>
          typeof sheet === 'string' && sheet.length > 0 && sheet.length <= 62,
      ) &&
      new Set(extraction.sheet_names).size === extraction.sheet_names.length &&
      (extraction.decimal_separator === '.' ||
        extraction.decimal_separator === ','),
    code,
  );
  if (extraction.original.format === 'CSV') {
    check(
      ['UTF-8', 'UTF-16-BOM', 'WINDOWS-1251'].includes(
        extraction.csv_encoding ?? '',
      ) &&
        [',', ';', '\t'].includes(extraction.csv_delimiter ?? '') &&
        extraction.page_count === null &&
        !extraction.sheet_names.length,
      code,
    );
  } else {
    check(
      extraction.csv_encoding === null && extraction.csv_delimiter === null,
      code,
    );
    if (extraction.original.format === 'PDF')
      check(
        typeof extraction.page_count === 'number' &&
          Number.isSafeInteger(extraction.page_count) &&
          extraction.page_count >= 0 &&
          extraction.page_count <= 64 &&
          !extraction.sheet_names.length,
        code,
      );
    else
      check(
        extraction.page_count === null && extraction.sheet_names.length > 0,
        code,
      );
  }
  const located: Located[] = [];
  let context = '';
  let previousContextIndex = -1;
  let previousRowEnd = 0;
  let cellCount = 0;
  let textCount = 0;
  let header: Header = new Map();
  let hierarchy: readonly SourceHierarchy[] = [];
  const candidates: readonly SourceCandidate[] = extraction.candidates;
  for (const [index, candidate] of candidates.entries()) {
    shape(
      candidate,
      [
        'ordinal',
        'coordinate',
        'row_kind',
        'hierarchy',
        'original_text',
        'original_cells',
        'parsed_fields',
        'mapping_confidence',
        'warnings',
      ],
      code,
    );
    check(candidate.ordinal === index + 1, 'SOURCE_ORDINAL_CONFLICT');
    validateCoordinate(candidate.coordinate, extraction);
    const nextContext = coordContext(candidate.coordinate);
    if (context !== nextContext) {
      const contextIndex =
        candidate.coordinate.sheet !== null
          ? extraction.sheet_names.indexOf(candidate.coordinate.sheet)
          : (candidate.coordinate.page ?? 0);
      check(contextIndex > previousContextIndex, 'SOURCE_COORDINATE_ORDER');
      previousContextIndex = contextIndex;
      context = nextContext;
      previousRowEnd = 0;
      header = new Map();
      hierarchy = [];
    }
    check(
      candidate.coordinate.row_start > previousRowEnd,
      'SOURCE_COORDINATE_ORDER',
    );
    if (extraction.original.format !== 'XLSX')
      check(
        candidate.coordinate.row_start === previousRowEnd + 1,
        'SOURCE_COORDINATE_GAP',
      );
    previousRowEnd = candidate.coordinate.row_end;
    check(
      [
        'HEADER',
        'SECTION',
        'SUBSECTION',
        'DATA',
        'UNCLASSIFIED',
        'EMPTY',
      ].includes(candidate.row_kind) &&
        ['EXPLICIT_COLUMNS', 'PARTIAL', 'UNMAPPED', 'NOT_DATA'].includes(
          candidate.mapping_confidence,
        ) &&
        Array.isArray(candidate.original_cells) &&
        candidate.original_cells.length <= MAX_SOURCE_COLUMNS &&
        validWarnings(candidate.warnings),
      code,
    );
    if (extraction.original.format === 'XLSX')
      check(candidate.original_text === null, code);
    else
      check(
        typeof candidate.original_text === 'string' &&
          candidate.original_text.length <=
            2 * MAX_SOURCE_CELL_CHARS * MAX_SOURCE_COLUMNS,
        code,
      );
    let lastColumn = 0;
    for (const cell of candidate.original_cells) {
      shape(cell, ['column', 'coordinate', 'value', 'kind'], code);
      check(
        positiveInt(cell.column, MAX_SOURCE_COLUMNS) &&
          cell.column > lastColumn &&
          isNullString(cell.value, 2 * MAX_SOURCE_CELL_CHARS) &&
          [
            'TEXT',
            'NUMBER',
            'FORMULA',
            'EMPTY',
            'BOOLEAN',
            'ERROR',
            'DATE',
          ].includes(cell.kind),
        code,
      );
      lastColumn = cell.column;
      const expected =
        extraction.original.format === 'CSV'
          ? `field:${cell.column}`
          : extraction.original.format === 'XLSX'
            ? `${excelColumn(cell.column)}${candidate.coordinate.row_start}`
            : `P${candidate.coordinate.page}:L${candidate.coordinate.row_start}:C${cell.column}`;
      check(cell.coordinate === expected, 'SOURCE_CELL_COORDINATE_MISMATCH');
      if (extraction.original.format !== 'XLSX')
        check(cell.column === candidate.original_cells.indexOf(cell) + 1, code);
      textCount += cell.coordinate.length + (cell.value?.length ?? 0);
    }
    validateRawProjection(candidate, extraction);
    cellCount += candidate.original_cells.length;
    shape(
      candidate.parsed_fields,
      ['name', 'sku', 'unit', 'quantity_decimal', 'notes'],
      code,
    );
    check(
      Object.values(candidate.parsed_fields).every((value) =>
        isNullString(value, 2 * MAX_SOURCE_CELL_CHARS),
      ),
      code,
    );
    check(
      Array.isArray(candidate.hierarchy) && candidate.hierarchy.length <= 2,
      code,
    );
    const nonempty = candidate.original_cells.some(
      (cell) => cell.value !== null && Boolean(cell.value.trim()),
    );
    const marker = sectionMarker(candidate);
    const headers = headerInfo(candidate);
    const expectedKind: SourceCandidate['row_kind'] = !nonempty
      ? 'EMPTY'
      : marker !== null
        ? marker.level
        : headers.recognized
          ? 'HEADER'
          : header.size
            ? 'DATA'
            : 'UNCLASSIFIED';
    check(
      candidate.row_kind === expectedKind,
      'SOURCE_ROW_CLASSIFICATION_MISMATCH',
    );
    if (marker !== null) {
      hierarchy =
        marker.level === 'SECTION'
          ? [marker]
          : [...hierarchy.filter((part) => part.level === 'SECTION'), marker];
    }
    check(same(candidate.hierarchy, hierarchy), 'SOURCE_HIERARCHY_MISMATCH');
    if (candidate.row_kind === 'HEADER') header = headers.columns;
    check(
      (candidate.row_kind === 'DATA'
        ? ['EXPLICIT_COLUMNS', 'PARTIAL']
        : candidate.row_kind === 'UNCLASSIFIED'
          ? ['UNMAPPED']
          : ['NOT_DATA']
      ).includes(candidate.mapping_confidence),
      code,
    );
    if (candidate.row_kind !== 'DATA')
      check(
        Object.values(candidate.parsed_fields).every((value) => value === null),
        code,
      );
    textCount +=
      (candidate.original_text?.length ?? 0) +
      (candidate.coordinate.sheet?.length ?? 0) +
      Object.values(candidate.parsed_fields).reduce(
        (sum, value) => sum + (value?.length ?? 0),
        0,
      ) +
      candidate.warnings.reduce((sum, value) => sum + value.length, 0) +
      candidate.hierarchy.reduce(
        (sum, entry) =>
          sum + entry.label.length + (entry.coordinate.sheet?.length ?? 0),
        0,
      );
    check(
      cellCount <= MAX_SOURCE_CELLS && textCount <= 2 * MAX_SOURCE_RESULT_TEXT,
      'SOURCE_RESULT_LIMIT',
    );
    if (extraction.status === 'CANDIDATES_ONLY')
      check(
        !candidate.warnings.length && !extraction.warnings.length,
        'SOURCE_STATUS_CONFLICT',
      );
    located.push({ candidate, header });
  }
  const metadata: MatchSource['extraction'] = {
    contract_version: extraction.contract_version,
    parser_version: extraction.parser_version,
    original: extraction.original,
    status: extraction.status,
    warnings: extraction.warnings,
    csv_encoding: extraction.csv_encoding,
    csv_delimiter: extraction.csv_delimiter,
    decimal_separator: extraction.decimal_separator,
    sheet_names: extraction.sheet_names,
    page_count: extraction.page_count,
  };
  const source: MatchSource = {
    fixtureId,
    extraction: metadata,
    candidateCount: candidates.length,
    candidateInventoryDigest: canonicalDigest(
      candidates.map((candidate) => canonicalDigest(candidate)),
    ),
  };
  return { source, digest: canonicalDigest(source), located };
}
function validWarnings(warnings: readonly string[]): boolean {
  return (
    Array.isArray(warnings) &&
    warnings.length <= 128 &&
    warnings.every(
      (warning) =>
        typeof warning === 'string' && /^[A-Z0-9_:-]{1,128}$/.test(warning),
    )
  );
}
function cellFor(
  candidate: SourceCandidate,
  header: Header,
  field: Field,
): SourceCell | undefined {
  return candidate.original_cells.find(
    (cell) => cell.column === header.get(field),
  );
}
function fieldCoordinate(
  candidate: SourceCandidate,
  header: Header,
  field: Field,
): string | null {
  // Provide source coordinate of the explicitly selected field, even when
  // the source value is uncertain. Grouping must still validate literal kind,
  // raw and parsed value and warnings before any reversible proposal.
  return cellFor(candidate, header, field)?.coordinate ?? null;
}

function validatedUnitLiteral(
  candidate: SourceCandidate,
  header: Header,
  literal: string | null,
): string | null {
  const unit = cellFor(candidate, header, 'unit');
  if (
    literal === null ||
    !literal.trim() ||
    literal.length > 160 ||
    Array.from(literal).some(
      (char) =>
        char.charCodeAt(0) < 32 ||
        char.charCodeAt(0) === 127 ||
        /\p{Cf}/u.test(char),
    ) ||
    literal.trim().startsWith('=') ||
    unit?.kind !== 'TEXT' ||
    unit.value !== literal ||
    candidate.parsed_fields.unit !== literal.trim()
  )
    return null;
  return literal;
}

// The detached duplicate helper rechecks the exact source candidate inventory
// and field-cell provenance, not only caller-provided hashes or row ordinals.
export function validateGroupingSource(match: MatchingResult): void {
  canonicalDigest(match);
  const reconstructed: SourceExtraction = {
    ...match.source.extraction,
    candidates: match.rows.map((row) => row.candidate),
  };
  const expected = proposeSpecificationMatches(
    match.source.fixtureId,
    reconstructed,
    match.snapshot,
    match.evidence,
  );
  check(same(expected, match), 'GROUP_MATCH_PROJECTION_MISMATCH');
}

// Build a precise row-evidence reference from the actual bounded extraction;
// a caller cannot use this to authorize anything or access original bytes.
export function specificationRowRefs(
  fixtureId: string,
  extraction: SourceExtraction,
) {
  const validated = validateExtraction(fixtureId, extraction);
  return immutableCopy(
    validated.located.map(({ candidate }) =>
      makeRowRef(validated.digest, candidate),
    ),
  );
}

export function specificationRowRef(
  fixtureId: string,
  extraction: SourceExtraction,
  ordinal: number,
) {
  const validated = validateExtraction(fixtureId, extraction);
  check(
    positiveInt(ordinal, validated.located.length),
    'INVALID_SOURCE_ORDINAL',
  );
  return immutableCopy(
    makeRowRef(validated.digest, validated.located[ordinal - 1]!.candidate),
  );
}

export function proposeSpecificationMatches(
  fixtureId: string,
  extraction: SourceExtraction,
  snapshot: CatalogSnapshot,
  evidence: readonly RowIdentityEvidence[],
): MatchingResult {
  const validated = validateExtraction(fixtureId, extraction);
  const { digest: snapshotDigest, catalog } = validateSnapshot(snapshot);
  canonicalDigest(evidence);
  check(
    Array.isArray(evidence) && evidence.length <= validated.located.length,
    'INVALID_ROW_EVIDENCE',
  );
  const byOrdinal = new Map<number, RowIdentityEvidence>();
  for (const item of evidence) {
    shape(
      item,
      [
        'row',
        'skuCellCoordinate',
        'identity',
        'modificationEvidence',
        'confirmedUnitLiteral',
        'confirmed',
        'confirmationRef',
      ],
      'INVALID_ROW_EVIDENCE',
    );
    check(
      item.row !== null &&
        typeof item.row === 'object' &&
        positiveInt(item.row.ordinal, validated.located.length),
      'EVIDENCE_SOURCE_MISMATCH',
    );
    const bound = validated.located[item.row.ordinal - 1]!.candidate;
    check(
      bound.row_kind === 'DATA' &&
        same(item.row, makeRowRef(validated.digest, bound)),
      'EVIDENCE_SOURCE_MISMATCH',
    );
    check(!byOrdinal.has(item.row.ordinal), 'EVIDENCE_CONFLICT');
    check(
      isString(item.skuCellCoordinate, 64) &&
        ['UNKNOWN', 'SPECIFIED', 'CONFIRMED_NONE'].includes(
          item.modificationEvidence,
        ) &&
        isNullString(item.confirmedUnitLiteral, 160) &&
        typeof item.confirmed === 'boolean' &&
        (item.confirmationRef === null || isRef(item.confirmationRef)),
      'INVALID_ROW_EVIDENCE',
    );
    validateIdentityShape(item.identity, 'INVALID_ROW_EVIDENCE');
    byOrdinal.set(item.row.ordinal, item);
  }
  const rows = validated.located.map(({ candidate, header }): MatchRow => {
    const ref = makeRowRef(validated.digest, candidate);
    const sku = cellFor(candidate, header, 'sku');
    const common = {
      ref,
      candidate,
      skuCellCoordinate: sku?.coordinate ?? null,
      unitCellCoordinate: fieldCoordinate(candidate, header, 'unit'),
      quantityCellCoordinate: fieldCoordinate(
        candidate,
        header,
        'quantity_decimal',
      ),
      notesCellCoordinate: fieldCoordinate(candidate, header, 'notes'),
    };
    const manual = (reason: string): MatchRow => ({
      ...common,
      status: 'NEEDS_MANUAL_REVIEW',
      reason,
      catalog: null,
      rowConfirmationRef: null,
      confirmedUnitLiteral: null,
    });
    if (candidate.row_kind !== 'DATA') {
      if (candidate.row_kind === 'UNCLASSIFIED')
        return manual('SOURCE_ROW_UNMAPPED');
      return {
        ...common,
        status: 'NOT_DATA',
        reason: 'NON_DATA_SOURCE_ROW',
        catalog: null,
        rowConfirmationRef: null,
        confirmedUnitLiteral: null,
      };
    }
    if (
      sku?.kind !== 'TEXT' ||
      !sku.value ||
      sku.value.trim().startsWith('=') ||
      candidate.parsed_fields.sku === null
    )
      return manual('SOURCE_SKU_UNCERTAIN');
    const raw = canonicalIdentityText(sku.value, 160);
    const parsed = canonicalIdentityText(candidate.parsed_fields.sku, 160);
    if (raw === null || raw !== parsed)
      return manual('SOURCE_SKU_PROJECTION_MISMATCH');
    const proof = byOrdinal.get(candidate.ordinal);
    if (!proof) return manual('IDENTITY_CONTEXT_MISSING');
    if (proof.skuCellCoordinate !== sku.coordinate)
      return manual('SKU_CELL_EVIDENCE_MISMATCH');
    if (!proof.confirmed || !isRef(proof.confirmationRef))
      return manual('IDENTITY_CONTEXT_UNCONFIRMED');
    if (
      (proof.modificationEvidence === 'CONFIRMED_NONE' &&
        proof.identity.modification !== null) ||
      (proof.modificationEvidence === 'SPECIFIED' &&
        proof.identity.modification === null) ||
      proof.modificationEvidence === 'UNKNOWN'
    )
      return manual('MODIFICATION_NOT_CONFIRMED');
    const identity = identityKey(proof.identity);
    if (identity === null) return manual('IDENTITY_CONTEXT_INCOMPLETE');
    if (identity.originalPartNumber !== raw)
      return manual('SKU_IDENTITY_MISMATCH');
    const match = catalog.get(identityDigest(identity));
    if (!match) return manual('NO_EXACT_CONFIRMED_IDENTITY');
    const { record } = match;
    if (
      record.publicationState !== 'PUBLISHED' ||
      !record.activeBrand ||
      !record.identityConfirmed ||
      !record.publishedRevisionId ||
      !record.confirmationRef
    )
      return manual('CATALOG_IDENTITY_UNAVAILABLE');
    const target: CatalogMatch = {
      productId: record.productId,
      revisionId: record.publishedRevisionId,
      identity: match.identity,
      confirmationRef: record.confirmationRef,
    };
    const confirmedUnitLiteral = validatedUnitLiteral(
      candidate,
      header,
      proof.confirmedUnitLiteral,
    );
    return {
      ...common,
      status: 'EXACT_CONFIRMED',
      reason: 'EXACT_CONFIRMED_IDENTITY_PROPOSAL',
      catalog: target,
      rowConfirmationRef: proof.confirmationRef,
      confirmedUnitLiteral,
    };
  });
  const warnings = [...extraction.warnings];
  if (rows.some((row) => row.status === 'NEEDS_MANUAL_REVIEW'))
    warnings.push('MATCH_MANUAL_REVIEW');
  if (!rows.some((row) => row.status === 'EXACT_CONFIRMED'))
    warnings.push('NO_EXACT_PROPOSALS');
  const result: MatchingResult = {
    version: MATCH_VERSION,
    source: validated.source,
    sourceDigest: validated.digest,
    snapshotId: snapshot.snapshotId,
    snapshotDigest,
    snapshot: {
      snapshotId: snapshot.snapshotId,
      records: [...snapshot.records].sort((a, b) =>
        a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
      ),
    },
    evidence: [...evidence].sort((a, b) => a.row.ordinal - b.row.ordinal),
    status:
      warnings.length || extraction.status === 'NEEDS_MANUAL_REVIEW'
        ? 'NEEDS_MANUAL_REVIEW'
        : 'PROPOSALS_ONLY',
    warnings: [...new Set(warnings)],
    rows,
  };
  canonicalDigest(result); // bounded output representation before copying
  return immutableCopy(result);
}
