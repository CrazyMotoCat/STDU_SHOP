/** Test-only R1-015/016 commands. No production service or grant is used here. */
import { createHash, randomUUID } from 'node:crypto';
import { projectQuote } from './projection.js';
import type {
  LabAccess,
  LabActor,
  LabCalculation,
  LabDraft,
  LabDraftInput,
  LabFeedback,
  LabFeedbackInput,
  LabFixture,
  LabReplacement,
  LabRevision,
  LabRole,
  LabState,
  PublicQuote,
} from './types.js';

/** INVALID_INPUT: malformed command; FORBIDDEN: role/separation; NOT_FOUND: staff lookup;
 * CONFLICT: stale or inadmissible state/replay; ACCESS_INACTIVE: all unavailable recipient links. */
type ErrorCode =
  'INVALID_INPUT' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'ACCESS_INACTIVE';
export class QuoteLabError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.name = 'QuoteLabError';
    this.code = code;
  }
}
function requireThat(
  value: unknown,
  code: ErrorCode = 'INVALID_INPUT',
): asserts value {
  if (!value) throw new QuoteLabError(code);
}

type Clock = string | Date;
function instant(value: unknown): string {
  requireThat(typeof value === 'string' && value.length <= 35);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  requireThat(match && match[0] === value);
  const [year, month, day, hour, minute, second] = match
    .slice(1, 7)
    .map(Number);
  requireThat(
    year &&
      month &&
      day &&
      month <= 12 &&
      day <= 31 &&
      hour! < 24 &&
      minute! < 60 &&
      second! < 60,
  );
  // Date.parse rolls some impossible dates (e.g. February 30) into the next month.
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  requireThat(
    day <=
      [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!,
  );
  const zone = match[8]!;
  if (zone !== 'Z') {
    const hh = Number(zone.slice(1, 3));
    const mm = Number(zone.slice(4, 6));
    requireThat(hh <= 23 && mm < 60 && zone !== '-00:00');
  }
  const time = Date.parse(value);
  requireThat(Number.isFinite(time));
  const canonical = new Date(time).toISOString();
  requireThat(canonical.length === 24 && !canonical.startsWith('0000'));
  return canonical;
}
function clock(value: Clock): string {
  if (value instanceof Date) {
    requireThat(Number.isFinite(value.getTime()));
    return instant(value.toISOString());
  }
  return instant(value);
}
function object(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
) {
  requireThat(
    typeof value === 'object' && value !== null && !Array.isArray(value),
  );
  const proto = Object.getPrototypeOf(value);
  requireThat(proto === Object.prototype || proto === null);
  const actual = Reflect.ownKeys(value);
  requireThat(keys.every((key) => Object.hasOwn(value, key)));
  requireThat(
    actual.every(
      (key) =>
        typeof key === 'string' &&
        (keys.includes(key) || optional.includes(key)),
    ),
  );
}
function list<T>(values: T[], max: number, min = 1): void {
  requireThat(
    Array.isArray(values) && values.length >= min && values.length <= max,
  );
  // JSON arrays are dense. Never let a sparse array evade validators using .every/.map.
  requireThat(
    Object.keys(values).length === values.length &&
      Array.from({ length: values.length }, (_, i) =>
        Object.hasOwn(values, i),
      ).every(Boolean),
  );
}
function id(value: unknown) {
  requireThat(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 96 &&
      !/[^A-Za-z0-9._:-]/.test(value),
  );
}
/** Route/form/feedback identifiers have the same alphabet as the isolated HTTP server. */
function commandId(value: unknown) {
  requireThat(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 96 &&
      !/[^A-Za-z0-9_-]/.test(value),
  );
}
function text(value: unknown, max: number, empty = false) {
  requireThat(
    typeof value === 'string' &&
      value.length <= max &&
      (empty || value.trim().length > 0),
  );
  for (const character of value) {
    const n = character.codePointAt(0)!;
    requireThat(n >= 32 || n === 9 || n === 10 || n === 13);
    requireThat(n !== 127 && !(n >= 0xd800 && n <= 0xdfff));
  }
}
function unique(ids: string[]) {
  requireThat(new Set(ids).size === ids.length);
}
function minor(value: unknown) {
  requireThat(
    typeof value === 'string' &&
      value.length <= 48 &&
      /^(?:0|[1-9][0-9]*)$/.exec(value)?.[0] === value,
  );
  return BigInt(value);
}
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function hash(value: unknown): boolean {
  return (
    typeof value === 'string' && value.length === 64 && !/[^0-9a-f]/.test(value)
  );
}
function actorRole(actor: LabActor, role: LabRole) {
  // Even an unknown or missing role must not acquire manager privileges by default.
  requireThat(
    actor && typeof actor === 'object' && actor.role === role,
    'FORBIDDEN',
  );
  object(actor, ['role', 'id']);
  id(actor.id);
}
function fixtureValid(f: LabFixture) {
  object(f, [
    'kind',
    'inquiryId',
    'technicalRevisionId',
    'sections',
    'sellers',
    'calculations',
  ]);
  requireThat(f.kind === 'SYNTHETIC_ONLY');
  id(f.inquiryId);
  id(f.technicalRevisionId);
  list(f.sections, 64);
  list(f.sellers, 16);
  list(f.calculations, 16);
  for (const section of f.sections) {
    object(section, ['id', 'title']);
    id(section.id);
    text(section.title, 256);
  }
  unique(f.sections.map((v) => v.id));
  const sections = new Set(f.sections.map((v) => v.id));
  for (const seller of f.sellers) {
    object(seller, ['id', 'profileVersion', 'name', 'bankDetails', 'taxLabel']);
    id(seller.id);
    id(seller.profileVersion);
    text(seller.name, 256);
    text(seller.bankDetails, 1024);
    text(seller.taxLabel, 256);
  }
  unique(f.sellers.map((v) => v.id));
  for (const calc of f.calculations) {
    object(calc, [
      'id',
      'sellerId',
      'sellerProfileVersion',
      'technicalRevisionId',
      'currency',
      'scale',
      'ready',
      'lines',
    ]);
    id(calc.id);
    requireThat(
      calc.technicalRevisionId === f.technicalRevisionId &&
        calc.currency === 'DST' &&
        calc.scale === 2 &&
        typeof calc.ready === 'boolean',
    );
    requireThat(
      f.sellers.some(
        (s) =>
          s.id === calc.sellerId &&
          s.profileVersion === calc.sellerProfileVersion,
      ),
    );
    list(calc.lines, 1024);
    for (const line of calc.lines) {
      object(line, [
        'id',
        'sectionId',
        'title',
        'quantity',
        'unit',
        'baseMinor',
        'taxMinor',
        'totalMinor',
        'internalCostMinor',
        'internalSource',
      ]);
      id(line.id);
      requireThat(sections.has(line.sectionId));
      text(line.title, 256);
      text(line.unit, 64);
      text(line.internalSource, 1024);
      requireThat(
        typeof line.quantity === 'string' &&
          line.quantity.length <= 48 &&
          /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.exec(line.quantity)?.[0] ===
            line.quantity &&
          /[1-9]/.test(line.quantity),
      );
      const unpriced = [
        line.baseMinor,
        line.taxMinor,
        line.totalMinor,
        line.internalCostMinor,
      ].every((value) => value === null);
      if (unpriced) requireThat(!calc.ready);
      else {
        requireThat(
          minor(line.baseMinor) + minor(line.taxMinor) ===
            minor(line.totalMinor),
        );
        minor(line.internalCostMinor);
      }
    }
    unique(calc.lines.map((l) => l.id));
    requireThat(
      new Set(calc.lines.map((l) => l.sectionId)).size === sections.size,
    );
  }
  unique(f.calculations.map((v) => v.id));
  unique(f.calculations.map((v) => v.sellerId));
  requireThat(f.calculations.length === f.sellers.length);
}
function basisSubject(
  f: Pick<LabFixture, 'inquiryId' | 'technicalRevisionId' | 'sections'>,
) {
  // The key deliberately excludes seller/pricing data. A price change is not a technical sign-off.
  return digest([
    f.inquiryId,
    f.technicalRevisionId,
    f.sections.map((s) => [s.id, s.title]),
  ]);
}
function approvedBasis(
  state: LabState,
  basis: Pick<LabFixture, 'inquiryId' | 'technicalRevisionId' | 'sections'>,
) {
  const approval = state.technicalApproval;
  requireThat(
    approval && approval.technicalRevisionId === basis.technicalRevisionId,
    'CONFLICT',
  );
  requireThat(
    state.audit.some(
      (a) =>
        a.action === 'TECHNICAL_APPROVED' &&
        a.subjectId === basisSubject(basis) &&
        a.actorId === approval.actorId &&
        a.at === approval.at,
    ),
    'CONFLICT',
  );
  return approval;
}
/** Exact immutable audit subject of the approved technical occurrences; deliberately no money. */
export function technicalLines(
  basis: Pick<LabFixture, 'inquiryId' | 'technicalRevisionId' | 'sections'>,
  calc: LabCalculation,
) {
  return digest([
    basisSubject(basis),
    calc.sellerId,
    calc.lines.map((l) => [l.id, l.sectionId, l.title, l.quantity, l.unit]),
  ]);
}
function approvedLines(
  state: LabState,
  basis: Pick<LabFixture, 'inquiryId' | 'technicalRevisionId' | 'sections'>,
  calc: LabCalculation,
) {
  const approval = approvedBasis(state, basis);
  const subject = technicalLines(basis, calc);
  requireThat(
    state.audit.some(
      (a) =>
        a.action === 'TECHNICAL_LINES_APPROVED' &&
        a.subjectId === subject &&
        a.actorId === approval.actorId &&
        a.at === approval.at,
    ),
    'CONFLICT',
  );
}
/** Whether the current fixture, not merely a historical ID, was signed off. */
export function hasApprovedTechnical(
  state: LabState,
  fixture: LabFixture,
): boolean {
  try {
    fixtureValid(fixture);
    approvedBasis(state, fixture);
    for (const calculation of fixture.calculations)
      approvedLines(state, fixture, calculation);
    return true;
  } catch {
    return false;
  }
}

function audit(
  state: LabState,
  action: string,
  subjectId: string,
  actorId: string,
  at: string,
) {
  state.audit.push({ action, subjectId, actorId, at });
}
function version(value: number) {
  requireThat(Number.isSafeInteger(value) && value >= 1);
}
/** Detect accidental corruption of either the private snapshot or its public projection.
 * The hash is an integrity witness, not a signature against a database administrator.
 */
export function assertRevisionIntegrity(state: LabState, r: LabRevision): void {
  try {
    requireThat(
      r &&
        r.snapshot &&
        r.draftId === r.snapshot.id &&
        r.draftVersion === r.snapshot.version &&
        r.predecessorRevisionId === r.snapshot.predecessorRevisionId &&
        hash(r.snapshotHash) &&
        digest(r.snapshot) === r.snapshotHash &&
        state.audit.some(
          (a) =>
            a.action === 'REVISION_APPROVED' &&
            a.subjectId === r.id &&
            a.actorId === r.approvedBy &&
            a.at === r.approvedAt,
        ),
      'CONFLICT',
    );
    const reconstructed = projectQuote(r.snapshot, r.id, r.number);
    requireThat(digest(reconstructed) === digest(r.publicQuote), 'CONFLICT');
  } catch {
    throw new QuoteLabError('CONFLICT');
  }
}

function revision(state: LabState, revisionId: string): LabRevision {
  commandId(revisionId);
  const found = state.revisions.find((r) => r.id === revisionId);
  requireThat(found, 'NOT_FOUND');
  assertRevisionIntegrity(state, found);
  return found;
}
function currentDraft(
  state: LabState,
  draftId: string,
  expectedVersion: number,
) {
  commandId(draftId);
  version(expectedVersion);
  const index = state.drafts.findIndex((d) => d.id === draftId);
  requireThat(index !== -1, 'NOT_FOUND');
  const draft = state.drafts[index]!;
  requireThat(draft.version === expectedVersion, 'CONFLICT');
  return { draft, index };
}

export function createEmptyState(): LabState {
  return {
    schemaVersion: 1,
    technicalApproval: null,
    drafts: [],
    revisions: [],
    accesses: [],
    replacements: [],
    feedback: [],
    audit: [],
  };
}

export function approveTechnical(
  state: LabState,
  fixture: LabFixture,
  actor: LabActor,
  now: Clock,
) {
  actorRole(actor, 'ENGINEER');
  const at = clock(now);
  fixtureValid(fixture);
  const previous = state.technicalApproval;
  if (previous?.technicalRevisionId === fixture.technicalRevisionId) {
    for (const calc of fixture.calculations)
      approvedLines(state, fixture, calc);
    return structuredClone(previous);
  }
  const subject = basisSubject(fixture);
  const lineSubjects = fixture.calculations.map((calc) =>
    technicalLines(fixture, calc),
  );
  const approval = {
    technicalRevisionId: fixture.technicalRevisionId,
    actorId: actor.id,
    at,
  };
  state.technicalApproval = approval;
  audit(state, 'TECHNICAL_APPROVED', subject, actor.id, at);
  for (const lineSubject of lineSubjects)
    audit(state, 'TECHNICAL_LINES_APPROVED', lineSubject, actor.id, at);
  return structuredClone(approval);
}

function prepareDraft(
  state: LabState,
  fixture: LabFixture,
  input: LabDraftInput,
  draftId: string,
  nextVersion: number,
  at: string,
): LabDraft {
  fixtureValid(fixture);
  requireThat(approvedBasis(state, fixture).at <= at, 'CONFLICT');
  object(input, [
    'sellerId',
    'expiresAt',
    'presentation',
    'detailSectionIds',
    'parts',
    'terms',
    'predecessorRevisionId',
  ]);
  commandId(input.sellerId);
  const seller = fixture.sellers.find((s) => s.id === input.sellerId);
  const calculation = fixture.calculations.find(
    (c) => c.sellerId === input.sellerId,
  );
  requireThat(seller && calculation);
  approvedLines(state, fixture, calculation);
  const expiresAt = instant(input.expiresAt);
  requireThat(at < expiresAt);
  text(input.terms, 4096);
  requireThat(['LINE', 'SUMMARY', 'MIXED'].includes(input.presentation));
  const sectionIds = fixture.sections.map((s) => s.id);
  list(input.detailSectionIds, sectionIds.length, 0);
  input.detailSectionIds.forEach(commandId);
  unique(input.detailSectionIds);
  requireThat(input.detailSectionIds.every((x) => sectionIds.includes(x)));
  requireThat(
    input.presentation === 'MIXED'
      ? input.detailSectionIds.length > 0 &&
          input.detailSectionIds.length < sectionIds.length
      : input.detailSectionIds.length === 0,
  );
  list(input.parts, sectionIds.length);
  const covered: string[] = [];
  for (const part of input.parts) {
    object(part, ['id', 'sectionIds']);
    commandId(part.id);
    list(part.sectionIds, sectionIds.length);
    part.sectionIds.forEach(commandId);
    requireThat(part.sectionIds.every((x) => sectionIds.includes(x)));
    covered.push(...part.sectionIds);
  }
  unique(input.parts.map((p) => p.id));
  unique(covered);
  requireThat(covered.length === sectionIds.length);
  if (input.predecessorRevisionId !== null) {
    const parent = revision(state, input.predecessorRevisionId);
    requireThat(
      parent.snapshot.inquiryId === fixture.inquiryId &&
        parent.approvedAt <= at,
      'CONFLICT',
    );
    requireThat(
      !state.replacements.some((r) => r.previousRevisionId === parent.id),
      'CONFLICT',
    );
  }
  return structuredClone({
    id: draftId,
    version: nextVersion,
    inquiryId: fixture.inquiryId,
    technicalRevisionId: fixture.technicalRevisionId,
    calculation,
    seller,
    sections: fixture.sections,
    expiresAt,
    presentation: input.presentation,
    detailSectionIds: input.detailSectionIds,
    parts: input.parts,
    terms: input.terms,
    predecessorRevisionId: input.predecessorRevisionId,
    createdAt: at,
  });
}

export function createDraft(
  state: LabState,
  fixture: LabFixture,
  input: LabDraftInput,
  actor: LabActor,
  now: Clock,
): LabDraft {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const draft = prepareDraft(state, fixture, input, randomUUID(), 1, at);
  state.drafts.push(draft);
  audit(state, 'DRAFT_CREATED', draft.id, actor.id, at);
  return structuredClone(draft);
}

export function updateDraft(
  state: LabState,
  draftId: string,
  expectedVersion: number,
  fixture: LabFixture,
  input: LabDraftInput,
  actor: LabActor,
  now: Clock,
): LabDraft {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const { draft, index } = currentDraft(state, draftId, expectedVersion);
  requireThat(
    at >= draft.createdAt && draft.version < Number.MAX_SAFE_INTEGER,
    'CONFLICT',
  );
  const next = prepareDraft(
    state,
    fixture,
    input,
    draft.id,
    draft.version + 1,
    at,
  );
  requireThat(next.inquiryId === draft.inquiryId, 'CONFLICT');
  const approved = state.revisions.find(
    (r) => r.draftId === draft.id && r.draftVersion === draft.version,
  );
  requireThat(
    next.predecessorRevisionId ===
      (approved?.id ?? draft.predecessorRevisionId),
    'CONFLICT',
  );
  state.drafts[index] = next;
  audit(state, 'DRAFT_UPDATED', draft.id, actor.id, at);
  return structuredClone(next);
}

export function approveDraft(
  state: LabState,
  draftId: string,
  expectedVersion: number,
  actor: LabActor,
  now: Clock,
): LabRevision {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const { draft } = currentDraft(state, draftId, expectedVersion);
  const technical = approvedBasis(state, draft);
  approvedLines(state, draft, draft.calculation);
  requireThat(technical.actorId !== actor.id, 'FORBIDDEN');
  requireThat(
    draft.calculation.ready &&
      at >= technical.at &&
      at >= draft.createdAt &&
      at < draft.expiresAt,
    'CONFLICT',
  );
  if (draft.predecessorRevisionId !== null) {
    requireThat(
      !state.replacements.some(
        (r) => r.previousRevisionId === draft.predecessorRevisionId,
      ),
      'CONFLICT',
    );
  }
  const prior = state.revisions.find(
    (r) => r.draftId === draft.id && r.draftVersion === draft.version,
  );
  if (prior) return structuredClone(prior);
  const snapshot = structuredClone(draft);
  const number = state.revisions.length + 1;
  const revisionId = randomUUID();
  let publicQuote: PublicQuote;
  try {
    publicQuote = projectQuote(snapshot, revisionId, number);
  } catch {
    // Invalid stored composition cannot be turned into an issued revision.
    throw new QuoteLabError('CONFLICT');
  }
  const result: LabRevision = {
    id: revisionId,
    number,
    draftId: draft.id,
    draftVersion: draft.version,
    predecessorRevisionId: draft.predecessorRevisionId,
    approvedAt: at,
    approvedBy: actor.id,
    snapshot,
    publicQuote: structuredClone(publicQuote),
    snapshotHash: digest(snapshot),
  };
  state.revisions.push(result);
  audit(state, 'REVISION_APPROVED', result.id, actor.id, at);
  return structuredClone(result);
}

function exactParts(requested: string[], expected: string[]) {
  list(requested, 64, 0);
  requested.forEach(commandId);
  const set = new Set(requested);
  return (
    requested.length === expected.length &&
    set.size === expected.length &&
    expected.every((p) => set.has(p))
  );
}

export function issueAccess(
  state: LabState,
  revisionId: string,
  tokenHash: string,
  partIds: string[],
  actor: LabActor,
  now: Clock,
): LabAccess {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const r = revision(state, revisionId);
  requireThat(hash(tokenHash));
  const expected = r.snapshot.parts.map((p) => p.id);
  requireThat(exactParts(partIds, expected), 'CONFLICT');
  requireThat(at >= r.approvedAt && at < r.snapshot.expiresAt, 'CONFLICT');
  // One issuance per immutable revision. Revocation is terminal: no new token revives it.
  requireThat(
    !state.accesses.some(
      (a) => a.tokenHash === tokenHash || a.revisionId === r.id,
    ),
    'CONFLICT',
  );
  requireThat(
    !state.replacements.some(
      (x) =>
        x.previousRevisionId === r.id ||
        x.previousRevisionId === r.predecessorRevisionId,
    ),
    'CONFLICT',
  );
  if (r.predecessorRevisionId !== null) {
    const parent = revision(state, r.predecessorRevisionId);
    // Do not skip an unfinished handover (A -> B pending, then B -> C).
    // If B vanished first, A would remain live with no accessible replacement.
    requireThat(
      parent.predecessorRevisionId === null ||
        state.replacements.some(
          (x) =>
            x.previousRevisionId === parent.predecessorRevisionId &&
            x.nextRevisionId === parent.id,
        ),
      'CONFLICT',
    );
    const siblings = new Map(
      state.revisions
        .filter((x) => x.id !== r.id && x.predecessorRevisionId === parent.id)
        .map((x) => [x.id, x]),
    );
    requireThat(
      !state.accesses.some((a) => {
        const sibling = siblings.get(a.revisionId);
        return sibling && accessible(state, sibling, a, at);
      }),
      'CONFLICT',
    );
  }
  const access: LabAccess = {
    id: randomUUID(),
    revisionId: r.id,
    tokenHash,
    partIds: expected,
    issuedAt: at,
    revokedAt: null,
  };
  state.accesses.push(access);
  audit(state, 'ACCESS_ISSUED', r.id, actor.id, at);
  return structuredClone(access);
}

function accessible(state: LabState, r: LabRevision, a: LabAccess, at: string) {
  const expected = r.snapshot.parts.map((part) => part.id);
  const complete =
    Array.isArray(a.partIds) &&
    a.partIds.length === expected.length &&
    new Set(a.partIds).size === expected.length &&
    expected.every((id) => a.partIds.includes(id));
  // A damaged/restored access row must not revive a revoked or partial issue.
  const issued = state.audit.some(
    (x) =>
      x.action === 'ACCESS_ISSUED' &&
      x.subjectId === r.id &&
      x.at === a.issuedAt,
  );
  const terminal = state.audit.some(
    (x) =>
      x.subjectId === r.id &&
      (x.action === 'ACCESS_REVOKED' || x.action === 'REVISION_REPLACED'),
  );
  return (
    a.revisionId === r.id &&
    complete &&
    issued &&
    !terminal &&
    a.issuedAt <= at &&
    a.revokedAt === null &&
    at < r.snapshot.expiresAt &&
    !state.replacements.some((x) => x.previousRevisionId === r.id)
  );
}

export function replaceRevision(
  state: LabState,
  revisionId: string,
  previousRevisionId: string,
  actor: LabActor,
  now: Clock,
): LabReplacement {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const next = revision(state, revisionId);
  const prev = revision(state, previousRevisionId);
  requireThat(
    prev.id !== next.id &&
      next.predecessorRevisionId === prev.id &&
      next.snapshot.inquiryId === prev.snapshot.inquiryId,
    'CONFLICT',
  );
  const earlier = state.replacements.find(
    (r) => r.previousRevisionId === prev.id,
  );
  if (earlier) {
    requireThat(earlier.nextRevisionId === next.id, 'CONFLICT');
    return structuredClone(earlier);
  }
  const complete = state.accesses.find(
    (a) =>
      accessible(state, next, a, at) &&
      exactParts(
        a.partIds,
        next.snapshot.parts.map((p) => p.id),
      ),
  );
  requireThat(
    complete && !state.replacements.some((r) => r.nextRevisionId === next.id),
    'CONFLICT',
  );
  // A package can change presentation/grouping: completeness is checked against the
  // successor's entire approved package, never inferred from provision of one child.
  const replacement = {
    previousRevisionId: prev.id,
    nextRevisionId: next.id,
    replacedAt: at,
    actorId: actor.id,
  };
  state.replacements.push(replacement);
  audit(state, 'REVISION_REPLACED', prev.id, actor.id, at);
  return structuredClone(replacement);
}

export function revokeAccess(
  state: LabState,
  revisionId: string,
  actor: LabActor,
  now: Clock,
): number {
  actorRole(actor, 'MANAGER');
  const at = clock(now);
  const r = revision(state, revisionId);
  const accesses = state.accesses.filter((a) => a.revisionId === r.id);
  requireThat(
    accesses.length > 0 && accesses.every((a) => a.issuedAt <= at),
    'CONFLICT',
  );
  const live = accesses.filter((a) => a.revokedAt === null);
  if (live.length === 0) return 0;
  for (const a of live) a.revokedAt = at;
  audit(state, 'ACCESS_REVOKED', r.id, actor.id, at);
  return live.length;
}

function recipient(state: LabState, tokenHash: string) {
  requireThat(hash(tokenHash), 'ACCESS_INACTIVE');
  const a = state.accesses.find((entry) => entry.tokenHash === tokenHash);
  const r = a && state.revisions.find((entry) => entry.id === a.revisionId);
  requireThat(a && r, 'ACCESS_INACTIVE');
  try {
    assertRevisionIntegrity(state, r);
  } catch {
    throw new QuoteLabError('ACCESS_INACTIVE');
  }
  return { a, r };
}

export function getPublicRevision(
  state: LabState,
  tokenHash: string,
  now: Clock,
): PublicQuote {
  const at = clock(now);
  const { a, r } = recipient(state, tokenHash);
  requireThat(accessible(state, r, a, at), 'ACCESS_INACTIVE');
  return structuredClone(r.publicQuote);
}

function feedbackReceipt(f: LabFeedback) {
  return { eventId: f.eventId, kind: f.kind, at: f.at };
}

export function recordFeedback(
  state: LabState,
  tokenHash: string,
  input: LabFeedbackInput,
  now: Clock,
) {
  const at = clock(now);
  const { a, r } = recipient(state, tokenHash);
  const active = accessible(state, r, a, at);
  try {
    object(input, ['eventId', 'kind'], ['message']);
    commandId(input.eventId);
    requireThat(
      input.kind === 'INTEREST' || input.kind === 'REVISION_REQUESTED',
    );
    if (Object.hasOwn(input, 'message')) text(input.message, 2048, true);
  } catch (error) {
    // Except an exact receipt replay, an unavailable link behaves like an unknown one,
    // even when the submitted feedback command is not well-formed.
    if (!active && error instanceof QuoteLabError)
      throw new QuoteLabError('ACCESS_INACTIVE');
    throw error;
  }
  const message = input.message ?? '';
  // Idempotency keys are scoped to this capability. One recipient must never learn
  // whether another quote recorded a given client-supplied event ID.
  const prior = state.feedback.find(
    (f) => f.accessId === a.id && f.eventId === input.eventId,
  );
  if (
    prior &&
    at >= prior.at &&
    prior.kind === input.kind &&
    prior.message === message
  )
    return feedbackReceipt(prior);
  requireThat(active, 'ACCESS_INACTIVE');
  requireThat(!prior, 'CONFLICT');
  const f: LabFeedback = {
    eventId: input.eventId,
    accessId: a.id,
    revisionId: r.id,
    kind: input.kind,
    message,
    at,
  };
  state.feedback.push(f);
  audit(state, 'FEEDBACK_RECORDED', r.id, 'RECIPIENT', at);
  return feedbackReceipt(f);
}
