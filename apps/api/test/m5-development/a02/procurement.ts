/**
 * A02-P LOCAL pure procurement arithmetic only. This module is not a guard,
 * a receipt issuer, an authority adapter, a database write, a sales
 * calculation or a permission. Its caller must revalidate/lock the complete
 * current fixture source, actor, draft, policy and original receipt bindings
 * in the separately accepted isolated service. A well-formed object/digest
 * or CURRENT-looking timestamp alone proves none of those facts.
 */
import {
  extendSyntheticRationalProcurement,
  SyntheticRationalCostingError,
  type ExactPair,
  type SyntheticProcurementInput,
} from '../../../src/pricing/synthetic-rational-costing.js';

export const A02_PROCUREMENT_ALGORITHM = 'A02_PROCUREMENT_RATIONAL_V1' as const;
export const A02_MAX_OCCURRENCES = 32;
export const A02_MAX_RATIO_DIGITS = 4096;
const MAX_DECIMAL_LENGTH = 64;
type Unit = 'PCS' | 'PACK';
type Currency = 'DST' | 'SRC';
type ReceiptEvidence = Readonly<{ receiptRef: string; evidenceRef: string }>;
export type A02UnitConfirmation = ReceiptEvidence &
  Readonly<
    | { kind: 'IDENTICAL'; requestedUnit: Unit; priceUnit: Unit }
    | {
        kind: 'EXPLICIT_CONVERSION';
        requestedUnit: Unit;
        priceUnit: Unit;
        priceUnitsPerRequestedUnit: ExactPair;
      }
  >;
export type A02BillingConfirmation = ReceiptEvidence &
  Readonly<
    | { kind: 'AS_CONVERTED' }
    | {
        kind: 'MINIMUM_AND_MULTIPLE';
        minimumPriceUnits: string;
        multiplePriceUnits: string;
      }
  >;
type SourceBasis = 'NET_AMOUNT' | 'GROSS_AMOUNT' | 'EXPLICIT_NO_COMPONENT';
export type A02AmountBasisConfirmation = ReceiptEvidence &
  Readonly<{
    sourceBasis: SourceBasis;
    costBasisPolicyVersionRef: string;
  }> &
  Readonly<
    | { operation: 'WHOLE_QUOTED' }
    | {
        operation: 'ADD_CONFIRMED_NONINCLUDED' | 'REMOVE_CONFIRMED_INCLUDED';
        componentPerPriceUnit: string;
        componentUnit: Unit;
        componentCurrency: Currency;
      }
  >;
export type A02FxValidity = Readonly<
  | { kind: 'EXPLICIT_UNTIL'; policyVersionRef: string; validUntil: string }
  | { kind: 'EXPLICIT_NO_EXPIRY_REQUIRED'; policyVersionRef: string }
>;
export type A02FxConfirmation = ReceiptEvidence &
  Readonly<{ fromCurrency: Currency; toCurrency: Currency }> &
  Readonly<
    | { kind: 'IDENTICAL_CURRENCY' }
    | {
        kind: 'EXPLICIT_FX';
        targetUnitsPerSourceUnit: ExactPair;
        sourceRef: string;
        rateObservedAt: string;
        validity: A02FxValidity;
      }
  >;
export type A02SourceSnapshot = Readonly<{
  offerRef: string;
  offerRevisionRef: string;
  supplierRef: string;
  supplierVersionRef: string;
  effectiveMatchRef: string;
  monetaryBasisRevisionRef: string;
  productRef: string;
  productVersionRef: string;
  quotedAmount: string;
  currency: Currency;
  priceUnit: Unit;
  sourceObservedAt: string;
  recordedAt: string;
  expiresAt: string;
  cutoffAt: string;
}>;
export type A02ChoiceReceipt = Readonly<{
  receiptRef: string;
  originalDraftVersionRef: string;
  costingRef: string;
  technicalBasisRef: string;
  occurrenceRef: string;
  sellerFinancialProfileVersionRef: string;
  costBasisPolicyVersionRef: string;
  requestedQuantity: string;
  requestedUnit: Unit;
  source: A02SourceSnapshot;
  unitConfirmation: A02UnitConfirmation;
  billingConfirmation: A02BillingConfirmation;
  amountBasisConfirmation: A02AmountBasisConfirmation;
  fxConfirmation: A02FxConfirmation;
}>;
export type A02Choice = Readonly<
  | { kind: 'UNKNOWN' }
  | { kind: 'LEGACY_A01'; receiptRef: string }
  | { kind: 'A02_CHOICE'; mode: 'NEW_CHOICE'; receipt: A02ChoiceReceipt }
  | {
      kind: 'A02_CHOICE';
      mode: 'REBIND';
      parentBindingRef: string;
      receipt: A02ChoiceReceipt;
    }
