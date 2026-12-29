import type {
  LineChange,
  LineChangeKind,
  TechnicalContext,
  TechnicalLine,
} from './engineering-line-types.js';
import {
  proposeDuplicates,
  ungroup,
  type DuplicatePlan,
} from './specification-grouping.js';
import {
  MAX_CANDIDATES,
  SpecificationMatchFailure,
  canonicalDigest,
  immutableCopy,
  type CatalogMatch,
  type MatchingResult,
} from './specification-match-types.js';

// In-memory fixture proposal only. The caller owns authorization, command and
// history replay, revision creation, and manual review. There is no catalog
// lookup, publication, persistent spec line or aggregate substitution here.
const BAD_LINE = 'INVALID_TECHNICAL_LINE';
const BAD_CHANGE = 'INVALID_TECHNICAL_CHANGE';
const BAD_TARGET = 'UNCONFIRMED_TECHNICAL_TARGET';
const KINDS: readonly LineChangeKind[] = [
  'TECHNICAL_EDIT',
  'MANUAL_IDENTIFICATION',
  'MANUAL_SUBSTITUTION',
  'MARK_UNRESOLVED',
];
const CONTROLS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const MAX_MANUAL_TEXT = 2048;
function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SpecificationMatchFailure(code);
}
function shape(value: unknown, keys: readonly string[], code: string): void {
  // canonicalDigest of the containing fixture has already rejected unusual
  // objects, symbols, getters, sparse arrays, oversized/deep input etc.
  check(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key)),
    code,
  );
}
const same = (a: unknown, b: unknown): boolean =>
  canonicalDigest(a) === canonicalDigest(b);
const ref = (s: unknown): s is string =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(s);
const time = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const plain = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length <= MAX_MANUAL_TEXT &&
  s.trim().length > 0 &&
  !CONTROLS.test(s.replace(/[\t\r\n]/gu, ''));
const unit = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length <= 160 &&
  s.trim().length > 0 &&
  !CONTROLS.test(s) &&
  !/^[=+@-]/u.test(s.trimStart());
const quantity = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length <= 193 &&
  /^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/u.test(s) &&
  /[1-9]/u.test(s);

function unresolved(
  catalog: CatalogMatch | null,
  quantityDecimal: string | null,
  unitLiteral: string | null,
): string[] {
  return [
    ...(catalog === null ? ['IDENTITY_UNRESOLVED'] : []),
    ...(quantityDecimal === null ? ['QUANTITY_UNRESOLVED'] : []),
    ...(unitLiteral === null ? ['UNIT_UNCONFIRMED'] : []),
  ];
}

function project(
  plan: DuplicatePlan,
  matching: MatchingResult,
): TechnicalLine[] {
  const groups = new Map<number, string>();
  const eligible = new Set<number>();
  for (const group of plan.groups) {
    for (const member of group.members) {
      groups.set(member.ref.ordinal, group.id);
      eligible.add(member.ref.ordinal);
    }
  }
  for (const item of plan.untouched) {
    if (item.reason === 'NO_COMPATIBLE_DUPLICATE')
      eligible.add(item.row.ref.ordinal);
  }
  const lines: TechnicalLine[] = [];
  for (const row of matching.rows) {
    const candidate = row.candidate;
    if (candidate.row_kind !== 'DATA' && candidate.row_kind !== 'UNCLASSIFIED')
      continue;
    const catalog = row.status === 'EXACT_CONFIRMED' ? row.catalog : null;
    // Per-row value with its own decimal scale, NOT the group/section total.
    // Preserve the original literal (including significant space), never
    // convert units or adopt free text from an uncertain row.
    const q = candidate.parsed_fields.quantity_decimal;
    const u = row.confirmedUnitLiteral;
    const exactFields = eligible.has(row.ref.ordinal) && quantity(q) && unit(u);
    const quantityDecimal = exactFields ? q : null;
    const unitLiteral = exactFields ? u : null;
    lines.push({
      row: row.ref,
      originGroupId: groups.get(row.ref.ordinal) ?? null,
      resolution: catalog === null ? 'UNRESOLVED' : 'EXACT_STAGE_PROPOSAL',
      catalog,
      quantityDecimal,
      unitLiteral,
      technicalNote: null,
      unresolved: unresolved(catalog, quantityDecimal, unitLiteral),
      lastManualChange: null,
    });
  }
  return lines;
}

