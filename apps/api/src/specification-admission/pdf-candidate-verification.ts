import { createHash } from 'node:crypto';
import { specificationRowRefs } from '../specifications/specification-matching.js';
import {
  canonicalDigest,
  EXTRACT_PARSER_VERSION,
  EXTRACT_VERSION,
  type SourceCandidate,
  type SourceExtraction,
} from '../specifications/specification-match-types.js';
import type { VerifiedSource } from './processing-broker.js';
import { PROCESS_POLICY } from './profile.js';

// Independent sealed projection contract. The expected rows are validation
// only: return the actual parser's verified candidate, never this substitute.
export const PDF_TEXT_PROFILE = 'PDF-TEXT-1' as const;
export const PDF_POSITIVE_MODE = 'sealed-synthetic-v1' as const;
export const PDF_MAX_SOURCE_BYTES = 1024 * 1024;
export const PDF_MAX_CANDIDATE_BYTES = 64 * 1024;
export const PDF_OVERLAP_WARNING = 'PDF_OVERLAPPING_STREAMS';
export type PdfVerifiedSource = VerifiedSource & {
  readonly profile: typeof PDF_TEXT_PROFILE;
};

const sealed = [
  {
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    pages: 2,
    width: 1,
  },
  {
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    pages: 16,
    width: 2,
  },
] as const;
const invalid = () => new Error('SPECIFICATION_PDF_PARSER_RESPONSE_INVALID');

export function expectedSealedPdfExtraction(
  sha: string,
  size: number,
): SourceExtraction {
  const fixture = sealed.find(
    (entry) => entry.sha === sha && entry.size === size,
  );
  if (!fixture) throw invalid();
  const candidates: SourceCandidate[] = [];
  for (let page = 1; page <= fixture.pages; page++) {
    for (let stream = 0; stream < fixture.width; stream++) {
      for (let row = 0; row < 2; row++) {
        const header = row === 0;
        const line = stream * 2 + row + 1;
        const sku = `MX${page + 16}-${stream}`;
        const quantity = `${page + stream}.125`;
        const originalText = header
          ? 'SKU | QUANTITY | UNIT'
          : `${sku} | ${quantity} | pcs`;
        candidates.push({
          ordinal: candidates.length + 1,
          coordinate: { row_start: line, row_end: line, sheet: null, page },
          row_kind: header ? 'HEADER' : 'DATA',
          hierarchy: [],
          original_text: originalText,
          original_cells: originalText.split('|').map((value, index) => ({
            column: index + 1,
            coordinate: `P${page}:L${line}:C${index + 1}`,
            value,
            kind: 'TEXT',
          })),
          parsed_fields: {
            name: null,
            sku: header ? null : sku,
            unit: header ? null : 'pcs',
            quantity_decimal: header ? null : quantity,
            notes: null,
          },
          mapping_confidence: header ? 'NOT_DATA' : 'EXPLICIT_COLUMNS',
          warnings: [],
        });
      }
    }
  }
  // The maximum recipe has two physically independent overlapping content
  // streams per page. Preserve all logical rows and mark manual review.
  const overlap = fixture.width === 2;
  return {
    contract_version: EXTRACT_VERSION,
    parser_version: EXTRACT_PARSER_VERSION,
    original: { sha256: fixture.sha, size_bytes: fixture.size, format: 'PDF' },
    status: overlap ? 'NEEDS_MANUAL_REVIEW' : 'CANDIDATES_ONLY',
    candidates,
    warnings: overlap ? [PDF_OVERLAP_WARNING] : [],
    csv_encoding: null,
    csv_delimiter: null,
    decimal_separator: '.',
    sheet_names: [],
    page_count: fixture.pages,
  };
}

export function sealedPdfSource(
  bytes: Buffer,
  source: PdfVerifiedSource,
): SourceExtraction {
  if (
    source.profile !== PDF_TEXT_PROFILE ||
    source.mime !== 'application/pdf' ||
    source.policy !== PROCESS_POLICY ||
    !Buffer.isBuffer(bytes) ||
    !Number.isSafeInteger(source.size) ||
    source.size < 1 ||
    source.size > PDF_MAX_SOURCE_BYTES ||
    bytes.length !== source.size ||
    createHash('sha256').update(bytes).digest('hex') !== source.sha256
  )
    throw invalid();
  return expectedSealedPdfExtraction(source.sha256, source.size);
}

export function validateSealedPdfExtraction(
  runId: string,
  bytes: Buffer,
  source: PdfVerifiedSource,
  value: unknown,
): SourceExtraction {
  const expected = sealedPdfSource(bytes, source);
  try {
    const actual = value as SourceExtraction;
    specificationRowRefs(runId, actual);
    // Entire closed candidate projection, incl order, original cells, parsed
    // fields, page-local logical lines and warning, not just row count/hash.
    if (canonicalDigest(actual) !== canonicalDigest(expected)) throw invalid();
    return actual;
  } catch {
    throw invalid();
  }
}