>;
export type A02Occurrence = Readonly<{
  occurrenceRef: string;
  ordinal: number;
  productRef: string;
  productVersionRef: string;
  quantity: string;
  requestedUnit: Unit;
  bindingRef: string;
  choice: A02Choice;
}>;
export type A02ProcurementInput = Readonly<{
  kind: 'A02_PROCUREMENT_ONLY_V1';
  costingRef: string;
  draftVersionRef: string;
  technicalBasisRef: string;
  sellerFinancialProfileVersionRef: string;
  calculationCurrency: 'DST';
  costBasisPolicyVersionRef: string;
  occurrences: readonly A02Occurrence[];
}>;

type Code =
  | 'INVALID_EXACT_INPUT'
  | 'ARITHMETIC_LIMIT'
  | 'PROCUREMENT_CHOICE_REQUIRED'
  | 'PROCUREMENT_LINK_INVALID'
  | 'PROCUREMENT_PRICE_UNAVAILABLE'
  | 'UNIT_BASIS_UNRESOLVED'
  | 'BILLING_QUANTITY_UNRESOLVED'
  | 'PURCHASE_BASIS_UNRESOLVED'
  | 'FX_REQUIRED'
  | 'CURRENCY_OR_BASIS_MISMATCH'
  | 'COST_OCCURRENCE_DUPLICATE'
  | 'COST_COVERAGE_INCOMPLETE';
export class A02ProcurementError extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'A02ProcurementError';
  }
}
export type A02ProcurementIssue = Readonly<{
  code: Code;
  stage: 'ARITHMETIC';
  affectedRef: string;
  inputPath: string;
}>;
export type A02ProcurementLineResult = Readonly<{
  occurrenceRef: string;
  ordinal: number;
  bindingRef: string;
  receiptRef: string | null;
  state: 'CALCULATED' | 'INCOMPLETE';
  result: ReturnType<typeof extendSyntheticRationalProcurement> | null;
  issues: readonly A02ProcurementIssue[];
}>;
export type A02ProcurementResult = Readonly<
  Omit<A02ProcurementInput, 'occurrences'> & {
    algorithmVersion: typeof A02_PROCUREMENT_ALGORITHM;
    state: 'CALCULATED' | 'INCOMPLETE';
    lines: readonly A02ProcurementLineResult[];
    scope: Readonly<{
      kind: 'PROCUREMENT_ONLY';
      currency: 'DST';
      costBasisPolicyVersionRef: string;
      occurrenceRefs: readonly string[];
      exactCost: ExactPair | null;
    }>;
    issues: readonly A02ProcurementIssue[];
  }
>;

