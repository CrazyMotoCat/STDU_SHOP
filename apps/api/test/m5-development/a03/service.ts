/** Actual isolated A03 command service preserving A01/P/C/L replay and history. No live M3/M4, commercial sale,
 * approval, issue or application readiness. Existing R1-002 auth unchanged. */
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { A03_DEV_RECEIPT } from './profile.js';
import {
  assertA03RuntimeTarget,
  type A03Receipt,
} from './install/ownership.js';
import { Prisma } from '../../../src/generated/prisma/client.js';
import {
  DATABASE,
  PrismaDatabase,
} from '../../../src/database/database.module.js';
import { createAuditEvent } from '../../../src/audit/audit.service.js';
import { StaffError } from '../../../src/identity/errors.js';
import type {
  StaffPrincipal,
  StaffRequest,
} from '../../../src/identity/request.js';
import {
  assertCurrentActor,
  lockStaffUserRows,
  lockRoleRows,
  lockStaffSessionRows,
} from '../../../src/permissions/policy.js';
import {
  canonical,
  digest,
  invalid,
  readPermission,
  writePermission,
  selectPermission,
  calculatePermission,
  sourcePermissions,
  type CreateInput,
  type SuccessorInput,
  type CalculateInput,
  type Decision,
  type CompositionDecision,
  type SalesDecision,
  type MarginDecision,
  type MarginExceptionInput,
  marginDecidePermission,
} from './dto.js';
import {
  lockedBasis,
  lockedSeller,
  technicalOccurrences,
  lockedPolicy,
  lockedAuthority,
  lockedAuthorities,
  validateAuthority,
  confirmedEvidence,
  materializeReceipt,
  confirmHistoricalReceipt,
  candidate,
  recalc,
  unresolvedLegacy,
  stale,
  type Basis,
  type Seller,
  type Occurrence,
  type Policy,
  type Authority,
} from '../a02/fixture-authority.js';
import {
  calculateA02Procurement,
  A02ProcurementError,
  A02_PROCUREMENT_ALGORITHM,
  type A02ChoiceReceipt,
  type A02ProcurementInput,
  type A02ProcurementResult,
  type A02Occurrence,
} from '../a02/procurement.js';
import {
  checkedPlan,
  lockedPlan,
  lockedPlanCandidates,
  readDraftComposition,
  readDraftCompositionSummary,
  assertCandidateResponseBudget,
  assertCandidateBudget,
  insertComposition,
  revalidateComposition,
  runCombined,
  unresolvedComposition,
  type LockedPlan,
} from '../a02/c/fixture-authority.js';
import {
  A02_C2_ALGORITHM,
  type A02CommercialCoverageInput,
  type A02CommercialCoverageResult,
} from '../a02/commercial-coverage.js';
import {
  A02_L_ALGORITHM,
  type A02SalesPricingInput,
  type A02SalesPricingResult,
} from '../a02/sales-pricing.js';
import {
  lockedPricing,
  checkedPricing,
  lockedPricingCandidates,
  insertSales,
  readDraftSales,
  readDraftSalesSummary,
  revalidateSales,
  runSales,
  unresolvedSales,
  type LockedPricing,
} from '../a02/l/fixture-authority.js';
import {
  lockedMargin,
  checkedMargin,
  lockedMarginCandidates,
  insertMargin,
  readDraftMargin,
  readDraftMarginSummary,
  revalidateMargin,
  runMargin,
  unresolvedMargin,
  type LockedMargin,
} from './fixture-authority.js';
import {
  A03_MARGIN_ALGORITHM,
  type A03MarginInput,
  type A03MarginResult,
  type A03MarginDecision,
  type A03MarginCheck,
} from './margin-assessment.js';
type Tx = Prisma.TransactionClient;
type Mode = 'READ' | 'WRITE' | 'CALCULATE' | 'MARGIN_DECIDE';
type Root = {
  id: string;
  inquiryId: string;
  version: number;
  draftVersionId: string;
  currentCalculationVersionId: string | null;
};
type LockedRoot = Root & { currentMarginAssessmentId: string | null };
type Ack = { id: string; version: number; draftVersionId: string };
type CalcAck = Ack & {
  calculationVersionId: string;
  assessmentVersionRef?: string;
};
type DecisionAck = Ack & {
  calculationVersionId: string;
  checkRef: string;
  decisionRef: string;
  assessmentVersionRef: string;
};
type AssessmentRow = {
  assessmentVersionRef: string;
  ordinal: number;
  parentAssessmentVersionRef: string | null;
  rootGeneration: number;
  triggerDecisionRef: string | null;
  assessedBy: string;
  assessedAt: string;
  decisionRefs: string[];
  assessmentInputDigest: string;
  assessmentSnapshot: A03MarginResult['assessment'];
};
type InitialMargin = {
  inputDigest: string;
  initialInput: A03MarginInput;
  initialResult: A03MarginResult;
  draftVersionId: string;
  calculationVersionId: string;
  calculationGeneration: number;
};
type Inquiry = {
  id: string;
  version: number;
  managerId: string | null;
  engineerId: string | null;
};
type Draft = {
  id: string;
  costingId: string;
  ordinal: number;
  rootGeneration: number;
  parentDraftVersionRef: string | null;
  technicalBasisVersionRef: string;
  technicalBasisDigest: string;
  sellerFinancialProfileVersionRef: string;
  sellerRef: string;
  currency: string;
  costBasisPolicyVersionRef: string | null;
  compositionProfile: string | null;
  salesProfile: string | null;
  marginProfile: string | null;
  inputDigest?: string;
};
type StoredBinding = Occurrence & {
  bindingId: string;
  kind: Decision['kind'];
  parentChoiceVersionRef: string | null;
  decidedBy: string;
  decidedAt: string;
  reason: string;
  receiptId: string | null;
  selectedBy: string | null;
  selectedAt: string | null;
  selectedReason: string | null;
  snapshot: A02ChoiceReceipt | null;
};
type Plan = {
  occurrence: Occurrence;
  bindingId: string;
  kind: Decision['kind'];
  reason: string;
  receipt: A02ChoiceReceipt | null;
  parentBindingId: string | null;
};
type Action = 'CREATE' | 'SUCCESSOR' | 'CALCULATE' | 'MARGIN_DECIDE';
type AuditAction =
  | 'm5.costing.created'
  | 'm5.costing.draft.saved'
  | 'm5.costing.margin.calculated'
  | 'm5.costing.margin.decided';
