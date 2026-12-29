/**
 * M5-14B-R: a fixture-only arithmetic candidate for line rounding.
 *
 * The owner chose line rounding with explicit HALF_UP/HALF_EVEN. The exact
 * sequence below (round authority first, then its derived component) is a
 * testable working-contract proposal, NOT a determination of actual tax rules.
 * No currency conversion, eligibility, authorization, price selection, or
 * real seller/profile lookup is performed. No provider/route is registered.
 */
type SyntheticCurrency =
  | Readonly<{ kind: 'SYNTHETIC_KNOWN'; code: string }>
  | Readonly<{ kind: 'UNKNOWN' }>;

type SyntheticTreatment =
  | Readonly<{
      kind: 'SYNTHETIC_ADDED' | 'SYNTHETIC_INCLUDED';
      rateFraction: string;
    }>
  | Readonly<{ kind: 'SYNTHETIC_NOT_CHARGED'; reason: string }>
  | Readonly<{ kind: 'UNKNOWN' }>;

type RoundingMode = 'HALF_UP' | 'HALF_EVEN';

export type SyntheticLineRoundingInput = Readonly<{
  occurrenceId: string;
  exactAuthoritativeAmount: string;
  currency: SyntheticCurrency;
  profile: Readonly<{
    versionId: string;
    currency: SyntheticCurrency;
    scale: number;
    roundingMode: RoundingMode;
    treatment: SyntheticTreatment;
  }>;
}>;

export type SyntheticRoundedLine = Readonly<{
  occurrenceId: string;
  profileVersionId: string;
  currency: string;
  scale: number;
  roundingMode: RoundingMode;
  treatment: Exclude<SyntheticTreatment['kind'], 'UNKNOWN'>;
  rateFraction: string | null;
  noChargeReason: string | null;
  exactAuthoritativeAmount: string;
  authority: 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL';
  roundedAuthority: string;
  base: string;
  component: string;
  total: string;
}>;

type FailureCode =
  | 'INVALID_INPUT'
  | 'INVALID_OCCURRENCE'
  | 'INVALID_AMOUNT'
  | 'INVALID_CURRENCY'
  | 'CURRENCY_MISMATCH'
  | 'INVALID_PROFILE_VERSION'
  | 'INVALID_SCALE'
  | 'INVALID_ROUNDING_MODE'
  | 'INVALID_TREATMENT'
  | 'INVALID_RATE'
  | 'INVALID_NO_CHARGE_REASON';

export class SyntheticLineRoundingError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'SyntheticLineRoundingError';
  }
}

// Computational bounds of this fixture reference, NOT seller/API policy.
const MAX_AMOUNT_DIGITS = 256;
const MAX_RATE_DIGITS = 64;
const MAX_SCALE = 64;
const MAX_LABEL = 256;
const NONNEGATIVE_CANONICAL =
  /^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;

type Ratio = Readonly<{ numerator: bigint; denominator: bigint }>;

function fail(code: FailureCode): never {
  throw new SyntheticLineRoundingError(code);
}

function label(value: string, code: FailureCode): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL ||
    value.trim() !== value
  ) {
    fail(code);
  }
  return value;
}

function currencyCode(declaration: SyntheticCurrency): string {
  if (
    !declaration ||
    typeof declaration !== 'object' ||
    declaration.kind !== 'SYNTHETIC_KNOWN' ||
    typeof declaration.code !== 'string' ||
    declaration.code.length !== 3 ||
    !/^[A-Z]{3}$/.test(declaration.code)
  ) {
    fail('INVALID_CURRENCY');
  }
  return declaration.code;
}

function ratio(value: string, maximum: number, code: FailureCode): Ratio {
  if (
    typeof value !== 'string' ||
    value.length > maximum ||
    value.trim() !== value ||
    !NONNEGATIVE_CANONICAL.test(value)
  ) {
    fail(code);
  }
  const [whole, fraction = ''] = value.split('.');
  return {
    numerator: BigInt(`${whole}${fraction}`),
    denominator: 10n ** BigInt(fraction.length),
  };
}

