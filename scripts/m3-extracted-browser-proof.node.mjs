// Tests the witness itself on synthetic contract values, not the live vertical.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { expectedCandidates, digest } from './m46-pdf-technical-http.mjs';
import {
  fixture,
  sources,
  verifyRun,
  verifyPlan,
  verifyRows,
  verifyOffers,
} from './m3-extracted-browser-proof.mjs';

const csv = JSON.parse(
  readFileSync(
    new URL(
      '../apps/api/test/fixtures/m46-persistence-extraction.json',
      import.meta.url,
    ),
  ),
)[0].extraction;
function inputs(format) {
  const f = fixture({
    format,
    inquiryId: randomUUID(),
    runId: randomUUID(),
    documentId: randomUUID(),
    planId: randomUUID(),
    offers: ['CNY', 'RUB'].map((currency) => ({
      id: randomUUID(),
      revisionId: randomUUID(),
      currency,
    })),
  });
  const candidates = format === 'csv' ? csv.candidates : expectedCandidates(2);
  const original = {
    format: format.toUpperCase(),
    size_bytes: sources[format].size,
    sha256: sources[format].sha,
  };
  const run = {
    runId: f.runId,
    documentId: f.documentId,
    state: 'COMPLETE',
    candidateCount: candidates.length,
    result: {
      original,
      status: 'CANDIDATES_ONLY',
      page_count: sources[format].page,
    },
    ...(format === 'pdf'
      ? {
          profile: 'PDF-TEXT-1',
          scanReceiptSha256: 'c'.repeat(64),
          manifestSha256:
            '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd',
        }
      : {}),
  };
  const plan = {
    planId: f.planId,
    runId: f.runId,
    status: 'PROPOSALS_ONLY',
    version: 1,
    isHead: true,
    needsRefresh: false,
    rowCount: candidates.length,
  };
  const rows = candidates.map((candidate) => ({
    candidate,
    ref: {
      ordinal: candidate.ordinal,
      coordinate: candidate.coordinate,
      sourceDigest: 'd'.repeat(64),
      candidateDigest: digest(candidate),
    },
    status: 'NEEDS_MANUAL_REVIEW',
    catalog: null,
    rowConfirmationRef: null,
    exactSkuCandidateCount: 0,
    exactSkuCandidates: [],
    manualDecision: null,
    skuCellCoordinate: candidate.original_cells[0].coordinate,
  }));
  const offers = f.offers.map((known) => ({
    id: known.id,
    state: 'ACTIVE',
    supplierId: randomUUID(),
    supplierName: 'M3 fixture ' + known.currency,
    matchStatus: 'UNMATCHED',
    catalogProductId: null,
    freshness: known.currency === 'CNY' ? 'CURRENT' : 'STALE',
    currentRevision: {
      id: known.revisionId,
      origin: 'MANUAL',
      manufacturerName: 'M3 File Test',
      modification: null,
      modificationEvidence: 'CONFIRMED_NONE',
      originalPartNumber: sources[format].sku,
      currency: known.currency,
      purchaseCost: known.currency === 'CNY' ? '14.25' : '980',
      leadTimeText: known.currency === 'CNY' ? '5 дней' : null,
      sourceObservedAt: '2021-01-02T03:04:05.123456Z',
    },
  }));
  return { f, run, plan, rows, offers };
}
for (const format of ['csv', 'pdf']) {
  test(
    format + ' genuine fixture constants and selected row/offer witness shape',
    () => {
      const { f, run, plan, rows, offers } = inputs(format);
      verifyRun(f, run);
      verifyPlan(f, plan);
      verifyRows(f, rows);
      assert.deepEqual(
        verifyOffers(f, offers).map((x) => x.currency),
        ['CNY', 'RUB'],
      );
    },
  );
  test(
    format +
      ' refuses an unrelated plan, matched row or changed offer evidence',
    () => {
      const { f, plan, rows, offers } = inputs(format);
      assert.throws(() => verifyPlan(f, { ...plan, runId: randomUUID() }));
      assert.throws(() => verifyPlan(f, { ...plan, needsRefresh: true }));
      for (const delta of [
        { exactSkuCandidateCount: 1 },
        { catalog: {} },
        { ref: { ...rows.at(-1).ref, candidateDigest: 'd'.repeat(64) } },
      ]) {
        const bad = structuredClone(rows);
        Object.assign(bad.at(-1), delta);
        assert.throws(() => verifyRows(f, bad));
      }
      const sibling = structuredClone(rows);
      sibling.at(-1).candidate = rows[1].candidate;
      assert.throws(() => verifyRows(f, sibling));
      assert.throws(() => verifyOffers(f, [offers[0], offers[0]]));
      assert.throws(() =>
        verifyOffers(f, [
          offers[0],
          { ...offers[1], catalogProductId: randomUUID() },
        ]),
      );
      assert.throws(() =>
        verifyOffers(f, [
          offers[0],
          {
            ...offers[1],
            currentRevision: {
              ...offers[1].currentRevision,
              leadTimeText: '5 дней',
            },
          },
        ]),
      );
    },
  );
}
test('ignores neither an unsupported source nor malformed receipt/input', () => {
  const { f, run } = inputs('pdf');
  for (const delta of [
    { format: 'xlsx' },
    { offers: [f.offers[0], f.offers[0]] },
    { runId: f.inquiryId },
    { unknown: true },
  ])
    assert.throws(() => fixture({ ...f, ...delta }));
  assert.throws(() => verifyRun(f, { ...run, scanReceiptSha256: '' }));
  assert.throws(() =>
    verifyRun(f, { ...run, result: { ...run.result, page_count: 16 } }),
  );
});
