import { describe, expect, it } from 'vitest';
import {
  pdfCandidate,
  pdfCandidateFor,
  pdfCandidateListEnvelope,
  pdfHeader,
  pdfRun,
  pdfRunEnvelope,
  pdfRunListEnvelope,
  PDF_OVERLAP_WARNING,
  type PdfCandidate,
  type PdfHeader,
  type PdfRun,
} from './pdf-contract';
import { run as csvRun } from './contract';

// This intentionally models only response validation; no network, authority,
// scan, matching/engineering approval or fixture acceptance is simulated.
const firstId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const thirdId = '33333333-3333-4333-8333-333333333333';
const docId = '44444444-4444-4444-8444-444444444444';
const requestId = '55555555-5555-4555-8555-555555555555';
const date = '2026-12-29T04:05:06.789Z';
const sha2 = '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1';
const sha16 =
  '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50';
const proof = 'a'.repeat(64),
  manifest = '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd',
  manifest16 =
    '607f42c6bf8ab3f0041f4c5178b44141bda58117f82b93ab1a124866302c9302';
function makeHeader(pages: 2 | 16): PdfHeader {
  return {
    contract_version: 'R1-011-synthetic-candidates-draft.1',
    parser_version: 'specification-extraction/0.1.0',
    original: {
      sha256: pages === 2 ? sha2 : sha16,
      size_bytes: pages === 2 ? 967 : 8351,
      format: 'PDF',
    },
    status: pages === 2 ? 'CANDIDATES_ONLY' : 'NEEDS_MANUAL_REVIEW',
    warnings: pages === 2 ? [] : [PDF_OVERLAP_WARNING],
    csv_encoding: null,
    csv_delimiter: null,
    decimal_separator: '.',
    sheet_names: [],
    page_count: pages,
  };
}
function makeRun(pages: 2 | 16, runId = firstId): PdfRun {
  return {
    runId,
    documentId: docId,
    scanReceiptSha256: proof,
    manifestSha256: pages === 2 ? manifest : manifest16,
    state: pages === 2 ? 'COMPLETE' : 'NEEDS_MANUAL_REVIEW',
    profile: 'PDF-TEXT-1',
    candidateCount: pages === 2 ? 4 : 64,
    createdAt: date,
    result: makeHeader(pages),
  };
}
function nonresult(
  state: Exclude<PdfRun['state'], 'COMPLETE' | 'NEEDS_MANUAL_REVIEW'>,
): PdfRun {
  return { ...makeRun(2), state, candidateCount: 0, result: null };
}
function sampleRow(page: number, line: number, width: 2 | 4): PdfCandidate {
  const stream = line <= 2 ? 0 : 1,
    header = line % 2 === 1,
    sku = `MX${page + 16}-${stream}`,
    qty = `${page + stream}.125`;
  const original = header ? 'SKU | QUANTITY | UNIT' : `${sku} | ${qty} | pcs`;
  return {
    ordinal: (page - 1) * width + line,
    coordinate: { row_start: line, row_end: line, sheet: null, page },
    row_kind: header ? 'HEADER' : 'DATA',
    hierarchy: [],
    original_text: original,
    original_cells: original.split('|').map((value, i) => ({
      column: i + 1,
      coordinate: `P${page}:L${line}:C${i + 1}`,
      value,
      kind: 'TEXT',
    })),
    parsed_fields: {
      name: null,
      sku: header ? null : sku,
      unit: header ? null : 'pcs',
      quantity_decimal: header ? null : qty,
      notes: null,
    },
    mapping_confidence: header ? 'NOT_DATA' : 'EXPLICIT_COLUMNS',
    warnings: [],
  };
}
const detail = (data: unknown) => ({ data, meta: { requestId } });
const page = (data: unknown[], nextCursor: unknown) => ({
  data,
  meta: { requestId, nextCursor },
});
const modelTwo = makeRun(2),
  modelSixteen = makeRun(16, secondId);

