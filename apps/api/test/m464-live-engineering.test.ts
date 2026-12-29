import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { initializeTechnicalLines } from '../src/specifications/engineering-technical-lines.js';
import {
  buildLiveEngineeringLines,
  type EngineeringContext,
} from '../src/specifications/live-engineering.js';
import { engineeringCommand } from '../src/specifications/engineering.dto.js';
import {
  buildMatchProjection,
  type MatchContext,
} from '../src/specifications/live-match.js';
import { ungroup } from '../src/specifications/specification-grouping.js';
import {
  canonicalDigest,
  type SourceExtraction,
  type CatalogMatch,
  type CatalogRecord,
} from '../src/specifications/specification-match-types.js';
const source = (
  JSON.parse(
    readFileSync(
      new URL('./fixtures/m46-persistence-extraction.json', import.meta.url),
      'utf8',
    ),
  ) as Array<{ name: string; extraction: SourceExtraction }>
).find((f) => f.name === 'positive')!.extraction;
const record = (sku: string): CatalogRecord => {
  const identity = {
    brandId: randomUUID(),
    manufacturerName: 'Synthetic maker',
    originalPartNumber: sku,
    modification: null,
  };
  return {
    productId: randomUUID(),
    publishedRevisionId: randomUUID(),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: identity,
    identityConfirmed: true,
    confirmationRef: randomUUID(),
  };
};
const target = (sku: string): CatalogMatch => {
  const r = record(sku);
  return {
    productId: r.productId,
    revisionId: r.publishedRevisionId!,
    confirmationRef: r.confirmationRef!,
    identity: r.rootIdentity as CatalogMatch['identity'],
  };
};
function fixture() {
  const run = randomUUID(),
    actor = randomUUID(),
    p = record('MX17'),
    ctx: MatchContext = {
      inquiryVersion: 1,
      catalog: { snapshot: { snapshotId: 'fixture', records: [p] }, facts: [] },
      choices: [],
      previous: null,
      extraction: source,
    };
  let b = buildMatchProjection(run, randomUUID(), actor, ctx, {
    kind: 'REFRESH',
    expectedVersion: 0,
    expectedPlanId: null,
    body: {},
  });
  for (const ordinal of [2, 3]) {
    const row = ungroup(b.projection.plan).rows.find(
      (r) => r.ref.ordinal === ordinal,
    )!;
    b = buildMatchProjection(run, randomUUID(), actor, ctx, {
      kind: 'MANUAL_IDENTIFICATION',
      expectedVersion: 0,
      expectedPlanId: null,
      body: {
        ordinal,
        rowDigest: row.ref.candidateDigest,
        kind: 'MANUAL_IDENTIFICATION',
        productId: p.productId,
        revisionId: p.publishedRevisionId,
        modificationEvidence: 'CONFIRMED_NONE',
        confirmedUnitLiteral: 'pcs',
        reason: 'Synthetic identity',
      },
    });
    ctx.choices.push(b.decision!);
  }
  const initial = initializeTechnicalLines(b.projection.plan),
    line = initial.lines[0]!,
    alternative = target('ALT17');
  const context: EngineeringContext = {
    atMs: Date.now(),
    plan: b.projection.plan,
    baseline: initial.lines,
    targets: [{ match: line.catalog! }, { match: alternative }],
    reset: false,
    blockingWarnings: [...initial.blockingSourceWarnings].sort(),
    engineerId: actor,
  };
  const edit = {
    ordinal: line.row.ordinal,
    rowDigest: line.row.candidateDigest,
    kind: 'MANUAL_SUBSTITUTION' as const,
    productId: alternative.productId,
    revisionId: alternative.revisionId,
    quantityDecimal: '1.2300',
    unitLiteral: 'pcs',
    technicalNote: 'Reasoned technical note',
    reason: 'Explicit substitute',
  };
  const body = {
    kind: 'REVISE' as const,
    planId: randomUUID(),
    revisionDigest: 'a'.repeat(64),
    reason: 'Review change',
    resetSource: false,
    changes: [edit],
  };
  return { actor, context, body, line, alternative };
}
describe('isolated R1-013 exact technical projection, no persisted authority fixture', () => {
  it('manual different-SKU target only from exact independently verified facts; leaves source row and group untouched', () => {
    const { actor, context, body, line, alternative } = fixture(),
      before = canonicalDigest(context.plan);
    const projected = buildLiveEngineeringLines(
      context,
      body,
      actor,
      randomUUID(),
    )!;
    expect(projected[0]).toMatchObject({
      catalog: alternative,
      row: line.row,
      originGroupId: line.originGroupId,
      quantityDecimal: '1.2300',
      lastManualChange: {
        priorCatalog: line.catalog,
        actorId: actor,
        reason: body.changes[0]!.reason,
      },
    });
    expect(projected[1]).toEqual(context.baseline[1]);
    expect(canonicalDigest(context.plan)).toBe(before);
  });
  it('rejects forged row, stale target, wrong actor and mismatched source inventory', () => {
    const { actor, context, body } = fixture(),
      req = randomUUID();
    expect(() =>
      buildLiveEngineeringLines({ ...context, targets: [] }, body, actor, req),
    ).toThrow();
    expect(() =>
      buildLiveEngineeringLines(
        { ...context, blockingWarnings: ['FORGED'] },
        body,
        actor,
        req,
      ),
    ).toThrow();
    expect(() =>
      buildLiveEngineeringLines(context, body, randomUUID(), req),
    ).toThrow();
    expect(() =>
      buildLiveEngineeringLines(
        context,
        {
          ...body,
          changes: [{ ...body.changes[0]!, rowDigest: 'f'.repeat(64) }],
        },
        actor,
        req,
      ),
    ).toThrow();
    expect(() =>
      buildLiveEngineeringLines(
        context,
        {
          ...body,
          changes: [{ ...body.changes[0]!, revisionId: randomUUID() }],
        },
        actor,
        req,
      ),
    ).toThrow();
  });
  it('historical prior target can be retired without becoming available as a new choice', () => {
    const { actor, context, body, alternative } = fixture(),
      first = buildLiveEngineeringLines(context, body, actor, randomUUID())!;
    const newer = target('ALT18');
    const intermediate = buildLiveEngineeringLines(
      {
        ...context,
        baseline: first,
        targets: [{ match: alternative }, { match: newer }],
        atMs: context.atMs + 1,
      },
      {
        ...body,
        changes: [
          {
            ...body.changes[0]!,
            productId: newer.productId,
            revisionId: newer.revisionId,
            reason: 'Manual second target',
          },
        ],
      },
      actor,
      randomUUID(),
    )!;
    const updated = buildLiveEngineeringLines(
      {
        ...context,
        baseline: intermediate,
        targets: [{ match: newer }],
        atMs: context.atMs + 2,
      },
      {
        ...body,
        changes: [
          {
            ...body.changes[0]!,
            kind: 'TECHNICAL_EDIT',
            productId: newer.productId,
            revisionId: newer.revisionId,
            quantityDecimal: '2.34',
          },
        ],
      },
      actor,
      randomUUID(),
    )!;
    expect(updated[0]?.lastManualChange?.priorCatalog).toEqual(newer);
    expect(updated[0]?.catalog).toEqual(newer);
    expect(() =>
      buildLiveEngineeringLines(
        {
          ...context,
          baseline: intermediate,
          targets: [{ match: newer }],
          atMs: context.atMs + 3,
        },
        body,
        actor,
        randomUUID(),
      ),
    ).toThrow();
  });
  it('rejects fake approval in general command route, caller authority, nonpositive or numeric quantities, invisible/formula units and duplicate row edits', () => {
    const { body } = fixture(),
      approve = {
        kind: 'APPROVE',
        planId: body.planId,
        revisionDigest: body.revisionDigest,
        reason: 'Explicit review',
      };
    expect(() => engineeringCommand(approve, false)).toThrow();
    expect(engineeringCommand(approve, true)).toEqual(approve);
    expect(() =>
      engineeringCommand({ ...approve, actorId: randomUUID() }, true),
    ).toThrow();
    expect(() => engineeringCommand(body, true)).toThrow();
    expect(engineeringCommand(body, false)).toEqual(body);
    for (const field of [
      { quantityDecimal: 0 },
      { quantityDecimal: '0.00' },
      { quantityDecimal: '1e2' },
      { unitLiteral: '\u200b=1' },
      { unitLiteral: '\u00a0=1' },
      { unitLiteral: '\u202eabc' },
      { kind: 'MANUAL_IDENTIFICATION', productId: null, revisionId: null },
    ]) {
      expect(() =>
        engineeringCommand(
          { ...body, changes: [{ ...body.changes[0]!, ...field }] },
          false,
        ),
      ).toThrow();
    }
    expect(() =>
      engineeringCommand(
        { ...body, changes: [body.changes[0], body.changes[0]] },
        false,
      ),
    ).toThrow();
  });
});
