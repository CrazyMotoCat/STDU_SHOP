import { describe, expect, it } from 'vitest';
import {
  roundSyntheticLine,
  SyntheticLineRoundingError,
  type SyntheticLineRoundingInput,
} from '../src/pricing/synthetic-line-rounding.js';
import { extendSyntheticProcurement } from '../src/pricing/synthetic-procurement-extension.js';

type Profile = SyntheticLineRoundingInput['profile'];

function input(
  overrides: Partial<SyntheticLineRoundingInput> = {},
  profile: Partial<Profile> = {},
): SyntheticLineRoundingInput {
  return {
    occurrenceId: 'fixture-line-1',
    exactAuthoritativeAmount: '1.005',
    currency: { kind: 'SYNTHETIC_KNOWN', code: 'RUB' },
    ...overrides,
    profile: {
      versionId: 'fictional-profile-v1',
      currency: { kind: 'SYNTHETIC_KNOWN', code: 'RUB' },
      scale: 2,
      roundingMode: 'HALF_UP',
      treatment: { kind: 'SYNTHETIC_NOT_CHARGED', reason: 'fixture-only' },
      ...profile,
    },
  };
}

function rejects(
  value: SyntheticLineRoundingInput,
  code: SyntheticLineRoundingError['code'],
): void {
  try {
    roundSyntheticLine(value);
  } catch (error) {
    expect(error).toBeInstanceOf(SyntheticLineRoundingError);
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error(`Expected rejection: ${code}`);
}

describe('M5-14B-R proposed synthetic line rounding', () => {
  it.each([
    ['1.005', '1.01', '1.00'],
    ['1.015', '1.02', '1.02'],
    ['1.00500000000000000000000001', '1.01', '1.01'],
    ['1.00499999999999999999999999', '1.00', '1.00'],
    ['0.005', '0.01', '0.00'],
    [
      '9999999999999999999999999999.995',
      '10000000000000000000000000000.00',
      '10000000000000000000000000000.00',
    ],
  ])(
    'rounds exact half and near-half %s without number conversion',
    (amount, up, even) => {
      expect(
        roundSyntheticLine(
          input(
            { exactAuthoritativeAmount: amount },
            { roundingMode: 'HALF_UP' },
          ),
        ).roundedAuthority,
      ).toBe(up);
      expect(
        roundSyntheticLine(
          input(
            { exactAuthoritativeAmount: amount },
            { roundingMode: 'HALF_EVEN' },
          ),
        ).roundedAuthority,
      ).toBe(even);
    },
  );

  it('uses the rounded authoritative base before deriving the synthetic component', () => {
    // At a fractional rate of 1, calculating from unrounded base 1.005
    // under HALF_UP would also yield 1.01. Use 0.5 to distinguish order:
    // rounded base 1.01 -> exact secondary 0.505 -> 0.51; raw base would
    // produce 0.5025 -> 0.50.
    const result = roundSyntheticLine(
      input(
        {},
        {
          treatment: { kind: 'SYNTHETIC_ADDED', rateFraction: '0.5' },
        },
      ),
    );
    expect(result).toMatchObject({
      authority: 'BASE',
      exactAuthoritativeAmount: '1.005',
      roundedAuthority: '1.01',
      base: '1.01',
      component: '0.51',
      total: '1.52',
    });
  });

  it('rounds the derived component and reconciles the authoritative full sum', () => {
    const even = roundSyntheticLine(
      input(
        { exactAuthoritativeAmount: '1.01' },
        {
          roundingMode: 'HALF_EVEN',
          treatment: { kind: 'SYNTHETIC_INCLUDED', rateFraction: '1' },
        },
      ),
    );
    const up = roundSyntheticLine(
      input(
        { exactAuthoritativeAmount: '1.01' },
        {
          roundingMode: 'HALF_UP',
          treatment: { kind: 'SYNTHETIC_INCLUDED', rateFraction: '1' },
        },
      ),
    );
    expect(even).toMatchObject({
      authority: 'TOTAL',
      total: '1.01',
      component: '0.50',
      base: '0.51',
    });
    expect(up).toMatchObject({
      authority: 'TOTAL',
      total: '1.01',
      component: '0.51',
      base: '0.50',
    });
  });

  it('keeps charged zero distinct from explicit no charge', () => {
    const zero = roundSyntheticLine(
      input(
        {},
        {
          treatment: { kind: 'SYNTHETIC_ADDED', rateFraction: '0' },
        },
      ),
    );
    expect(zero).toMatchObject({
      treatment: 'SYNTHETIC_ADDED',
      rateFraction: '0',
      noChargeReason: null,
      component: '0.00',
    });
    const noCharge = roundSyntheticLine(input());
    expect(noCharge).toMatchObject({
      treatment: 'SYNTHETIC_NOT_CHARGED',
      rateFraction: null,
      noChargeReason: 'fixture-only',
      authority: 'BASE_AND_TOTAL',
      base: '1.01',
      component: '0.00',
      total: '1.01',
    });
  });

  it('respects explicit configured scales, including zero and long scales', () => {
    expect(
      roundSyntheticLine(
        input(
          { exactAuthoritativeAmount: '3.5' },
          {
            scale: 0,
            roundingMode: 'HALF_EVEN',
          },
        ),
      ).total,
    ).toBe('4');
    expect(roundSyntheticLine(input({}, { scale: 3 })).total).toBe('1.005');
    expect(
      roundSyntheticLine(
        input({ exactAuthoritativeAmount: '0' }, { scale: 64 }),
      ).total,
    ).toBe('0.' + '0'.repeat(64));
  });

  it('accepts 14A exact output string only as a numeric fixture value', () => {
    const procurement = extendSyntheticProcurement([
      {
        occurrenceId: 'fixture-origin',
        offerRevisionId: 'fictional-offer',
        quantity: '0.1',
        quantityUnit: 'unit',
        unitPurchaseCost: '0.2',
        purchasePriceUnit: 'unit',
        currency: { kind: 'SYNTHETIC_KNOWN', code: 'RUB' },
        priceBasis: { kind: 'SYNTHETIC_KNOWN', comparisonKey: 'fixture-basis' },
      },
    ]);
    // Test numerical compatibility only; no procurement-to-sale conversion.
    expect(
      roundSyntheticLine(
        input({
          exactAuthoritativeAmount: procurement.exactPurchaseSubtotal,
        }),
      ).total,
    ).toBe('0.02');
  });

  it('preserves explicit precision at very large amounts', () => {
    const result = roundSyntheticLine(
      input(
        { exactAuthoritativeAmount: '9007199254740993.25' },
        {
          treatment: { kind: 'SYNTHETIC_ADDED', rateFraction: '0.2' },
        },
      ),
    );
    expect(result).toMatchObject({
      base: '9007199254740993.25',
      component: '1801439850948198.65',
      total: '10808639105689191.90',
    });
  });

  it.each([
    '',
    '-1',
    '+1',
    '1.0',
    '01',
    '1e3',
    '.1',
    '1\n',
    '9'.repeat(257),
    null,
    undefined,
    0.1,
  ])('rejects absent, unbounded or noncanonical amount %s', (value) =>
    rejects(
      input({ exactAuthoritativeAmount: value as string }),
      'INVALID_AMOUNT',
    ),
  );

  it.each([
    '',
    '-0.1',
    '0.10',
    '1e-1',
    '1\n',
    '9'.repeat(65),
    null,
    undefined,
    0.1,
  ])('rejects absent, unbounded or noncanonical rate %s', (value) =>
    rejects(
      input(
        {},
        {
          treatment: {
            kind: 'SYNTHETIC_INCLUDED',
            rateFraction: value as string,
          },
        },
      ),
      'INVALID_RATE',
    ),
  );

  it.each([-1, 0.5, 65, NaN, Infinity, undefined, '2'])(
    'requires explicit valid scale %s',
    (scale) => rejects(input({}, { scale: scale as number }), 'INVALID_SCALE'),
  );

  it('rejects unknown mode, unknown treatment or absent/contradictory declarations', () => {
    rejects(input({}, { roundingMode: undefined }), 'INVALID_ROUNDING_MODE');
    rejects(
      input({}, { roundingMode: 'HALF_DOWN' as Profile['roundingMode'] }),
      'INVALID_ROUNDING_MODE',
    );
    rejects(input({}, { treatment: { kind: 'UNKNOWN' } }), 'INVALID_TREATMENT');
    rejects(input({}, { treatment: undefined }), 'INVALID_TREATMENT');
    rejects(
      input({}, { treatment: { kind: 'SYNTHETIC_NOT_CHARGED', reason: '' } }),
      'INVALID_NO_CHARGE_REASON',
    );
    rejects(
      input(
        {},
        {
          treatment: {
            kind: 'SYNTHETIC_NOT_CHARGED',
            reason: 'fixture',
            rateFraction: '0',
          } as Profile['treatment'],
        },
      ),
      'INVALID_TREATMENT',
    );
  });

  it('requires known currency labels and exact same currency', () => {
    rejects(input({ currency: { kind: 'UNKNOWN' } }), 'INVALID_CURRENCY');
    rejects(input({}, { currency: { kind: 'UNKNOWN' } }), 'INVALID_CURRENCY');
    rejects(
      input({ currency: { kind: 'SYNTHETIC_KNOWN', code: 'rub' } }),
      'INVALID_CURRENCY',
    );
    rejects(
      input({}, { currency: { kind: 'SYNTHETIC_KNOWN', code: 'EUR' } }),
      'CURRENCY_MISMATCH',
    );
  });

  it('does not silently fill missing profile version or source reference', () => {
    rejects(input({ occurrenceId: '' }), 'INVALID_OCCURRENCE');
    rejects(input({}, { versionId: '' }), 'INVALID_PROFILE_VERSION');
  });

  it('returns a detached repeatable snapshot of explicit profile values', () => {
    const treatment = { kind: 'SYNTHETIC_ADDED' as const, rateFraction: '0.5' };
    const source = input({}, { treatment });
    const before = roundSyntheticLine(source);
    expect(roundSyntheticLine(source)).toEqual(before);
    treatment.rateFraction = '1';
    expect(before.rateFraction).toBe('0.5');
    expect(before.total).toBe('1.52');
    expect(roundSyntheticLine(source).total).toBe('2.02');
    expect(Object.isFrozen(before)).toBe(true);
  });

  it('always reconciles one rounded line in integral units with an added or included fixture component', () => {
    const rates = ['0', '0.03', '0.5', '7'];
    const amounts = ['0', '0.005', '1.015', '312.767', '9999999999999999.995'];
    for (const kind of ['SYNTHETIC_ADDED', 'SYNTHETIC_INCLUDED'] as const) {
      for (const roundingMode of ['HALF_UP', 'HALF_EVEN'] as const) {
        for (const rateFraction of rates) {
          for (const exactAuthoritativeAmount of amounts) {
            const result = roundSyntheticLine(
              input(
                { exactAuthoritativeAmount },
                {
                  treatment: { kind, rateFraction },
                  roundingMode,
                },
              ),
            );
            const units = (s: string) => BigInt(s.replace('.', ''));
            expect(units(result.base) + units(result.component)).toBe(
              units(result.total),
            );
            expect(result.roundedAuthority).toBe(
              kind === 'SYNTHETIC_ADDED' ? result.base : result.total,
            );
            expect(units(result.base)).toBeGreaterThanOrEqual(0n);
          }
        }
      }
    }
  });
});
