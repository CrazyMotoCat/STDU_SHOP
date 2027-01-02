import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { StaffError } from '../../src/identity/errors.js';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const MAX_OCCURRENCES = 32;
export const MAX_CANDIDATES = 50;
export const MAX_PAGE = 50;
export const sourcePermissions = [
  'suppliers.read',
  'suppliers.offers.read',
  'catalog.products.read',
  'catalog.references.read',
  'sellers.read',
] as const;
export const readPermission = 'pricing.costings.read';
export const writePermission = 'pricing.costings.write';
export const selectPermission = 'pricing.procurement.select';
export const invalid = (): never => {
  throw new StaffError('VALIDATION_ERROR');
};

export type ClosedObject = Record<string, unknown>;
export function closed(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): ClosedObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  const result = value as ClosedObject;
  const keys = Object.keys(result);
  if (
    !required.every((key) => Object.hasOwn(result, key)) ||
    keys.some((key) => !required.includes(key) && !optional.includes(key))
  )
    return invalid();
  return result;
}
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) return invalid();
  return value;
}
function exact<const T extends string>(value: unknown, expected: T): T {
  if (value !== expected) return invalid();
  return expected;
}
function reason(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value !== value.trim() ||
    Array.from(value).length < 1 ||
    Array.from(value).length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    return invalid();
  return value;
}
function confirmation(value: unknown) {
  const x = closed(value, [
    'unitConfirmation',
    'billingConfirmation',
    'amountBasisConfirmation',
    'fxConfirmation',
  ]);
  const unit = closed(x.unitConfirmation, [
    'kind',
    'priceUnit',
    'requestedUnit',
    'evidenceRef',
  ]);
  const billing = closed(x.billingConfirmation, ['kind', 'evidenceRef']);
  const basis = closed(x.amountBasisConfirmation, [
    'sourceBasis',
    'operation',
    'evidenceRef',
  ]);
  const fx = closed(x.fxConfirmation, [
    'kind',
    'fromCurrency',
    'toCurrency',
    'evidenceRef',
  ]);
  return {
    unitConfirmation: {
      kind: exact(unit.kind, 'IDENTICAL'),
      priceUnit: exact(unit.priceUnit, 'PCS'),
      requestedUnit: exact(unit.requestedUnit, 'PCS'),
      evidenceRef: uuid(unit.evidenceRef),
    },
    billingConfirmation: {
      kind: exact(billing.kind, 'AS_CONVERTED'),
      evidenceRef: uuid(billing.evidenceRef),
    },
    amountBasisConfirmation: {
      sourceBasis: exact(basis.sourceBasis, 'EXPLICIT_NO_COMPONENT'),
      operation: exact(basis.operation, 'WHOLE_QUOTED'),
      evidenceRef: uuid(basis.evidenceRef),
    },
    fxConfirmation: {
      kind: exact(fx.kind, 'IDENTICAL_CURRENCY'),
      fromCurrency: exact(fx.fromCurrency, 'DST'),
      toCurrency: exact(fx.toCurrency, 'DST'),
      evidenceRef: uuid(fx.evidenceRef),
    },
  };
}
export type Confirmation = ReturnType<typeof confirmation>;
export type NewChoice = {
  kind: 'NEW_CHOICE';
  occurrenceRef: string;
  offerRef: string;
  offerRevisionRef: string;
  reason: string;
} & Confirmation;
export type Rebind = {
  kind: 'REBIND';
  occurrenceRef: string;
  parentChoiceVersionRef: string;
  reason: string;
};
export type UnknownChoice = {
  kind: 'UNKNOWN';
  occurrenceRef: string;
  reason: string;
};
export type ProcurementDecision = NewChoice | Rebind | UnknownChoice;

