import { describe, expect, it, vi } from 'vitest';
import {
  pdfHandoff,
  pdfHandoffCommand,
  pdfHandoffFor,
  pdfHandoffEnvelopeFor,
  pdfReviewHeadAllowed,
  type PdfHandoff,
  type PdfHandoffScope,
} from './pdf-handoff-contract';
import { type PdfRun, PDF_OVERLAP_WARNING } from './pdf-contract';
import { type Head, type Line } from './engineering-contract';
import {
  canRequestPdfExtraction,
  pdfInquiryFromBase,
  pdfMatchRowFor,
  pdfPlanFor,
  pdfTargetFor,
  noPdfGroup,
  pdfGroupsPage,
  pdfLineFor,
  pdfApprovalLinesFor,
} from './pdf-workbench';
import { readPdfScopedEnvelope } from './pdf-handoff';
import { type Row, type Plan } from './contract';
import type { SpecTransport } from './transport';
const uuid = (d: string) =>
  `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const hash = (c: string) => c.repeat(64);
const inquiryId = uuid('1'),
  runId = uuid('2'),
  docId = uuid('3'),
  actorId = uuid('4'),
  revId = uuid('5'),
  planId = uuid('6'),
  productId = uuid('7'),
  productRevisionId = uuid('8');
const scanReceipt = hash('a'),
  manifest = '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd',
  manifest16 =
    '607f42c6bf8ab3f0041f4c5178b44141bda58117f82b93ab1a124866302c9302',
  revisionDigest = hash('c'),
  eventHead = hash('d'),
  origin2 = '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
  origin16 = '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50';
const approvedAt = '2026-12-29T04:05:06.789Z',
  issuedAt = '2026-12-29T04:07:08.001Z';
function run(pages: 2 | 16 = 2): PdfRun {
  return {
    runId,
    documentId: docId,
    scanReceiptSha256: scanReceipt,
    manifestSha256: pages === 2 ? manifest : manifest16,
    state: pages === 2 ? 'COMPLETE' : 'NEEDS_MANUAL_REVIEW',
    profile: 'PDF-TEXT-1',
    candidateCount: pages === 2 ? 4 : 64,
    createdAt: approvedAt,
    result: {
      contract_version: 'R1-011-synthetic-candidates-draft.1',
      parser_version: 'specification-extraction/0.1.0',
      original: {
        sha256: pages === 2 ? origin2 : origin16,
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
    },
  };
}
function approved(): Head {
  return {
    version: 9,
    eventHeadDigest: eventHead,
    revisionId: revId,
    revisionNumber: 2,
    revisionDigest,
    planId,
    currentPlanId: planId,
    status: 'APPROVED',
    needsRefresh: false,
    isHead: true,
    blockingWarningCodes: [],
    unresolvedCount: 0,
    blockingDiscussionCount: 0,
    approval: { actorId, at: approvedAt, revisionDigest },
    capabilities: { approve: true, review: true },
    authoredBy: actorId,
    authoredAt: approvedAt,
    reason: 'checked',
  };
}
function scope(): PdfHandoffScope {
  return {
    inquiryId,
    inquiryVersion: 4,
    run: run(),
    head: approved(),
    freshPlanId: planId,
    actorId,
  };
}
function receipt(): PdfHandoff {
  const raw1 =
    '056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59';
  return {
    schema: 'R1-013-pdf-technical-handoff-isolated-v1',
    scope: 'SINGLE_EXTRACTION_RUN',
    wholeInquiryCoverage: 'NOT_ESTABLISHED',
    eligibleForQuote: false,
    handoffId: uuid('9'),
    inquiryId,
    inquiryVersion: 4,
    runId,
    documentId: docId,
    source: {
      sha256: origin2,
      sizeBytes: 967,
      format: 'PDF',
      profile: 'PDF-TEXT-1',
      policy: 'spec-processing-v1',
      extractionDigest: hash('e'),
      candidateCount: 4,
      scanReceiptSha256: scanReceipt,
      manifestSha256: manifest,
      rowOriginDigest:
        '19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff',
    },
    planId,
    planDigest: hash('1'),
    catalogDigest: hash('2'),
    revisionId: revId,
    revisionNumber: 2,
    revisionDigest,
    approvalEventDigest: eventHead,
    eventHeadDigest: eventHead,
    eventSequence: 9,
    issuedAt,
    lines: [
      {
        ordinal: 2,
        rowRefDigest: hash('4'),
        candidateDigest: hash('5'),
        originGroupId: null,
        productId,
        productRevisionId,
        quantityDecimal: '1.125',
        unitLiteral: ' pcs',
        origin: {
          page: 1,
          rowStart: 2,
          rowEnd: 2,
          streamOrdinal: 1,
          objectId: 5,
          rawOffset: 355,
          rawSize: 88,
          rawSha256: raw1,
          decodedSize: 88,
          decodedSha256: raw1,
        },
      },
      {
        ordinal: 4,
        rowRefDigest: hash('6'),
        candidateDigest: hash('7'),
        originGroupId: null,
        productId,
        productRevisionId,
        quantityDecimal: '2.125',
        unitLiteral: ' pcs',
        origin: {
          page: 2,
          rowStart: 2,
          rowEnd: 2,
          streamOrdinal: 2,
          objectId: 7,
          rawOffset: 640,
          rawSize: 86,
          rawSha256:
            '1b9e75a25334749b23191c1fbcbc2762cd58ee8486b185f8eea8a02efecd2eb4',
          decodedSize: 88,
          decodedSha256:
            '8606fb8da35d4a20b8ead71298e9a6a3326ef34338d4fcd339d27a654b5b6ac3',
        },
      },
    ],
    handoffDigest: hash('8'),
  };
}
describe('PDF handoff display and request guards (unit only, no authority or actual acceptance)', () => {
  it('permits only explicit actual eligible current head target with exact OCC and assignment', () => {
    expect(pdfHandoffCommand(scope())).toEqual({
      version: 9,
      body: {
        revisionId: revId,
        revisionDigest,
        planId,
        eventHeadDigest: eventHead,
        inquiryVersion: 4,
      },
    });
    for (const patch of [
      { needsRefresh: true },
      { isHead: false },
      { currentPlanId: uuid('9') },
      { status: 'RETURNED', approval: null },
      { version: 0 },
      { version: 129 },
      { revisionNumber: 33 },
      { eventHeadDigest: null },
      { unresolvedCount: 1 },
      { blockingDiscussionCount: 1 },
      { blockingWarningCodes: ['OTHER'] },
      { capabilities: { approve: false, review: true } },
      { approval: { ...approved().approval!, actorId: uuid('9') } },
    ])
      expect(
        pdfHandoffCommand({
          ...scope(),
          head: { ...approved(), ...patch } as Head,
        }),
      ).toBeNull();
    for (const patch of [
      { actorId: uuid('9') },
      { freshPlanId: null },
      { freshPlanId: uuid('9') },
      { inquiryVersion: 0 },
      { inquiryId: 'bad' },
      { run: run(16) },
      { run: { ...run(), manifestSha256: hash('0') } },
    ])
      expect(pdfHandoffCommand({ ...scope(), ...patch })).toBeNull();
  });
  it('allows NONE before revision but never accepts missing or contradictory overlap blocker', () => {
    const draft: Head = {
      ...approved(),
      status: 'DRAFT',
      approval: null,
      blockingWarningCodes: [PDF_OVERLAP_WARNING],
    };
    const none: Head = {
      ...draft,
      version: 0,
      eventHeadDigest: null,
      status: 'NONE',
      revisionId: null,
      revisionNumber: null,
      revisionDigest: null,
      planId: null,
      authoredBy: null,
      authoredAt: null,
      reason: null,
      blockingWarningCodes: [],
    };
    expect(pdfReviewHeadAllowed(run(16), none)).toBe(true);
    expect(pdfReviewHeadAllowed(run(16), draft)).toBe(true);
    expect(
      pdfReviewHeadAllowed(run(16), { ...draft, blockingWarningCodes: [] }),
    ).toBe(false);
    expect(pdfReviewHeadAllowed(run(16), approved())).toBe(false);
    expect(
      pdfReviewHeadAllowed(run(16), {
        ...approved(),
        blockingWarningCodes: [PDF_OVERLAP_WARNING],
      }),
    ).toBe(false);
    expect(pdfReviewHeadAllowed(run(2), draft)).toBe(false);
    expect(pdfReviewHeadAllowed(run(2), approved())).toBe(true);
    expect(
      pdfHandoffCommand({ ...scope(), run: run(16), head: draft }),
    ).toBeNull();
  });
  it('matches exact current receipt, scope, revision, proof hashes and event; denies stale or foreign receipt', () => {
    const r = receipt(),
      check = pdfHandoffFor(scope());
    expect(pdfHandoff(r)).toBe(true);
    expect(check(r)).toBe(true);
    // A nonblocking post-approval discussion can advance the head without
    // replacing the immutable approving event. Its distinct digest is valid.
    expect(check({ ...r, approvalEventDigest: hash('0') })).toBe(true);
    expect(
      pdfHandoffEnvelopeFor(scope())({
        data: r,
        meta: { requestId: uuid('a') },
      }),
    ).toBe(true);
    expect(
      pdfHandoffEnvelopeFor(scope())({
        data: r,
        meta: { requestId: uuid('a'), privateKey: 'unexpected' },
      }),
    ).toBe(false);
    expect(pdfHandoffFor({ ...scope(), actorId: uuid('9') })(r)).toBe(false);
    for (const patch of [
      { inquiryId: uuid('9') },
      { inquiryVersion: 3 },
      { runId: uuid('9') },
      { documentId: uuid('9') },
      { revisionId: uuid('9') },
      { revisionDigest: hash('0') },
      { revisionNumber: 1 },
      { planId: uuid('9') },
      { eventHeadDigest: hash('0') },
      { approvalEventDigest: 'not-a-digest' },
      { eventSequence: 8 },
      { issuedAt: '2026-12-29T04:05:06.788Z' },
      { source: { ...r.source, scanReceiptSha256: hash('0') } },
      { source: { ...r.source, manifestSha256: hash('0') } },
    ])
      expect(check({ ...r, ...patch })).toBe(false);
    for (const patch of [
      { scope: 'WHOLE_INQUIRY' },
      { eligibleForQuote: true },
      { schema: 'R1-013-technical-handoff-isolated-v1' },
      { wholeInquiryCoverage: 'ESTABLISHED' },
      { price: '100' },
      { source: { ...r.source, format: 'CSV' } },
      { source: { ...r.source, sizeBytes: 8351 } },
      { source: { ...r.source, manifestSha256: hash('f') } },
      { source: { ...r.source, rowOriginDigest: null } },
      { source: { ...r.source, rowOriginDigest: hash('f') } },
      { source: { ...r.source, storageKey: 'private' } },
    ])
      expect(pdfHandoff({ ...r, ...patch })).toBe(false);
  });
  it('requires both exact physical data origins and positive decimal literals, not normalized units, hidden data or grouping', () => {
    const r = receipt(),
      first = r.lines[0]!,
      second = r.lines[1]!;
    for (const patch of [
      { ordinal: 1 },
      { ordinal: 4 },
      { originGroupId: hash('1') },
      { quantityDecimal: '0' },
      { quantityDecimal: 'NaN' },
      { quantityDecimal: '1e2' },
      { unitLiteral: '\npcs' },
      { unitLiteral: '=bad' },
      { private: 'secret' },
      { origin: { ...first.origin, page: 2 } },
      { origin: { ...first.origin, rowStart: 1 } },
      { origin: { ...first.origin, objectId: 7 } },
      { origin: { ...first.origin, rawOffset: 356 } },
      { origin: { ...first.origin, decodedSha256: hash('0') } },
    ])
      expect(
        pdfHandoff({ ...r, lines: [{ ...first, ...patch }, second] }),
      ).toBe(false);
    expect(pdfHandoff({ ...r, lines: [first] })).toBe(false);
    expect(pdfHandoff({ ...r, lines: [second, first] })).toBe(false);
    expect(pdfHandoff({ ...r, lines: [first, first] })).toBe(false);
    expect(pdfHandoff({ ...r, lines: new Array(2) })).toBe(false);
    const revised = {
      ...r,
      lines: [
        { ...first, quantityDecimal: '12.500', unitLiteral: ' pcs' },
        second,
      ],
    };
    expect(pdfHandoffFor(scope())(revised)).toBe(true);
    expect(revised.lines[0]!.unitLiteral).toBe(' pcs');
  });
});
describe('PDF workbench affordance and strict shared transport integration', () => {
  it('only offers extraction after authenticated list, proper role and CLEAN PDF; not proof', () => {
    const base = '/v1/staff/specifications/inquiries/' + inquiryId;
    expect(pdfInquiryFromBase(base)).toBe(inquiryId);
    expect(pdfInquiryFromBase(base + '?x=1')).toBeNull();
    expect(pdfInquiryFromBase(base + '/else')).toBeNull();
    const doc = {
      id: docId,
      originalFilename: 'synthetic.pdf',
      sizeBytes: 967,
      detectedMimeType: 'application/pdf',
      securityState: 'CLEAN',
    };
    expect(canRequestPdfExtraction(doc, 4, true, true)).toBe(true);
    expect(
      canRequestPdfExtraction({ ...doc, sizeBytes: 123 }, 4, true, true),
    ).toBe(false);
    expect(canRequestPdfExtraction(doc, 4, false, true)).toBe(false);
    expect(canRequestPdfExtraction(doc, 4, true, false)).toBe(false);
    expect(canRequestPdfExtraction(doc, 0, true, true)).toBe(false);
    expect(
      canRequestPdfExtraction(
        { ...doc, detectedMimeType: 'text/csv' },
        4,
        true,
        true,
      ),
    ).toBe(false);
    expect(
      canRequestPdfExtraction(
        { ...doc, securityState: 'QUARANTINED' },
        4,
        true,
        true,
      ),
    ).toBe(false);
  });
  it('match row preserves exact PDF logical source candidate/ref, denies mismatched origin', () => {
    const c: Row['candidate'] = {
      ordinal: 2,
      coordinate: { row_start: 2, row_end: 2, page: 1, sheet: null },
      row_kind: 'DATA',
      hierarchy: [],
      original_text: 'MX17-0 | 1.125 | pcs',
      original_cells: ['MX17-0 ', ' 1.125 ', ' pcs'].map((value, i) => ({
        coordinate: 'P1:L2:C' + (i + 1),
        column: i + 1,
        value,
        kind: 'TEXT',
      })),
      parsed_fields: {
        sku: 'MX17-0',
        quantity_decimal: '1.125',
        unit: 'pcs',
        name: null,
        notes: null,
      },
      mapping_confidence: 'EXPLICIT_COLUMNS',
      warnings: [],
    };
    const r: Row = {
      ref: {
        ordinal: 2,
        coordinate: c.coordinate,
        sourceDigest: hash('1'),
        candidateDigest: hash('2'),
      },
      candidate: c,
      status: 'NEEDS_MANUAL_REVIEW',
      reason: 'unresolved',
      catalog: null,
      rowConfirmationRef: null,
      confirmedUnitLiteral: null,
      skuCellCoordinate: 'P1:L2:C1',
      unitCellCoordinate: 'P1:L2:C3',
      quantityCellCoordinate: 'P1:L2:C2',
      notesCellCoordinate: null,
      exactSkuCandidates: [],
      exactSkuCandidateCount: 0,
      manualDecision: null,
    };
    expect(pdfMatchRowFor(run())(r)).toBe(true);
    const confirmed: Row = {
      ...r,
      status: 'EXACT_CONFIRMED',
      catalog: {
        productId,
        revisionId: productRevisionId,
        confirmationRef: 'positive:catalog',
        identity: {
          brandId: uuid('a'),
          manufacturerName: 'Synthetic',
          originalPartNumber: 'MX17-0',
          modification: null,
        },
      },
      rowConfirmationRef: 'positive:engineer',
      confirmedUnitLiteral: ' pcs',
    };
    expect(pdfMatchRowFor(run())(confirmed)).toBe(true);
    expect(pdfTargetFor(r)(confirmed.catalog)).toBe(true);
    const unrelated = {
      ...confirmed.catalog!,
      identity: { ...confirmed.catalog!.identity, originalPartNumber: 'OTHER' },
    };
    expect(pdfTargetFor(r)(unrelated)).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...r,
        exactSkuCandidates: [unrelated],
        exactSkuCandidateCount: 1,
      }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...r,
        exactSkuCandidates: [confirmed.catalog!],
        exactSkuCandidateCount: 1,
      }),
    ).toBe(true);
    expect(
      pdfMatchRowFor(run())({
        ...r,
        exactSkuCandidates: [confirmed.catalog!],
        exactSkuCandidateCount: 2,
      }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...r,
        exactSkuCandidates: [confirmed.catalog!, confirmed.catalog!],
        exactSkuCandidateCount: 2,
      }),
    ).toBe(false);
    const header = {
      ...c,
      ordinal: 1,
      coordinate: { row_start: 1, row_end: 1, page: 1, sheet: null },
      row_kind: 'HEADER' as const,
      original_text: 'SKU | QUANTITY | UNIT',
      original_cells: ['SKU ', ' QUANTITY ', ' UNIT'].map((value, i) => ({
        coordinate: 'P1:L1:C' + (i + 1),
        column: i + 1,
        value,
        kind: 'TEXT' as const,
      })),
      parsed_fields: {
        sku: null,
        quantity_decimal: null,
        unit: null,
        name: null,
        notes: null,
      },
      mapping_confidence: 'NOT_DATA' as const,
    };
    const structural = {
      ...r,
      ref: { ...r.ref, ordinal: 1, coordinate: header.coordinate },
      candidate: header,
      status: 'NOT_DATA' as const,
      skuCellCoordinate: null,
      unitCellCoordinate: null,
      quantityCellCoordinate: null,
    };
    expect(pdfMatchRowFor(run())(structural)).toBe(true);
    expect(
      pdfMatchRowFor(run())({ ...structural, rowConfirmationRef: 'invented' }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...structural,
        exactSkuCandidates: [confirmed.catalog!],
        exactSkuCandidateCount: 1,
      }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({ ...confirmed, confirmedUnitLiteral: 'pcs' }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({ ...confirmed, unitCellCoordinate: 'P1:L2:C2' }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...confirmed,
        catalog: {
          ...confirmed.catalog!,
          identity: {
            ...confirmed.catalog!.identity,
            originalPartNumber: 'ALT17',
          },
        },
      }),
    ).toBe(false);
    expect(pdfMatchRowFor(run())({ ...r, ref: { ...r.ref, ordinal: 4 } })).toBe(
      false,
    );
    expect(
      pdfMatchRowFor(run())({
        ...r,
        ref: { ...r.ref, coordinate: { ...r.ref.coordinate, page: 2 } },
      }),
    ).toBe(false);
    expect(
      pdfMatchRowFor(run())({
        ...r,
        candidate: { ...c, original_text: 'MX17-0 | 1.13 | pcs' },
      }),
    ).toBe(false);
  });
  it('accepts only exact plan inventory, no groups, and full two-data-row approval page', () => {
    const p: Plan = {
      planId,
      runId,
      version: 1,
      status: 'PROPOSALS_ONLY',
      rowCount: 4,
      unresolvedCount: 2,
      groupCount: 0,
      selectedGroupIds: [],
      needsRefresh: false,
      isHead: true,
    };
    expect(pdfPlanFor(run())(p)).toBe(true);
    for (const patch of [
      { rowCount: 64 },
      { groupCount: 1 },
      { selectedGroupIds: [hash('f')] },
      { unresolvedCount: 3 },
      { isHead: false },
      { runId: uuid('9') },
      { version: 0 },
    ])
      expect(pdfPlanFor(run())({ ...p, ...patch })).toBe(false);
    expect(
      pdfPlanFor(run(16))({ ...p, rowCount: 64, unresolvedCount: 32 }),
    ).toBe(true);
    expect(pdfPlanFor(run(16))(p)).toBe(false);
    expect(noPdfGroup({})).toBe(false);
    expect(pdfGroupsPage({ data: [], next: null })).toBe(true);
    expect(pdfGroupsPage({ data: [], next: 'hidden' })).toBe(false);
    const makeLine = (o: 2 | 4): Line => ({
      row: {
        ordinal: o,
        coordinate: { row_start: 2, row_end: 2, page: o / 2, sheet: null },
        sourceDigest: hash('1'),
        candidateDigest: hash(String(o)),
      },
      originGroupId: null,
      resolution: 'EXACT_STAGE_PROPOSAL',
      catalog: {
        productId,
        revisionId: productRevisionId,
        confirmationRef: 'positive:catalog',
        identity: {
          brandId: uuid('a'),
          manufacturerName: 'Synthetic',
          originalPartNumber: o === 2 ? 'MX17-0' : 'MX18-0',
          modification: null,
        },
      },
      quantityDecimal: o === 2 ? '1.125' : '2.125',
      unitLiteral: ' pcs',
      technicalNote: null,
      unresolved: [],
      lastManualChange: null,
    });
    const one = makeLine(2),
      two = makeLine(4),
      check = pdfApprovalLinesFor(run());
    expect(pdfLineFor(run())(one)).toBe(true);
    expect(pdfLineFor(run())(two)).toBe(true);
    expect(pdfLineFor(run())({ ...one, originGroupId: hash('9') })).toBe(false);
    expect(
      pdfLineFor(run())({
        ...two,
        row: { ...two.row, coordinate: { ...two.row.coordinate, page: 1 } },
      }),
    ).toBe(false);
    expect(pdfLineFor(run())({ ...one, row: { ...one.row, ordinal: 1 } })).toBe(
      false,
    );
    expect(check({ data: [one, two], next: null })).toBe(true);
    expect(
      check({ data: [{ ...one, quantityDecimal: '12.500' }, two], next: null }),
    ).toBe(true);
    expect(check({ data: [one], next: null })).toBe(false);
    expect(check({ data: [one, two], next: '4' })).toBe(false);
    expect(check({ data: [one, one], next: null })).toBe(false);
    expect(check({ data: [two, one], next: null })).toBe(false);
    expect(
      check({
        data: [one, { ...two, row: { ...two.row, sourceDigest: hash('9') } }],
        next: null,
      }),
    ).toBe(false);
    expect(
      check({
        data: [
          one,
          {
            ...two,
            row: { ...two.row, candidateDigest: one.row.candidateDigest },
          },
        ],
        next: null,
      }),
    ).toBe(false);
    expect(check({ data: new Array(2), next: null })).toBe(false);
    expect(
      check({ data: [{ ...one, unitLiteral: '=' }, two], next: null }),
    ).toBe(false);
    expect(
      check({ data: [{ ...one, unresolved: ['OTHER'] }, two], next: null }),
    ).toBe(false);
    expect(pdfApprovalLinesFor(run(16))({ data: [one, two], next: null })).toBe(
      false,
    );
  });
  it('uses only exact scoped envelope method and denies absent capability, malformed result, aborted response', async () => {
    const get = vi.fn(),
      list = vi.fn();
    const old = { get, list } as unknown as SpecTransport;
    const guard = (x: unknown): x is string => x === 'confirmed';
    await expect(
      readPdfScopedEnvelope(old, '/pdf', guard, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'UNVERIFIED_RESPONSE' });
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    const scoped = vi.fn(async () => 'confirmed');
    const current = {
      get,
      list,
      getScopedEnvelope: scoped,
    } as unknown as SpecTransport;
    const signal = new AbortController().signal;
    expect(await readPdfScopedEnvelope(current, '/pdf', guard, signal)).toBe(
      'confirmed',
    );
    expect(scoped).toHaveBeenCalledWith('/pdf', guard, signal);
    const bad = {
      get,
      list,
      getScopedEnvelope: async () => 'not-confirmed',
    } as unknown as SpecTransport;
    await expect(
      readPdfScopedEnvelope(bad, '/pdf', guard, signal),
    ).rejects.toMatchObject({ code: 'UNVERIFIED_RESPONSE' });
    const ctl = new AbortController(),
      late = {
        getScopedEnvelope: async () => {
          ctl.abort();
          return 'confirmed';
        },
      } as unknown as SpecTransport;
    await expect(
      readPdfScopedEnvelope(late, '/pdf', guard, ctl.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
