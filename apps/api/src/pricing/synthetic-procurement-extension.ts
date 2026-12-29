/**
 * M5-14A: exact, internal calculation reference for synthetic procurement
 * inputs. This is not a registered provider, API DTO, authority check, quote
 * calculation or persistence model. It must not be used as evidence that an
 * offer, engineering revision, price basis or supplier selection is approved.
 *
 * The caller supplies one confirmed (in the fixture) price per literal unit.
 * Currency and price basis must be explicitly declared known in the fixture.
 * Their labels are syntactically checked and compared, not validated as ISO
 * currencies or inferred as actual tax/purchase conditions.
 */
export type SyntheticProcurementLine = Readonly<{
  occurrenceId: string;
  offerRevisionId: string;
  quantity: string;
  quantityUnit: string;
  unitPurchaseCost: string;
  purchasePriceUnit: string;
  currency:
    | Readonly<{ kind: 'SYNTHETIC_KNOWN'; code: string }>
    | Readonly<{ kind: 'UNKNOWN' }>;
  priceBasis:
    | Readonly<{ kind: 'SYNTHETIC_KNOWN'; comparisonKey: string }>
    | Readonly<{ kind: 'UNKNOWN' }>;
}>;

export type SyntheticProcurementExtension = Readonly<
  Omit<SyntheticProcurementLine, 'currency' | 'priceBasis'> & {
    currency: string;
    priceBasis: string;
    extendedPurchaseAmount: string;
  }
>;

export type SyntheticProcurementResult = Readonly<{
  currency: string;
  priceBasis: string;
  exactPurchaseSubtotal: string;
  lines: readonly SyntheticProcurementExtension[];
}>;

type FailureCode =
  | 'INVALID_LINE_COUNT'
  | 'INVALID_LINE'
  | 'INVALID_OCCURRENCE_ID'
  | 'DUPLICATE_OCCURRENCE'
  | 'INVALID_OFFER_REVISION_ID'
  | 'INVALID_QUANTITY'
  | 'INVALID_PURCHASE_COST'
  | 'INVALID_QUANTITY_UNIT'
  | 'INVALID_PRICE_UNIT'
  | 'UNIT_MISMATCH'
  | 'INVALID_CURRENCY'
  | 'INVALID_PRICE_BASIS'
  | 'INCOMPATIBLE_CURRENCY'
  | 'INCOMPATIBLE_PRICE_BASIS';

export class SyntheticProcurementExtensionError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'SyntheticProcurementExtensionError';
  }
}

// Implementation bounds for this reference, not a workflow/API size contract.
// Unit cost follows the existing R1-007 positive canonical decimal shape.
const MAX_LINES = 10_000;
const MAX_DECIMAL_LENGTH = 64;
const MAX_LABEL_LENGTH = 256;
const POSITIVE_DECIMAL = /^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;

type ExactDecimal = Readonly<{ coefficient: bigint; scale: number }>;

function fail(code: FailureCode): never {
  throw new SyntheticProcurementExtensionError(code);
}

function decimal(value: string, code: FailureCode): ExactDecimal {
  if (
    typeof value !== 'string' ||
    value.length > MAX_DECIMAL_LENGTH ||
    value.trim() !== value ||
    !POSITIVE_DECIMAL.test(value)
  ) {
    fail(code);
  }

  const [whole, fraction = ''] = value.split('.');
  return {
    coefficient: BigInt(`${whole}${fraction}`),
    scale: fraction.length,
  };
}

function label(value: string, code: FailureCode): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value
  ) {
    fail(code);
  }
}

function knownCurrency(
  declaration: SyntheticProcurementLine['currency'],
): string {
  if (
    !declaration ||
    typeof declaration !== 'object' ||
    declaration.kind !== 'SYNTHETIC_KNOWN'
  ) {
    fail('INVALID_CURRENCY');
  }

  const code = declaration.code;
  if (
    typeof code !== 'string' ||
    code.length !== 3 ||
    !/^[A-Z]{3}$/.test(code)
  ) {
    fail('INVALID_CURRENCY');
  }
  return code;
}

