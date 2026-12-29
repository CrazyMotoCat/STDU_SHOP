import { describe, expect, it } from 'vitest';
import {
  extendSyntheticProcurement,
  SyntheticProcurementExtensionError,
  type SyntheticProcurementLine,
} from '../src/pricing/synthetic-procurement-extension.js';

function line(
  overrides: Partial<SyntheticProcurementLine> = {},
): SyntheticProcurementLine {
  return {
    occurrenceId: 'original-row-1',
    offerRevisionId: 'synthetic-offer-revision-1',
    quantity: '0.1',
    quantityUnit: 'шт',
    unitPurchaseCost: '0.2',
    purchasePriceUnit: 'шт',
    currency: { kind: 'SYNTHETIC_KNOWN', code: 'RUB' },
    priceBasis: {
      kind: 'SYNTHETIC_KNOWN',
      comparisonKey: 'synthetic-price-basis-1',
    },
    ...overrides,
  };
}

function rejects(
  input: readonly SyntheticProcurementLine[],
  expectedCode: SyntheticProcurementExtensionError['code'],
): void {
  try {
    extendSyntheticProcurement(input);
  } catch (error) {
    expect(error).toBeInstanceOf(SyntheticProcurementExtensionError);
    expect(error).toMatchObject({ code: expectedCode });
    return;
  }
  throw new Error(`Expected rejection: ${expectedCode}`);
}

