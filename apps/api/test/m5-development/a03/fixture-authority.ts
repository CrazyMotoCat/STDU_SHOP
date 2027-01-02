/** Independently sealed synthetic margin scope authority, not a manager-
 * chosen subset. Currentness/actor/time verified in the owning transaction. */
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../src/generated/prisma/client.js';
import { StaffError } from '../../../src/identity/errors.js';
import { canonical, digest, scopeKey, type MarginDecision } from './dto.js';
import {
  recalc,
  type Basis,
  type Seller,
  type Policy,
} from '../a02/fixture-authority.js';
import {
  assertCandidateBudget,
  assertCandidateResponseBudget,
  type PlanSnapshot as CompositionSnapshot,
} from '../a02/c/fixture-authority.js';
import {
  A03MarginError,
  evaluateA03MarginControl,
  type A03MarginInput,
  type A03MarginResult,
  type A03MarginScopeSet,
  type A03MarginPolicy,
  type A03MarginSelection,
  type A03MarginBinding,
} from './margin-assessment.js';
import type { A02SalesPricingResult } from '../a02/sales-pricing.js';
type Tx = Prisma.TransactionClient;
type ScopeRow = {
  id: string;
  tech: string;
  sellerRef: string;
  profile: string;
  policy: string;
  compositionId: string;
  pricingId: string;
  from: string;
  until: string;
  current: boolean;
  snapshot: A03MarginScopeSet;
  scopeDigest: string;
};
type PolicyRow = {
  id: string;
  scopeSetId: string;
  scopeKind: A03MarginPolicy['scopeKind'];
  scopeRef: string;
  from: string;
  until: string;
  current: boolean;
  snapshot: A03MarginPolicy;
  policyDigest: string;
};
export type LockedMargin = { scope: ScopeRow; policies: PolicyRow[] };
export type MarginCandidate = {
  scopeSetVersionRef: string;
  scopeSet: A03MarginScopeSet;
  policies: A03MarginPolicy[];
};
export type DraftMargin = {
  scopeSetId: string | null;
  selection: A03MarginSelection;
  selectionDigest: string;
  reason: string;
  actorId: string;
  createdAt: string;
};
const eq = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const current = (
  r: { current: boolean; from: string; until: string },
  at: string,
) => r.current && r.from <= at && at < r.until;
const scopeColumns = Prisma.sql`id::text id,technical_basis_id::text tech,seller_ref::text AS "sellerRef",seller_profile_version_id::text profile,cost_basis_policy_version_id::text policy,composition_plan_id::text AS "compositionId",pricing_plan_id::text AS "pricingId",m5dev.utc_text(valid_from) AS "from",m5dev.utc_text(valid_until) AS "until",is_current AS current,scope_snapshot AS snapshot,scope_digest AS "scopeDigest"`;
const policyColumns = Prisma.sql`id::text id,scope_set_id::text AS "scopeSetId",scope_kind AS "scopeKind",scope_ref::text AS "scopeRef",m5dev.utc_text(valid_from) AS "from",m5dev.utc_text(valid_until) AS "until",is_current AS current,policy_snapshot AS snapshot,policy_digest AS "policyDigest"`;
const metadataSize = Prisma.sql`octet_length(s.scope_snapshot::text)+coalesce((SELECT sum(octet_length(p.policy_snapshot::text)) FROM m5dev.fixture_m_policy_version p WHERE p.scope_set_id=s.id AND p.is_current),0)+4096 AS bytes,(SELECT count(*) FROM m5dev.fixture_m_policy_version p WHERE p.scope_set_id=s.id AND p.is_current) AS n`;
const exactUniverse = (
  tech: string,
  seller: Seller,
  policy: Policy,
  compositionId: string,
  pricingId: string,
) =>
  Prisma.sql`s.technical_basis_id=${tech}::uuid AND s.seller_ref=${seller.sellerRef}::uuid AND s.seller_profile_version_id=${seller.id}::uuid AND s.cost_basis_policy_version_id=${policy.id}::uuid AND s.composition_plan_id=${compositionId}::uuid AND s.pricing_plan_id=${pricingId}::uuid`;
