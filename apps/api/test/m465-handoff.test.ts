// Pure input and persisted-projection boundary tests only. These invented DTOs
// are not approvals, receipt authority, source qualification or live evidence.
import { describe, expect, it } from 'vitest';
import { isolatedTechnicalHandoff } from '../src/specification-admission/profile.js';
import {
  checkedHandoff,
  handoffCommand,
  handoffVersion,
} from '../src/specifications/handoff.dto.js';
import { canonicalDigest } from '../src/specifications/specification-match-types.js';
const id = (n: number) =>
  `46000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const h = 'a'.repeat(64),
  other = 'b'.repeat(64);
const command = {
  revisionId: id(1),
  revisionDigest: h,
  planId: id(2),
  eventHeadDigest: other,
  inquiryVersion: 3,
};
function body() {
  return {
    schema: 'R1-013-technical-handoff-isolated-v1',
    scope: 'SINGLE_EXTRACTION_RUN',
    wholeInquiryCoverage: 'NOT_ESTABLISHED',
    eligibleForQuote: false,
    handoffId: id(3),
    inquiryId: id(4),
    inquiryVersion: 3,
    runId: id(5),
    documentId: id(6),
    source: {
      sha256: h,
      sizeBytes: 47,
      format: 'CSV',
      profile: 'CSV-ASCII-1',
      policy: 'spec-processing-v1',
      extractionDigest: other,
      candidateCount: 3,
    },
    planId: id(2),
    planDigest: h,
    catalogDigest: h,
    revisionId: id(1),
    revisionNumber: 2,
    revisionDigest: h,
    approvalEventDigest: h,
    eventHeadDigest: other,
    eventSequence: 6,
    issuedAt: '2026-12-29T05:30:00.123Z',
    lines: [
      {
        ordinal: 2,
        rowRefDigest: h,
        candidateDigest: other,
        originGroupId: null,
        productId: id(7),
        productRevisionId: id(8),
        quantityDecimal: '1.2300',
        unitLiteral: 'pcs',
      },
    ],
  };
}
const seal = (value: ReturnType<typeof body>) => ({
  ...value,
  handoffDigest: canonicalDigest(value),
});
describe('isolated technical-only handoff boundary', () => {
  it('refuses missing flags, production and a PDF-controlled installation', () => {
    const env = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      M46_ISOLATED_SCAN: 'v1',
      M46_HANDOFF_ISOLATED: 'v1',
    };
    expect(isolatedTechnicalHandoff(env)).toBe(true);
    for (const bad of [
      { ...env, M46_HANDOFF_ISOLATED: undefined },
      { ...env, APP_ENV: 'production' },
      { ...env, NODE_ENV: 'production' },
      { ...env, M46_PDF_DB_DRY: 'synthetic-observation-only' },
      { ...env, M46_PDF_DB_CONTRACT_TEST: 'controlled-db-only' },
    ])
      expect(isolatedTechnicalHandoff(bad)).toBe(false);
  });
  it('strictly validates exact expected head/revision/version command', () => {
    expect(handoffCommand(command)).toEqual(command);
    expect(handoffVersion('"1"')).toBe(1);
    expect(handoffVersion('"128"')).toBe(128);
    for (const bad of [0, '1', '"0"', '"129"', '"01"', '"1", "2"', undefined])
      expect(() => handoffVersion(bad)).toThrow();
    for (const bad of [
      null,
      [],
      { ...command, eligibleForQuote: true },
      { ...command, revisionDigest: 'invalid' },
      { ...command, revisionId: 'invalid' },
      { ...command, eventHeadDigest: null },
      { ...command, inquiryVersion: '3' },
      { ...command, inquiryVersion: 0 },
    ])
      expect(() => handoffCommand(bad)).toThrow();
  });
  it('preserves the full fixed decimal and literal unit, no rounding or aggregate', () => {
    const v = body();
    v.lines[0]!.quantityDecimal = '1'.repeat(96) + '.' + '0'.repeat(95) + '1';
    v.lines[0]!.unitLiteral = 'шт';
    const result = checkedHandoff(seal(v));
    expect(result.lines[0]!.quantityDecimal).toHaveLength(193);
    expect(result.lines[0]!.unitLiteral).toBe('шт');
    expect(result.eligibleForQuote).toBe(false);
    expect(result.wholeInquiryCoverage).toBe('NOT_ESTABLISHED');
  });
  it('rejects closed-shape leaks, forged scope or digest and altered line bounds', () => {
    const valid = seal(body());
    expect(checkedHandoff(valid)).toEqual(valid);
    expect(() => checkedHandoff({ ...valid, handoffDigest: other })).toThrow();
    for (const value of [
      { ...body(), eligibleForQuote: true },
      { ...body(), scope: 'WHOLE_INQUIRY' },
      { ...body(), wholeInquiryCoverage: 'ESTABLISHED' },
      { ...body(), actorId: id(5) },
      { ...body(), source: { ...body().source, originalText: 'raw' } },
      { ...body(), lines: [{ ...body().lines[0]!, technicalNote: 'private' }] },
      { ...body(), lines: [{ ...body().lines[0]!, quantityDecimal: '0.00' }] },
      { ...body(), lines: [{ ...body().lines[0]!, quantityDecimal: '1e2' }] },
      {
        ...body(),
        lines: [{ ...body().lines[0]!, unitLiteral: '\u200b=FORMULA' }],
      },
      { ...body(), lines: [{ ...body().lines[0]!, ordinal: 4 }] },
      { ...body(), lines: [body().lines[0]!, body().lines[0]!] },
      { ...body(), lines: [] },
      { ...body(), source: { ...body().source, profile: 'PDF-TEXT-1' } },
    ])
      expect(() =>
        checkedHandoff({ ...value, handoffDigest: canonicalDigest(value) }),
      ).toThrow();
  });
});
