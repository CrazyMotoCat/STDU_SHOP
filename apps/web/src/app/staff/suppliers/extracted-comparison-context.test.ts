import { describe, expect, it, vi } from 'vitest';
import {
  amountOf,
  availableInquiries,
  availableInquiryPath,
  basePath,
  confirmedRun,
  confirmFileRow,
  coordinate,
  currentPlan,
  fileRows,
  retainedRuns,
  rowPage,
  type ScopedRun,
  type PlanIdentity,
} from './extracted-comparison-context';
import type { Row, Run } from '../inquiries/specification/contract';
import {
  PDF_MANIFEST_2,
  PDF_MANIFEST_16,
  type PdfRun,
} from '../inquiries/specification/pdf-contract';

// Model an already permitted GET, not a document extraction, catalogue truth,
// role grant or source of real pricing. Runtime tests exercise the real ports.
const id = '11111111-1111-4111-8111-111111111111',
  doc = '22222222-2222-4222-8222-222222222222',
  planId = '33333333-3333-4333-8333-333333333333',
  iq = '44444444-4444-4444-8444-444444444444',
  req = '55555555-5555-4555-8555-555555555555';
const createdAt = '2026-12-29T04:05:06.789Z';
const detail = (data: unknown) => ({ data, meta: { requestId: req } });
const paged = (data: unknown[], nextCursor: number | string | null = null) => ({
  data,
  meta: { requestId: req, nextCursor },
});
function csv(n = 3): Extract<ScopedRun, { profile: 'csv' }> {
  const value: Run = {
    runId: id,
    documentId: doc,
    state: 'COMPLETE',
    candidateCount: n,
    createdAt,
    result: {
      contract_version: 'R1-011-synthetic-candidates-draft.1',
      parser_version: 'specification-extraction/0.1.0',
      original: { sha256: 'f'.repeat(64), size_bytes: 120, format: 'CSV' },
      status: 'CANDIDATES_ONLY',
      warnings: [],
      csv_encoding: 'UTF-8',
      csv_delimiter: ',',
      decimal_separator: '.',
      sheet_names: [],
      page_count: null,
    },
  };
  return { profile: 'csv', value };
}
function sealed(pages: 2 | 16 = 2): PdfRun {
  return {
    runId: id,
    documentId: doc,
    createdAt,
    profile: 'PDF-TEXT-1',
    scanReceiptSha256: 'a'.repeat(64),
    manifestSha256: pages === 2 ? PDF_MANIFEST_2 : PDF_MANIFEST_16,
    state: pages === 2 ? 'COMPLETE' : 'NEEDS_MANUAL_REVIEW',
    candidateCount: pages === 2 ? 4 : 64,
    result: {
      contract_version: 'R1-011-synthetic-candidates-draft.1',
      parser_version: 'specification-extraction/0.1.0',
      original: {
        format: 'PDF',
        sha256:
          pages === 2
            ? '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1'
            : '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
        size_bytes: pages === 2 ? 967 : 8351,
      },
      status: pages === 2 ? 'CANDIDATES_ONLY' : 'NEEDS_MANUAL_REVIEW',
      warnings: pages === 2 ? [] : ['PDF_OVERLAPPING_STREAMS'],
      csv_encoding: null,
      csv_delimiter: null,
      decimal_separator: '.',
      sheet_names: [],
      page_count: pages,
    },
  };
}
const head = (n: number) => ({ id: planId, version: 3, count: n });
const plan = (n: number) => ({
  planId,
  runId: id,
  version: 3,
  rowCount: n,
  unresolvedCount: n === 4 ? 2 : 1,
  groupCount: 0,
  selectedGroupIds: [],
  status: 'PROPOSALS_ONLY',
  isHead: true,
  needsRefresh: false,
});
function fixture(ordinal: number, pdf = false): Row {
  const page = pdf ? Math.ceil(ordinal / 2) : null,
    line = pdf ? (ordinal % 2 ? 1 : 2) : ordinal;
  const isHeader = pdf ? line === 1 : ordinal === 1;
  const sku = pdf ? `MX${16 + page!}-0` : 'Е\u0308-SKU-' + ordinal,
    q = pdf ? `${page}.125` : '2.500',
    u = pdf ? 'pcs' : 'шт';
  const physical = { row_start: line, row_end: line, sheet: null, page };
  const text = isHeader ? 'SKU | QUANTITY | UNIT' : `${sku} | ${q} | ${u}`;
  const original_cells = text.split('|').map((value, i) => ({
    column: i + 1,
    value,
    coordinate: pdf
      ? `P${page}:L${line}:C${i + 1}`
      : `${String.fromCharCode(65 + i)}${line}`,
    kind: 'TEXT' as const,
  }));
  return {
    ref: {
      ordinal,
      sourceDigest: 'f'.repeat(64),
      candidateDigest: ordinal.toString(16).padStart(64, '0'),
      coordinate: physical,
    },
    candidate: {
      ordinal,
      coordinate: physical,
      row_kind: isHeader ? 'HEADER' : 'DATA',
      hierarchy: [],
      original_text: text,
      original_cells,
      parsed_fields: {
        sku: isHeader ? null : sku,
        name: pdf ? null : 'Стендовая позиция',
        quantity_decimal: isHeader ? null : q,
        unit: isHeader ? null : u,
        notes: pdf ? null : 'Технический комментарий не выводить',
      },
      mapping_confidence: isHeader ? 'NOT_DATA' : 'EXPLICIT_COLUMNS',
      warnings: [],
    },
    status: isHeader ? 'NOT_DATA' : 'NEEDS_MANUAL_REVIEW',
    catalog: null,
    reason: isHeader ? 'NON_DATA_SOURCE_ROW' : 'IDENTITY_CONTEXT_MISSING',
    rowConfirmationRef: null,
    confirmedUnitLiteral: null,
    skuCellCoordinate: isHeader ? null : original_cells[0]!.coordinate,
    quantityCellCoordinate: isHeader ? null : original_cells[1]!.coordinate,
    unitCellCoordinate: isHeader ? null : original_cells[2]!.coordinate,
    notesCellCoordinate: null,
    manualDecision: null,
    exactSkuCandidates: [],
    exactSkuCandidateCount: 0,
  };
}
function transport(source: ScopedRun, h: PlanIdentity, inventory: Row[]) {
  const base = basePath(iq, source.profile),
    prefix = base + '/' + id;
  const read = vi.fn(async (path: string) => {
    if (path === prefix) return detail(source.value);
    if (path === prefix + '/match-plans/current') return detail(plan(h.count));
    const u = new URL(path, 'https://synthetic.invalid');
    if (
      u.pathname !== prefix + '/match-plans/' + planId + '/rows' ||
      u.searchParams.get('limit') !== '50'
    )
      throw new Error('Unapproved read');
    const after = Number(u.searchParams.get('afterOrdinal') ?? 0);
    return paged(
      inventory.slice(after, after + 50),
      inventory.length > after + 50 ? after + 50 : null,
    );
  });
  return { base, read };
}
describe('SRC-07 file-derived read-only comparison', () => {
  it('projects only id and reference for every existing inquiry kind, and uses the scoped queue cursor', () => {
    for (const kind of ['EQUIPMENT', 'ENGINEERING', 'PANELS'])
      expect(
        availableInquiries(
          paged([{ id: iq, publicReference: 'TEST', kind, contact: 'omit' }]),
        ).options,
      ).toEqual([{ id: iq, publicReference: 'TEST' }]);
    expect(availableInquiryPath('a/=+')).toBe(
      '/v1/staff/inquiries?limit=20&cursor=a%2F%3D%2B',
    );
  });
  it('does not present a structural overlap warning as a completed sealed two-page run', () => {
    expect(retainedRuns(paged([sealed(16)]), 'pdf', null)).toEqual({
      items: [],
      next: null,
      overlap: true,
    });
    expect(retainedRuns(paged([sealed()]), 'pdf', null).items).toHaveLength(1);
    expect(() => retainedRuns(paged([csv().value]), 'pdf', null)).toThrow();
  });
  it('keeps retained CSV review-result separate from an incomplete or unavailable run', () => {
    const r = csv().value as Run;
    expect(
      retainedRuns(
        paged([
          {
            ...r,
            state: 'NEEDS_MANUAL_REVIEW',
            result: { ...r.result!, status: 'NEEDS_MANUAL_REVIEW' },
          },
        ]),
        'csv',
        null,
      ).items,
    ).toHaveLength(1);
    expect(
      retainedRuns(
        paged([{ ...r, state: 'EXPIRED', result: null, candidateCount: 0 }]),
        'csv',
        null,
      ).items,
    ).toEqual([]);
  });
  it.each(['csv', 'pdf'] as const)(
    'uses the retained %s identity and specific later row without revealing source cells',
    async (profile) => {
      const source: ScopedRun =
        profile === 'csv' ? csv() : { profile, value: sealed() };
      const n = source.value.candidateCount,
        h = head(n),
        inv = Array.from({ length: n }, (_, i) =>
          fixture(i + 1, profile === 'pdf'),
        );
      const { base, read } = transport(source, h, inv);
      const list = retainedRuns(paged([source.value]), profile, null).items[0]!;
      const full = await confirmedRun(read, base, list);
      const current = await currentPlan(read, base, full);
      const rows = await fileRows(read, base, full, current);
      expect(rows.map((r) => r.ordinal)).toEqual(
        profile === 'pdf' ? [2, 4] : [2, 3],
      );
      const chosen = rows[1]!;
      expect(coordinate(chosen)).toBe(
        profile === 'pdf' ? 'Страница 2 · строка 2' : 'Строка CSV 3',
      );
      expect(amountOf(chosen)).toBe(
        profile === 'pdf' ? '2.125 pcs' : '2.500 шт',
      );
      expect(chosen.sku).toBe(profile === 'pdf' ? 'MX18-0' : 'Е\u0308-SKU-3');
      if (profile === 'pdf') expect(chosen.name).toBeNull();
      expect(Object.keys(chosen).sort()).toEqual(
        [
          'after',
          'candidateDigest',
          'end',
          'name',
          'ordinal',
          'page',
          'quantity',
          'sku',
          'sourceDigest',
          'start',
          'unit',
        ].sort(),
      );
      await confirmFileRow(read, base, full, current, chosen);
      expect(read.mock.calls.map(([url]) => url)).not.toContainEqual(
        expect.stringContaining(chosen.sku),
      );
    },
  );
  it('paginates ordinal results even when earlier pages have no eligible rows', async () => {
    const n = 51,
      s = csv(n),
      h = head(n);
    const inv = Array.from({ length: n }, (_, i) => ({
      ...fixture(i + 1),
      exactSkuCandidateCount: i === 50 ? 0 : 1,
    }));
    const { base, read } = transport(s, h, inv);
    const list = await fileRows(read, base, s, h);
    expect(list.map((r) => [r.ordinal, r.after])).toEqual([[51, 50]]);
    expect(
      read.mock.calls
        .filter(([p]) => p.includes('/rows?'))
        .map(([p]) => p.split('?')[1]),
    ).toEqual(['limit=50', 'limit=50&afterOrdinal=50']);
  });
  it('confirms the parsed literal, not a formula, case-folded SKU, missing, or uncertain source', async () => {
    const n = 7,
      s = csv(n),
      h = head(n);
    const rows = Array.from({ length: n }, (_, i) => fixture(i + 1));
    rows[1]!.candidate.original_cells[0]!.kind = 'FORMULA';
    rows[2]!.candidate.parsed_fields.sku = '';
    rows[3]!.candidate.parsed_fields.sku = 'different';
    rows[4]!.reason = 'SOURCE_SKU_UNCERTAIN';
    rows[5]!.exactSkuCandidateCount = 1;
    // Canonically equivalent Cyrillic is allowed without changing the displayed parsed input.
    rows[6]!.candidate.original_cells[0]!.value =
      rows[6]!.candidate.original_cells[0]!.value!.normalize('NFC');
    const { base, read } = transport(s, h, rows);
    expect(
      (await rowPage(read, base, s, h, 0)).items.map((r) => r.ordinal),
    ).toEqual([7]);
  });
  it.each([
    'version',
    'not-head',
    'needs-refresh',
    'replaced-row',
    'different-run',
  ] as const)('invalidates an earlier selection on %s', async (change) => {
    const n = 3,
      s = csv(n),
      h = head(n),
      inv = Array.from({ length: n }, (_, i) => fixture(i + 1));
    const { base, read } = transport(s, h, inv);
    const selected = (await fileRows(read, base, s, h))[0]!;
    const mutation = async (path: string) => {
      if (
        path.endsWith('/current') &&
        change !== 'replaced-row' &&
        change !== 'different-run'
      )
        return detail({
          ...plan(n),
          ...(change === 'version'
            ? { version: 4 }
            : change === 'not-head'
              ? { isHead: false }
              : { needsRefresh: true }),
        });
      if (path.endsWith('/' + id) && change === 'different-run')
        return detail({ ...s.value, documentId: iq });
      return read(path);
    };
    if (change === 'replaced-row') inv[1]!.ref.candidateDigest = 'a'.repeat(64);
    await expect(
      confirmFileRow(mutation, base, s, h, selected),
    ).rejects.toThrow();
  });
  it.each([
    'byte count',
    'result state',
    'warning count',
    'warning value',
  ] as const)(
    'blocks a CSV selection when the retained %s changes under the same run and hash',
    async (change) => {
      const n = 3,
        source = csv(n),
        h = head(n);
      if (change === 'warning value')
        source.value.result!.warnings.push('ROW_WARNINGS_PRESENT');
      const { base, read } = transport(
        source,
        h,
        Array.from({ length: n }, (_, i) => fixture(i + 1)),
      );
      const chosen = (await fileRows(read, base, source, h))[0]!;
      const current = structuredClone(source.value);
      if (change === 'byte count') current.result!.original.size_bytes++;
      else if (change === 'result state') {
        current.state = 'NEEDS_MANUAL_REVIEW';
        current.result!.status = 'NEEDS_MANUAL_REVIEW';
      } else if (change === 'warning count')
        current.result!.warnings.push('ROW_WARNINGS_PRESENT');
      else current.result!.warnings[0] = 'NO_MAPPED_DATA_ROWS';
      const detailPath = base + '/' + source.value.runId;
      const reread = vi.fn(async (path: string) =>
        path === detailPath ? detail(current) : read(path),
      );
      await expect(
        confirmFileRow(reread, base, source, h, chosen),
      ).rejects.toThrow();
      expect(reread.mock.calls.map(([path]) => path)).toEqual([detailPath]);
    },
  );
  it('does not return a partially-read inventory when the head moves mid-page', async () => {
    const s = csv(3),
      h = head(3),
      { base, read } = transport(s, h, [fixture(1), fixture(2), fixture(3)]);
    let hits = 0;
    await expect(
      fileRows(
        async (path) =>
          path.endsWith('/current') && ++hits === 2
            ? detail({ ...plan(3), version: 4 })
            : read(path),
        base,
        s,
        h,
      ),
    ).rejects.toThrow();
  });
});
