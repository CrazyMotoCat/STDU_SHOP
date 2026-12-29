import type { OpenAPIObject } from '@nestjs/swagger';
type Schema = NonNullable<
  NonNullable<OpenAPIObject['components']>['schemas']
>[string];
const obj = (properties: Record<string, Schema>): Schema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const str = (maxLength: number): Schema => ({ type: 'string', maxLength });
const nil: Schema = { type: 'string', nullable: true, enum: [null] };
const range = (minimum: number, maximum: number): Schema => ({
  type: 'integer',
  minimum,
  maximum,
});
const ref = (name: string): Schema =>
  ({ $ref: '#/components/schemas/' + name }) as Schema;
const en = (...values: string[]): Schema => ({ type: 'string', enum: values });
const hash: Schema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const uuid: Schema = { type: 'string', format: 'uuid' };
const empty: Schema = { type: 'array', items: str(128), maxItems: 0 };
const nullable = (s: Schema): Schema => ({ ...s, nullable: true });
export const PDF_EXTRACTION_SCHEMAS: Record<string, Schema> = {
  SpecPdfCoordinate: obj({
    row_start: range(1, 4),
    row_end: range(1, 4),
    sheet: nil,
    page: range(1, 16),
  }),
  SpecPdfCell: obj({
    column: range(1, 3),
    coordinate: { type: 'string', pattern: '^P([1-9]|1[0-6]):L[1-4]:C[1-3]$' },
    value: str(128),
    kind: en('TEXT'),
  }),
  SpecPdfCandidate: obj({
    ordinal: range(1, 64),
    coordinate: ref('SpecPdfCoordinate'),
    row_kind: en('HEADER', 'DATA'),
    hierarchy: empty,
    original_text: str(128),
    original_cells: {
      type: 'array',
      items: ref('SpecPdfCell'),
      minItems: 3,
      maxItems: 3,
    },
    parsed_fields: obj({
      name: nil,
      sku: nullable(str(128)),
      unit: nullable(str(128)),
      quantity_decimal: nullable(str(128)),
      notes: nil,
    }),
    mapping_confidence: en('NOT_DATA', 'EXPLICIT_COLUMNS'),
    warnings: empty,
  }),
  SpecPdfExtractionHeader: obj({
    contract_version: en('R1-011-synthetic-candidates-draft.1'),
    parser_version: en('specification-extraction/0.1.0'),
    original: obj({
      sha256: hash,
      size_bytes: { type: 'integer', enum: [967, 8351] },
      format: en('PDF'),
    }),
    status: en('CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW'),
    warnings: {
      type: 'array',
      items: en('PDF_OVERLAPPING_STREAMS'),
      maxItems: 1,
    },
    csv_encoding: nil,
    csv_delimiter: nil,
    decimal_separator: en('.'),
    sheet_names: empty,
    page_count: { type: 'integer', enum: [2, 16] },
  }),
  SpecPdfRun: obj({
    runId: uuid,
    documentId: uuid,
    profile: en('PDF-TEXT-1'),
    scanReceiptSha256: hash,
    manifestSha256: hash,
    state: en(
      'COMPLETE',
      'NEEDS_MANUAL_REVIEW',
      'FAILED',
      'CANCELLED',
      'REVOKED',
      'EXPIRED',
      'IN_PROGRESS',
    ),
    candidateCount: range(0, 64),
    createdAt: { type: 'string', format: 'date-time' },
    result: { oneOf: [ref('SpecPdfExtractionHeader'), nil] },
  }),
};
