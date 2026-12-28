import {
  replayEngineeringHistory,
  type EngineeringHistory,
} from '../../src/specifications/engineering-revision.js';
import {
  canonicalDigest,
  immutableCopy,
  MAX_CANDIDATES,
  SpecificationMatchFailure,
} from '../../src/specifications/specification-match-types.js';

// A test-only witness, NOT a transport DTO, runtime permission, business
// approval, pricing input or callable service. These are hypothetical current
// fixture facts provided independently of the stored approval event.
export type SyntheticHandoffContext = Readonly<{
  purpose: 'TEST_ONLY_TECHNICAL_HANDOFF';
  inquiryId: string;
  assignmentVersion: number;
  actorId: string;
  role: 'ENGINEER';
  scope: 'ASSIGNED';
  expectedSourcePlanDigest: string;
  expectedHeadDigest: string;
  expectedRevisionDigest: string;
  active: boolean;
  sessionCurrent: boolean;
  roleConfirmed: boolean;
  scopeConfirmed: boolean;
  purposeConfirmed: boolean;
  revoked: boolean;
  verifiedAtMs: number;
  expiresAtMs: number;
  atMs: number;
}>;
const contextKeys = [
  'purpose',
  'inquiryId',
  'assignmentVersion',
  'actorId',
  'role',
  'scope',
  'expectedSourcePlanDigest',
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
  'atMs',
] as const satisfies readonly (keyof SyntheticHandoffContext)[];
const time = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function check(value: unknown, code: string): asserts value {
  if (!value) throw new SpecificationMatchFailure(code);
}

export function syntheticTechnicalHandoff(
  history: EngineeringHistory,
  context: SyntheticHandoffContext,
) {
  canonicalDigest(context); // bounds, JSON shape, no getters or caller mutation
  check(
    context !== null &&
      typeof context === 'object' &&
      !Array.isArray(context) &&
      Object.keys(context).length === contextKeys.length &&
      contextKeys.every((key) => Object.hasOwn(context, key)),
    'HANDOFF_FIXTURE_CONTEXT_INVALID',
  );
  // Rebuild every source/group/match/revision/event. No caller-supplied digest
  // or claimed approval is enough. An internally consistent replacement fixture
  // still cannot establish real authenticity or current external authorization.
  const rebuilt = replayEngineeringHistory(history);
  const { assignment, discussions, blockingSourceWarnings } =
    rebuilt.projection;
  const last = rebuilt.events.at(-1)!;
  check(
    context.purpose === 'TEST_ONLY_TECHNICAL_HANDOFF' &&
      context.inquiryId === assignment.inquiryId &&
      context.assignmentVersion === assignment.assignmentVersion &&
      context.actorId === assignment.responsibleEngineerId &&
      context.role === 'ENGINEER' &&
      context.scope === 'ASSIGNED' &&
      context.expectedSourcePlanDigest === rebuilt.sourcePlanDigest &&
      context.expectedHeadDigest === rebuilt.headDigest &&
      context.expectedRevisionDigest ===
        rebuilt.projection.currentRevisionDigest &&
      context.active === true &&
      context.sessionCurrent === true &&
      context.roleConfirmed === true &&
      context.scopeConfirmed === true &&
      context.purposeConfirmed === true &&
      context.revoked === false &&
      time(context.atMs) &&
      time(context.verifiedAtMs) &&
      time(context.expiresAtMs) &&
      last.command.atMs <= context.verifiedAtMs &&
      context.verifiedAtMs <= context.atMs &&
      context.atMs < context.expiresAtMs,
    'HANDOFF_CURRENT_FIXTURE_CONTEXT_DENIED',
  );
  const current = rebuilt.projection.revisions.at(-1)!;
  const approval = current.approval;
  // Conservatively require a current responsible-engineer approval in the
  // current assignment epoch. Reassignment never silently grants a new handoff.
  check(
    current.status === 'APPROVED' &&
      approval !== null &&
      current.snapshot.digest === context.expectedRevisionDigest &&
      approval.revisionDigest === current.snapshot.digest &&
      approval.actorId === assignment.responsibleEngineerId &&
      approval.assignmentVersion === assignment.assignmentVersion,
    'HANDOFF_CURRENT_APPROVAL_REQUIRED',
  );
  check(
    blockingSourceWarnings.length === 0 &&
      !discussions.some((d) => d.blocking && d.resolution === null) &&
      current.snapshot.lines.length > 0 &&
      current.snapshot.lines.length <= MAX_CANDIDATES,
    'HANDOFF_UNRESOLVED_SOURCE_OR_DISCUSSION',
  );
  const source = rebuilt.sourcePlan.header.source;
  const lines = current.snapshot.lines.map((line) => {
    check(
      line.catalog !== null &&
        line.quantityDecimal !== null &&
        line.unitLiteral !== null &&
        line.unresolved.length === 0,
      'HANDOFF_UNRESOLVED_LINE',
    );
    return {
      // Opaque lineage binds the full original row reference (including sheet/
      // page coordinate), without forwarding source text, sheet names or notes.
      ordinal: line.row.ordinal,
      rowRefDigest: canonicalDigest(line.row),
      candidateDigest: line.row.candidateDigest,
      // Historical source proposal only. After manual substitution, members
      // can refer to different current products; never use this as a current
      // aggregate, quantity multiplier or future costing group.
      originGroupId: line.originGroupId,
      productId: line.catalog.productId,
      productRevisionId: line.catalog.revisionId,
      quantityDecimal: line.quantityDecimal,
      unitLiteral: line.unitLiteral,
    };
  });
  const witness = {
    version: 'M4.5-test-only-technical-handoff-witness.1' as const,
    inquiryId: assignment.inquiryId,
    assignmentVersion: assignment.assignmentVersion,
    sourcePlanDigest: rebuilt.sourcePlanDigest,
    sourceDigest: rebuilt.sourcePlan.header.sourceDigest,
    original: source.extraction.original,
    candidateInventoryDigest: source.candidateInventoryDigest,
    catalogSnapshotDigest: rebuilt.sourcePlan.header.snapshotDigest,
    historyHeadDigest: rebuilt.headDigest,
    revisionDigest: current.snapshot.digest,
    revisionNumber: current.snapshot.number,
    approvalDigest: canonicalDigest(approval),
    lines,
  };
  return immutableCopy({ ...witness, witnessDigest: canonicalDigest(witness) });
}
export type SyntheticHandoffWitness = ReturnType<
  typeof syntheticTechnicalHandoff
>;

// Verification requires the entire CURRENT replayable fixture and independently
// supplied current fixture context every time, not detached digest equality.
export function verifySyntheticTechnicalHandoff(
  witness: SyntheticHandoffWitness,
  history: EngineeringHistory,
  context: SyntheticHandoffContext,
): void {
  check(
    canonicalDigest(witness) ===
      canonicalDigest(syntheticTechnicalHandoff(history, context)),
    'HANDOFF_WITNESS_MISMATCH',
  );
}
