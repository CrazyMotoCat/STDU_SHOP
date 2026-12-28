import {
  canonicalDigest,
  immutableCopy,
  SpecificationMatchFailure,
  type RowRef,
} from './specification-match-types.js';
import type { DuplicatePlan } from './specification-grouping.js';
import type { LineChange, TechnicalLine } from './engineering-line-types.js';
import {
  applyTechnicalChanges,
  initializeTechnicalLines,
} from './engineering-technical-lines.js';

// Synthetic-only immutable engineering lifecycle reference. No endpoint,
// real permission, signature, approval, production workflow or DB state.
export const ENGINEERING_VERSION =
  'R1-013-synthetic-engineering-revisions-draft.1';
export const MAX_ENGINEERING_EVENTS = 128;
export const MAX_ENGINEERING_REVISIONS = 32;
const MAX_DISCUSSIONS = 128;
const MAX_TEXT = 2048;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export type FixtureAssignment = Readonly<{
  inquiryId: string;
  managerId: string;
  responsibleEngineerId: string;
  assignmentVersion: number;
}>;
export type EngineeringCommandKind =
  | 'CREATE'
  | 'SUBMIT'
  | 'RETURN'
  | 'REVISE'
  | 'APPROVE'
  | 'ADD_DISCUSSION'
  | 'RESPOND'
  | 'RESOLVE_DISCUSSION'
  | 'REASSIGN_ENGINEER';
export type FixtureAuthority = Readonly<{
  actorId: string;
  role: 'ENGINEER' | 'MANAGER';
  scope: 'ASSIGNED' | 'ALL';
  inquiryId: string;
  managerId: string;
  responsibleEngineerId: string;
  assignmentVersion: number;
  sourcePlanDigest: string;
  commandId: string;
  manualRef: string;
  purpose: EngineeringCommandKind;
  expectedHeadDigest: string | null;
  expectedRevisionDigest: string | null;
  active: boolean;
  sessionCurrent: boolean;
  roleConfirmed: boolean;
  scopeConfirmed: boolean;
  purposeConfirmed: boolean;
  revoked: boolean;
  verifiedAtMs: number;
  expiresAtMs: number;
  evidenceRef: string;
}>;
type Envelope = Readonly<{
  commandId: string;
  atMs: number;
  expectedHeadDigest: string | null;
  expectedRevisionDigest: string | null;
  expectedAssignmentVersion: number;
  manualIntent: boolean;
  manualRef: string;
  authority: FixtureAuthority;
}>;
export type CreateEngineering = Envelope &
  Readonly<{ kind: 'CREATE'; reason: string }>;
export type RevisionAction = Envelope &
  Readonly<{ kind: 'SUBMIT' | 'RETURN' | 'APPROVE'; reason: string }>;
export type ReviseEngineering = Envelope &
  Readonly<{ kind: 'REVISE'; reason: string; changes: readonly LineChange[] }>;
export type AddDiscussion = Envelope &
  Readonly<{
    kind: 'ADD_DISCUSSION';
    discussionId: string;
    discussionKind: 'COMMENT' | 'QUESTION' | 'REMARK' | 'CHECK_ITEM';
    blocking: boolean;
    row: RowRef | null;
    text: string;
  }>;
export type RespondDiscussion = Envelope &
  Readonly<{ kind: 'RESPOND'; discussionId: string; text: string }>;
export type ResolveDiscussion = Envelope &
  Readonly<{
    kind: 'RESOLVE_DISCUSSION';
    discussionId: string;
    reason: string;
  }>;
export type EligibleEngineerFixture = Readonly<{
  engineerId: string;
  inquiryId: string;
  assignmentVersion: number;
  commandId: string;
  expectedHeadDigest: string;
  expectedRevisionDigest: string;
  active: boolean;
  engineerEligible: boolean;
  readAssignedEligible: boolean;
  current: boolean;
  revoked: boolean;
  verifiedAtMs: number;
  expiresAtMs: number;
  evidenceRef: string;
}>;
export type ReassignEngineer = Envelope &
  Readonly<{
    kind: 'REASSIGN_ENGINEER';
    reason: string;
    engineerId: string;
    targetEvidence: EligibleEngineerFixture;
  }>;
