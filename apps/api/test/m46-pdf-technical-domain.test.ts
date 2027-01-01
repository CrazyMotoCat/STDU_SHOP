import { describe, expect, it } from 'vitest';
import {
  expectedSealedPdfExtraction,
  PDF_OVERLAP_WARNING,
} from '../src/specification-admission/pdf-candidate-verification.js';
import {
  applyEngineeringCommand,
  createEngineeringHistory,
  replayEngineeringHistory,
  type CreateEngineering,
  type FixtureAssignment,
  type RevisionAction,
} from '../src/specifications/engineering-revision.js';
import { initializeTechnicalLines } from '../src/specifications/engineering-technical-lines.js';
import { buildLiveEngineeringLines } from '../src/specifications/live-engineering.js';
import {
  buildMatchProjection,
  type DecisionBody,
  type MatchCommand,
  type MatchContext,
} from '../src/specifications/live-match.js';
import {
  ungroup,
  type DuplicatePlan,
} from '../src/specifications/specification-grouping.js';
import {
  canonicalDigest,
  type CatalogRecord,
  type MatchRow,
  type SourceExtraction,
} from '../src/specifications/specification-match-types.js';
import {
  proposeSpecificationMatches,
  specificationRowRefs,
} from '../src/specifications/specification-matching.js';
import { decisionCommand } from '../src/specifications/specifications.dto.js';

// Exact staged projection of the two approved sealed synthetic PDF originals.
// These compact digests were independently verified against the actual pinned
// Python sandbox output. This is a Node pure-domain regression, not another
// PDF parser, real scanner/DB grant, technical approval or hosted evidence.
const sealed = [
  {
    pages: 2,
    width: 1,
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    projectionSha:
      '5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2',
  },
  {
    pages: 16,
    width: 2,
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    projectionSha:
      'e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb',
  },
] as const;

type Sealed = (typeof sealed)[number];
const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
function source(fixture: Sealed): SourceExtraction {
  const extraction = expectedSealedPdfExtraction(fixture.sha, fixture.size);
  expect(canonicalDigest(extraction)).toBe(fixture.projectionSha);
  return extraction;
}
function syntheticPublishedProduct(sku: string, n: number): CatalogRecord {
  const identity = {
    brandId: id(1000 + n),
    manufacturerName: 'Synthetic fixture manufacturer',
    originalPartNumber: sku,
    modification: null,
  };
  // In-memory trusted snapshot facts only. No actual product is created.
  return {
    productId: id(2000 + n),
    publishedRevisionId: id(3000 + n),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: identity,
    identityConfirmed: true,
    confirmationRef: id(4000 + n),
  };
}
function matchFixture(fixture: Sealed) {
  const extraction = source(fixture),
    runId = id(1),
    actorId = id(2);
  const data = extraction.candidates.filter((r) => r.row_kind === 'DATA');
  const records = data
    .map((r, i) => syntheticPublishedProduct(r.parsed_fields.sku!, i + 1))
    // Real catalog snapshots are ordered by UUID, not insertion/random order.
    .sort((a, b) => a.productId.localeCompare(b.productId));
  const context: MatchContext = {
    inquiryVersion: 1,
    catalog: {
      snapshot: { snapshotId: 'sealed-pdf-synthetic-catalog', records },
      facts: [],
    },
    choices: [],
    previous: null,
    extraction,
  };
  let version = 0,
    sequence = 10000;
  const build = (
    kind: MatchCommand['kind'],
    body: Record<string, unknown> = {},
  ) => {
    const result = buildMatchProjection(
      runId,
      id(sequence++),
      actorId,
      context,
      {
        kind,
        expectedVersion: version,
        expectedPlanId:
          kind === 'REFRESH' ? null : (context.previous?.planId ?? null),
        body,
      },
    );
    version++;
    context.previous = {
      planId: id(sequence++),
      version,
      projection: result.projection,
    };
    if (result.decision) {
      context.choices = [
        ...context.choices.filter(
          (choice) => choice.ordinal !== result.decision!.ordinal,
        ),
        result.decision,
      ].sort((a, b) => a.ordinal - b.ordinal);
    }
    return result;
  };
  const productFor = (row: MatchRow) =>
    records.find(
      (r) =>
        r.rootIdentity.originalPartNumber === row.candidate.parsed_fields.sku,
    )!;
  const identify = (
    row: MatchRow,
    record = productFor(row),
    unit: string | null = ' pcs',
  ) =>
    ({
      ordinal: row.ref.ordinal,
      rowDigest: row.ref.candidateDigest,
      kind: 'MANUAL_IDENTIFICATION',
      productId: record.productId,
      revisionId: record.publishedRevisionId,
      modificationEvidence: 'CONFIRMED_NONE',
      confirmedUnitLiteral: unit,
      reason: 'Synthetic exact source identity manually confirmed',
    }) satisfies DecisionBody;
  return {
    extraction,
    runId,
    actorId,
    records,
    context,
    build,
    identify,
    productFor,
  };
}