function knownBasis(
  declaration: SyntheticProcurementLine['priceBasis'],
): string {
  if (
    !declaration ||
    typeof declaration !== 'object' ||
    declaration.kind !== 'SYNTHETIC_KNOWN'
  ) {
    fail('INVALID_PRICE_BASIS');
  }
  const key = declaration.comparisonKey;
  label(key, 'INVALID_PRICE_BASIS');
  return key;
}

function multiply(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return {
    coefficient: a.coefficient * b.coefficient,
    scale: a.scale + b.scale,
  };
}

function add(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const scale = Math.max(a.scale, b.scale);
  return {
    coefficient:
      a.coefficient * 10n ** BigInt(scale - a.scale) +
      b.coefficient * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

function canonical(value: ExactDecimal): string {
  if (value.scale === 0) return value.coefficient.toString();
  const digits = value.coefficient.toString().padStart(value.scale + 1, '0');
  const whole = digits.slice(0, -value.scale);
  const fraction = digits.slice(-value.scale).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * Exact purchase subtotal only: no rounding, conversion, markup, tax or
 * discount. Mixed currency/basis and incompatible units are rejected rather
 * than producing an apparently complete but incomparable subtotal.
 */
export function extendSyntheticProcurement(
  input: readonly SyntheticProcurementLine[],
): SyntheticProcurementResult {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_LINES) {
    fail('INVALID_LINE_COUNT');
  }

  const occurrences = new Set<string>();
  const lines: SyntheticProcurementExtension[] = [];
  let subtotal: ExactDecimal = { coefficient: 0n, scale: 0 };

  for (const line of input) {
    if (line === null || typeof line !== 'object') fail('INVALID_LINE');
    const {
      occurrenceId,
      offerRevisionId,
      quantity,
      quantityUnit,
      unitPurchaseCost,
      purchasePriceUnit,
      currency: currencyDeclaration,
      priceBasis: priceBasisDeclaration,
    } = line;

    label(occurrenceId, 'INVALID_OCCURRENCE_ID');
    if (occurrences.has(occurrenceId)) fail('DUPLICATE_OCCURRENCE');
    occurrences.add(occurrenceId);
    label(offerRevisionId, 'INVALID_OFFER_REVISION_ID');

    const parsedQuantity = decimal(quantity, 'INVALID_QUANTITY');
    const parsedUnitCost = decimal(unitPurchaseCost, 'INVALID_PURCHASE_COST');
    label(quantityUnit, 'INVALID_QUANTITY_UNIT');
    label(purchasePriceUnit, 'INVALID_PRICE_UNIT');
    if (quantityUnit !== purchasePriceUnit) fail('UNIT_MISMATCH');
    const currency = knownCurrency(currencyDeclaration);
    const priceBasis = knownBasis(priceBasisDeclaration);

    const first = lines[0];
    if (first) {
      if (first.currency !== currency) fail('INCOMPATIBLE_CURRENCY');
      if (first.priceBasis !== priceBasis) fail('INCOMPATIBLE_PRICE_BASIS');
    }

    const extension = multiply(parsedQuantity, parsedUnitCost);
    subtotal = add(subtotal, extension);
    // Copy explicit scalar inputs; do not retain references to mutable source
    // objects or silently include extraneous input fields in the result.
    lines.push(
      Object.freeze({
        occurrenceId,
        offerRevisionId,
        quantity,
        quantityUnit,
        unitPurchaseCost,
        purchasePriceUnit,
        currency,
        priceBasis,
        extendedPurchaseAmount: canonical(extension),
      }),
    );
  }

  const first = lines[0];
  if (!first) fail('INVALID_LINE_COUNT');

  return Object.freeze({
    currency: first.currency,
    priceBasis: first.priceBasis,
    exactPurchaseSubtotal: canonical(subtotal),
    lines: Object.freeze(lines),
  });
}
