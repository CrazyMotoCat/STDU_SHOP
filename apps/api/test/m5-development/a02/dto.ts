/** Exact isolated A02-P request boundary. No client-supplied money/rates or receipt bodies. */
import {
  closed,
  uuid,
  invalid,
  parseCreate as parseA01Create,
  parseSuccessor as parseA01Successor,
  MAX_OCCURRENCES,
} from '../costing.dto.js';
export {
  canonical,
  digest,
  requireHeaders,
  listQuery,
  emptyQuery,
  uuid,
  invalid,
  sourcePermissions,
  readPermission,
  writePermission,
  selectPermission,
} from '../costing.dto.js';
export const calculatePermission = 'pricing.costings.calculate';
export type NewChoice = {
  kind: 'NEW_CHOICE';
  occurrenceRef: string;
  offerRef: string;
  offerRevisionRef: string;
  unitEvidenceRef: string;
  billingEvidenceRef: string;
  amountBasisEvidenceRef: string;
  fxEvidenceRef: string;
  reason: string;
};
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
export type Decision = NewChoice | Rebind | UnknownChoice;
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
function parseDecision(value: unknown): Decision {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  const kind = (value as Record<string, unknown>).kind;
  if (kind === 'NEW_CHOICE') {
    const x = closed(value, [
      'kind',
      'occurrenceRef',
      'offerRef',
      'offerRevisionRef',
      'unitEvidenceRef',
      'billingEvidenceRef',
      'amountBasisEvidenceRef',
      'fxEvidenceRef',
      'reason',
    ]);
    return {
      kind,
      occurrenceRef: uuid(x.occurrenceRef),
      offerRef: uuid(x.offerRef),
      offerRevisionRef: uuid(x.offerRevisionRef),
      unitEvidenceRef: uuid(x.unitEvidenceRef),
      billingEvidenceRef: uuid(x.billingEvidenceRef),
      amountBasisEvidenceRef: uuid(x.amountBasisEvidenceRef),
      fxEvidenceRef: uuid(x.fxEvidenceRef),
      reason: reason(x.reason),
    };
  }
  if (kind === 'REBIND') {
    const x = closed(value, [
      'kind',
      'occurrenceRef',
      'parentChoiceVersionRef',
      'reason',
    ]);
    return {
      kind,
      occurrenceRef: uuid(x.occurrenceRef),
      parentChoiceVersionRef: uuid(x.parentChoiceVersionRef),
      reason: reason(x.reason),
    };
  }
  if (kind === 'UNKNOWN') {
    const x = closed(value, ['kind', 'occurrenceRef', 'reason']);
    return {
      kind,
      occurrenceRef: uuid(x.occurrenceRef),
      reason: reason(x.reason),
    };
  }
  return invalid();
}
export function parseCreate(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  if (!Object.hasOwn(value, 'costBasisPolicyVersionRef'))
    return { legacy: true as const, body: parseA01Create(value) };
  const x = closed(value, [
    'inquiryId',
    'technicalBasisVersionRef',
    'sellerFinancialProfileVersionRef',
    'calculationCurrency',
    'costBasisPolicyVersionRef',
  ]);
  if (x.calculationCurrency !== 'DST') return invalid();
  return {
    legacy: false as const,
    body: {
      inquiryId: uuid(x.inquiryId),
      technicalBasisVersionRef: uuid(x.technicalBasisVersionRef),
      sellerFinancialProfileVersionRef: uuid(
        x.sellerFinancialProfileVersionRef,
      ),
      calculationCurrency: 'DST' as const,
      costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef),
    },
  };
}
export function parseSuccessor(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  if (!Object.hasOwn(value, 'costBasisPolicyVersionRef'))
    return { legacy: true as const, body: parseA01Successor(value) };
  const x = closed(value, [
    'parentDraftVersionRef',
    'costBasisPolicyVersionRef',
    'procurementDecisions',
  ]);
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
    legacy: false as const,
    body: {
      parentDraftVersionRef: uuid(x.parentDraftVersionRef),
      costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef),
      procurementDecisions: decisions,
    },
  };
}
export function parseCalculate(value: unknown) {
  return {
    draftVersionRef: uuid(closed(value, ['draftVersionRef']).draftVersionRef),
  };
}
export function candidateQuery(value: unknown) {
  const x = closed(value, ['occurrenceRef', 'costBasisPolicyVersionRef']);
  return {
    occurrenceRef: uuid(x.occurrenceRef),
    costBasisPolicyVersionRef: uuid(x.costBasisPolicyVersionRef),
  };
}
export type CreateInput = ReturnType<typeof parseCreate>;
export type SuccessorInput = ReturnType<typeof parseSuccessor>;
export type CalculateInput = ReturnType<typeof parseCalculate>;
