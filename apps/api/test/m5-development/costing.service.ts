import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { M5_DEV_RECEIPT } from './profile.js';
import {
  assertM5DevRuntimeTarget,
  type M5DevInstanceReceipt,
} from './install/ownership.js';
import type { Prisma } from '../../src/generated/prisma/client.js';
import {
  DATABASE,
  PrismaDatabase,
} from '../../src/database/database.module.js';
import { createAuditEvent } from '../../src/audit/audit.service.js';
import { StaffError } from '../../src/identity/errors.js';
import type {
  StaffPrincipal,
  StaffRequest,
} from '../../src/identity/request.js';
import {
  assertCurrentActor,
  lockStaffUserRows,
  lockRoleRows,
  lockStaffSessionRows,
} from '../../src/permissions/policy.js';
import {
  canonical,
  digest,
  invalid,
  readPermission,
  writePermission,
  selectPermission,
  sourcePermissions,
  requestedConfirmation,
  type Confirmation,
  type CreateInput,
  type SuccessorInput,
  type ProcurementDecision,
} from './costing.dto.js';
import {
  lockedBasis,
  lockedSeller,
  technicalOccurrences,
  lockedOffer,
  lockedCandidates,
  expectedConfirmation,
  sourceSnapshot,
  stale,
  type Basis,
  type Seller,
  type Occurrence,
  type Offer,
  type SourceSnapshot,
} from './fixture-authority.js';