export type EngineeringCommand =
  | CreateEngineering
  | RevisionAction
  | ReviseEngineering
  | AddDiscussion
  | RespondDiscussion
  | ResolveDiscussion
  | ReassignEngineer;
export type EngineeringNextCommand = Exclude<
  EngineeringCommand,
  CreateEngineering
>;
export type FixtureRetryContext = Readonly<{
  atMs: number;
  authority: FixtureAuthority;
}>;

export type RevisionSnapshot = Readonly<{
  revisionId: string;
  number: number;
  predecessorDigest: string | null;
  inquiryId: string;
  authoredAssignmentVersion: number;
  sourcePlanDigest: string;
  authoredBy: string;
  authoredAtMs: number;
  reason: string;
  lines: readonly TechnicalLine[];
  digest: string;
}>;
type ReviewAction = Readonly<{
  commandId: string;
  revisionDigest: string;
  actorId: string;
  atMs: number;
  manualRef: string;
  assignmentVersion: number;
  reason: string;
}>;
export type RevisionReview = Readonly<{
  snapshot: RevisionSnapshot;
  status: 'DRAFT' | 'IN_REVIEW' | 'RETURNED' | 'APPROVED';
  submission: ReviewAction | null;
  returned: ReviewAction | null;
  approval: ReviewAction | null;
}>;
type DiscussionResponse = Readonly<{
  commandId: string;
  revisionDigest: string;
  actorId: string;
  atMs: number;
  text: string;
}>;
export type Discussion = Readonly<{
  discussionId: string;
  revisionDigest: string;
  row: RowRef | null;
  kind: AddDiscussion['discussionKind'];
  blocking: boolean;
  text: string;
  authorId: string;
  atMs: number;
  responses: readonly DiscussionResponse[];
  resolution: ReviewAction | null;
}>;
export type EngineeringProjection = Readonly<{
  assignment: FixtureAssignment;
  revisions: readonly RevisionReview[];
  currentRevisionDigest: string;
  discussions: readonly Discussion[];
  blockingSourceWarnings: readonly string[];
}>;
export type EngineeringEvent = Readonly<{
  sequence: number;
  previousDigest: string | null;
  command: EngineeringCommand;
  resultingRevisionDigest: string;
  resultingAssignmentVersion: number;
  projectionDigest: string;
  digest: string;
}>;
export type EngineeringHistory = Readonly<{
  version: typeof ENGINEERING_VERSION;
  initialAssignment: FixtureAssignment;
  sourcePlan: DuplicatePlan;
  sourcePlanDigest: string;
  events: readonly EngineeringEvent[];
  projection: EngineeringProjection;
  headDigest: string;
}>;

type SourceContext = ReturnType<typeof initializeTechnicalLines>;
type CommandState = Readonly<{
  assignment: FixtureAssignment;
  headDigest: string | null;
  revisionDigest: string | null;
  lastAtMs: number | null;
}>;
function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SpecificationMatchFailure(code);
}
const same = (left: unknown, right: unknown) =>
  canonicalDigest(left) === canonicalDigest(right);
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
const digest = (value: unknown): value is string =>
  typeof value === 'string' && DIGEST.test(value);
const ref = (value: unknown): value is string =>
  typeof value === 'string' && REF.test(value);
