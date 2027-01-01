import { StaffError } from '../identity/errors.js';
import { HEX, specificationUuid } from './specifications.dto.js';
import type {
  EngineeringChangeBody,
  EngineeringCommandBody,
} from './live-engineering.js';

function invalid(field: string): never {
  throw new StaffError('VALIDATION_ERROR', [{ field, code: 'INVALID' }]);
}
const text = (v: unknown, field: string, max = 2048): string => {
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    v.length > max ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(v.replace(/[\t\r\n]/gu, ''))
  )
    invalid(field);
  return v;
};
const hash = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !HEX.test(v)) invalid(field);
  return v;
};
const obj = (
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> => {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    invalid('body');
  return value as Record<string, unknown>;
};
const ordinal = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 2048)
    invalid('ordinal');
  return v;
};
const maybeId = (v: unknown, name: string) =>
  v === null ? null : specificationUuid(v, name);
function change(value: unknown): EngineeringChangeBody {
  const c = obj(value, [
    'ordinal',
    'rowDigest',
    'kind',
    'productId',
    'revisionId',
    'quantityDecimal',
    'unitLiteral',
    'technicalNote',
    'reason',
  ]);
  if (
    c.kind !== 'TECHNICAL_EDIT' &&
    c.kind !== 'MANUAL_IDENTIFICATION' &&
    c.kind !== 'MANUAL_SUBSTITUTION' &&
    c.kind !== 'MARK_UNRESOLVED'
  )
    invalid('kind');
  const productId = maybeId(c.productId, 'productId'),
    revisionId = maybeId(c.revisionId, 'revisionId');
  if (
    (productId === null) !== (revisionId === null) ||
    (c.kind === 'MARK_UNRESOLVED' && productId !== null) ||
    ((c.kind === 'MANUAL_IDENTIFICATION' || c.kind === 'MANUAL_SUBSTITUTION') &&
      productId === null)
  )
    invalid('target');
  const quantityDecimal = c.quantityDecimal;
  if (
    quantityDecimal !== null &&
    (typeof quantityDecimal !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/u.test(quantityDecimal) ||
      !/[1-9]/u.test(quantityDecimal))
  )
    invalid('quantityDecimal');
  const unitLiteral =
    c.unitLiteral === null ? null : text(c.unitLiteral, 'unitLiteral', 160);
  if (
    unitLiteral !== null &&
    (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(unitLiteral) ||
      /^[=+@-]/u.test(unitLiteral.trimStart()))
  )
    invalid('unitLiteral');
  return {
    ordinal: ordinal(c.ordinal),
    rowDigest: hash(c.rowDigest, 'rowDigest'),
    kind: c.kind,
    productId,
    revisionId,
    quantityDecimal,
    unitLiteral,
    technicalNote:
      c.technicalNote === null ? null : text(c.technicalNote, 'technicalNote'),
    reason: text(c.reason, 'reason'),
  };
}
export function engineeringCommand(
  value: unknown,
  approve: boolean,
): EngineeringCommandBody {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid('body');
  const kind = (value as Record<string, unknown>).kind;
  if (approve !== (kind === 'APPROVE')) invalid('kind');
  const common = ['kind', 'planId', 'revisionDigest'];
  let keys: string[];
  switch (kind) {
    case 'CREATE':
    case 'SUBMIT':
    case 'RETURN':
    case 'APPROVE':
      keys = ['reason'];
      break;
    case 'REVISE':
      keys = ['reason', 'resetSource', 'changes'];
      break;
    case 'ADD_DISCUSSION':
      keys = ['discussionKind', 'blocking', 'ordinal', 'rowDigest', 'text'];
      break;
    case 'RESPOND':
      keys = ['discussionId', 'text'];
      break;
    case 'RESOLVE_DISCUSSION':
      keys = ['discussionId', 'reason'];
      break;
    default:
      return invalid('kind');
  }
  const b = obj(value, [...common, ...keys]);
  const planId = specificationUuid(b.planId, 'planId');
  if (kind === 'CREATE' && b.revisionDigest !== null) invalid('revisionDigest');
  const revisionDigest =
    kind === 'CREATE' ? null : hash(b.revisionDigest, 'revisionDigest');
  const base = { planId, revisionDigest };
  switch (kind) {
    case 'CREATE':
    case 'SUBMIT':
    case 'RETURN':
    case 'APPROVE':
      return { ...base, kind, reason: text(b.reason, 'reason') };
    case 'REVISE': {
      if (
        typeof b.resetSource !== 'boolean' ||
        !Array.isArray(b.changes) ||
        b.changes.length > 8
      )
        invalid('changes');
      const changes = b.changes.map(change);
      if (new Set(changes.map((c) => c.ordinal)).size !== changes.length)
        invalid('changes');
      return {
        ...base,
        kind,
        reason: text(b.reason, 'reason'),
        resetSource: b.resetSource,
        changes,
      };
    }
    case 'ADD_DISCUSSION': {
      const k = b.discussionKind;
      if (
        k !== 'COMMENT' &&
        k !== 'QUESTION' &&
        k !== 'REMARK' &&
        k !== 'CHECK_ITEM'
      )
        invalid('discussionKind');
      if (
        typeof b.blocking !== 'boolean' ||
        (k === 'COMMENT' && b.blocking) ||
        (b.ordinal === null) !== (b.rowDigest === null)
      )
        invalid('discussion');
      return {
        ...base,
        kind,
        discussionKind: k,
        blocking: b.blocking,
        ordinal: b.ordinal === null ? null : ordinal(b.ordinal),
        rowDigest: b.rowDigest === null ? null : hash(b.rowDigest, 'rowDigest'),
        text: text(b.text, 'text'),
      };
    }
    case 'RESPOND':
      return {
        ...base,
        kind,
        discussionId: specificationUuid(b.discussionId, 'discussionId'),
        text: text(b.text, 'text'),
      };
    case 'RESOLVE_DISCUSSION':
      return {
        ...base,
        kind,
        discussionId: specificationUuid(b.discussionId, 'discussionId'),
        reason: text(b.reason, 'reason'),
      };
  }
}