type Tx = Prisma.TransactionClient;
type Root = {
  id: string;
  inquiryId: string;
  version: number;
  draftVersionId: string;
};
type Ack = Omit<Root, 'inquiryId'>;
type Inquiry = {
  id: string;
  version: number;
  managerId: string | null;
  engineerId: string | null;
};
type Draft = {
  id: string;
  costingId: string;
  version: number;
  parentDraftVersionRef: string | null;
  technicalBasisVersionRef: string;
  technicalBasisDigest: string;
  sellerFinancialProfileVersionRef: string;
  sellerRef: string;
  currency: string;
  inputDigest: string;
};
type StoredBinding = Occurrence & {
  bindingId: string;
  kind: ProcurementDecision['kind'];
  parentChoiceVersionRef: string | null;
  decidedBy: string;
  decidedAt: string;
  reason: string;
  receiptId: string | null;
  selectedBy: string | null;
  selectedAt: string | null;
  selectedReason: string | null;
  snapshot: SourceSnapshot | null;
};
type PlannedBinding = {
  occurrence: Occurrence;
  bindingId: string;
  kind: ProcurementDecision['kind'];
  reason: string;
  receiptId: string | null;
  parentBindingId: string | null;
  snapshot: SourceSnapshot | null;
};
type CommandAction = 'CREATE' | 'SUCCESSOR';
type AuditAction = 'm5.costing.created' | 'm5.costing.draft.saved';
type CommandReceipt = {
  requestDigest: string;
  id: string;
  version: number;
  draftVersionId: string;
};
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
function actorOf(request: StaffRequest): StaffPrincipal {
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
function requiredAction(codes: string[], write: boolean, select: boolean) {
  requireCodes(
    codes,
    write
      ? [readPermission, writePermission, 'sellers.read']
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
  inquiry: Inquiry,
  write: boolean,
) {
  if (
    !codes.includes('inquiries.read_all') &&
    !(
      codes.includes('inquiries.read_assigned') &&
      (inquiry.managerId === actor.id || inquiry.engineerId === actor.id)
    )
  )
    throw new StaffError('NOT_FOUND');
  if (write && inquiry.managerId !== actor.id)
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
function originalConfirmation(s: SourceSnapshot): Confirmation {
  return {
    unitConfirmation: s.unitConfirmation,
    billingConfirmation: s.billingConfirmation,
    amountBasisConfirmation: s.amountBasisConfirmation,
    fxConfirmation: s.fxConfirmation,
  };
}
function requireDraftAuthority(draft: Draft, basis: Basis, seller: Seller) {
  if (
    draft.technicalBasisDigest !== basis.digest ||
    draft.sellerRef !== seller.sellerRef ||
    draft.currency !== seller.currency
  )
    return stale();
}

@Injectable()
export class CostingService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(M5_DEV_RECEIPT)
    private readonly instanceReceipt: M5DevInstanceReceipt,
  ) {}

  private async lockActor(
    tx: Tx,
    actor: StaffPrincipal,
    write: boolean,
    select: boolean,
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
      write ? writePermission : readPermission,
      false,
      true,
    );
    requiredAction(codes, write, select);
    return codes;
  }
  private async finalDecision(
    tx: Tx,
    actor: StaffPrincipal,
    inquiry: Inquiry,
    write: boolean,
    select: boolean,
  ) {
    const codes = await assertCurrentActor(
      tx,
      actor,
      write ? writePermission : readPermission,
      false,
      true,
    );
    requiredAction(codes, write, select);
    requireScope(codes, actor, inquiry, write);
    const [decision] = await tx.$queryRaw<
      { at: string; live: boolean }[]
    >`WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS now)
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
    write: boolean,
  ) {
    const [inquiry] = await tx.$queryRaw<
      Inquiry[]
    >`SELECT id::text id,version,assigned_manager_user_id::text AS "managerId",assigned_engineer_user_id::text AS "engineerId" FROM inquiry WHERE id=${id}::uuid FOR UPDATE`;
    if (!inquiry) throw new StaffError('NOT_FOUND');
    requireScope(codes, actor, inquiry, write);
    return inquiry;
  }
  private async lockedRoot(
    tx: Tx,
    id: string,
    codes: string[],
    actor: StaffPrincipal,
    write: boolean,
  ) {
    // Non-sensitive root→inquiry reference; root inquiry identity is immutable.
    // Action is already checked under current actor locks before this lookup.
    const [anchor] = await tx.$queryRaw<
      { inquiryId: string }[]
    >`SELECT inquiry_id::text AS "inquiryId" FROM m5dev.costing_root WHERE id=${id}::uuid`;
    if (!anchor) throw new StaffError('NOT_FOUND');
    const inquiry = await this.lockedInquiry(
      tx,
      anchor.inquiryId,
      codes,
      actor,
      write,
    );
    const [root] = await tx.$queryRaw<
      Root[]
    >`SELECT id::text AS id,inquiry_id::text AS "inquiryId",version,current_draft_id::text AS "draftVersionId" FROM m5dev.costing_root WHERE id=${id}::uuid AND inquiry_id=${inquiry.id}::uuid FOR SHARE`;
    // Successor CAS requires exclusive root lock before source locks; lock
    // upgrade could deadlock with a second writer, so caller uses explicit lock.
    if (!root) throw new StaffError('NOT_FOUND');
    return { root, inquiry };
  }
  private async lockedWriteRoot(
    tx: Tx,
    id: string,
    codes: string[],
    actor: StaffPrincipal,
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
      true,
    );
    const [root] = await tx.$queryRaw<
      Root[]
    >`SELECT id::text AS id,inquiry_id::text AS "inquiryId",version,current_draft_id::text AS "draftVersionId" FROM m5dev.costing_root WHERE id=${id}::uuid AND inquiry_id=${inquiry.id}::uuid FOR UPDATE`;
    if (!root) throw new StaffError('NOT_FOUND');
    return { root, inquiry };
  }
  private async draft(tx: Tx, rootId: string, draftId: string): Promise<Draft> {
    const [row] = await tx.$queryRaw<
      Draft[]
    >`SELECT id::text id,costing_id::text AS "costingId",no AS version,parent_draft_id::text AS "parentDraftVersionRef",technical_basis_ref::text AS "technicalBasisVersionRef",technical_basis_digest AS "technicalBasisDigest",seller_profile_ref::text AS "sellerFinancialProfileVersionRef",seller_ref::text AS "sellerRef",currency,input_digest AS "inputDigest"
   FROM m5dev.draft_version WHERE costing_id=${rootId}::uuid AND id=${draftId}::uuid`;
    if (!row) throw new StaffError('NOT_FOUND');
    return row;
  }
  private async draftMetadata(tx: Tx, rootId: string, draftId: string) {
    const [row] = await tx.$queryRaw<
      { id: string; version: number; parentDraftVersionRef: string | null }[]
    >`SELECT id::text id,no AS version,parent_draft_id::text AS "parentDraftVersionRef" FROM m5dev.draft_version WHERE costing_id=${rootId}::uuid AND id=${draftId}::uuid`;
    if (!row) throw new StaffError('NOT_FOUND');
    return row;
  }
  private async reducedBindings(tx: Tx, rootId: string, draftId: string) {
    return tx.$queryRaw<
      {
        occurrenceRef: string;
        ordinal: number;
        kind: ProcurementDecision['kind'];
      }[]
    >`SELECT o.occurrence_ref::text AS "occurrenceRef",o.ordinal,b.mode AS kind
      FROM m5dev.occurrence o JOIN m5dev.choice_binding b ON b.costing_id=o.costing_id AND b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref
      WHERE o.costing_id=${rootId}::uuid AND o.draft_id=${draftId}::uuid ORDER BY o.ordinal,o.occurrence_ref`;
  }
  private async bindings(tx: Tx, draft: Draft): Promise<StoredBinding[]> {
    const rows = await tx.$queryRaw<
      StoredBinding[]
    >`SELECT o.occurrence_ref::text AS "occurrenceRef",o.ordinal,o.product_ref::text AS "productRef",o.product_version_ref::text AS "productVersionRef",o.quantity,o.unit,
   b.id::text AS "bindingId",b.mode AS kind,b.parent_binding_id::text AS "parentChoiceVersionRef",b.decided_by::text AS "decidedBy",to_char(b.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "decidedAt",b.reason,
   b.receipt_id::text AS "receiptId",r.selected_by::text AS "selectedBy",to_char(r.selected_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "selectedAt",r.reason AS "selectedReason",r.source_snapshot AS snapshot
   FROM m5dev.occurrence o JOIN m5dev.choice_binding b ON b.costing_id=o.costing_id AND b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref
   LEFT JOIN m5dev.choice_receipt r ON r.id=b.receipt_id AND r.costing_id=b.costing_id AND r.occurrence_ref=b.occurrence_ref
   WHERE o.costing_id=${draft.costingId}::uuid AND o.draft_id=${draft.id}::uuid ORDER BY o.ordinal,o.occurrence_ref`;
    return rows;
  }
  private async advisory(
    tx: Tx,
    actor: StaffPrincipal,
    action: CommandAction,
    scopeId: string,
    key: string,
  ) {
    const material =
      'M5-A01:' + actor.id + ':' + action + ':' + scopeId + ':' + key;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${material},0))::text AS lock`;
  }
  private async replay(
    tx: Tx,
    actor: StaffPrincipal,
    action: CommandAction,
    scopeId: string,
    key: string,
    requestDigest: string,
  ): Promise<Ack | null> {
    const [row] = await tx.$queryRaw<
      CommandReceipt[]
    >`SELECT request_digest AS "requestDigest",result_id::text AS id,result_version AS version,result_draft_id::text AS "draftVersionId" FROM m5dev.command_receipt WHERE actor_id=${actor.id}::uuid AND action=${action} AND scope_id=${scopeId}::uuid AND key=${key}::uuid`;
    if (!row) return null;
    if (row.requestDigest !== requestDigest)
      throw new StaffError('IDEMPOTENCY_KEY_REUSED');
    return {
      id: row.id,
      version: row.version,
      draftVersionId: row.draftVersionId,
    };
  }
  private async storeCommand(
    tx: Tx,
    actor: StaffPrincipal,
    action: CommandAction,
    scopeId: string,
    key: string,
    requestDigest: string,
    result: Ack,
    at: string,
  ) {
    await tx.$executeRaw`INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at)
   VALUES(${actor.id}::uuid,${action},${scopeId}::uuid,${key}::uuid,${requestDigest},${result.id}::uuid,${result.version},${result.draftVersionId}::uuid,${at}::timestamptz)`;
  }
  private async successAudit(
    tx: Tx,
    request: StaffRequest,
    actor: StaffPrincipal,
    action: AuditAction,
    result: Ack,
    inquiryId: string,
    plans: PlannedBinding[],
  ) {
    try {
      await createAuditEvent(tx, {
        actorKind: 'STAFF',
        actorUserId: actor.id,
        action,
        entityType: 'Costing',
        entityId: result.id,
        outcome: 'SUCCESS',
        reasonCode:
          action === 'm5.costing.created' ? 'COSTING_CREATED' : 'DRAFT_SAVED',
        requestId: request.requestId,
        changes: {
          inquiryId,
          draftVersionId: result.draftVersionId,
          version: result.version,
          occurrenceCount: plans.length,
          newChoiceCount: plans.filter((x) => x.kind === 'NEW_CHOICE').length,
          rebindCount: plans.filter((x) => x.kind === 'REBIND').length,
          unknownCount: plans.filter((x) => x.kind === 'UNKNOWN').length,
        },
      });
    } catch {
      throw new StaffError('AUDIT_UNAVAILABLE');
    }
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
          await assertM5DevRuntimeTarget(tx, this.instanceReceipt);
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
            await assertM5DevRuntimeTarget(tx, this.instanceReceipt);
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
          await assertM5DevRuntimeTarget(tx, this.instanceReceipt);
        } catch {
          throw new OwnershipDenied();
        }
        return work(tx);
      }, txOptions);
    } catch (error) {
      throw safeError(error);
    }
  }
  private async insertVersion(
    tx: Tx,
    actor: StaffPrincipal,
    rootId: string,
    draftId: string,
    version: number,
    parentDraftId: string | null,
    basis: Basis,
    seller: Seller,
    plans: PlannedBinding[],
    at: string,
  ) {
    const inputDigest = digest({
      format: 'M5_A01_DRAFT_1',
      technicalBasisVersionRef: basis.id,
      technicalBasisDigest: basis.digest,
      sellerFinancialProfileVersionRef: seller.id,
      sellerRef: seller.sellerRef,
      currency: seller.currency,
      occurrences: plans.map((p) => ({
        ...p.occurrence,
        decision: {
          mode: p.kind,
          reason: p.reason,
          receiptId: p.receiptId,
          parentBindingId: p.parentBindingId,
          sourceSnapshot: p.snapshot,
        },
      })),
    });
    await tx.$executeRaw`INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at)
    VALUES(${draftId}::uuid,${rootId}::uuid,${version},${parentDraftId}::uuid,${basis.id}::uuid,${basis.digest},${seller.id}::uuid,${seller.sellerRef}::uuid,${seller.currency},${inputDigest},${actor.id}::uuid,${at}::timestamptz)`;
    for (const plan of plans) {
      const o = plan.occurrence;
      await tx.$executeRaw`INSERT INTO m5dev.occurrence(costing_id,draft_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit)
    VALUES(${rootId}::uuid,${draftId}::uuid,${o.occurrenceRef}::uuid,${o.ordinal},${o.productRef}::uuid,${o.productVersionRef}::uuid,${o.quantity},${o.unit})`;
    }
    for (const plan of plans) {
      if (plan.kind !== 'NEW_CHOICE') continue;
      if (!plan.receiptId || !plan.snapshot) return stale();
      await tx.$executeRaw`INSERT INTO m5dev.choice_receipt(id,costing_id,draft_id,occurrence_ref,offer_ref,offer_revision_ref,source_snapshot,selected_by,selected_at,reason)
    VALUES(${plan.receiptId}::uuid,${rootId}::uuid,${draftId}::uuid,${plan.occurrence.occurrenceRef}::uuid,${plan.snapshot.offerRef}::uuid,${plan.snapshot.offerRevisionRef}::uuid,${canonical(plan.snapshot)}::jsonb,${actor.id}::uuid,${at}::timestamptz,${plan.reason})`;
    }
    for (const plan of plans) {
      await tx.$executeRaw`INSERT INTO m5dev.choice_binding(id,costing_id,draft_id,occurrence_ref,mode,receipt_id,parent_binding_id,decided_by,decided_at,reason)
    VALUES(${plan.bindingId}::uuid,${rootId}::uuid,${draftId}::uuid,${plan.occurrence.occurrenceRef}::uuid,${plan.kind},${plan.receiptId}::uuid,${plan.parentBindingId}::uuid,${actor.id}::uuid,${at}::timestamptz,${plan.reason})`;
    }
  }
  async create(
    request: StaffRequest,
    input: CreateInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request);
    const action = 'CREATE' as const;
    const requestDigest = digest({
      action,
      scopeId: input.inquiryId,
      expectedVersion,
      input,
    });
    return this.mutation(request, actor, 'm5.costing.created', async (tx) => {
      await this.advisory(tx, actor, action, input.inquiryId, key);
      const codes = await this.lockActor(tx, actor, true, false);
      const inquiry = await this.lockedInquiry(
        tx,
        input.inquiryId,
        codes,
        actor,
        true,
      );
      const replay = await this.replay(
        tx,
        actor,
        action,
        input.inquiryId,
        key,
        requestDigest,
      );
      if (replay) {
        await this.finalDecision(tx, actor, inquiry, true, false);
        return replay;
      }
      if (inquiry.version !== expectedVersion) return stale();
      const basis = await lockedBasis(
        tx,
        input.technicalBasisVersionRef,
        inquiry.id,
      );
      const seller = await lockedSeller(
        tx,
        input.sellerFinancialProfileVersionRef,
        input.calculationCurrency,
      );
      const occurrences = await technicalOccurrences(tx, basis.id);
      const { at } = await this.finalDecision(tx, actor, inquiry, true, false);
      const result: Ack = {
        id: randomUUID(),
        version: 1,
        draftVersionId: randomUUID(),
      };
      const plans: PlannedBinding[] = occurrences.map((occurrence) => ({
        occurrence,
        bindingId: randomUUID(),
        kind: 'UNKNOWN',
        reason: 'NOT_SELECTED',
        receiptId: null,
        parentBindingId: null,
        snapshot: null,
      }));
      await tx.$executeRaw`INSERT INTO m5dev.costing_root(id,inquiry_id,version,current_draft_id,created_by,created_at) VALUES(${result.id}::uuid,${inquiry.id}::uuid,1,${result.draftVersionId}::uuid,${actor.id}::uuid,${at}::timestamptz)`;
      await this.insertVersion(
        tx,
        actor,
        result.id,
        result.draftVersionId,
        1,
        null,
        basis,
        seller,
        plans,
        at,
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
      await this.successAudit(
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
    const actor = actorOf(request);
    const action = 'SUCCESSOR' as const;
    const select = input.procurementDecisions.some((d) => d.kind !== 'UNKNOWN');
    const requestDigest = digest({
      action,
      scopeId: id,
      expectedVersion,
      input,
    });
    return this.mutation(
      request,
      actor,
      'm5.costing.draft.saved',
      async (tx) => {
        await this.advisory(tx, actor, action, id, key);
        const codes = await this.lockActor(tx, actor, true, select);
        const { root, inquiry } = await this.lockedWriteRoot(
          tx,
          id,
          codes,
          actor,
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
          await this.finalDecision(tx, actor, inquiry, true, select);
          return replay;
        }
        if (
          root.version !== expectedVersion ||
          root.draftVersionId !== input.parentDraftVersionRef ||
          root.version >= 2147483647
        )
          return stale();
        const parent = await this.draft(tx, root.id, root.draftVersionId);
        const basis = await lockedBasis(
          tx,
          parent.technicalBasisVersionRef,
          inquiry.id,
        );
        const seller = await lockedSeller(
          tx,
          parent.sellerFinancialProfileVersionRef,
          parent.currency,
        );
        requireDraftAuthority(parent, basis, seller);
        const occurrences = await technicalOccurrences(tx, basis.id);
        const needsRebind = input.procurementDecisions.some(
          (d) => d.kind === 'REBIND',
        );
        const oldBindings = needsRebind ? await this.bindings(tx, parent) : [];
        if (
          (needsRebind && oldBindings.length !== occurrences.length) ||
          input.procurementDecisions.length !== occurrences.length
        )
          return invalid();
        const old = new Map(oldBindings.map((b) => [b.occurrenceRef, b]));
        const decisions = new Map(
          input.procurementDecisions.map((d) => [d.occurrenceRef, d]),
        );
        const revisions = new Set<string>();
        for (const occurrence of occurrences) {
          const decision = decisions.get(occurrence.occurrenceRef);
          if (!decision) return invalid();
          if (decision.kind === 'NEW_CHOICE')
            revisions.add(decision.offerRevisionRef);
          if (decision.kind === 'REBIND') {
            const previous = old.get(occurrence.occurrenceRef);
            if (
              !previous ||
              previous.bindingId !== decision.parentChoiceVersionRef ||
              !previous.receiptId ||
              !previous.snapshot
            )
              return stale();
            revisions.add(previous.snapshot.offerRevisionRef);
          }
        }
        const offers = new Map<string, Offer>();
        for (const revisionRef of [...revisions].sort())
          offers.set(revisionRef, await lockedOffer(tx, revisionRef));
        const { at } = await this.finalDecision(
          tx,
          actor,
          inquiry,
          true,
          select,
        );
        const plans: PlannedBinding[] = [];
        for (const occurrence of occurrences) {
          const decision = decisions.get(occurrence.occurrenceRef)!;
          if (decision.kind === 'UNKNOWN') {
            plans.push({
              occurrence,
              bindingId: randomUUID(),
              kind: 'UNKNOWN',
              reason: decision.reason,
              receiptId: null,
              parentBindingId: null,
              snapshot: null,
            });
            continue;
          }
          if (decision.kind === 'NEW_CHOICE') {
            const offer = offers.get(decision.offerRevisionRef);
            if (!offer || offer.offerRef !== decision.offerRef) return stale();
            const snapshot = await sourceSnapshot(
              tx,
              offer,
              occurrence,
              seller,
              requestedConfirmation(decision),
              at,
            );
            plans.push({
              occurrence,
              bindingId: randomUUID(),
              kind: 'NEW_CHOICE',
              reason: decision.reason,
              receiptId: randomUUID(),
              parentBindingId: null,
              snapshot,
            });
            continue;
          }
          const previous = old.get(occurrence.occurrenceRef)!;
          if (!previous.snapshot || !previous.receiptId) return stale();
          const offer = offers.get(previous.snapshot.offerRevisionRef);
          if (!offer) return stale();
          const snapshot = await sourceSnapshot(
            tx,
            offer,
            occurrence,
            seller,
            originalConfirmation(previous.snapshot),
            at,
          );
          if (canonical(snapshot) !== canonical(previous.snapshot))
            return stale();
          plans.push({
            occurrence,
            bindingId: randomUUID(),
            kind: 'REBIND',
            reason: decision.reason,
            receiptId: previous.receiptId,
            parentBindingId: previous.bindingId,
            snapshot: previous.snapshot,
          });
        }
        const result: Ack = {
          id: root.id,
          version: root.version + 1,
          draftVersionId: randomUUID(),
        };
        await this.insertVersion(
          tx,
          actor,
          root.id,
          result.draftVersionId,
          result.version,
          parent.id,
          basis,
          seller,
          plans,
          at,
        );
        const changed =
          await tx.$executeRaw`UPDATE m5dev.costing_root SET version=${result.version},current_draft_id=${result.draftVersionId}::uuid WHERE id=${root.id}::uuid AND version=${root.version} AND current_draft_id=${root.draftVersionId}::uuid`;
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
        await this.successAudit(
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
  async list(
    request: StaffRequest,
    input: { inquiryId: string; limit: number; cursor: string | null },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, false, false);
      const inquiry = await this.lockedInquiry(
        tx,
        input.inquiryId,
        codes,
        actor,
        false,
      );
      if (input.cursor) {
        const [anchor] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id::text id FROM m5dev.costing_root WHERE inquiry_id=${inquiry.id}::uuid AND id=${input.cursor}::uuid`;
        if (!anchor) throw new StaffError('NOT_FOUND');
      }
      await this.finalDecision(tx, actor, inquiry, false, false);
      const rows = await tx.$queryRaw<
        Root[]
      >`SELECT id::text id,inquiry_id::text AS "inquiryId",version,current_draft_id::text AS "draftVersionId"
    FROM m5dev.costing_root WHERE inquiry_id=${inquiry.id}::uuid AND (${input.cursor}::uuid IS NULL OR id>${input.cursor}::uuid) ORDER BY id LIMIT ${input.limit + 1}`;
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
      const codes = await this.lockActor(tx, actor, false, false);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        false,
      );
      await this.finalDecision(tx, actor, inquiry, false, false);
      return root;
    });
  }
  async breakdown(request: StaffRequest, id: string, draftId: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, false, false);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        false,
      );
      const metaDraft = await this.draftMetadata(tx, root.id, draftId);
      const decision = await this.finalDecision(
        tx,
        actor,
        inquiry,
        false,
        false,
      );
      const metadata = {
        id: root.id,
        inquiryId: inquiry.id,
        version: metaDraft.version,
        draftVersionId: metaDraft.id,
        parentDraftVersionRef: metaDraft.parentDraftVersionRef,
      };
      if (!hasSource(decision.codes))
        return {
          ...metadata,
          projection: 'REDUCED' as const,
          occurrences: await this.reducedBindings(tx, root.id, draftId),
        };
      const draft = await this.draft(tx, root.id, draftId);
      const rows = await this.bindings(tx, draft);
      return {
        ...metadata,
        projection: 'FULL' as const,
        technicalBasisVersionRef: draft.technicalBasisVersionRef,
        technicalBasisDigest: draft.technicalBasisDigest,
        sellerFinancialProfileVersionRef:
          draft.sellerFinancialProfileVersionRef,
        sellerRef: draft.sellerRef,
        currency: draft.currency,
        inputDigest: draft.inputDigest,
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
  async candidates(request: StaffRequest, id: string, occurrenceRef: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, false, false);
      requireCodes(codes, sourcePermissions);
      const { root, inquiry } = await this.lockedRoot(
        tx,
        id,
        codes,
        actor,
        false,
      );
      const draft = await this.draft(tx, root.id, root.draftVersionId);
      const basis = await lockedBasis(
        tx,
        draft.technicalBasisVersionRef,
        inquiry.id,
      );
      const seller = await lockedSeller(
        tx,
        draft.sellerFinancialProfileVersionRef,
        draft.currency,
      );
      requireDraftAuthority(draft, basis, seller);
      const occurrences = await technicalOccurrences(tx, basis.id);
      const occurrence = occurrences.find(
        (o) => o.occurrenceRef === occurrenceRef,
      );
      if (!occurrence) throw new StaffError('NOT_FOUND');
      const offers = await lockedCandidates(tx, seller, occurrence);
      const decision = await this.finalDecision(
        tx,
        actor,
        inquiry,
        false,
        false,
      );
      requireCodes(decision.codes, sourcePermissions);
      const found: SourceSnapshot[] = [];
      for (const offer of offers) {
        try {
          found.push(
            await sourceSnapshot(
              tx,
              offer,
              occurrence,
              seller,
              expectedConfirmation(offer),
              decision.at,
            ),
          );
        } catch (error) {
          if (
            !(error instanceof StaffError) ||
            error.code !== 'VERSION_CONFLICT'
          )
            throw error;
        }
      }
      return found;
    });
  }
}
