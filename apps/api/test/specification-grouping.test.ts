import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  proposeDuplicates,
  ungroup,
  type DuplicatePlan,
} from '../src/specifications/specification-grouping.js';
import {
  proposeSpecificationMatches,
  specificationRowRef,
} from '../src/specifications/specification-matching.js';
import {
  canonicalDigest,
  EXTRACT_PARSER_VERSION,
  EXTRACT_VERSION,
  makeRowRef,
  MAX_CANDIDATES,
  type CatalogSnapshot,
  type MatchingResult,
  type MatchRow,
  type SourceCandidate,
  type SourceCell,
  type SourceCoordinate,
  type SourceExtraction,
  type SourceHierarchy,
  type RowIdentityEvidence,
  type SourceFormat,
} from '../src/specifications/specification-match-types.js';

const ident = {
  brandId: '11111111-1111-4111-8111-111111111111',
  manufacturerName: 'Fixture maker',
  originalPartNumber: '00-FX-7',
  modification: null,
};
const productId = '22222222-2222-4222-8222-222222222222';
const revisionId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const snapshot: CatalogSnapshot = {
  snapshotId: 'fixture-snapshot.1',
  records: [
    {
      productId,
      publishedRevisionId: revisionId,
      publicationState: 'PUBLISHED',
      activeBrand: true,
      rootIdentity: ident,
      revisionIdentity: ident,
      identityConfirmed: true,
      confirmationRef: 'fixture-catalog-confirmation',
    },
  ],
};
const empty = {
  name: null,
  sku: null,
  unit: null,
  quantity_decimal: null,
  notes: null,
};

