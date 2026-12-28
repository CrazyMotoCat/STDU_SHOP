import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { AuditService, createAuditEvent } from '../audit/audit.service.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import {
  changed,
  checkCreate,
  expectPointer,
  input,
  nextVersion,
  publishable,
  state,
  type Save,
  type Publish,
  type Withdraw,
  type Create,
  type Payload,
} from './domain.js';
import { operations, parseQuery } from './route-spec.js';
import { invalid, outgoing } from './shapes.js';
import {
  authorize,
  lockActor,
  page,
  receipt,
  revision,
  visibleProducts,
  type Tx,
} from './store.js';
import { pageId, staffOf } from './read.service.js';
export type Mutation =
  | 'createContentPage'
  | 'saveContentDraft'
  | 'publishContentPage'
  | 'withdrawContentPage';
async function payloadSize(tx: Tx, p: Payload) {
  const [row] = await tx.$queryRaw<
    { bytes: number }[]
  >`SELECT octet_length((${JSON.stringify(p)}::jsonb)::text) AS bytes`;
  if (!row || row.bytes > 65536) invalid();
}
async function addRevision(
  tx: Tx,
  id: string,
  rev: string,
  no: number,
  author: string,
  cmd: { sourceReference: string | null; payload: Payload },
) {
  await tx.$executeRaw`INSERT INTO content_revision(id,page_id,revision_no,schema_version,payload,sort_order,source_reference,author_staff_user_id,created_at)
 VALUES (${rev}::uuid,${id}::uuid,${no},1,${JSON.stringify(cmd.payload)}::jsonb,${cmd.payload.sortOrder},${cmd.sourceReference},${author}::uuid,clock_timestamp())`;
}
@Injectable()
export class ContentWrites {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}
  async command(op: Mutation, r: StaffRequest, rawId?: string) {
    const a = staffOf(r),
      spec = operations[op];
    let knownId: string | null = null;
    try {
      parseQuery(op, r.originalUrl);
      const id = op === 'createContentPage' ? randomUUID() : pageId(rawId!);
      const cmd =
        op === 'createContentPage'
          ? checkCreate(r.body)
          : input<Save | Publish | Withdraw>(spec.body!, r.body);
      return await this.db.$transaction(
        async (tx) => {
          await lockActor(tx, a);
          await authorize(tx, a, spec.permissions);
          let no: number, revisionId: string, reason: string;
          let delta: Record<string, unknown>;
          if ('payload' in cmd) await payloadSize(tx, cmd.payload);
          if (op === 'createContentPage') {
            const c = cmd as Create;
            revisionId = randomUUID();
            no = 1;
            reason = 'DRAFT_CREATED';
            const affected =
              await tx.$executeRaw`INSERT INTO content_page(id,kind,slug,version,latest_revision_id,current_draft_revision_id,
       published_revision_id,published_sort_order,created_at,updated_at)
       VALUES (${id}::uuid,${c.payload.kind},${c.slug},1,${revisionId}::uuid,${revisionId}::uuid,NULL,NULL,clock_timestamp(),clock_timestamp())
       ON CONFLICT(slug) DO NOTHING`;
            await authorize(tx, a, spec.permissions);
            if (affected !== 1) throw new StaffError('SLUG_CONFLICT');
            await addRevision(tx, id, revisionId, no, a.id, c);
            delta = { changedFields: changed(null, c) };
          } else {
            const c = cmd as Save | Publish | Withdraw;
            const p = await page(tx, id, true);
            await authorize(tx, a, spec.permissions);
            knownId = id;
            if (c.expectedVersion !== p.version)
              throw new StaffError('VERSION_CONFLICT');
            let v: number;
            const previousState = state(
              p.currentDraftRevisionId,
              p.publishedRevisionId,
              p.everPublished,
            );
            delta = { expectedVersion: c.expectedVersion, previousState };
            let affected: number;
            if (op === 'saveContentDraft') {
              const s = c as Save;
              if (s.payload.kind !== p.kind) invalid();
              v = nextVersion(p.version);
              const last = await revision(tx, p, p.latestRevisionId);
              no = nextVersion(last.revisionNo);
              revisionId = randomUUID();
              reason = 'DRAFT_SAVED';
              delta.changedFields = changed(last, s);
              await authorize(tx, a, spec.permissions);
              await addRevision(tx, id, revisionId, no, a.id, s);
              affected =
                await tx.$executeRaw`UPDATE content_page SET current_draft_revision_id=${revisionId}::uuid,latest_revision_id=${revisionId}::uuid,
       version=${v},updated_at=clock_timestamp() WHERE id=${id}::uuid AND version=${p.version}`;
            } else if (op === 'publishContentPage') {
              const s = c as Publish;
              expectPointer(p.currentDraftRevisionId, s.draftRevisionId);
              v = nextVersion(p.version);
              const draft = await revision(tx, p, p.currentDraftRevisionId!);
              revisionId = draft.id;
              no = draft.revisionNo;
              reason = 'OWNER_APPROVED';
              const visible = await visibleProducts(tx, draft.payload, true);
              await authorize(tx, a, spec.permissions);
              publishable(draft.payload, draft.sourceReference, visible, s);
              await tx.$executeRaw`INSERT INTO content_publication_decision (id,page_id,revision_id,version,action,actor_staff_user_id,decided_at,request_id,
       owner_approval_reference,engineering_approval_reference,confirmed_facts_and_rights,withdraw_reason)
       VALUES (${randomUUID()}::uuid,${id}::uuid,${revisionId}::uuid,${v},'PUBLISH',${a.id}::uuid,clock_timestamp(),${r.requestId}::uuid,
       ${s.ownerApprovalReference},${s.engineeringApprovalReference},true,NULL)`;
              affected =
                await tx.$executeRaw`UPDATE content_page SET published_revision_id=${revisionId}::uuid,published_sort_order=${draft.sortOrder},
       current_draft_revision_id=NULL,version=${v},updated_at=clock_timestamp() WHERE id=${id}::uuid AND version=${p.version}`;
            } else {
              const s = c as Withdraw;
              expectPointer(p.publishedRevisionId, s.publishedRevisionId);
              v = nextVersion(p.version);
              revisionId = p.publishedRevisionId!;
              no = (await revision(tx, p, p.latestRevisionId)).revisionNo;
              reason = s.reason;
              await authorize(tx, a, spec.permissions);
              await tx.$executeRaw`INSERT INTO content_publication_decision (id,page_id,revision_id,version,action,actor_staff_user_id,decided_at,request_id,
       owner_approval_reference,engineering_approval_reference,confirmed_facts_and_rights,withdraw_reason)
       VALUES (${randomUUID()}::uuid,${id}::uuid,${revisionId}::uuid,${v},'WITHDRAW',${a.id}::uuid,clock_timestamp(),${r.requestId}::uuid,
       NULL,NULL,NULL,${s.reason})`;
              affected =
                await tx.$executeRaw`UPDATE content_page SET published_revision_id=NULL,published_sort_order=NULL,current_draft_revision_id=NULL,
       version=${v},updated_at=clock_timestamp() WHERE id=${id}::uuid AND version=${p.version}`;
            }
            if (affected !== 1) throw new StaffError('VERSION_CONFLICT');
          }
          const p = await page(tx, id);
          const result = outgoing('PageReceiptResponse', {
            data: receipt(p, no),
            meta: { requestId: r.requestId },
          });
          try {
            await createAuditEvent(tx, {
              action: spec.audit,
              actorKind: 'STAFF',
              actorUserId: a.id,
              entityType: 'ContentPage',
              entityId: id,
              outcome: 'SUCCESS',
              reasonCode: reason,
              requestId: r.requestId,
              changes: {
                ...delta,
                revisionId,
                version: p.version,
                state: result.data.state,
              },
            });
            // Includes potentially blocking deferred pointer/decision/audit checks; cannot run after the authorization decision.
            await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
          } catch {
            throw new StaffError('AUDIT_UNAVAILABLE');
          }
          await authorize(tx, a, spec.permissions);
          return result;
        },
        { isolationLevel: 'ReadCommitted', timeout: 30000 },
      );
    } catch (e) {
      const err =
        e instanceof StaffError ? e : new StaffError('DEPENDENCY_UNAVAILABLE');
      await this.audit.writeDenied({
        action: spec.audit,
        actorKind: 'STAFF',
        actorUserId: a.id,
        entityType: knownId === null ? null : 'ContentPage',
        entityId: knownId,
        outcome: err.getStatus() >= 500 ? 'FAILURE' : 'DENIED',
        reasonCode: err.code,
        requestId: r.requestId,
      });
      throw err;
    }
  }
}
