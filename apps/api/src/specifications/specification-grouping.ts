import { validateGroupingSource } from './specification-matching.js';
import {
  canonicalDigest,
  immutableCopy,
  MATCH_VERSION,
  MAX_CANDIDATES,
  SpecificationMatchFailure,
  type CatalogMatch,
  type MatchingResult,
  type MatchRow,
  type SourceHierarchy,
  type SourceFormat,
} from './specification-match-types.js';

// SPEC-03, synthetic fixture projection only. Neither this object nor its
// digests are authenticated decisions. No original row is replaced by a sum.
export const DUPLICATE_VERSION = 'R1-012-synthetic-duplicate-proposals-draft.1';
const MAX_DIGITS = 96;
const HASH = /^[a-f0-9]{64}$/;
type UntouchedReason =
  | 'NOT_DATA'
  | 'NO_EXACT_CONFIRMATION'
  | 'ROW_UNCERTAIN'
  | 'SOURCE_FIELDS_UNCONFIRMED'
  | 'UNIT_UNCONFIRMED'
  | 'QUANTITY_NOT_EXACT'
  | 'REMARKS_UNCERTAIN'
  | 'NO_COMPATIBLE_DUPLICATE'
  | 'TOTAL_LIMIT';
type Section = Readonly<{
  sheet: string | null;
  page: number | null;
  hierarchy: readonly SourceHierarchy[];
}>;
type Contribution = Readonly<{
  section: Section;
  memberOrdinals: readonly number[];
  quantityDecimal: string;
}>;
export type DuplicateGroup = Readonly<{
  id: string;
  catalog: CatalogMatch;
  rawUnit: string;
  rawNotes: string | null;
  quantityDecimal: string;
  contributions: readonly Contribution[];
  members: readonly MatchRow[];
}>;
export type DuplicatePlan = Readonly<{
  version: typeof DUPLICATE_VERSION;
  status: 'PROPOSALS_ONLY';
  header: Omit<MatchingResult, 'rows'> & { readonly rows: readonly [] };
  matchingDigest: string;
  rowCount: number;
  groups: readonly DuplicateGroup[];
  untouched: readonly Readonly<{ row: MatchRow; reason: UntouchedReason }>[];
}>;

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SpecificationMatchFailure(code);
}
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const canonicalIdentityText = (value: string): string =>
  value.normalize('NFC').replace(/^ +| +$/g, '');

type Exact = { coefficient: bigint; scale: number };
const ZERO: Exact = { coefficient: 0n, scale: 0 };
function atScale(a: Exact, scale: number): bigint {
  return a.coefficient * 10n ** BigInt(scale - a.scale);
}
function fixed(text: string, raw: boolean): Exact | null {
  // The parsed projection MUST be fixed decimal. Only the raw M4.2
  // lexeme may include its small exponent; never expand an unbounded one.
  if (text.length > (raw ? 100 : 2 * MAX_DIGITS + 2)) return null;
  const m = (
    raw
      ? /^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d{1,3}))?$/
      : /^(0|[1-9]\d*)(?:\.(\d+))?$/
  ).exec(text);
  if (!m || m[0] !== text) return null;
  const exponent = m[4] ? Number.parseInt(m[4], 10) : 0;
  if (Math.abs(exponent) > 100) return null;
  const whole = m[1] ?? '0',
    frac = m[2] ?? m[3] ?? '';
  const digits = (whole + frac).replace(/^0+(?=\d)/, '');
  const fractionalPlaces = frac.length - exponent;
  const scale = Math.max(0, fractionalPlaces);
  const addedZeros = Math.max(0, -fractionalPlaces);
  if (scale > MAX_DIGITS || digits.length + addedZeros > MAX_DIGITS + scale)
    return null;
  const coefficient = BigInt(digits) * 10n ** BigInt(addedZeros);
  return coefficient > 0n ? { coefficient, scale } : null;
}
function plus(a: Exact, b: Exact): Exact | null {
  const scale = Math.max(a.scale, b.scale);
  const coefficient = atScale(a, scale) + atScale(b, scale);
  // This bound is enforced on EACH addition, including section subtotals.
  if (coefficient.toString().length > MAX_DIGITS + scale) return null;
  return { coefficient, scale };
}
function asText(a: Exact): string {
  const s = a.coefficient.toString().padStart(a.scale + 1, '0');
  return a.scale ? s.slice(0, -a.scale) + '.' + s.slice(-a.scale) : s;
}
function checkMatch(m: MatchingResult): void {
  check(
    m?.version === MATCH_VERSION &&
      m.source?.extraction?.original &&
      m.snapshot &&
      Array.isArray(m.snapshot.records) &&
      Array.isArray(m.evidence) &&
      Array.isArray(m.rows) &&
      m.rows.length <= MAX_CANDIDATES &&
      m.source.candidateCount === m.rows.length &&
      typeof m.source.candidateInventoryDigest === 'string' &&
      HASH.test(m.source.candidateInventoryDigest) &&
      m.rows.every((row) => row?.candidate && row.ref),
    'INVALID_MATCHING_LINEAGE',
  );
  // Replay on the retained bounded fixture snapshot AND evidence. The matcher
  // checks all ordered source candidates, header-scoped cell pointers, exact
  // identities/revisions, status and provenance. Do not maintain a second,
  // potentially divergent matcher (or trust a caller-provided digest/UUID).
  validateGroupingSource(m);
}

