import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  LineChange,
  TechnicalLine,
} from '../src/specifications/engineering-line-types.js';
import {
  applyTechnicalChanges,
  initializeTechnicalLines,
} from '../src/specifications/engineering-technical-lines.js';
import { proposeDuplicates } from '../src/specifications/specification-grouping.js';
import {
  proposeSpecificationMatches,
  specificationRowRefs,
} from '../src/specifications/specification-matching.js';
import type {
  CatalogRecord,
  RowIdentityEvidence,
  SourceExtraction,
} from '../src/specifications/specification-match-types.js';

const sample = JSON.parse(
  readFileSync(
    new URL('./fixtures/r1-012-synthetic-extraction.json', import.meta.url),
    'utf8',
  ),
) as SourceExtraction;
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function product(
  n: number,
  sku: string,
  patch: Partial<CatalogRecord> = {},
): CatalogRecord {
  const identity = {
    brandId: id(1),
    manufacturerName: 'Synthetic maker',
    originalPartNumber: sku,
    modification: null,
  };
  return {
    productId: id(n),
    publishedRevisionId: id(n + 100),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: { ...identity },
    identityConfirmed: true,
    confirmationRef: `synthetic-product-${n}`,
    ...patch,
  };
}
const records = [
  product(10, '00017'),
  product(11, 'ENGINEER-CHOICE'),
  product(12, 'INACTIVE', { activeBrand: false }),
  product(13, 'DRAFT', {
    publicationState: 'DRAFT',
    publishedRevisionId: null,
    revisionIdentity: null,
  }),
  product(14, 'UNCONFIRMED', {
    identityConfirmed: false,
    confirmationRef: null,
  }),
  product(15, 'ARCHIVED', {
    publicationState: 'ARCHIVED',
    publishedRevisionId: null,
    revisionIdentity: null,
  }),
];
function framed(
  source: SourceExtraction = sample,
  proofOrdinals = [3, 4, 6],
  unitLiteral: string | null = 'pcs',
) {
  const refs = specificationRowRefs('fixture-source', source);
  const proof: RowIdentityEvidence[] = proofOrdinals.map((n) => ({
    row: refs[n - 1]!,
    skuCellCoordinate: 'field:2',
    identity: records[0]!.rootIdentity,
    modificationEvidence: 'CONFIRMED_NONE',
    confirmedUnitLiteral: unitLiteral,
    confirmed: true,
    confirmationRef: `fixture-${n}`,
  }));
  const matching = proposeSpecificationMatches(
    'fixture-source',
    source,
    { snapshotId: 'fixture-snapshot', records },
    proof,
  );
  const plan = proposeDuplicates(matching);
  return { plan, ...initializeTechnicalLines(plan) };
}
const base = framed();
const ctx = {
  actorId: 'engineer-01',
  responsibleEngineerId: 'engineer-01',
  atMs: 100,
};
const unknown = base.lines[3]!,
  exact = base.lines[0]!;
function edit(
  line: TechnicalLine,
  patch: Partial<LineChange> = {},
): LineChange {
  return {
    row: line.row,
    kind: 'TECHNICAL_EDIT',
    selectedProductId: line.catalog?.productId ?? null,
    selectedRevisionId: line.catalog?.revisionId ?? null,
    quantityDecimal: line.quantityDecimal,
    unitLiteral: line.unitLiteral,
    technicalNote: line.technicalNote,
    reason: 'Synthetic engineer verified this drawing.',
    manualRef: 'fixture-review-01',
    ...patch,
  };
}
const identify = edit(unknown, {
  kind: 'MANUAL_IDENTIFICATION',
  selectedProductId: id(10),
  selectedRevisionId: id(110),
  quantityDecimal: '1.00',
  unitLiteral: 'pcs',
});
const substitute = edit(exact, {
  kind: 'MANUAL_SUBSTITUTION',
  selectedProductId: id(11),
  selectedRevisionId: id(111),
});
const apply = (
  changes: readonly LineChange[],
  current = base.lines,
  context = ctx,
) => applyTechnicalChanges(current, changes, base.matching, context);

