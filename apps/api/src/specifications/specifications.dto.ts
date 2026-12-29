import { StaffError } from '../identity/errors.js';
import type { DecisionBody } from './live-match.js';

const controlText = (value: string) =>
  Array.from(value).some((ch) => {
    const code = ch.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159);
  });
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const HEX = /^[0-9a-f]{64}$/;
function invalid(field: string): never {
  throw new StaffError('VALIDATION_ERROR', [{ field, code: 'INVALID' }]);
}
export function specificationUuid(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field);
  return value.toLowerCase();
}
export function specificationVersion(value: unknown): number {
  if (typeof value !== 'string' || !/^"(0|[1-9][0-9]{0,8})"$/.test(value))
    invalid('If-Match');
  return Number(value.slice(1, -1));
}
export function specificationPage(
  value: unknown,
  defaultValue = 50,
  max = 50,
): number {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'string' || !/^\d{1,4}$/.test(value))
    invalid('pagination');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) invalid('pagination');
  return n;
}
export function specificationLimit(value: unknown): number {
  const n = specificationPage(value);
  if (n < 1) invalid('limit');
  return n;
}
function object(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    invalid('body');
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(body, k))
  )
    invalid('body');
  return body;
}
export function emptyCommand(value: unknown): void {
  object(value, []);
}
export function selectionCommand(value: unknown): boolean {
  const body = object(value, ['selected']);
  if (typeof body.selected !== 'boolean') invalid('selected');
  return body.selected;
}
export function decisionCommand(value: unknown): DecisionBody {
  const body = object(value, [
    'ordinal',
    'rowDigest',
    'kind',
    'productId',
    'revisionId',
    'modificationEvidence',
    'confirmedUnitLiteral',
    'reason',
  ]);
  if (
    typeof body.ordinal !== 'number' ||
    !Number.isSafeInteger(body.ordinal) ||
    body.ordinal < 1 ||
    body.ordinal > 2048
  )
    invalid('ordinal');
  if (typeof body.rowDigest !== 'string' || !HEX.test(body.rowDigest))
    invalid('rowDigest');
  if (
    typeof body.reason !== 'string' ||
    !body.reason.trim() ||
    Array.from(body.reason).length > 2048 ||
    controlText(body.reason)
  )
    invalid('reason');
  if (body.kind !== 'MANUAL_IDENTIFICATION' && body.kind !== 'MARK_UNRESOLVED')
    invalid('kind');
  if (body.kind === 'MARK_UNRESOLVED') {
    if (
      body.productId !== null ||
      body.revisionId !== null ||
      body.modificationEvidence !== null ||
      body.confirmedUnitLiteral !== null
    )
      invalid('decision');
    return body as unknown as DecisionBody;
  }
  const productId = specificationUuid(body.productId, 'productId'),
    revisionId = specificationUuid(body.revisionId, 'revisionId');
  if (
    body.modificationEvidence !== 'SPECIFIED' &&
    body.modificationEvidence !== 'CONFIRMED_NONE'
  )
    invalid('modificationEvidence');
  if (
    body.confirmedUnitLiteral !== null &&
    (typeof body.confirmedUnitLiteral !== 'string' ||
      !body.confirmedUnitLiteral.trim() ||
      Array.from(body.confirmedUnitLiteral).length > 160 ||
      controlText(body.confirmedUnitLiteral))
  )
    invalid('confirmedUnitLiteral');
  return { ...body, productId, revisionId } as unknown as DecisionBody;
}
export function specificationGroupId(value: unknown): string {
  if (typeof value !== 'string' || !HEX.test(value)) invalid('groupId');
  return value;
}
