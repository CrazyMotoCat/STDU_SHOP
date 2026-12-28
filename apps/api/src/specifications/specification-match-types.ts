import { createHash } from 'node:crypto';

// Internal synthetic fixture contract only. This is not a runtime DTO or an
// authoritative product link, permission, workflow state or catalog write.
export const MATCH_VERSION = 'R1-012-synthetic-match-draft.1';
export const EXTRACT_VERSION = 'R1-011-synthetic-candidates-draft.1';
export const EXTRACT_PARSER_VERSION = 'specification-extraction/0.1.0';
export const MAX_CANDIDATES = 4096;
export const MAX_CATALOG_RECORDS = 8192;
export const MAX_CANONICAL_BYTES = 64 * 1024 * 1024;
export const MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_SOURCE_CELL_CHARS = 8192;
export const MAX_SOURCE_CELLS = 32768;
export const MAX_SOURCE_COLUMNS = 128;
export const MAX_SOURCE_RESULT_TEXT = 8 * 1024 * 1024;

export type SourceFormat = 'CSV' | 'XLSX' | 'PDF';
export type SourceCoordinate = Readonly<{
  row_start: number;
  row_end: number;
  sheet: string | null;
  page: number | null;
}>;
export type SourceOriginal = Readonly<{
  sha256: string;
  size_bytes: number;
  format: SourceFormat;
}>;
export type SourceHierarchy = Readonly<{
  level: 'SECTION' | 'SUBSECTION';
  label: string;
  coordinate: SourceCoordinate;
}>;
export type SourceCell = Readonly<{
  column: number;
  coordinate: string;
  value: string | null;
  kind: 'TEXT' | 'NUMBER' | 'FORMULA' | 'EMPTY' | 'BOOLEAN' | 'ERROR' | 'DATE';
}>;
export type SourceCandidate = Readonly<{
  ordinal: number;
  coordinate: SourceCoordinate;
  row_kind:
    'HEADER' | 'SECTION' | 'SUBSECTION' | 'DATA' | 'UNCLASSIFIED' | 'EMPTY';
  hierarchy: readonly SourceHierarchy[];
  original_text: string | null;
  original_cells: readonly SourceCell[];
  parsed_fields: Readonly<{
    name: string | null;
    sku: string | null;
    unit: string | null;
    quantity_decimal: string | null;
    notes: string | null;
  }>;
  mapping_confidence: 'EXPLICIT_COLUMNS' | 'PARTIAL' | 'UNMAPPED' | 'NOT_DATA';
  warnings: readonly string[];
}>;
export type SourceExtraction = Readonly<{
  contract_version: typeof EXTRACT_VERSION;
  parser_version: typeof EXTRACT_PARSER_VERSION;
  original: SourceOriginal;
  status: 'CANDIDATES_ONLY' | 'NEEDS_MANUAL_REVIEW';
  candidates: readonly SourceCandidate[];
  warnings: readonly string[];
  csv_encoding: 'UTF-8' | 'UTF-16-BOM' | 'WINDOWS-1251' | null;
  csv_delimiter: ',' | ';' | '\t' | null;
  decimal_separator: '.' | ',' | null;
  sheet_names: readonly string[];
  page_count: number | null;
}>;
export type MatchSource = Readonly<{
  // Synthetic identity of a particular extraction; same bytes in another
  // fixture do not give interchangeable row evidence.
  fixtureId: string;
  candidateCount: number;
  candidateInventoryDigest: string;
  extraction: Omit<SourceExtraction, 'candidates'>;
}>;
export type RowRef = Readonly<{
  sourceDigest: string;
  candidateDigest: string;
  ordinal: number;
  coordinate: SourceCoordinate;
}>;
export type OfferedIdentity = Readonly<{
  brandId: string | null;
  manufacturerName: string | null;
  originalPartNumber: string | null;
  modification: string | null;
}>;
export type CanonicalIdentity = Readonly<{
  brandId: string;
  manufacturerName: string;
  originalPartNumber: string;
  modification: string | null;
}>;
export type CatalogRecord = Readonly<{
  productId: string;
  publishedRevisionId: string | null;
  publicationState: 'DRAFT' | 'PENDING_REVIEW' | 'PUBLISHED' | 'ARCHIVED';
  activeBrand: boolean;
  rootIdentity: OfferedIdentity;
  revisionIdentity: OfferedIdentity | null;
  identityConfirmed: boolean;
  confirmationRef: string | null;
}>;
export type CatalogSnapshot = Readonly<{
  snapshotId: string;
  records: readonly CatalogRecord[];
}>;
export type RowIdentityEvidence = Readonly<{
  row: RowRef;
  skuCellCoordinate: string;
  identity: OfferedIdentity;
  modificationEvidence: 'UNKNOWN' | 'SPECIFIED' | 'CONFIRMED_NONE';
  confirmedUnitLiteral: string | null;
  confirmed: boolean;
  confirmationRef: string | null;
}>;
export type CatalogMatch = Readonly<{
  productId: string;
  revisionId: string;
  identity: CanonicalIdentity;
  confirmationRef: string;
}>;
export type MatchRow = Readonly<{
  ref: RowRef;
  candidate: SourceCandidate;
  status: 'NOT_DATA' | 'EXACT_CONFIRMED' | 'NEEDS_MANUAL_REVIEW';
  reason: string;
  catalog: CatalogMatch | null;
  rowConfirmationRef: string | null;
  confirmedUnitLiteral: string | null;
  skuCellCoordinate: string | null;
  unitCellCoordinate: string | null;
  quantityCellCoordinate: string | null;
  notesCellCoordinate: string | null;
}>;
export type MatchingResult = Readonly<{
  version: typeof MATCH_VERSION;
  source: MatchSource;
  sourceDigest: string;
  snapshotId: string;
  snapshotDigest: string;
  // Retain exact bounded synthetic inputs so grouping can recompute rather
  // than trust a caller-provided digest or a claimed product projection.
  snapshot: CatalogSnapshot;
  evidence: readonly RowIdentityEvidence[];
  status: 'PROPOSALS_ONLY' | 'NEEDS_MANUAL_REVIEW';
  warnings: readonly string[];
  rows: readonly MatchRow[];
}>;

