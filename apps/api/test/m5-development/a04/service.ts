/** Native 07 private quote-only lifecycle. All earlier costing history is
 * read-only; approved snapshots are not publication or actual readiness. */
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
import { A04_DEV_RECEIPT } from './profile.js';
import {
  assertA04RuntimeTarget,
  type A04Receipt,
} from './install/ownership.js';
import {
  canonical,
  digest,
  sourcePermissions,
  quoteRead,
  quoteHistory,
  quoteWrite,
  quoteApprove,
  type CreateInput,
  type SuccessorInput,
  type NewRevisionInput,
  type ApprovalInput,
  type QuoteIntent,
} from './dto.js';
import {
  nativeClock,
  assertStoredTextBudget,
  assertPersistedPairBudget,
  lockCosting,
  lockAuthority,
  selectionFromDraft,
  samePinnedAuthority,
  materializeDraft,
  displayRefs,
  evaluateDraft,
  evaluateApproval,
  checkedProjection,
  equal,
  stale,
  invalidState,
} from './fixture-authority.js';
import {
  A04_QUOTE_ALGORITHM,
  type A04QuoteDraftInput,
  type A04QuoteApprovalInput,
  type A04QuoteProjection,
} from './quote-projection.js';
import { assertCandidateResponseBudget } from '../a02/c/fixture-authority.js';

type Tx = Prisma.TransactionClient;
type Mode = 'READ' | 'HISTORY' | 'WRITE' | 'APPROVE';
type Action = 'CREATE' | 'SUCCESSOR' | 'NEW_REVISION' | 'APPROVE';
type ScopeKind = 'INQUIRY' | 'QUOTE';
type Status = 'DRAFT' | 'APPROVED_PRIVATE';
type Inquiry = {
  id: string;
  version: number;
  status: string;
  managerId: string | null;
  engineerId: string | null;
};
export type QuoteAck = {
  id: string;
  version: number;
  draftVersionId: string;
  status: Status;
  revisionId: string | null;
};
type Root = {
  id: string;
  inquiryId: string;
  version: number;
  draftVersionId: string;
  latestApprovedRevisionId: string | null;
};
type RootMeta = Root & { currentDraftNo: number; status: Status };
type DraftHead = {
  id: string;
  no: number;
  costingId: string;
  predecessorRevisionId: string | null;
  inquiryVersion: number;
  createdBy: string;
  approvedRevisionId: string | null;
};
type StoredDraft = DraftHead & {
  input: A04QuoteDraftInput;
  draftDigest: string;
  projection: A04QuoteProjection;
  projectionDigest: string;
};
const actions = {
  CREATE: { audit: 'm5.quote.created', reason: 'QUOTE_DRAFT_CREATED' },
  SUCCESSOR: { audit: 'm5.quote.draft.saved', reason: 'QUOTE_DRAFT_SAVED' },
  NEW_REVISION: {
    audit: 'm5.quote.revision.draft.created',
    reason: 'QUOTE_REVISION_DRAFT_CREATED',
  },
  APPROVE: { audit: 'm5.quote.approved', reason: 'QUOTE_PRIVATE_APPROVED' },
} as const;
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
const permission = (m: Mode) =>
  m === 'READ'
    ? quoteRead
    : m === 'HISTORY'
      ? quoteHistory
      : m === 'WRITE'
        ? quoteWrite
        : quoteApprove;