export function parseDecision(input: unknown): ProcurementDecision {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return invalid();
  const value = input as ClosedObject;
  if (value.kind === 'NEW_CHOICE') {
    const x = closed(value, [
      'kind',
      'occurrenceRef',
      'offerRef',
      'offerRevisionRef',
      'reason',
      'unitConfirmation',
      'billingConfirmation',
      'amountBasisConfirmation',
      'fxConfirmation',
    ]);
    return {
      kind: 'NEW_CHOICE',
      occurrenceRef: uuid(x.occurrenceRef),
      offerRef: uuid(x.offerRef),
      offerRevisionRef: uuid(x.offerRevisionRef),
      reason: reason(x.reason),
      ...confirmation({
        unitConfirmation: x.unitConfirmation,
        billingConfirmation: x.billingConfirmation,
        amountBasisConfirmation: x.amountBasisConfirmation,
        fxConfirmation: x.fxConfirmation,
      }),
    };
  }
  if (value.kind === 'REBIND') {
    const x = closed(value, [
      'kind',
      'occurrenceRef',
      'parentChoiceVersionRef',
      'reason',
    ]);
    return {
      kind: 'REBIND',
      occurrenceRef: uuid(x.occurrenceRef),
      parentChoiceVersionRef: uuid(x.parentChoiceVersionRef),
      reason: reason(x.reason),
    };
  }
  if (value.kind === 'UNKNOWN') {
    const x = closed(value, ['kind', 'occurrenceRef', 'reason']);
    return {
      kind: 'UNKNOWN',
      occurrenceRef: uuid(x.occurrenceRef),
      reason: reason(x.reason),
    };
  }
  return invalid();
}
export function parseCreate(input: unknown) {
  const x = closed(input, [
    'inquiryId',
    'technicalBasisVersionRef',
    'sellerFinancialProfileVersionRef',
    'calculationCurrency',
  ]);
  return {
    inquiryId: uuid(x.inquiryId),
    technicalBasisVersionRef: uuid(x.technicalBasisVersionRef),
    sellerFinancialProfileVersionRef: uuid(x.sellerFinancialProfileVersionRef),
    calculationCurrency: exact(x.calculationCurrency, 'DST'),
  };
}
export function parseSuccessor(input: unknown) {
  const x = closed(input, ['parentDraftVersionRef', 'procurementDecisions']);
  if (
    !Array.isArray(x.procurementDecisions) ||
    x.procurementDecisions.length < 1 ||
    x.procurementDecisions.length > MAX_OCCURRENCES
  )
    return invalid();
  const decisions = x.procurementDecisions
    .map(parseDecision)
    .sort((a, b) =>
      a.occurrenceRef < b.occurrenceRef
        ? -1
        : a.occurrenceRef > b.occurrenceRef
          ? 1
          : 0,
    );
  if (new Set(decisions.map((d) => d.occurrenceRef)).size !== decisions.length)
    return invalid();
  return {
    parentDraftVersionRef: uuid(x.parentDraftVersionRef),
    procurementDecisions: decisions,
  };
}
export type CreateInput = ReturnType<typeof parseCreate>;
export type SuccessorInput = ReturnType<typeof parseSuccessor>;

export function requireHeaders(request: Request) {
  const etag = request.headers['if-match'];
  const key = request.headers['idempotency-key'];
  if (
    typeof etag !== 'string' ||
    !/^"[1-9][0-9]{0,9}"$/.test(etag) ||
    typeof key !== 'string' ||
    !uuidV4Pattern.test(key)
  )
    return invalid();
  const version = Number(etag.slice(1, -1));
  if (!Number.isSafeInteger(version) || version > 2147483647) return invalid();
  return { version, key };
}
export function listQuery(input: unknown) {
  const x = closed(input, ['inquiryId'], ['limit', 'cursor']);
  let limit = MAX_PAGE;
  if (Object.hasOwn(x, 'limit')) {
    if (typeof x.limit !== 'string' || !/^[1-9][0-9]?$/.test(x.limit))
      return invalid();
    limit = Number(x.limit);
    if (limit > MAX_PAGE) return invalid();
  }
  return {
    inquiryId: uuid(x.inquiryId),
    limit,
    cursor: Object.hasOwn(x, 'cursor') ? uuid(x.cursor) : null,
  };
}
export function candidateQuery(input: unknown) {
  return uuid(closed(input, ['occurrenceRef']).occurrenceRef);
}
export function emptyQuery(input: unknown) {
  closed(input, []);
}
export function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value))
    return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const x = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(x[k]))
        .join(',') +
      '}'
    );
  }
  throw new Error('Invalid canonical input');
}
export function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}
export function requestedConfirmation(source: NewChoice): Confirmation {
  return {
    unitConfirmation: source.unitConfirmation,
    billingConfirmation: source.billingConfirmation,
    amountBasisConfirmation: source.amountBasisConfirmation,
    fxConfirmation: source.fxConfirmation,
  };
}