// Inputs and computed ratios are nonnegative and their denominator is positive.
function nearestInteger(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  const lower = numerator / denominator;
  const twiceRemainder = (numerator % denominator) * 2n;
  const roundUp =
    twiceRemainder > denominator ||
    (twiceRemainder === denominator &&
      (mode === 'HALF_UP' || lower % 2n === 1n));
  return roundUp ? lower + 1n : lower;
}

function fixedScale(value: bigint, scale: number): string {
  if (scale === 0) return value.toString();
  const digits = value.toString().padStart(scale + 1, '0');
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

export function roundSyntheticLine(
  input: SyntheticLineRoundingInput,
): SyntheticRoundedLine {
  if (!input || typeof input !== 'object') fail('INVALID_INPUT');
  const occurrenceId = label(input.occurrenceId, 'INVALID_OCCURRENCE');
  const exactAuthoritativeAmount = input.exactAuthoritativeAmount;
  const amount = ratio(
    exactAuthoritativeAmount,
    MAX_AMOUNT_DIGITS,
    'INVALID_AMOUNT',
  );
  const currency = currencyCode(input.currency);

  const profile = input.profile;
  if (!profile || typeof profile !== 'object') fail('INVALID_PROFILE_VERSION');
  const profileVersionId = label(profile.versionId, 'INVALID_PROFILE_VERSION');
  if (currencyCode(profile.currency) !== currency) fail('CURRENCY_MISMATCH');

  const { scale, roundingMode, treatment } = profile;
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE)
    fail('INVALID_SCALE');
  if (roundingMode !== 'HALF_UP' && roundingMode !== 'HALF_EVEN')
    fail('INVALID_ROUNDING_MODE');
  if (
    !treatment ||
    typeof treatment !== 'object' ||
    treatment.kind === 'UNKNOWN'
  )
    fail('INVALID_TREATMENT');

  const roundedUnits = nearestInteger(
    amount.numerator * 10n ** BigInt(scale),
    amount.denominator,
    roundingMode,
  );
  let baseUnits: bigint;
  let componentUnits: bigint;
  let totalUnits: bigint;
  let authority: SyntheticRoundedLine['authority'];
  let rateFraction: string | null = null;
  let noChargeReason: string | null = null;

  switch (treatment.kind) {
    case 'SYNTHETIC_ADDED': {
      rateFraction = treatment.rateFraction;
      const rate = ratio(rateFraction, MAX_RATE_DIGITS, 'INVALID_RATE');
      authority = 'BASE';
      baseUnits = roundedUnits;
      componentUnits = nearestInteger(
        roundedUnits * rate.numerator,
        rate.denominator,
        roundingMode,
      );
      totalUnits = baseUnits + componentUnits;
      break;
    }
    case 'SYNTHETIC_INCLUDED': {
      rateFraction = treatment.rateFraction;
      const rate = ratio(rateFraction, MAX_RATE_DIGITS, 'INVALID_RATE');
      authority = 'TOTAL';
      totalUnits = roundedUnits;
      componentUnits = nearestInteger(
        roundedUnits * rate.numerator,
        rate.denominator + rate.numerator,
        roundingMode,
      );
      baseUnits = totalUnits - componentUnits;
      break;
    }
    case 'SYNTHETIC_NOT_CHARGED':
      // An absent rate does not establish a no-charge declaration. Reject
      // mixed declarations rather than dropping a conflicting rate.
      if ('rateFraction' in treatment) fail('INVALID_TREATMENT');
      noChargeReason = label(treatment.reason, 'INVALID_NO_CHARGE_REASON');
      authority = 'BASE_AND_TOTAL';
      baseUnits = roundedUnits;
      componentUnits = 0n;
      totalUnits = roundedUnits;
      break;
    default:
      fail('INVALID_TREATMENT');
  }

  return Object.freeze({
    occurrenceId,
    profileVersionId,
    currency,
    scale,
    roundingMode,
    treatment: treatment.kind,
    rateFraction,
    noChargeReason,
    exactAuthoritativeAmount,
    authority,
    roundedAuthority: fixedScale(roundedUnits, scale),
    base: fixedScale(baseUnits, scale),
    component: fixedScale(componentUnits, scale),
    total: fixedScale(totalUnits, scale),
  });
}