type Eligible = {
  key: string;
  catalog: CatalogMatch;
  rawUnit: string;
  rawNotes: string | null;
  amount: Exact;
  row: MatchRow;
};
function classify(
  row: MatchRow,
  separator: '.' | ',' | null,
  format: SourceFormat,
): Eligible | UntouchedReason {
  const c = row.candidate,
    fields = c.parsed_fields;
  if (c.row_kind !== 'DATA') return 'NOT_DATA';
  if (row.status !== 'EXACT_CONFIRMED' || !row.catalog)
    return 'NO_EXACT_CONFIRMATION';
  if (c.mapping_confidence !== 'EXPLICIT_COLUMNS' || c.warnings.length)
    return 'ROW_UNCERTAIN';
  const cells = c.original_cells;
  const lookup = (ref: string | null) =>
    cells.find((cell) => cell.coordinate === ref);
  // A repeated source column or cell address cannot identify an exact field.
  const refs = [
    row.skuCellCoordinate,
    row.unitCellCoordinate,
    row.quantityCellCoordinate,
    row.notesCellCoordinate,
  ].filter((x) => x !== null);
  if (
    new Set(refs).size !== refs.length ||
    new Set(cells.map((x) => x.coordinate)).size !== cells.length ||
    new Set(cells.map((x) => x.column)).size !== cells.length
  )
    return 'SOURCE_FIELDS_UNCONFIRMED';
  const sku = lookup(row.skuCellCoordinate);
  if (
    sku?.kind !== 'TEXT' ||
    !nonempty(sku.value) ||
    sku.value.trim().startsWith('=') ||
    canonicalIdentityText(sku.value) !==
      row.catalog.identity.originalPartNumber ||
    fields.sku !== sku.value.trim()
  )
    return 'SOURCE_FIELDS_UNCONFIRMED';
  const unit = lookup(row.unitCellCoordinate);
  if (
    unit?.kind !== 'TEXT' ||
    !nonempty(unit.value) ||
    fields.unit !== unit.value.trim() ||
    unit.value.trim().startsWith('=') ||
    row.confirmedUnitLiteral !== unit.value ||
    unit.value.length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(unit.value)
  )
    return 'UNIT_UNCONFIRMED';
  const q = lookup(row.quantityCellCoordinate);
  if (
    (q?.kind !== 'TEXT' && q?.kind !== 'NUMBER') ||
    (q.kind === 'NUMBER' && format !== 'XLSX') ||
    !nonempty(q.value) ||
    !nonempty(fields.quantity_decimal) ||
    (separator !== '.' && separator !== ',')
  )
    return 'QUANTITY_NOT_EXACT';
  const dot = q.kind === 'NUMBER' || separator === '.';
  const raw = q.value.trim();
  if (raw.length > 100 || (!dot && raw.includes('.')))
    return 'QUANTITY_NOT_EXACT';
  const fromSource = fixed(dot ? raw : raw.replaceAll(',', '.'), true);
  const amount = fixed(fields.quantity_decimal, false);
  if (
    !amount ||
    !fromSource ||
    amount.scale !== fromSource.scale ||
    amount.coefficient !== fromSource.coefficient
  )
    return 'QUANTITY_NOT_EXACT';
  const notes = lookup(row.notesCellCoordinate);
  let rawNotes: string | null = null;
  if (row.notesCellCoordinate === null) {
    if (fields.notes !== null) return 'REMARKS_UNCERTAIN';
  } else {
    if (
      !notes ||
      (notes.kind !== 'TEXT' && notes.kind !== 'EMPTY') ||
      (notes.kind === 'TEXT' && typeof notes.value !== 'string') ||
      (notes.kind === 'EMPTY' && notes.value !== null && notes.value !== '') ||
      (notes.value !== null && typeof notes.value !== 'string')
    )
      return 'REMARKS_UNCERTAIN';
    rawNotes = notes.value;
    if (
      (rawNotes?.trim() || null) !== fields.notes ||
      rawNotes?.trim().startsWith('=')
    )
      return 'REMARKS_UNCERTAIN';
  }
  const key = canonicalDigest({
    catalog: row.catalog,
    unit: unit.value,
    notes: rawNotes,
  });
  return {
    key,
    catalog: row.catalog,
    rawUnit: unit.value,
    rawNotes,
    amount,
    row,
  };
}

