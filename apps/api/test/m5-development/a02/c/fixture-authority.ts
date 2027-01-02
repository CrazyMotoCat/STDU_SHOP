/** Independent, sealed synthetic economic/sellable basis and plan. Existing
 * procurement/source confirmation remains unchanged and currentness is checked
 * by the native command transaction, never by client-supplied values. */
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../../src/generated/prisma/client.js';
import { StaffError } from '../../../../src/identity/errors.js';
import {
  canonical,
  digest,
  parseSlots,
  sortSlots,
  slotKey,
  type Slot,
  type CompositionDecision,
} from './dto.js';
import {
  recalc,
  type Basis,
  type Seller,
  type Policy,
} from '../fixture-authority.js';
import type { A02ProcurementInput } from '../procurement.js';
import type {
  A02CommercialInput,
  A02CostInput,
  A02CostVersionLink,
  A02CostAllocation,
  A02LogisticsPlan,
  A02EconomicContribution,
  A02AllocationRecipient,
} from '../commercial.js';
import {
  calculateA02CommercialCoverage,
  A02CommercialCoverageError,
  type A02CommercialCoverageInput,
  type A02CommercialCoverageResult,
  type A02ExplicitCoverage,
  type A02SellableContribution,
} from '../commercial-coverage.js';
type Tx = Prisma.TransactionClient;
type Link = { costOccurrenceRef: string };
type TemplateCost<T = A02CostInput> = T extends A02CostInput
  ? Omit<
      T,
      | 'costVersionRef'
      | 'basisOccurrenceRefs'
      | 'basisPolicyVersionRef'
      | 'currency'
      | 'confirmation'
      | 'procurementBindingRef'
      | 'procurementReceiptRef'
    > & { basisOccurrenceRefs: Link[] } & (T['kind'] extends 'PROCUREMENT'
        ? object
        : { confirmationEvidenceRef: string })
  : never;
type TemplateSellable = Omit<A02SellableContribution, 'costOrigin'> & {
  costOrigin:
    | { kind: 'COST_OWNED'; costOccurrenceRef: string }
    | Extract<
        A02SellableContribution['costOrigin'],
        { kind: 'CONFIRMED_FINISHED_PRODUCT' }
      >;
};
type ExplicitBasis = {
  kind: 'EXPLICIT';
  technicalOccurrences: A02ExplicitCoverage['basis']['technicalOccurrences'];
  contributions: TemplateSellable[];
};
type UnknownBasis = { kind: 'UNKNOWN'; reason: string; evidenceRef: string };
type CoverageTemplate =
  | ({
      kind: 'EXPLICIT';
      portions: A02ExplicitCoverage['commercialCoveragePlan']['portions'];
    } & Pick<
      A02ExplicitCoverage,
      'salesLines' | 'sections' | 'quoteGroups' | 'projections'
    >)
  | UnknownBasis;