describe('R1-013 synthetic technical lines', () => {
  it('replays the actual generated source; only DATA/UNCLASSIFIED rows, original amounts, exact group lineage; no aggregate/approval', () => {
    expect(base.lines.map((l) => l.row.ordinal)).toEqual([3, 4, 6, 7]);
    expect(base.lines.map((l) => l.quantityDecimal)).toEqual([
      '0.125',
      '1.250',
      '2.0',
      null,
    ]);
    expect(base.lines.slice(0, 3).map((l) => l.originGroupId)).toEqual(
      Array(3).fill(base.plan.groups[0]!.id),
    );
    expect(base.lines.slice(0, 3).map((l) => l.unitLiteral)).toEqual([
      'pcs',
      'pcs',
      'pcs',
    ]);
    expect(
      base.lines
        .slice(0, 3)
        .every(
          (l) =>
            l.resolution === 'EXACT_STAGE_PROPOSAL' &&
            !l.unresolved.length &&
            !l.lastManualChange,
        ),
    ).toBe(true);
    expect(unknown).toMatchObject({
      resolution: 'UNRESOLVED',
      catalog: null,
      originGroupId: null,
      quantityDecimal: null,
      unitLiteral: null,
      technicalNote: null,
      unresolved: [
        'IDENTITY_UNRESOLVED',
        'QUANTITY_UNRESOLVED',
        'UNIT_UNCONFIRMED',
      ],
    });
    expect(base.matching.rows.map((r) => r.candidate)).toEqual(
      sample.candidates,
    );
    expect(base.matching.rows[2]!.candidate.original_text).toContain(
      '"Relay\r\ncontrol"',
    );
    expect(base.matching.rows[2]!.ref).toEqual(exact.row);
    expect(Object.isFrozen(base.lines)).toBe(true);
    expect(Object.isFrozen(exact.row.coordinate)).toBe(true);
  });
  it('adopts an eligible singleton, never unconfirmed quantities or units; raw row remains in the source', () => {
    const singleton = framed(sample, [3]);
    expect(singleton.plan.groups).toHaveLength(0);
    expect(singleton.lines[0]).toMatchObject({
      quantityDecimal: '0.125',
      unitLiteral: 'pcs',
      originGroupId: null,
    });
    const uncertain = framed(sample, [3], null);
    expect(uncertain.lines[0]).toMatchObject({
      resolution: 'EXACT_STAGE_PROPOSAL',
      quantityDecimal: null,
      unitLiteral: null,
      unresolved: ['QUANTITY_UNRESOLVED', 'UNIT_UNCONFIRMED'],
    });
    expect(
      uncertain.matching.rows[2]!.candidate.parsed_fields.quantity_decimal,
    ).toBe('0.125');
    const fixed = applyTechnicalChanges(
      uncertain.lines,
      [
        edit(uncertain.lines[0]!, {
          quantityDecimal: '0.125',
          unitLiteral: 'pcs',
        }),
      ],
      uncertain.matching,
      ctx,
    );
    expect(fixed[0]?.unresolved).toEqual([]);
  });
  it('keeps global partial-source warnings and unclassified prose; a manual row change cannot clear global warnings', () => {
    const raw = 'Unmapped synthetic line\r\n';
    const src: SourceExtraction = {
      ...sample,
      status: 'NEEDS_MANUAL_REVIEW',
      original: {
        format: 'CSV',
        size_bytes: Buffer.byteLength(raw),
        sha256: createHash('sha256').update(raw).digest('hex'),
      },
      warnings: [
        'NO_MAPPED_DATA_ROWS',
        'ROW_WARNINGS_PRESENT',
        'UNREADABLE_SOURCE_PART',
      ],
      candidates: [
        {
          ...sample.candidates[0]!,
          row_kind: 'UNCLASSIFIED',
          mapping_confidence: 'UNMAPPED',
          original_text: raw,
          original_cells: [
            {
              column: 1,
              coordinate: 'field:1',
              kind: 'TEXT',
              value: 'Unmapped synthetic line',
            },
          ],
          warnings: ['ROW_UNMAPPED'],
        },
      ],
    };
    const f = framed(src, []);
    expect(f.lines).toHaveLength(1);
    expect(f.lines[0]?.catalog).toBeNull();
    expect(f.blockingSourceWarnings).toEqual(['UNREADABLE_SOURCE_PART']);
    const line = f.lines[0]!;
    const changed = applyTechnicalChanges(
      f.lines,
      [{ ...identify, row: line.row }],
      f.matching,
      ctx,
    );
    expect(changed[0]?.unresolved).toEqual([]);
    expect(f.blockingSourceWarnings).toEqual(['UNREADABLE_SOURCE_PART']);
    expect(f.matching.rows[0]?.candidate.original_text).toBe(raw);
  });
  it('uses only explicit manual identification and substitution and keeps exact previous target, reason, actor, time, source and group refs', () => {
    const before = structuredClone(base);
    const changed = apply([identify, substitute]);
    expect(changed[0]).toMatchObject({
      row: exact.row,
      originGroupId: exact.originGroupId,
      resolution: 'MANUAL_SUBSTITUTION',
      catalog: {
        productId: id(11),
        revisionId: id(111),
        identity: { originalPartNumber: 'ENGINEER-CHOICE' },
      },
      lastManualChange: {
        kind: 'MANUAL_SUBSTITUTION',
        actorId: ctx.actorId,
        atMs: 100,
        priorCatalog: exact.catalog,
        reason: substitute.reason,
        manualRef: substitute.manualRef,
      },
    });
    expect(changed[3]).toMatchObject({
      row: unknown.row,
      resolution: 'MANUAL_IDENTIFICATION',
      catalog: { productId: id(10) },
      quantityDecimal: '1.00',
      unitLiteral: 'pcs',
      unresolved: [],
      lastManualChange: { priorCatalog: null },
    });
    expect(changed.map((l) => l.row)).toEqual(base.lines.map((l) => l.row));
    expect(changed[1]).toEqual(base.lines[1]);
    expect(changed[0]?.row).not.toBe(exact.row);
    expect(
      Object.isFrozen(changed[0]?.lastManualChange?.priorCatalog?.identity),
    ).toBe(true);
    expect(base).toEqual(before);
    const next = apply(
      [
        edit(changed[3]!, {
          kind: 'MARK_UNRESOLVED',
          selectedProductId: null,
          selectedRevisionId: null,
        }),
      ],
      changed,
      { ...ctx, atMs: 101 },
    );
    expect(next[3]).toMatchObject({
      catalog: null,
      resolution: 'UNRESOLVED',
      unresolved: ['IDENTITY_UNRESOLVED'],
      lastManualChange: {
        kind: 'MARK_UNRESOLVED',
        priorCatalog: changed[3]!.catalog,
      },
    });
    expect(changed[3]?.catalog).not.toBeNull();
  });
  it('permits a deliberate justified substitute for an unresolved original without inventing a prior target', () => {
    const result = apply([
      {
        ...identify,
        kind: 'MANUAL_SUBSTITUTION',
        selectedProductId: id(11),
        selectedRevisionId: id(111),
      },
    ]);
    expect(result[3]).toMatchObject({
      row: unknown.row,
      resolution: 'MANUAL_SUBSTITUTION',
      lastManualChange: { priorCatalog: null, reason: identify.reason },
    });
    expect(base.matching.rows[6]!.candidate.parsed_fields.sku).toBe(
      'NOT-FOUND',
    );
  });
  it.each([
    identify,
    substitute,
    edit(exact, {
      kind: 'MARK_UNRESOLVED',
      selectedProductId: null,
      selectedRevisionId: null,
    }),
  ])('rejects identity changes by a different engineer', (command) => {
    expect(() =>
      apply([command], base.lines, { ...ctx, actorId: 'former-engineer' }),
    ).toThrow('RESPONSIBLE_ENGINEER_REQUIRED');
  });
  it.each([
    [id(11), id(110)],
    [id(999), id(111)],
    [id(12), id(112)],
    [id(13), id(113)],
    [id(14), id(114)],
    [id(15), null],
    [null, id(111)],
    ['ENGINEER-CHOICE', id(111)],
  ])(
    'does not select stale, missing, inactive, unpublished or unconfirmed product/revision %s/%s',
    (p, r) => {
      expect(() =>
        apply([{ ...identify, selectedProductId: p, selectedRevisionId: r }]),
      ).toThrow('UNCONFIRMED_TECHNICAL_TARGET');
    },
  );
  it('rejects silent identity changes, non-manual identification over an existing target and same-target substitution', () => {
    expect(() => apply([{ ...substitute, kind: 'TECHNICAL_EDIT' }])).toThrow(
      'TECHNICAL_EDIT_CANNOT_CHANGE_IDENTITY',
    );
    expect(() =>
      apply([{ ...substitute, kind: 'MANUAL_IDENTIFICATION' }]),
    ).toThrow('IDENTITY_ALREADY_PRESENT');
    expect(() =>
      apply([
        edit(exact, { kind: 'MANUAL_SUBSTITUTION', technicalNote: 'new note' }),
      ]),
    ).toThrow('SUBSTITUTION_REQUIRES_DIFFERENT_TARGET');
    expect(() => apply([edit(unknown, { kind: 'MARK_UNRESOLVED' })])).toThrow(
      'INVALID_TECHNICAL_CHANGE',
    );
  });
  it('edits an exact quantity and note without changing the target; never converts or fills an unknown quantity/unit', () => {
    const text = '0.' + '0'.repeat(95) + '1';
    const result = apply([
      edit(exact, {
        quantityDecimal: text,
        unitLiteral: null,
        technicalNote: 'Checked\nsynthetic slip.',
      }),
    ]);
    expect(result[0]).toMatchObject({
      catalog: exact.catalog,
      resolution: 'EXACT_STAGE_PROPOSAL',
      quantityDecimal: text,
      unitLiteral: null,
      technicalNote: 'Checked\nsynthetic slip.',
      unresolved: ['UNIT_UNCONFIRMED'],
      lastManualChange: { priorCatalog: exact.catalog },
    });
    const [max] = apply([
      edit(exact, { quantityDecimal: '9'.repeat(96) + '.' + '9'.repeat(96) }),
    ]);
    expect(max!.quantityDecimal).toHaveLength(193);
  });
  it.each([
    '0',
    '0.000',
    '-1',
    '+1',
    '01',
    '1e2',
    '1.',
    ' 2',
    '2\n',
    '1,25',
    'NaN',
    'Infinity',
    '9'.repeat(97),
    '1.' + '1'.repeat(97),
  ])(
    'rejects noncanonical/nonpositive/oversize manual fixed quantity %s',
    (quantityDecimal) => {
      expect(() => apply([edit(exact, { quantityDecimal })])).toThrow(
        'INVALID_TECHNICAL_CHANGE',
      );
    },
  );
  it.each([
    '',
    ' ',
    '=A1',
    '  =2',
    '+SUM(A1)',
    '@A2',
    '-A2',
    'p\tcs',
    'p\u0000cs',
    'p\u202ecs',
    'p\u2029cs',
    'x'.repeat(161),
  ])('rejects an empty, unsafe or oversize unit %s', (unitLiteral) => {
    expect(() => apply([edit(exact, { unitLiteral })])).toThrow(
      'INVALID_TECHNICAL_CHANGE',
    );
  });
  it('rejects empty or repeated row writes, no-effect changes even with different metadata, blank reasons and malformed context', () => {
    expect(() => apply([])).toThrow('INVALID_TECHNICAL_CHANGE');
    expect(() => apply([identify, identify])).toThrow(
      'INVALID_TECHNICAL_CHANGE',
    );
    expect(() =>
      apply([
        edit(exact, {
          manualRef: 'another-event',
          reason: 'A different reason.',
        }),
      ]),
    ).toThrow('TECHNICAL_CHANGE_HAS_NO_EFFECT');
    for (const patch of [
      { manualRef: ' ' },
      { reason: ' ' },
      { reason: 'x'.repeat(2049) },
      { technicalNote: 'di\u0000splay' },
    ])
      expect(() => apply([{ ...identify, ...patch }])).toThrow(
        'INVALID_TECHNICAL_CHANGE',
      );
    expect(() =>
      apply([identify], base.lines, { ...ctx, actorId: 'bad\nactor' }),
    ).toThrow('INVALID_TECHNICAL_CHANGE');
    expect(() => apply([identify], base.lines, { ...ctx, atMs: -1 })).toThrow(
      'INVALID_TECHNICAL_CHANGE',
    );
    const first = apply([identify]);
    expect(() =>
      apply([edit(first[3]!, { technicalNote: 'Another note' })], first, {
        ...ctx,
        atMs: 99,
      }),
    ).toThrow('INVALID_TECHNICAL_CHANGE');
  });
  it('denies partial, duplicate, reordered, wrong-origin and forged row refs; rejects a forged matching source or group total', () => {
    expect(() => apply([identify], base.lines.slice(1))).toThrow(
      'INVALID_TECHNICAL_LINE',
    );
    expect(() =>
      apply([identify], [exact, exact, ...base.lines.slice(2)]),
    ).toThrow('INVALID_TECHNICAL_LINE');
    expect(() => apply([identify], base.lines.toReversed())).toThrow(
      'INVALID_TECHNICAL_LINE',
    );
    expect(() =>
      apply(
        [identify],
        [{ ...exact, originGroupId: null }, ...base.lines.slice(1)],
      ),
    ).toThrow('INVALID_TECHNICAL_LINE');
    expect(() =>
      apply([
        {
          ...identify,
          row: { ...unknown.row, candidateDigest: '0'.repeat(64) },
        },
      ]),
    ).toThrow('INVALID_TECHNICAL_CHANGE');
    expect(() =>
      apply([{ ...identify, row: base.matching.rows[0]!.ref }]),
    ).toThrow('INVALID_TECHNICAL_CHANGE');
    const changed = apply([identify]);
    const manual = changed[3]!;
    expect(() =>
      apply(
        [substitute],
        [
          ...changed.slice(0, 3),
          {
            ...manual,
            catalog: { ...manual.catalog!, confirmationRef: 'fake' },
          },
        ],
      ),
    ).toThrow('INVALID_TECHNICAL_LINE');
    expect(() =>
      apply(
        [substitute],
        [...changed.slice(0, 3), { ...manual, unresolved: ['FAKE'] }],
      ),
    ).toThrow('INVALID_TECHNICAL_LINE');
    expect(() =>
      applyTechnicalChanges(
        base.lines,
        [identify],
        { ...base.matching, snapshotDigest: '0'.repeat(64) },
        ctx,
      ),
    ).toThrow();
    expect(() =>
      initializeTechnicalLines({
        ...base.plan,
        groups: [{ ...base.plan.groups[0]!, quantityDecimal: '999' }],
      }),
    ).toThrow();
  });
});