// Strict closed data parser. Extract only own enumerable data properties;
// never execute accessors, inherit defaults or keep mutable caller references.
type Data = Record<string, unknown>;
function fail(code: Code = 'INVALID_EXACT_INPUT'): never {
  throw new A02ProcurementError(code);
}
function record(v: unknown, keys: readonly string[]): Data {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return fail();
  if (Reflect.ownKeys(v).length !== keys.length) return fail();
  const result: Data = Object.create(null) as Data;
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(v, key);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) return fail();
    result[key] = d.value as unknown;
  }
  return result;
}
function peek(v: unknown, key: string): unknown {
  if (!v || typeof v !== 'object') return fail();
  const d = Object.getOwnPropertyDescriptor(v, key);
  if (!d?.enumerable || !Object.hasOwn(d, 'value')) return fail();
  return d.value as unknown;
}
function text(v: unknown): string {
  if (typeof v !== 'string') return fail();
  return v;
}
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function ref(v: unknown): string {
  const s = text(v);
  if (s.length !== 36 || !UUID.test(s)) return fail();
  return s;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v))
    return fail();
  return v as T;
}
const UNIT = ['PCS', 'PACK'] as const;
const CURRENCY = ['DST', 'SRC'] as const;
const SOURCE_BASIS = [
  'NET_AMOUNT',
  'GROSS_AMOUNT',
  'EXPLICIT_NO_COMPONENT',
] as const;
function ratio(v: unknown): ExactPair {
  const o = record(v, ['numerator', 'denominator']);
  return { numerator: text(o.numerator), denominator: text(o.denominator) };
}
function evidence(o: Data): ReceiptEvidence {
  return { receiptRef: ref(o.receiptRef), evidenceRef: ref(o.evidenceRef) };
}
function parseUnit(v: unknown): A02UnitConfirmation {
  const kind = oneOf(peek(v, 'kind'), [
    'IDENTICAL',
    'EXPLICIT_CONVERSION',
  ] as const);
  const fields = [
    'kind',
    'receiptRef',
    'evidenceRef',
    'requestedUnit',
    'priceUnit',
  ];
  const o = record(
    v,
    kind === 'IDENTICAL' ? fields : [...fields, 'priceUnitsPerRequestedUnit'],
  );
  const common = {
    ...evidence(o),
    requestedUnit: oneOf(o.requestedUnit, UNIT),
    priceUnit: oneOf(o.priceUnit, UNIT),
  };
  return kind === 'IDENTICAL'
    ? { kind, ...common }
    : {
        kind,
        ...common,
        priceUnitsPerRequestedUnit: ratio(o.priceUnitsPerRequestedUnit),
      };
}
function parseBilling(v: unknown): A02BillingConfirmation {
  const kind = oneOf(peek(v, 'kind'), [
    'AS_CONVERTED',
    'MINIMUM_AND_MULTIPLE',
  ] as const);
  const fields = ['kind', 'receiptRef', 'evidenceRef'];
  const o = record(
    v,
    kind === 'AS_CONVERTED'
      ? fields
      : [...fields, 'minimumPriceUnits', 'multiplePriceUnits'],
  );
  return kind === 'AS_CONVERTED'
    ? { kind, ...evidence(o) }
    : {
        kind,
        ...evidence(o),
        minimumPriceUnits: text(o.minimumPriceUnits),
        multiplePriceUnits: text(o.multiplePriceUnits),
      };
}
function parseBasis(v: unknown): A02AmountBasisConfirmation {
  const operation = oneOf(peek(v, 'operation'), [
    'WHOLE_QUOTED',
    'ADD_CONFIRMED_NONINCLUDED',
    'REMOVE_CONFIRMED_INCLUDED',
  ] as const);
  const fields = [
    'operation',
    'receiptRef',
    'evidenceRef',
    'sourceBasis',
    'costBasisPolicyVersionRef',
  ];
  const o = record(
    v,
    operation === 'WHOLE_QUOTED'
      ? fields
      : [
          ...fields,
          'componentPerPriceUnit',
          'componentUnit',
          'componentCurrency',
        ],
  );
  const common = {
    ...evidence(o),
    sourceBasis: oneOf(o.sourceBasis, SOURCE_BASIS),
    costBasisPolicyVersionRef: ref(o.costBasisPolicyVersionRef),
  };
  return operation === 'WHOLE_QUOTED'
    ? { operation, ...common }
    : {
        operation,
        ...common,
        componentPerPriceUnit: text(o.componentPerPriceUnit),
        componentUnit: oneOf(o.componentUnit, UNIT),
        componentCurrency: oneOf(o.componentCurrency, CURRENCY),
      };
}
function parseValidity(v: unknown): A02FxValidity {
  const kind = oneOf(peek(v, 'kind'), [
    'EXPLICIT_UNTIL',
    'EXPLICIT_NO_EXPIRY_REQUIRED',
  ] as const);
  const o = record(
    v,
    kind === 'EXPLICIT_UNTIL'
      ? ['kind', 'policyVersionRef', 'validUntil']
      : ['kind', 'policyVersionRef'],
  );
  return kind === 'EXPLICIT_UNTIL'
    ? {
        kind,
        policyVersionRef: ref(o.policyVersionRef),
        validUntil: text(o.validUntil),
      }
    : { kind, policyVersionRef: ref(o.policyVersionRef) };
}
function parseFx(v: unknown): A02FxConfirmation {
  const kind = oneOf(peek(v, 'kind'), [
    'IDENTICAL_CURRENCY',
    'EXPLICIT_FX',
  ] as const);
  const fields = [
    'kind',
    'receiptRef',
    'evidenceRef',
    'fromCurrency',
    'toCurrency',
  ];
  const o = record(
    v,
    kind === 'IDENTICAL_CURRENCY'
      ? fields
      : [
          ...fields,
          'targetUnitsPerSourceUnit',
          'sourceRef',
          'rateObservedAt',
          'validity',
        ],
  );
  const common = {
    ...evidence(o),
    fromCurrency: oneOf(o.fromCurrency, CURRENCY),
    toCurrency: oneOf(o.toCurrency, CURRENCY),
  };
  return kind === 'IDENTICAL_CURRENCY'
    ? { kind, ...common }
    : {
        kind,
        ...common,
        targetUnitsPerSourceUnit: ratio(o.targetUnitsPerSourceUnit),
        sourceRef: ref(o.sourceRef),
        rateObservedAt: text(o.rateObservedAt),
        validity: parseValidity(o.validity),
      };
}
function parseSource(v: unknown): A02SourceSnapshot {
  const o = record(v, [
    'offerRef',
    'offerRevisionRef',
    'supplierRef',
    'supplierVersionRef',
    'effectiveMatchRef',
    'monetaryBasisRevisionRef',
    'productRef',
    'productVersionRef',
    'quotedAmount',
    'currency',
    'priceUnit',
    'sourceObservedAt',
    'recordedAt',
    'expiresAt',
    'cutoffAt',
  ]);
  return {
    offerRef: ref(o.offerRef),
    offerRevisionRef: ref(o.offerRevisionRef),
    supplierRef: ref(o.supplierRef),
    supplierVersionRef: ref(o.supplierVersionRef),
    effectiveMatchRef: ref(o.effectiveMatchRef),
    monetaryBasisRevisionRef: ref(o.monetaryBasisRevisionRef),
    productRef: ref(o.productRef),
    productVersionRef: ref(o.productVersionRef),
    quotedAmount: text(o.quotedAmount),
    currency: oneOf(o.currency, CURRENCY),
    priceUnit: oneOf(o.priceUnit, UNIT),
    sourceObservedAt: text(o.sourceObservedAt),
    recordedAt: text(o.recordedAt),
    expiresAt: text(o.expiresAt),
    cutoffAt: text(o.cutoffAt),
  };
}
function parseReceipt(v: unknown): A02ChoiceReceipt {
  const o = record(v, [
    'receiptRef',
    'originalDraftVersionRef',
    'costingRef',
    'technicalBasisRef',
    'occurrenceRef',
    'sellerFinancialProfileVersionRef',
    'costBasisPolicyVersionRef',
    'requestedQuantity',
    'requestedUnit',
    'source',
    'unitConfirmation',
    'billingConfirmation',
    'amountBasisConfirmation',
    'fxConfirmation',
  ]);
  return {
    receiptRef: ref(o.receiptRef),
    originalDraftVersionRef: ref(o.originalDraftVersionRef),
    costingRef: ref(o.costingRef),
    technicalBasisRef: ref(o.technicalBasisRef),
    occurrenceRef: ref(o.occurrenceRef),
    sellerFinancialProfileVersionRef: ref(o.sellerFinancialProfileVersionRef),
    costBasisPolicyVersionRef: ref(o.costBasisPolicyVersionRef),
    requestedQuantity: text(o.requestedQuantity),
    requestedUnit: oneOf(o.requestedUnit, UNIT),
    source: parseSource(o.source),
    unitConfirmation: parseUnit(o.unitConfirmation),
    billingConfirmation: parseBilling(o.billingConfirmation),
    amountBasisConfirmation: parseBasis(o.amountBasisConfirmation),
    fxConfirmation: parseFx(o.fxConfirmation),
  };
}
function parseChoice(v: unknown): A02Choice {
  const kind = oneOf(peek(v, 'kind'), [
    'UNKNOWN',
    'LEGACY_A01',
    'A02_CHOICE',
  ] as const);
  if (kind === 'UNKNOWN') {
    record(v, ['kind']);
    return { kind };
  }
  if (kind === 'LEGACY_A01') {
    const o = record(v, ['kind', 'receiptRef']);
    return { kind, receiptRef: ref(o.receiptRef) };
  }
  const mode = oneOf(peek(v, 'mode'), ['NEW_CHOICE', 'REBIND'] as const);
  const fields = ['kind', 'mode', 'receipt'];
  const o = record(
    v,
    mode === 'NEW_CHOICE' ? fields : [...fields, 'parentBindingRef'],
  );
  const receipt = parseReceipt(o.receipt);
  return mode === 'NEW_CHOICE'
    ? { kind, mode, receipt }
    : { kind, mode, parentBindingRef: ref(o.parentBindingRef), receipt };
}
function parseOccurrence(v: unknown): A02Occurrence {
  const o = record(v, [
    'occurrenceRef',
    'ordinal',
    'productRef',
    'productVersionRef',
    'quantity',
    'requestedUnit',
    'bindingRef',
    'choice',
  ]);
  if (
    typeof o.ordinal !== 'number' ||
    !Number.isSafeInteger(o.ordinal) ||
    o.ordinal < 1 ||
    o.ordinal > A02_MAX_OCCURRENCES
  )
    return fail();
  return {
    occurrenceRef: ref(o.occurrenceRef),
    ordinal: o.ordinal,
    productRef: ref(o.productRef),
    productVersionRef: ref(o.productVersionRef),
    quantity: text(o.quantity),
    requestedUnit: oneOf(o.requestedUnit, UNIT),
    bindingRef: ref(o.bindingRef),
    choice: parseChoice(o.choice),
  };
}
function choiceReceiptRef(choice: A02Choice) {
  return choice.kind === 'UNKNOWN'
    ? null
    : choice.kind === 'LEGACY_A01'
      ? choice.receiptRef
      : choice.receipt.receiptRef;
}
function parseInput(v: unknown): A02ProcurementInput {
  const o = record(v, [
    'kind',
    'costingRef',
    'draftVersionRef',
    'technicalBasisRef',
    'sellerFinancialProfileVersionRef',
    'calculationCurrency',
    'costBasisPolicyVersionRef',
    'occurrences',
  ]);
  const arr = o.occurrences;
  if (!Array.isArray(arr)) return fail();
  // Pin length from the own non-enumerable array descriptor, not a getter.
  const length = Object.getOwnPropertyDescriptor(arr, 'length')
    ?.value as unknown;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)
    return fail();
  if (length === 0) return fail('COST_COVERAGE_INCOMPLETE');
  if (length > A02_MAX_OCCURRENCES) return fail('ARITHMETIC_LIMIT');
  if (
    Object.getPrototypeOf(arr) !== Array.prototype ||
    Reflect.ownKeys(arr).length !== length + 1
  )
    return fail();
  const occurrences: A02Occurrence[] = [];
  const refs = new Set<string>(),
    bindings = new Set<string>(),
    receipts = new Set<string>(),
    parentBindings = new Set<string>(),
    ordinals = new Set<number>();
  // One immutable typed confirmation belongs to one choice occurrence.
  // Keep the ID namespaces distinct: identical upstream evidence, policy,
  // source and product references can legitimately serve several choices.
  const childReceipts = {
    unitConfirmation: new Set<string>(),
    billingConfirmation: new Set<string>(),
    amountBasisConfirmation: new Set<string>(),
    fxConfirmation: new Set<string>(),
  };
  for (let i = 0; i < length; i++) {
    const row = parseOccurrence(peek(arr, String(i)));
    const receipt = choiceReceiptRef(row.choice);
    if (
      refs.has(row.occurrenceRef) ||
      ordinals.has(row.ordinal) ||
      bindings.has(row.bindingRef) ||
      (receipt !== null && receipts.has(receipt))
    )
      return fail('COST_OCCURRENCE_DUPLICATE');
    refs.add(row.occurrenceRef);
    ordinals.add(row.ordinal);
    bindings.add(row.bindingRef);
    if (receipt !== null) receipts.add(receipt);
    if (row.choice.kind === 'A02_CHOICE') {
      for (const kind of [
        'unitConfirmation',
        'billingConfirmation',
        'amountBasisConfirmation',
        'fxConfirmation',
      ] as const) {
        const child = row.choice.receipt[kind].receiptRef;
        if (childReceipts[kind].has(child))
          return fail('COST_OCCURRENCE_DUPLICATE');
        childReceipts[kind].add(child);
      }
      if (row.choice.mode === 'REBIND') {
        if (parentBindings.has(row.choice.parentBindingRef))
          return fail('COST_OCCURRENCE_DUPLICATE');
        parentBindings.add(row.choice.parentBindingRef);
      }
    }
    if (i > 0 && occurrences[i - 1]!.ordinal > row.ordinal) return fail();
    occurrences.push(row);
  }
  return {
    kind: oneOf(o.kind, ['A02_PROCUREMENT_ONLY_V1'] as const),
    costingRef: ref(o.costingRef),
    draftVersionRef: ref(o.draftVersionRef),
    technicalBasisRef: ref(o.technicalBasisRef),
    sellerFinancialProfileVersionRef: ref(o.sellerFinancialProfileVersionRef),
    calculationCurrency: oneOf(o.calculationCurrency, ['DST'] as const),
    costBasisPolicyVersionRef: ref(o.costBasisPolicyVersionRef),
    occurrences,
  };
}

