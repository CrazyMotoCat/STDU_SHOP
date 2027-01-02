/** Native A02-L accepts explicit closed synthetic pricing evidence only. */
import { closed, invalid, uuid } from '../../costing.dto.js';
import {
  parseCreate as previousCreate,
  parseSuccessor as previousSuccessor,
} from '../c/dto.js';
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
  parseCalculate,
  type CalculateInput,
  type Decision,
  type CompositionDecision,
} from '../c/dto.js';
type Unknown = { kind: 'UNKNOWN'; reason: string };
export type TreatmentChoice =
  | Unknown
  | {
      kind: 'SELECTED';
      treatmentRuleVersionRef: string;
      evidenceRef: string;
      reason: string;
    };
export type RuleChoice =
  | Unknown
  | {
      kind: 'SELECTED';
      selectedRuleVersionRef: string;
      candidateRuleVersionRefs: string[];
      ruleEvidenceRef: string;
      reason: string;
    };
export type DiscountChoice =
  | Unknown
  | {
      kind: 'SELECTED';
      discountPlanVersionRef: string;
      evidenceRef: string;
      reason: string;
    };
export type LineDecision = {
  salesLineRef: string;
  treatmentChoice: TreatmentChoice;
  ruleChoice: RuleChoice;
};
export type SalesDecision =
  | Unknown
  | {
      kind: 'SELECT_PRICING';
      pricingPlanVersionRef: string;
      catalogVersionRef: string;
      profileVersionRef: string;
      lineDecisions: LineDecision[];
      discountChoice: DiscountChoice;
      reason: string;
    };
export function reason(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    Array.from(value).length < 1 ||
    Array.from(value).length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    return invalid();
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
const byRef = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function refs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 128)
    return invalid();
  const ids = value.map(uuid).sort(byRef);
  if (new Set(ids).size !== ids.length) return invalid();
  return ids;
}
function unknown(value: unknown): Unknown {
  const x = closed(value, ['kind', 'reason']);
  if (x.kind !== 'UNKNOWN') return invalid();
  return { kind: 'UNKNOWN', reason: reason(x.reason) };
}
function treatment(value: unknown): TreatmentChoice {
  const v = record(value);
  if (v.kind === 'UNKNOWN') return unknown(v);
  const x = closed(v, [
    'kind',
    'treatmentRuleVersionRef',
    'evidenceRef',
    'reason',
  ]);
  if (x.kind !== 'SELECTED') return invalid();
  return {
    kind: 'SELECTED',
    treatmentRuleVersionRef: uuid(x.treatmentRuleVersionRef),
    evidenceRef: uuid(x.evidenceRef),
    reason: reason(x.reason),
  };
}
function rule(value: unknown): RuleChoice {
  const v = record(value);
  if (v.kind === 'UNKNOWN') return unknown(v);
  const x = closed(v, [
    'kind',
    'selectedRuleVersionRef',
    'candidateRuleVersionRefs',
    'ruleEvidenceRef',
    'reason',
  ]);
  if (x.kind !== 'SELECTED') return invalid();
  const selected = uuid(x.selectedRuleVersionRef),
    candidates = refs(x.candidateRuleVersionRefs);
  if (!candidates.includes(selected)) return invalid();
  return {
    kind: 'SELECTED',
    selectedRuleVersionRef: selected,
    candidateRuleVersionRefs: candidates,
    ruleEvidenceRef: uuid(x.ruleEvidenceRef),
    reason: reason(x.reason),
  };
}
function discount(value: unknown): DiscountChoice {
  const v = record(value);
  if (v.kind === 'UNKNOWN') return unknown(v);
  const x = closed(v, [
    'kind',
    'discountPlanVersionRef',
    'evidenceRef',
    'reason',
  ]);
  if (x.kind !== 'SELECTED') return invalid();
  return {
    kind: 'SELECTED',
    discountPlanVersionRef: uuid(x.discountPlanVersionRef),
    evidenceRef: uuid(x.evidenceRef),
    reason: reason(x.reason),
  };
}
export function parseSales(value: unknown): SalesDecision {
  const v = record(value);
  if (v.kind === 'UNKNOWN') return unknown(v);
  const x = closed(v, [
    'kind',
    'pricingPlanVersionRef',
    'catalogVersionRef',
    'profileVersionRef',
    'lineDecisions',
    'discountChoice',
    'reason',
  ]);
  if (
    x.kind !== 'SELECT_PRICING' ||
    !Array.isArray(x.lineDecisions) ||
    x.lineDecisions.length < 1 ||
    x.lineDecisions.length > 32
  )
    return invalid();
  const decisions = x.lineDecisions
    .map((v) => {
      const row = closed(v, ['salesLineRef', 'treatmentChoice', 'ruleChoice']);
      return {
        salesLineRef: uuid(row.salesLineRef),
        treatmentChoice: treatment(row.treatmentChoice),
        ruleChoice: rule(row.ruleChoice),
      };
    })
    .sort((a, b) => byRef(a.salesLineRef, b.salesLineRef));
  if (new Set(decisions.map((d) => d.salesLineRef)).size !== decisions.length)
    return invalid();
  return {
    kind: 'SELECT_PRICING',
    pricingPlanVersionRef: uuid(x.pricingPlanVersionRef),
    catalogVersionRef: uuid(x.catalogVersionRef),
    profileVersionRef: uuid(x.profileVersionRef),
    lineDecisions: decisions,
    discountChoice: discount(x.discountChoice),
    reason: reason(x.reason),
  };
}
export function parseCreate(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'salesDecision'))
    return { legacy: true as const, body: previousCreate(v).body };
  const { salesDecision, ...old } = v;
  const p = previousCreate(old),
    s = parseSales(salesDecision);
  if (p.legacy || s.kind !== 'UNKNOWN' || s.reason !== 'NOT_SELECTED')
    return invalid();
  return { legacy: false as const, body: { ...p.body, salesDecision: s } };
}
export function parseSuccessor(value: unknown) {
  const v = record(value);
  if (!Object.hasOwn(v, 'salesDecision'))
    return { legacy: true as const, body: previousSuccessor(v).body };
  const { salesDecision, ...old } = v;
  const p = previousSuccessor(old),
    s = parseSales(salesDecision);
  if (
    p.legacy ||
    (s.kind === 'SELECT_PRICING' &&
      p.body.compositionDecision.kind !== 'SELECT_PLAN')
  )
    return invalid();
  return { legacy: false as const, body: { ...p.body, salesDecision: s } };
}
export function pricingQuery(value: unknown) {
  const x = closed(value, [
    'costBasisPolicyVersionRef',
    'compositionPlanVersionRef',
  ]);
  return {
    costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef),
    compositionPlanVersionRef: uuid(x.compositionPlanVersionRef),
  };
}
export type CreateInput = ReturnType<typeof parseCreate>;
export type SuccessorInput = ReturnType<typeof parseSuccessor>;