type Entry = {
  section?: string;
  subsection?: string;
  scope?: number;
  qty?: string;
  rawQty?: string;
  qtyKind?: SourceCell['kind'];
  unit?: string;
  unitFact?: string | null;
  notes?: string;
  omitNotes?: boolean;
  noteKind?: SourceCell['kind'];
  sku?: string;
  unconfirmed?: boolean;
  warning?: string;
  parsedNotes?: string | null;
  parsedQty?: string | null;
  parsedUnit?: string | null;
};
type Options = {
  format?: SourceFormat;
  separator?: '.' | ',';
  confirmationPrefix?: string;
};
// These fixtures model the versioned M4.2 projection and call the real M4.3
// matching entry point. They are never uploaded, scanned or loaded from a DB.
function match(
  entries: readonly Entry[],
  {
    format = 'CSV',
    separator = '.',
    confirmationPrefix = 'fixture-row.',
  }: Options = {},
): MatchingResult {
  const candidates: SourceCandidate[] = [];
  const data = new Map<number, Entry>();
  const sheets: string[] = [];
  const sourceRecords: string[] = [];
  let lastScope = 0,
    nextRow = 1,
    hierarchy: readonly SourceHierarchy[] = [];
  const add = (
    kind: SourceCandidate['row_kind'],
    e: Entry,
    values: string[],
  ) => {
    const row = nextRow;
    const raw =
      format === 'CSV'
        ? values
            .map((v) =>
              /[;"\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v,
            )
            .join(';') + '\r\n'
        : values.join('|');
    const end =
      format === 'CSV' ? row + (raw.match(/\n/g)?.length ?? 1) - 1 : row;
    const coordinate: SourceCoordinate = {
      row_start: row,
      row_end: end,
      sheet: format === 'XLSX' ? 'Sheet-' + lastScope : null,
      page: format === 'PDF' ? lastScope : null,
    };
    const cells: SourceCell[] = values.map((value, i) => ({
      column: i + 1,
      value,
      coordinate:
        format === 'CSV'
          ? 'field:' + (i + 1)
          : format === 'XLSX'
            ? String.fromCharCode(65 + i) + row
            : 'P' + lastScope + ':L' + row + ':C' + (i + 1),
      kind:
        kind === 'DATA' && i === 1 && e.qtyKind
          ? e.qtyKind
          : kind === 'DATA' && i === 3 && e.noteKind
            ? e.noteKind
            : format === 'PDF' && !value
              ? 'EMPTY'
              : 'TEXT',
    }));
    if (kind === 'SECTION')
      hierarchy = [{ level: 'SECTION', label: e.section!, coordinate }];
    if (kind === 'SUBSECTION')
      hierarchy = [
        ...hierarchy.filter((h) => h.level === 'SECTION'),
        { level: 'SUBSECTION', label: e.subsection!, coordinate },
      ];
    const fields =
      kind === 'DATA'
        ? {
            name: null,
            sku: e.sku ?? ident.originalPartNumber,
            unit:
              e.parsedUnit === undefined
                ? (e.unit ?? 'pcs').trim() || null
                : e.parsedUnit,
            quantity_decimal:
              e.parsedQty === undefined ? (e.qty ?? '1') : e.parsedQty,
            notes:
              e.parsedNotes === undefined
                ? e.notes?.trim() || null
                : e.parsedNotes,
          }
        : empty;
    const ordinal = candidates.length + 1;
    candidates.push({
      ordinal,
      coordinate,
      row_kind: kind,
      hierarchy,
      original_text: format === 'XLSX' ? null : raw,
      original_cells: cells,
      parsed_fields: fields,
      mapping_confidence:
        kind === 'DATA'
          ? e.warning
            ? 'PARTIAL'
            : 'EXPLICIT_COLUMNS'
          : 'NOT_DATA',
      warnings: e.warning ? [e.warning] : [],
    });
    if (kind === 'DATA') data.set(ordinal, e);
    sourceRecords.push(raw);
    nextRow = end + 1;
  };
  for (const e of entries) {
    const scope = e.scope ?? 1;
    if (scope !== lastScope) {
      nextRow = 1;
      hierarchy = [];
      lastScope = scope;
      sheets.push('Sheet-' + scope);
      add('HEADER', {}, ['sku', 'qty', 'unit', 'notes']);
    }
    if (e.section) add('SECTION', e, ['Section: ' + e.section]);
    else if (e.subsection)
      add('SUBSECTION', e, ['Subsection: ' + e.subsection]);
    else {
      const fields = [
        e.sku ?? ident.originalPartNumber,
        e.rawQty ?? (e.qty ?? '1').replace('.', separator),
        e.unit ?? 'pcs',
      ];
      if (!e.omitNotes) fields.push(e.notes ?? '');
      add('DATA', e, fields);
    }
  }
  const bytes = Buffer.from(sourceRecords.join('') || 'empty-fixture');
  const original = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size_bytes: bytes.length,
    format,
  };
  const metadata = {
    contract_version: EXTRACT_VERSION,
    parser_version: EXTRACT_PARSER_VERSION,
    original,
    status: entries.some((e) => e.warning)
      ? 'NEEDS_MANUAL_REVIEW'
      : 'CANDIDATES_ONLY',
    warnings: [],
    csv_encoding: format === 'CSV' ? 'UTF-8' : null,
    csv_delimiter: format === 'CSV' ? ';' : null,
    decimal_separator: separator,
    sheet_names: format === 'XLSX' ? sheets : [],
    page_count: format === 'PDF' ? lastScope : null,
  } as const;
  const extraction: SourceExtraction = { ...metadata, candidates };
  const fixtureId = 'generated.duplicate-source';
  const evidence: RowIdentityEvidence[] = candidates.flatMap((candidate) => {
    const e = data.get(candidate.ordinal);
    if (!e || e.unconfirmed) return [];
    return [
      {
        row: specificationRowRef(fixtureId, extraction, candidate.ordinal),
        skuCellCoordinate: candidate.original_cells[0]!.coordinate,
        identity: ident,
        confirmed: true,
        modificationEvidence: 'CONFIRMED_NONE',
        confirmationRef: confirmationPrefix + candidate.ordinal,
        confirmedUnitLiteral:
          e.unitFact === undefined ? (e.unit ?? 'pcs') : e.unitFact,
      },
    ];
  });
  return proposeSpecificationMatches(fixtureId, extraction, snapshot, evidence);
}
function revise(
  m: MatchingResult,
  ordinal: number,
  patch: Partial<MatchRow>,
): MatchingResult {
  return {
    ...m,
    rows: m.rows.map((r) =>
      r.ref.ordinal === ordinal ? { ...r, ...patch } : r,
    ),
  };
}
const onlyData = (plan: DuplicatePlan) =>
  plan.untouched.filter((x) => x.row.candidate.row_kind === 'DATA');