export type PlanTemplate = {
  kind: 'A02_C_PLAN_V1';
  allocationRecipients: A02AllocationRecipient[];
  costInputs: TemplateCost[];
  allocations: Omit<
    A02CostAllocation,
    'costVersionRef' | 'currency' | 'basisPolicyVersionRef'
  >[];
  logisticsPlans: Omit<A02LogisticsPlan, 'costVersionRef'>[];
  coverage: CoverageTemplate;
};
type BasisRow<S> = {
  id: string;
  tech: string;
  seller: string;
  policy: string;
  current: boolean;
  from: string;
  until: string;
  snapshot: S;
};
type PlanRow = {
  id: string;
  tech: string;
  seller: string;
  policy: string;
  economicId: string;
  sellableId: string;
  current: boolean;
  from: string;
  until: string;
  template: PlanTemplate;
  slots: Slot[];
  templateDigest: string;
};
export type PlanSnapshot = {
  planId: string;
  economicBasisId: string;
  sellableBasisId: string;
  economicBasis: { economicContributions: A02EconomicContribution[] };
  sellableBasis: ExplicitBasis | UnknownBasis;
  template: PlanTemplate;
  confirmationSlots: Slot[];
  planValidFrom: string;
  planValidUntil: string;
  economicValidFrom: string;
  economicValidUntil: string;
  sellableValidFrom: string;
  sellableValidUntil: string;
  templateDigest: string;
};
export type AdoptionReceipt = {
  planAdoptionRef: string;
  confirmations: (Slot & { receiptRef: string })[];
  costVersions: A02CostVersionLink[];
};
export type DraftComposition = {
  kind: 'SELECT_PLAN' | 'UNKNOWN';
  reason: string;
  planId: string | null;
  planSnapshot: PlanSnapshot | null;
  confirmationReceipt: AdoptionReceipt | null;
  inputDigest: string | null;
  input: A02CommercialCoverageInput | null;
  actorId: string;
  createdAt: string;
};
export function unresolvedComposition(): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [
    { field: 'draftVersionRef', code: 'COST_INPUT_UNRESOLVED' },
  ]);
}
function eq(a: unknown, b: unknown) {
  return canonical(a) === canonical(b);
}
function bounded(value: unknown, limit: number) {
  if (Buffer.byteLength(canonical(value), 'utf8') > limit)
    throw new StaffError('INVALID_STATE_TRANSITION', [
      { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
    ]);
}
const basisColumns = Prisma.sql`id::text id,technical_basis_id::text tech,seller_profile_version_id::text seller,cost_basis_policy_version_id::text policy,is_current AS current,m5dev.utc_text(valid_from) AS "from",m5dev.utc_text(valid_until) AS "until",basis_snapshot AS snapshot`;
const planColumns = Prisma.sql`id::text id,technical_basis_id::text tech,seller_profile_version_id::text seller,cost_basis_policy_version_id::text policy,economic_basis_version_id::text AS "economicId",sellable_basis_version_id::text AS "sellableId",is_current AS current,m5dev.utc_text(valid_from) AS "from",m5dev.utc_text(valid_until) AS "until",template,confirmation_slots AS slots,template_digest AS "templateDigest"`;
export type LockedPlan = {
  economic: BasisRow<PlanSnapshot['economicBasis']>;
  sellable: BasisRow<PlanSnapshot['sellableBasis']>;
  plan: PlanRow;
};
export async function lockedPlan(
  tx: Tx,
  ids: {
    planVersionRef: string;
    economicBasisVersionRef: string;
    sellableBasisVersionRef: string;
  },
  basis: Basis,
  seller: Seller,
  policy: Policy,
): Promise<LockedPlan> {
  const [economic] = await tx.$queryRaw<LockedPlan['economic'][]>(
    Prisma.sql`SELECT ${basisColumns} FROM m5dev.fixture_c_economic_basis_version WHERE id=${ids.economicBasisVersionRef}::uuid FOR SHARE`,
  );
  const [sellable] = await tx.$queryRaw<LockedPlan['sellable'][]>(
    Prisma.sql`SELECT ${basisColumns} FROM m5dev.fixture_c_sellable_basis_version WHERE id=${ids.sellableBasisVersionRef}::uuid FOR SHARE`,
  );
  const [plan] = await tx.$queryRaw<PlanRow[]>(
    Prisma.sql`SELECT ${planColumns} FROM m5dev.fixture_c_plan_version WHERE id=${ids.planVersionRef}::uuid FOR SHARE`,
  );
  if (
    !economic ||
    !sellable ||
    !plan ||
    plan.economicId !== economic.id ||
    plan.sellableId !== sellable.id ||
    [economic, sellable, plan].some(
      (r) =>
        !r.current ||
        r.tech !== basis.id ||
        r.seller !== seller.id ||
        r.policy !== policy.id,
    )
  )
    return recalc();
  return { economic, sellable, plan };
}
function expectedSlots(s: PlanSnapshot): Slot[] {
  const slots: Slot[] = [];
  const add = (kind: Slot['kind'], subjectRef: string, evidenceRef: string) =>
    slots.push({ kind, subjectRef, evidenceRef });
  for (const c of s.template.costInputs)
    if (c.kind !== 'PROCUREMENT')
      add('COMPONENT', c.costOccurrenceRef, c.confirmationEvidenceRef);
  for (const a of s.template.allocations)
    add('ALLOCATION', a.allocationRef, a.evidenceRef);
  for (const l of s.template.logisticsPlans)
    add('LOGISTICS', l.costOccurrenceRef, l.evidenceRef);
  if (s.sellableBasis.kind === 'EXPLICIT') {
    if (s.template.coverage.kind !== 'EXPLICIT') return recalc();
    for (const c of s.sellableBasis.contributions) {
      if (c.costOrigin.kind === 'CONFIRMED_FINISHED_PRODUCT')
        add(
          'FINISHED_ANCHOR',
          c.sellableContributionRef,
          c.costOrigin.evidenceRef,
        );
    }
    for (const p of s.template.coverage.portions) {
      add('PORTION', p.portionRef, p.coverageEvidenceRef);
      if (p.conversion)
        add('CONVERSION', p.portionRef, p.conversion.coverageEvidenceRef);
    }
  } else {
    if (
      s.template.coverage.kind !== 'UNKNOWN' ||
      !eq(s.sellableBasis, s.template.coverage)
    )
      return recalc();
    add('COVERAGE_UNKNOWN', s.sellableBasisId, s.sellableBasis.evidenceRef);
  }
  return parseSlots(slots);
}
export function verifyOriginalWitnesses(snapshot: PlanSnapshot, at: string) {
  const instant = (value: unknown) => {
    if (typeof value !== 'string' || value.length !== 27 || value > at)
      return recalc();
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/.exec(
      value,
    );
    if (!m) return recalc();
    const y = Number(m[1]),
      mo = Number(m[2]),
      d = Number(m[3]),
      h = Number(m[4]),
      mi = Number(m[5]),
      sec = Number(m[6]);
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
    if (
      y < 1 ||
      mo < 1 ||
      mo > 12 ||
      d < 1 ||
      d > (days[mo - 1] ?? 0) ||
      h > 23 ||
      mi > 59 ||
      sec > 59
    )
      return recalc();
  };
  const reason = (value: unknown) => {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      Array.from(value).length < 1 ||
      Array.from(value).length > 160 ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
    )
      return recalc();
  };
  const portion = (value: {
    confirmedAt: string;
    conversion?: { confirmedAt: string };
  }) => {
    instant(value.confirmedAt);
    if (value.conversion) instant(value.conversion.confirmedAt);
  };
  if (snapshot.sellableBasis.kind === 'UNKNOWN')
    reason(snapshot.sellableBasis.reason);
  else
    for (const c of snapshot.sellableBasis.contributions) {
      if (c.costOrigin.kind === 'CONFIRMED_FINISHED_PRODUCT') {
        instant(c.costOrigin.confirmedAt);
        reason(c.costOrigin.reason);
      }
      for (const p of c.confirmedPortions) portion(p);
    }
  if (snapshot.template.coverage.kind === 'UNKNOWN')
    reason(snapshot.template.coverage.reason);
  else for (const p of snapshot.template.coverage.portions) portion(p);
}
export function checkedPlan(locked: LockedPlan, at: string): PlanSnapshot {
  const { economic, sellable, plan } = locked;
  if (
    [economic, sellable, plan].some(
      (r) => r.from > at || r.until <= at || !r.current,
    ) ||
    plan.template.kind !== 'A02_C_PLAN_V1' ||
    digest(plan.template) !== plan.templateDigest
  )
    return recalc();
  const snapshot: PlanSnapshot = {
    planId: plan.id,
    economicBasisId: economic.id,
    sellableBasisId: sellable.id,
    economicBasis: economic.snapshot,
    sellableBasis: sellable.snapshot,
    template: plan.template,
    confirmationSlots: parseSlots(plan.slots),
    planValidFrom: plan.from,
    planValidUntil: plan.until,
    economicValidFrom: economic.from,
    economicValidUntil: economic.until,
    sellableValidFrom: sellable.from,
    sellableValidUntil: sellable.until,
    templateDigest: plan.templateDigest,
  };
  bounded(snapshot, 4 * 1024 * 1024);
  verifyOriginalWitnesses(snapshot, at);
  if (
    !eq(snapshot.confirmationSlots, expectedSlots(snapshot)) ||
    !eq(plan.slots, snapshot.confirmationSlots)
  )
    return recalc();
  return snapshot;
}
export const COMPOSITION_CANDIDATE_BYTES = 8 * 1024 * 1024;
const CANDIDATE_METADATA_RESERVE = 2048;
function candidateLimit(): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [
    { field: 'costBasisPolicyVersionRef', code: 'ARITHMETIC_LIMIT' },
  ]);
}
export function assertCandidateBudget(byteCounts: readonly number[]) {
  let total = 0;
  if (byteCounts.length > 50) candidateLimit();
  for (const n of byteCounts) {
    if (!Number.isSafeInteger(n) || n < 0 || n > COMPOSITION_CANDIDATE_BYTES)
      candidateLimit();
    total += n + CANDIDATE_METADATA_RESERVE;
    if (total > COMPOSITION_CANDIDATE_BYTES) candidateLimit();
  }
}
export function assertCandidateResponseBudget(value: unknown) {
  if (
    Buffer.byteLength(canonical(value), 'utf8') + CANDIDATE_METADATA_RESERVE >
    COMPOSITION_CANDIDATE_BYTES
  )
    candidateLimit();
}
export async function lockedPlanCandidates(
  tx: Tx,
  basis: Basis,
  seller: Seller,
  policy: Policy,
) {
  // Fetch only IDs and text byte lengths before any materialization. Source
  // templates are immutable; currentness is rechecked after locking. No partial
  // candidate page on aggregate overflow. The reserve covers response metadata.
  const refs = await tx.$queryRaw<
    {
      planVersionRef: string;
      economicBasisVersionRef: string;
      sellableBasisVersionRef: string;
      bytes: number;
    }[]
  >`SELECT p.id::text AS "planVersionRef",p.economic_basis_version_id::text AS "economicBasisVersionRef",p.sellable_basis_version_id::text AS "sellableBasisVersionRef",
    octet_length(p.template::text)+octet_length(p.confirmation_slots::text)+octet_length(e.basis_snapshot::text)+octet_length(s.basis_snapshot::text) AS bytes
    FROM m5dev.fixture_c_plan_version p JOIN m5dev.fixture_c_economic_basis_version e ON e.id=p.economic_basis_version_id JOIN m5dev.fixture_c_sellable_basis_version s ON s.id=p.sellable_basis_version_id
    WHERE p.technical_basis_id=${basis.id}::uuid AND p.seller_profile_version_id=${seller.id}::uuid AND p.cost_basis_policy_version_id=${policy.id}::uuid AND p.is_current ORDER BY p.id LIMIT 51`;
  assertCandidateBudget(refs.map((r) => r.bytes));
  const found: LockedPlan[] = [];
  for (const ref of refs) {
    try {
      found.push(await lockedPlan(tx, ref, basis, seller, policy));
    } catch (e) {
      if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT') throw e;
    }
  }
  return found;
}
export function adopt(
  snapshot: PlanSnapshot,
  decision: Extract<CompositionDecision, { kind: 'SELECT_PLAN' }>,
): AdoptionReceipt {
  if (
    decision.planVersionRef !== snapshot.planId ||
    decision.economicBasisVersionRef !== snapshot.economicBasisId ||
    decision.sellableBasisVersionRef !== snapshot.sellableBasisId ||
    !eq(decision.confirmations, snapshot.confirmationSlots)
  )
    return recalc();
  const costRefs = snapshot.template.costInputs
    .map((x) => x.costOccurrenceRef)
    .sort();
  if (
    costRefs.length < 1 ||
    costRefs.length > 32 ||
    new Set(costRefs).size !== costRefs.length
  )
    return recalc();
  return {
    planAdoptionRef: randomUUID(),
    confirmations: sortSlots(snapshot.confirmationSlots).map((s) => ({
      ...s,
      receiptRef: randomUUID(),
    })),
    costVersions: costRefs.map((costOccurrenceRef) => ({
      costOccurrenceRef,
      costVersionRef: randomUUID(),
    })),
  };
}
export function materialize(
  snapshot: PlanSnapshot,
  receipt: AdoptionReceipt,
  p: A02ProcurementInput,
  actor: string,
  at: string,
  reason: string,
): A02CommercialCoverageInput {
  if (
    !eq(
      receipt.confirmations.map(({ kind, subjectRef, evidenceRef }) => ({
        kind,
        subjectRef,
        evidenceRef,
      })),
      snapshot.confirmationSlots,
    )
  )
    return recalc();
  const refs = new Map(
    receipt.costVersions.map((x) => [x.costOccurrenceRef, x.costVersionRef]),
  );
  if (
    refs.size !== snapshot.template.costInputs.length ||
    receipt.costVersions.length !== refs.size
  )
    return recalc();
  const link = (x: Link): A02CostVersionLink => {
    const version = refs.get(x.costOccurrenceRef);
    if (!version) return recalc();
    return { costOccurrenceRef: x.costOccurrenceRef, costVersionRef: version };
  };
  const scope = {
    costingRef: p.costingRef,
    draftVersionRef: p.draftVersionRef,
    technicalBasisRef: p.technicalBasisRef,
    sellerFinancialProfileVersionRef: p.sellerFinancialProfileVersionRef,
    costBasisPolicyVersionRef: p.costBasisPolicyVersionRef,
    currency: 'DST' as const,
  };
  const costs: A02CostInput[] = snapshot.template.costInputs.map((c) => {
    const common = {
      ...link(c),
      basisPolicyVersionRef: p.costBasisPolicyVersionRef,
      currency: 'DST' as const,
      coveredEconomicContributionRefs: c.coveredEconomicContributionRefs,
      basisOccurrenceRefs: c.basisOccurrenceRefs.map(link),
    };
    if (c.kind === 'PROCUREMENT') {
      const o = p.occurrences.find(
        (o) => o.occurrenceRef === c.procurementOccurrenceRef,
      );
      if (!o) return recalc();
      return {
        ...common,
        kind: 'PROCUREMENT',
        procurementOccurrenceRef: c.procurementOccurrenceRef,
        procurementBindingRef: o.bindingRef,
        procurementReceiptRef:
          o.choice.kind === 'A02_CHOICE' ? o.choice.receipt.receiptRef : null,
      };
    }
    const {
      confirmationEvidenceRef,
      basisOccurrenceRefs: _bases,
      coveredEconomicContributionRefs: _covered,
      ...facts
    } = c;
    void _bases;
    void _covered;
    const confirm = receipt.confirmations.find(
      (r) =>
        slotKey(r) ===
        slotKey({
          kind: 'COMPONENT',
          subjectRef: c.costOccurrenceRef,
          evidenceRef: confirmationEvidenceRef,
        }),
    );
    if (!confirm) return recalc();
    return {
      ...facts,
      ...common,
      confirmation: {
        ...scope,
        ...link(c),
        receiptRef: confirm.receiptRef,
        evidenceRef: confirmationEvidenceRef,
        confirmedBy: actor,
        confirmedAt: at,
        reason,
      },
    };
  });
  const costing: A02CommercialInput = {
    kind: 'A02_COST_ALLOCATION_ONLY_V1',
    procurement: p,
    basis: {
      ...scope,
      economicContributions: snapshot.economicBasis.economicContributions,
      allocationRecipients: snapshot.template.allocationRecipients,
    },
    costInputs: costs,
    allocations: snapshot.template.allocations.map((a) => ({
      ...a,
      ...link(a),
      currency: 'DST',
      basisPolicyVersionRef: p.costBasisPolicyVersionRef,
    })),
    logisticsPlans: snapshot.template.logisticsPlans.map((l) => ({
      ...l,
      ...link(l),
    })),
  };
  let coverage: A02CommercialCoverageInput['coverage'];
  const v = snapshot.template.coverage;
  if (v.kind === 'UNKNOWN') {
    if (!eq(v, snapshot.sellableBasis)) return recalc();
    coverage = { ...v, scope };
  } else {
    if (snapshot.sellableBasis.kind !== 'EXPLICIT') return recalc();
    coverage = {
      kind: 'EXPLICIT',
      basis: {
        ...scope,
        technicalOccurrences: snapshot.sellableBasis.technicalOccurrences,
        contributions: snapshot.sellableBasis.contributions.map((c) => ({
          ...c,
          costOrigin:
            c.costOrigin.kind === 'COST_OWNED'
              ? { kind: 'COST_OWNED', ...link(c.costOrigin) }
              : c.costOrigin,
        })),
      },
      commercialCoveragePlan: { ...scope, portions: v.portions },
      salesLines: v.salesLines,
      sections: v.sections,
      quoteGroups: v.quoteGroups,
      projections: v.projections,
    };
  }
  const input: A02CommercialCoverageInput = {
    kind: 'A02_COST_AND_SELLABLE_COVERAGE_V1',
    costing,
    coverage,
  };
  bounded(input, 4 * 1024 * 1024);
  return input;
}
export async function readDraftComposition(
  tx: Tx,
  rootId: string,
  draftId: string,
): Promise<DraftComposition> {
  const [data] = await tx.$queryRaw<
    DraftComposition[]
  >`SELECT kind,reason,plan_id::text AS "planId",plan_snapshot AS "planSnapshot",confirmation_receipt AS "confirmationReceipt",input_digest AS "inputDigest",input_snapshot AS input,actor_id::text AS "actorId",m5dev.utc_text(created_at) AS "createdAt" FROM m5dev.c_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`;
  if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return data;
}
export async function readDraftCompositionSummary(
  tx: Tx,
  rootId: string,
  draftId: string,
): Promise<Omit<DraftComposition, 'input' | 'planId'>> {
  const [data] = await tx.$queryRaw<
    Omit<DraftComposition, 'input' | 'planId'>[]
  >`SELECT kind,reason,plan_snapshot AS "planSnapshot",confirmation_receipt AS "confirmationReceipt",input_digest AS "inputDigest",actor_id::text AS "actorId",m5dev.utc_text(created_at) AS "createdAt" FROM m5dev.c_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`;
  if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return data;
}
export async function insertComposition(
  tx: Tx,
  rootId: string,
  draftId: string,
  decision: CompositionDecision,
  locked: LockedPlan | null,
  p: A02ProcurementInput,
  actor: string,
  at: string,
) {
  let snapshot: PlanSnapshot | null = null,
    receipt: AdoptionReceipt | null = null,
    input: A02CommercialCoverageInput | null = null;
  if (decision.kind === 'SELECT_PLAN') {
    if (!locked) return recalc();
    snapshot = checkedPlan(locked, at);
    receipt = adopt(snapshot, decision);
    input = materialize(snapshot, receipt, p, actor, at, decision.reason);
  }
  await tx.$executeRaw`INSERT INTO m5dev.c_draft_input(draft_id,costing_id,kind,plan_id,plan_snapshot,confirmation_receipt,input_snapshot,input_digest,actor_id,created_at,reason) VALUES(${draftId}::uuid,${rootId}::uuid,${decision.kind},${snapshot?.planId ?? null}::uuid,${snapshot ? canonical(snapshot) : null}::jsonb,${receipt ? canonical(receipt) : null}::jsonb,${input ? canonical(input) : null}::jsonb,${input ? digest(input) : null},${actor}::uuid,${at}::timestamptz,${decision.reason})`;
}
export function revalidateComposition(
  d: DraftComposition,
  plan: LockedPlan,
  p: A02ProcurementInput,
  at: string,
): A02CommercialCoverageInput {
  if (
    d.kind !== 'SELECT_PLAN' ||
    !d.planSnapshot ||
    !d.confirmationReceipt ||
    !d.input ||
    !d.inputDigest
  )
    return unresolvedComposition();
  const current = checkedPlan(plan, at);
  if (
    !eq(current, d.planSnapshot) ||
    !eq(
      d.input,
      materialize(
        current,
        d.confirmationReceipt,
        p,
        d.actorId,
        d.createdAt,
        d.reason,
      ),
    ) ||
    digest(d.input) !== d.inputDigest
  )
    return recalc();
  return d.input;
}
export function runCombined(
  input: A02CommercialCoverageInput,
): A02CommercialCoverageResult {
  try {
    const result = calculateA02CommercialCoverage(input);
    bounded(result, 8 * 1024 * 1024);
    if (
      result.issues.some((x) => x.code === 'ARITHMETIC_LIMIT') ||
      result.costResult.issues.some((x) => x.code === 'ARITHMETIC_LIMIT')
    )
      throw new StaffError('INVALID_STATE_TRANSITION', [
        { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
      ]);
    return result;
  } catch (error) {
    if (error instanceof A02CommercialCoverageError) {
      if (error.code === 'ARITHMETIC_LIMIT')
        throw new StaffError('INVALID_STATE_TRANSITION', [
          { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
        ]);
      return recalc();
    }
    throw error;
  }
}
