import type { components } from '@stdu/staff-client/specification-schema';
import {
  array,
  matching,
  bool,
  hash,
  nullable,
  num,
  one,
  ref,
  shape,
  str,
  target,
  uuid,
  type Check,
} from './contract';
type Schema = components['schemas'];
export type Head = Schema['SpecEngineeringHead'];
export type Line = Schema['SpecTechnicalLine'];
export type Diff = Schema['SpecEngineeringCompare'];
export type Discussion = Schema['SpecEngineeringDiscussion'];
export type Action = Schema['SpecEngineeringEvent'];
export type Command = Schema['SpecEngineeringCommand'];
export type Approve = Schema['SpecEngineeringApproval'];
export type Edit = Schema['SpecEngineeringRevise']['changes'][number];
export const changes = one(
  'TECHNICAL_EDIT',
  'MANUAL_IDENTIFICATION',
  'MANUAL_SUBSTITUTION',
  'MARK_UNRESOLVED',
);
export const statuses = one(
  'NONE',
  'DRAFT',
  'IN_REVIEW',
  'RETURNED',
  'APPROVED',
);
const nh = nullable(hash),
  nu = nullable(uuid),
  ns = nullable(str);
const structure = shape<Head>({
  version: num,
  eventHeadDigest: nh,
  revisionId: nu,
  revisionNumber: nullable(num),
  revisionDigest: nh,
  planId: nu,
  currentPlanId: nu,
  status: statuses,
  needsRefresh: bool,
  isHead: bool,
  blockingWarningCodes: array(str),
  unresolvedCount: num,
  blockingDiscussionCount: num,
  approval: nullable(
    shape<NonNullable<Head['approval']>>({
      actorId: uuid,
      at: str,
      revisionDigest: hash,
    }),
  ),
  capabilities: shape<Head['capabilities']>({ review: bool, approve: bool }),
  authoredBy: nu,
  authoredAt: ns,
  reason: ns,
});
export const head: Check<Head> = (x): x is Head =>
  structure(x) &&
  (x.status === 'NONE'
    ? x.version === 0 &&
      x.revisionId === null &&
      x.revisionDigest === null &&
      x.approval === null
    : !!x.revisionId &&
      x.revisionNumber !== null &&
      x.revisionNumber > 0 &&
      !!x.revisionDigest &&
      !!x.planId &&
      !!x.authoredBy &&
      !!x.authoredAt &&
      (x.status === 'APPROVED'
        ? x.approval?.revisionDigest === x.revisionDigest
        : x.approval === null));
export const line = shape<Line>({
  row: ref,
  originGroupId: nh,
  resolution: one(
    'UNRESOLVED',
    'EXACT_STAGE_PROPOSAL',
    'MANUAL_IDENTIFICATION',
    'MANUAL_SUBSTITUTION',
  ),
  catalog: nullable(target),
  quantityDecimal: ns,
  unitLiteral: ns,
  technicalNote: ns,
  unresolved: array(str),
  lastManualChange: nullable(
    shape<NonNullable<Line['lastManualChange']>>({
      kind: changes,
      actorId: uuid,
      atMs: num,
      manualRef: str,
      reason: str,
      priorCatalog: nullable(target),
    }),
  ),
});
const lineField = one(
  'row',
  'originGroupId',
  'resolution',
  'catalog',
  'quantityDecimal',
  'unitLiteral',
  'technicalNote',
  'unresolved',
  'lastManualChange',
);
export const diff = matching(
  shape<Diff>({
    ordinal: num,
    before: line,
    after: line,
    changedFields: array(lineField),
  }),
  (d) =>
    d.ordinal === d.before.row.ordinal &&
    d.ordinal === d.after.row.ordinal &&
    d.changedFields.length > 0 &&
    new Set(d.changedFields).size === d.changedFields.length,
);
export const kinds = one('QUESTION', 'COMMENT', 'CHECK_ITEM', 'REMARK');
export const discussion = shape<Discussion>({
  discussionId: uuid,
  revisionDigest: hash,
  row: nullable(ref),
  kind: kinds,
  blocking: bool,
  text: str,
  authorId: uuid,
  at: str,
  sequence: num,
  responses: array(
    shape<Discussion['responses'][number]>({
      actorId: uuid,
      at: str,
      text: str,
      revisionDigest: hash,
    }),
  ),
  resolution: nullable(
    shape<NonNullable<Discussion['resolution']>>({
      actorId: uuid,
      at: str,
      reason: str,
      revisionDigest: hash,
    }),
  ),
});
export const action = shape<Action>({
  sequence: num,
  action: one(
    'CREATE',
    'REVISE',
    'SUBMIT',
    'RETURN',
    'APPROVE',
    'ADD_DISCUSSION',
    'RESPOND',
    'RESOLVE_DISCUSSION',
  ),
  actorId: uuid,
  at: str,
  revisionId: uuid,
  revisionDigest: hash,
  reason: ns,
});
export const stateNames: Record<Head['status'], string> = {
  NONE: 'Редакции ещё нет',
  DRAFT: 'Черновик',
  IN_REVIEW: 'На проверке',
  RETURNED: 'Возвращена на доработку',
  APPROVED: 'Утверждена',
};
export function mayApprove(h: Head, linesAvailable: boolean) {
  return (
    h.isHead &&
    !h.needsRefresh &&
    h.capabilities.approve &&
    h.status === 'IN_REVIEW' &&
    !!h.planId &&
    h.currentPlanId === h.planId &&
    !!h.revisionDigest &&
    linesAvailable &&
    !h.blockingWarningCodes.length &&
    h.unresolvedCount === 0 &&
    h.blockingDiscussionCount === 0
  );
}

/** Bind the mutation receipt to the reviewed event/edition, not just a JSON shape. */
export function engineeringReceipt(
  previous: Head,
  kind: Command['kind'] | 'APPROVE',
  planId: string,
  actorId: string,
): Check<Head> {
  return matching(head, (next) => {
    if (
      !next.isHead ||
      next.version !== previous.version + 1 ||
      next.planId !== planId
    )
      return false;
    if (kind === 'CREATE' || kind === 'REVISE')
      return (
        next.status === 'DRAFT' &&
        next.approval === null &&
        next.revisionId !== previous.revisionId &&
        next.revisionNumber === (previous.revisionNumber ?? 0) + 1 &&
        next.authoredBy === actorId
      );
    if (
      next.revisionId !== previous.revisionId ||
      next.revisionDigest !== previous.revisionDigest
    )
      return false;
    if (kind === 'APPROVE')
      return next.status === 'APPROVED' && next.approval?.actorId === actorId;
    if (kind === 'RETURN') return next.status === 'RETURNED';
    if (kind === 'SUBMIT') return next.status === 'IN_REVIEW';
    return next.status === previous.status;
  });
}
