/** The sole CALC-01 command gateway of the opt-in quotation lab. No M3/M4 inputs. */
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  approveDraft,
  assertRevisionIntegrity,
  createDraft,
  hasApprovedTechnical,
  issueAccess,
  QuoteLabError,
  replaceRevision,
  technicalLines,
  updateDraft,
} from './domain.js';
import { createLabFixture } from './fixture.js';
import {
  LabProcurementError,
  listLabProcurementOffers,
  resolveLabProcurement,
  selectLabProcurement,
  type LabProcurementContext,
} from './procurement.js';
import type {
  LabActor,
  LabDraft,
  LabDraftInput,
  LabFixture,
  LabProcurementRow,
  LabState,
} from './types.js';

const MAX_CHOICES = 2048;
function check(
  v: unknown,
  code: 'FORBIDDEN' | 'CONFLICT' | 'NOT_FOUND' | 'INVALID_INPUT' = 'CONFLICT',
): asserts v {
  if (!v) throw new QuoteLabError(code);
}
const digest = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
const choiceAction = 'PROCUREMENT_SELECTED';
const bindAction = 'DRAFT_PROCUREMENT_BOUND';
const choiceSubject = (row: LabProcurementRow) => digest(row);
const bindSubject = (draft: LabDraft, row: LabProcurementRow) =>
  [draft.id, draft.version, row.id, digest(draft)].join(':');

function manager(actor: LabActor) {
  check(
    actor?.role === 'MANAGER' &&
      typeof actor.id === 'string' &&
      actor.id.length > 0,
    'FORBIDDEN',
  );
}
function price<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof LabProcurementError) throw new QuoteLabError(e.code);
    throw e;
  }
}

/** Detect accidental persistence corruption in the same threat model as #147 revision hashes.
 * Empty legacy state is not a decision, and removing or truncating a nonempty ledger cannot undo history. */
export function procurementHistory(
  state: LabState,
): readonly LabProcurementRow[] {
  const rows =
    state.procurementSelections === undefined
      ? []
      : state.procurementSelections;
  check(Array.isArray(rows) && rows.length <= MAX_CHOICES);
  const audit = state.audit.filter((a) => a.action === choiceAction);
  const technicalAudits = new Set(
    state.audit
      .filter((a) => a.action === 'TECHNICAL_LINES_APPROVED')
      .map((a) => JSON.stringify([a.subjectId, a.actorId, a.at])),
  );
  check(audit.length === rows.length);
  const ids = new Set<string>();
  const last = new Map<string, LabProcurementRow>();
  rows.forEach((row, i) => {
    check(
      row &&
        typeof row === 'object' &&
        typeof row.id === 'string' &&
        /^[a-f0-9-]{36}$/.test(row.id) &&
        !ids.has(row.id) &&
        row.selection &&
        row.sellerId === row.selection.sellerId &&
        (row.sellerId === 'seller-a' || row.sellerId === 'seller-b') &&
        row.technicalEvidence,
    );
    const previous = last.get(row.sellerId);
    check(
      row.version === (previous?.version ?? 0) + 1 &&
        (!previous ||
          previous.selection.selectedAt <= row.selection.selectedAt) &&
        row.technicalEvidence.actorId !== row.selection.selectedBy &&
        technicalAudits.has(
          JSON.stringify([
            row.technicalEvidence.technicalSubject,
            row.technicalEvidence.actorId,
            row.technicalEvidence.at,
          ]),
        ) &&
        audit[i]!.subjectId === choiceSubject(row) &&
        audit[i]!.actorId === row.selection.selectedBy &&
        audit[i]!.at === row.selection.selectedAt,
    );
    ids.add(row.id);
    last.set(row.sellerId, row);
  });
  return rows;
}
function context(
  state: LabState,
  fixture: LabFixture,
  sellerId: string,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  check(
    isDeepStrictEqual(fixture, createLabFixture()) &&
      state.technicalApproval &&
      hasApprovedTechnical(state, fixture),
  );
  const approval = state.technicalApproval;
  check(approval.actorId !== actor.id, 'FORBIDDEN');
  check(approval.at <= at);
  const seller = fixture.sellers.find((x) => x.id === sellerId);
  const calc = fixture.calculations.find((x) => x.sellerId === sellerId);
  const line = calc?.lines.find(
    (x) => x.id === 'line-1' && x.sectionId === 'equipment',
  );
  check(seller && line && calc);
  const c: LabProcurementContext = {
    inquiryId: fixture.inquiryId,
    technicalRevisionId: fixture.technicalRevisionId,
    occurrenceId: line.id,
    quantity: line.quantity,
    unit: line.unit,
    sellerId,
    sellerProfileVersion: seller.profileVersion,
    actor,
    at,
  };
  const evidence = {
    actorId: approval.actorId,
    at: approval.at,
    technicalSubject: technicalLines(fixture, calc),
  };
  return { c, evidence };
}

