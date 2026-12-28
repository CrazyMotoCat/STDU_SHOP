import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  proposeSpecificationMatches,
  specificationRowRef,
  specificationRowRefs,
  validateGroupingSource,
} from '../src/specifications/specification-matching.js';
import {
  proposeDuplicates,
  ungroup,
} from '../src/specifications/specification-grouping.js';
import type {
  CatalogRecord,
  CatalogSnapshot,
  OfferedIdentity,
  RowIdentityEvidence,
  SourceCandidate,
  SourceExtraction,
} from '../src/specifications/specification-match-types.js';

// Fixed generated fixture only; Python counterpart verifies exact projection.
function sample(): SourceExtraction {
  return JSON.parse(
    readFileSync(
      new URL('./fixtures/r1-012-synthetic-extraction.json', import.meta.url),
      'utf8',
    ),
  ) as SourceExtraction;
}
type Mutable<T> = T extends readonly (infer U)[]
  ? Mutable<U>[]
  : T extends object
    ? { -readonly [P in keyof T]: Mutable<T[P]> }
    : T;
function mutable<T>(value: T): Mutable<T> {
  return structuredClone(value) as Mutable<T>;
}
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const baseIdentity: OfferedIdentity = {
  brandId: id(1),
  manufacturerName: 'Maker',
  originalPartNumber: '00017',
  modification: null,
};
function record(
  n = 10,
  identity: OfferedIdentity = baseIdentity,
): CatalogRecord {
  return {
    productId: id(n),
    publishedRevisionId: id(n + 100),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: { ...identity },
    identityConfirmed: true,
    confirmationRef: `fixture-catalog-${n}`,
  };
}
function snapshot(
  records: readonly CatalogRecord[] = [record()],
): CatalogSnapshot {
  return { snapshotId: 'fixture-catalog', records };
}
function proof(
  source: SourceExtraction,
  ordinal: number,
  patch: Partial<RowIdentityEvidence> = {},
): RowIdentityEvidence {
  return {
    row: specificationRowRef('fixture-run', source, ordinal),
    skuCellCoordinate: 'field:2',
    identity: baseIdentity,
    modificationEvidence: 'CONFIRMED_NONE',
    confirmedUnitLiteral: 'pcs',
    confirmed: true,
    confirmationRef: `fixture-source-${ordinal}`,
    ...patch,
  };
}
const csvEscape = (value: string) =>
  /[,"\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
function csvSource(
  sku: string,
  parsed: string | null = sku.trim(),
): SourceExtraction {
  const fields: SourceCandidate['parsed_fields'] = {
    name: 'Relay',
    sku: parsed,
    unit: 'pcs',
    quantity_decimal: '0.125',
    notes: null,
  };
  const header = ['name', 'sku', 'unit', 'quantity'];
  const values = ['Relay', sku, 'pcs', '0.125'];
  const row = (
    ordinal: number,
    values: readonly string[],
    kind: 'HEADER' | 'DATA',
  ): SourceCandidate => ({
    ordinal,
    coordinate: {
      row_start: ordinal,
      row_end: ordinal,
      sheet: null,
      page: null,
    },
    row_kind: kind,
    hierarchy: [],
    original_text: values.map(csvEscape).join(',') + '\r\n',
    original_cells: values.map((value, i) => ({
      column: i + 1,
      coordinate: `field:${i + 1}`,
      value,
      kind: 'TEXT',
    })),
    parsed_fields:
      kind === 'DATA'
        ? fields
        : {
            name: null,
            sku: null,
            unit: null,
            quantity_decimal: null,
            notes: null,
          },
    mapping_confidence: kind === 'DATA' ? 'EXPLICIT_COLUMNS' : 'NOT_DATA',
    warnings: [],
  });
  const candidates = [row(1, header, 'HEADER'), row(2, values, 'DATA')];
  const bytes = Buffer.from(
    candidates.map((candidate) => candidate.original_text).join(''),
  );
  return {
    contract_version: 'R1-011-synthetic-candidates-draft.1',
    parser_version: 'specification-extraction/0.1.0',
    original: {
      format: 'CSV',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size_bytes: bytes.length,
    },
    status: 'CANDIDATES_ONLY',
    candidates,
    warnings: [],
    csv_encoding: 'UTF-8',
    csv_delimiter: ',',
    decimal_separator: '.',
    sheet_names: [],
    page_count: null,
  };
}
function match(
  source: SourceExtraction,
  records: readonly CatalogRecord[],
  evidence: readonly RowIdentityEvidence[],
) {
  return proposeSpecificationMatches(
    'fixture-run',
    source,
    snapshot(records),
    evidence,
  );
}

describe('R1-012 synthetic exact match projection', () => {
  it('uses the actual M4.2 generated lexical fixture, keeps every row and reversible proposal', () => {
    const source = sample();
    const before = structuredClone(source);
    const refs = specificationRowRefs('fixture-run', source);
    const evidence = [3, 4, 6].map((ordinal) => ({
      ...proof(source, ordinal),
      row: refs[ordinal - 1]!,
    }));
    const other = record(11, { ...baseIdentity, brandId: id(2) });
    const variant = record(12, { ...baseIdentity, modification: 'V2' });
    const result = match(source, [other, variant, record()], evidence);
    expect(result.rows.map((row) => row.candidate)).toEqual(source.candidates);
    expect(
      result.rows
        .filter((row) => row.status === 'EXACT_CONFIRMED')
        .map((row) => row.catalog?.productId),
    ).toEqual([id(10), id(10), id(10)]);
    expect(result.rows.at(-1)?.reason).toBe('IDENTITY_CONTEXT_MISSING');
    expect(result.source.candidateCount).toBe(source.candidates.length);
    const plan = proposeDuplicates(result);
    expect(plan.groups).toHaveLength(1);
    expect(ungroup(plan)).toEqual(result);
    expect(source).toEqual(before);
    expect(Object.isFrozen(result.rows[2]?.candidate.original_cells)).toBe(
      true,
    );
    expect(result.rows[2]?.candidate).not.toBe(source.candidates[2]);
    expect(
      match(source, [record(), variant, other], [...evidence].reverse()),
    ).toEqual(result);
  });
  it('does not infer brand/manufacturer/modification from source names or SKU alone', () => {
    const source = sample();
    const result = match(
      source,
      [record(), record(11, { ...baseIdentity, brandId: id(2) })],
      [],
    );
    expect(result.rows.filter((row) => row.catalog !== null)).toHaveLength(0);
    expect(result.rows[2]?.reason).toBe('IDENTITY_CONTEXT_MISSING');
  });
  it.each([
    [{ brandId: null }, 'IDENTITY_CONTEXT_INCOMPLETE'],
    [{ manufacturerName: null }, 'IDENTITY_CONTEXT_INCOMPLETE'],
    [{ brandId: id(9) }, 'NO_EXACT_CONFIRMED_IDENTITY'],
    [{ manufacturerName: 'Different' }, 'NO_EXACT_CONFIRMED_IDENTITY'],
    [{ manufacturerName: 'maker' }, 'NO_EXACT_CONFIRMED_IDENTITY'],
    [{ originalPartNumber: '0017' }, 'SKU_IDENTITY_MISMATCH'],
  ] as const)(
    'manual review for incomplete or different identity %j',
    (patch, reason) => {
      const source = sample();
      const result = match(
        source,
        [record()],
        [proof(source, 3, { identity: { ...baseIdentity, ...patch } })],
      );
      expect(result.rows[2]?.reason).toBe(reason);
      expect(result.rows[2]?.catalog).toBeNull();
    },
  );
  it.each([
    [{ confirmed: false }, 'IDENTITY_CONTEXT_UNCONFIRMED'],
    [{ confirmationRef: null }, 'IDENTITY_CONTEXT_UNCONFIRMED'],
    [{ modificationEvidence: 'UNKNOWN' }, 'MODIFICATION_NOT_CONFIRMED'],
    [{ modificationEvidence: 'SPECIFIED' }, 'MODIFICATION_NOT_CONFIRMED'],
    [
      { identity: { ...baseIdentity, modification: 'V2' } },
      'MODIFICATION_NOT_CONFIRMED',
    ],
    [{ skuCellCoordinate: 'field:5' }, 'SKU_CELL_EVIDENCE_MISMATCH'],
  ] as const)('does not guess confirmation/column %j', (patch, reason) => {
    const source = sample();
    const result = match(source, [record()], [proof(source, 3, patch)]);
    expect(result.rows[2]?.reason).toBe(reason);
  });
  it('uses explicit modification instead of missing/no modification', () => {
    const source = sample();
    const modified = { ...baseIdentity, modification: 'V2' };
    const result = match(
      source,
      [record(), record(11, modified)],
      [
        proof(source, 3, {
          identity: modified,
          modificationEvidence: 'SPECIFIED',
        }),
      ],
    );
    expect(result.rows[2]?.catalog?.productId).toBe(id(11));
  });
  it('accepts NFC canonical equivalence and outer ASCII spaces on source proof only', () => {
    const source = csvSource('  Cafe\u0301-01  ');
    const identity = { ...baseIdentity, originalPartNumber: 'Café-01' };
    const result = match(
      source,
      [record(10, identity)],
      [
        proof(source, 2, {
          identity: {
            ...identity,
            manufacturerName: ' Maker ',
            originalPartNumber: ' Cafe\u0301-01 ',
          },
        }),
      ],
    );
    expect(result.rows[1]?.status).toBe('EXACT_CONFIRMED');
    expect(result.rows[1]?.candidate.original_cells[1]?.value).toBe(
      '  Cafe\u0301-01  ',
    );
  });
  it.each([
    'a1',
    'A01',
    'Ａ1',
    'А1',
    'A–1',
    'A 1',
    'A\u00a01',
    'A1\u00a0',
    '\tA1',
    'A1\t',
    'A-1',
    'A.1',
  ])('never folds distinct spelling/confusable/whitespace %j', (sku) => {
    const source = csvSource(sku);
    const identity = { ...baseIdentity, originalPartNumber: 'A1' };
    const result = match(
      source,
      [record(10, identity)],
      [proof(source, 2, { identity })],
    );
    expect(result.rows[1]?.catalog).toBeNull();
  });
  it('forged formula-like raw SKU cannot be confirmed', () => {
    const source = csvSource('=A1');
    const identity = { ...baseIdentity, originalPartNumber: '=A1' };
    expect(
      match(source, [record(10, identity)], [proof(source, 2, { identity })])
        .rows[1]?.reason,
    ).toBe('SOURCE_SKU_UNCERTAIN');
  });
  it('unit is independently confirmed exactly, unknown/mismatch never becomes duplicate fact', () => {
    const source = sample();
    for (const literal of [null, 'PCS', 'pcs ', 'unknown']) {
      const result = match(
        source,
        [record()],
        [proof(source, 3, { confirmedUnitLiteral: literal })],
      );
      expect(result.rows[2]?.status).toBe('EXACT_CONFIRMED');
      expect(result.rows[2]?.confirmedUnitLiteral).toBeNull();
    }
  });
  it('rejects dropping trailing row even if metadata and retained row unchanged', () => {
    const source = sample();
    const evidence = proof(source, 3);
    const truncated = { ...source, candidates: source.candidates.slice(0, -1) };
    expect(() => match(truncated, [record()], [evidence])).toThrow(
      'EVIDENCE_SOURCE_MISMATCH',
    );
    const altered = mutable(source);
    altered.candidates.at(-1)!.parsed_fields.notes = 'other';
    expect(() => match(altered, [record()], [evidence])).toThrow(
      'EVIDENCE_SOURCE_MISMATCH',
    );
  });
  it('rejects duplicate source ordinal or row-bound confirmation', () => {
    const source = sample();
    const evidence = proof(source, 3);
    expect(() => match(source, [record()], [evidence, evidence])).toThrow(
      'EVIDENCE_CONFLICT',
    );
    const malformed = mutable(source);
    malformed.candidates[3]!.ordinal = 3;
    expect(() => match(malformed, [record()], [])).toThrow(
      'SOURCE_ORDINAL_CONFLICT',
    );
    expect(() =>
      proposeSpecificationMatches('different-fixture', source, snapshot(), [
        evidence,
      ]),
    ).toThrow('EVIDENCE_SOURCE_MISMATCH');
  });
  it('rejects forged cells contradicting CSV lexical source and physical row span', () => {
    const source = mutable(csvSource('A1'));
    source.candidates[1]!.original_cells[1]!.value = 'B2';
    source.candidates[1]!.parsed_fields.sku = 'B2';
    expect(() => specificationRowRef('fixture-run', source, 2)).toThrow(
      'SOURCE_LEXICAL_MISMATCH',
    );
    const span = mutable(sample());
    span.candidates[2]!.coordinate.row_end = 3;
    expect(() => match(span, [record()], [])).toThrow(
      'SOURCE_LEXICAL_MISMATCH',
    );
  });
  it('rejects forged PDF cells inconsistent with extracted logical line and kinds', () => {
    const source = mutable(csvSource('A1'));
    source.original.format = 'PDF';
    source.csv_encoding = null;
    source.csv_delimiter = null;
    source.page_count = 1;
    for (const row of source.candidates) {
      row.coordinate.page = 1;
      row.original_text = row.original_cells
        .map((cell) => cell.value)
        .join('|');
      for (const cell of row.original_cells)
        cell.coordinate = `P1:L${row.ordinal}:C${cell.column}`;
    }
    expect(
      match(
        source,
        [record(10, { ...baseIdentity, originalPartNumber: 'A1' })],
        [],
      ).rows,
    ).toHaveLength(2);
    source.candidates[1]!.original_cells[1]!.value = 'B2';
    source.candidates[1]!.parsed_fields.sku = 'B2';
    expect(() => match(source, [record()], [])).toThrow(
      'SOURCE_LEXICAL_MISMATCH',
    );
  });
  it('rejects forged header classification, section hierarchy or source-cell coordinate', () => {
    const source = mutable(sample());
    source.candidates[0]!.row_kind = 'DATA';
    expect(() => match(source, [record()], [])).toThrow(
      'SOURCE_ROW_CLASSIFICATION_MISMATCH',
    );
    const hierarchy = mutable(sample());
    hierarchy.candidates[2]!.hierarchy[0]!.label = 'Wrong';
    expect(() => match(hierarchy, [record()], [])).toThrow(
      'SOURCE_HIERARCHY_MISMATCH',
    );
    const cell = mutable(sample());
    cell.candidates[2]!.original_cells[1]!.coordinate = 'field:5';
    expect(() => match(cell, [record()], [])).toThrow(
      'SOURCE_CELL_COORDINATE_MISMATCH',
    );
  });
  it('rejects conflicting snapshot, current revision mismatch and noncanonical stored identity', () => {
    const source = sample();
    const valid = record();
    expect(() => match(source, [valid, record(11)], [])).toThrow(
      'CATALOG_IDENTITY_CONFLICT',
    );
    const incompatible = {
      ...valid,
      revisionIdentity: { ...baseIdentity, manufacturerName: 'Makers' },
    };
    expect(() => match(source, [incompatible], [])).toThrow(
      'CATALOG_REVISION_IDENTITY_CONFLICT',
    );
    const noncanonical = {
      ...valid,
      rootIdentity: { ...baseIdentity, originalPartNumber: ' 00017 ' },
    };
    expect(() => match(source, [noncanonical], [])).toThrow(
      'NON_CANONICAL_CATALOG_IDENTITY',
    );
    const noncanonicalRevision = {
      ...valid,
      revisionIdentity: { ...baseIdentity, originalPartNumber: ' 00017 ' },
    };
    expect(() => match(source, [noncanonicalRevision], [])).toThrow(
      'CATALOG_REVISION_IDENTITY_CONFLICT',
    );
    const incomplete = {
      ...valid,
      rootIdentity: { ...baseIdentity, brandId: null },
    };
    expect(() => match(source, [incomplete], [])).toThrow(
      'INCOMPLETE_CATALOG_IDENTITY',
    );
  });
  it.each([
    { activeBrand: false },
    { identityConfirmed: false, confirmationRef: null },
  ] as const)(
    'no proposal for unavailable/unconfirmed catalog identity %j',
    (patch) => {
      const source = sample();
      const result = match(
        source,
        [{ ...record(), ...patch }],
        [proof(source, 3)],
      );
      expect(result.rows[2]?.reason).toBe('CATALOG_IDENTITY_UNAVAILABLE');
    },
  );
  it('archived or unpublished tuple is never a staged match', () => {
    const source = sample();
    const result = match(
      source,
      [
        {
          ...record(),
          publicationState: 'ARCHIVED',
          publishedRevisionId: null,
          revisionIdentity: null,
        },
      ],
      [proof(source, 3)],
    );
    expect(result.rows[2]?.catalog).toBeNull();
  });
  it('replays complete exact snapshot and evidence before grouping; tamper fails closed', () => {
    const source = sample();
    const result = match(source, [record()], [proof(source, 3)]);
    const altered = mutable(result);
    altered.rows[2]!.catalog!.productId = id(90);
    expect(() => validateGroupingSource(altered)).toThrow(
      'GROUP_MATCH_PROJECTION_MISMATCH',
    );
    expect(() => proposeDuplicates(altered)).toThrow();
  });
});