const POS_DECIMAL = /^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;
const POS_INT = /^[1-9][0-9]*$/;
function positiveDecimal(s: string) {
  return (
    s.length <= MAX_DECIMAL_LENGTH && s === s.trim() && POS_DECIMAL.test(s)
  );
}
function nonnegativeDecimal(s: string) {
  return s === '0' || positiveDecimal(s);
}
function gcd(a: bigint, b: bigint) {
  while (b !== 0n) {
    const r = a % b;
    a = b;
    b = r;
  }
  return a;
}
function ratioIssue(
  r: ExactPair,
  invalid: 'UNIT_BASIS_UNRESOLVED' | 'FX_REQUIRED',
): Code | null {
  if (
    r.numerator.length > A02_MAX_RATIO_DIGITS ||
    r.denominator.length > A02_MAX_RATIO_DIGITS
  )
    return 'ARITHMETIC_LIMIT';
  if (
    r.numerator !== r.numerator.trim() ||
    r.denominator !== r.denominator.trim() ||
    !POS_INT.test(r.numerator) ||
    !POS_INT.test(r.denominator)
  )
    return invalid;
  return gcd(BigInt(r.numerator), BigInt(r.denominator)) === 1n
    ? null
    : invalid;
}
// Lexical/calendar shape only. Never infer freshness or reset age by comparing
// to this machine's clock. Authority supplies the original, native UTC facts.
function validUtc6(value: string): boolean {
  if (value.length !== 27) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/.exec(
    value,
  );
  if (!m || m[0] !== value) return false;
  const y = Number(m[1]),
    month = Number(m[2]),
    d = Number(m[3]),
    h = Number(m[4]),
    min = Number(m[5]),
    sec = Number(m[6]);
  if (
    y < 1 ||
    month < 1 ||
    month > 12 ||
    d < 1 ||
    h > 23 ||
    min > 59 ||
    sec > 59
  )
    return false;
  const days = [
    31,
    y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return d <= days[month - 1]!;
}
function issue(
  code: Code,
  affectedRef: string,
  inputPath: string,
): A02ProcurementIssue {
  return Object.freeze({ code, stage: 'ARITHMETIC', affectedRef, inputPath });
}
function baseLine(o: A02Occurrence) {
  return {
    occurrenceRef: o.occurrenceRef,
    ordinal: o.ordinal,
    bindingRef: o.bindingRef,
    receiptRef: choiceReceiptRef(o.choice),
  };
}
function incomplete(
  o: A02Occurrence,
  issues: readonly A02ProcurementIssue[],
): A02ProcurementLineResult {
  return Object.freeze({
    ...baseLine(o),
    state: 'INCOMPLETE',
    result: null,
    issues: Object.freeze([...issues]),
  });
}
function calculateLine(
  input: A02ProcurementInput,
  o: A02Occurrence,
  index: number,
): A02ProcurementLineResult {
  const prefix = 'occurrences[' + index + ']';
  const issues: A02ProcurementIssue[] = [];
  const addIssue = (code: Code, path: string) =>
    issues.push(issue(code, o.occurrenceRef, prefix + '.' + path));
  // UNKNOWN/LEGACY remain explicit blockers; no inference from previous A01
  // identity receipt or current historical price into a new basis policy.
  if (!positiveDecimal(o.quantity))
    addIssue('UNIT_BASIS_UNRESOLVED', 'quantity');
  if (o.choice.kind === 'UNKNOWN') {
    addIssue('PROCUREMENT_CHOICE_REQUIRED', 'choice');
    return incomplete(o, issues);
  }
  if (o.choice.kind === 'LEGACY_A01') {
    addIssue('PURCHASE_BASIS_UNRESOLVED', 'choice');
    return incomplete(o, issues);
  }
  const c = o.choice,
    r = c.receipt,
    s = r.source,
    u = r.unitConfirmation,
    b = r.billingConfirmation,
    a = r.amountBasisConfirmation,
    f = r.fxConfirmation;
  const badRef =
    r.costingRef !== input.costingRef ||
    r.technicalBasisRef !== input.technicalBasisRef ||
    r.occurrenceRef !== o.occurrenceRef ||
    r.sellerFinancialProfileVersionRef !==
      input.sellerFinancialProfileVersionRef ||
    (c.mode === 'NEW_CHOICE' &&
      r.originalDraftVersionRef !== input.draftVersionRef) ||
    (c.mode === 'REBIND' &&
      (r.originalDraftVersionRef === input.draftVersionRef ||
        input.occurrences.some(
          (row) => row.bindingRef === c.parentBindingRef,
        )));
  if (badRef) addIssue('PROCUREMENT_CHOICE_REQUIRED', 'choice.receipt');
  if (
    s.productRef !== o.productRef ||
    s.productVersionRef !== o.productVersionRef
  )
    addIssue('PROCUREMENT_LINK_INVALID', 'choice.receipt.source');
  if (!positiveDecimal(s.quotedAmount))
    addIssue(
      'PROCUREMENT_PRICE_UNAVAILABLE',
      'choice.receipt.source.quotedAmount',
    );
  if (
    ![s.sourceObservedAt, s.recordedAt, s.expiresAt, s.cutoffAt].every(
      validUtc6,
    ) ||
    s.cutoffAt !== s.expiresAt ||
    s.expiresAt <= s.sourceObservedAt ||
    s.expiresAt <= s.recordedAt
  )
    addIssue('PROCUREMENT_PRICE_UNAVAILABLE', 'choice.receipt.source');
  if (
    r.requestedQuantity !== o.quantity ||
    r.requestedUnit !== o.requestedUnit ||
    u.requestedUnit !== o.requestedUnit ||
    u.priceUnit !== s.priceUnit ||
    (u.kind === 'IDENTICAL' && u.requestedUnit !== u.priceUnit) ||
    (u.kind === 'EXPLICIT_CONVERSION' && u.requestedUnit === u.priceUnit)
  )
    addIssue('UNIT_BASIS_UNRESOLVED', 'choice.receipt.unitConfirmation');
  if (u.kind === 'EXPLICIT_CONVERSION') {
    const code = ratioIssue(
      u.priceUnitsPerRequestedUnit,
      'UNIT_BASIS_UNRESOLVED',
    );
    if (code)
      addIssue(
        code,
        'choice.receipt.unitConfirmation.priceUnitsPerRequestedUnit',
      );
  }
  if (
    b.kind === 'MINIMUM_AND_MULTIPLE' &&
    (!nonnegativeDecimal(b.minimumPriceUnits) ||
      !positiveDecimal(b.multiplePriceUnits))
  )
    addIssue(
      'BILLING_QUANTITY_UNRESOLVED',
      'choice.receipt.billingConfirmation',
    );
  if (
    r.costBasisPolicyVersionRef !== input.costBasisPolicyVersionRef ||
    a.costBasisPolicyVersionRef !== input.costBasisPolicyVersionRef
  )
    addIssue(
      'CURRENCY_OR_BASIS_MISMATCH',
      'choice.receipt.amountBasisConfirmation.costBasisPolicyVersionRef',
    );
  if (
    a.operation !== 'WHOLE_QUOTED' &&
    (!nonnegativeDecimal(a.componentPerPriceUnit) ||
      a.componentUnit !== s.priceUnit ||
      a.componentCurrency !== s.currency ||
      (a.operation === 'REMOVE_CONFIRMED_INCLUDED' &&
        a.sourceBasis !== 'GROSS_AMOUNT'))
  )
    addIssue(
      'PURCHASE_BASIS_UNRESOLVED',
      'choice.receipt.amountBasisConfirmation',
    );
  if (
    f.fromCurrency !== s.currency ||
    f.toCurrency !== input.calculationCurrency ||
    (f.kind === 'IDENTICAL_CURRENCY' && f.fromCurrency !== f.toCurrency) ||
    (f.kind === 'EXPLICIT_FX' && f.fromCurrency === f.toCurrency)
  )
    addIssue('FX_REQUIRED', 'choice.receipt.fxConfirmation');
  if (f.kind === 'EXPLICIT_FX') {
    const code = ratioIssue(f.targetUnitsPerSourceUnit, 'FX_REQUIRED');
    if (code)
      addIssue(code, 'choice.receipt.fxConfirmation.targetUnitsPerSourceUnit');
    if (
      !validUtc6(f.rateObservedAt) ||
      (f.validity.kind === 'EXPLICIT_UNTIL' &&
        (!validUtc6(f.validity.validUntil) ||
          f.validity.validUntil <= f.rateObservedAt))
    )
      addIssue('FX_REQUIRED', 'choice.receipt.fxConfirmation.validity');
  }
  if (issues.length) return incomplete(o, issues);

  const cw = (code: Currency): SyntheticProcurementInput['sourceCurrency'] => ({
    kind: 'SYNTHETIC_KNOWN',
    code,
  });
  const payload: SyntheticProcurementInput = {
    occurrenceRef: o.occurrenceRef,
    contributionRef: o.bindingRef,
    offerFixtureRef: s.offerRevisionRef,
    quantity: o.quantity,
    requestedUnit: o.requestedUnit,
    quotePrice: s.quotedAmount,
    priceUnit: s.priceUnit,
    sourceCurrency: cw(s.currency),
    calculationCurrency: cw(input.calculationCurrency),
    units:
      u.kind === 'IDENTICAL'
        ? {
            kind: 'IDENTICAL',
            receiptRef: u.receiptRef,
            from: u.requestedUnit,
            to: u.priceUnit,
          }
        : {
            kind: 'EXPLICIT',
            receiptRef: u.receiptRef,
            from: u.requestedUnit,
            to: u.priceUnit,
            targetPerSource: u.priceUnitsPerRequestedUnit,
          },
    billing:
      b.kind === 'AS_CONVERTED'
        ? { kind: 'AS_CONVERTED', receiptRef: b.receiptRef }
        : {
            kind: 'MINIMUM_AND_MULTIPLE',
            receiptRef: b.receiptRef,
            minimum: b.minimumPriceUnits,
            multiple: b.multiplePriceUnits,
          },
    basis:
      a.operation === 'WHOLE_QUOTED'
        ? {
            kind: 'WHOLE_QUOTED',
            receiptRef: a.receiptRef,
            sourceBasis: a.sourceBasis,
            policyRef: a.costBasisPolicyVersionRef,
          }
        : {
            kind: a.operation,
            receiptRef: a.receiptRef,
            sourceBasis: a.sourceBasis,
            policyRef: a.costBasisPolicyVersionRef,
            component: a.componentPerPriceUnit,
            componentUnit: a.componentUnit,
            componentCurrency: a.componentCurrency,
          },
    fx:
      f.kind === 'IDENTICAL_CURRENCY'
        ? {
            kind: 'IDENTICAL',
            receiptRef: f.receiptRef,
            from: f.fromCurrency,
            to: f.toCurrency,
          }
        : {
            kind: 'EXPLICIT',
            receiptRef: f.receiptRef,
            from: f.fromCurrency,
            to: f.toCurrency,
            targetPerSource: f.targetUnitsPerSourceUnit,
          },
  };
  try {
    const result = extendSyntheticRationalProcurement(payload);
    return Object.freeze({
      ...baseLine(o),
      state: 'CALCULATED',
      result,
      issues: Object.freeze([]),
    });
  } catch (e) {
    if (!(e instanceof SyntheticRationalCostingError)) throw e;
    const validCodes: readonly Code[] = [
      'INVALID_EXACT_INPUT',
      'ARITHMETIC_LIMIT',
      'UNIT_BASIS_UNRESOLVED',
      'BILLING_QUANTITY_UNRESOLVED',
      'PURCHASE_BASIS_UNRESOLVED',
      'FX_REQUIRED',
      'CURRENCY_OR_BASIS_MISMATCH',
      'COST_OCCURRENCE_DUPLICATE',
      'COST_COVERAGE_INCOMPLETE',
    ];
    if (!(validCodes as readonly string[]).includes(e.code)) throw e;
    addIssue(e.code as Code, 'choice.receipt');
    return incomplete(o, issues);
  }
}

// Narrow exact aggregate of already computed positive contributions. No sale
// price, quantity re-extension, discount, tax, scale or rounding is involved.
function scopeTotal(
  lines: readonly A02ProcurementLineResult[],
  input: A02ProcurementInput,
): ExactPair {
  let n = 0n,
    d = 1n;
  const seen = new Set<string>();
  for (const line of lines) {
    const c = line.result?.contribution;
    if (!c || line.state !== 'CALCULATED')
      return fail('COST_COVERAGE_INCOMPLETE');
    if (seen.has(c.economicContributionRef))
      return fail('COST_OCCURRENCE_DUPLICATE');
    seen.add(c.economicContributionRef);
    if (
      c.currency.code !== input.calculationCurrency ||
      c.basisPolicyRef !== input.costBasisPolicyVersionRef
    )
      return fail('CURRENCY_OR_BASIS_MISMATCH');
    if (
      c.economicContributionRef !== line.occurrenceRef ||
      typeof c.exactCost === 'string'
    )
      return fail('COST_COVERAGE_INCOMPLETE');
    const x = BigInt(c.exactCost.numerator),
      y = BigInt(c.exactCost.denominator);
    // Reduce on each canonical ordinal step; bounded intermediates, no approximate sum.
    const common = gcd(d, y),
      right = y / common;
    n = n * right + x * (d / common);
    d *= right;
    const g = gcd(n, d);
    n /= g;
    d /= g;
    if (
      n.toString().length > A02_MAX_RATIO_DIGITS ||
      d.toString().length > A02_MAX_RATIO_DIGITS
    )
      return fail('ARITHMETIC_LIMIT');
  }
  if (seen.size !== input.occurrences.length)
    return fail('COST_COVERAGE_INCOMPLETE');
  return Object.freeze({ numerator: n.toString(), denominator: d.toString() });
}

/** Pure deterministic procurement-only result. A02 service must independently
 * persist and guard the exact verified original input/evidence; this result is
 * not permission/readiness, nor a replacement for the immutable receipts. */
export function calculateA02Procurement(input: unknown): A02ProcurementResult {
  let parsed: A02ProcurementInput;
  try {
    parsed = parseInput(input);
  } catch (e) {
    if (e instanceof A02ProcurementError) throw e;
    // A proxy/descriptor trap or malformed input is never authoritative.
    return fail();
  }
  const lines = Object.freeze(
    parsed.occurrences.map((o, i) => calculateLine(parsed, o, i)),
  );
  const issues = lines.flatMap((line) => line.issues);
  let exactCost: ExactPair | null = null;
  if (!issues.length) {
    try {
      exactCost = scopeTotal(lines, parsed);
    } catch (e) {
      if (!(e instanceof A02ProcurementError)) throw e;
      issues.push(issue(e.code, parsed.draftVersionRef, 'scope.exactCost'));
    }
  }
  const scope = Object.freeze({
    kind: 'PROCUREMENT_ONLY' as const,
    currency: parsed.calculationCurrency,
    costBasisPolicyVersionRef: parsed.costBasisPolicyVersionRef,
    occurrenceRefs: Object.freeze(
      parsed.occurrences.map((o) => o.occurrenceRef),
    ),
    exactCost,
  });
  return Object.freeze({
    kind: parsed.kind,
    costingRef: parsed.costingRef,
    draftVersionRef: parsed.draftVersionRef,
    technicalBasisRef: parsed.technicalBasisRef,
    sellerFinancialProfileVersionRef: parsed.sellerFinancialProfileVersionRef,
    calculationCurrency: parsed.calculationCurrency,
    costBasisPolicyVersionRef: parsed.costBasisPolicyVersionRef,
    algorithmVersion: A02_PROCUREMENT_ALGORITHM,
    state: exactCost === null ? 'INCOMPLETE' : 'CALCULATED',
    lines,
    scope,
    issues: Object.freeze(issues),
  });
}