describe('SPEC-03: reversible duplicate proposals only', () => {
  it('sums exact fractions beyond binary or default decimal precision, preserving two equal section names at different coordinates', () => {
    const m = match([
      { section: 'Panel' },
      { subsection: 'Relay' },
      {
        qty: '123456789012345678901234567890.00000000000000001',
        notes: 'keep',
      },
      { qty: '0.00000000000000009', notes: 'keep' },
      { section: 'Panel' },
      { subsection: 'Relay' },
      { qty: '2.5000', notes: 'keep' },
      { qty: '19', unconfirmed: true },
    ]);
    const p = proposeDuplicates(m);
    expect(p.status).toBe('PROPOSALS_ONLY');
    expect(p.header.rows).toEqual([]);
    expect(p.matchingDigest).toBe(canonicalDigest(m));
    expect(p.rowCount).toBe(m.rows.length);
    expect(p.groups).toHaveLength(1);
    const group = p.groups[0]!;
    expect(group.quantityDecimal).toBe(
      '123456789012345678901234567892.50000000000000010',
    );
    expect(group.rawUnit).toBe('pcs');
    expect(group.rawNotes).toBe('keep');
    expect(group.members.map((r) => r.ref.ordinal)).toEqual([4, 5, 8]);
    expect(
      group.contributions.map((c) => [
        c.memberOrdinals,
        c.quantityDecimal,
        c.section.hierarchy.map((h) => h.coordinate.row_start),
      ]),
    ).toEqual([
      [[4, 5], '123456789012345678901234567890.00000000000000010', [2, 3]],
      [[8], '2.5000', [6, 7]],
    ]);
    expect(onlyData(p).map((x) => x.reason)).toEqual(['NO_EXACT_CONFIRMATION']);
    expect(ungroup(p)).toEqual(m);
    expect(proposeDuplicates(m)).toEqual(p);
  });

  it.each(['XLSX', 'PDF'] as const)(
    'separates same coordinates/labels in distinct %s scopes and retains a single overall exact total',
    (format) => {
      const m = match(
        [
          { scope: 1, section: 'Cabinet' },
          { scope: 1, qty: '1.230' },
          { scope: 2, section: 'Cabinet' },
          { scope: 2, qty: '0.07' },
        ],
        { format },
      );
      const p = proposeDuplicates(m),
        group = p.groups[0]!;
      expect(group.quantityDecimal).toBe('1.300');
      expect(
        group.contributions.map(
          (c) => c.section.hierarchy[0]!.coordinate.row_start,
        ),
      ).toEqual([2, 2]);
      expect(
        group.contributions.map((c) => c.section.sheet ?? c.section.page),
      ).toEqual(format === 'XLSX' ? ['Sheet-1', 'Sheet-2'] : [1, 2]);
      expect(ungroup(p)).toEqual(m);
    },
  );

  it('preserves raw localized quantity and multiline note, distinguishes XML numeric from localized text', () => {
    const m = match(
      [
        { rawQty: '+001,250', qty: '1.250', notes: 'multi\nline' },
        { rawQty: ',75', qty: '0.75', notes: 'multi\nline' },
      ],
      { separator: ',' },
    );
    const p = proposeDuplicates(m);
    expect(p.groups[0]!.quantityDecimal).toBe('2.000');
    expect(p.groups[0]!.members[0]!.candidate.coordinate).toMatchObject({
      row_start: 2,
      row_end: 3,
    });
    expect(p.groups[0]!.members[0]!.candidate.original_text).toContain(
      '"multi\nline"',
    );
    expect(ungroup(p)).toEqual(m);
    const x = match(
      [
        { rawQty: '1.250', qty: '1.250', qtyKind: 'NUMBER' },
        { rawQty: '0.75', qty: '0.75', qtyKind: 'NUMBER' },
      ],
      { format: 'XLSX', separator: ',' },
    );
    expect(proposeDuplicates(x).groups[0]!.quantityDecimal).toBe('2.000');
  });

  it('groups only exactly identical explicitly confirmed unit literals and compatible RAW remarks; no aliases, guesses or note folding', () => {
    const m = match([
      { unit: 'm²', notes: 'use' },
      { unit: 'm²', notes: 'use' },
      { unit: 'm2', notes: 'use' },
      { unit: ' m² ', notes: 'use' },
      { unit: 'M²', notes: 'use' },
      { unit: 'm²', notes: ' use ' },
      { unit: 'm²', notes: 'urgent' },
      { unit: 'm²', notes: '' },
      { unit: 'm²', omitNotes: true },
      { unit: 'm²', unitFact: null, notes: 'use' },
      { unit: 'm²', unitFact: 'M²', notes: 'use' },
      { unit: 'other fixture unit', unitFact: null },
      { unit: '', unitFact: '' },
    ]);
    const p = proposeDuplicates(m);
    expect(p.groups.map((g) => g.members.map((r) => r.ref.ordinal))).toEqual([
      [2, 3],
    ]);
    expect(
      onlyData(p)
        .slice(-4)
        .map((x) => x.reason),
    ).toEqual(Array(4).fill('UNIT_UNCONFIRMED'));
    expect(
      p.untouched.filter((x) => x.reason === 'NO_COMPATIBLE_DUPLICATE'),
    ).toHaveLength(7);
    expect(ungroup(p)).toEqual(m);
  });

  it.each([
    'p\u0000cs',
    'p\u0085cs',
    'p\u200dcs',
    'p\u2028cs',
    '=p',
    'x'.repeat(161),
  ])('does not group malformed or oversized units %#', (unit) => {
    const entries = [{ unit }, { unit }].map((e) => ({
      ...e,
      unitFact: unit.length > 160 ? null : unit,
    }));
    const p = proposeDuplicates(match(entries));
    expect(p.groups).toHaveLength(0);
    expect(onlyData(p).map((x) => x.reason)).toEqual([
      'UNIT_UNCONFIRMED',
      'UNIT_UNCONFIRMED',
    ]);
  });

  it.each([
    { rawQty: '2', qty: '3' },
    { rawQty: '1.000', qty: '1.00' },
    { rawQty: '1e2', qty: '1e2' },
    { rawQty: '1e101', qty: '1' },
    { rawQty: '1', qty: '1e999999999' },
    { rawQty: '-1', qty: '-1' },
    { rawQty: '0', qty: '0' },
    { rawQty: '1', parsedQty: null },
    { rawQty: '1,000.00', qty: '1000.00' },
    { rawQty: '0.' + '0'.repeat(96) + '1', qty: '0.' + '0'.repeat(96) + '1' },
    { rawQty: '1', qty: '1', qtyKind: 'FORMULA' as const },
  ])(
    'does not sum invalid, unproven, nonpositive, unsupported or formula quantity %#',
    (e) => {
      const p = proposeDuplicates(match([e, e], { format: 'XLSX' }));
      expect(p.groups).toHaveLength(0);
      expect(onlyData(p).map((x) => x.reason)).toEqual([
        'QUANTITY_NOT_EXACT',
        'QUANTITY_NOT_EXACT',
      ]);
    },
  );

  it('without a trusted note projection, flags an uncertain field or warning rather than dropping it', () => {
    const p = proposeDuplicates(
      match(
        [
          { notes: 'keep', parsedNotes: null },
          { notes: '9', noteKind: 'NUMBER' },
          { notes: '=fixture', parsedNotes: null },
          { qty: '1', warning: 'EXTRACTION_WARNING' },
          { sku: '00-FX-8', unconfirmed: true },
        ],
        { format: 'XLSX' },
      ),
    );
    expect(p.groups).toHaveLength(0);
    expect(onlyData(p).map((x) => x.reason)).toEqual([
      'REMARKS_UNCERTAIN',
      'REMARKS_UNCERTAIN',
      'REMARKS_UNCERTAIN',
      'ROW_UNCERTAIN',
      'NO_EXACT_CONFIRMATION',
    ]);
  });

  it('verifies a bounded raw exponent without ever accepting an exponent in the parsed quantity or changing its precision', () => {
    const m = match(
      [
        { rawQty: '+1,230e+2', qty: '123.0' },
        { rawQty: '750E-2', qty: '7.50' },
      ],
      { separator: ',' },
    );
    const p = proposeDuplicates(m);
    expect(p.groups[0]!.quantityDecimal).toBe('130.50');
    expect(ungroup(p)).toEqual(m);
  });

  it('binds proposal identity to exact confirmation evidence and rejects inconsistent overall status', () => {
    const m = match([{}, {}]),
      id = proposeDuplicates(m).groups[0]!.id;
    const updated = match([{}, {}], {
      confirmationPrefix: 'fixture-reconfirmation.',
    });
    expect(proposeDuplicates(updated).groups[0]!.id).not.toBe(id);
    expect(() =>
      proposeDuplicates({ ...m, status: 'NEEDS_MANUAL_REVIEW' }),
    ).toThrow();
    expect(() =>
      proposeDuplicates({ ...m, warnings: ['MATCH_MANUAL_REVIEW'] }),
    ).toThrow();
  });

  it('sum overflow keeps the entire affected bucket untouched while independent proposals still work', () => {
    const huge = '9'.repeat(96);
    const m = match([
      { qty: huge },
      { qty: huge },
      { qty: '1', unit: 'kg' },
      { qty: '0.010', unit: 'kg' },
    ]);
    const p = proposeDuplicates(m);
    expect(p.groups.map((g) => [g.rawUnit, g.quantityDecimal])).toEqual([
      ['kg', '1.010'],
    ]);
    expect(onlyData(p).map((x) => x.reason)).toEqual([
      'TOTAL_LIMIT',
      'TOTAL_LIMIT',
    ]);
    expect(ungroup(p)).toEqual(m);
  });

  it('bounds row counts and returns isolated immutable snapshots for both directions', () => {
    const input = structuredClone(match([{}, {}]));
    const p = proposeDuplicates(input);
    expect(Object.isFrozen(input)).toBe(false);
    expect(
      Object.isFrozen(p.groups[0]!.members[0]!.candidate.original_cells),
    ).toBe(true);
    expect(p.groups[0]!.members[0]!).not.toBe(input.rows[1]);
    const rebuilt = ungroup(p);
    expect(rebuilt).toEqual(input);
    expect(Object.isFrozen(rebuilt.rows[0])).toBe(true);
    expect(rebuilt.rows[1]).not.toBe(p.groups[0]!.members[0]);
    expect(() =>
      proposeDuplicates({
        ...input,
        rows: Array.from({ length: MAX_CANDIDATES + 1 }, () => input.rows[1]!),
      }),
    ).toThrow();
    expect(() => ungroup({ ...p, rowCount: MAX_CANDIDATES + 1 })).toThrow();
    expect(ungroup(proposeDuplicates(match([]))).rows).toEqual([]);
  });

  it('will not accept duplicate/conflicting provenance, even if a candidate digest was recomputed', () => {
    const m = match([{}, {}]);
    const [first, second, third] = m.rows as [MatchRow, MatchRow, MatchRow];
    const dup = { ...third.candidate, coordinate: second.candidate.coordinate };
    const damaged = [
      { ...m, sourceDigest: 'f'.repeat(64) },
      { ...m, rows: [first, third, second] },
      revise(m, 3, { ref: { ...third.ref, sourceDigest: 'd'.repeat(64) } }),
      revise(m, 3, { ref: { ...third.ref, candidateDigest: 'a'.repeat(64) } }),
      revise(m, 3, { candidate: dup, ref: makeRowRef(m.sourceDigest, dup) }),
      revise(m, 3, { unitCellCoordinate: third.quantityCellCoordinate }),
      revise(m, 3, { notesCellCoordinate: null }),
      revise(m, 3, { status: 'NOT_DATA' }),
      revise(m, 3, { catalog: { ...third.catalog!, productId: otherId } }),
      revise(m, 3, { catalog: { ...third.catalog!, revisionId: otherId } }),
      revise(m, 3, {
        catalog: {
          ...third.catalog!,
          identity: { ...third.catalog!.identity, modification: 'other' },
        },
      }),
    ];
    for (const invalid of damaged)
      expect(() => proposeDuplicates(invalid)).toThrow();
  });

  it('rejects a uniform replacement of all exact catalog occurrences and row confirmations, even with no row-to-row conflict', () => {
    const m = match([{}, {}]);
    for (const change of [
      (r: MatchRow) => ({
        ...r,
        catalog: { ...r.catalog!, productId: otherId },
      }),
      (r: MatchRow) => ({
        ...r,
        catalog: { ...r.catalog!, revisionId: otherId },
      }),
      (r: MatchRow) => ({
        ...r,
        catalog: {
          ...r.catalog!,
          identity: { ...r.catalog!.identity, brandId: otherId },
        },
      }),
      (r: MatchRow) => ({
        ...r,
        catalog: {
          ...r.catalog!,
          identity: { ...r.catalog!.identity, manufacturerName: 'Other maker' },
        },
      }),
      (r: MatchRow) => ({
        ...r,
        catalog: { ...r.catalog!, confirmationRef: 'other-approval' },
      }),
      (r: MatchRow) => ({ ...r, rowConfirmationRef: 'other-row-confirmation' }),
      (r: MatchRow) => ({
        ...r,
        catalog: { ...r.catalog!, productId: [productId] as unknown as string },
      }),
    ]) {
      const changed = {
        ...m,
        rows: m.rows.map((r) =>
          r.status === 'EXACT_CONFIRMED' ? change(r) : r,
        ),
      };
      expect(() => proposeDuplicates(changed)).toThrow();
    }
    const p = proposeDuplicates(m);
    expect(p.header.snapshot).toEqual(m.snapshot);
    expect(p.header.evidence).toEqual(m.evidence);
    expect(ungroup(p)).toEqual(m);
  });

  it('requires the complete source inventory even when the last DATA row and its corresponding evidence were both removed', () => {
    const m = match([{}, {}, {}]);
    const chopped = {
      ...m,
      rows: m.rows.slice(0, -1),
      evidence: m.evidence.slice(0, -1),
    };
    expect(() => proposeDuplicates(chopped)).toThrow();
    expect(() =>
      proposeDuplicates({
        ...chopped,
        source: { ...m.source, candidateCount: chopped.rows.length },
      }),
    ).toThrow();
    expect(() =>
      proposeDuplicates({
        ...m,
        source: { ...m.source, candidateInventoryDigest: 'a'.repeat(64) },
      }),
    ).toThrow();
    const p = proposeDuplicates(m),
      group = p.groups[0]!;
    expect(() =>
      ungroup({
        ...p,
        rowCount: chopped.rows.length,
        matchingDigest: canonicalDigest(chopped),
        header: { ...p.header, evidence: chopped.evidence },
        groups: [{ ...group, members: group.members.slice(0, -1) }],
      }),
    ).toThrow();
  });

  it.each(['CSV', 'PDF'] as const)(
    'does not interpret a numeric OOXML lexical cell as a %s numeric field',
    (format) => {
      expect(() =>
        proposeDuplicates(
          match(
            [
              { rawQty: '1.5', qty: '1.5', qtyKind: 'NUMBER' },
              { rawQty: '1.5', qty: '1.5', qtyKind: 'NUMBER' },
            ],
            { format, separator: ',' },
          ),
        ),
      ).toThrow('SOURCE_LEXICAL_MISMATCH');
    },
  );

  it('ungroup rejects changed member placement, reasons, totals, section assignments, snapshot metadata, and original inventory', () => {
    const p = proposeDuplicates(
      match([
        { section: 'A' },
        {},
        { section: 'B' },
        {},
        { unconfirmed: true },
      ]),
    );
    const g = p.groups[0]!,
      [a, b] = g.members as [MatchRow, MatchRow];
    const variants: DuplicatePlan[] = [
      { ...p, matchingDigest: '0'.repeat(64) },
      { ...p, rowCount: p.rowCount - 1 },
      { ...p, header: { ...p.header, snapshotDigest: 'a'.repeat(64) } },
      { ...p, groups: [{ ...g, id: 'a'.repeat(64) }] },
      { ...p, groups: [{ ...g, quantityDecimal: '2.00' }] },
      { ...p, groups: [{ ...g, rawUnit: 'kg' }] },
      { ...p, groups: [{ ...g, rawNotes: 'replaced' }] },
      { ...p, groups: [{ ...g, members: [b, a] }] },
      { ...p, groups: [{ ...g, members: [a, a] }] },
      {
        ...p,
        groups: [{ ...g, members: [{ ...a, candidate: b.candidate }, b] }],
      },
      {
        ...p,
        groups: [{ ...g, contributions: [...g.contributions].reverse() }],
      },
      {
        ...p,
        groups: [
          {
            ...g,
            contributions: g.contributions.map((c) => ({
              ...c,
              quantityDecimal: '999',
            })),
          },
        ],
      },
      {
        ...p,
        untouched: p.untouched.map((x) => ({
          ...x,
          reason: 'NOT_DATA' as const,
        })),
      },
      { ...p, untouched: p.untouched.slice(1) },
      { ...p, groups: [] },
    ];
    for (const invalid of variants) expect(() => ungroup(invalid)).toThrow();
  });
});