export function initializeTechnicalLines(plan: DuplicatePlan): Readonly<{
  matching: MatchingResult;
  lines: readonly TechnicalLine[];
  blockingSourceWarnings: readonly string[];
}> {
  const matching = ungroup(plan); // Verify and restore every input, row and proposed group.
  const sourceWarnings = matching.source.extraction.warnings;
  const structuralWarnings = matching.rows.flatMap((row) => {
    // DATA/UNCLASSIFIED rows have an explicit technical disposition path. A
    // discarded HEADER/SECTION/EMPTY warning does not. Keep exact source
    // ordinal + diagnostic, with the original coordinate in the retained plan.
    if (
      row.candidate.row_kind === 'DATA' ||
      row.candidate.row_kind === 'UNCLASSIFIED'
    )
      return [];
    return row.candidate.warnings.map(
      (warning) => `STRUCTURAL_ROW_WARNING:${row.ref.ordinal}:${warning}`,
    );
  });
  const warningInventoryConflict =
    sourceWarnings.includes('ROW_WARNINGS_PRESENT') &&
    !matching.rows.some((row) => row.candidate.warnings.length);
  const mappedInventoryConflict =
    sourceWarnings.includes('NO_MAPPED_DATA_ROWS') &&
    matching.rows.some((row) => row.candidate.row_kind === 'DATA');
  return Object.freeze({
    matching,
    lines: immutableCopy(project(plan, matching)),
    blockingSourceWarnings: Object.freeze([
      ...sourceWarnings.filter(
        (w) => w !== 'ROW_WARNINGS_PRESENT' && w !== 'NO_MAPPED_DATA_ROWS',
      ),
      ...structuralWarnings,
      ...(warningInventoryConflict
        ? ['SOURCE_WARNING_INVENTORY_CONFLICT']
        : []),
      ...(mappedInventoryConflict ? ['SOURCE_MAPPED_ROWS_CONFLICT'] : []),
    ]),
  });
}

// After the complete M4.3 replay, select ONLY an explicitly named eligible
// product and its exact current revision. Never search for similar identities.
function availableCatalog(
  matching: MatchingResult,
): ReadonlyMap<string, CatalogMatch> {
  const catalog = new Map<string, CatalogMatch>();
  for (const item of matching.snapshot.records) {
    const id = item.revisionIdentity;
    if (
      item.publicationState !== 'PUBLISHED' ||
      !item.activeBrand ||
      !item.identityConfirmed ||
      item.publishedRevisionId === null ||
      item.confirmationRef === null ||
      !id ||
      !id.brandId ||
      !id.manufacturerName ||
      !id.originalPartNumber
    )
      continue;
    catalog.set(item.productId, {
      productId: item.productId,
      revisionId: item.publishedRevisionId,
      confirmationRef: item.confirmationRef,
      identity: {
        brandId: id.brandId,
        manufacturerName: id.manufacturerName,
        originalPartNumber: id.originalPartNumber,
        modification: id.modification,
      },
    });
  }
  return catalog;
}
function targetIsValid(
  value: CatalogMatch | null,
  catalog: ReadonlyMap<string, CatalogMatch>,
): boolean {
  if (value === null) return true;
  const known = catalog.get(value?.productId);
  return known !== undefined && same(known, value);
}
function fieldsValid(
  line: Pick<
    TechnicalLine,
    'quantityDecimal' | 'unitLiteral' | 'technicalNote'
  >,
): boolean {
  return (
    (line.quantityDecimal === null || quantity(line.quantityDecimal)) &&
    (line.unitLiteral === null || unit(line.unitLiteral)) &&
    (line.technicalNote === null || plain(line.technicalNote))
  );
}