describe('sealed PDF v1 run response guards', () => {
  it('accepts both exact source header identities with page/state/warning invariants and no authority inference', () => {
    expect(pdfHeader(makeHeader(2))).toBe(true);
    expect(pdfHeader(makeHeader(16))).toBe(true);
    expect(pdfRun(modelTwo)).toBe(true);
    expect(pdfRun(modelSixteen)).toBe(true);
    expect(
      pdfRunEnvelope(detail(modelTwo), { runId: firstId, documentId: docId }),
    ).toBe(true);
    // CSV contract remains closed to PDF and its new fields.
    expect(csvRun(modelTwo)).toBe(false);
    const oldCsv = {
      runId: firstId,
      documentId: docId,
      state: 'COMPLETE',
      candidateCount: 3,
      createdAt: date,
      result: {
        contract_version: 'R1-011-synthetic-candidates-draft.1',
        parser_version: 'specification-extraction/0.1.0',
        original: { sha256: 'f'.repeat(64), size_bytes: 29, format: 'CSV' },
        status: 'CANDIDATES_ONLY',
        warnings: [],
        csv_encoding: 'UTF-8',
        csv_delimiter: ',',
        decimal_separator: '.',
        sheet_names: [],
        page_count: null,
      },
    };
    expect(csvRun(oldCsv)).toBe(true);
    expect(pdfRun(oldCsv)).toBe(false);
  });
  it('requires explicit null result and zero candidates for all non-result states', () => {
    for (const state of [
      'FAILED',
      'CANCELLED',
      'REVOKED',
      'EXPIRED',
      'IN_PROGRESS',
    ] as const) {
      const r = nonresult(state);
      expect(pdfRun(r)).toBe(true);
      expect(pdfRunEnvelope(detail(r))).toBe(true);
      expect(pdfRun({ ...r, candidateCount: 1 })).toBe(false);
      expect(pdfRun({ ...r, result: makeHeader(2) })).toBe(false);
      expect(pdfRun({ ...r, scanReceiptSha256: null })).toBe(false);
      expect(pdfRun({ ...r, manifestSha256: null })).toBe(false);
      expect(pdfRun({ ...r, manifestSha256: 'b'.repeat(64) })).toBe(false);
      expect(pdfCandidateFor(r)(sampleRow(1, 2, 2))).toBe(false);
    }
    expect(pdfRun({ ...modelTwo, result: null, candidateCount: 0 })).toBe(
      false,
    );
    expect(pdfRun({ ...modelSixteen, result: null, candidateCount: 0 })).toBe(
      false,
    );
  });
  it('refuses contradictory overlap states, malformed header proof bindings, unknown properties or CSV metadata', () => {
    const header = makeHeader(16);
    for (const patch of [
      { warnings: [] },
      { warnings: [PDF_OVERLAP_WARNING, PDF_OVERLAP_WARNING] },
      { warnings: ['OTHER'] },
      { status: 'CANDIDATES_ONLY' },
      { page_count: 2 },
      { page_count: 17 },
      { csv_encoding: 'UTF-8' },
      { csv_delimiter: ',' },
      { decimal_separator: ',' },
      { sheet_names: ['Sheet 1'] },
      { parser_version: 'other' },
      { original: { ...header.original, sha256: sha2 } },
      { original: { ...header.original, size_bytes: 967 } },
      { original: { ...header.original, format: 'CSV' } },
      { original: { ...header.original, storagePath: 'unexpected' } },
    ])
      expect(pdfHeader({ ...header, ...patch })).toBe(false);
    expect(
      pdfHeader({ ...makeHeader(2), warnings: [PDF_OVERLAP_WARNING] }),
    ).toBe(false);
    for (const patch of [
      { state: 'COMPLETE' },
      { candidateCount: 4 },
      { profile: 'CSV-ASCII-1' },
      { manifestSha256: 'F'.repeat(64) },
      { manifestSha256: 'f'.repeat(64) },
      { manifestSha256: manifest },
      { scanReceiptSha256: 'a'.repeat(63) },
      { createdAt: '2026-02-31T04:05:06.789Z' },
      { runId: 'wrong' },
      { documentId: null },
      { storageKey: 'private' },
      { permission: 'approve' },
    ])
      expect(pdfRun({ ...modelSixteen, ...patch })).toBe(false);
    expect(
      pdfRunEnvelope({
        ...detail(modelTwo),
        data: { ...modelTwo, grantId: firstId },
      }),
    ).toBe(false);
    expect(
      pdfRunEnvelope({ ...detail(modelTwo), meta: { requestId, grant: true } }),
    ).toBe(false);
    expect(
      pdfRunEnvelope({ ...detail(modelTwo), downloadUrl: 'unexpected' }),
    ).toBe(false);
    expect(pdfRunEnvelope(detail(modelTwo), { runId: secondId })).toBe(false);
    expect(pdfRunEnvelope(detail(modelTwo), { documentId: thirdId })).toBe(
      false,
    );
  });
});
describe('PDF source row consistency', () => {
  it('accepts both sealed inventories; preserves literal spaces, repeated headers, page/line/cell numbering', () => {
    const r = sampleRow(1, 2, 2);
    expect(pdfCandidate(r)).toBe(true);
    expect(pdfCandidateFor(modelTwo)(r)).toBe(true);
    expect(r.original_text).toBe('MX17-0 | 1.125 | pcs');
    expect(r.original_cells.map((v) => v.value)).toEqual([
      'MX17-0 ',
      ' 1.125 ',
      ' pcs',
    ]);
    expect(r.parsed_fields).toEqual({
      name: null,
      sku: 'MX17-0',
      quantity_decimal: '1.125',
      unit: 'pcs',
      notes: null,
    });
    const firstHeader = sampleRow(1, 1, 2),
      secondHeader = sampleRow(2, 1, 2);
    expect(firstHeader.original_text).toBe(secondHeader.original_text);
    expect(pdfCandidateFor(modelTwo)(secondHeader)).toBe(true);
    expect(pdfCandidateFor(modelTwo)(sampleRow(2, 2, 2))).toBe(true);
    for (let page = 1; page <= 16; page++)
      for (let line = 1; line <= 4; line++) {
        const row = sampleRow(page, line, 4);
        expect(pdfCandidateFor(modelSixteen)(row)).toBe(true);
      }
    expect(pdfCandidateFor(modelTwo)(sampleRow(2, 4, 4))).toBe(false);
    expect(pdfCandidateFor(modelSixteen)(sampleRow(2, 2, 2))).toBe(false);
    expect(pdfCandidateFor(modelTwo)(sampleRow(16, 4, 4))).toBe(false);
  });
  it('rejects altered raw cells, malformed/misaligned coordinates, fabricated fields and hidden data', () => {
    const r = sampleRow(1, 2, 2),
      first = r.original_cells[0]!;
    for (const patch of [
      { ordinal: 0 },
      { ordinal: 3 },
      { ordinal: 65 },
      { row_kind: 'HEADER' },
      { mapping_confidence: 'NOT_DATA' },
      { coordinate: { ...r.coordinate, sheet: 'Sheet 1' } },
      { coordinate: { ...r.coordinate, row_end: 3 } },
      { coordinate: { ...r.coordinate, page: 0 } },
      { coordinate: { ...r.coordinate, page: 17 } },
      { original_text: 'MX17-0|1.125|pcs' },
      { original_text: r.original_text + '\n' },
      {
        original_cells: [
          { ...first, value: first.value.trim() },
          ...r.original_cells.slice(1),
        ],
      },
      {
        original_cells: [
          { ...first, coordinate: 'P1:L2:C2' },
          ...r.original_cells.slice(1),
        ],
      },
      {
        original_cells: [{ ...first, column: 2 }, ...r.original_cells.slice(1)],
      },
      {
        original_cells: [
          { ...first, kind: 'FORMULA' },
          ...r.original_cells.slice(1),
        ],
      },
      {
        original_cells: [
          { ...first, extra: 'private' },
          ...r.original_cells.slice(1),
        ],
      },
      { parsed_fields: { ...r.parsed_fields, quantity_decimal: '1.13' } },
      { parsed_fields: { ...r.parsed_fields, unit: 'm' } },
      { parsed_fields: { ...r.parsed_fields, sku: 'MX18-0' } },
      { parsed_fields: { ...r.parsed_fields, notes: 'invented' } },
      { hierarchy: ['invented'] },
      { warnings: ['PDF_OVERLAPPING_STREAMS'] },
      { sourceKey: 'private' },
    ])
      expect(pdfCandidate({ ...r, ...patch })).toBe(false);
    const altered = {
      ...r,
      original_text: 'MX17-0 | 9.125 | pcs',
      original_cells: r.original_cells.map((c, i) =>
        i === 1 ? { ...c, value: ' 9.125 ' } : c,
      ),
      parsed_fields: { ...r.parsed_fields, quantity_decimal: '9.125' },
    };
    expect(pdfCandidate(altered)).toBe(false);
    expect(pdfCandidate({ ...r, original_cells: new Array(3) })).toBe(false);
    const getter = { ...r };
    Object.defineProperty(getter, 'ordinal', {
      enumerable: true,
      get: () => {
        throw new Error('must not read getter');
      },
    });
    expect(pdfCandidate(getter)).toBe(false);
  });
});
describe('PDF response envelope and pagination guards', () => {
  it('requires exact run cursor types, sorted unique rows, pagination last identity and closed metadata', () => {
    expect(pdfRunListEnvelope(page([], null))).toBe(true);
    expect(pdfRunListEnvelope(page([modelTwo, modelSixteen], null))).toBe(true);
    expect(pdfRunListEnvelope(page([modelTwo], firstId), { limit: 1 })).toBe(
      true,
    );
    expect(
      pdfRunListEnvelope(page([modelSixteen], null), {
        after: firstId,
        limit: 1,
      }),
    ).toBe(true);
    for (const invalid of [
      page([modelSixteen, modelTwo], null),
      page([modelTwo, modelTwo], null),
      page([modelTwo], firstId),
      page([modelTwo], 4),
      page([modelTwo], 'arbitrary'),
      page([modelTwo], secondId),
      {
        data: [modelTwo],
        meta: { requestId, nextCursor: null, storageKey: 'unexpected' },
      },
      { data: [modelTwo], meta: { requestId } },
      { data: [modelTwo], meta: { requestId: 'bad', nextCursor: null } },
      { data: [modelTwo], meta: { requestId, nextCursor: null }, extra: true },
    ])
      expect(pdfRunListEnvelope(invalid)).toBe(false);
    expect(pdfRunListEnvelope(page([modelTwo], null), { after: firstId })).toBe(
      false,
    );
    expect(pdfRunListEnvelope(page([modelTwo], null), { after: thirdId })).toBe(
      false,
    );
    expect(pdfRunListEnvelope(page([modelTwo], secondId), { limit: 1 })).toBe(
      false,
    );
    expect(pdfRunListEnvelope(page([], firstId), { limit: 1 })).toBe(false);
    expect(pdfRunListEnvelope(page([], null), { limit: 51 })).toBe(false);
  });
  it('requires complete consecutive page inventory and exact numeric cursor; zero rows on null result only', () => {
    const all = Array.from({ length: 64 }, (_, i) =>
      sampleRow(Math.floor(i / 4) + 1, (i % 4) + 1, 4),
    );
    for (const start of [0, 20, 40, 60]) {
      const end = Math.min(start + 20, 64);
      expect(
        pdfCandidateListEnvelope(
          page(all.slice(start, end), end === 64 ? null : end),
          modelSixteen,
          { after: start, limit: 20 },
        ),
      ).toBe(true);
    }
    expect(
      pdfCandidateListEnvelope(page([], null), modelSixteen, {
        after: 64,
        limit: 20,
      }),
    ).toBe(true);
    expect(pdfCandidateListEnvelope(page([], null), nonresult('FAILED'))).toBe(
      true,
    );
    expect(
      pdfCandidateListEnvelope(page(all.slice(0, 20), '20'), modelSixteen, {
        limit: 20,
      }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(all.slice(0, 20), 19), modelSixteen, {
        limit: 20,
      }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(all.slice(0, 19), 20), modelSixteen, {
        limit: 20,
      }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(all.slice(1, 21), 20), modelSixteen, {
        limit: 20,
      }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(all.slice(0, 20), null), modelSixteen, {
        limit: 20,
      }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page([all[0]!], null), nonresult('FAILED')),
    ).toBe(false);
    expect(pdfCandidateListEnvelope(page([], null), modelTwo)).toBe(false);
    const two = [
      sampleRow(1, 1, 2),
      sampleRow(1, 2, 2),
      sampleRow(2, 1, 2),
      sampleRow(2, 2, 2),
    ];
    expect(pdfCandidateListEnvelope(page(two, null), modelTwo)).toBe(true);
    expect(
      pdfCandidateListEnvelope(
        page([two[0]!, two[1]!, two[1]!, two[3]!], null),
        modelTwo,
      ),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(two, null), modelTwo, { after: -1 }),
    ).toBe(false);
    expect(
      pdfCandidateListEnvelope(page(two, null), modelTwo, { after: 5 }),
    ).toBe(false);
    expect(pdfCandidateListEnvelope(page(two, 4), modelTwo)).toBe(false);
    expect(
      pdfCandidateListEnvelope(
        {
          ...page(two, null),
          meta: { requestId, nextCursor: null, proof: 'unexpected' },
        },
        modelTwo,
      ),
    ).toBe(false);
  });
});