const time = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_TEXT &&
    value.trim().length > 0 &&
    !Array.from(value).some((char) => {
      const n = char.charCodeAt(0);
      return (n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127;
    })
  );
}
function shape(value: unknown, fields: readonly string[], code: string): void {
  check(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    code,
  );
  const keys = Object.keys(value);
  check(
    keys.length === fields.length && fields.every((key) => keys.includes(key)),
    code,
  );
}
function validateAssignment(assignment: FixtureAssignment): void {
  shape(
    assignment,
    ['inquiryId', 'managerId', 'responsibleEngineerId', 'assignmentVersion'],
    'INVALID_ASSIGNMENT_FIXTURE',
  );
  check(
    uuid(assignment.inquiryId) &&
      uuid(assignment.managerId) &&
      uuid(assignment.responsibleEngineerId) &&
      Number.isSafeInteger(assignment.assignmentVersion) &&
      assignment.assignmentVersion >= 1 &&
      assignment.assignmentVersion <= 1_000_000,
    'INVALID_ASSIGNMENT_FIXTURE',
  );
}
const envelopeFields = [
  'kind',
  'commandId',
  'atMs',
  'expectedHeadDigest',
  'expectedRevisionDigest',
  'expectedAssignmentVersion',
  'manualIntent',
  'manualRef',
  'authority',
] as const;
function validateCommandShape(command: EngineeringCommand): void {
  canonicalDigest(command); // bounded JSON data shapes, no getters/cycles
  check(
    command !== null && typeof command === 'object',
    'INVALID_ENGINEERING_COMMAND',
  );
  let fields: readonly string[];
  switch (command.kind) {
    case 'CREATE':
    case 'SUBMIT':
    case 'RETURN':
    case 'APPROVE':
      fields = ['reason'];
      break;
    case 'REVISE':
      fields = ['reason', 'changes'];
      break;
    case 'ADD_DISCUSSION':
      fields = ['discussionId', 'discussionKind', 'blocking', 'row', 'text'];
      break;
    case 'RESPOND':
      fields = ['discussionId', 'text'];
      break;
    case 'RESOLVE_DISCUSSION':
      fields = ['discussionId', 'reason'];
      break;
    case 'REASSIGN_ENGINEER':
      fields = ['reason', 'engineerId', 'targetEvidence'];
      break;
    default:
      throw new SpecificationMatchFailure('INVALID_ENGINEERING_COMMAND');
  }
  shape(command, [...envelopeFields, ...fields], 'INVALID_ENGINEERING_COMMAND');
  check(
    uuid(command.commandId) &&
      time(command.atMs) &&
      (command.expectedHeadDigest === null ||
        digest(command.expectedHeadDigest)) &&
      (command.expectedRevisionDigest === null ||
        digest(command.expectedRevisionDigest)) &&
      Number.isSafeInteger(command.expectedAssignmentVersion),
    'INVALID_ENGINEERING_COMMAND',
  );
  check(
    command.manualIntent === true && ref(command.manualRef),
    'MANUAL_INTENT_REQUIRED',
  );
  if ('reason' in command)
    check(text(command.reason), 'MANUAL_REASON_REQUIRED');
  if ('text' in command) check(text(command.text), 'INVALID_DISCUSSION_TEXT');
  if ('discussionId' in command)
    check(uuid(command.discussionId), 'INVALID_DISCUSSION_ID');
  if (command.kind === 'ADD_DISCUSSION')
    check(
      ['COMMENT', 'QUESTION', 'REMARK', 'CHECK_ITEM'].includes(
        command.discussionKind,
      ) &&
        typeof command.blocking === 'boolean' &&
        !(command.discussionKind === 'COMMENT' && command.blocking),
      'INVALID_DISCUSSION_KIND',
    );
  if (command.kind === 'REVISE')
    check(
      Array.isArray(command.changes) && command.changes.length <= 128,
      'INVALID_REVISION_CHANGES',
    );
  if (command.kind === 'REASSIGN_ENGINEER')
    check(uuid(command.engineerId), 'INVALID_ENGINEER_ID');
}
function validateAuthority(
  command: EngineeringCommand,
  state: CommandState,
  planDigest: string,
): void {
  check(
    command.expectedHeadDigest === state.headDigest &&
      command.expectedRevisionDigest === state.revisionDigest &&
      command.expectedAssignmentVersion === state.assignment.assignmentVersion,
    'STALE_ENGINEERING_STATE',
  );
  check(
    state.lastAtMs === null || command.atMs > state.lastAtMs,
    'NON_MONOTONIC_ENGINEERING_TIME',
  );
  const authority = command.authority;
  shape(
    authority,
    [
      'actorId',
      'role',
      'scope',
      'inquiryId',
      'managerId',
      'responsibleEngineerId',
      'assignmentVersion',
      'sourcePlanDigest',
      'commandId',
      'manualRef',
      'purpose',
      'expectedHeadDigest',
      'expectedRevisionDigest',
      'active',
      'sessionCurrent',
      'roleConfirmed',
      'scopeConfirmed',
      'purposeConfirmed',
      'revoked',
      'verifiedAtMs',
      'expiresAtMs',
      'evidenceRef',
    ],
    'INVALID_FIXTURE_AUTHORITY',
  );
  check(
    uuid(authority.actorId) &&
      ['ENGINEER', 'MANAGER'].includes(authority.role) &&
      ['ASSIGNED', 'ALL'].includes(authority.scope) &&
      authority.inquiryId === state.assignment.inquiryId &&
      authority.managerId === state.assignment.managerId &&
      authority.responsibleEngineerId ===
        state.assignment.responsibleEngineerId &&
      authority.assignmentVersion === state.assignment.assignmentVersion &&
      authority.sourcePlanDigest === planDigest &&
      authority.commandId === command.commandId &&
      authority.manualRef === command.manualRef &&
      authority.purpose === command.kind &&
      authority.expectedHeadDigest === state.headDigest &&
      authority.expectedRevisionDigest === state.revisionDigest &&
      authority.active === true &&
      authority.sessionCurrent === true &&
      authority.roleConfirmed === true &&
      authority.scopeConfirmed === true &&
      authority.purposeConfirmed === true &&
      authority.revoked === false &&
      time(authority.verifiedAtMs) &&
      time(authority.expiresAtMs) &&
      authority.verifiedAtMs <= command.atMs &&
      command.atMs < authority.expiresAtMs &&
      ref(authority.evidenceRef),
    'FIXTURE_AUTHORITY_DENIED',
  );
  const responsible =
    authority.role === 'ENGINEER' &&
    authority.actorId === state.assignment.responsibleEngineerId;
  const manager =
    authority.role === 'MANAGER' &&
    authority.actorId === state.assignment.managerId;
  if (authority.scope === 'ASSIGNED')
    check(responsible || manager, 'FIXTURE_SCOPE_DENIED');
  if (['CREATE', 'SUBMIT', 'REVISE'].includes(command.kind))
    check(authority.role === 'ENGINEER', 'ENGINEER_REQUIRED');
  if (['RETURN', 'APPROVE', 'RESOLVE_DISCUSSION'].includes(command.kind))
    check(responsible, 'RESPONSIBLE_ENGINEER_REQUIRED');
  if (command.kind === 'REASSIGN_ENGINEER')
    check(manager, 'ASSIGNED_MANAGER_REQUIRED');
}
function validateTarget(
  command: ReassignEngineer,
  current: FixtureAssignment,
): void {
  const target = command.targetEvidence;
  shape(
    target,
    [
      'engineerId',
      'inquiryId',
      'assignmentVersion',
      'commandId',
      'expectedHeadDigest',
      'expectedRevisionDigest',
      'active',
      'engineerEligible',
      'readAssignedEligible',
      'current',
      'revoked',
      'verifiedAtMs',
      'expiresAtMs',
      'evidenceRef',
    ],
    'INVALID_ENGINEER_EVIDENCE',
  );
  check(
    command.engineerId !== current.responsibleEngineerId,
    'ASSIGNMENT_NO_CHANGE',
  );
  check(
    target.engineerId === command.engineerId &&
      target.inquiryId === current.inquiryId &&
      target.assignmentVersion === current.assignmentVersion &&
      target.commandId === command.commandId &&
      target.expectedHeadDigest === command.expectedHeadDigest &&
      target.expectedRevisionDigest === command.expectedRevisionDigest &&
      target.active === true &&
      target.engineerEligible === true &&
      target.readAssignedEligible === true &&
      target.current === true &&
      target.revoked === false &&
      time(target.verifiedAtMs) &&
      time(target.expiresAtMs) &&
      target.verifiedAtMs <= command.atMs &&
      command.atMs < target.expiresAtMs &&
      ref(target.evidenceRef),
    'ENGINEER_TARGET_DENIED',
  );
  check(current.assignmentVersion < 1_000_000, 'ASSIGNMENT_LIMIT');
}
function snapshot(
  command: CreateEngineering | ReviseEngineering,
  planDigest: string,
  lines: readonly TechnicalLine[],
  number: number,
  predecessorDigest: string | null,
  assignment: FixtureAssignment,
): RevisionSnapshot {
  const body = {
    revisionId: command.commandId,
    number,
    predecessorDigest,
    inquiryId: assignment.inquiryId,
    authoredAssignmentVersion: assignment.assignmentVersion,
    sourcePlanDigest: planDigest,
    authoredBy: command.authority.actorId,
    authoredAtMs: command.atMs,
    reason: command.reason,
    lines,
  };
  return { ...body, digest: canonicalDigest(body) };
}
const draft = (revision: RevisionSnapshot): RevisionReview => ({
  snapshot: revision,
  status: 'DRAFT',
  submission: null,
  returned: null,
  approval: null,
});
function action(
  command: RevisionAction | ResolveDiscussion,
  revisionDigest: string,
  assignmentVersion: number,
): ReviewAction {
  return {
    commandId: command.commandId,
    revisionDigest,
    actorId: command.authority.actorId,
    atMs: command.atMs,
    manualRef: command.manualRef,
    assignmentVersion,
    reason: command.reason,
  };
}
function eventRecord(
  command: EngineeringCommand,
  previousDigest: string | null,
  sequence: number,
  projection: EngineeringProjection,
): EngineeringEvent {
  const body = {
    sequence,
    previousDigest,
    command,
    resultingRevisionDigest: projection.currentRevisionDigest,
    resultingAssignmentVersion: projection.assignment.assignmentVersion,
    projectionDigest: canonicalDigest(projection),
  };
  return { ...body, digest: canonicalDigest(body) };
}
function createProjection(
  assignment: FixtureAssignment,
  source: SourceContext,
  planDigest: string,
  command: CreateEngineering,
): EngineeringProjection {
  validateCommandShape(command);
  check(command.kind === 'CREATE', 'GENESIS_REQUIRED');
  validateAuthority(
    command,
    { assignment, headDigest: null, revisionDigest: null, lastAtMs: null },
    planDigest,
  );
  const initial = snapshot(
    command,
    planDigest,
    source.lines,
    1,
    null,
    assignment,
  );
  return {
    assignment,
    revisions: [draft(initial)],
    currentRevisionDigest: initial.digest,
    discussions: [],
    blockingSourceWarnings: source.blockingSourceWarnings,
  };
}
function currentReview(projection: EngineeringProjection): RevisionReview {
  const current = projection.revisions.at(-1);
  check(
    current !== undefined &&
      current.snapshot.digest === projection.currentRevisionDigest,
    'INVALID_CURRENT_REVISION',
  );
  return current;
}
function updateCurrent(
  projection: EngineeringProjection,
  review: RevisionReview,
): EngineeringProjection {
  return {
    ...projection,
    revisions: [...projection.revisions.slice(0, -1), review],
  };
}
function updateDiscussion(
  projection: EngineeringProjection,
  index: number,
  next: Discussion,
): EngineeringProjection {
  return {
    ...projection,
    discussions: projection.discussions.map((item, i) =>
      i === index ? next : item,
    ),
  };
}
function step(
  projection: EngineeringProjection,
  source: SourceContext,
  command: EngineeringNextCommand,
  planDigest: string,
  previous: EngineeringEvent,
): EngineeringProjection {
  validateCommandShape(command);
  validateAuthority(
    command,
    {
      assignment: projection.assignment,
      headDigest: previous.digest,
      revisionDigest: projection.currentRevisionDigest,
      lastAtMs: previous.command.atMs,
    },
    planDigest,
  );
  const current = currentReview(projection);
  switch (command.kind) {
    case 'SUBMIT':
      check(current.status === 'DRAFT', 'REVISION_NOT_DRAFT');
      return updateCurrent(projection, {
        ...current,
        status: 'IN_REVIEW',
        submission: action(
          command,
          current.snapshot.digest,
          projection.assignment.assignmentVersion,
        ),
      });
    case 'RETURN':
      check(current.status === 'IN_REVIEW', 'REVISION_NOT_IN_REVIEW');
      return updateCurrent(projection, {
        ...current,
        status: 'RETURNED',
        returned: action(
          command,
          current.snapshot.digest,
          projection.assignment.assignmentVersion,
        ),
      });
    case 'APPROVE':
      check(
        current.status === 'IN_REVIEW' && current.submission !== null,
        'REVISION_NOT_IN_REVIEW',
      );
      check(
        !projection.blockingSourceWarnings.length &&
          current.snapshot.lines.length > 0,
        'SOURCE_TECHNICAL_REVIEW_BLOCKED',
      );
      check(
        current.snapshot.lines.every(
          (line) =>
            line.catalog !== null &&
            line.quantityDecimal !== null &&
            line.unitLiteral !== null &&
            !line.unresolved.length,
        ),
        'UNRESOLVED_TECHNICAL_LINES',
      );
      check(
        !projection.discussions.some(
          (discussion) => discussion.blocking && discussion.resolution === null,
        ),
        'UNRESOLVED_TECHNICAL_DISCUSSION',
      );
      return updateCurrent(projection, {
        ...current,
        status: 'APPROVED',
        approval: action(
          command,
          current.snapshot.digest,
          projection.assignment.assignmentVersion,
        ),
      });
    case 'REVISE': {
      check(current.status !== 'IN_REVIEW', 'RETURN_BEFORE_TECHNICAL_CHANGE');
      check(
        projection.revisions.length < MAX_ENGINEERING_REVISIONS,
        'REVISION_LIMIT',
      );
      check(
        command.changes.length > 0 ||
          current.status === 'RETURNED' ||
          current.status === 'APPROVED',
        'REVISION_NO_CHANGE',
      );
      const lines = command.changes.length
        ? applyTechnicalChanges(
            current.snapshot.lines,
            command.changes,
            source.matching,
            {
              actorId: command.authority.actorId,
              responsibleEngineerId:
                projection.assignment.responsibleEngineerId,
              atMs: command.atMs,
            },
          )
        : current.snapshot.lines;
      const next = snapshot(
        command,
        planDigest,
        lines,
        current.snapshot.number + 1,
        current.snapshot.digest,
        projection.assignment,
      );
      // Old snapshot/review/approval and all discussions remain present and
      // unchanged. The new revision starts DRAFT without inherited approval.
      return {
        ...projection,
        revisions: [...projection.revisions, draft(next)],
        currentRevisionDigest: next.digest,
      };
    }
    case 'ADD_DISCUSSION': {
      check(
        projection.discussions.length < MAX_DISCUSSIONS &&
          !projection.discussions.some(
            (item) => item.discussionId === command.discussionId,
          ),
        'DISCUSSION_CONFLICT_OR_LIMIT',
      );
      check(
        !command.blocking || current.status !== 'APPROVED',
        'REVISE_BEFORE_BLOCKING_REMARK',
      );
      if (command.row !== null)
        check(
          source.matching.rows.some((row) => same(row.ref, command.row)),
          'DISCUSSION_SOURCE_ROW_MISMATCH',
        );
      const discussion: Discussion = {
        discussionId: command.discussionId,
        revisionDigest: current.snapshot.digest,
        row: command.row,
        kind: command.discussionKind,
        blocking: command.blocking,
        text: command.text,
        authorId: command.authority.actorId,
        atMs: command.atMs,
        responses: [],
        resolution: null,
      };
      return {
        ...projection,
        discussions: [...projection.discussions, discussion],
      };
    }
    case 'RESPOND':
    case 'RESOLVE_DISCUSSION': {
      const index = projection.discussions.findIndex(
        (item) => item.discussionId === command.discussionId,
      );
      const item = projection.discussions[index];
      check(
        item !== undefined &&
          item.kind !== 'COMMENT' &&
          item.resolution === null,
        'DISCUSSION_NOT_OPEN',
      );
      if (command.kind === 'RESPOND')
        return updateDiscussion(projection, index, {
          ...item,
          responses: [
            ...item.responses,
            {
              commandId: command.commandId,
              revisionDigest: current.snapshot.digest,
              actorId: command.authority.actorId,
              atMs: command.atMs,
              text: command.text,
            },
          ],
        });
      check(item.responses.length > 0, 'DISCUSSION_RESPONSE_REQUIRED');
      return updateDiscussion(projection, index, {
        ...item,
        resolution: action(
          command,
          current.snapshot.digest,
          projection.assignment.assignmentVersion,
        ),
      });
    }
    case 'REASSIGN_ENGINEER':
      validateTarget(command, projection.assignment);
      return {
        ...projection,
        assignment: {
          ...projection.assignment,
          responsibleEngineerId: command.engineerId,
          assignmentVersion: projection.assignment.assignmentVersion + 1,
        },
      };
  }
}