const txOptions = {
  isolationLevel: 'ReadCommitted' as const,
  maxWait: 5000,
  timeout: 15000,
};
const denyCodes = new Set([
  'AUTH_REQUIRED',
  'FORBIDDEN',
  'PASSWORD_CHANGE_REQUIRED',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'INVALID_STATE_TRANSITION',
  'DEPENDENCY_UNAVAILABLE',
]);
const rootColumns = Prisma.sql`id::text id,inquiry_id::text AS "inquiryId",version,current_draft_id::text AS "draftVersionId",current_calculation_id::text AS "currentCalculationVersionId"`;
function actorOf(request: StaffRequest) {
  if (!request.staff) throw new StaffError('AUTH_REQUIRED');
  return request.staff;
}
function hasSource(codes: string[]) {
  return sourcePermissions.every((code) => codes.includes(code));
}
function requireCodes(codes: string[], required: readonly string[]) {
  if (!required.every((code) => codes.includes(code)))
    throw new StaffError('FORBIDDEN');
}
function requiredAction(codes: string[], mode: Mode, select: boolean) {
  requireCodes(
    codes,
    mode === 'WRITE'
      ? [readPermission, writePermission, 'sellers.read']
      : mode === 'CALCULATE'
        ? [readPermission, calculatePermission, ...sourcePermissions]
        : mode === 'MARGIN_DECIDE'
          ? [readPermission, marginDecidePermission, ...sourcePermissions]
          : [readPermission],
  );
  if (
    !codes.includes('inquiries.read_all') &&
    !codes.includes('inquiries.read_assigned')
  )
    throw new StaffError('FORBIDDEN');
  if (select) requireCodes(codes, [selectPermission, ...sourcePermissions]);
}
function requireScope(
  codes: string[],
  actor: StaffPrincipal,
  i: Inquiry,
  mode: Mode,
) {
  if (
    !codes.includes('inquiries.read_all') &&
    !(
      codes.includes('inquiries.read_assigned') &&
      (i.managerId === actor.id || i.engineerId === actor.id)
    )
  )
    throw new StaffError('NOT_FOUND');
  if ((mode === 'WRITE' || mode === 'CALCULATE') && i.managerId !== actor.id)
    throw new StaffError('FORBIDDEN');
}
class OwnershipDenied extends Error {}
function safeError(error: unknown): StaffError {
  if (error instanceof StaffError) return error;
  if (error && typeof error === 'object') {
    const e = error as {
      code?: unknown;
      meta?: {
        code?: unknown;
        driverAdapterError?: { cause?: { originalCode?: unknown } };
      };
    };
    if (
      e.code === 'P2034' ||
      (e.code === 'P2010' &&
        ['40001', '40P01', '55P03'].includes(
          String(
            e.meta?.code ?? e.meta?.driverAdapterError?.cause?.originalCode,
          ),
        ))
    )
      return new StaffError('VERSION_CONFLICT');
  }
  return new StaffError('DEPENDENCY_UNAVAILABLE');
}
function assertAuthority(draft: Draft, basis: Basis, seller: Seller) {
  if (
    draft.technicalBasisDigest !== basis.digest ||
    draft.sellerRef !== seller.sellerRef ||
    draft.currency !== seller.currency
  )
    return recalc();
}
function exactOcc(o: Occurrence, b: Occurrence) {
  return (
    canonical({
      occurrenceRef: o.occurrenceRef,
      ordinal: o.ordinal,
      productRef: o.productRef,
      productVersionRef: o.productVersionRef,
      quantity: o.quantity,
      unit: o.unit,
    }) ===
    canonical({
      occurrenceRef: b.occurrenceRef,
      ordinal: b.ordinal,
      productRef: b.productRef,
      productVersionRef: b.productVersionRef,
      quantity: b.quantity,
      unit: b.unit,
    })
  );
}
function pureOccurrence(p: Plan): A02Occurrence {
  const o = p.occurrence;
  if (o.unit !== 'PCS') return recalc();
  if (p.kind === 'UNKNOWN')
    return {
      occurrenceRef: o.occurrenceRef,
      ordinal: o.ordinal,
      productRef: o.productRef,
      productVersionRef: o.productVersionRef,
      quantity: o.quantity,
      requestedUnit: 'PCS',
      bindingRef: p.bindingId,
      choice: { kind: 'UNKNOWN' },
    };
  if (!p.receipt) return recalc();
  const choice =
    p.kind === 'NEW_CHOICE'
      ? {
          kind: 'A02_CHOICE' as const,
          mode: 'NEW_CHOICE' as const,
          receipt: p.receipt,
        }
      : p.parentBindingId
        ? {
            kind: 'A02_CHOICE' as const,
            mode: 'REBIND' as const,
            parentBindingRef: p.parentBindingId,
            receipt: p.receipt,
          }
        : recalc();
  return {
    occurrenceRef: o.occurrenceRef,
    ordinal: o.ordinal,
    productRef: o.productRef,
    productVersionRef: o.productVersionRef,
    quantity: o.quantity,
    requestedUnit: 'PCS',
    bindingRef: p.bindingId,
    choice,
  };
}
function pureInput(
  rootId: string,
  draftId: string,
  basis: Basis,
  seller: Seller,
  policy: Policy,
  plans: Plan[],
): A02ProcurementInput {
  return {
    kind: 'A02_PROCUREMENT_ONLY_V1',
    costingRef: rootId,
    draftVersionRef: draftId,
    technicalBasisRef: basis.id,
    sellerFinancialProfileVersionRef: seller.id,
    calculationCurrency: 'DST',
    costBasisPolicyVersionRef: policy.id,
    occurrences: plans.map(pureOccurrence),
  };
}
function runPure(input: A02ProcurementInput): A02ProcurementResult {
  try {
    const result = calculateA02Procurement(input);
    if (
      result.issues.some((issue) => issue.code === 'ARITHMETIC_LIMIT') ||
      result.lines.some((line) =>
        line.issues.some((issue) => issue.code === 'ARITHMETIC_LIMIT'),
      )
    )
      throw new StaffError('INVALID_STATE_TRANSITION', [
        { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
      ]);
    return result;
  } catch (error) {
    if (error instanceof A02ProcurementError) {
      if (error.code === 'ARITHMETIC_LIMIT')
        throw new StaffError('INVALID_STATE_TRANSITION', [
          { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
        ]);
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
    throw error;
  }
}

@Injectable()
export class A03CostingService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(A03_DEV_RECEIPT) private readonly receipt: A03Receipt,
  ) {}
  private async lockActor(
    tx: Tx,
    actor: StaffPrincipal,
    mode: Mode,
    select = false,
  ) {
    await lockStaffUserRows(tx, [actor.id]);
    const roles = await tx.$queryRaw<
      { id: string }[]
    >`SELECT role_id::text id FROM user_role WHERE staff_user_id=${actor.id}::uuid ORDER BY role_id`;
    await lockRoleRows(
      tx,
      roles.map((r) => r.id),
    );
    await lockStaffSessionRows(tx, [], [actor.sessionId]);
    const codes = await assertCurrentActor(
      tx,
      actor,
      mode === 'WRITE'
        ? writePermission
        : mode === 'CALCULATE'
          ? calculatePermission
          : readPermission,
      false,
      true,
    );
    requiredAction(codes, mode, select);
    return codes;
  }
  private async finalDecision(
    tx: Tx,
    actor: StaffPrincipal,
    i: Inquiry,
    mode: Mode,
    select = false,
  ) {
    const codes = await assertCurrentActor(
      tx,
      actor,
      mode === 'WRITE'
        ? writePermission
        : mode === 'CALCULATE'
          ? calculatePermission
          : readPermission,
      false,
      true,
    );
    requiredAction(codes, mode, select);
    requireScope(codes, actor, i, mode);
    const [decision] = await tx.$queryRaw<
      { at: string; live: boolean }[]
    >`WITH decision AS MATERIALIZED(SELECT clock_timestamp() AS now)
    SELECT to_char(decision.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
    (s.revoked_at IS NULL AND s.auth_version=${actor.authVersion} AND s.absolute_expires_at>decision.now AND s.last_seen_at+make_interval(secs=>s.idle_timeout_seconds)>decision.now) AS live
    FROM staff_session s CROSS JOIN decision WHERE s.id=${actor.sessionId}::uuid AND s.staff_user_id=${actor.id}::uuid`;
    if (!decision?.live) throw new StaffError('AUTH_REQUIRED');
    return { at: decision.at, codes };
  }
  private async lockedInquiry(
    tx: Tx,
    id: string,
    codes: string[],
    actor: StaffPrincipal,
    mode: Mode,
  ) {
    const [i] = await tx.$queryRaw<
      Inquiry[]
    >`SELECT id::text id,version,assigned_manager_user_id::text AS "managerId",assigned_engineer_user_id::text AS "engineerId" FROM inquiry WHERE id=${id}::uuid FOR UPDATE`;
    if (!i) throw new StaffError('NOT_FOUND');
    requireScope(codes, actor, i, mode);
    return i;
  }
  private async lockedRoot(
    tx: Tx,
    id: string,
    codes: string[],
    actor: StaffPrincipal,
    mode: Mode,
  ) {
    const [anchor] = await tx.$queryRaw<
      { inquiryId: string }[]
    >`SELECT inquiry_id::text AS "inquiryId" FROM m5dev.costing_root WHERE id=${id}::uuid`;
    if (!anchor) throw new StaffError('NOT_FOUND');
    const inquiry = await this.lockedInquiry(
      tx,
      anchor.inquiryId,
      codes,
      actor,
      mode,
    );
    const [root] = await tx.$queryRaw<LockedRoot[]>(
      Prisma.sql`SELECT ${rootColumns},current_margin_assessment_id::text AS "currentMarginAssessmentId" FROM m5dev.costing_root WHERE id=${id}::uuid AND inquiry_id=${inquiry.id}::uuid ${mode === 'READ' ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`}`,
    );
    if (!root) throw new StaffError('NOT_FOUND');
    return { root, inquiry };
  }
  private async draft(
    tx: Tx,
    rootId: string,
    id: string,
    includePrivateDigest = false,
  ): Promise<Draft> {
    const privateColumn = includePrivateDigest
      ? Prisma.sql`,input_digest AS "inputDigest"`
      : Prisma.empty;
    const [d] = await tx.$queryRaw<Draft[]>(
      Prisma.sql`SELECT id::text id,costing_id::text AS "costingId",no AS ordinal,effective_root_version AS "rootGeneration",parent_draft_id::text AS "parentDraftVersionRef",technical_basis_ref::text AS "technicalBasisVersionRef",technical_basis_digest AS "technicalBasisDigest",seller_profile_ref::text AS "sellerFinancialProfileVersionRef",seller_ref::text AS "sellerRef",currency,cost_basis_policy_ref::text AS "costBasisPolicyVersionRef",composition_profile AS "compositionProfile",sales_profile AS "salesProfile",margin_profile AS "marginProfile" ${privateColumn} FROM m5dev.draft_version WHERE costing_id=${rootId}::uuid AND id=${id}::uuid`,
    );
    if (!d) throw new StaffError('NOT_FOUND');
    if (includePrivateDigest && !d.inputDigest)
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return d;
  }
  private async draftMeta(tx: Tx, rootId: string, id: string) {
    const [d] = await tx.$queryRaw<
      {
        id: string;
        version: number;
        rootGeneration: number;
        parentDraftVersionRef: string | null;
        typed: boolean;
        compositionProfile: string | null;
        salesProfile: string | null;
        marginProfile: string | null;
      }[]
    >`SELECT id::text id,no AS version,effective_root_version AS "rootGeneration",parent_draft_id::text AS "parentDraftVersionRef",cost_basis_policy_ref IS NOT NULL AS typed,composition_profile AS "compositionProfile",sales_profile AS "salesProfile",margin_profile AS "marginProfile" FROM m5dev.draft_version WHERE costing_id=${rootId}::uuid AND id=${id}::uuid`;
    if (!d) throw new StaffError('NOT_FOUND');
    return d;
  }
  private async bindingRows(
    tx: Tx,
    rootId: string,
    id: string,
    typed: boolean,
  ): Promise<StoredBinding[]> {
    const bindingTable = typed
      ? Prisma.sql`m5dev.a02_choice_binding`
      : Prisma.sql`m5dev.choice_binding`;
    const receiptTable = typed
      ? Prisma.sql`m5dev.a02_choice_receipt`
      : Prisma.sql`m5dev.choice_receipt`;
    const snapshot = typed
      ? Prisma.sql`r.receipt_snapshot`
      : Prisma.sql`r.source_snapshot`;
    return tx.$queryRaw<
      StoredBinding[]
    >(Prisma.sql`SELECT o.occurrence_ref::text AS "occurrenceRef",o.ordinal,o.product_ref::text AS "productRef",o.product_version_ref::text AS "productVersionRef",o.quantity,o.unit,b.id::text AS "bindingId",b.mode AS kind,b.parent_binding_id::text AS "parentChoiceVersionRef",b.decided_by::text AS "decidedBy",m5dev.utc_text(b.decided_at) AS "decidedAt",b.reason,b.receipt_id::text AS "receiptId",r.selected_by::text AS "selectedBy",m5dev.utc_text(r.selected_at) AS "selectedAt",r.reason AS "selectedReason",${snapshot} AS snapshot
    FROM m5dev.occurrence o JOIN ${bindingTable} b ON b.costing_id=o.costing_id AND b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref LEFT JOIN ${receiptTable} r ON r.id=b.receipt_id AND r.costing_id=b.costing_id AND r.occurrence_ref=b.occurrence_ref WHERE o.costing_id=${rootId}::uuid AND o.draft_id=${id}::uuid ORDER BY o.ordinal,o.occurrence_ref`);
  }
  private async reducedBindings(
    tx: Tx,
    rootId: string,
    id: string,
    typed: boolean,
  ) {
    const bindingTable = typed
      ? Prisma.sql`m5dev.a02_choice_binding`
      : Prisma.sql`m5dev.choice_binding`;
    return tx.$queryRaw<
      { occurrenceRef: string; ordinal: number; kind: string }[]
    >(
      Prisma.sql`SELECT o.occurrence_ref::text AS "occurrenceRef",o.ordinal,b.mode AS kind FROM m5dev.occurrence o JOIN ${bindingTable} b ON b.costing_id=o.costing_id AND b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref WHERE o.costing_id=${rootId}::uuid AND o.draft_id=${id}::uuid ORDER BY o.ordinal,o.occurrence_ref`,
    );
  }
  private async advisory(
    tx: Tx,
    actor: StaffPrincipal,
    action: Action,
    scopeId: string,
    key: string,
  ) {
    const material =
      'M5-A02:' + actor.id + ':' + action + ':' + scopeId + ':' + key;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${material},0))::text AS lock`;
  }
  private async replay(
    tx: Tx,
    actor: StaffPrincipal,
    action: 'CREATE' | 'SUCCESSOR',
    scopeId: string,
    key: string,
    requestDigest: string,
  ): Promise<Ack | null> {
    const [r] = await tx.$queryRaw<
      (Ack & { requestDigest: string })[]
    >`SELECT request_digest AS "requestDigest",result_id::text id,result_version AS version,result_draft_id::text AS "draftVersionId" FROM m5dev.command_receipt WHERE actor_id=${actor.id}::uuid AND action=${action} AND scope_id=${scopeId}::uuid AND key=${key}::uuid`;
    if (!r) return null;
    if (r.requestDigest !== requestDigest)
      throw new StaffError('IDEMPOTENCY_KEY_REUSED');
    return { id: r.id, version: r.version, draftVersionId: r.draftVersionId };
  }
  private async replayCalc(
    tx: Tx,
    actor: StaffPrincipal,
    scopeId: string,
    key: string,
    requestDigest: string,
  ): Promise<CalcAck | null> {
    const [r] = await tx.$queryRaw<
      (CalcAck & {
        requestDigest: string;
        marginProfile: string | null;
        initialAssessmentId: string | null;
      })[]
    >`SELECT q.request_digest AS "requestDigest",q.result_id::text id,q.result_version AS version,q.result_draft_id::text AS "draftVersionId",q.result_calculation_id::text AS "calculationVersionId",v.margin_profile AS "marginProfile",a.id::text AS "initialAssessmentId" FROM m5dev.calculation_command_receipt q JOIN m5dev.calculation_version v ON v.id=q.result_calculation_id AND v.costing_id=q.result_id AND v.draft_id=q.result_draft_id LEFT JOIN m5dev.m_assessment a ON a.calculation_id=v.id AND a.costing_id=v.costing_id AND a.draft_id=v.draft_id AND a.ordinal=1 WHERE q.actor_id=${actor.id}::uuid AND q.scope_id=${scopeId}::uuid AND q.key=${key}::uuid`;
    if (!r) return null;
    if (r.requestDigest !== requestDigest)
      throw new StaffError('IDEMPOTENCY_KEY_REUSED');
    if (r.marginProfile === 'A03_MARGIN_V1' && !r.initialAssessmentId)
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return {
      id: r.id,
      version: r.version,
      draftVersionId: r.draftVersionId,
      calculationVersionId: r.calculationVersionId,
      ...(r.marginProfile === 'A03_MARGIN_V1'
        ? { assessmentVersionRef: r.initialAssessmentId! }
        : {}),
    };
  }
  private async storeCommand(
    tx: Tx,
    actor: StaffPrincipal,
    action: 'CREATE' | 'SUCCESSOR',
    scopeId: string,
    key: string,
    requestDigest: string,
    result: Ack,
    at: string,
  ) {
    await tx.$executeRaw`INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at) VALUES(${actor.id}::uuid,${action},${scopeId}::uuid,${key}::uuid,${requestDigest},${result.id}::uuid,${result.version},${result.draftVersionId}::uuid,${at}::timestamptz)`;
  }
  private async audit(
    tx: Tx,
    request: StaffRequest,
    actor: StaffPrincipal,
    action: AuditAction,
    result: Ack,
    inquiryId: string,
    changes: Record<string, unknown>,
    reasonCode: string,
  ) {
    try {
      await createAuditEvent(tx, {
        actorKind: 'STAFF',
        actorUserId: actor.id,
        action,
        entityType: 'Costing',
        entityId: result.id,
        outcome: 'SUCCESS',
        reasonCode,
        requestId: request.requestId,
        changes: {
          inquiryId,
          draftVersionId: result.draftVersionId,
          version: result.version,
          ...changes,
        },
      });
    } catch {
      throw new StaffError('AUDIT_UNAVAILABLE');
    }
  }
  private async draftAudit(
    tx: Tx,
    request: StaffRequest,
    actor: StaffPrincipal,
    action: 'm5.costing.created' | 'm5.costing.draft.saved',
    result: Ack,
    inquiryId: string,
    plans: Plan[],
  ) {
    await this.audit(
      tx,
      request,
      actor,
      action,
      result,
      inquiryId,
      {
        occurrenceCount: plans.length,
        newChoiceCount: plans.filter((x) => x.kind === 'NEW_CHOICE').length,
        rebindCount: plans.filter((x) => x.kind === 'REBIND').length,
        unknownCount: plans.filter((x) => x.kind === 'UNKNOWN').length,
      },
      action === 'm5.costing.created' ? 'COSTING_CREATED' : 'DRAFT_SAVED',
    );
  }
  private async mutation<T>(
    request: StaffRequest,
    actor: StaffPrincipal,
    action: AuditAction,
    work: (tx: Tx) => Promise<T>,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        try {
          await assertA03RuntimeTarget(tx, this.receipt);
        } catch {
          throw new OwnershipDenied();
        }
        return work(tx);
      }, txOptions);
    } catch (error) {
      const mapped = safeError(error);
      if (!(error instanceof OwnershipDenied) && denyCodes.has(mapped.code)) {
        try {
          await this.db.$transaction(async (tx) => {
            await assertA03RuntimeTarget(tx, this.receipt);
            await createAuditEvent(tx, {
              actorKind: 'STAFF',
              actorUserId: actor.id,
              action,
              outcome: 'DENIED',
              reasonCode: mapped.code,
              requestId: request.requestId,
              entityType: null,
              entityId: null,
              changes: {},
            });
          }, txOptions);
        } catch {
          throw new StaffError('AUDIT_UNAVAILABLE');
        }
      }
      throw mapped;
    }
  }
  private async read<T>(work: (tx: Tx) => Promise<T>) {
    try {
      return await this.db.$transaction(async (tx) => {
        try {
          await assertA03RuntimeTarget(tx, this.receipt);
        } catch {
          throw new OwnershipDenied();
        }
        return work(tx);
      }, txOptions);
    } catch (error) {
      throw safeError(error);
    }
  }
  private async insertDraft(
    tx: Tx,
    actor: StaffPrincipal,
    result: Ack,
    no: number,
    parentId: string | null,
    basis: Basis,
    seller: Seller,
    policy: Policy,
    plans: Plan[],
    at: string,
    composition: CompositionDecision,
    lockedComposition: LockedPlan | null,
    sales: SalesDecision,
    lockedSales: LockedPricing | null,
    margin: MarginDecision,
    lockedM: LockedMargin | null,
  ) {
    const inputDigest = digest({
      format: 'M5_A02_P_DRAFT_1',
      input: pureInput(
        result.id,
        result.draftVersionId,
        basis,
        seller,
        policy,
        plans,
      ),
      decisions: plans.map((p) => ({
        bindingRef: p.bindingId,
        kind: p.kind,
        reason: p.reason,
        parentBindingRef: p.parentBindingId,
      })),
    });
    await tx.$executeRaw`INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at,root_version_at_creation,cost_basis_policy_ref,composition_profile,sales_profile,margin_profile)
    VALUES(${result.draftVersionId}::uuid,${result.id}::uuid,${no},${parentId}::uuid,${basis.id}::uuid,${basis.digest},${seller.id}::uuid,${seller.sellerRef}::uuid,'DST',${inputDigest},${actor.id}::uuid,${at}::timestamptz,${result.version},${policy.id}::uuid,'A02_C_V1','A02_L_V1','A03_MARGIN_V1')`;
    for (const p of plans) {
      const o = p.occurrence;
      await tx.$executeRaw`INSERT INTO m5dev.occurrence(costing_id,draft_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES(${result.id}::uuid,${result.draftVersionId}::uuid,${o.occurrenceRef}::uuid,${o.ordinal},${o.productRef}::uuid,${o.productVersionRef}::uuid,${o.quantity},${o.unit})`;
    }
    for (const p of plans)
      if (p.kind === 'NEW_CHOICE') {
        if (!p.receipt) return recalc();
        const r = p.receipt;
        await tx.$executeRaw`INSERT INTO m5dev.a02_choice_receipt(id,costing_id,draft_id,occurrence_ref,offer_revision_ref,receipt_snapshot,selected_by,selected_at,reason) VALUES(${r.receiptRef}::uuid,${result.id}::uuid,${result.draftVersionId}::uuid,${p.occurrence.occurrenceRef}::uuid,${r.source.offerRevisionRef}::uuid,${canonical(r)}::jsonb,${actor.id}::uuid,${at}::timestamptz,${p.reason})`;
      }
    for (const p of plans)
      await tx.$executeRaw`INSERT INTO m5dev.a02_choice_binding(id,costing_id,draft_id,occurrence_ref,mode,receipt_id,parent_binding_id,decided_by,decided_at,reason) VALUES(${p.bindingId}::uuid,${result.id}::uuid,${result.draftVersionId}::uuid,${p.occurrence.occurrenceRef}::uuid,${p.kind},${p.receipt?.receiptRef ?? null}::uuid,${p.parentBindingId}::uuid,${actor.id}::uuid,${at}::timestamptz,${p.reason})`;
    await insertComposition(
      tx,
      result.id,
      result.draftVersionId,
      composition,
      lockedComposition,
      pureInput(result.id, result.draftVersionId, basis, seller, policy, plans),
      actor.id,
      at,
    );
    // No pricing evaluation occurs while merely adopting the sealed inputs.
    // UNKNOWN composition provides no numerical input and no price defaults.
    const c = await readDraftComposition(tx, result.id, result.draftVersionId);
    await insertSales(
      tx,
      result.id,
      result.draftVersionId,
      sales,
      lockedSales,
      c.input,
      c.planSnapshot,
      actor.id,
      at,
    );
    await insertMargin(
      tx,
      result.id,
      result.draftVersionId,
      margin,
      lockedM,
      c.planSnapshot,
      actor.id,
      at,
    );
  }
  async create(
    request: StaffRequest,
    input: CreateInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'CREATE' as const,
      body = input.body;
    const requestDigest = digest({
      action,
      scopeId: body.inquiryId,
      expectedVersion,
      input: body,
    });
    return this.mutation(request, actor, 'm5.costing.created', async (tx) => {
      await this.advisory(tx, actor, action, body.inquiryId, key);
      const codes = await this.lockActor(tx, actor, 'WRITE');
      const inquiry = await this.lockedInquiry(
        tx,
        body.inquiryId,
        codes,
        actor,
        'WRITE',
      );
      const replay = await this.replay(
        tx,
        actor,
        action,
        body.inquiryId,
        key,
        requestDigest,
      );
      if (replay) {
        await this.finalDecision(tx, actor, inquiry, 'WRITE');
        return replay;
      }
      if (input.legacy) {
        if (Object.hasOwn(input.body, 'salesDecision'))
          return unresolvedMargin();
        if (Object.hasOwn(input.body, 'compositionDecision'))
          return unresolvedSales();
        if (Object.hasOwn(input.body, 'costBasisPolicyVersionRef'))
          return unresolvedComposition();
        return unresolvedLegacy();
      }
      if (inquiry.version !== expectedVersion) return stale();
      const basis = await lockedBasis(
          tx,
          input.body.technicalBasisVersionRef,
          inquiry.id,
        ),
        seller = await lockedSeller(
          tx,
          input.body.sellerFinancialProfileVersionRef,
          input.body.calculationCurrency,
        ),
        policy = await lockedPolicy(
          tx,
          input.body.costBasisPolicyVersionRef,
          seller,
        );
      const occurrences = await technicalOccurrences(tx, basis.id),
        { at } = await this.finalDecision(tx, actor, inquiry, 'WRITE');
      const result = {
        id: randomUUID(),
        version: 1,
        draftVersionId: randomUUID(),
      };
      const plans: Plan[] = occurrences.map((o) => ({
        occurrence: o,
        bindingId: randomUUID(),
        kind: 'UNKNOWN',
        reason: 'NOT_SELECTED',
        receipt: null,
        parentBindingId: null,
      }));
      await tx.$executeRaw`INSERT INTO m5dev.costing_root(id,inquiry_id,version,current_draft_id,created_by,created_at,current_calculation_id) VALUES(${result.id}::uuid,${inquiry.id}::uuid,1,${result.draftVersionId}::uuid,${actor.id}::uuid,${at}::timestamptz,NULL)`;
      await this.insertDraft(
        tx,
        actor,
        result,
        1,
        null,
        basis,
        seller,
        policy,
        plans,
        at,
        input.body.compositionDecision,
        null,
        input.body.salesDecision,
        null,
        input.body.marginDecision,
        null,
      );
      await this.storeCommand(
        tx,
        actor,
        action,
        inquiry.id,
        key,
        requestDigest,
        result,
        at,
      );
      await this.draftAudit(
        tx,
        request,
        actor,
        'm5.costing.created',
        result,
        inquiry.id,
        plans,
      );
      return result;
    });
  }
  async successor(
    request: StaffRequest,
    id: string,
    input: SuccessorInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'SUCCESSOR' as const,
      body = input.body,
      select = body.procurementDecisions.some((d) => d.kind !== 'UNKNOWN'),
      compositionSelect =
        'compositionDecision' in body &&
        body.compositionDecision.kind === 'SELECT_PLAN',
      salesSelect =
        'salesDecision' in body && body.salesDecision.kind === 'SELECT_PRICING',
      marginSelect =
        !input.legacy && input.body.marginDecision.kind === 'SELECT_POLICY_SET';
    const requestDigest = digest({
      action,
      scopeId: id,
      expectedVersion,
      input: body,
    });
    return this.mutation(
      request,
      actor,
      'm5.costing.draft.saved',
      async (tx) => {
        await this.advisory(tx, actor, action, id, key);
        const codes = await this.lockActor(tx, actor, 'WRITE', select);
        if (compositionSelect || salesSelect || marginSelect)
          requireCodes(codes, sourcePermissions);
        const { root, inquiry } = await this.lockedRoot(
          tx,
          id,
          codes,
          actor,
          'WRITE',
        );
        const replay = await this.replay(
          tx,
          actor,
          action,
          id,
          key,
          requestDigest,
        );
        if (replay) {
          const decision = await this.finalDecision(
            tx,
            actor,
            inquiry,
            'WRITE',
            select,
          );
          if (compositionSelect || salesSelect || marginSelect)
            requireCodes(decision.codes, sourcePermissions);
          return replay;
        }
        if (input.legacy) {
          if (Object.hasOwn(input.body, 'salesDecision'))
            return unresolvedMargin();
          if (Object.hasOwn(input.body, 'compositionDecision'))
            return unresolvedSales();
          if (Object.hasOwn(input.body, 'costBasisPolicyVersionRef'))
            return unresolvedComposition();
          return unresolvedLegacy();
        }
        if (
          root.version !== expectedVersion ||
          root.draftVersionId !== input.body.parentDraftVersionRef ||
          root.version >= 2147483647
        )
          return stale();
        const parent = await this.draft(tx, root.id, root.draftVersionId),
          basis = await lockedBasis(
            tx,
            parent.technicalBasisVersionRef,
            inquiry.id,
          ),
          seller = await lockedSeller(
            tx,
            parent.sellerFinancialProfileVersionRef,
            parent.currency,
          ),
          policy = await lockedPolicy(
            tx,
            input.body.costBasisPolicyVersionRef,
            seller,
          );
        assertAuthority(parent, basis, seller);
        const occurrences = await technicalOccurrences(tx, basis.id),
          needsRebind = input.body.procurementDecisions.some(
            (d) => d.kind === 'REBIND',
          );
        if (needsRebind && parent.costBasisPolicyVersionRef === null)
          return unresolvedLegacy();
        if (needsRebind && parent.costBasisPolicyVersionRef !== policy.id)
          return recalc();
        const oldBindings = needsRebind
          ? await this.bindingRows(tx, root.id, parent.id, true)
          : [];
        if (
          (needsRebind && oldBindings.length !== occurrences.length) ||
          input.body.procurementDecisions.length !== occurrences.length
        )
          return invalid();
        const old = new Map(oldBindings.map((b) => [b.occurrenceRef, b])),
          decisions = new Map(
            input.body.procurementDecisions.map((d) => [d.occurrenceRef, d]),
          );
        const refs = new Set<string>();
        for (const o of occurrences) {
          const d = decisions.get(o.occurrenceRef);
          if (!d) return invalid();
          if (d.kind === 'NEW_CHOICE') refs.add(d.offerRevisionRef);
          if (d.kind === 'REBIND') {
            const prev = old.get(o.occurrenceRef);
            if (
              !prev ||
              prev.bindingId !== d.parentChoiceVersionRef ||
              !prev.receiptId ||
              !prev.snapshot ||
              !exactOcc(o, prev)
            )
              return recalc();
            refs.add(prev.snapshot.source.offerRevisionRef);
          }
        }
        const sources = new Map<string, Authority>();
        for (const ref of [...refs].sort())
          sources.set(ref, await lockedAuthority(tx, ref));
        const composition = input.body.compositionDecision;
        const lockedComposition =
          composition.kind === 'SELECT_PLAN'
            ? await lockedPlan(tx, composition, basis, seller, policy)
            : null;
        const sales = input.body.salesDecision;
        const lockedSales =
          sales.kind === 'SELECT_PRICING'
            ? lockedComposition && composition.kind === 'SELECT_PLAN'
              ? await lockedPricing(
                  tx,
                  sales,
                  composition.planVersionRef,
                  seller,
                  policy,
                )
              : recalc()
            : null;
        const margin = input.body.marginDecision;
        const lockedM =
          margin.kind === 'SELECT_POLICY_SET'
            ? lockedSales &&
              composition.kind === 'SELECT_PLAN' &&
              sales.kind === 'SELECT_PRICING'
              ? await lockedMargin(
                  tx,
                  margin.scopeSetVersionRef,
                  basis,
                  seller,
                  policy,
                  composition.planVersionRef,
                  sales.pricingPlanVersionRef,
                )
              : recalc()
            : null;
        const decision = await this.finalDecision(
          tx,
          actor,
          inquiry,
          'WRITE',
          select,
        );
        if (compositionSelect || salesSelect || marginSelect)
          requireCodes(decision.codes, sourcePermissions);
        const { at } = decision;
        const result = {
            id: root.id,
            version: root.version + 1,
            draftVersionId: randomUUID(),
          },
          plans: Plan[] = [];
        for (const o of occurrences) {
          const d = decisions.get(o.occurrenceRef)!;
          if (d.kind === 'UNKNOWN') {
            plans.push({
              occurrence: o,
              bindingId: randomUUID(),
              kind: d.kind,
              reason: d.reason,
              receipt: null,
              parentBindingId: null,
            });
            continue;
          }
          if (d.kind === 'NEW_CHOICE') {
            const source = sources.get(d.offerRevisionRef);
            if (!source) return recalc();
            confirmedEvidence(source, d);
            await validateAuthority(tx, source, o, seller, policy, at);
            plans.push({
              occurrence: o,
              bindingId: randomUUID(),
              kind: d.kind,
              reason: d.reason,
              receipt: materializeReceipt(
                source,
                o,
                root.id,
                result.draftVersionId,
                basis,
                seller,
                policy,
              ),
              parentBindingId: null,
            });
            continue;
          }
          const prev = old.get(o.occurrenceRef);
          if (!prev?.snapshot) return recalc();
          const source = sources.get(prev.snapshot.source.offerRevisionRef);
          if (!source) return recalc();
          await validateAuthority(tx, source, o, seller, policy, at);
          confirmHistoricalReceipt(
            prev.snapshot,
            source,
            o,
            root.id,
            basis,
            seller,
            policy,
          );
          plans.push({
            occurrence: o,
            bindingId: randomUUID(),
            kind: d.kind,
            reason: d.reason,
            receipt: prev.snapshot,
            parentBindingId: prev.bindingId,
          });
        }
        // Only seal the exact input/bindings. Arithmetic belongs to the
        // separately authorized calculate command, not the selection action.
        await this.insertDraft(
          tx,
          actor,
          result,
          parent.ordinal + 1,
          parent.id,
          basis,
          seller,
          policy,
          plans,
          at,
          composition,
          lockedComposition,
          sales,
          lockedSales,
          margin,
          lockedM,
        );
        const changed =
          await tx.$executeRaw`UPDATE m5dev.costing_root SET version=${result.version},current_draft_id=${result.draftVersionId}::uuid,current_calculation_id=NULL,current_margin_assessment_id=NULL WHERE id=${root.id}::uuid AND version=${root.version} AND current_draft_id=${root.draftVersionId}::uuid`;
        if (changed !== 1) return stale();
        await this.storeCommand(
          tx,
          actor,
          action,
          id,
          key,
          requestDigest,
          result,
          at,
        );
        await this.draftAudit(
          tx,
          request,
          actor,
          'm5.costing.draft.saved',
          result,
          inquiry.id,
          plans,
        );
        return result;
      },
    );
  }

  private async insertAssessment(
    tx: Tx,
    x: {
      id: string;
      rootId: string;
      draftId: string;
      calcId: string;
      ordinal: number;
      parentId: string | null;
      rootGeneration: number;
      triggerDecisionId: string | null;
      actorId: string;
      at: string;
      input: A03MarginInput;
      result: A03MarginResult;
    },
  ) {
    const refs = x.input.decisions.map((d) => d.decisionRef);
    await tx.$executeRaw`INSERT INTO m5dev.m_assessment(id,costing_id,draft_id,calculation_id,ordinal,parent_assessment_id,root_generation,trigger_decision_id,assessed_by,assessed_at,decision_refs,assessment_input_digest,assessment_snapshot) VALUES(${x.id}::uuid,${x.rootId}::uuid,${x.draftId}::uuid,${x.calcId}::uuid,${x.ordinal},${x.parentId}::uuid,${x.rootGeneration},${x.triggerDecisionId}::uuid,${x.actorId}::uuid,${x.at}::timestamptz,ARRAY(SELECT jsonb_array_elements_text(${canonical(refs)}::jsonb)::uuid),${digest(x.input)},${canonical(x.result.assessment)}::jsonb)`;
  }
  private async initialMargin(
    tx: Tx,
    rootId: string,
    calcId: string,
  ): Promise<InitialMargin> {
    const [r] = await tx.$queryRaw<
      InitialMargin[]
    >`SELECT m.initial_input_digest AS "inputDigest",m.initial_input_snapshot AS "initialInput",m.initial_result_snapshot AS "initialResult",m.draft_id::text AS "draftVersionId",m.calculation_id::text AS "calculationVersionId",v.root_generation AS "calculationGeneration" FROM m5dev.m_calculation_result m JOIN m5dev.calculation_version v ON v.id=m.calculation_id AND v.costing_id=m.costing_id AND v.draft_id=m.draft_id AND v.margin_profile='A03_MARGIN_V1' WHERE m.costing_id=${rootId}::uuid AND m.calculation_id=${calcId}::uuid`;
    if (!r) throw new StaffError('NOT_FOUND');
    if (
      r.calculationVersionId !== calcId ||
      r.initialInput.calculationVersionRef !== calcId ||
      r.initialResult.calculationVersionRef !== calcId ||
      r.initialInput.assessedAt !== r.initialInput.calculatedAt ||
      r.initialInput.decisions.length ||
      digest(r.initialInput) !== r.inputDigest
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return r;
  }
  private async marginHistory(tx: Tx, rootId: string, initial: InitialMargin) {
    const calcId = initial.calculationVersionId,
      draftId = initial.draftVersionId;
    // Query only bounded cardinalities and byte lengths before private
    // assessment snapshots. Each check has at most one final decision.
    const [size] = await tx.$queryRaw<
      { n: bigint; bytes: bigint; decisions: bigint }[]
    >`SELECT count(*) AS n,coalesce(sum(octet_length(assessment_snapshot::text)+octet_length(decision_refs::text)+512),0) AS bytes,(SELECT count(*) FROM m5dev.m_decision WHERE costing_id=${rootId}::uuid AND calculation_id=${calcId}::uuid AND draft_id=${draftId}::uuid) AS decisions FROM m5dev.m_assessment WHERE costing_id=${rootId}::uuid AND calculation_id=${calcId}::uuid AND draft_id=${draftId}::uuid`;
    if (!size || size.n < 1n || size.n > 66n || size.decisions !== size.n - 1n)
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    assertCandidateBudget([Number(size.bytes) + Number(size.decisions) * 2048]);
    const assessments = await tx.$queryRaw<
      AssessmentRow[]
    >`SELECT id::text AS "assessmentVersionRef",ordinal,parent_assessment_id::text AS "parentAssessmentVersionRef",root_generation AS "rootGeneration",trigger_decision_id::text AS "triggerDecisionRef",assessed_by::text AS "assessedBy",m5dev.utc_text(assessed_at) AS "assessedAt",decision_refs::text[] AS "decisionRefs",assessment_input_digest AS "assessmentInputDigest",assessment_snapshot AS "assessmentSnapshot" FROM m5dev.m_assessment WHERE costing_id=${rootId}::uuid AND calculation_id=${calcId}::uuid AND draft_id=${draftId}::uuid ORDER BY ordinal`;
    const decisions = await tx.$queryRaw<
      A03MarginDecision[]
    >`SELECT id::text AS "decisionRef",check_id::text AS "checkRef",calculation_id::text AS "calculationVersionRef",policy_version_ref::text AS "policyVersionRef",check_digest AS "checkDigest",outcome,reason,decided_by::text AS "decidedBy",m5dev.utc_text(decided_at) AS "decidedAt" FROM m5dev.m_decision WHERE costing_id=${rootId}::uuid AND calculation_id=${calcId}::uuid AND draft_id=${draftId}::uuid ORDER BY root_generation`;
    if (
      assessments.length !== Number(size.n) ||
      decisions.length !== Number(size.decisions)
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    for (const [i, row] of assessments.entries()) {
      const prefix = decisions.slice(0, i);
      if (
        row.ordinal !== i + 1 ||
        row.rootGeneration !== initial.calculationGeneration + i ||
        row.parentAssessmentVersionRef !==
          (assessments[i - 1]?.assessmentVersionRef ?? null) ||
        row.triggerDecisionRef !== (decisions[i - 1]?.decisionRef ?? null) ||
        canonical(row.decisionRefs) !==
          canonical(prefix.map((d) => d.decisionRef)) ||
        row.assessmentInputDigest !==
          digest({
            ...initial.initialInput,
            assessedAt: row.assessedAt,
            decisions: prefix,
          }) ||
        row.assessmentSnapshot.assessedAt !== row.assessedAt
      )
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      if (
        i === 0 &&
        (row.assessedAt !== initial.initialInput.calculatedAt ||
          canonical(row.assessmentSnapshot) !==
            canonical(initial.initialResult.assessment))
      )
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
    const latest = assessments.at(-1)!;
    // Deterministic integrity recomputation from the original pinned input,
    // not current prices. Compare initial checks and latest compact state.
    const historical = runMargin(
      { ...initial.initialInput, assessedAt: latest.assessedAt, decisions },
      initial.initialResult.salesResult,
    );
    if (
      canonical(historical.checks) !==
        canonical(initial.initialResult.checks) ||
      canonical(historical.assessment) !== canonical(latest.assessmentSnapshot)
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return { assessments, decisions, latest };
  }
  private verifyCurrentMargin(
    initial: InitialMargin,
    authority: Awaited<ReturnType<A03CostingService['resolveAuthority']>>,
  ) {
    if (
      canonical(initial.initialInput.sales) !==
        canonical(authority.salesInput) ||
      canonical(initial.initialInput.policySelection) !==
        canonical(authority.selection) ||
      canonical(initial.initialResult.salesResult) !==
        canonical(authority.priced)
    )
      return recalc();
  }
  private async prepareAuthority(
    tx: Tx,
    root: Root,
    inquiry: Inquiry,
    draft: Draft,
  ) {
    if (!draft.costBasisPolicyVersionRef) return unresolvedLegacy();
    if (draft.compositionProfile !== 'A02_C_V1') return unresolvedComposition();
    if (draft.salesProfile !== 'A02_L_V1') return unresolvedSales();
    if (draft.marginProfile !== 'A03_MARGIN_V1') return unresolvedMargin();
    const composition = await readDraftComposition(tx, root.id, draft.id);
    if (
      composition.kind !== 'SELECT_PLAN' ||
      !composition.planSnapshot ||
      !composition.planId
    )
      return unresolvedComposition();
    const sales = await readDraftSales(tx, root.id, draft.id);
    const margin = await readDraftMargin(tx, root.id, draft.id);
    const basis = await lockedBasis(
        tx,
        draft.technicalBasisVersionRef,
        inquiry.id,
      ),
      seller = await lockedSeller(
        tx,
        draft.sellerFinancialProfileVersionRef,
        draft.currency,
      ),
      policy = await lockedPolicy(tx, draft.costBasisPolicyVersionRef, seller);
    assertAuthority(draft, basis, seller);
    const occurrences = await technicalOccurrences(tx, basis.id),
      bindings = await this.bindingRows(tx, root.id, draft.id, true);
    if (bindings.length !== occurrences.length) return recalc();
    const byOccurrence = new Map(bindings.map((b) => [b.occurrenceRef, b])),
      refs = new Set<string>();
    for (const o of occurrences) {
      const b = byOccurrence.get(o.occurrenceRef);
      if (!b || !exactOcc(o, b)) return recalc();
      if (b.kind !== 'UNKNOWN') {
        if (
          !b.receiptId ||
          !b.snapshot ||
          b.receiptId !== b.snapshot.receiptRef
        )
          return recalc();
        refs.add(b.snapshot.source.offerRevisionRef);
      }
    }
    const sources = new Map<string, Authority>();
    for (const ref of [...refs].sort())
      sources.set(ref, await lockedAuthority(tx, ref));
    const lockedComposition = await lockedPlan(
      tx,
      {
        planVersionRef: composition.planId,
        economicBasisVersionRef: composition.planSnapshot.economicBasisId,
        sellableBasisVersionRef: composition.planSnapshot.sellableBasisId,
      },
      basis,
      seller,
      policy,
    );
    const lockedSales =
      sales.kind === 'SELECT_PRICING'
        ? sales.planId && sales.planSnapshot
          ? await lockedPricing(
              tx,
              {
                pricingPlanVersionRef: sales.planId,
                catalogVersionRef: sales.planSnapshot.catalogId,
                profileVersionRef: sales.planSnapshot.profileVersionRef,
              },
              composition.planId,
              seller,
              policy,
            )
          : recalc()
        : null;
    const lockedM =
      margin.selection.kind === 'SELECTED'
        ? margin.scopeSetId && sales.planId
          ? await lockedMargin(
              tx,
              margin.scopeSetId,
              basis,
              seller,
              policy,
              composition.planId,
              sales.planId,
            )
          : recalc()
        : null;
    return {
      basis,
      seller,
      policy,
      occurrences,
      byOccurrence,
      sources,
      composition,
      sales,
      margin,
      lockedComposition,
      lockedSales,
      lockedM,
      compositionPlan: composition.planSnapshot,
    };
  }
  private async resolveAuthority(
    tx: Tx,
    root: Root,
    draft: Draft,
    prepared: Awaited<ReturnType<A03CostingService['prepareAuthority']>>,
    at: string,
  ) {
    const {
      basis,
      seller,
      policy,
      occurrences,
      byOccurrence,
      sources,
      composition,
      sales,
      margin,
      lockedComposition,
      lockedSales,
      lockedM,
      compositionPlan,
    } = prepared;
    const plans: Plan[] = [];
    for (const o of occurrences) {
      const b = byOccurrence.get(o.occurrenceRef)!;
      if (b.kind === 'UNKNOWN') {
        if (b.receiptId || b.snapshot || b.parentChoiceVersionRef)
          return recalc();
        plans.push({
          occurrence: o,
          bindingId: b.bindingId,
          kind: b.kind,
          reason: b.reason,
          receipt: null,
          parentBindingId: null,
        });
        continue;
      }
      if (!b.snapshot || !b.receiptId) return recalc();
      const source = sources.get(b.snapshot.source.offerRevisionRef);
      if (!source) return recalc();
      await validateAuthority(tx, source, o, seller, policy, at);
      confirmHistoricalReceipt(
        b.snapshot,
        source,
        o,
        root.id,
        basis,
        seller,
        policy,
      );
      plans.push({
        occurrence: o,
        bindingId: b.bindingId,
        kind: b.kind,
        reason: b.reason,
        receipt: b.snapshot,
        parentBindingId: b.parentChoiceVersionRef,
      });
    }
    const snapshot = pureInput(root.id, draft.id, basis, seller, policy, plans),
      calculated = runPure(snapshot);
    // A selected source becoming invalid is a stale/conflict, not a cheap or
    // partial reprice. Only explicit UNKNOWN permits a durable incomplete line.
    if (
      calculated.lines.some(
        (line, i) =>
          plans[i]?.kind !== 'UNKNOWN' && line.state !== 'CALCULATED',
      )
    )
      return recalc();
    const combinedInput = revalidateComposition(
      composition,
      lockedComposition,
      snapshot,
      at,
    );
    const combined = runCombined(combinedInput);
    const salesInput = revalidateSales(
      sales,
      lockedSales,
      combinedInput,
      compositionPlan,
      at,
    );
    const priced = runSales(salesInput, combined);
    const selection = revalidateMargin(
      margin,
      lockedM,
      compositionPlan,
      draft.id,
      at,
    );
    return {
      snapshot,
      calculated,
      combinedInput,
      combined,
      salesInput,
      priced,
      selection,
    };
  }
  async calculate(
    request: StaffRequest,
    id: string,
    input: CalculateInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'CALCULATE' as const,
      requestDigest = digest({ action, scopeId: id, expectedVersion, input });
    return this.mutation(
      request,
      actor,
      'm5.costing.margin.calculated',
      async (tx) => {
        await this.advisory(tx, actor, action, id, key);
        const codes = await this.lockActor(tx, actor, 'CALCULATE');
        const { root, inquiry } = await this.lockedRoot(
          tx,
          id,
          codes,
          actor,
          'CALCULATE',
        );
        const replay = await this.replayCalc(tx, actor, id, key, requestDigest);
        if (replay) {
          await this.finalDecision(tx, actor, inquiry, 'CALCULATE');
          return replay;
        }
        if (
          root.version !== expectedVersion ||
          root.draftVersionId !== input.draftVersionRef ||
          root.version >= 2147483647
        )
          return stale();
        const draft = await this.draft(tx, root.id, root.draftVersionId);
        const prepared = await this.prepareAuthority(tx, root, inquiry, draft);
        const { at } = await this.finalDecision(
          tx,
          actor,
          inquiry,
          'CALCULATE',
        );
        const {
          snapshot,
          calculated,
          combinedInput,
          combined,
          salesInput,
          priced,
          selection,
        } = await this.resolveAuthority(tx, root, draft, prepared, at);
        const { composition, sales } = prepared;
        const [prior] = await tx.$queryRaw<
          { id: string; no: number }[]
        >`SELECT id::text id,no FROM m5dev.calculation_version WHERE costing_id=${root.id}::uuid ORDER BY no DESC LIMIT 1`;
        const no = (prior?.no ?? 0) + 1;
        if (no > 2147483647) return stale();
        const result: CalcAck & { assessmentVersionRef: string } = {
          id: root.id,
          version: root.version + 1,
          draftVersionId: draft.id,
          calculationVersionId: randomUUID(),
          assessmentVersionRef: randomUUID(),
        };
        const initialInput: A03MarginInput = {
          kind: 'A03_MARGIN_CONTROL_ONLY_V1',
          calculationVersionRef: result.calculationVersionId,
          calculatedAt: at,
          assessedAt: at,
          sales: salesInput,
          policySelection: selection,
          checkRefs:
            selection.kind === 'SELECTED' && priced.state === 'CALCULATED'
              ? selection.scopeSet.requiredScopes.map((scope) => ({
                  scopeKind: scope.scopeKind,
                  scopeRef: scope.scopeRef,
                  checkRef: randomUUID(),
                }))
              : [],
          decisions: [],
        };
        const initialResult = runMargin(initialInput, priced);
        await tx.$executeRaw`INSERT INTO m5dev.calculation_version(id,costing_id,draft_id,no,parent_calculation_id,root_generation,algorithm_version,input_digest,input_snapshot,result_snapshot,state,created_by,created_at,composition_profile,sales_profile,margin_profile)
      VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${no},${prior?.id ?? null}::uuid,${result.version},${A02_PROCUREMENT_ALGORITHM},${digest(snapshot)},${canonical(snapshot)}::jsonb,${canonical(calculated)}::jsonb,${calculated.state},${actor.id}::uuid,${at}::timestamptz,'A02_C_V1','A02_L_V1','A03_MARGIN_V1')`;
        for (const l of calculated.lines)
          await tx.$executeRaw`INSERT INTO m5dev.calculation_line(calculation_id,costing_id,draft_id,occurrence_ref,ordinal,binding_ref,receipt_ref,line_snapshot) VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${l.occurrenceRef}::uuid,${l.ordinal},${l.bindingRef}::uuid,${l.receiptRef}::uuid,${canonical(l)}::jsonb)`;
        const scope = calculated.scope;
        await tx.$executeRaw`INSERT INTO m5dev.calculation_scope(calculation_id,costing_id,draft_id,kind,currency,cost_basis_policy_ref,exact_numerator,exact_denominator,scope_snapshot) VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${scope.kind},${scope.currency},${scope.costBasisPolicyVersionRef}::uuid,${scope.exactCost?.numerator ?? null},${scope.exactCost?.denominator ?? null},${canonical(scope)}::jsonb)`;
        await tx.$executeRaw`INSERT INTO m5dev.c_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,coverage_state,plan_id) VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${A02_C2_ALGORITHM},${digest(combinedInput)},${canonical(combinedInput)}::jsonb,${canonical(combined)}::jsonb,${combined.state},${combined.coverageState},${composition.planId}::uuid)`;
        await tx.$executeRaw`INSERT INTO m5dev.l_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,pricing_plan_id) VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${A02_L_ALGORITHM},${digest(salesInput)},${canonical(salesInput)}::jsonb,${canonical(priced)}::jsonb,${priced.state},${sales.planId}::uuid)`;
        await tx.$executeRaw`INSERT INTO m5dev.m_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,selection_digest,initial_input_digest,initial_input_snapshot,initial_result_snapshot) VALUES(${result.calculationVersionId}::uuid,${root.id}::uuid,${draft.id}::uuid,${A03_MARGIN_ALGORITHM},${digest(selection)},${digest(initialInput)},${canonical(initialInput)}::jsonb,${canonical(initialResult)}::jsonb)`;
        await this.insertAssessment(tx, {
          id: result.assessmentVersionRef,
          rootId: root.id,
          draftId: draft.id,
          calcId: result.calculationVersionId,
          ordinal: 1,
          parentId: null,
          rootGeneration: result.version,
          triggerDecisionId: null,
          actorId: actor.id,
          at,
          input: initialInput,
          result: initialResult,
        });
        const changed =
          await tx.$executeRaw`UPDATE m5dev.costing_root SET version=${result.version},current_calculation_id=${result.calculationVersionId}::uuid,current_margin_assessment_id=${result.assessmentVersionRef}::uuid WHERE id=${root.id}::uuid AND version=${root.version} AND current_draft_id=${draft.id}::uuid`;
        if (changed !== 1) return stale();
        await tx.$executeRaw`INSERT INTO m5dev.calculation_command_receipt(actor_id,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,created_at) VALUES(${actor.id}::uuid,${id}::uuid,${key}::uuid,${requestDigest},${root.id}::uuid,${result.version},${draft.id}::uuid,${result.calculationVersionId}::uuid,${at}::timestamptz)`;
        await this.audit(
          tx,
          request,
          actor,
          'm5.costing.margin.calculated',
          result,
          inquiry.id,
          {
            calculationVersionId: result.calculationVersionId,
            assessmentVersionId: result.assessmentVersionRef,
            checkCount: initialResult.checks.length,
          },
          'MARGIN_CONTROL_CALCULATED',
        );
        return result;
      },
    );
  }

  async decideMargin(
    request: StaffRequest,
    id: string,
    input: MarginExceptionInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'MARGIN_DECIDE' as const,
      requestDigest = digest({ action, scopeId: id, expectedVersion, input });
    return this.mutation(
      request,
      actor,
      'm5.costing.margin.decided',
      async (tx) => {
        await this.advisory(tx, actor, action, id, key);
        const codes = await this.lockActor(tx, actor, 'MARGIN_DECIDE');
        const { root, inquiry } = await this.lockedRoot(
          tx,
          id,
          codes,
          actor,
          'MARGIN_DECIDE',
        );
        // Replay is a historical receipt, never an actual re-authorization of
        // the old calculation. Current permission and object scope still gate it.
        const [old] = await tx.$queryRaw<
          (DecisionAck & { requestDigest: string })[]
        >`SELECT request_digest AS "requestDigest",result_id::text id,result_version AS version,result_draft_id::text AS "draftVersionId",result_calculation_id::text AS "calculationVersionId",result_check_id::text AS "checkRef",result_decision_id::text AS "decisionRef",result_assessment_id::text AS "assessmentVersionRef" FROM m5dev.m_decision_command_receipt WHERE actor_id=${actor.id}::uuid AND action='MARGIN_DECIDE' AND scope_id=${root.id}::uuid AND key=${key}::uuid`;
        if (old) {
          if (old.requestDigest !== requestDigest)
            throw new StaffError('IDEMPOTENCY_KEY_REUSED');
          await this.finalDecision(tx, actor, inquiry, 'MARGIN_DECIDE');
          return {
            id: old.id,
            version: old.version,
            draftVersionId: old.draftVersionId,
            calculationVersionId: old.calculationVersionId,
            checkRef: old.checkRef,
            decisionRef: old.decisionRef,
            assessmentVersionRef: old.assessmentVersionRef,
          };
        }
        if (
          root.version !== expectedVersion ||
          root.version >= 2147483647 ||
          root.currentCalculationVersionId !== input.calculationVersionRef ||
          !root.currentMarginAssessmentId
        )
          return stale();
        const draft = await this.draft(tx, root.id, root.draftVersionId);
        if (draft.marginProfile !== 'A03_MARGIN_V1') return unresolvedMargin();
        const initial = await this.initialMargin(
          tx,
          root.id,
          input.calculationVersionRef,
        );
        if (initial.draftVersionId !== draft.id) return stale();
        const [nativeCheck] = await tx.$queryRaw<
          { snapshot: A03MarginCheck; checkDigest: string }[]
        >`SELECT check_snapshot AS snapshot,check_digest AS "checkDigest" FROM m5dev.m_check WHERE id=${input.checkRef}::uuid AND calculation_id=${input.calculationVersionRef}::uuid AND costing_id=${root.id}::uuid AND draft_id=${draft.id}::uuid`;
        const check = initial.initialResult.checks.find(
          (c) => c.checkRef === input.checkRef,
        );
        if (
          !nativeCheck ||
          !check ||
          check.policyVersionRef !== input.policyVersionRef ||
          check.checkDigest !== nativeCheck.checkDigest ||
          canonical(check) !== canonical(nativeCheck.snapshot)
        )
          return stale();
        if (check.state !== 'BELOW_THRESHOLD')
          throw new StaffError('INVALID_STATE_TRANSITION', [
            {
              field: 'checkRef',
              code:
                check.state === 'UNDEFINED'
                  ? 'MARGIN_UNDEFINED'
                  : 'MARGIN_DECISION_CONFLICT',
            },
          ]);
        const previous = await this.marginHistory(tx, root.id, initial);
        if (
          previous.latest.assessmentVersionRef !==
            root.currentMarginAssessmentId ||
          previous.latest.rootGeneration !== root.version
        )
          throw new StaffError('DEPENDENCY_UNAVAILABLE');
        if (previous.decisions.some((d) => d.checkRef === check.checkRef))
          throw new StaffError('VERSION_CONFLICT', [
            { field: 'checkRef', code: 'MARGIN_DECISION_CONFLICT' },
          ]);
        const prepared = await this.prepareAuthority(tx, root, inquiry, draft);
        const { at } = await this.finalDecision(
          tx,
          actor,
          inquiry,
          'MARGIN_DECIDE',
        );
        const authority = await this.resolveAuthority(
          tx,
          root,
          draft,
          prepared,
          at,
        );
        this.verifyCurrentMargin(initial, authority);
        const result: DecisionAck = {
          id: root.id,
          version: root.version + 1,
          draftVersionId: draft.id,
          calculationVersionId: input.calculationVersionRef,
          checkRef: input.checkRef,
          decisionRef: randomUUID(),
          assessmentVersionRef: randomUUID(),
        };
        const d: A03MarginDecision = {
          decisionRef: result.decisionRef,
          checkRef: check.checkRef,
          calculationVersionRef: result.calculationVersionId,
          policyVersionRef: check.policyVersionRef,
          checkDigest: check.checkDigest,
          outcome: input.outcome,
          reason: input.reason,
          decidedBy: actor.id,
          decidedAt: at,
        };
        const nextInput: A03MarginInput = {
          ...initial.initialInput,
          assessedAt: at,
          decisions: [...previous.decisions, d],
        };
        const assessed = runMargin(
          nextInput,
          initial.initialResult.salesResult,
        );
        if (
          canonical(assessed.checks) !==
            canonical(initial.initialResult.checks) ||
          assessed.assessment.state === 'RECALCULATE_REQUIRED' ||
          assessed.assessment.issues.some(
            (i) => i.code === 'MARGIN_DECISION_CONFLICT',
          ) ||
          !assessed.assessment.applicableDecisionRefs.includes(d.decisionRef)
        )
          return recalc();
        await tx.$executeRaw`INSERT INTO m5dev.m_decision(id,costing_id,draft_id,calculation_id,check_id,policy_version_ref,check_digest,root_generation,previous_assessment_id,outcome,reason,decided_by,decided_at) VALUES(${d.decisionRef}::uuid,${root.id}::uuid,${draft.id}::uuid,${d.calculationVersionRef}::uuid,${d.checkRef}::uuid,${d.policyVersionRef}::uuid,${d.checkDigest},${result.version},${previous.latest.assessmentVersionRef}::uuid,${d.outcome},${d.reason},${actor.id}::uuid,${at}::timestamptz)`;
        await this.insertAssessment(tx, {
          id: result.assessmentVersionRef,
          rootId: root.id,
          draftId: draft.id,
          calcId: result.calculationVersionId,
          ordinal: previous.latest.ordinal + 1,
          parentId: previous.latest.assessmentVersionRef,
          rootGeneration: result.version,
          triggerDecisionId: d.decisionRef,
          actorId: actor.id,
          at,
          input: nextInput,
          result: assessed,
        });
        const changed =
          await tx.$executeRaw`UPDATE m5dev.costing_root SET version=${result.version},current_margin_assessment_id=${result.assessmentVersionRef}::uuid WHERE id=${root.id}::uuid AND version=${root.version} AND current_draft_id=${draft.id}::uuid AND current_calculation_id=${result.calculationVersionId}::uuid AND current_margin_assessment_id=${previous.latest.assessmentVersionRef}::uuid`;
        if (changed !== 1) return stale();
        await tx.$executeRaw`INSERT INTO m5dev.m_decision_command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,result_check_id,result_decision_id,result_assessment_id,created_at) VALUES(${actor.id}::uuid,'MARGIN_DECIDE',${root.id}::uuid,${key}::uuid,${requestDigest},${root.id}::uuid,${result.version},${draft.id}::uuid,${result.calculationVersionId}::uuid,${result.checkRef}::uuid,${result.decisionRef}::uuid,${result.assessmentVersionRef}::uuid,${at}::timestamptz)`;
        await this.audit(
          tx,
          request,
          actor,
          'm5.costing.margin.decided',
          result,
          inquiry.id,
          {
            calculationVersionId: result.calculationVersionId,
            checkId: result.checkRef,
            decisionId: result.decisionRef,
            assessmentVersionId: result.assessmentVersionRef,
            outcome: d.outcome,
          },
          'MARGIN_DECISION_RECORDED',
        );
        return result;
      },
    );
  }
  async list(
    request: StaffRequest,
    input: { inquiryId: string; limit: number; cursor: string | null },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        i = await this.lockedInquiry(tx, input.inquiryId, codes, actor, 'READ');
      if (input.cursor) {
        const [anchor] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id::text id FROM m5dev.costing_root WHERE inquiry_id=${i.id}::uuid AND id=${input.cursor}::uuid`;
        if (!anchor) throw new StaffError('NOT_FOUND');
      }
      await this.finalDecision(tx, actor, i, 'READ');
      const rows = await tx.$queryRaw<Root[]>(
        Prisma.sql`SELECT ${rootColumns} FROM m5dev.costing_root WHERE inquiry_id=${i.id}::uuid AND (${input.cursor}::uuid IS NULL OR id>${input.cursor}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
      );
      const data = rows.slice(0, input.limit);
      return {
        data,
        nextCursor: rows.length > input.limit ? data.at(-1)!.id : null,
      };
    });
  }
  async detail(request: StaffRequest, id: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        { root, inquiry } = await this.lockedRoot(tx, id, codes, actor, 'READ');
      await this.finalDecision(tx, actor, inquiry, 'READ');
      return {
        id: root.id,
        inquiryId: root.inquiryId,
        version: root.version,
        draftVersionId: root.draftVersionId,
        currentCalculationVersionId: root.currentCalculationVersionId,
      };
    });
  }
  async breakdown(request: StaffRequest, id: string, draftId: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        { root, inquiry } = await this.lockedRoot(tx, id, codes, actor, 'READ'),
        meta = await this.draftMeta(tx, root.id, draftId),
        decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      const metadata = {
        id: root.id,
        inquiryId: inquiry.id,
        version: meta.version,
        draftVersionId: meta.id,
        parentDraftVersionRef: meta.parentDraftVersionRef,
        ...(meta.typed
          ? {
              profile:
                meta.marginProfile === 'A03_MARGIN_V1'
                  ? ('A03_MARGIN' as const)
                  : meta.salesProfile === 'A02_L_V1'
                    ? ('A02_L' as const)
                    : meta.compositionProfile === 'A02_C_V1'
                      ? ('A02_C' as const)
                      : ('A02_P' as const),
              rootGeneration: meta.rootGeneration,
            }
          : {}),
      };
      if (!hasSource(decision.codes))
        return {
          ...metadata,
          projection: 'REDUCED' as const,
          occurrences: await this.reducedBindings(
            tx,
            root.id,
            draftId,
            meta.typed,
          ),
        };
      const d = await this.draft(tx, root.id, draftId, true),
        rows = await this.bindingRows(tx, root.id, draftId, meta.typed);
      const c =
        meta.compositionProfile === 'A02_C_V1'
          ? await readDraftCompositionSummary(tx, root.id, draftId)
          : null;
      const sales =
        meta.salesProfile === 'A02_L_V1'
          ? await readDraftSalesSummary(tx, root.id, draftId)
          : null;
      const margin =
        meta.marginProfile === 'A03_MARGIN_V1'
          ? await readDraftMarginSummary(tx, root.id, draftId)
          : null;
      return {
        ...metadata,
        projection: 'FULL' as const,
        technicalBasisVersionRef: d.technicalBasisVersionRef,
        technicalBasisDigest: d.technicalBasisDigest,
        sellerFinancialProfileVersionRef: d.sellerFinancialProfileVersionRef,
        sellerRef: d.sellerRef,
        currency: d.currency,
        inputDigest: d.inputDigest,
        ...(meta.typed
          ? { costBasisPolicyVersionRef: d.costBasisPolicyVersionRef }
          : {}),
        ...(c
          ? {
              composition: {
                kind: c.kind,
                reason: c.reason,
                planSnapshot: c.planSnapshot,
                confirmationReceipt: c.confirmationReceipt,
                inputDigest: c.inputDigest,
                actorId: c.actorId,
                createdAt: c.createdAt,
              },
            }
          : {}),
        ...(sales ? { sales } : {}),
        ...(margin ? { margin } : {}),
        occurrences: rows.map((r) => ({
          occurrenceRef: r.occurrenceRef,
          ordinal: r.ordinal,
          kind: r.kind,
          productRef: r.productRef,
          productVersionRef: r.productVersionRef,
          quantity: r.quantity,
          unit: r.unit,
          bindingId: r.bindingId,
          parentChoiceVersionRef: r.parentChoiceVersionRef,
          decidedBy: r.decidedBy,
          decidedAt: r.decidedAt,
          reason: r.reason,
          receipt: r.receiptId
            ? {
                id: r.receiptId,
                selectedBy: r.selectedBy,
                selectedAt: r.selectedAt,
                reason: r.selectedReason,
                sourceSnapshot: r.snapshot,
              }
            : null,
        })),
      };
    });
  }
  async candidates(
    request: StaffRequest,
    id: string,
    query: { occurrenceRef: string; costBasisPolicyVersionRef: string },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ');
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        'READ',
      );
      const d = await this.draft(tx, root.id, root.draftVersionId),
        basis = await lockedBasis(tx, d.technicalBasisVersionRef, inquiry.id),
        seller = await lockedSeller(
          tx,
          d.sellerFinancialProfileVersionRef,
          d.currency,
        ),
        policy = await lockedPolicy(
          tx,
          query.costBasisPolicyVersionRef,
          seller,
        );
      assertAuthority(d, basis, seller);
      const occurrences = await technicalOccurrences(tx, basis.id),
        o = occurrences.find((x) => x.occurrenceRef === query.occurrenceRef);
      if (!o) throw new StaffError('NOT_FOUND');
      const sources = await lockedAuthorities(tx, seller, policy, o),
        decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      requireCodes(decision.codes, sourcePermissions);
      const data = [];
      for (const source of sources) {
        try {
          await validateAuthority(tx, source, o, seller, policy, decision.at);
          data.push(candidate(source));
        } catch (e) {
          if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT')
            throw e;
        }
      }
      return data;
    });
  }
  async compositionCandidates(
    request: StaffRequest,
    id: string,
    query: { costBasisPolicyVersionRef: string },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ');
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        'READ',
      );
      const d = await this.draft(tx, root.id, root.draftVersionId),
        basis = await lockedBasis(tx, d.technicalBasisVersionRef, inquiry.id),
        seller = await lockedSeller(
          tx,
          d.sellerFinancialProfileVersionRef,
          d.currency,
        ),
        policy = await lockedPolicy(
          tx,
          query.costBasisPolicyVersionRef,
          seller,
        );
      assertAuthority(d, basis, seller);
      const candidates = await lockedPlanCandidates(tx, basis, seller, policy),
        decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      requireCodes(decision.codes, sourcePermissions);
      const data = [];
      for (const c of candidates) {
        try {
          const planSnapshot = checkedPlan(c, decision.at);
          data.push({
            planVersionRef: planSnapshot.planId,
            economicBasisVersionRef: planSnapshot.economicBasisId,
            sellableBasisVersionRef: planSnapshot.sellableBasisId,
            planSnapshot,
          });
        } catch (e) {
          if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT')
            throw e;
        }
      }
      assertCandidateResponseBudget(data);
      return data;
    });
  }
  async pricingCandidates(
    request: StaffRequest,
    id: string,
    query: {
      costBasisPolicyVersionRef: string;
      compositionPlanVersionRef: string;
    },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ');
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        'READ',
      );
      const d = await this.draft(tx, root.id, root.draftVersionId);
      const basis = await lockedBasis(
        tx,
        d.technicalBasisVersionRef,
        inquiry.id,
      );
      const seller = await lockedSeller(
        tx,
        d.sellerFinancialProfileVersionRef,
        d.currency,
      );
      const policy = await lockedPolicy(
        tx,
        query.costBasisPolicyVersionRef,
        seller,
      );
      assertAuthority(d, basis, seller);
      const [header] = await tx.$queryRaw<
        {
          planVersionRef: string;
          economicBasisVersionRef: string;
          sellableBasisVersionRef: string;
        }[]
      >`SELECT id::text AS "planVersionRef",economic_basis_version_id::text AS "economicBasisVersionRef",sellable_basis_version_id::text AS "sellableBasisVersionRef" FROM m5dev.fixture_c_plan_version WHERE id=${query.compositionPlanVersionRef}::uuid AND technical_basis_id=${basis.id}::uuid AND seller_profile_version_id=${seller.id}::uuid AND cost_basis_policy_version_id=${policy.id}::uuid AND is_current`;
      if (!header) return recalc();
      const composition = await lockedPlan(tx, header, basis, seller, policy);
      const candidates = await lockedPricingCandidates(
        tx,
        header.planVersionRef,
        seller,
        policy,
      );
      const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      requireCodes(decision.codes, sourcePermissions);
      const c = checkedPlan(composition, decision.at);
      if (
        c.template.coverage.kind !== 'EXPLICIT' ||
        c.sellableBasis.kind !== 'EXPLICIT'
      )
        return [];
      const data = [];
      for (const row of candidates)
        try {
          const planSnapshot = checkedPricing(row, decision.at, c);
          data.push({
            pricingPlanVersionRef: planSnapshot.pricingPlanId,
            catalogVersionRef: planSnapshot.catalogId,
            profileVersionRef: planSnapshot.profileVersionRef,
            planSnapshot,
          });
        } catch (e) {
          if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT')
            throw e;
        }
      assertCandidateResponseBudget(data);
      return data;
    });
  }

  async marginCandidates(
    request: StaffRequest,
    id: string,
    query: {
      costBasisPolicyVersionRef: string;
      compositionPlanVersionRef: string;
      pricingPlanVersionRef: string;
    },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ');
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        'READ',
      );
      const d = await this.draft(tx, root.id, root.draftVersionId);
      const basis = await lockedBasis(
          tx,
          d.technicalBasisVersionRef,
          inquiry.id,
        ),
        seller = await lockedSeller(
          tx,
          d.sellerFinancialProfileVersionRef,
          d.currency,
        ),
        policy = await lockedPolicy(
          tx,
          query.costBasisPolicyVersionRef,
          seller,
        );
      assertAuthority(d, basis, seller);
      const [cHead] = await tx.$queryRaw<
        {
          planVersionRef: string;
          economicBasisVersionRef: string;
          sellableBasisVersionRef: string;
        }[]
      >`SELECT id::text AS "planVersionRef",economic_basis_version_id::text AS "economicBasisVersionRef",sellable_basis_version_id::text AS "sellableBasisVersionRef" FROM m5dev.fixture_c_plan_version WHERE id=${query.compositionPlanVersionRef}::uuid AND technical_basis_id=${basis.id}::uuid AND seller_profile_version_id=${seller.id}::uuid AND cost_basis_policy_version_id=${policy.id}::uuid AND is_current`;
      if (!cHead) return recalc();
      const c = await lockedPlan(tx, cHead, basis, seller, policy);
      const [lHead] = await tx.$queryRaw<
        {
          pricingPlanVersionRef: string;
          catalogVersionRef: string;
          profileVersionRef: string;
        }[]
      >`SELECT id::text AS "pricingPlanVersionRef",catalog_id::text AS "catalogVersionRef",profile_version_ref::text AS "profileVersionRef" FROM m5dev.fixture_l_pricing_plan_version WHERE id=${query.pricingPlanVersionRef}::uuid AND composition_plan_id=${cHead.planVersionRef}::uuid AND profile_version_ref=${seller.id}::uuid AND is_current`;
      if (!lHead) return recalc();
      const l = await lockedPricing(
        tx,
        lHead,
        cHead.planVersionRef,
        seller,
        policy,
      );
      const candidates = await lockedMarginCandidates(
        tx,
        basis,
        seller,
        policy,
        cHead.planVersionRef,
        lHead.pricingPlanVersionRef,
      );
      const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      requireCodes(decision.codes, sourcePermissions);
      const cPlan = checkedPlan(c, decision.at);
      checkedPricing(l, decision.at, cPlan);
      const data = [];
      for (const row of candidates)
        try {
          data.push(checkedMargin(row, decision.at, cPlan));
        } catch (e) {
          if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT')
            throw e;
        }
      assertCandidateResponseBudget(data);
      return data;
    });
  }
  async marginAssessments(
    request: StaffRequest,
    id: string,
    calculationId: string,
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ');
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        'READ',
      );
      const initial = await this.initialMargin(tx, root.id, calculationId);
      const history = await this.marginHistory(tx, root.id, initial);
      let state: 'CURRENT' | 'SUPERSEDED' | 'RECALCULATE_REQUIRED' =
        'SUPERSEDED';
      let checkedAt: string;
      if (root.currentCalculationVersionId === calculationId) {
        if (
          root.draftVersionId !== initial.draftVersionId ||
          root.currentMarginAssessmentId !==
            history.latest.assessmentVersionRef ||
          root.version !== history.latest.rootGeneration
        )
          throw new StaffError('DEPENDENCY_UNAVAILABLE');
        const draft = await this.draft(tx, root.id, root.draftVersionId);
        try {
          const prepared = await this.prepareAuthority(
            tx,
            root,
            inquiry,
            draft,
          );
          const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
          requireCodes(decision.codes, sourcePermissions);
          checkedAt = decision.at;
          const authority = await this.resolveAuthority(
            tx,
            root,
            draft,
            prepared,
            checkedAt,
          );
          this.verifyCurrentMargin(initial, authority);
          state = 'CURRENT';
        } catch (e) {
          if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT')
            throw e;
          const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
          requireCodes(decision.codes, sourcePermissions);
          checkedAt = decision.at;
          state = 'RECALCULATE_REQUIRED';
        }
      } else {
        const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
        requireCodes(decision.codes, sourcePermissions);
        checkedAt = decision.at;
      }
      const result = {
        id: root.id,
        calculationVersionId: calculationId,
        draftVersionId: initial.draftVersionId,
        projection: 'FULL' as const,
        fullDomainState: 'INCOMPLETE' as const,
        assessments: history.assessments,
        decisions: history.decisions,
        currentness: {
          state,
          checkedAt,
          assessmentVersionRef: history.latest.assessmentVersionRef,
          marginControlSatisfied:
            state === 'CURRENT' &&
            history.latest.assessmentSnapshot.marginControlSatisfied,
          applicableDecisionRefs:
            state === 'CURRENT'
              ? history.latest.assessmentSnapshot.applicableDecisionRefs
              : [],
        },
      };
      assertCandidateResponseBudget(result);
      return result;
    });
  }
  async calculation(request: StaffRequest, id: string, calculationId: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        { root, inquiry } = await this.lockedRoot(tx, id, codes, actor, 'READ');
      const [meta] = await tx.$queryRaw<
        {
          calculationVersionId: string;
          draftVersionId: string;
          version: number;
          calculationOrdinal: number;
          compositionProfile: string | null;
          salesProfile: string | null;
          marginProfile: string | null;
        }[]
      >`SELECT id::text AS "calculationVersionId",draft_id::text AS "draftVersionId",root_generation AS version,no AS "calculationOrdinal",composition_profile AS "compositionProfile",sales_profile AS "salesProfile",margin_profile AS "marginProfile" FROM m5dev.calculation_version WHERE costing_id=${root.id}::uuid AND id=${calculationId}::uuid`;
      if (!meta) throw new StaffError('NOT_FOUND');
      const decision = await this.finalDecision(tx, actor, inquiry, 'READ');
      const { compositionProfile, salesProfile, marginProfile, ...priorMeta } =
        meta;
      const common = {
        id: root.id,
        ...priorMeta,
        ...(marginProfile === 'A03_MARGIN_V1'
          ? { profile: 'A03_MARGIN' as const }
          : salesProfile === 'A02_L_V1'
            ? { profile: 'A02_L' as const }
            : compositionProfile === 'A02_C_V1'
              ? { profile: 'A02_C' as const }
              : {}),
        fullDomainState: 'INCOMPLETE' as const,
      };
      if (!hasSource(decision.codes))
        return { ...common, projection: 'REDUCED' as const };
      if (marginProfile === 'A03_MARGIN_V1') {
        const [data] = await tx.$queryRaw<
          {
            inputDigest: string;
            createdBy: string;
            createdAt: string;
            input: A03MarginInput;
            result: A03MarginResult;
            assessmentVersionRef: string;
            procurementProof: { algorithmVersion: string; inputDigest: string };
            compositionProof: { algorithmVersion: string; inputDigest: string };
            salesProof: { algorithmVersion: string; inputDigest: string };
          }[]
        >`SELECT m.initial_input_digest AS "inputDigest",v.created_by::text AS "createdBy",m5dev.utc_text(v.created_at) AS "createdAt",m.initial_input_snapshot AS input,m.initial_result_snapshot AS result,a.id::text AS "assessmentVersionRef",jsonb_build_object('algorithmVersion',v.algorithm_version,'inputDigest',v.input_digest) AS "procurementProof",jsonb_build_object('algorithmVersion',c.algorithm_version,'inputDigest',c.input_digest) AS "compositionProof",jsonb_build_object('algorithmVersion',l.algorithm_version,'inputDigest',l.input_digest) AS "salesProof" FROM m5dev.m_calculation_result m JOIN m5dev.calculation_version v ON v.id=m.calculation_id AND v.costing_id=m.costing_id AND v.draft_id=m.draft_id JOIN m5dev.c_calculation_result c ON c.calculation_id=m.calculation_id AND c.costing_id=m.costing_id AND c.draft_id=m.draft_id JOIN m5dev.l_calculation_result l ON l.calculation_id=m.calculation_id AND l.costing_id=m.costing_id AND l.draft_id=m.draft_id JOIN m5dev.m_assessment a ON a.calculation_id=m.calculation_id AND a.costing_id=m.costing_id AND a.draft_id=m.draft_id AND a.ordinal=1 WHERE m.costing_id=${root.id}::uuid AND m.calculation_id=${calculationId}::uuid`;
        if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
        return { ...common, projection: 'FULL' as const, ...data };
      }
      if (salesProfile === 'A02_L_V1') {
        const [data] = await tx.$queryRaw<
          {
            inputDigest: string;
            createdBy: string;
            createdAt: string;
            input: A02SalesPricingInput;
            result: A02SalesPricingResult;
            procurementProof: { algorithmVersion: string; inputDigest: string };
            compositionProof: { algorithmVersion: string; inputDigest: string };
          }[]
        >`SELECT l.input_digest AS "inputDigest",v.created_by::text AS "createdBy",m5dev.utc_text(v.created_at) AS "createdAt",l.input_snapshot AS input,l.result_snapshot AS result,jsonb_build_object('algorithmVersion',v.algorithm_version,'inputDigest',v.input_digest) AS "procurementProof",jsonb_build_object('algorithmVersion',c.algorithm_version,'inputDigest',c.input_digest) AS "compositionProof" FROM m5dev.l_calculation_result l JOIN m5dev.calculation_version v ON v.id=l.calculation_id AND v.costing_id=l.costing_id AND v.draft_id=l.draft_id JOIN m5dev.c_calculation_result c ON c.calculation_id=l.calculation_id AND c.costing_id=l.costing_id AND c.draft_id=l.draft_id WHERE l.costing_id=${root.id}::uuid AND l.calculation_id=${calculationId}::uuid`;
        if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
        return { ...common, projection: 'FULL' as const, ...data };
      }
      if (compositionProfile === 'A02_C_V1') {
        const [data] = await tx.$queryRaw<
          {
            inputDigest: string;
            createdBy: string;
            createdAt: string;
            input: A02CommercialCoverageInput;
            result: A02CommercialCoverageResult;
            procurementProof: { algorithmVersion: string; inputDigest: string };
          }[]
        >`SELECT c.input_digest AS "inputDigest",v.created_by::text AS "createdBy",m5dev.utc_text(v.created_at) AS "createdAt",c.input_snapshot AS input,c.result_snapshot AS result,jsonb_build_object('algorithmVersion',v.algorithm_version,'inputDigest',v.input_digest) AS "procurementProof" FROM m5dev.c_calculation_result c JOIN m5dev.calculation_version v ON v.id=c.calculation_id AND v.costing_id=c.costing_id AND v.draft_id=c.draft_id WHERE c.costing_id=${root.id}::uuid AND c.calculation_id=${calculationId}::uuid`;
        if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
        return { ...common, projection: 'FULL' as const, ...data };
      }
      const [data] = await tx.$queryRaw<
        {
          inputDigest: string;
          createdBy: string;
          createdAt: string;
          input: A02ProcurementInput;
          result: A02ProcurementResult;
        }[]
      >`SELECT input_digest AS "inputDigest",created_by::text AS "createdBy",m5dev.utc_text(created_at) AS "createdAt",input_snapshot AS input,result_snapshot AS result FROM m5dev.calculation_version WHERE costing_id=${root.id}::uuid AND id=${calculationId}::uuid`;
      if (!data) throw new StaffError('DEPENDENCY_UNAVAILABLE');
      return { ...common, projection: 'FULL' as const, ...data };
    });
  }
}