describe('M5-14A synthetic exact purchase extension', () => {
  it('multiplies and sums decimal strings without rounding or binary floats', () => {
    const a = line();
    const b = line({
      occurrenceId: 'original-row-2',
      quantity: '2.5',
      quantityUnit: 'м',
      purchasePriceUnit: 'м',
      unitPurchaseCost: '4.04',
    });
    const result = extendSyntheticProcurement([a, b]);
    expect(result).toEqual({
      currency: 'RUB',
      priceBasis: 'synthetic-price-basis-1',
      exactPurchaseSubtotal: '10.12',
      lines: [
        {
          ...a,
          currency: 'RUB',
          priceBasis: 'synthetic-price-basis-1',
          extendedPurchaseAmount: '0.02',
        },
        {
          ...b,
          currency: 'RUB',
          priceBasis: 'synthetic-price-basis-1',
          extendedPurchaseAmount: '10.1',
        },
      ],
    });
  });

  it('keeps exact integers beyond Number.MAX_SAFE_INTEGER', () => {
    const result = extendSyntheticProcurement([
      line({ quantity: '9007199254740993', unitPurchaseCost: '3' }),
      line({
        occurrenceId: 'original-row-2',
        quantity: '1',
        unitPurchaseCost: '0.25',
      }),
    ]);
    expect(result.lines.map((l) => l.extendedPurchaseAmount)).toEqual([
      '27021597764222979',
      '0.25',
    ]);
    expect(result.exactPurchaseSubtotal).toBe('27021597764222979.25');
  });

  it('preserves all permitted digits in very long decimal multiplication', () => {
    const tiny = '0.' + '0'.repeat(61) + '1';
    const result = extendSyntheticProcurement([
      line({ quantity: tiny, unitPurchaseCost: tiny }),
      line({
        occurrenceId: 'original-row-2',
        quantity: '9',
        unitPurchaseCost: '9'.repeat(64),
      }),
    ]);
    expect(result.lines[0]?.extendedPurchaseAmount).toBe(
      '0.' + '0'.repeat(123) + '1',
    );
    expect(result.lines[1]?.extendedPurchaseAmount).toBe(
      '8' + '9'.repeat(63) + '1',
    );
    expect(result.exactPurchaseSubtotal).toBe(
      '8' + '9'.repeat(63) + '1.' + '0'.repeat(123) + '1',
    );
  });

  it('canonicalizes exact result only, without choosing a currency scale', () => {
    expect(
      extendSyntheticProcurement([
        line({ quantity: '0.5', unitPurchaseCost: '2' }),
      ]).exactPurchaseSubtotal,
    ).toBe('1');
    expect(
      extendSyntheticProcurement([
        line({ quantity: '0.05', unitPurchaseCost: '0.01' }),
      ]).exactPurchaseSubtotal,
    ).toBe('0.0005');
  });

  it('preserves separate source occurrences of the same selected offer', () => {
    const result = extendSyntheticProcurement([
      line(),
      line({ occurrenceId: 'original-row-2' }),
    ]);
    expect(result.exactPurchaseSubtotal).toBe('0.04');
    expect(result.lines.map((l) => l.occurrenceId)).toEqual([
      'original-row-1',
      'original-row-2',
    ]);
    rejects(
      [line(), line({ offerRevisionId: 'other-offer-revision' })],
      'DUPLICATE_OCCURRENCE',
    );
  });

  it.each([
    '',
    '0',
    '0.0',
    '-1',
    '+1',
    '1.0',
    '01',
    '.1',
    '1.',
    '1e3',
    '1,5',
    ' NaN',
    'Infinity',
    '1\n',
    '１',
    '1'.repeat(65),
    null,
    undefined,
    1,
  ])('rejects invalid or absent exact quantity %s', (value) => {
    rejects([line({ quantity: value as string })], 'INVALID_QUANTITY');
  });

  it.each([
    '0',
    '-0.01',
    '1e-3',
    '1.20',
    '1 ',
    '9'.repeat(65),
    null,
    undefined,
    0.2,
  ])('does not turn unsupported purchase cost %s into a number', (value) => {
    rejects(
      [line({ unitPurchaseCost: value as string })],
      'INVALID_PURCHASE_COST',
    );
  });

  it('requires explicit comparable literal unit and basis', () => {
    rejects([line({ purchasePriceUnit: 'уп' })], 'UNIT_MISMATCH');
    rejects([line({ purchasePriceUnit: '' })], 'INVALID_PRICE_UNIT');
    rejects([line({ quantityUnit: '' })], 'INVALID_QUANTITY_UNIT');
    rejects(
      [line({ priceBasis: { kind: 'SYNTHETIC_KNOWN', comparisonKey: '' } })],
      'INVALID_PRICE_BASIS',
    );
    rejects(
      [
        line(),
        line({
          occurrenceId: 'original-row-2',
          priceBasis: {
            kind: 'SYNTHETIC_KNOWN',
            comparisonKey: 'synthetic-price-basis-2',
          },
        }),
      ],
      'INCOMPATIBLE_PRICE_BASIS',
    );
  });

  it('requires explicit matching currency, without assuming FX or taxes', () => {
    for (const code of ['', 'rub', 'RU\n']) {
      rejects(
        [line({ currency: { kind: 'SYNTHETIC_KNOWN', code } })],
        'INVALID_CURRENCY',
      );
    }
    rejects(
      [
        line(),
        line({
          occurrenceId: 'original-row-2',
          currency: { kind: 'SYNTHETIC_KNOWN', code: 'EUR' },
        }),
      ],
      'INCOMPATIBLE_CURRENCY',
    );
  });

  it('rejects unknown currency or price basis even when a label is supplied', () => {
    rejects([line({ currency: { kind: 'UNKNOWN' } })], 'INVALID_CURRENCY');
    rejects([line({ priceBasis: { kind: 'UNKNOWN' } })], 'INVALID_PRICE_BASIS');
    rejects(
      [
        line({
          currency: {
            kind: 'UNKNOWN',
            code: 'RUB',
          } as SyntheticProcurementLine['currency'],
        }),
      ],
      'INVALID_CURRENCY',
    );
    rejects(
      [
        line({
          priceBasis: {
            kind: 'UNKNOWN',
            comparisonKey: 'basis',
          } as SyntheticProcurementLine['priceBasis'],
        }),
      ],
      'INVALID_PRICE_BASIS',
    );
    rejects(
      [
        line({
          currency: { code: 'RUB' } as SyntheticProcurementLine['currency'],
        }),
      ],
      'INVALID_CURRENCY',
    );
    rejects(
      [
        line({
          priceBasis:
            'UNKNOWN' as unknown as SyntheticProcurementLine['priceBasis'],
        }),
      ],
      'INVALID_PRICE_BASIS',
    );
  });

  it('requires bounded source and selected offer revision references', () => {
    rejects([line({ occurrenceId: '' })], 'INVALID_OCCURRENCE_ID');
    rejects([line({ occurrenceId: ' row ' })], 'INVALID_OCCURRENCE_ID');
    rejects([line({ occurrenceId: 'x'.repeat(257) })], 'INVALID_OCCURRENCE_ID');
    rejects([line({ offerRevisionId: '' })], 'INVALID_OFFER_REVISION_ID');
  });

  it('returns a detached repeatable calculation of explicit scalar values', () => {
    const source = {
      ...line(),
      currency: { kind: 'SYNTHETIC_KNOWN' as const, code: 'RUB' },
      priceBasis: {
        kind: 'SYNTHETIC_KNOWN' as const,
        comparisonKey: 'synthetic-price-basis-1',
      },
      unrelated: 'extra fixture field',
    };
    const previous = extendSyntheticProcurement([source]);
    expect(extendSyntheticProcurement([source])).toEqual(previous);
    expect(previous.lines[0]).not.toHaveProperty('unrelated');
    source.unitPurchaseCost = '2';
    source.currency.code = 'EUR';
    source.priceBasis.comparisonKey = 'synthetic-price-basis-2';
    expect(previous.currency).toBe('RUB');
    expect(previous.priceBasis).toBe('synthetic-price-basis-1');
    expect(previous.lines[0]?.currency).toBe('RUB');
    expect(previous.lines[0]?.priceBasis).toBe('synthetic-price-basis-1');
    expect(previous.exactPurchaseSubtotal).toBe('0.02');
    expect(previous.lines[0]?.unitPurchaseCost).toBe('0.2');
    expect(extendSyntheticProcurement([source]).exactPurchaseSubtotal).toBe(
      '0.2',
    );
    expect(Object.isFrozen(previous)).toBe(true);
    expect(Object.isFrozen(previous.lines)).toBe(true);
    expect(Object.isFrozen(previous.lines[0])).toBe(true);
  });

  it('handles a large bounded independent fixture and rejects empty/oversize input', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      line({ occurrenceId: `original-row-${i}` }),
    );
    const result = extendSyntheticProcurement(rows);
    expect(result.lines).toHaveLength(10_000);
    expect(result.exactPurchaseSubtotal).toBe('200');
    rejects(
      [...rows, line({ occurrenceId: 'one-more-row' })],
      'INVALID_LINE_COUNT',
    );
    rejects([], 'INVALID_LINE_COUNT');
    rejects([null as unknown as SyntheticProcurementLine], 'INVALID_LINE');
  });
});