export function recordProcurementSelection(
  state: LabState,
  fixture: LabFixture,
  sellerId: string,
  expectedVersion: number,
  input: unknown,
  actor: LabActor,
  at: string,
) {
  const { c, evidence } = context(state, fixture, sellerId, actor, at);
  const history = procurementHistory(state);
  const latest = history.findLast((r) => r.sellerId === sellerId);
  check(
    Number.isSafeInteger(expectedVersion) && expectedVersion >= 0,
    'INVALID_INPUT',
  );
  check(
    (latest?.version ?? 0) === expectedVersion &&
      history.length < MAX_CHOICES &&
      (!latest || latest.selection.selectedAt <= at),
  );
  const selection = price(() => selectLabProcurement(input, c));
  const row: LabProcurementRow = {
    id: randomUUID(),
    version: expectedVersion + 1,
    sellerId,
    technicalEvidence: evidence,
    selection,
  };
  (state.procurementSelections ??= []).push(structuredClone(row));
  state.audit.push({
    action: choiceAction,
    subjectId: choiceSubject(row),
    actorId: actor.id,
    at: selection.selectedAt,
  });
  return structuredClone(row);
}
function current(
  state: LabState,
  fixture: LabFixture,
  sellerId: string,
  id: string,
  actor: LabActor,
  at: string,
) {
  const { c, evidence } = context(state, fixture, sellerId, actor, at);
  const row = procurementHistory(state).findLast(
    (x) => x.sellerId === sellerId,
  );
  check(
    row && row.id === id && isDeepStrictEqual(row.technicalEvidence, evidence),
  );
  const resolved = price(() => resolveLabProcurement(row.selection, c));
  const priced = createLabFixture({
    sellerId,
    selectionId: row.id,
    ...resolved,
  });
  return { row, priced };
}
/** Authenticated staff-only preview. Unknown/expired unapproved economics are never zero. */
export function procurementStaffView(
  state: LabState,
  fixture: LabFixture,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  const history = procurementHistory(state);
  const preview = createLabFixture();
  check(isDeepStrictEqual(fixture, preview));
  const latest = fixture.sellers.flatMap((s) => {
    const row = history.findLast((r) => r.sellerId === s.id);
    if (!row) return [];
    try {
      const priced = current(state, fixture, s.id, row.id, actor, at).priced;
      preview.calculations = preview.calculations.map((c) =>
        c.sellerId === s.id
          ? priced.calculations.find((p) => p.sellerId === s.id)!
          : c,
      );
    } catch (e) {
      if (
        !(e instanceof QuoteLabError) ||
        !['CONFLICT', 'FORBIDDEN'].includes(e.code)
      )
        throw e;
    }
    return [structuredClone(row)];
  });
  return {
    fixture: preview,
    procurementSelections: latest,
    procurementOffers: fixture.sellers.flatMap((s) =>
      listLabProcurementOffers(s.id).map((o) => ({ sellerId: s.id, ...o })),
    ),
  };
}
export function saveSelectedDraft(
  state: LabState,
  fixture: LabFixture,
  input: LabDraftInput,
  selectionId: string,
  actor: LabActor,
  at: string,
  update?: { id: string; expectedVersion: number },
) {
  const { row, priced } = current(
    state,
    fixture,
    input.sellerId,
    selectionId,
    actor,
    at,
  );
  const draft = update
    ? updateDraft(
        state,
        update.id,
        update.expectedVersion,
        priced,
        input,
        actor,
        at,
      )
    : createDraft(state, priced, input, actor, at);
  const stored = state.drafts.find((x) => x.id === draft.id)!;
  stored.procurement = structuredClone(row);
  state.audit.push({
    action: bindAction,
    subjectId: bindSubject(stored, row),
    actorId: actor.id,
    at: stored.createdAt,
  });
  return structuredClone(stored);
}
function historicalBinding(state: LabState, draft: LabDraft) {
  check(draft.procurement);
  const row = procurementHistory(state).find(
    (x) => x.id === draft.procurement!.id,
  );
  check(
    row &&
      isDeepStrictEqual(row, draft.procurement) &&
      row.sellerId === draft.seller.id &&
      row.selection.technicalRevisionId === draft.technicalRevisionId &&
      row.selection.selectedAt <= draft.createdAt,
  );
  // One receipt for exactly this draft version, immediately after the authenticated save.
  const prefix = [draft.id, draft.version, ''].join(':');
  const indices = state.audit.flatMap((event, index) =>
    event.action === bindAction && event.subjectId.startsWith(prefix)
      ? [index]
      : [],
  );
  check(indices.length === 1 && indices[0]! > 0);
  const binding = state.audit[indices[0]!]!,
    save = state.audit[indices[0]! - 1]!;
  check(
    binding.subjectId === bindSubject(draft, row) &&
      binding.at === draft.createdAt &&
      save.action ===
        (draft.version === 1 ? 'DRAFT_CREATED' : 'DRAFT_UPDATED') &&
      save.subjectId === draft.id &&
      save.actorId === binding.actorId &&
      save.actorId !== row.technicalEvidence.actorId &&
      save.at === binding.at,
  );
  return row;
}
export function approveSelectedDraft(
  state: LabState,
  fixture: LabFixture,
  id: string,
  expectedVersion: number,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  const draft = state.drafts.find((x) => x.id === id);
  check(draft, 'NOT_FOUND');
  check(draft.version === expectedVersion);
  const row = historicalBinding(state, draft);
  // A replay of an actual approval is not a new basis decision or an opportunity to reprice.
  const prior = state.revisions.find(
    (x) => x.draftId === id && x.draftVersion === expectedVersion,
  );
  if (prior) {
    assertRevisionIntegrity(state, prior);
    check(isDeepStrictEqual(draft, prior.snapshot));
  } else {
    const { priced } = current(
      state,
      fixture,
      draft.seller.id,
      row.id,
      actor,
      at,
    );
    check(
      isDeepStrictEqual(
        draft.calculation,
        priced.calculations.find((x) => x.sellerId === draft.seller.id),
      ) &&
        isDeepStrictEqual(
          draft.seller,
          priced.sellers.find((s) => s.id === draft.seller.id),
        ) &&
        isDeepStrictEqual(draft.sections, priced.sections) &&
        draft.inquiryId === priced.inquiryId,
    );
  }
  return approveDraft(state, id, expectedVersion, actor, at);
}
export function issueSelectedAccess(
  state: LabState,
  id: string,
  tokenHash: string,
  parts: string[],
  actor: LabActor,
  at: string,
) {
  manager(actor);
  const revision = state.revisions.find((r) => r.id === id);
  check(revision, 'NOT_FOUND');
  assertRevisionIntegrity(state, revision);
  historicalBinding(state, revision.snapshot);
  return issueAccess(state, id, tokenHash, parts, actor, at);
}
export function replaceSelectedRevision(
  state: LabState,
  id: string,
  previous: string,
  actor: LabActor,
  at: string,
) {
  manager(actor);
  if (
    !state.replacements.some(
      (x) => x.previousRevisionId === previous && x.nextRevisionId === id,
    )
  ) {
    const revision = state.revisions.find((r) => r.id === id);
    check(revision, 'NOT_FOUND');
    assertRevisionIntegrity(state, revision);
    historicalBinding(state, revision.snapshot);
  }
  return replaceRevision(state, id, previous, actor, at);
}