function checkCurrent(
  line: TechnicalLine,
  initial: TechnicalLine,
  catalog: ReadonlyMap<string, CatalogMatch>,
  historicalPrior: ReadonlySet<string> = new Set(),
): void {
  shape(
    line,
    [
      'row',
      'originGroupId',
      'resolution',
      'catalog',
      'quantityDecimal',
      'unitLiteral',
      'technicalNote',
      'unresolved',
      'lastManualChange',
    ],
    BAD_LINE,
  );
  const witness = line.lastManualChange;
  if (witness === null) {
    check(same(line, initial), BAD_LINE);
    return;
  }
  shape(
    witness,
    ['kind', 'actorId', 'atMs', 'manualRef', 'reason', 'priorCatalog'],
    BAD_LINE,
  );
  check(
    same(line.row, initial.row) &&
      line.originGroupId === initial.originGroupId &&
      fieldsValid(line) &&
      targetIsValid(line.catalog, catalog) &&
      (targetIsValid(witness.priorCatalog, catalog) ||
        historicalPrior.has(canonicalDigest(witness.priorCatalog))) &&
      (line.catalog === null
        ? line.resolution === 'UNRESOLVED'
        : (line.resolution === 'EXACT_STAGE_PROPOSAL' &&
            same(line.catalog, initial.catalog)) ||
          line.resolution === 'MANUAL_IDENTIFICATION' ||
          line.resolution === 'MANUAL_SUBSTITUTION') &&
      same(
        line.unresolved,
        unresolved(line.catalog, line.quantityDecimal, line.unitLiteral),
      ) &&
      KINDS.includes(witness.kind) &&
      ref(witness.actorId) &&
      time(witness.atMs) &&
      ref(witness.manualRef) &&
      plain(witness.reason),
    BAD_LINE,
  );
  switch (witness.kind) {
    case 'TECHNICAL_EDIT':
      check(same(witness.priorCatalog, line.catalog), BAD_LINE);
      break;
    case 'MANUAL_IDENTIFICATION':
      check(
        witness.priorCatalog === null &&
          line.resolution === 'MANUAL_IDENTIFICATION',
        BAD_LINE,
      );
      break;
    case 'MANUAL_SUBSTITUTION':
      check(
        !same(witness.priorCatalog, line.catalog) &&
          line.resolution === 'MANUAL_SUBSTITUTION',
        BAD_LINE,
      );
      break;
    case 'MARK_UNRESOLVED':
      check(witness.priorCatalog !== null && line.catalog === null, BAD_LINE);
      break;
  }
}

function changeLine(
  line: TechnicalLine,
  change: LineChange,
  ctx: TechnicalContext,
  catalog: ReadonlyMap<string, CatalogMatch>,
): TechnicalLine {
  shape(
    change,
    [
      'row',
      'kind',
      'selectedProductId',
      'selectedRevisionId',
      'quantityDecimal',
      'unitLiteral',
      'technicalNote',
      'reason',
      'manualRef',
    ],
    BAD_CHANGE,
  );
  check(
    same(change.row, line.row) &&
      KINDS.includes(change.kind) &&
      ref(change.manualRef) &&
      plain(change.reason) &&
      fieldsValid(change) &&
      (line.lastManualChange === null ||
        ctx.atMs >= line.lastManualChange.atMs),
    BAD_CHANGE,
  );
  let target = line.catalog;
  let resolution = line.resolution;
  if (change.kind === 'TECHNICAL_EDIT') {
    check(
      change.selectedProductId === (target?.productId ?? null) &&
        change.selectedRevisionId === (target?.revisionId ?? null),
      'TECHNICAL_EDIT_CANNOT_CHANGE_IDENTITY',
    );
  } else {
    check(
      ctx.actorId === ctx.responsibleEngineerId,
      'RESPONSIBLE_ENGINEER_REQUIRED',
    );
    if (change.kind === 'MARK_UNRESOLVED') {
      check(
        change.selectedProductId === null &&
          change.selectedRevisionId === null &&
          target !== null,
        BAD_CHANGE,
      );
      target = null;
      resolution = 'UNRESOLVED';
    } else {
      const selected =
        typeof change.selectedProductId === 'string'
          ? catalog.get(change.selectedProductId)
          : undefined;
      check(
        selected !== undefined &&
          selected.revisionId === change.selectedRevisionId,
        BAD_TARGET,
      );
      if (change.kind === 'MANUAL_IDENTIFICATION')
        check(target === null, 'IDENTITY_ALREADY_PRESENT');
      else
        check(
          target?.productId !== selected.productId,
          'SUBSTITUTION_REQUIRES_DIFFERENT_TARGET',
        );
      target = selected;
      resolution = change.kind;
    }
  }
  const { quantityDecimal, unitLiteral, technicalNote } = change;
  check(
    !same(target, line.catalog) ||
      quantityDecimal !== line.quantityDecimal ||
      unitLiteral !== line.unitLiteral ||
      technicalNote !== line.technicalNote,
    'TECHNICAL_CHANGE_HAS_NO_EFFECT',
  );
  return {
    ...line,
    resolution,
    catalog: target,
    quantityDecimal,
    unitLiteral,
    technicalNote,
    unresolved: unresolved(target, quantityDecimal, unitLiteral),
    lastManualChange: {
      kind: change.kind,
      actorId: ctx.actorId,
      atMs: ctx.atMs,
      manualRef: change.manualRef,
      reason: change.reason,
      priorCatalog: line.catalog,
    },
  };
}

