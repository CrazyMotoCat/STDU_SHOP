/** Native A02-C accepts only explicit closed adoption of sealed synthetic plans. */
import { closed, invalid, uuid } from '../../costing.dto.js';
import {
  parseCreate as previousCreate,
  parseSuccessor as previousSuccessor,
} from '../dto.js';
export {
  canonical,
  digest,
  invalid,
  readPermission,
  writePermission,
  selectPermission,
  calculatePermission,
  sourcePermissions,
  requireHeaders,
  listQuery,
  emptyQuery,
  uuid,
  candidateQuery,
  parseCalculate,
  type CalculateInput,
  type Decision,
} from '../dto.js';
export const CONFIRMATION_KINDS = [
  'COMPONENT',
  'ALLOCATION',
  'LOGISTICS',
  'PORTION',
  'CONVERSION',
  'FINISHED_ANCHOR',
  'COVERAGE_UNKNOWN',
] as const;
export type ConfirmationKind = (typeof CONFIRMATION_KINDS)[number];
export type Slot = {
  kind: ConfirmationKind;
  subjectRef: string;
  evidenceRef: string;
};
export type CompositionDecision =
  | { kind: 'UNKNOWN'; reason: string }
  | {
      kind: 'SELECT_PLAN';
      planVersionRef: string;
      economicBasisVersionRef: string;
      sellableBasisVersionRef: string;
      confirmations: Slot[];
      reason: string;
    };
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
export function slotKey(s: Slot) {
  return `${s.kind}:${s.subjectRef}:${s.evidenceRef}`;
}
export function sortSlots(s: Slot[]): Slot[] {
  return [...s].sort((a, b) =>
    slotKey(a) < slotKey(b) ? -1 : slotKey(a) > slotKey(b) ? 1 : 0,
  );
}
export function parseSlots(value: unknown): Slot[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 256)
    return invalid();
  const slots = value.map((v) => {
    const x = closed(v, ['kind', 'subjectRef', 'evidenceRef']);
    if (
      typeof x.kind !== 'string' ||
      !CONFIRMATION_KINDS.includes(x.kind as ConfirmationKind)
    )
      return invalid();
    return {
      kind: x.kind as ConfirmationKind,
      subjectRef: uuid(x.subjectRef),
      evidenceRef: uuid(x.evidenceRef),
    };
  });
  if (
    new Set(slots.map(slotKey)).size !== slots.length ||
    new Set(slots.map((x) => `${x.kind}:${x.subjectRef}`)).size !== slots.length
  )
    return invalid();
  return sortSlots(slots);
}
export function parseComposition(value: unknown): CompositionDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  if ((value as Record<string, unknown>).kind === 'UNKNOWN') {
    const x = closed(value, ['kind', 'reason']);
    return { kind: 'UNKNOWN', reason: reason(x.reason) };
  }
  const x = closed(value, [
    'kind',
    'planVersionRef',
    'economicBasisVersionRef',
    'sellableBasisVersionRef',
    'confirmations',
    'reason',
  ]);
  if (x.kind !== 'SELECT_PLAN') return invalid();
  return {
    kind: 'SELECT_PLAN',
    planVersionRef: uuid(x.planVersionRef),
    economicBasisVersionRef: uuid(x.economicBasisVersionRef),
    sellableBasisVersionRef: uuid(x.sellableBasisVersionRef),
    confirmations: parseSlots(x.confirmations),
    reason: reason(x.reason),
  };
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
export function parseCreate(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'compositionDecision'))
    return { legacy: true as const, body: previousCreate(v).body };
  const { compositionDecision, ...old } = v;
  const parsed = previousCreate(old),
    composition = parseComposition(compositionDecision);
  if (
    parsed.legacy ||
    composition.kind !== 'UNKNOWN' ||
    composition.reason !== 'NOT_SELECTED'
  )
    return invalid();
  return {
    legacy: false as const,
    body: { ...parsed.body, compositionDecision: composition },
  };
}
export function parseSuccessor(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'compositionDecision'))
    return { legacy: true as const, body: previousSuccessor(v).body };
  const { compositionDecision, ...old } = v;
  const parsed = previousSuccessor(old);
  if (parsed.legacy) return invalid();
  return {
    legacy: false as const,
    body: {
      ...parsed.body,
      compositionDecision: parseComposition(compositionDecision),
    },
  };
}
export function compositionQuery(value: unknown) {
  const x = closed(value, ['costBasisPolicyVersionRef']);
  return { costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef) };
}
export type CreateInput = ReturnType<typeof parseCreate>;
export type SuccessorInput = ReturnType<typeof parseSuccessor>;