function groupOf(
  rows: readonly Eligible[],
  match: MatchingResult,
): DuplicateGroup | null {
  const first = rows[0]!;
  const sections = new Map<
    string,
    { section: Section; memberOrdinals: number[]; total: Exact }
  >();
  let total = ZERO;
  for (const { row, amount } of rows) {
    const { coordinate, hierarchy } = row.candidate;
    const section: Section = {
      sheet: coordinate.sheet,
      page: coordinate.page,
      hierarchy,
    };
    const scope = canonicalDigest(section);
    const c = sections.get(scope) ?? {
      section,
      memberOrdinals: [],
      total: ZERO,
    };
    const subtotal = plus(c.total, amount);
    const overall = plus(total, amount);
    if (!subtotal || !overall) return null;
    total = overall;
    c.total = subtotal;
    c.memberOrdinals.push(row.ref.ordinal);
    sections.set(scope, c);
  }
  const members = rows.map((r) => r.row);
  return {
    id: canonicalDigest([
      DUPLICATE_VERSION,
      match.sourceDigest,
      match.snapshotDigest,
      first.key,
      members.map((r) => [r.ref.candidateDigest, r.rowConfirmationRef]),
    ]),
    catalog: first.catalog,
    rawUnit: first.rawUnit,
    rawNotes: first.rawNotes,
    quantityDecimal: asText(total),
    contributions: [...sections.values()].map(
      ({ section, memberOrdinals, total: sub }) => ({
        section,
        memberOrdinals,
        quantityDecimal: asText(sub),
      }),
    ),
    members,
  };
}

export function proposeDuplicates(match: MatchingResult): DuplicatePlan {
  const digest = canonicalDigest(match);
  checkMatch(match);
  const buckets = new Map<string, Eligible[]>();
  const reasons = new Map<number, UntouchedReason>();
  for (const row of match.rows) {
    const result = classify(
      row,
      match.source.extraction.decimal_separator,
      match.source.extraction.original.format,
    );
    if (typeof result === 'string') reasons.set(row.ref.ordinal, result);
    else {
      const list = buckets.get(result.key);
      if (list) list.push(result);
      else buckets.set(result.key, [result]);
    }
  }
  const groups: DuplicateGroup[] = [];
  for (const candidates of buckets.values()) {
    const group = candidates.length >= 2 ? groupOf(candidates, match) : null;
    if (group) groups.push(group);
    else
      for (const { row } of candidates)
        reasons.set(
          row.ref.ordinal,
          candidates.length === 1 ? 'NO_COMPATIBLE_DUPLICATE' : 'TOTAL_LIMIT',
        );
  }
  const untouched = match.rows.flatMap((row) => {
    const reason = reasons.get(row.ref.ordinal);
    return reason ? [{ row, reason }] : [];
  });
  const plan: DuplicatePlan = {
    version: DUPLICATE_VERSION,
    status: 'PROPOSALS_ONLY',
    header: { ...match, rows: [] },
    matchingDigest: digest,
    rowCount: match.rows.length,
    groups,
    untouched,
  };
  canonicalDigest(plan); // Bound derived projection, including repeated section labels.
  return immutableCopy(plan);
}

export function ungroup(plan: DuplicatePlan): MatchingResult {
  const digest = canonicalDigest(plan);
  const bad = 'INVALID_DUPLICATE_PLAN';
  check(
    plan?.version === DUPLICATE_VERSION &&
      plan.status === 'PROPOSALS_ONLY' &&
      HASH.test(plan.matchingDigest) &&
      Number.isSafeInteger(plan.rowCount) &&
      plan.rowCount >= 0 &&
      plan.rowCount <= MAX_CANDIDATES &&
      Array.isArray(plan.header?.rows) &&
      plan.header.rows.length === 0 &&
      Array.isArray(plan.groups) &&
      plan.groups.length <= Math.floor(plan.rowCount / 2) &&
      Array.isArray(plan.untouched) &&
      plan.untouched.length <= plan.rowCount,
    bad,
  );
  const slots = new Map<number, MatchRow>();
  const put = (row: MatchRow) => {
    const n = row?.ref?.ordinal;
    check(
      Number.isSafeInteger(n) && n > 0 && n <= plan.rowCount && !slots.has(n),
      bad,
    );
    slots.set(n, row);
  };
  for (const group of plan.groups) {
    check(
      Array.isArray(group?.members) &&
        group.members.length >= 2 &&
        slots.size + group.members.length <= plan.rowCount,
      bad,
    );
    for (const row of group.members) put(row);
  }
  for (const item of plan.untouched) {
    check(item?.row, bad);
    put(item.row);
  }
  check(slots.size === plan.rowCount, bad);
  const rows = Array.from({ length: plan.rowCount }, (_, i) =>
    slots.get(i + 1)!,
  );
  const match: MatchingResult = { ...plan.header, rows };
  check(canonicalDigest(match) === plan.matchingDigest, bad);
  // Rebuild every key, member, ordinal, scope and exact total. This checks
  // consistency, NOT the authority/authenticity of an externally made plan.
  check(canonicalDigest(proposeDuplicates(match)) === digest, bad);
  return immutableCopy(match);
}
