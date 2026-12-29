import type {
  SourceCandidate,
  SourceExtraction,
} from '../specifications/specification-match-types.js';

type Field = keyof SourceCandidate['parsed_fields'];
const heads: Readonly<Record<string, Field>> = {
  name: 'name',
  title: 'name',
  description: 'name',
  sku: 'sku',
  'part number': 'sku',
  'part no': 'sku',
  unit: 'unit',
  uom: 'unit',
  quantity: 'quantity_decimal',
  qty: 'quantity_decimal',
  notes: 'notes',
  note: 'notes',
  remark: 'notes',
};
const fieldNames: readonly Field[] = [
  'name',
  'sku',
  'unit',
  'quantity_decimal',
  'notes',
];
const invalid = () => new Error('SPECIFICATION_PARSER_RESPONSE_INVALID');
const label = (s: string) => s.trim().toLowerCase().replace(/ +/g, ' ');

/** Independent exact decimal normalization for currently admitted ASCII data.
 * Preserve Decimal's scale/trailing zeros; never pass through Number/float. */
export function narrowCsvDecimal(text: string): string | null {
  if (text.length > 100) return null;
  const m = /^(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(text);
  if (!m || m[0] !== text) return null;
  const exponent = Number(m[3] ?? '0');
  if (Math.abs(exponent) > 100) return null;
  const fraction = m[2] ?? '';
  const digits = (m[1] + fraction).replace(/^0+(?=\d)/, '');
  const scale = fraction.length - exponent;
  if (scale <= 0) return digits === '0' ? '0' : digits + '0'.repeat(-scale);
  const padded = digits.padStart(scale + 1, '0');
  return padded.slice(0, -scale) + '.' + padded.slice(-scale);
}

/** The cross-language projection is permitted only with exact raw provenance
 * and independently verified derived fields/warnings. Already independently
 * checked source hierarchy, classification, source cells and physical spans
 * are reused from the domain validator. No arbitrary values or approval enter
 * persistence merely because the returned original digest matches. */
export function verifyNarrowCsvProjection(extraction: SourceExtraction): void {
  let header = new Map<Field, number>();
  let mappedData = false;
  let rowWarning = false;
  for (const candidate of extraction.candidates) {
    // All cells are strict CSV-ASCII-1 literals; their identity/order is already
    // compared to the physical raw line by validatePersistableExtraction.
    const cells = candidate.original_cells.map((cell) => cell.value!);
    const warnings: string[] = [];
    const fields: Record<Field, string | null> = {
      name: null,
      sku: null,
      unit: null,
      quantity_decimal: null,
      notes: null,
    };
    let confidence: SourceCandidate['mapping_confidence'] = 'NOT_DATA';
    switch (candidate.row_kind) {
      case 'HEADER': {
        const columns = new Map<Field, number>(),
          duplicates = new Set<Field>();
        for (const [index, cell] of cells.entries()) {
          const key = label(cell);
          if (!Object.hasOwn(heads, key)) continue;
          const field = heads[key]!;
          if (columns.has(field)) duplicates.add(field);
          columns.set(field, index);
        }
        if (
          columns.size + duplicates.size < 2 ||
          (!columns.has('name') && !columns.has('sku'))
        )
          throw invalid();
        if (duplicates.size) {
          header = new Map();
          warnings.push('AMBIGUOUS_HEADER');
        } else {
          header = columns;
          if (header.size < cells.length)
            warnings.push('UNMAPPED_HEADER_COLUMNS');
        }
        break;
      }
      case 'SECTION':
        break;
      case 'SUBSECTION':
        if (!candidate.hierarchy.some((h) => h.level === 'SECTION'))
          warnings.push('SUBSECTION_WITHOUT_SECTION');
        break;
      case 'UNCLASSIFIED':
        if (header.size) throw invalid();
        confidence = 'UNMAPPED';
        warnings.push('NO_EXPLICIT_HEADER');
        break;
      case 'DATA': {
        if (!header.size) throw invalid();
        mappedData = true;
        const literal = (f: Field) =>
          header.has(f) ? cells[header.get(f)!]!.trim() : null;
        for (const f of fieldNames)
          if (f !== 'quantity_decimal') fields[f] = literal(f);
        const qty = literal('quantity_decimal');
        if (qty !== null) {
          fields.quantity_decimal = narrowCsvDecimal(qty);
          if (fields.quantity_decimal === null)
            warnings.push('QUANTITY_NOT_EXACT_DECIMAL');
          else if (!/[1-9]/.test(fields.quantity_decimal))
            warnings.push('NON_POSITIVE_QUANTITY');
        }
        if (fields.name === null && fields.sku === null)
          warnings.push('IDENTITY_FIELDS_MISSING');
        if (fields.sku === null) warnings.push('SKU_MISSING');
        if (fields.quantity_decimal === null) warnings.push('QUANTITY_MISSING');
        if (fields.unit === null) warnings.push('UNIT_MISSING');
        const used = new Set(header.values());
        if (cells.some((_, idx) => !used.has(idx)))
          warnings.push('UNMAPPED_SOURCE_CELLS');
        confidence = warnings.length ? 'PARTIAL' : 'EXPLICIT_COLUMNS';
        break;
      }
      // Empty rows are impossible in the independent admitted CSV grammar.
      default:
        throw invalid();
    }
    if (
      fieldNames.some((f) => candidate.parsed_fields[f] !== fields[f]) ||
      candidate.mapping_confidence !== confidence ||
      JSON.stringify(candidate.warnings) !== JSON.stringify(warnings)
    )
      throw invalid();
    if (warnings.length) rowWarning = true;
  }
  const global: string[] = [];
  if (!mappedData) global.push('NO_MAPPED_DATA_ROWS');
  if (rowWarning) global.push('ROW_WARNINGS_PRESENT');
  if (
    JSON.stringify(extraction.warnings) !== JSON.stringify(global) ||
    extraction.status !==
      (global.length ? 'NEEDS_MANUAL_REVIEW' : 'CANDIDATES_ONLY')
  )
    throw invalid();
}
