// Pure fixture-validation tests; no HTTP, scan, processing grant, server
// receipt, catalogue publication or manual approval is simulated as accepted.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  expectedCandidates,
  canonical,
  digest,
  fixtureRun,
  originDigest,
  physicalOrigin,
  manualBody,
} from './m46-pdf-technical-http.mjs';
const root = fileURLToPath(
  new URL('../services/m46-pdf-profile/', import.meta.url),
);
function independent(pages) {
  // Actual previously-reviewed independent deterministic recipe gives exact
  // physical metadata, not a fake processing result or authority assertion.
  const script = `import json\nfrom verifier.fixtures import EXPECTED,generate,digest\nid=next(k for k in EXPECTED if generate(k).pages==${pages})\nf=generate(id);size,sha=EXPECTED[id]\nprint(json.dumps({'pages':f.pages,'size':size,'sha':sha,'manifest':[{'ordinal':n,'object_id':m.object_id,'page':m.page,'raw_offset':m.offset,'raw_size':len(m.raw),'raw_sha':digest(m.raw),'decoded_size':len(m.decoded),'decoded_sha':digest(m.decoded)} for n,m in enumerate(f.members,1)]}))`;
  const fixture = JSON.parse(
    execFileSync('python3', ['-B', '-c', script], {
      cwd: root,
      encoding: 'utf8',
    }),
  );
  const manifest = {
    profile: 'PDF-TEXT-1',
    original_sha256: fixture.sha,
    original_size: fixture.size,
    pages: fixture.pages,
    original_reply: 'NO_DETECTION',
    streams: fixture.manifest.map((m) => ({
      object_id: m.object_id,
      page: m.page,
      raw_offset: m.raw_offset,
      raw_size: m.raw_size,
      raw_sha256: m.raw_sha,
      decoded_size: m.decoded_size,
      decoded_sha256: m.decoded_sha,
      scanner_reply: 'NO_DETECTION',
    })),
  };
  return {
    inquiryId: randomUUID(),
    documentId: randomUUID(),
    runId: randomUUID(),
    fixture,
    receiptSha: 'a'.repeat(64),
    manifestSha: digest(manifest),
  };
}
test('closed exact physical two sealed fixture recipes and all ordinal origins including headers', () => {
  for (const pages of [2, 16]) {
    const run = independent(pages);
    assert.equal(fixtureRun(run, pages), run);
    const rows = expectedCandidates(pages);
    assert.equal(rows.length, pages === 2 ? 4 : 64);
    assert.equal(
      new Set(
        rows
          .filter((r) => r.row_kind === 'DATA')
          .map((r) => r.parsed_fields.sku),
      ).size,
      pages === 2 ? 2 : 32,
    );
    assert.equal(
      originDigest(run),
      pages === 2
        ? '19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff'
        : '5e69b1da2031c3edeee7c74d08739d4a58ea1794a5c8906bac56a3ca5f7c4e18',
    );
    for (const row of rows) {
      const o = physicalOrigin(run, row.ordinal);
      assert.equal(o.page, row.coordinate.page);
      assert.equal(o.rowStart, row.coordinate.row_start);
      assert.equal(o.rowEnd, row.coordinate.row_end);
      assert.equal(o.streamOrdinal, Math.floor((row.ordinal - 1) / 2) + 1);
    }
    const corrupt = structuredClone(run);
    corrupt.fixture.manifest[0].raw_sha = 'b'.repeat(64);
    assert.throws(() => fixtureRun(corrupt, pages));
    assert.throws(() =>
      fixtureRun({ ...run, manifestSha: '0'.repeat(64) }, pages),
    );
    assert.throws(() => fixtureRun({ ...run, sourceKey: 'unexpected' }, pages));
  }
});
test('manual row confirmation retains exact literal whitespace and no duplicate aggregation', () => {
  const rows = expectedCandidates(2);
  assert.deepEqual(
    rows
      .filter((r) => r.row_kind === 'DATA')
      .map((r) => [
        r.ordinal,
        r.parsed_fields.sku,
        r.parsed_fields.quantity_decimal,
        r.original_cells[2].value,
      ]),
    [
      [2, 'MX17-0', '1.125', ' pcs'],
      [4, 'MX18-0', '2.125', ' pcs'],
    ],
  );
  for (const r of rows.filter((r) => r.row_kind === 'DATA')) {
    const product = {
      sku: r.parsed_fields.sku,
      id: randomUUID(),
      revisionId: randomUUID(),
    };
    const decision = manualBody(
      { ref: { candidateDigest: digest(r) } },
      r,
      product,
    );
    assert.equal(decision.ordinal, r.ordinal);
    assert.equal(decision.confirmedUnitLiteral, ' pcs');
    assert.equal(decision.modificationEvidence, 'CONFIRMED_NONE');
    assert.equal(decision.kind, 'MANUAL_IDENTIFICATION');
    const altered = structuredClone(r);
    altered.original_cells[2].value = 'pcs';
    assert.throws(() =>
      manualBody({ ref: { candidateDigest: digest(r) } }, altered, product),
    );
  }
  assert.equal(
    canonical({ z: 1, a: [3, ' pcs'] }),
    ' {"a":[3," pcs"],"z":1}'.trimStart(),
  );
});