export async function lockedMargin(
  tx: Tx,
  scopeSetId: string,
  basis: Basis,
  seller: Seller,
  policy: Policy,
  compositionId: string,
  pricingId: string,
): Promise<LockedMargin> {
  const universe = exactUniverse(
    basis.id,
    seller,
    policy,
    compositionId,
    pricingId,
  );
  // Size and cardinality preflight before loading any authoritative JSON.
  // Immutable snapshot bytes cannot change; retirement is rechecked under lock.
  const [meta] = await tx.$queryRaw<{ bytes: bigint; n: bigint }[]>(
    Prisma.sql`SELECT ${metadataSize} FROM m5dev.fixture_m_scope_set_version s WHERE s.id=${scopeSetId}::uuid AND ${universe} AND s.is_current`,
  );
  if (!meta || meta.n < 1n || meta.n > 65n) return recalc();
  assertCandidateBudget([Number(meta.bytes)]);
  const [scope] = await tx.$queryRaw<ScopeRow[]>(
    Prisma.sql`SELECT ${scopeColumns} FROM m5dev.fixture_m_scope_set_version WHERE id=${scopeSetId}::uuid FOR SHARE`,
  );
  if (
    !scope ||
    !scope.current ||
    scope.tech !== basis.id ||
    scope.sellerRef !== seller.sellerRef ||
    scope.profile !== seller.id ||
    scope.policy !== policy.id ||
    scope.compositionId !== compositionId ||
    scope.pricingId !== pricingId
  )
    return recalc();
  const effective = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT s.id::text id FROM m5dev.fixture_m_scope_set_version s WHERE ${universe} AND s.is_current ORDER BY s.id LIMIT 2`,
  );
  if (effective.length !== 1 || effective[0]?.id !== scope.id) return recalc();
  const policies = await tx.$queryRaw<PolicyRow[]>(
    Prisma.sql`SELECT ${policyColumns} FROM m5dev.fixture_m_policy_version WHERE scope_set_id=${scope.id}::uuid AND is_current ORDER BY id LIMIT 66 FOR SHARE`,
  );
  if (policies.length !== Number(meta.n) || policies.length > 65)
    return recalc();
  return { scope, policies };
}
export function checkedMargin(
  locked: LockedMargin,
  at: string,
  composition: CompositionSnapshot,
): MarginCandidate {
  const { scope, policies } = locked,
    s = scope.snapshot;
  if (
    !current(scope, at) ||
    s.scopeSetVersionRef !== scope.id ||
    s.technicalBasisRef !== scope.tech ||
    s.sellerRef !== scope.sellerRef ||
    s.profileVersionRef !== scope.profile ||
    s.costBasisPolicyVersionRef !== scope.policy ||
    s.currency !== 'DST' ||
    s.validFrom !== scope.from ||
    s.validUntil !== scope.until ||
    s.confirmedAt > at ||
    digest(s) !== scope.scopeDigest ||
    composition.planId !== scope.compositionId ||
    composition.template.coverage.kind !== 'EXPLICIT' ||
    composition.sellableBasis.kind !== 'EXPLICIT'
  )
    return recalc();
  const coverage = composition.template.coverage;
  const lines = coverage.salesLines.map((x) => x.salesLineRef);
  const sections = new Map(
    coverage.sections.map((x) => [x.sectionRef, x.salesLineRefs]),
  );
  const required = s.requiredScopes;
  if (
    !required.length ||
    required.length > 65 ||
    required.filter((x) => x.scopeKind === 'WHOLE').length > 1 ||
    new Set(required.map(scopeKey)).size !== required.length ||
    policies.length !== required.length
  )
    return recalc();
  const byScope = new Map<string, PolicyRow>();
  for (const p of policies) {
    const v = p.snapshot,
      key = scopeKey(p);
    if (
      byScope.has(key) ||
      !current(p, at) ||
      p.scopeSetId !== scope.id ||
      v.scopeSetVersionRef !== scope.id ||
      v.policyVersionRef !== p.id ||
      v.scopeKind !== p.scopeKind ||
      v.scopeRef !== p.scopeRef ||
      v.validFrom !== p.from ||
      v.validUntil !== p.until ||
      v.confirmedAt > at ||
      digest(v) !== p.policyDigest
    )
      return recalc();
    byScope.set(key, p);
  }
  const ordered: A03MarginPolicy[] = [];
  for (const req of required) {
    const expected =
      req.scopeKind === 'LINE'
        ? lines.includes(req.scopeRef)
          ? [req.scopeRef]
          : null
        : req.scopeKind === 'SECTION'
          ? (sections.get(req.scopeRef) ?? null)
          : req.scopeKind === 'WHOLE' &&
              !lines.includes(req.scopeRef) &&
              !sections.has(req.scopeRef)
            ? lines
            : null;
    if (
      !expected ||
      !expected.length ||
      !eq(expected, req.salesLineRefs) ||
      new Set(req.salesLineRefs).size !== req.salesLineRefs.length
    )
      return recalc();
    const p = byScope.get(scopeKey(req));
    if (!p) return recalc();
    ordered.push(p.snapshot);
  }
  const result = {
    scopeSetVersionRef: scope.id,
    scopeSet: s,
    policies: ordered,
  };
  assertCandidateResponseBudget(result);
  return result;
}
export async function lockedMarginCandidates(
  tx: Tx,
  basis: Basis,
  seller: Seller,
  policy: Policy,
  compositionId: string,
  pricingId: string,
) {
  const universe = exactUniverse(
    basis.id,
    seller,
    policy,
    compositionId,
    pricingId,
  );
  const roots = await tx.$queryRaw<{ id: string; bytes: bigint; n: bigint }[]>(
    Prisma.sql`SELECT s.id::text id,${metadataSize} FROM m5dev.fixture_m_scope_set_version s WHERE ${universe} AND s.is_current ORDER BY s.id LIMIT 2`,
  );
  if (roots.length > 1) return recalc();
  const row = roots[0];
  if (!row || row.n < 1n || row.n > 65n) return [];
  assertCandidateBudget([Number(row.bytes)]);
  try {
    return [
      await lockedMargin(
        tx,
        row.id,
        basis,
        seller,
        policy,
        compositionId,
        pricingId,
      ),
    ];
  } catch (e) {
    if (e instanceof StaffError && e.code === 'VERSION_CONFLICT') return [];
    throw e;
  }
}
export function unresolvedMargin(): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [
    { field: 'draftVersionRef', code: 'MARGIN_POLICY_UNRESOLVED' },
  ]);
}
export function adoptMargin(
  candidate: MarginCandidate,
  decision: Extract<MarginDecision, { kind: 'SELECT_POLICY_SET' }>,
  draftId: string,
  actor: string,
  at: string,
): A03MarginSelection {
  if (
    decision.scopeSetVersionRef !== candidate.scopeSetVersionRef ||
    decision.bindings.length !== candidate.scopeSet.requiredScopes.length
  )
    return recalc();
  const choices = new Map(decision.bindings.map((b) => [scopeKey(b), b]));
  if (choices.size !== decision.bindings.length) return recalc();
  const bindings: A03MarginBinding[] = [];
  for (const [i, s] of candidate.scopeSet.requiredScopes.entries()) {
    const choice = choices.get(scopeKey(s)),
      p = candidate.policies[i];
    if (
      !choice ||
      !p ||
      scopeKey(p) !== scopeKey(s) ||
      choice.policyVersionRef !== p.policyVersionRef ||
      choice.evidenceRef !== p.evidenceRef
    )
      return recalc();
    bindings.push({
      scopeKind: s.scopeKind,
      scopeRef: s.scopeRef,
      policyVersionRef: p.policyVersionRef,
      draftVersionRef: draftId,
      receiptRef: randomUUID(),
      reason: choice.reason,
      evidenceRef: p.evidenceRef,
      confirmedAt: at,
      confirmedBy: actor,
    });
  }
  return {
    kind: 'SELECTED',
    scopeSet: candidate.scopeSet,
    policies: candidate.policies,
    bindings,
  };
}
export async function insertMargin(
  tx: Tx,
  rootId: string,
  draftId: string,
  decision: MarginDecision,
  locked: LockedMargin | null,
  composition: CompositionSnapshot | null,
  actor: string,
  at: string,
) {
  let selection: A03MarginSelection;
  if (decision.kind === 'SELECT_POLICY_SET') {
    if (!locked || !composition) return recalc();
    selection = adoptMargin(
      checkedMargin(locked, at, composition),
      decision,
      draftId,
      actor,
      at,
    );
  } else
    selection = {
      kind: 'UNKNOWN',
      reason: decision.reason,
      evidenceRef: randomUUID(),
    };
  assertCandidateResponseBudget(selection);
  const scopeSetId =
    selection.kind === 'SELECTED'
      ? selection.scopeSet.scopeSetVersionRef
      : null;
  await tx.$executeRaw`INSERT INTO m5dev.m_draft_input(draft_id,costing_id,scope_set_id,selection_snapshot,selection_digest,actor_id,created_at,reason) VALUES (${draftId}::uuid,${rootId}::uuid,${scopeSetId}::uuid,${canonical(selection)}::jsonb,${digest(selection)},${actor}::uuid,${at}::timestamptz,${decision.reason})`;
}
const marginSummaryColumns = Prisma.sql`selection_snapshot AS selection,selection_digest AS "selectionDigest",reason,actor_id::text AS "actorId",m5dev.utc_text(created_at) AS "createdAt"`;
export async function readDraftMargin(
  tx: Tx,
  rootId: string,
  draftId: string,
): Promise<DraftMargin> {
  const [d] = await tx.$queryRaw<DraftMargin[]>(
    Prisma.sql`SELECT scope_set_id::text AS "scopeSetId",${marginSummaryColumns} FROM m5dev.m_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`,
  );
  if (!d) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return d;
}
export async function readDraftMarginSummary(
  tx: Tx,
  rootId: string,
  draftId: string,
) {
  const [d] = await tx.$queryRaw<Omit<DraftMargin, 'scopeSetId'>[]>(
    Prisma.sql`SELECT ${marginSummaryColumns} FROM m5dev.m_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`,
  );
  if (!d) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return d;
}
export function revalidateMargin(
  d: DraftMargin,
  locked: LockedMargin | null,
  composition: CompositionSnapshot,
  draftId: string,
  at: string,
): A03MarginSelection {
  const sel = d.selection;
  if (digest(sel) !== d.selectionDigest || d.createdAt > at) return recalc();
  if (sel.kind === 'UNKNOWN') {
    if (locked || d.scopeSetId || sel.reason !== d.reason) return recalc();
    return sel;
  }
  if (!locked || !d.scopeSetId) return recalc();
  const candidate = checkedMargin(locked, at, composition);
  if (
    candidate.scopeSetVersionRef !== d.scopeSetId ||
    !eq(candidate.scopeSet, sel.scopeSet) ||
    !eq(candidate.policies, sel.policies) ||
    sel.bindings.length !== candidate.policies.length
  )
    return recalc();
  for (const [i, b] of sel.bindings.entries()) {
    const p = candidate.policies[i];
    if (
      !p ||
      scopeKey(p) !== scopeKey(b) ||
      p.policyVersionRef !== b.policyVersionRef ||
      p.evidenceRef !== b.evidenceRef ||
      b.draftVersionRef !== draftId ||
      b.confirmedBy !== d.actorId ||
      b.confirmedAt !== d.createdAt ||
      b.confirmedAt < p.validFrom ||
      b.confirmedAt < candidate.scopeSet.validFrom ||
      b.confirmedAt < p.confirmedAt ||
      b.confirmedAt < candidate.scopeSet.confirmedAt ||
      (p.validUntil !== null && b.confirmedAt >= p.validUntil) ||
      (candidate.scopeSet.validUntil !== null &&
        b.confirmedAt >= candidate.scopeSet.validUntil)
    )
      return recalc();
  }
  return sel;
}
export function runMargin(
  input: A03MarginInput,
  sales: A02SalesPricingResult,
): A03MarginResult {
  try {
    assertCandidateResponseBudget(input);
    const result = evaluateA03MarginControl(input);
    assertCandidateResponseBudget(result);
    if (
      !eq(result.salesResult, sales) ||
      !eq(result.policySelection, input.policySelection)
    )
      return recalc();
    if (result.assessment.issues.some((x) => x.code === 'ARITHMETIC_LIMIT'))
      throw new StaffError('INVALID_STATE_TRANSITION', [
        { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
      ]);
    return result;
  } catch (e) {
    if (e instanceof A03MarginError) {
      if (e.code === 'ARITHMETIC_LIMIT')
        throw new StaffError('INVALID_STATE_TRANSITION', [
          { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
        ]);
      return recalc();
    }
    throw e;
  }
}
