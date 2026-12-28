import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  proposeSpecificationMatches,
  specificationRowRefs,
} from '../src/specifications/specification-matching.js';
import {
  proposeDuplicates,
  type DuplicatePlan,
} from '../src/specifications/specification-grouping.js';
import {
  canonicalDigest,
  type CatalogRecord,
  type CatalogSnapshot,
  type OfferedIdentity,
  type RowIdentityEvidence,
  type SourceExtraction,
} from '../src/specifications/specification-match-types.js';
import {
  applyEngineeringCommand,
  createEngineeringHistory,
  replayEngineeringHistory,
  type CreateEngineering,
  type EngineeringCommand,
  type EngineeringCommandKind,
  type EngineeringHistory,
  type EngineeringNextCommand,
  type FixtureAssignment,
  type FixtureAuthority,
  type FixtureRetryContext,
  type ReassignEngineer,
} from '../src/specifications/engineering-revision.js';
import type {
  LineChange,
  TechnicalLine,
} from '../src/specifications/engineering-line-types.js';

type Mutable<T> = T extends object
  ? { -readonly [P in keyof T]: Mutable<T[P]> }
  : T;
function mutable<T>(value: T): Mutable<T> {
  return structuredClone(value) as Mutable<T>;
}
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const assignment: FixtureAssignment = {
  inquiryId: id(100),
  managerId: id(101),
  responsibleEngineerId: id(102),
  assignmentVersion: 1,
};
const exact: OfferedIdentity = {
  brandId: id(1),
  manufacturerName: 'Maker',
  originalPartNumber: '00017',
  modification: null,
};
const unidentified: OfferedIdentity = {
  ...exact,
  originalPartNumber: 'NOT-FOUND',
};
const alternative: OfferedIdentity = {
  ...exact,
  brandId: id(2),
  manufacturerName: 'Different',
  originalPartNumber: 'SUB-2',
  modification: 'V2',
};
function catalog(n: number, identity: OfferedIdentity): CatalogRecord {
  return {
    productId: id(n),
    publishedRevisionId: id(n + 1000),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: { ...identity },
    identityConfirmed: true,
    confirmationRef: `fixture-catalog-${n}`,
  };
}
function plan(
  fixtureId = 'fixture-engineering-source',
  options: {
    resolveAll?: boolean;
    globalWarning?: boolean;
    summaryConflict?: boolean;
  } = {},
): DuplicatePlan {
  const source = JSON.parse(
    readFileSync(
      new URL('./fixtures/r1-012-synthetic-extraction.json', import.meta.url),
      'utf8',
    ),
  ) as SourceExtraction;
  const extraction = options.summaryConflict
    ? {
        ...source,
        status: 'NEEDS_MANUAL_REVIEW' as const,
        warnings: ['ROW_WARNINGS_PRESENT', 'NO_MAPPED_DATA_ROWS'],
      }
    : options.globalWarning
      ? {
          ...source,
          status: 'NEEDS_MANUAL_REVIEW' as const,
          warnings: ['SOURCE_PARTIAL_FIXTURE'],
        }
      : source;
  const snapshot: CatalogSnapshot = {
    snapshotId: 'fixture-catalog',
    records: [
      catalog(10, exact),
      catalog(11, unidentified),
      catalog(12, alternative),
    ],
  };
  const refs = specificationRowRefs(fixtureId, extraction);
  const ordinals = options.resolveAll ? [3, 4, 6, 7] : [3, 4, 6];
  const evidence: RowIdentityEvidence[] = ordinals.map((ordinal) => ({
    row: refs[ordinal - 1]!,
    skuCellCoordinate: 'field:2',
    identity: ordinal === 7 ? unidentified : exact,
    modificationEvidence: 'CONFIRMED_NONE',
    confirmedUnitLiteral: 'pcs',
    confirmed: true,
    confirmationRef: `fixture-row-${ordinal}`,
  }));
  return proposeDuplicates(
    proposeSpecificationMatches(fixtureId, extraction, snapshot, evidence),
  );
}
let nextId = 10_000;
type ContextOptions = {
  actorId?: string;
  role?: FixtureAuthority['role'];
  scope?: FixtureAuthority['scope'];
  atMs?: number;
  authority?: Partial<FixtureAuthority>;
  manualIntent?: boolean;
  manualRef?: string;
  commandId?: string;
};
function authority(
  kind: EngineeringCommandKind,
  assigned: FixtureAssignment,
  planDigest: string,
  head: string | null,
  revision: string | null,
  cmdId: string,
  manualRef: string,
  atMs: number,
  options: ContextOptions = {},
): FixtureAuthority {
  return {
    actorId: options.actorId ?? assigned.responsibleEngineerId,
    role: options.role ?? 'ENGINEER',
    scope: options.scope ?? 'ASSIGNED',
    inquiryId: assigned.inquiryId,
    managerId: assigned.managerId,
    responsibleEngineerId: assigned.responsibleEngineerId,
    assignmentVersion: assigned.assignmentVersion,
    sourcePlanDigest: planDigest,
    commandId: cmdId,
    manualRef,
    purpose: kind,
    expectedHeadDigest: head,
    expectedRevisionDigest: revision,
    active: true,
    sessionCurrent: true,
    roleConfirmed: true,
    scopeConfirmed: true,
    purposeConfirmed: true,
    revoked: false,
    verifiedAtMs: atMs - 1,
    expiresAtMs: atMs + 1,
    evidenceRef: `synthetic-authority-${cmdId}`,
    ...options.authority,
  };
}
function genesis(
  sourcePlan: DuplicatePlan,
  assigned: FixtureAssignment = assignment,
  options: ContextOptions = {},
): CreateEngineering {
  const commandId = options.commandId ?? id(nextId++),
    manualRef = options.manualRef ?? `manual-${commandId}`,
    atMs = options.atMs ?? 100;
  return {
    kind: 'CREATE',
    commandId,
    atMs,
    manualRef,
    manualIntent: options.manualIntent ?? true,
    expectedHeadDigest: null,
    expectedRevisionDigest: null,
    expectedAssignmentVersion: assigned.assignmentVersion,
    authority: authority(
      'CREATE',
      assigned,
      canonicalDigest(sourcePlan),
      null,
      null,
      commandId,
      manualRef,
      atMs,
      options,
    ),
    reason: 'Prepare generated engineering revision',
  };
}
function next(
  history: EngineeringHistory,
  kind: EngineeringNextCommand['kind'],
  payload: Record<string, unknown>,
  options: ContextOptions = {},
): EngineeringNextCommand {
  const assigned = history.projection.assignment,
    atMs = options.atMs ?? history.events.at(-1)!.command.atMs + 10,
    commandId = options.commandId ?? id(nextId++),
    manualRef = options.manualRef ?? `manual-${commandId}`;
  return {
    kind,
    ...payload,
    commandId,
    atMs,
    manualRef,
    manualIntent: options.manualIntent ?? true,
    expectedHeadDigest: history.headDigest,
    expectedRevisionDigest: history.projection.currentRevisionDigest,
    expectedAssignmentVersion: assigned.assignmentVersion,
    authority: authority(
      kind,
      assigned,
      history.sourcePlanDigest,
      history.headDigest,
      history.projection.currentRevisionDigest,
      commandId,
      manualRef,
      atMs,
      options,
    ),
  } as EngineeringNextCommand;
}
function retryProof(
  history: EngineeringHistory,
  original: EngineeringNextCommand,
  options: ContextOptions = {},
): FixtureRetryContext {
  const atMs = options.atMs ?? history.events.at(-1)!.command.atMs + 10;
  return {
    atMs,
    authority: authority(
      original.kind,
      history.projection.assignment,
      history.sourcePlanDigest,
      history.headDigest,
      history.projection.currentRevisionDigest,
      original.commandId,
      original.manualRef,
      atMs,
      {
        actorId: original.authority.actorId,
        role: original.authority.role,
        scope: original.authority.scope,
        ...options,
      },
    ),
  };
}
function create(
  options: {
    resolveAll?: boolean;
    globalWarning?: boolean;
    summaryConflict?: boolean;
    creator?: ContextOptions;
  } = {},
): EngineeringHistory {
  const sourcePlan = plan('fixture-engineering-source', options);
  return createEngineeringHistory(
    sourcePlan,
    assignment,
    genesis(sourcePlan, assignment, options.creator),
  );
}
const review = (history: EngineeringHistory) =>
  history.projection.revisions.at(-1)!;
