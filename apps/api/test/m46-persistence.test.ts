import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { narrowCsvDecimal } from '../src/specification-admission/csv-candidate-verification.js';
import { validatePersistableExtraction } from '../src/specification-admission/specification-parser.js';
import type { VerifiedSource } from '../src/specification-admission/processing-broker.js';
import type { SourceExtraction } from '../src/specifications/specification-match-types.js';

type Fixture = { name: string; text: string; extraction: SourceExtraction };
const fixtures = JSON.parse(
  readFileSync(
    new URL('./fixtures/m46-persistence-extraction.json', import.meta.url),
    'utf8',
  ),
) as Fixture[];
function testInput(f: Fixture) {
  const bytes = Buffer.from(f.text, 'ascii');
  const source: VerifiedSource = {
    documentId: randomUUID(),
    inquiryId: randomUUID(),
    mime: 'text/csv',
    policy: 'spec-processing-v1',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const run = randomUUID();
  return {
    bytes,
    source,
    run,
    accept: (value: unknown) =>
      validatePersistableExtraction(run, bytes, source, value),
  };
}
describe('M4.6.2 exact original candidate projection', () => {
  it.each(fixtures)(
    'strict runtime verifies actual Python $name projection',
    (f) => {
      expect(testInput(f).accept(f.extraction)).toEqual(f.extraction);
    },
  );
  const positive = fixtures.find((f) => f.name === 'positive')!;
  const warning = fixtures.find((f) => f.name === 'warning')!;
  const rejectMutation = (
    fixture: Fixture,
    mutate: (value: Record<string, unknown>) => void,
  ) => {
    const value = JSON.parse(JSON.stringify(fixture.extraction)) as Record<
      string,
      unknown
    >;
    mutate(value);
    expect(() => testInput(fixture).accept(value)).toThrow(
      'SPECIFICATION_PARSER_RESPONSE_INVALID',
    );
  };
  function row(value: Record<string, unknown>, n = 1) {
    return (value.candidates as Record<string, unknown>[])[n]!;
  }
  it.each([
    ['sku', 'ForgedSKU'],
    ['quantity_decimal', '999'],
    ['unit', 'kg'],
    ['name', 'invented'],
    ['notes', 'hidden'],
  ])(
    'rejects forged parsed %s despite matching exact original hash, raw fields and coordinates',
    (field, value) => {
      rejectMutation(positive, (p) => {
        (row(p).parsed_fields as Record<string, unknown>)[field!] = value;
      });
    },
  );
  it('rejects parser claim with a dropped row or altered physical line', () => {
    rejectMutation(positive, (p) => {
      (p.candidates as unknown[]).pop();
    });
    rejectMutation(positive, (p) => {
      row(p).original_text = 'MX17,1.125,pcs';
    });
    rejectMutation(positive, (p) => {
      (row(p).original_cells as Record<string, unknown>[])[1]!.value = '100';
    });
  });
  it('rejects suppressed warning, forged CANDIDATES_ONLY or changed confidence', () => {
    rejectMutation(warning, (p) => {
      row(p).warnings = [];
    });
    rejectMutation(warning, (p) => {
      p.status = 'CANDIDATES_ONLY';
      p.warnings = [];
      row(p).warnings = [];
      row(p).mapping_confidence = 'EXPLICIT_COLUMNS';
    });
    rejectMutation(positive, (p) => {
      row(p).mapping_confidence = 'PARTIAL';
    });
    rejectMutation(positive, (p) => {
      p.status = 'NEEDS_MANUAL_REVIEW';
      p.warnings = ['UNKNOWN'];
    });
  });
  it('rejects stale exact-original identity and foreign format', () => {
    const i = testInput(positive);
    expect(() =>
      validatePersistableExtraction(
        i.run,
        Buffer.from(warning.text),
        i.source,
        positive.extraction,
      ),
    ).toThrow();
    rejectMutation(positive, (p) => {
      (p.original as Record<string, unknown>).format = 'PDF';
    });
    rejectMutation(positive, (p) => {
      (p.original as Record<string, unknown>).sha256 = '0'.repeat(64);
    });
  });
  it.each([
    ['001.2300e+1', '12.300'],
    ['0.00e+1', '0.0'],
    ['01e2', '100'],
    ['01e-3', '0.001'],
    ['1e101', null],
    ['1e-101', null],
    ['not-a-number', null],
    ['3.000', '3.000'],
    ['200.', '200'],
  ])('decimal %s exact independent projection %s', (input, expected) =>
    expect(narrowCsvDecimal(input!)).toBe(expected),
  );
});