export class SpecificationMatchFailure extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

// Deterministic canonical JSON digest with a bounded streamed representation.
// This is an integrity/lineage binding for local fixtures, never a signature
// or proof that an external claimant is authorized. Object-key order has no
// effect, arrays preserve source order. Reject unusual object shapes/getters.
export function canonicalDigest(value: unknown): string {
  const hash = createHash('sha256');
  let bytes = 0;
  let nodes = 0;
  const ancestors = new Set<object>();
  function update(text: string) {
    bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_CANONICAL_BYTES)
      throw new SpecificationMatchFailure('CANONICAL_LIMIT');
    hash.update(text, 'utf8');
  }
  function visit(item: unknown, depth: number): void {
    if (++nodes > 2_000_000 || depth > 24)
      throw new SpecificationMatchFailure('CANONICAL_LIMIT');
    if (item === null || typeof item === 'boolean') {
      update(JSON.stringify(item));
    } else if (typeof item === 'string') {
      if (item.length > 2 * 1024 * 1024)
        throw new SpecificationMatchFailure('CANONICAL_LIMIT');
      update(JSON.stringify(item));
    } else if (typeof item === 'number' && Number.isSafeInteger(item)) {
      update(JSON.stringify(item));
    } else if (typeof item === 'object' && item !== null) {
      if (ancestors.has(item))
        throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
      ancestors.add(item);
      if (Array.isArray(item)) {
        if (
          item.length > MAX_SOURCE_CELLS ||
          Object.keys(item).length !== item.length ||
          Object.getOwnPropertyNames(item).length !== item.length + 1 ||
          Object.getOwnPropertySymbols(item).length !== 0 ||
          Object.getPrototypeOf(item) !== Array.prototype
        )
          throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
        update('[');
        for (let i = 0; i < item.length; i++) {
          if (i) update(',');
          const slot = Object.getOwnPropertyDescriptor(item, String(i));
          if (!slot || !('value' in slot))
            throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
          visit(slot.value, depth + 1);
        }
        update(']');
      } else {
        const proto: unknown = Object.getPrototypeOf(item);
        if (
          (proto !== Object.prototype && proto !== null) ||
          Object.getOwnPropertySymbols(item).length !== 0
        )
          throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
        const keys = Object.keys(item).sort();
        if (
          keys.length > 64 ||
          Object.getOwnPropertyNames(item).length !== keys.length
        )
          throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
        update('{');
        for (const [index, key] of keys.entries()) {
          if (key.length > 128)
            throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
          const property = Object.getOwnPropertyDescriptor(item, key);
          if (!property || !('value' in property))
            throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
          if (index) update(',');
          update(JSON.stringify(key));
          update(':');
          visit(property.value, depth + 1);
        }
        update('}');
      }
      ancestors.delete(item);
    } else {
      throw new SpecificationMatchFailure('INVALID_FIXTURE_SHAPE');
    }
  }
  visit(value, 0);
  return hash.digest('hex');
}

export function makeRowRef(
  sourceDigest: string,
  candidate: SourceCandidate,
): RowRef {
  return {
    sourceDigest,
    candidateDigest: canonicalDigest(candidate),
    ordinal: candidate.ordinal,
    coordinate: candidate.coordinate,
  };
}

// Validate known bounded fixture data before copying/freezing. Never freeze or
// return caller-owned references as the result of a proposal.
export function immutableCopy<T>(value: T): T {
  const copy = structuredClone(value);
  function freeze(item: unknown): void {
    if (typeof item !== 'object' || item === null || Object.isFrozen(item))
      return;
    Object.freeze(item);
    for (const part of Object.values(item)) freeze(part);
  }
  freeze(copy);
  return copy;
}
