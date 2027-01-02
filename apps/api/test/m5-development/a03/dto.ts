/** A03 only closed source references, explicit bind or UNKNOWN, and decision intent. */
import { closed, invalid, uuid } from '../costing.dto.js';
import {
  parseCreate as previousCreate,
  parseSuccessor as previousSuccessor,
  reason,
} from '../a02/l/dto.js';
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
  compositionQuery,
  pricingQuery,
  parseCalculate,
  type CalculateInput,
  type Decision,
  type CompositionDecision,
  type SalesDecision,
} from '../a02/l/dto.js';
export const marginDecidePermission = 'pricing.margin.decide';
export type ScopeKind = 'LINE' | 'SECTION' | 'WHOLE';
export type BindingChoice = {
  scopeKind: ScopeKind;
  scopeRef: string;
  policyVersionRef: string;
  evidenceRef: string;
  reason: string;
};
export type MarginDecision =
  | { kind: 'UNKNOWN'; reason: string }
  | {
      kind: 'SELECT_POLICY_SET';
      scopeSetVersionRef: string;
      bindings: BindingChoice[];
      reason: string;
    };
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid();
  return v as Record<string, unknown>;
}
export const scopeKey = (v: { scopeKind: ScopeKind; scopeRef: string }) =>
  v.scopeKind + ':' + v.scopeRef;
const ascii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function parseMargin(v: unknown): MarginDecision {
  const x = record(v);
  if (x.kind === 'UNKNOWN') {
    const u = closed(x, ['kind', 'reason']);
    return { kind: 'UNKNOWN', reason: reason(u.reason) };
  }
  const p = closed(x, ['kind', 'scopeSetVersionRef', 'bindings', 'reason']);
  if (
    p.kind !== 'SELECT_POLICY_SET' ||
    !Array.isArray(p.bindings) ||
    p.bindings.length < 1 ||
    p.bindings.length > 65
  )
    return invalid();
  const bindings: BindingChoice[] = p.bindings
    .map((y): BindingChoice => {
      const d = closed(y, [
        'scopeKind',
        'scopeRef',
        'policyVersionRef',
        'evidenceRef',
        'reason',
      ]);
      if (
        d.scopeKind !== 'LINE' &&
        d.scopeKind !== 'SECTION' &&
        d.scopeKind !== 'WHOLE'
      )
        return invalid();
      return {
        scopeKind: d.scopeKind,
        scopeRef: uuid(d.scopeRef),
        policyVersionRef: uuid(d.policyVersionRef),
        evidenceRef: uuid(d.evidenceRef),
        reason: reason(d.reason),
      };
    })
    .sort((a, b) => ascii(scopeKey(a), scopeKey(b)));
  if (
    new Set(bindings.map(scopeKey)).size !== bindings.length ||
    new Set(bindings.map((b) => b.policyVersionRef)).size !== bindings.length ||
    bindings.filter((b) => b.scopeKind === 'WHOLE').length > 1
  )
    return invalid();
  return {
    kind: 'SELECT_POLICY_SET',
    scopeSetVersionRef: uuid(p.scopeSetVersionRef),
    bindings,
    reason: reason(p.reason),
  };
}
export function parseCreate(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'marginDecision'))
    return { legacy: true as const, body: previousCreate(v).body };
  const { marginDecision, ...old } = v,
    p = previousCreate(old),
    m = parseMargin(marginDecision);
  if (p.legacy || m.kind !== 'UNKNOWN' || m.reason !== 'NOT_SELECTED')
    return invalid();
  return { legacy: false as const, body: { ...p.body, marginDecision: m } };
}
export function parseSuccessor(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'marginDecision'))
    return { legacy: true as const, body: previousSuccessor(v).body };
  const { marginDecision, ...old } = v,
    p = previousSuccessor(old),
    m = parseMargin(marginDecision);
  if (
    p.legacy ||
    (m.kind === 'SELECT_POLICY_SET' &&
      (p.body.compositionDecision.kind !== 'SELECT_PLAN' ||
        p.body.salesDecision.kind !== 'SELECT_PRICING'))
  )
    return invalid();
  return { legacy: false as const, body: { ...p.body, marginDecision: m } };
}
export function marginQuery(v: unknown) {
  const x = closed(v, [
    'costBasisPolicyVersionRef',
    'compositionPlanVersionRef',
    'pricingPlanVersionRef',
  ]);
  return {
    costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef),
    compositionPlanVersionRef: uuid(x.compositionPlanVersionRef),
    pricingPlanVersionRef: uuid(x.pricingPlanVersionRef),
  };
}
export function parseMarginException(
  v: unknown,
  pathCheckRef: string,
): {
  calculationVersionRef: string;
  checkRef: string;
  policyVersionRef: string;
  outcome: 'APPROVE' | 'REJECT';
  reason: string;
} {
  const x = closed(v, [
    'calculationVersionRef',
    'checkRef',
    'policyVersionRef',
    'outcome',
    'reason',
  ]);
  const checkRef = uuid(x.checkRef);
  if (
    checkRef !== pathCheckRef ||
    (x.outcome !== 'APPROVE' && x.outcome !== 'REJECT')
  )
    return invalid();
  return {
    calculationVersionRef: uuid(x.calculationVersionRef),
    checkRef,
    policyVersionRef: uuid(x.policyVersionRef),
    outcome: x.outcome,
    reason: reason(x.reason),
  };
}
export type CreateInput = ReturnType<typeof parseCreate>;
export type SuccessorInput = ReturnType<typeof parseSuccessor>;
export type MarginExceptionInput = ReturnType<typeof parseMarginException>;
