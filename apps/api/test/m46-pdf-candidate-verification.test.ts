import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  expectedSealedPdfExtraction,
  PDF_OVERLAP_WARNING,
  PDF_TEXT_PROFILE,
  sealedPdfSource,
  validateSealedPdfExtraction,
  type PdfVerifiedSource,
} from '../src/specification-admission/pdf-candidate-verification.js';
import {
  canonicalDigest,
  type SourceExtraction,
} from '../src/specifications/specification-match-types.js';
import { PROCESS_POLICY } from '../src/specification-admission/profile.js';

// Independently reconstruct only the two sealed generated recipes in the test.
// This is not a parser and never supplies production result bytes.
// CPython's pinned zlib encoding is part of the exact sealed *bytes*. Node's
// own zlib implementation may choose different valid compressed framing; use
// these small synthetic compressed payloads only to reconstruct the fixtures.
const pinnedFlate: Readonly<Record<string, string>> = {
  '0:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjDM11DYFyRnqGRqZAuiC5GKzENYQLAKfLFVg=',
  '1:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjDC10DYByRnqGRqZAuiC5GKzENYQLAKfNFVg=',
  '2:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjDC11DYFyJnqGRqZAuiC5GKzENYQLAKgjFVw=',
  '3:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjAx0DYByJnqGRqZAuiC5GKzENYQLAKdFFVM=',
  '4:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjAx1DYFyZnqGRqZAuiC5GKzENYQLAKebFVc=',
  '5:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjIx0DYByZnqGRqZAuiC5GKzENYQLAKedFVc=',
  '6:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjIx1DYFyFnqGRqZAuiC5GKzENYQLAKfzFVs=',
  '7:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjEx0DYByFnqGRqZAuiC5GKzENYQLAKf1FVs=',
  '8:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjEx1DYFyhgZ6hkamQEZBcjFYjWsIFwC79BWG',
  '9:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjMx0DYByhgZ6hkamQEZBcjFYjWsIFwC79hWG',
  '10:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjMx1DYFyhkZ6hkamQEZBcjFYjWsIFwC8ThWK',
  '11:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjCx0DYByhkZ6hkamQEZBcjFYjWsIFwC8UBWK',
  '12:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjCx1DYFyhiZ6hkamQEZBcjFYjWsIFwC8qBWO',
  '13:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjA10DYByhiZ6hkamQEZBcjFYjWsIFwC7wRWF',
  '14:1':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjA11DYFyhmZ6hkamQEZBcjFYjWsIFwC8GRWJ',
  '15:0':
    'eJxzClHQdzNUMDRSCElTMDZSMDcwUAhJUdAI9g5VqFEIDHX0C/EMiQQyQ/08QzQVQrIUDBR0DS3AanwjjI10DYByhmZ6hkamQEZBcjFYjWsIFwC8GxWJ',
};
function fixture(pages: number, width: number) {
  const objects: Buffer[] = [
    Buffer.alloc(0),
    Buffer.alloc(0),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  const kids: string[] = [];
  for (let page = 0; page < pages; page++) {
    const id = objects.length + 1;
    kids.push(`${id} 0 R`);
    const refs = Array.from(
      { length: width },
      (_, index) => `${id + index + 1} 0 R`,
    ).join(' ');
    objects.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${width === 1 ? refs : `[${refs}]`} >>`,
      ),
    );
    for (let stream = 0; stream < width; stream++) {
      const decoded = Buffer.from(
        `BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td (MX${page + 17}-${stream} | ${page + stream + 1}.125 | pcs) Tj ET\n`,
      );
      const compressed = (page + stream) % 2 !== 0;
      const raw = compressed
        ? Buffer.from(pinnedFlate[`${page}:${stream}`]!, 'base64')
        : decoded;
      objects.push(
        Buffer.concat([
          Buffer.from(
            `<< /Length ${raw.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`,
          ),
          raw,
          Buffer.from('\nendstream'),
        ]),
      );
    }
  }
  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = Buffer.from(
    `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`,
  );
  const parts: Buffer[] = [
    Buffer.from('%PDF-1.4\n%'),
    Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 10]),
  ];
  let length = parts.reduce((n, b) => n + b.length, 0);
  const offsets: number[] = [];
  for (const [index, raw] of objects.entries()) {
    offsets.push(length);
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      raw,
      Buffer.from('\nendobj\n'),
    ]);
    parts.push(part);
    length += part.length;
  }
  const count = objects.length + 1;
  parts.push(
    Buffer.from(
      `xref\n0 ${count}\n0000000000 65535 f \n${offsets.map((o) => `${o.toString().padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
const specs = [
  {
    pages: 2,
    width: 1,
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    digest: '5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2',
  },
  {
    pages: 16,
    width: 2,
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    digest: 'e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb',
  },
] as const;
const runId = '12345678-1234-4234-9234-123456789abc';
function source(sha: string, size: number): PdfVerifiedSource {
  return {
    documentId: '12345678-1234-4234-9234-123456789abd',
    inquiryId: '12345678-1234-4234-9234-123456789abe',
    mime: 'application/pdf',
    size,
    sha256: sha,
    policy: PROCESS_POLICY,
    profile: PDF_TEXT_PROFILE,
  };
}
const invalid = 'SPECIFICATION_PDF_PARSER_RESPONSE_INVALID';
type Mutable<T> = T extends readonly (infer U)[]
  ? Mutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T;
type MutableResult = Mutable<SourceExtraction> & { extra?: string };

describe('sealed synthetic PDF independent projection (no admission)', () => {
  it('exact both fixture bytes and independently calculated full projection digests', () => {
    for (const spec of specs) {
      const bytes = fixture(spec.pages, spec.width);
      expect(bytes.length).toBe(spec.size);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(spec.sha);
      const expected = expectedSealedPdfExtraction(spec.sha, spec.size);
      expect(canonicalDigest(expected)).toBe(spec.digest);
      expect(expected.candidates).toHaveLength(spec.pages * spec.width * 2);
      expect(expected.warnings).toEqual(
        spec.width === 2 ? [PDF_OVERLAP_WARNING] : [],
      );
      const actual = structuredClone(expected);
      expect(
        validateSealedPdfExtraction(
          runId,
          bytes,
          source(spec.sha, spec.size),
          actual,
        ),
      ).toBe(actual);
    }
  });
  it('no arbitrary structurally valid or MIME-only source, no profile substitution', () => {
    const spec = specs[0];
    const bytes = fixture(spec.pages, spec.width);
    const meta = source(spec.sha, spec.size);
    const changed = Buffer.from(bytes);
    const pos = changed.indexOf('MX17-0');
    expect(pos).toBeGreaterThan(0);
    changed.write('MX99-0', pos, 'ascii');
    const changedSha = createHash('sha256').update(changed).digest('hex');
    for (const [data, altered] of [
      [changed, meta],
      [changed, source(changedSha, changed.length)],
      [bytes, { ...meta, profile: 'CSV-ASCII-1' }],
      [bytes, { ...meta, mime: 'text/csv' }],
      [bytes, { ...meta, size: 1 }],
      [Buffer.concat([bytes, Buffer.from('x')]), meta],
    ] as const) {
      expect(() => sealedPdfSource(data, altered as PdfVerifiedSource)).toThrow(
        invalid,
      );
    }
  });
  it('refuses fabricated parsed fields, whitespace, page order, overlap warning, omissions', () => {
    const spec = specs[1];
    const bytes = fixture(spec.pages, spec.width);
    const meta = source(spec.sha, spec.size);
    const expected = expectedSealedPdfExtraction(spec.sha, spec.size);
    // JSON serialization simulates the parser wire and gives explicitly mutable
    // test records; implementation returns only an exact verified response.
    for (const mutate of [
      (x: MutableResult) => x.candidates.pop(),
      (x: MutableResult) => x.candidates.reverse(),
      (x: MutableResult) => {
        x.candidates[1]!.coordinate.page = 2;
      },
      (x: MutableResult) => {
        x.candidates[1]!.parsed_fields.quantity_decimal = '99.125';
      },
      (x: MutableResult) => {
        x.candidates[1]!.original_cells[1]!.value = '1.125';
      },
      (x: MutableResult) => {
        x.warnings = [];
        x.status = 'CANDIDATES_ONLY';
      },
      (x: MutableResult) => {
        x.original.format = 'CSV';
      },
      (x: MutableResult) => {
        x.extra = 'CLEAN';
      },
    ]) {
      const bad = JSON.parse(JSON.stringify(expected)) as MutableResult;
      mutate(bad);
      expect(() =>
        validateSealedPdfExtraction(runId, bytes, meta, bad),
      ).toThrow(invalid);
    }
  });
});