const writes = (m: Mode) => m === 'WRITE' || m === 'APPROVE';
const rootColumns = Prisma.sql`q.id::text id,q.inquiry_id::text AS "inquiryId",q.version,q.current_draft_id::text AS "draftVersionId",q.latest_approved_revision_id::text AS "latestApprovedRevisionId"`;
const publicColumns = Prisma.sql`${rootColumns},d.no AS "currentDraftNo",CASE WHEN v.id IS NULL THEN 'DRAFT' ELSE 'APPROVED_PRIVATE' END AS status`;
const inquiryColumns = Prisma.sql`id::text id,version,status,assigned_manager_user_id::text AS "managerId",assigned_engineer_user_id::text AS "engineerId"`;
function actorOf(request: StaffRequest) {
  if (!request.staff) throw new StaffError('AUTH_REQUIRED');
  return request.staff;
}
function requireCodes(codes: string[], mode: Mode) {
  const required = writes(mode)
    ? [permission(mode), 'pricing.costings.read', ...sourcePermissions]
    : [permission(mode)];
  if (
    !required.every((c) => codes.includes(c)) ||
    (!codes.includes('inquiries.read_all') &&
      !codes.includes('inquiries.read_assigned'))
  )
    throw new StaffError('FORBIDDEN');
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
  if (writes(mode) && i.managerId !== actor.id)
    throw new StaffError('FORBIDDEN');
}
function versionConflict(): never {
  throw new StaffError('VERSION_CONFLICT');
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
    const sqlState = String(
      e.meta?.code ?? e.meta?.driverAdapterError?.cause?.originalCode,
    );
    if (e.code === 'P2010' && sqlState === '22023')
      return new StaffError('INVALID_STATE_TRANSITION');
    if (
      e.code === 'P2034' ||
      (e.code === 'P2010' && ['40001', '40P01', '55P03'].includes(sqlState))
    )
      return new StaffError('VERSION_CONFLICT');
  }
  return new StaffError('DEPENDENCY_UNAVAILABLE');
}
function ack(
  root: Root,
  draftVersionId: string,
  version: number,
  revisionId: string | null,
): QuoteAck {
  return {
    id: root.id,
    version,
    draftVersionId,
    status: revisionId ? 'APPROVED_PRIVATE' : 'DRAFT',
    revisionId,
  };
}
@Injectable()
export class A04QuoteService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(A04_DEV_RECEIPT) private readonly receipt: A04Receipt,
  ) {}
  private async read<T>(work: (tx: Tx) => Promise<T>) {
    try {
      return await this.db.$transaction(async (tx) => {
        try {
          await assertA04RuntimeTarget(tx, this.receipt);
        } catch {
          throw new OwnershipDenied();
        }
        return work(tx);
      }, txOptions);
    } catch (e) {
      throw safeError(e);
    }
  }
  private async mutation<T>(
    request: StaffRequest,
    actor: StaffPrincipal,
    action: Action,
    work: (tx: Tx) => Promise<T>,
  ) {
    try {
      return await this.db.$transaction(async (tx) => {
        try {
          await assertA04RuntimeTarget(tx, this.receipt);
        } catch {
          throw new OwnershipDenied();
        }
        return work(tx);
      }, txOptions);
    } catch (e) {
      const mapped = safeError(e);
      if (!(e instanceof OwnershipDenied) && denyCodes.has(mapped.code)) {
        try {
          await this.db.$transaction(async (tx) => {
            await assertA04RuntimeTarget(tx, this.receipt);
            await createAuditEvent(tx, {
              actorKind: 'STAFF',
              actorUserId: actor.id,
              action: actions[action].audit,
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
  // The advisory namespace exactly matches the UNIQUE receipt tuple. Action
  // belongs to the digest, not the lock key: cross-action reuse is serialized.
  private async advisory(
    tx: Tx,
    actor: StaffPrincipal,
    kind: ScopeKind,
    id: string,
    key: string,
  ) {
    const material = 'M5-Q:' + actor.id + ':' + kind + ':' + id + ':' + key;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${material},0))::text AS lock`;
  }
  private async assertActor(tx: Tx, actor: StaffPrincipal, mode: Mode) {
    const codes = await assertCurrentActor(
      tx,
      actor,
      permission(mode),
      false,
      true,
    );
    requireCodes(codes, mode);
    return codes;
  }
  private async lockActor(
    tx: Tx,
    actor: StaffPrincipal,
    mode: Mode,
    engineerId: string | null = null,
  ) {
    await lockStaffUserRows(tx, [
      actor.id,
      ...(engineerId ? [engineerId] : []),
    ]);
    const roles = await tx.$queryRaw<
      { id: string }[]
    >`SELECT role_id::text id FROM user_role WHERE staff_user_id=${actor.id}::uuid ORDER BY role_id`;
    await lockRoleRows(
      tx,
      roles.map((r) => r.id),
    );
    await lockStaffSessionRows(tx, [], [actor.sessionId]);
    return this.assertActor(tx, actor, mode);
  }
  private async inquiry(
    tx: Tx,
    id: string,
    codes: string[],
    actor: StaffPrincipal,
    mode: Mode,
    lock = false,
  ) {
    const [i] = await tx.$queryRaw<Inquiry[]>(
      Prisma.sql`SELECT ${inquiryColumns} FROM inquiry WHERE id=${id}::uuid ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`,
    );
    if (!i) throw new StaffError('NOT_FOUND');
    requireScope(codes, actor, i, mode);
    return i;
  }
  private async anchor(tx: Tx, id: string) {
    const [r] = await tx.$queryRaw<
      { inquiryId: string }[]
    >`SELECT inquiry_id::text AS "inquiryId" FROM m5dev.q_package WHERE id=${id}::uuid`;
    if (!r) throw new StaffError('NOT_FOUND');
    return r.inquiryId;
  }
  private async head(tx: Tx, id: string, inquiryId: string, lock = false) {
    const [root] = await tx.$queryRaw<Root[]>(
      Prisma.sql`SELECT ${rootColumns} FROM m5dev.q_package q WHERE q.id=${id}::uuid AND q.inquiry_id=${inquiryId}::uuid ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`,
    );
    if (!root) throw new StaffError('NOT_FOUND');
    return root;
  }
  private async draftHead(tx: Tx, root: Root) {
    const [d] = await tx.$queryRaw<
      DraftHead[]
    >`SELECT d.id::text id,d.no,d.costing_id::text AS "costingId",d.predecessor_revision_id::text AS "predecessorRevisionId",d.inquiry_version AS "inquiryVersion",d.created_by::text AS "createdBy",v.id::text AS "approvedRevisionId" FROM m5dev.q_draft_version d LEFT JOIN m5dev.q_revision v ON v.package_id=d.package_id AND v.draft_id=d.id WHERE d.package_id=${root.id}::uuid AND d.inquiry_id=${root.inquiryId}::uuid AND d.id=${root.draftVersionId}::uuid`;
    if (!d) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return d;
  }
  private async storedDraft(
    tx: Tx,
    root: Root,
    d: DraftHead,
  ): Promise<StoredDraft> {
    // Before loading the full private immutable input, the caller has already
    // checked current scoped write authority and locked exact cost/quote roots.
    const [size] = await tx.$queryRaw<
      { bytes: bigint }[]
    >`SELECT octet_length(input_snapshot::text)::bigint+octet_length(projection_snapshot::text)::bigint AS bytes FROM m5dev.q_draft_version WHERE package_id=${root.id}::uuid AND id=${d.id}::uuid`;
    if (!size) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    assertStoredTextBudget(size.bytes, true);
    const [snap] = await tx.$queryRaw<
      {
        input: A04QuoteDraftInput;
        draftDigest: string;
        projection: A04QuoteProjection;
        projectionDigest: string;
      }[]
    >`SELECT input_snapshot AS input,draft_digest AS "draftDigest",projection_snapshot AS projection,projection_digest AS "projectionDigest" FROM m5dev.q_draft_version WHERE package_id=${root.id}::uuid AND id=${d.id}::uuid`;
    if (!snap) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    assertCandidateResponseBudget(snap);
    return { ...d, ...snap };
  }
  private async actorClock(
    tx: Tx,
    actor: StaffPrincipal,
    i: Inquiry,
    mode: Mode,
  ) {
    const codes = await this.assertActor(tx, actor, mode);
    requireScope(codes, actor, i, mode);
    const [t] = await tx.$queryRaw<
      { at: string; live: boolean }[]
    >`WITH decision AS MATERIALIZED(SELECT clock_timestamp() now) SELECT m5dev.utc_text(decision.now) AS at,(s.revoked_at IS NULL AND s.auth_version=${actor.authVersion} AND s.absolute_expires_at>decision.now AND s.last_seen_at+make_interval(secs=>s.idle_timeout_seconds)>decision.now) AS live FROM staff_session s CROSS JOIN decision WHERE s.id=${actor.sessionId}::uuid AND s.staff_user_id=${actor.id}::uuid`;
    if (!t?.live) throw new StaffError('AUTH_REQUIRED');
    return t.at;
  }
  private checkFirst(
    i: Inquiry,
    engineerId: string | null,
    actor: StaffPrincipal,
  ) {
    if (i.status !== 'TRIAGE')
      return invalidState('inquiryId', 'INVALID_STATE_TRANSITION');
    if (
      !i.engineerId ||
      i.engineerId === actor.id ||
      i.engineerId !== engineerId
    )
      return invalidState(
        'technicalWitnessVersionRef',
        'TECHNICAL_BASIS_UNAVAILABLE',
      );
    return i.engineerId;
  }
  private async engineer(tx: Tx, id: string) {
    const [e] = await tx.$queryRaw<
      { eligible: boolean }[]
    >`SELECT (state='ACTIVE' AND NOT password_change_required) AS eligible FROM staff_user WHERE id=${id}::uuid`;
    if (!e?.eligible)
      return invalidState(
        'technicalWitnessVersionRef',
        'TECHNICAL_BASIS_UNAVAILABLE',
      );
  }
  private async lockMutation(
    tx: Tx,
    actor: StaffPrincipal,
    mode: Mode,
    kind: ScopeKind,
    scopeId: string,
    key: string,
  ) {
    await this.advisory(tx, actor, kind, scopeId, key);
    // Preliminary authorization reads only scope/assignment identity. Actual
    // actor+engineer rows are then locked together in sorted native order.
    const preliminary = await this.assertActor(tx, actor, mode);
    const inquiryId =
      kind === 'INQUIRY' ? scopeId : await this.anchor(tx, scopeId);
    const before = await this.inquiry(tx, inquiryId, preliminary, actor, mode);
    const codes = await this.lockActor(tx, actor, mode, before.engineerId);
    const inquiry = await this.inquiry(tx, inquiryId, codes, actor, mode, true);
    return { inquiry, engineerId: before.engineerId };
  }
  private async replay(
    tx: Tx,
    actor: StaffPrincipal,
    kind: ScopeKind,
    scopeId: string,
    key: string,
    requestDigest: string,
  ) {
    const [r] = await tx.$queryRaw<
      (QuoteAck & { requestDigest: string })[]
    >`SELECT request_digest AS "requestDigest",result_package_id::text id,result_version AS version,result_draft_id::text AS "draftVersionId",result_status AS status,result_revision_id::text AS "revisionId" FROM m5dev.q_command_receipt WHERE actor_id=${actor.id}::uuid AND scope_kind=${kind} AND scope_id=${scopeId}::uuid AND key=${key}::uuid`;
    if (!r) return null;
    if (r.requestDigest !== requestDigest)
      throw new StaffError('IDEMPOTENCY_KEY_REUSED');
    return {
      id: r.id,
      version: r.version,
      draftVersionId: r.draftVersionId,
      status: r.status,
      revisionId: r.revisionId,
    };
  }
  private async receiptAudit(
    tx: Tx,
    request: StaffRequest,
    actor: StaffPrincipal,
    action: Action,
    scopeKind: ScopeKind,
    scopeId: string,
    key: string,
    requestDigest: string,
    result: QuoteAck,
    inquiryId: string,
    at: string,
    partCount: number,
    sectionCount: number,
    predecessorRevisionId?: string,
  ) {
    await tx.$executeRaw`INSERT INTO m5dev.q_command_receipt(actor_id,scope_kind,scope_id,key,action,request_digest,result_package_id,result_version,result_draft_id,result_revision_id,result_status,created_at) VALUES(${actor.id}::uuid,${scopeKind},${scopeId}::uuid,${key}::uuid,${action},${requestDigest},${result.id}::uuid,${result.version},${result.draftVersionId}::uuid,${result.revisionId}::uuid,${result.status},${at}::timestamptz)`;
    try {
      await createAuditEvent(tx, {
        actorKind: 'STAFF',
        actorUserId: actor.id,
        action: actions[action].audit,
        entityType: 'QuotePackage',
        entityId: result.id,
        outcome: 'SUCCESS',
        reasonCode: actions[action].reason,
        requestId: request.requestId,
        changes: {
          inquiryId,
          draftVersionId: result.draftVersionId,
          version: result.version,
          partCount,
          sectionCount,
          ...(predecessorRevisionId ? { predecessorRevisionId } : {}),
          ...(result.revisionId ? { revisionId: result.revisionId } : {}),
        },
      });
    } catch {
      throw new StaffError('AUDIT_UNAVAILABLE');
    }
  }
  private async insertDraft(
    tx: Tx,
    root: Root,
    i: Inquiry,
    version: number,
    d: A04QuoteDraftInput,
    r: ReturnType<typeof evaluateDraft>,
  ) {
    // Native exact insert validates input, independently reconstructs the safe
    // projection, generates immutable child parts/map, and checks prior sources.
    const c = d.context;
    await assertPersistedPairBudget(tx, d, r.projection);
    await tx.$executeRaw`INSERT INTO m5dev.q_draft_version(id,package_id,inquiry_id,no,parent_draft_id,predecessor_revision_id,root_generation,costing_id,costing_draft_id,calculation_id,assessment_id,costing_generation,inquiry_version,technical_witness_id,seller_quote_profile_id,terms_version_id,display_version_id,created_by,created_at,expires_at,algorithm_version,input_snapshot,draft_digest,projection_snapshot,projection_digest) VALUES(${d.quoteDraftRef}::uuid,${root.id}::uuid,${i.id}::uuid,${d.quoteDraftNo},${d.parentDraftRef}::uuid,${d.predecessorRevisionRef}::uuid,${version},${c.costingRef}::uuid,${c.draftVersionRef}::uuid,${c.calculationVersionRef}::uuid,${c.assessmentVersionRef}::uuid,${c.costingGeneration},${i.version},${d.technicalWitness.witnessVersionRef}::uuid,${d.sellerProfile.versionRef}::uuid,${d.termsWitness.versionRef}::uuid,${d.displayWitness.versionRef}::uuid,${d.intent.managerRef}::uuid,${d.intent.capturedAt}::timestamptz,${d.intent.expiresAt}::timestamptz,${A04_QUOTE_ALGORITHM},${canonical(d)}::jsonb,${r.draftDigest},${canonical(r.projection)}::jsonb,${r.projectionDigest})`;
  }
  private async draftAuthority(
    tx: Tx,
    actor: StaffPrincipal,
    i: Inquiry,
    engineerId: string,
    input: QuoteIntent,
    root: Root,
    no: number,
    parentId: string | null,
    predecessorId: string | null,
    newId: string,
  ) {
    // First pass acquires all native P/C/L/M and Q row locks. Final native
    // session/time sample follows those waits, then both authorities are
    // revalidated at the exact same server UTC6 decision instant.
    const initial = await lockAuthority(
      tx,
      i.id,
      input,
      actor.id,
      engineerId,
      await nativeClock(tx),
    );
    const at = await this.actorClock(tx, actor, i, 'WRITE');
    await this.engineer(tx, engineerId);
    const final = await lockAuthority(
      tx,
      i.id,
      input,
      actor.id,
      engineerId,
      at,
    );
    if (!equal(initial, final)) return stale();
    const draft = materializeDraft(input, final, {
      packageRef: root.id,
      quoteDraftRef: newId,
      quoteDraftNo: no,
      parentDraftRef: parentId,
      predecessorRevisionRef: predecessorId,
      managerRef: actor.id,
      capturedAt: at,
    });
    const result = evaluateDraft(draft);
    return { draft, result, at };
  }
  async create(
    request: StaffRequest,
    input: CreateInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'CREATE',
      scopeKind = 'INQUIRY',
      scopeId = input.inquiryId;
    const rd = digest({ action, scopeKind, scopeId, expectedVersion, input });
    return this.mutation(request, actor, action, async (tx) => {
      const l = await this.lockMutation(
          tx,
          actor,
          'WRITE',
          scopeKind,
          scopeId,
          key,
        ),
        i = l.inquiry;
      const prior = await this.replay(tx, actor, scopeKind, scopeId, key, rd);
      if (prior) {
        await this.actorClock(tx, actor, i, 'WRITE');
        return prior;
      }
      if (i.version !== expectedVersion) return versionConflict();
      const engineerId = this.checkFirst(i, l.engineerId, actor);
      await this.engineer(tx, engineerId);
      await lockCosting(tx, i.id, input.costingId);
      const id = randomUUID(),
        draftId = randomUUID();
      const root = {
        id,
        inquiryId: i.id,
        version: 1,
        draftVersionId: draftId,
        latestApprovedRevisionId: null,
      };
      const { draft, result, at } = await this.draftAuthority(
        tx,
        actor,
        i,
        engineerId,
        input,
        root,
        1,
        null,
        null,
        draftId,
      );
      await tx.$executeRaw`INSERT INTO m5dev.q_package(id,inquiry_id,version,current_draft_id,latest_approved_revision_id,created_by,created_at) VALUES(${id}::uuid,${i.id}::uuid,1,${draftId}::uuid,NULL,${actor.id}::uuid,${at}::timestamptz)`;
      await this.insertDraft(tx, root, i, 1, draft, result);
      const out = ack(root, draftId, 1, null);
      await this.receiptAudit(
        tx,
        request,
        actor,
        action,
        scopeKind,
        scopeId,
        key,
        rd,
        out,
        i.id,
        at,
        result.projection.parts.length,
        result.projection.sections.length,
      );
      return out;
    });
  }
  async successor(
    request: StaffRequest,
    id: string,
    input: SuccessorInput,
    expectedVersion: number,
    key: string,
  ) {
    return this.advanceDraft(
      request,
      id,
      input,
      expectedVersion,
      key,
      'SUCCESSOR',
    );
  }
  async newRevision(
    request: StaffRequest,
    id: string,
    input: NewRevisionInput,
    expectedVersion: number,
    key: string,
  ) {
    return this.advanceDraft(
      request,
      id,
      input,
      expectedVersion,
      key,
      'NEW_REVISION',
    );
  }
  private async advanceDraft(
    request: StaffRequest,
    id: string,
    input: SuccessorInput | NewRevisionInput,
    expectedVersion: number,
    key: string,
    action: 'SUCCESSOR' | 'NEW_REVISION',
  ) {
    const actor = actorOf(request),
      scopeKind = 'QUOTE',
      scopeId = id;
    const rd = digest({ action, scopeKind, scopeId, expectedVersion, input });
    return this.mutation(request, actor, action, async (tx) => {
      const l = await this.lockMutation(tx, actor, 'WRITE', scopeKind, id, key),
        i = l.inquiry;
      const before = await this.head(tx, id, i.id);
      const prior = await this.replay(tx, actor, scopeKind, id, key, rd);
      if (prior) {
        await this.actorClock(tx, actor, i, 'WRITE');
        return prior;
      }
      if (
        before.version !== expectedVersion ||
        before.draftVersionId !== input.parentDraftVersionRef ||
        before.version >= 2147483647
      )
        return versionConflict();
      const engineerId = this.checkFirst(i, l.engineerId, actor);
      await this.engineer(tx, engineerId);
      // All mutations lock the chosen cost root before the quote root.
      await lockCosting(tx, i.id, input.costingId);
      const root = await this.head(tx, id, i.id, true);
      if (!equal(root, before)) return versionConflict();
      const parent = await this.draftHead(tx, root);
      if (parent.no >= 2147483647) return versionConflict();
      let predecessorId = parent.predecessorRevisionId;
      if (action === 'NEW_REVISION') {
        if (
          !('predecessorRevisionRef' in input) ||
          !parent.approvedRevisionId ||
          parent.approvedRevisionId !== input.predecessorRevisionRef ||
          root.latestApprovedRevisionId !== input.predecessorRevisionRef
        )
          return invalidState(
            'predecessorRevisionRef',
            'INVALID_STATE_TRANSITION',
          );
        predecessorId = input.predecessorRevisionRef;
      } else if (parent.approvedRevisionId)
        return invalidState(
          'parentDraftVersionRef',
          'INVALID_STATE_TRANSITION',
        );
      if (predecessorId !== root.latestApprovedRevisionId)
        return versionConflict();
      const draftId = randomUUID(),
        version = root.version + 1;
      const { draft, result, at } = await this.draftAuthority(
        tx,
        actor,
        i,
        engineerId,
        input,
        root,
        parent.no + 1,
        parent.id,
        predecessorId,
        draftId,
      );
      await this.insertDraft(tx, root, i, version, draft, result);
      const changed =
        await tx.$executeRaw`UPDATE m5dev.q_package SET version=${version},current_draft_id=${draftId}::uuid WHERE id=${id}::uuid AND inquiry_id=${i.id}::uuid AND version=${root.version} AND current_draft_id=${parent.id}::uuid AND latest_approved_revision_id IS NOT DISTINCT FROM ${root.latestApprovedRevisionId}::uuid`;
      if (changed !== 1) return versionConflict();
      const out = ack(root, draftId, version, null);
      await this.receiptAudit(
        tx,
        request,
        actor,
        action,
        scopeKind,
        id,
        key,
        rd,
        out,
        i.id,
        at,
        result.projection.parts.length,
        result.projection.sections.length,
        action === 'NEW_REVISION' ? (predecessorId ?? undefined) : undefined,
      );
      return out;
    });
  }
  async approve(
    request: StaffRequest,
    id: string,
    input: ApprovalInput,
    expectedVersion: number,
    key: string,
  ) {
    const actor = actorOf(request),
      action = 'APPROVE',
      scopeKind = 'QUOTE',
      scopeId = id;
    const rd = digest({ action, scopeKind, scopeId, expectedVersion, input });
    return this.mutation(request, actor, action, async (tx) => {
      const l = await this.lockMutation(
          tx,
          actor,
          'APPROVE',
          scopeKind,
          id,
          key,
        ),
        i = l.inquiry;
      const before = await this.head(tx, id, i.id);
      const prior = await this.replay(tx, actor, scopeKind, id, key, rd);
      if (prior) {
        await this.actorClock(tx, actor, i, 'APPROVE');
        return prior;
      }
      if (
        before.version !== expectedVersion ||
        before.draftVersionId !== input.draftVersionRef
      )
        return versionConflict();
      const head = await this.draftHead(tx, before);
      if (head.approvedRevisionId) {
        // Exact current already approved draft under a new key: historical
        // read-only response, no new command/receipt/audit or authority. The
        // inquiry lock serializes all other quote commands in this scope.
        if (before.latestApprovedRevisionId !== head.approvedRevisionId)
          throw new StaffError('DEPENDENCY_UNAVAILABLE');
        await this.actorClock(tx, actor, i, 'APPROVE');
        return ack(before, head.id, before.version, head.approvedRevisionId);
      }
      if (before.version >= 2147483647 || i.version !== head.inquiryVersion)
        return versionConflict();
      const engineerId = this.checkFirst(i, l.engineerId, actor);
      await this.engineer(tx, engineerId);
      if (head.createdBy !== actor.id)
        return invalidState('draftVersionRef', 'INVALID_STATE_TRANSITION');
      await lockCosting(tx, i.id, head.costingId);
      const root = await this.head(tx, id, i.id, true);
      if (!equal(root, before)) return versionConflict();
      const d = await this.storedDraft(tx, root, head);
      if (d.predecessorRevisionId !== root.latestApprovedRevisionId)
        return versionConflict();
      const previous = evaluateDraft(d.input);
      if (
        previous.draftDigest !== d.draftDigest ||
        previous.projectionDigest !== d.projectionDigest ||
        !equal(previous.projection, d.projection)
      )
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      const sel = selectionFromDraft(d.input);
      const initial = await lockAuthority(
        tx,
        i.id,
        sel,
        actor.id,
        engineerId,
        await nativeClock(tx),
      );
      samePinnedAuthority(d.input, initial);
      const at = await this.actorClock(tx, actor, i, 'APPROVE');
      await this.engineer(tx, engineerId);
      const current = await lockAuthority(
        tx,
        i.id,
        sel,
        actor.id,
        engineerId,
        at,
      );
      samePinnedAuthority(d.input, current);
      const [last] = root.latestApprovedRevisionId
        ? await tx.$queryRaw<
            { no: number }[]
          >`SELECT revision_no AS no FROM m5dev.q_revision WHERE package_id=${id}::uuid AND id=${root.latestApprovedRevisionId}::uuid`
        : [{ no: 0 }];
      if (!last || last.no >= 2147483647) return versionConflict();
      const revisionId = randomUUID(),
        revisionNo = last.no + 1,
        version = root.version + 1;
      const approval: A04QuoteApprovalInput = {
        kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
        draft: d.input,
        expectedDraftDigest: d.draftDigest,
        approvalRef: revisionId,
        revisionNo,
        approvedBy: actor.id,
        approvedAt: at,
        currentContext: current.context,
        displayRefs: displayRefs(d.input),
      };
      const result = evaluateApproval(approval);
      const { draft: _immutableDraft, ...approvalIntent } = approval;
      void _immutableDraft;
      await assertPersistedPairBudget(tx, approvalIntent, result.projection);
      await tx.$executeRaw`INSERT INTO m5dev.q_revision(id,package_id,inquiry_id,draft_id,revision_no,predecessor_revision_id,root_generation,approved_by,approved_at,algorithm_version,draft_digest,approval_intent_snapshot,projection_snapshot,projection_digest,approval_digest) VALUES(${revisionId}::uuid,${id}::uuid,${i.id}::uuid,${d.id}::uuid,${revisionNo},${d.predecessorRevisionId}::uuid,${version},${actor.id}::uuid,${at}::timestamptz,${A04_QUOTE_ALGORITHM},${d.draftDigest},${canonical(approvalIntent)}::jsonb,${canonical(result.projection)}::jsonb,${result.projectionDigest},${result.approvalDigest})`;
      const changed =
        await tx.$executeRaw`UPDATE m5dev.q_package SET version=${version},latest_approved_revision_id=${revisionId}::uuid WHERE id=${id}::uuid AND inquiry_id=${i.id}::uuid AND version=${root.version} AND current_draft_id=${d.id}::uuid AND latest_approved_revision_id IS NOT DISTINCT FROM ${root.latestApprovedRevisionId}::uuid`;
      if (changed !== 1) return versionConflict();
      const out = ack(root, d.id, version, revisionId);
      await this.receiptAudit(
        tx,
        request,
        actor,
        action,
        scopeKind,
        id,
        key,
        rd,
        out,
        i.id,
        at,
        result.projection.parts.length,
        result.projection.sections.length,
      );
      return out;
    });
  }
  async list(
    request: StaffRequest,
    input: { inquiryId: string; limit: number; cursor: string | null },
  ) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        i = await this.inquiry(tx, input.inquiryId, codes, actor, 'READ', true);
      if (input.cursor) {
        const [cursor] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id::text id FROM m5dev.q_package WHERE inquiry_id=${i.id}::uuid AND id=${input.cursor}::uuid`;
        if (!cursor) throw new StaffError('NOT_FOUND');
      }
      await this.actorClock(tx, actor, i, 'READ');
      const rows = await tx.$queryRaw<RootMeta[]>(
        Prisma.sql`SELECT ${publicColumns} FROM m5dev.q_package q JOIN m5dev.q_draft_version d ON d.package_id=q.id AND d.id=q.current_draft_id LEFT JOIN m5dev.q_revision v ON v.package_id=q.id AND v.draft_id=d.id WHERE q.inquiry_id=${i.id}::uuid ${input.cursor ? Prisma.sql`AND q.id>${input.cursor}::uuid` : Prisma.empty} ORDER BY q.id LIMIT ${input.limit + 1}`,
      );
      const data = rows.slice(0, input.limit);
      return {
        data,
        nextCursor:
          rows.length > input.limit ? (data.at(-1)?.id ?? null) : null,
      };
    });
  }
  async detail(request: StaffRequest, id: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'READ'),
        i = await this.inquiry(
          tx,
          await this.anchor(tx, id),
          codes,
          actor,
          'READ',
          true,
        );
      const root = await this.head(tx, id, i.id);
      await this.actorClock(tx, actor, i, 'READ');
      // Physically select the current safe projection only. Never fetch any
      // private calculation, draft input, source or technical snapshot.
      const [r] = await tx.$queryRaw<
        (RootMeta & {
          projection: A04QuoteProjection;
          projectionDigest: string;
          projectionRevisionNo: number | null;
        })[]
      >(
        Prisma.sql`SELECT ${publicColumns},CASE WHEN v.id IS NULL THEN d.projection_snapshot ELSE v.projection_snapshot END AS projection,CASE WHEN v.id IS NULL THEN d.projection_digest ELSE v.projection_digest END AS "projectionDigest",v.revision_no AS "projectionRevisionNo" FROM m5dev.q_package q JOIN m5dev.q_draft_version d ON d.package_id=q.id AND d.id=q.current_draft_id LEFT JOIN m5dev.q_revision v ON v.package_id=q.id AND v.draft_id=d.id WHERE q.id=${id}::uuid AND q.inquiry_id=${i.id}::uuid`,
      );
      if (!r || r.version !== root.version)
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      const { projection, projectionDigest, projectionRevisionNo, ...meta } = r;
      const checked = checkedProjection(
        projection,
        projectionDigest,
        projectionRevisionNo,
      );
      if (
        (meta.status === 'APPROVED_PRIVATE') !==
        (projectionRevisionNo !== null)
      )
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      const safe = { ...meta, projection: checked };
      assertCandidateResponseBudget(safe);
      return safe;
    });
  }
  async revision(request: StaffRequest, id: string, revisionId: string) {
    const actor = actorOf(request);
    return this.read(async (tx) => {
      const codes = await this.lockActor(tx, actor, 'HISTORY'),
        i = await this.inquiry(
          tx,
          await this.anchor(tx, id),
          codes,
          actor,
          'HISTORY',
          true,
        );
      await this.head(tx, id, i.id);
      await this.actorClock(tx, actor, i, 'HISTORY');
      const [r] = await tx.$queryRaw<
        {
          id: string;
          inquiryId: string;
          revisionId: string;
          revisionNo: number;
          predecessorRevisionId: string | null;
          projection: A04QuoteProjection;
          projectionDigest: string;
        }[]
      >`SELECT package_id::text id,inquiry_id::text AS "inquiryId",id::text AS "revisionId",revision_no AS "revisionNo",predecessor_revision_id::text AS "predecessorRevisionId",projection_snapshot AS projection,projection_digest AS "projectionDigest" FROM m5dev.q_revision WHERE package_id=${id}::uuid AND inquiry_id=${i.id}::uuid AND id=${revisionId}::uuid`;
      if (!r) throw new StaffError('NOT_FOUND');
      const { projection, projectionDigest, ...meta } = r;
      const safe = {
        ...meta,
        projection: checkedProjection(
          projection,
          projectionDigest,
          meta.revisionNo,
        ),
      };
      assertCandidateResponseBudget(safe);
      return safe;
    });
  }
}