export function applyTechnicalChanges(
  current: readonly TechnicalLine[],
  changes: readonly LineChange[],
  matching: MatchingResult,
  context: TechnicalContext,
  liveTargets: readonly CatalogMatch[] = [],
  historicalPrior: ReadonlySet<string> = new Set(),
): readonly TechnicalLine[] {
  check(
    Array.isArray(current) &&
      current.length <= MAX_CANDIDATES &&
      Array.isArray(changes) &&
      changes.length > 0 &&
      changes.length <= current.length,
    BAD_CHANGE,
  );
  canonicalDigest(context);
  shape(context, ['actorId', 'responsibleEngineerId', 'atMs'], BAD_CHANGE);
  check(
    ref(context.actorId) &&
      ref(context.responsibleEngineerId) &&
      time(context.atMs),
    BAD_CHANGE,
  );
  canonicalDigest(current);
  canonicalDigest(changes);
  const plan = proposeDuplicates(matching); // Full source, evidence, catalog and projection replay.
  const baseline = project(plan, matching);
  check(baseline.length === current.length, BAD_LINE);
  const catalog = new Map(availableCatalog(matching));
  // Add only explicitly named, separately verified target records supplied by
  // the trusted isolated server. The immutable source matching snapshot stays
  // unchanged. The fixture callers supply no additional targets.
  check(liveTargets.length <= MAX_CANDIDATES, BAD_TARGET);
  for (const target of liveTargets) {
    canonicalDigest(target);
    check(
      ref(target.productId) &&
        ref(target.revisionId) &&
        ref(target.confirmationRef) &&
        target.identity &&
        ref(target.identity.brandId) &&
        plain(target.identity.manufacturerName) &&
        plain(target.identity.originalPartNumber),
      BAD_TARGET,
    );
    check(
      !catalog.has(target.productId) ||
        same(catalog.get(target.productId), target),
      BAD_TARGET,
    );
    catalog.set(target.productId, target);
  }
  const editByOrdinal = new Map<number, LineChange>();
  for (const change of changes) {
    const ordinal = change?.row?.ordinal;
    check(
      Number.isSafeInteger(ordinal) &&
        ordinal > 0 &&
        !editByOrdinal.has(ordinal),
      BAD_CHANGE,
    );
    editByOrdinal.set(ordinal, change);
  }
  const updated = current.map((line, i) => {
    checkCurrent(line, baseline[i]!, catalog, historicalPrior);
    const change = editByOrdinal.get(line.row.ordinal);
    if (!change) return line;
    editByOrdinal.delete(line.row.ordinal);
    return changeLine(line, change, context, catalog);
  });
  check(editByOrdinal.size === 0, BAD_CHANGE);
  canonicalDigest(updated);
  return immutableCopy(updated);
}