function line(history: EngineeringHistory, ordinal: number): TechnicalLine {
  return review(history).snapshot.lines.find(
    (item) => item.row.ordinal === ordinal,
  )!;
}
function command(
  history: EngineeringHistory,
  kind: EngineeringNextCommand['kind'],
  payload: Record<string, unknown>,
  options: ContextOptions = {},
) {
  return applyEngineeringCommand(
    history,
    next(history, kind, payload, options),
  );
}
function identify(history: EngineeringHistory): EngineeringHistory {
  const unresolved = line(history, 7);
  const change: LineChange = {
    row: unresolved.row,
    kind: 'MANUAL_IDENTIFICATION',
    selectedProductId: id(11),
    selectedRevisionId: id(1011),
    quantityDecimal: '1',
    unitLiteral: 'pcs',
    technicalNote: 'Fixture clarification: explicitly checked source',
    reason: 'Engineer selected exact known item after review',
    manualRef: 'fixture-line-identification',
  };
  return command(history, 'REVISE', {
    reason: 'Resolve unrecognized source line manually',
    changes: [change],
  });
}
function submit(history: EngineeringHistory, options: ContextOptions = {}) {
  return command(
    history,
    'SUBMIT',
    { reason: 'Submit exact technical revision' },
    options,
  );
}
function approve(history: EngineeringHistory, options: ContextOptions = {}) {
  return command(
    history,
    'APPROVE',
    { reason: 'Explicit technical review approval' },
    options,
  );
}
function substitute(
  history: EngineeringHistory,
  options: ContextOptions = {},
): EngineeringHistory {
  const previous = line(history, 3);
  const change: LineChange = {
    row: previous.row,
    kind: 'MANUAL_SUBSTITUTION',
    selectedProductId: id(12),
    selectedRevisionId: id(1012),
    quantityDecimal: '0.125',
    unitLiteral: 'pcs',
    technicalNote: 'Engineer fixture compatibility rationale',
    reason: 'Explicit manual substitute chosen after technical review',
    manualRef: 'fixture-substitution',
  };
  return command(
    history,
    'REVISE',
    {
      reason: 'Technical substitution requires new revision',
      changes: [change],
    },
    options,
  );
}
const manager: ContextOptions = {
  actorId: assignment.managerId,
  role: 'MANAGER',
};