// Explicit synthetic in-memory authority used solely by the detached pure
// engineering event replay. This structure is not an authenticated principal,
// database session or permission and never crosses a live API boundary.
function engineeringEnvelope(
  kind: 'CREATE' | 'SUBMIT' | 'APPROVE',
  plan: DuplicatePlan,
  assignment: FixtureAssignment,
  sequence: number,
  head: string | null,
  revision: string | null,
): CreateEngineering | RevisionAction {
  const commandId = id(50000 + sequence),
    manualRef = 'fixture-manual-' + commandId,
    atMs = sequence * 10 + 100;
  return {
    kind,
    reason: 'Synthetic pure domain review only',
    commandId,
    manualRef,
    atMs,
    manualIntent: true,
    expectedHeadDigest: head,
    expectedRevisionDigest: revision,
    expectedAssignmentVersion: assignment.assignmentVersion,
    authority: {
      actorId: assignment.responsibleEngineerId,
      role: 'ENGINEER',
      scope: 'ASSIGNED',
      ...assignment,
      sourcePlanDigest: canonicalDigest(plan),
      commandId,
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
      evidenceRef: 'fixture-authority-' + commandId,
    },
  } as CreateEngineering | RevisionAction;
}

describe('sealed synthetic PDF technical domain (no live admission or approval)', () => {
  it.each(sealed)(
    '$pages pages: exact physical-order literals, explicit identity, and immutable warning gate',
    (fixture) => {
      const {
        extraction,
        runId,
        actorId,
        records,
        context,
        build,
        identify,
        productFor,
      } = matchFixture(fixture);
      const dataCount = fixture.pages * fixture.width;
      const initial = ungroup(build('REFRESH').projection.plan);
      const refs = specificationRowRefs(runId, extraction);
      expect(initial.rows).toHaveLength(dataCount * 2);
      expect(initial.rows.map((r) => r.ref)).toEqual(refs);
      expect(new Set(refs.map((r) => r.candidateDigest)).size).toBe(
        dataCount * 2,
      );
      expect(initial.rows.filter((r) => r.status === 'NOT_DATA')).toHaveLength(
        dataCount,
      );
      // Even one exact published catalog product per SKU is unsupported as an
      // identity without a separate manually confirmed raw-cell witness.
      expect(
        initial.rows.filter((r) => r.status === 'NEEDS_MANUAL_REVIEW'),
      ).toHaveLength(dataCount);
      expect(
        initial.rows.filter((r) => r.status === 'EXACT_CONFIRMED'),
      ).toEqual([]);
      expect(context.previous!.projection.plan.groups).toEqual([]);
      const skus = new Set<string>();
      for (const [i, row] of initial.rows.entries()) {
        const page = Math.floor(i / (2 * fixture.width)) + 1;
        const line = (i % (2 * fixture.width)) + 1;
        const stream = Math.floor((line - 1) / 2);
        const header = line % 2 === 1;
        const sku = `MX${page + 16}-${stream}`,
          qty = `${page + stream}.125`;
        const original = header
          ? 'SKU | QUANTITY | UNIT'
          : `${sku} | ${qty} | pcs`;
        const sourceRow = extraction.candidates[i]!;
        expect(row.candidate).toEqual(sourceRow);
        expect(row.ref.ordinal).toBe(i + 1);
        expect(row.ref.candidateDigest).toBe(canonicalDigest(sourceRow));
        expect(row.ref.coordinate).toEqual({
          row_start: line,
          row_end: line,
          sheet: null,
          page,
        });
        expect(row.candidate.original_text).toBe(original);
        expect(row.candidate.original_cells).toEqual(
          original.split('|').map((value, col) => ({
            column: col + 1,
            coordinate: `P${page}:L${line}:C${col + 1}`,
            value,
            kind: 'TEXT',
          })),
        );
        expect(row.candidate.row_kind).toBe(header ? 'HEADER' : 'DATA');
        expect(row.candidate.parsed_fields).toEqual({
          name: null,
          sku: header ? null : sku,
          quantity_decimal: header ? null : qty,
          unit: header ? null : 'pcs',
          notes: null,
        });
        if (!header) {
          expect(row.skuCellCoordinate).toBe(`P${page}:L${line}:C1`);
          expect(row.quantityCellCoordinate).toBe(`P${page}:L${line}:C2`);
          expect(row.unitCellCoordinate).toBe(`P${page}:L${line}:C3`);
          expect(row.candidate.original_cells[2]!.value).toBe(' pcs');
          skus.add(sku);
        }
      }
      expect(skus.size).toBe(dataCount); // never manufacture a duplicate in these sealed recipes
      const data = initial.rows.filter((r) => r.candidate.row_kind === 'DATA');
      const first = data[0]!,
        good = identify(first),
        wrong = records.find((r) => r.productId !== good.productId)!;
      expect(decisionCommand(good).confirmedUnitLiteral).toBe(' pcs');
      const before = canonicalDigest(context.previous!.projection);
      for (const malformed of [
        { ...good, confirmedUnitLiteral: 'pcs' },
        { ...good, confirmedUnitLiteral: 'pcs ' },
        { ...good, confirmedUnitLiteral: ' pcs ' },
        { ...good, revisionId: id(9000) },
        {
          ...good,
          productId: wrong.productId,
          revisionId: wrong.publishedRevisionId,
        },
        { ...good, rowDigest: refs[0]!.candidateDigest },
        { ...good, ordinal: 1, rowDigest: refs[0]!.candidateDigest },
      ])
        expect(() => build('MANUAL_IDENTIFICATION', malformed)).toThrow(
          'SPECIFICATION_MATCH_COMMAND_INVALID',
        );
      expect(canonicalDigest(context.previous!.projection)).toBe(before);
      const identityOnly = initializeTechnicalLines(
        build('MANUAL_IDENTIFICATION', identify(first, productFor(first), null))
          .projection.plan,
      ).lines.find((l) => l.row.ordinal === first.ref.ordinal)!;
      expect(identityOnly.catalog?.productId).toBe(good.productId);
      expect(identityOnly.quantityDecimal).toBeNull();
      expect(identityOnly.unitLiteral).toBeNull();
      expect(identityOnly.unresolved).toContain('UNIT_UNCONFIRMED');
      for (const row of data) {
        const result = build('MANUAL_IDENTIFICATION', identify(row));
        expect(result.decision?.evidence).toMatchObject({
          row: row.ref,
          skuCellCoordinate: row.skuCellCoordinate,
          confirmedUnitLiteral: ' pcs',
          confirmed: true,
        });
      }
      const completed = context.previous!.projection.plan;
      const restored = ungroup(completed);
      expect(
        restored.rows.filter((r) => r.status === 'EXACT_CONFIRMED'),
      ).toHaveLength(dataCount);
      expect(restored.rows.filter((r) => r.status === 'NOT_DATA')).toHaveLength(
        dataCount,
      );
      expect(restored.rows.map((r) => r.candidate)).toEqual(
        extraction.candidates,
      );
      expect(restored.rows.map((r) => r.ref)).toEqual(refs);
      expect(completed.groups).toEqual([]);
      expect(completed.untouched).toHaveLength(dataCount * 2);
      expect(
        completed.untouched.filter(
          (r) => r.reason === 'NO_COMPATIBLE_DUPLICATE',
        ),
      ).toHaveLength(dataCount);
      expect(canonicalDigest(restored)).toBe(
        canonicalDigest(
          proposeSpecificationMatches(
            runId,
            extraction,
            context.catalog.snapshot,
            context.choices.map((choice) => choice.evidence!),
          ),
        ),
      );
      for (const kind of ['GROUP', 'UNGROUP'] as const)
        expect(() => build(kind, { groupId: 'f'.repeat(64) })).toThrow(
          'SPECIFICATION_MATCH_COMMAND_INVALID',
        );
      expect(context.previous!.projection.selectedGroupIds).toEqual([]);
      const technical = initializeTechnicalLines(completed);
      expect(technical.lines).toHaveLength(dataCount);
      for (const line of technical.lines) {
        expect(line.catalog).not.toBeNull();
        expect(line.originGroupId).toBeNull();
        expect(line.quantityDecimal).toBe(
          extraction.candidates[line.row.ordinal - 1]!.parsed_fields
            .quantity_decimal,
        );
        expect(line.unitLiteral).toBe(' pcs');
        expect(line.unresolved).toEqual([]);
      }
      const warnings = fixture.width === 2 ? [PDF_OVERLAP_WARNING] : [];
      expect(technical.blockingSourceWarnings).toEqual(warnings);
      const engineer = {
        atMs: 100,
        plan: completed,
        baseline: technical.lines,
        targets: technical.lines.map((l) => ({ match: l.catalog! })),
        reset: true,
        blockingWarnings: [...warnings],
        engineerId: actorId,
      };
      const draftCommand = {
        kind: 'CREATE' as const,
        planId: id(6000),
        revisionDigest: null,
        reason: 'Synthetic technical draft',
      };
      expect(
        buildLiveEngineeringLines(engineer, draftCommand, actorId, id(6001)),
      ).toEqual(technical.lines);
      if (fixture.width === 2)
        expect(() =>
          buildLiveEngineeringLines(
            { ...engineer, blockingWarnings: [] },
            draftCommand,
            actorId,
            id(6002),
          ),
        ).toThrow('ENGINEERING_SOURCE_WARNINGS_MISMATCH');
      const assignment: FixtureAssignment = {
        inquiryId: id(7000),
        managerId: id(7001),
        responsibleEngineerId: actorId,
        assignmentVersion: 1,
      };
      const created = createEngineeringHistory(
        completed,
        assignment,
        engineeringEnvelope(
          'CREATE',
          completed,
          assignment,
          1,
          null,
          null,
        ) as CreateEngineering,
      );
      const submitted = applyEngineeringCommand(
        created,
        engineeringEnvelope(
          'SUBMIT',
          completed,
          assignment,
          2,
          created.headDigest,
          created.projection.currentRevisionDigest,
        ) as RevisionAction,
      );
      expect(submitted.projection.revisions.at(-1)!.status).toBe('IN_REVIEW');
      expect(replayEngineeringHistory(submitted)).toEqual(submitted);
      const approval = engineeringEnvelope(
        'APPROVE',
        completed,
        assignment,
        3,
        submitted.headDigest,
        submitted.projection.currentRevisionDigest,
      ) as RevisionAction;
      if (fixture.width === 2) {
        // All 32 technical lines are fully resolved; overlap remains a distinct,
        // non-overridable source blocker, not a row-resolution problem.
        expect(() => applyEngineeringCommand(submitted, approval)).toThrow(
          'SOURCE_TECHNICAL_REVIEW_BLOCKED',
        );
        expect(submitted.projection.revisions.at(-1)!.approval).toBeNull();
      } else {
        // The unambiguous synthetic 2-page fixture can reach the detached pure
        // APPROVED state. This proves no real approval, authorization or handoff.
        const approved = applyEngineeringCommand(submitted, approval);
        expect(approved.projection.revisions.at(-1)!.status).toBe('APPROVED');
        expect(replayEngineeringHistory(approved)).toEqual(approved);
      }
      expect(canonicalDigest(extraction)).toBe(fixture.projectionSha);
    },
    30_000,
  );
});