// Rebuild the entire bounded fixture from its untouched M4.3 projection and
// exact event commands; the caller's claimed revisions/reviews/approvals are
// never trusted independently of replay. Digests are integrity checks only,
// not signatures or real authorization evidence.
function replay(history: EngineeringHistory): {
  source: SourceContext;
  rebuilt: EngineeringHistory;
} {
  canonicalDigest(history);
  shape(
    history,
    [
      'version',
      'initialAssignment',
      'sourcePlan',
      'sourcePlanDigest',
      'events',
      'projection',
      'headDigest',
    ],
    'INVALID_ENGINEERING_HISTORY',
  );
  check(
    history.version === ENGINEERING_VERSION &&
      Array.isArray(history.events) &&
      history.events.length > 0 &&
      history.events.length <= MAX_ENGINEERING_EVENTS,
    'INVALID_ENGINEERING_HISTORY',
  );
  validateAssignment(history.initialAssignment);
  const planDigest = canonicalDigest(history.sourcePlan);
  check(
    planDigest === history.sourcePlanDigest,
    'ENGINEERING_SOURCE_PLAN_MISMATCH',
  );
  const source = initializeTechnicalLines(history.sourcePlan); // full M4.3 ungroup/replay
  const first = history.events[0];
  check(first?.command?.kind === 'CREATE', 'GENESIS_REQUIRED');
  let projection = createProjection(
    history.initialAssignment,
    source,
    planDigest,
    first.command,
  );
  let previous = eventRecord(first.command, null, 1, projection);
  check(same(previous, first), 'ENGINEERING_EVENT_MISMATCH');
  const events = [previous];
  const commandIds = new Set([first.command.commandId]);
  const manualRefs = new Set([first.command.manualRef]);
  for (const entry of history.events.slice(1)) {
    check(
      entry?.command &&
        entry.command.kind !== 'CREATE' &&
        !commandIds.has(entry.command.commandId) &&
        !manualRefs.has(entry.command.manualRef),
      'ENGINEERING_EVENT_REPLAY_CONFLICT',
    );
    projection = step(projection, source, entry.command, planDigest, previous);
    previous = eventRecord(
      entry.command,
      previous.digest,
      events.length + 1,
      projection,
    );
    check(same(previous, entry), 'ENGINEERING_EVENT_MISMATCH');
    commandIds.add(entry.command.commandId);
    manualRefs.add(entry.command.manualRef);
    events.push(previous);
  }
  const rebuilt: EngineeringHistory = {
    version: ENGINEERING_VERSION,
    initialAssignment: history.initialAssignment,
    sourcePlan: history.sourcePlan,
    sourcePlanDigest: planDigest,
    events,
    projection,
    headDigest: previous.digest,
  };
  check(same(rebuilt, history), 'ENGINEERING_HISTORY_PROJECTION_MISMATCH');
  return { source, rebuilt };
}
export function replayEngineeringHistory(
  history: EngineeringHistory,
): EngineeringHistory {
  return immutableCopy(replay(history).rebuilt);
}
export function createEngineeringHistory(
  sourcePlan: DuplicatePlan,
  initialAssignment: FixtureAssignment,
  command: CreateEngineering,
): EngineeringHistory {
  canonicalDigest(initialAssignment);
  validateAssignment(initialAssignment);
  const sourcePlanDigest = canonicalDigest(sourcePlan);
  const source = initializeTechnicalLines(sourcePlan);
  const projection = createProjection(
    initialAssignment,
    source,
    sourcePlanDigest,
    command,
  );
  const initialEvent = eventRecord(command, null, 1, projection);
  const result: EngineeringHistory = {
    version: ENGINEERING_VERSION,
    initialAssignment,
    sourcePlan,
    sourcePlanDigest,
    events: [initialEvent],
    projection,
    headDigest: initialEvent.digest,
  };
  canonicalDigest(result);
  return immutableCopy(result);
}
export function applyEngineeringCommand(
  history: EngineeringHistory,
  command: EngineeringNextCommand,
  retry?: FixtureRetryContext,
): EngineeringHistory {
  const { source, rebuilt } = replay(history);
  validateCommandShape(command);
  check(
    (command as EngineeringCommand).kind !== 'CREATE',
    'GENESIS_ALREADY_EXISTS',
  );
  // Exact command replay is idempotent and cannot produce a second approval
  // event. A reused command/manual reference with changed payload is rejected.
  const previousCommand = rebuilt.events.find(
    (event) => event.command.commandId === command.commandId,
  );
  if (previousCommand) {
    check(
      same(previousCommand.command, command),
      'ENGINEERING_COMMAND_ID_CONFLICT',
    );
    // Never return newer history as an old command receipt. Even an exact
    // immediate retry requires a fresh hypothetical current scoped action
    // proof, independent of the original event's expired/stale evidence.
    const assigned = rebuilt.projection.assignment;
    check(
      previousCommand.digest === rebuilt.headDigest &&
        command.expectedAssignmentVersion === assigned.assignmentVersion,
      'STALE_REPLAY_CONTEXT',
    );
    check(retry !== undefined, 'REPLAY_CURRENT_AUTHORITY_REQUIRED');
    canonicalDigest(retry);
    shape(retry, ['atMs', 'authority'], 'INVALID_RETRY_CONTEXT');
    check(
      time(retry.atMs) &&
        retry.authority?.actorId === command.authority.actorId &&
        retry.authority?.role === command.authority.role &&
        retry.authority.verifiedAtMs >= command.atMs,
      'REPLAY_CURRENT_AUTHORITY_REQUIRED',
    );
    const currentCommand: EngineeringCommand = {
      ...command,
      atMs: retry.atMs,
      expectedHeadDigest: rebuilt.headDigest,
      expectedRevisionDigest: rebuilt.projection.currentRevisionDigest,
      expectedAssignmentVersion: assigned.assignmentVersion,
      authority: retry.authority,
    };
    validateAuthority(
      currentCommand,
      {
        assignment: assigned,
        headDigest: rebuilt.headDigest,
        revisionDigest: rebuilt.projection.currentRevisionDigest,
        lastAtMs: previousCommand.command.atMs,
      },
      rebuilt.sourcePlanDigest,
    );
    return immutableCopy(rebuilt);
  }
  check(retry === undefined, 'UNEXPECTED_RETRY_CONTEXT');
  check(
    !rebuilt.events.some(
      (event) => event.command.manualRef === command.manualRef,
    ),
    'MANUAL_REFERENCE_REUSED',
  );
  check(
    rebuilt.events.length < MAX_ENGINEERING_EVENTS,
    'ENGINEERING_EVENT_LIMIT',
  );
  const previous = rebuilt.events.at(-1)!;
  const projection = step(
    rebuilt.projection,
    source,
    command,
    rebuilt.sourcePlanDigest,
    previous,
  );
  const event = eventRecord(
    command,
    previous.digest,
    rebuilt.events.length + 1,
    projection,
  );
  const result: EngineeringHistory = {
    ...rebuilt,
    events: [...rebuilt.events, event],
    projection,
    headDigest: event.digest,
  };
  canonicalDigest(result);
  return immutableCopy(result);
}