describe('R1-013 synthetic immutable engineering lifecycle', () => {
  it('actual M4.3 fixture journey unresolved → return → identify → discussion/response/checklist → approval → substitution → new review', () => {
    const h1 = create();
    const sourceBefore = structuredClone(h1.sourcePlan);
    const initial = review(h1).snapshot;
    expect(initial.lines.map((item) => item.row.ordinal)).toEqual([3, 4, 6, 7]);
    expect(line(h1, 7).unresolved).toContain('IDENTITY_UNRESOLVED');
    expect(line(h1, 3).originGroupId).toBe(h1.sourcePlan.groups[0]?.id);
    expect(h1.sourcePlan.groups[0]?.quantityDecimal).toBe('3.375');
    const h2 = submit(h1);
    expect(() => approve(h2)).toThrow('UNRESOLVED_TECHNICAL_LINES');
    const returned = command(h2, 'RETURN', {
      reason: 'Unrecognized line needs engineer identification',
    });
    expect(review(returned).status).toBe('RETURNED');
    const resolved = identify(returned);
    expect(review(resolved).snapshot.predecessorDigest).toBe(initial.digest);
    expect(review(resolved).status).toBe('DRAFT');
    expect(line(resolved, 7).resolution).toBe('MANUAL_IDENTIFICATION');
    expect(line(resolved, 7).catalog?.productId).toBe(id(11));
    expect(line(resolved, 7).lastManualChange?.actorId).toBe(
      assignment.responsibleEngineerId,
    );
    expect(resolved.projection.revisions[0]?.snapshot).toEqual(initial);
    const questionId = id(201),
      checkId = id(202),
      noteId = id(203);
    let h = submit(resolved);
    h = command(
      h,
      'ADD_DISCUSSION',
      {
        discussionId: questionId,
        discussionKind: 'QUESTION',
        blocking: true,
        row: line(h, 3).row,
        text: 'Confirm electrical compatibility?',
      },
      manager,
    );
    h = command(
      h,
      'ADD_DISCUSSION',
      {
        discussionId: checkId,
        discussionKind: 'CHECK_ITEM',
        blocking: true,
        row: null,
        text: 'Verify enclosure section total',
      },
      manager,
    );
    h = command(
      h,
      'ADD_DISCUSSION',
      {
        discussionId: noteId,
        discussionKind: 'COMMENT',
        blocking: false,
        row: null,
        text: 'Internal scheduling note',
      },
      manager,
    );
    expect(() => approve(h)).toThrow('UNRESOLVED_TECHNICAL_DISCUSSION');
    expect(() =>
      command(h, 'RESOLVE_DISCUSSION', {
        discussionId: questionId,
        reason: 'Close without response',
      }),
    ).toThrow('DISCUSSION_RESPONSE_REQUIRED');
    h = command(
      h,
      'RESPOND',
      { discussionId: questionId, text: 'Synthetic confirmation from manager' },
      manager,
    );
    expect(() =>
      command(
        h,
        'RESOLVE_DISCUSSION',
        { discussionId: questionId, reason: 'Not responsible' },
        manager,
      ),
    ).toThrow('RESPONSIBLE_ENGINEER_REQUIRED');
    h = command(h, 'RESOLVE_DISCUSSION', {
      discussionId: questionId,
      reason: 'Engineer verified fixture answer',
    });
    expect(() => approve(h)).toThrow('UNRESOLVED_TECHNICAL_DISCUSSION');
    h = command(h, 'RESPOND', {
      discussionId: checkId,
      text: 'Synthetic check recorded',
    });
    h = command(h, 'RESOLVE_DISCUSSION', {
      discussionId: checkId,
      reason: 'Engineer completed checklist fixture',
    });
    const accepted = approve(h);
    const approvedReview = review(accepted);
    expect(approvedReview.status).toBe('APPROVED');
    expect(approvedReview.approval?.actorId).toBe(
      assignment.responsibleEngineerId,
    );
    expect(approvedReview.approval?.revisionDigest).toBe(
      approvedReview.snapshot.digest,
    );
    expect(approvedReview.approval?.atMs).toBe(
      accepted.events.at(-1)?.command.atMs,
    );
    expect(approvedReview.snapshot.authoredBy).toBe(
      approvedReview.approval?.actorId,
    ); // permitted #97
    expect(
      accepted.projection.discussions.find(
        (item) => item.discussionId === noteId,
      )?.resolution,
    ).toBeNull();
    const changed = substitute(accepted);
    expect(review(changed).status).toBe('DRAFT');
    expect(review(changed).approval).toBeNull();
    expect(review(changed).snapshot.predecessorDigest).toBe(
      approvedReview.snapshot.digest,
    );
    expect(changed.projection.revisions[1]).toEqual(approvedReview);
    expect(line(changed, 3).catalog?.productId).toBe(id(12));
    expect(line(changed, 3).lastManualChange?.priorCatalog?.productId).toBe(
      id(10),
    );
    expect(line(changed, 3).lastManualChange?.reason).toContain(
      'Explicit manual substitute',
    );
    expect(line(changed, 3).row).toEqual(line(accepted, 3).row);
    expect(() => approve(changed)).toThrow('REVISION_NOT_IN_REVIEW');
    const approvedAgain = approve(submit(changed));
    expect(review(approvedAgain).approval?.revisionDigest).not.toBe(
      approvedReview.approval?.revisionDigest,
    );
    expect(approvedAgain.sourcePlan).toEqual(sourceBefore);
    expect(replayEngineeringHistory(approvedAgain)).toEqual(approvedAgain);
    expect(Object.isFrozen(approvedAgain.events[0]?.command)).toBe(true);
    expect(
      Object.isFrozen(approvedAgain.projection.revisions[1]?.snapshot.lines[0]),
    ).toBe(true);
    expect(h1.projection.revisions).toHaveLength(1);
    expect(review(h1).status).toBe('DRAFT');
  });
  it('author can differ, read-all eligible author may submit but not approve on behalf of responsible', () => {
    const author = {
      actorId: id(111),
      role: 'ENGINEER' as const,
      scope: 'ALL' as const,
    };
    const h = submit(create({ resolveAll: true, creator: author }), author);
    expect(review(h).snapshot.authoredBy).toBe(id(111));
    expect(() => approve(h, author)).toThrow('RESPONSIBLE_ENGINEER_REQUIRED');
    expect(review(approve(h)).approval?.actorId).toBe(
      assignment.responsibleEngineerId,
    );
  });
  it('approval only explicit current eligible responsible engineer, never inferred from plan/green review', () => {
    const h = submit(create({ resolveAll: true }));
    expect(review(h).approval).toBeNull();
    expect(() => approve(h, { manualIntent: false })).toThrow(
      'MANUAL_INTENT_REQUIRED',
    );
    expect(() => approve(h, { actorId: id(111), scope: 'ASSIGNED' })).toThrow(
      'FIXTURE_SCOPE_DENIED',
    );
    expect(() => approve(h, manager)).toThrow('RESPONSIBLE_ENGINEER_REQUIRED');
    expect(() => approve(h, { actorId: id(111), scope: 'ALL' })).toThrow(
      'RESPONSIBLE_ENGINEER_REQUIRED',
    );
    expect(() => approve(h, { authority: { purpose: 'SUBMIT' } })).toThrow(
      'FIXTURE_AUTHORITY_DENIED',
    );
    expect(() => approve(h, { authority: { inquiryId: id(99) } })).toThrow(
      'FIXTURE_AUTHORITY_DENIED',
    );
    expect(() =>
      approve(h, { manualRef: h.events[0]!.command.manualRef }),
    ).toThrow('MANUAL_REFERENCE_REUSED');
  });
  it.each([
    { active: false },
    { sessionCurrent: false },
    { roleConfirmed: false },
    { scopeConfirmed: false },
    { purposeConfirmed: false },
    { revoked: true },
    { verifiedAtMs: 999 },
    { expiresAtMs: 100 },
    { assignmentVersion: 0 },
    { expectedHeadDigest: 'a'.repeat(64) },
    { sourcePlanDigest: 'a'.repeat(64) },
  ])('rejects uncertain or stale fixture authority %j', (patch) => {
    const h = submit(create({ resolveAll: true }));
    expect(() => approve(h, { authority: patch })).toThrow(
      'FIXTURE_AUTHORITY_DENIED',
    );
  });
  it('stale head/revision and exact immutable replay, changed command ID body conflicts', () => {
    const h = submit(create({ resolveAll: true }));
    const stale = next(h, 'APPROVE', { reason: 'Manual approval' });
    const withNote = command(h, 'ADD_DISCUSSION', {
      discussionId: id(301),
      discussionKind: 'COMMENT',
      blocking: false,
      row: null,
      text: 'New nontechnical note',
    });
    expect(() => applyEngineeringCommand(withNote, stale)).toThrow(
      'STALE_ENGINEERING_STATE',
    );
    const approvedCommand = next(withNote, 'APPROVE', {
      reason: 'Fresh approval',
    });
    const done = applyEngineeringCommand(withNote, approvedCommand);
    expect(() => applyEngineeringCommand(done, approvedCommand)).toThrow(
      'REPLAY_CURRENT_AUTHORITY_REQUIRED',
    );
    expect(
      applyEngineeringCommand(
        done,
        approvedCommand,
        retryProof(done, approvedCommand),
      ),
    ).toEqual(done);
    expect(() =>
      applyEngineeringCommand(
        done,
        approvedCommand,
        retryProof(done, approvedCommand, { authority: { revoked: true } }),
      ),
    ).toThrow('FIXTURE_AUTHORITY_DENIED');
    expect(() =>
      applyEngineeringCommand(
        done,
        approvedCommand,
        retryProof(done, approvedCommand, { authority: { expiresAtMs: 0 } }),
      ),
    ).toThrow('FIXTURE_AUTHORITY_DENIED');
    expect(() =>
      applyEngineeringCommand(
        done,
        approvedCommand,
        retryProof(done, approvedCommand, { actorId: id(111), scope: 'ALL' }),
      ),
    ).toThrow('REPLAY_CURRENT_AUTHORITY_REQUIRED');
    const newer = command(done, 'ADD_DISCUSSION', {
      discussionId: id(302),
      discussionKind: 'COMMENT',
      blocking: false,
      row: null,
      text: 'New private context',
    });
    expect(() =>
      applyEngineeringCommand(
        newer,
        approvedCommand,
        retryProof(newer, approvedCommand),
      ),
    ).toThrow('STALE_REPLAY_CONTEXT');
    expect(
      done.events.filter((event) => event.command.kind === 'APPROVE'),
    ).toHaveLength(1);
    expect(() =>
      applyEngineeringCommand(done, {
        ...approvedCommand,
        reason: 'Changed duplicate',
      } as EngineeringNextCommand),
    ).toThrow('ENGINEERING_COMMAND_ID_CONFLICT');
    expect(() =>
      command(
        withNote,
        'APPROVE',
        { reason: 'Stale time' },
        { atMs: withNote.events.at(-1)!.command.atMs },
      ),
    ).toThrow('NON_MONOTONIC_ENGINEERING_TIME');
  });
  it('unresolved blocking discussion persists across returned predecessor/new revision, not cleared by edit', () => {
    const h = submit(create({ resolveAll: true }));
    const question = id(401);
    const asked = command(h, 'ADD_DISCUSSION', {
      discussionId: question,
      discussionKind: 'REMARK',
      blocking: true,
      row: null,
      text: 'Need additional fixture review',
    });
    const returned = command(asked, 'RETURN', {
      reason: 'Clarification required',
    });
    const renewed = command(returned, 'REVISE', {
      reason: 'Renew review after return without content change',
      changes: [],
    });
    expect(review(renewed).status).toBe('DRAFT');
    const reviewing = submit(renewed);
    expect(() => approve(reviewing)).toThrow('UNRESOLVED_TECHNICAL_DISCUSSION');
    const answered = command(reviewing, 'RESPOND', {
      discussionId: question,
      text: 'Manual review response',
    });
    const resolved = command(answered, 'RESOLVE_DISCUSSION', {
      discussionId: question,
      reason: 'Resolved by engineer',
    });
    expect(resolved.projection.discussions[0]?.revisionDigest).toBe(
      review(asked).snapshot.digest,
    );
    expect(resolved.projection.discussions[0]?.resolution?.revisionDigest).toBe(
      review(resolved).snapshot.digest,
    );
    expect(review(approve(resolved)).status).toBe('APPROVED');
  });
  it('post-approval blocking concern needs separate re-review; old approval unchanged, ordinary comment does not edit', () => {
    const h = approve(submit(create({ resolveAll: true })));
    const old = review(h);
    expect(() =>
      command(h, 'ADD_DISCUSSION', {
        discussionId: id(501),
        discussionKind: 'QUESTION',
        blocking: true,
        row: null,
        text: 'New technical concern',
      }),
    ).toThrow('REVISE_BEFORE_BLOCKING_REMARK');
    const commented = command(h, 'ADD_DISCUSSION', {
      discussionId: id(502),
      discussionKind: 'COMMENT',
      blocking: false,
      row: null,
      text: 'Internal scheduling comment',
    });
    expect(review(commented)).toEqual(old);
    const successor = command(commented, 'REVISE', {
      reason: 'Explicitly request fresh technical review',
      changes: [],
    });
    expect(review(successor).status).toBe('DRAFT');
    expect(review(successor).approval).toBeNull();
    expect(successor.projection.revisions[0]).toEqual(old);
    expect(() => substitute(submit(successor))).toThrow(
      'RETURN_BEFORE_TECHNICAL_CHANGE',
    );
  });
  it('source partial warnings remain blocking even if staged technical lines otherwise resolve', () => {
    const h = submit(create({ resolveAll: true, globalWarning: true }));
    expect(h.projection.blockingSourceWarnings).toContain(
      'SOURCE_PARTIAL_FIXTURE',
    );
    expect(() => approve(h)).toThrow('SOURCE_TECHNICAL_REVIEW_BLOCKED');
  });
  it('inconsistent generic source warning summary cannot be silently filtered', () => {
    const h = submit(create({ resolveAll: true, summaryConflict: true }));
    expect(h.projection.blockingSourceWarnings).toContain(
      'SOURCE_WARNING_INVENTORY_CONFLICT',
    );
    expect(h.projection.blockingSourceWarnings).toContain(
      'SOURCE_MAPPED_ROWS_CONFLICT',
    );
    expect(() => approve(h)).toThrow('SOURCE_TECHNICAL_REVIEW_BLOCKED');
  });
  it.each([
    ['orphan', 3, 'STRUCTURAL_ROW_WARNING:1:SUBSECTION_WITHOUT_SECTION'],
    ['header', 2, 'STRUCTURAL_ROW_WARNING:1:UNMAPPED_HEADER_COLUMNS'],
  ] as const)(
    'actual extractor %s non-line source warning blocks approval',
    (name, ordinal, expected) => {
      const generated = JSON.parse(
        readFileSync(
          new URL(
            './fixtures/r1-013-synthetic-structural-warnings.json',
            import.meta.url,
          ),
          'utf8',
        ),
      ) as Record<string, SourceExtraction>;
      const extraction = generated[name]!;
      const refs = specificationRowRefs(
        'fixture-structural-warning',
        extraction,
      );
      const evidence: RowIdentityEvidence = {
        row: refs[ordinal - 1]!,
        skuCellCoordinate: 'field:2',
        identity: exact,
        modificationEvidence: 'CONFIRMED_NONE',
        confirmedUnitLiteral: 'pcs',
        confirmed: true,
        confirmationRef: 'fixture-structural-resolved-row',
      };
      const source = proposeDuplicates(
        proposeSpecificationMatches(
          'fixture-structural-warning',
          extraction,
          { snapshotId: 'fixture-catalog', records: [catalog(10, exact)] },
          [evidence],
        ),
      );
      const created = createEngineeringHistory(
        source,
        assignment,
        genesis(source),
      );
      expect(review(created).snapshot.lines).toHaveLength(1);
      expect(review(created).snapshot.lines[0]?.unresolved).toEqual([]);
      expect(created.projection.blockingSourceWarnings).toContain(expected);
      expect(() => approve(submit(created))).toThrow(
        'SOURCE_TECHNICAL_REVIEW_BLOCKED',
      );
    },
  );
  it('revision digest binds inquiry identity even when fixture plan and genesis command ID coincide', () => {
    const source = plan();
    const opts = {
      commandId: id(987),
      manualRef: 'fixture-genesis-same-id',
      atMs: 100,
    };
    const a = createEngineeringHistory(
      source,
      assignment,
      genesis(source, assignment, opts),
    );
    const other = { ...assignment, inquiryId: id(998) };
    const b = createEngineeringHistory(
      source,
      other,
      genesis(source, other, opts),
    );
    expect(review(a).snapshot.revisionId).toBe(review(b).snapshot.revisionId);
    expect(review(a).snapshot.inquiryId).toBe(assignment.inquiryId);
    expect(review(b).snapshot.inquiryId).toBe(other.inquiryId);
    expect(review(a).snapshot.digest).not.toBe(review(b).snapshot.digest);
  });
  it('reassignment exact old/new authority, target active eligibility and new responsible approval', () => {
    const h = submit(create({ resolveAll: true }));
    const engineerId = id(120);
    const newCommand = next(
      h,
      'REASSIGN_ENGINEER',
      {
        reason: 'Fixture manager assigns new engineer',
        engineerId,
        targetEvidence: null,
      },
      manager,
    ) as ReassignEngineer;
    const valid: ReassignEngineer = {
      ...newCommand,
      targetEvidence: {
        engineerId,
        inquiryId: assignment.inquiryId,
        assignmentVersion: assignment.assignmentVersion,
        commandId: newCommand.commandId,
        expectedHeadDigest: h.headDigest,
        expectedRevisionDigest: h.projection.currentRevisionDigest,
        active: true,
        engineerEligible: true,
        readAssignedEligible: true,
        current: true,
        revoked: false,
        verifiedAtMs: newCommand.atMs - 1,
        expiresAtMs: newCommand.atMs + 1,
        evidenceRef: 'target-eligibility-fixture',
      },
    };
    expect(() =>
      applyEngineeringCommand(h, {
        ...valid,
        targetEvidence: { ...valid.targetEvidence, active: false },
      }),
    ).toThrow('ENGINEER_TARGET_DENIED');
    const stale = next(h, 'APPROVE', { reason: 'Old engineer approval' });
    const reassigned = applyEngineeringCommand(h, valid);
    expect(reassigned.projection.assignment.assignmentVersion).toBe(2);
    const oldSubmit = h.events.at(-1)!.command as EngineeringNextCommand;
    expect(() =>
      applyEngineeringCommand(
        reassigned,
        oldSubmit,
        retryProof(reassigned, oldSubmit),
      ),
    ).toThrow('STALE_REPLAY_CONTEXT');
    expect(reassigned.projection.currentRevisionDigest).toBe(
      h.projection.currentRevisionDigest,
    );
    expect(() => applyEngineeringCommand(reassigned, stale)).toThrow(
      'STALE_ENGINEERING_STATE',
    );
    expect(() =>
      approve(reassigned, {
        actorId: assignment.responsibleEngineerId,
        scope: 'ALL',
      }),
    ).toThrow('RESPONSIBLE_ENGINEER_REQUIRED');
    expect(review(approve(reassigned)).approval?.actorId).toBe(engineerId);
  });
  it('tampered history source, revision, review, events or discussion cannot replay', () => {
    const h = approve(submit(create({ resolveAll: true })));
    const modified = mutable(h);
    modified.projection.revisions[0]!.snapshot.lines[0]!.quantityDecimal =
      '999';
    expect(() => replayEngineeringHistory(modified)).toThrow(
      'ENGINEERING_HISTORY_PROJECTION_MISMATCH',
    );
    const falseApproval = mutable(h);
    falseApproval.projection.revisions[0]!.approval!.actorId = id(999);
    expect(() => replayEngineeringHistory(falseApproval)).toThrow(
      'ENGINEERING_HISTORY_PROJECTION_MISMATCH',
    );
    const truncated = mutable(h);
    truncated.events.pop();
    expect(() => replayEngineeringHistory(truncated)).toThrow(
      'ENGINEERING_HISTORY_PROJECTION_MISMATCH',
    );
    const wrongInquiry = mutable(h);
    wrongInquiry.initialAssignment.inquiryId = id(999);
    expect(() => replayEngineeringHistory(wrongInquiry)).toThrow(
      'FIXTURE_AUTHORITY_DENIED',
    );
    expect(() =>
      replayEngineeringHistory({
        ...h,
        sourcePlan: plan('different-fixture', { resolveAll: true }),
      }),
    ).toThrow('ENGINEERING_SOURCE_PLAN_MISMATCH');
    const changedEvent = mutable(h);
    changedEvent.events[1]!.command.manualIntent = false;
    expect(() => replayEngineeringHistory(changedEvent)).toThrow(
      'MANUAL_INTENT_REQUIRED',
    );
    const noted = command(h, 'ADD_DISCUSSION', {
      discussionId: id(601),
      discussionKind: 'COMMENT',
      blocking: false,
      row: null,
      text: 'Private internal note',
    });
    const badDiscussion = mutable(noted);
    badDiscussion.projection.discussions[0]!.text = 'Changed note';
    expect(() => replayEngineeringHistory(badDiscussion)).toThrow(
      'ENGINEERING_HISTORY_PROJECTION_MISMATCH',
    );
  });
  it('manual substitution by different author or manager is not allowed, and no new genesis into history', () => {
    const h = approve(submit(create({ resolveAll: true })));
    expect(() => substitute(h, { actorId: id(111), scope: 'ALL' })).toThrow();
    expect(() => substitute(h, manager)).toThrow('ENGINEER_REQUIRED');
    const genesisAgain = genesis(h.sourcePlan);
    expect(() =>
      applyEngineeringCommand(
        h,
        genesisAgain as EngineeringCommand as EngineeringNextCommand,
      ),
    ).toThrow('GENESIS_ALREADY_EXISTS');
  });
});
