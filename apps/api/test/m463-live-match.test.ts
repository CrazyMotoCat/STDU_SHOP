import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  buildMatchProjection,
  type MatchContext,
  type MatchCommand,
} from '../src/specifications/live-match.js';
import { ungroup } from '../src/specifications/specification-grouping.js';
import type {
  SourceExtraction,
  CatalogRecord,
} from '../src/specifications/specification-match-types.js';
import { canonicalDigest } from '../src/specifications/specification-match-types.js';
import {
  decisionCommand,
  selectionCommand,
  specificationVersion,
} from '../src/specifications/specifications.dto.js';
import { strictJson } from '../src/content/json.js';

const fixture = (
  JSON.parse(
    readFileSync(
      new URL('./fixtures/m46-persistence-extraction.json', import.meta.url),
      'utf8',
    ),
  ) as Array<{ name: string; extraction: SourceExtraction }>
).find((f) => f.name === 'positive')!;
function catalog(
  name: string,
  modification: string | null,
  productId: string,
): CatalogRecord {
  const identity = {
    brandId: randomUUID(),
    manufacturerName: name,
    originalPartNumber: 'MX17',
    modification,
  };
  return {
    productId,
    publishedRevisionId: randomUUID(),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: identity,
    identityConfirmed: true,
    confirmationRef: randomUUID(),
  };
}
// The live DB's catalog_for_skus JSON aggregates records ORDER BY id.
// UUIDv4 strings emitted by PostgreSQL are lowercase hexadecimal; this is the
// same order used by matching when it retains its canonical snapshot.
function orderedRecords(...records: CatalogRecord[]) {
  return records.sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
}
function sample(extraction = fixture.extraction) {
  const run = randomUUID(),
    actor = randomUUID(),
    // Deliberately create the higher UUID first. An unsorted fixture would
    // deterministically disagree with the restored snapshot's exact digest.
    product = catalog(
      'Synthetic Manufacturer A',
      null,
      'f0000000-0000-4000-8000-000000000001',
    ),
    other = catalog(
      'Synthetic Manufacturer B',
      'B2',
      '10000000-0000-4000-8000-000000000002',
    );
  const ctx: MatchContext = {
    inquiryVersion: 4,
    catalog: {
      snapshot: {
        snapshotId: 'catalog:' + randomUUID(),
        records: orderedRecords(product, other),
      },
      facts: [],
    },
    choices: [],
    previous: null,
    extraction,
  };
  let revision = 0;
  const build = (
    kind: MatchCommand['kind'],
    body: Record<string, unknown>,
    req = randomUUID(),
  ) => {
    const result = buildMatchProjection(run, req, actor, ctx, {
      kind,
      body,
      expectedVersion: revision,
      expectedPlanId: ctx.previous?.planId ?? null,
    });
    revision++;
    ctx.previous = {
      planId: randomUUID(),
      version: revision,
      projection: result.projection,
    };
    if (result.decision) {
      const old = ctx.choices.filter(
        (d) => d.ordinal !== result.decision!.ordinal,
      );
      ctx.choices = [...old, result.decision];
    }
    return result;
  };
  const identify = (ordinal: number, p = product) => {
    const row = ungroup(ctx.previous!.projection.plan).rows.find(
      (r) => r.ref.ordinal === ordinal,
    )!;
    return {
      ordinal,
      rowDigest: row.ref.candidateDigest,
      kind: 'MANUAL_IDENTIFICATION',
      productId: p.productId,
      revisionId: p.publishedRevisionId,
      modificationEvidence:
        p.rootIdentity.modification === null ? 'CONFIRMED_NONE' : 'SPECIFIED',
      confirmedUnitLiteral: 'pcs',
      reason: 'Synthetic identity manually confirmed',
    };
  };
  return { run, actor, ctx, product, other, build, identify };
}
describe('M4.6.3 live catalog adapter; synthetic candidate domain only, no grant/approval', () => {
  it('one eligible exact SKU alone never proves identity', () => {
    const { ctx, product, build } = sample();
    ctx.catalog.snapshot = { snapshotId: 'single', records: [product] };
    const plan = build('REFRESH', {}).projection.plan;
    expect(
      ungroup(plan)
        .rows.filter((r) => r.candidate.row_kind === 'DATA')
        .map((r) => r.status),
    ).toEqual(['NEEDS_MANUAL_REVIEW', 'NEEDS_MANUAL_REVIEW']);
    expect(plan.groups).toEqual([]);
  });
  it('binds two manual identity decisions to exact product/revision then groups and restores without row loss', () => {
    const { build, identify, ctx, product, actor } = sample();
    build('REFRESH', {});
    const firstKey = randomUUID(),
      first = build('MANUAL_IDENTIFICATION', identify(2), firstKey);
    expect(first.decision?.evidence?.confirmationRef).toBe(
      actor + ':' + firstKey,
    );
    const second = build('MANUAL_IDENTIFICATION', identify(3));
    const group = second.projection.plan.groups[0]!;
    expect(group.catalog.productId).toBe(product.productId);
    expect(group.quantityDecimal).toBe('3.375');
    expect(group.members.map((m) => m.ref.ordinal)).toEqual([2, 3]);
    const digest = canonicalDigest(ungroup(second.projection.plan));
    expect(
      build('GROUP', { groupId: group.id }).projection.selectedGroupIds,
    ).toEqual([group.id]);
    expect(
      build('UNGROUP', { groupId: group.id }).projection.selectedGroupIds,
    ).toEqual([]);
    expect(canonicalDigest(ungroup(ctx.previous!.projection.plan))).toBe(
      digest,
    );
    const body = {
      ...identify(3),
      kind: 'MARK_UNRESOLVED',
      productId: null,
      revisionId: null,
      modificationEvidence: null,
      confirmedUnitLiteral: null,
      reason: 'Synthetic uncertainty',
    };
    const unresolved = build('MARK_UNRESOLVED', body);
    expect(unresolved.projection.plan.groups).toHaveLength(0);
    expect(ungroup(unresolved.projection.plan).rows[2]?.status).toBe(
      'NEEDS_MANUAL_REVIEW',
    );
    expect(ungroup(unresolved.projection.plan).rows[2]?.candidate).toEqual(
      fixture.extraction.candidates[2],
    );
    expect(second.projection.plan.groups[0]?.quantityDecimal).toBe('3.375');
  });
  it('refuses noncanonical or changed trusted snapshots on reversible group commands', () => {
    const { ctx, build, identify, product, other } = sample();
    const original = ctx.catalog.snapshot;
    expect(original.records.map((r) => r.productId)).toEqual([
      other.productId,
      product.productId,
    ]);
    build('REFRESH', {});
    build('MANUAL_IDENTIFICATION', identify(2));
    const { id } = build('MANUAL_IDENTIFICATION', identify(3)).projection.plan
      .groups[0]!;
    // An adapter input which violates the database's canonical order must not
    // weaken the exact snapshot check, even if its record set is unchanged.
    ctx.catalog.snapshot = {
      ...original,
      records: [...original.records].reverse(),
    };
    expect(() => build('GROUP', { groupId: id })).toThrow(
      'SPECIFICATION_MATCH_COMMAND_INVALID',
    );
    // Even retaining the snapshot identifier cannot hide a changed fact.
    ctx.catalog.snapshot = {
      ...original,
      records: orderedRecords(
        { ...product, publishedRevisionId: randomUUID() },
        other,
      ),
    };
    expect(() => build('GROUP', { groupId: id })).toThrow(
      'SPECIFICATION_MATCH_COMMAND_INVALID',
    );
    ctx.catalog.snapshot = original;
    expect(build('GROUP', { groupId: id }).projection.selectedGroupIds).toEqual(
      [id],
    );
    ctx.catalog.snapshot = { ...original, snapshotId: 'stale-catalogue' };
    expect(() => build('UNGROUP', { groupId: id })).toThrow(
      'SPECIFICATION_MATCH_COMMAND_INVALID',
    );
    ctx.catalog.snapshot = original;
    expect(
      build('UNGROUP', { groupId: id }).projection.selectedGroupIds,
    ).toEqual([]);
  });
  it('rejects forged row, unit, catalogue revision, and unknown modification; stale revision is never auto-followed', () => {
    const { build, identify, other, ctx, product } = sample();
    build('REFRESH', {});
    const valid = identify(2);
    for (const body of [
      { ...valid, rowDigest: '0'.repeat(64) },
      { ...valid, confirmedUnitLiteral: 'kg' },
      { ...valid, revisionId: other.publishedRevisionId },
      { ...valid, modificationEvidence: 'UNKNOWN' },
      { ...valid, productId: randomUUID() },
    ])
      expect(() => build('MANUAL_IDENTIFICATION', body)).toThrow();
    build('MANUAL_IDENTIFICATION', valid);
    ctx.catalog.snapshot = {
      snapshotId: 'republished',
      records: orderedRecords(
        { ...product, publishedRevisionId: randomUUID() },
        other,
      ),
    };
    const refreshed = build('REFRESH', {});
    expect(ungroup(refreshed.projection.plan).rows[1]?.status).toBe(
      'NEEDS_MANUAL_REVIEW',
    );
    expect(() => build('MANUAL_IDENTIFICATION', valid)).toThrow();
  });
  it('preserves the full exact 193-character decimal sum supported by the domain', () => {
    // Small generated lexical fixture equivalent to the pinned CSV parser output.
    const text = 'sku,quantity,unit\nMX17,1e95,pcs\nMX17,1e-96,pcs\n';
    const extraction = JSON.parse(
      JSON.stringify(fixture.extraction),
    ) as SourceExtraction;
    const rows = extraction.candidates.map((row, i) => {
      if (!i) return row;
      const raw = i === 1 ? '1e95' : '1e-96';
      const qty = i === 1 ? '1' + '0'.repeat(95) : '0.' + '0'.repeat(95) + '1';
      return {
        ...row,
        original_text: 'MX17,' + raw + ',pcs\n',
        original_cells: row.original_cells.map((c, j) =>
          j === 1 ? { ...c, value: raw } : c,
        ),
        parsed_fields: { ...row.parsed_fields, quantity_decimal: qty },
      };
    });
    const { build, identify } = sample({
      ...extraction,
      original: {
        format: 'CSV',
        sha256: createHash('sha256').update(text).digest('hex'),
        size_bytes: Buffer.byteLength(text),
      },
      candidates: rows,
    });
    build('REFRESH', {});
    build('MANUAL_IDENTIFICATION', identify(2));
    const value = build('MANUAL_IDENTIFICATION', identify(3)).projection.plan
      .groups[0]?.quantityDecimal;
    expect(value).toBe('1' + '0'.repeat(95) + '.' + '0'.repeat(95) + '1');
    expect(value?.length).toBe(193);
  });
  it('strict command input denies duplicates, arbitrary fields and unquoted versions', () => {
    expect(() =>
      strictJson(Buffer.from('{"selected":true,"selected":false}')),
    ).toThrow();
    expect(() =>
      selectionCommand({ selected: true, approval: true }),
    ).toThrow();
    expect(() =>
      decisionCommand({ ordinal: 2, kind: 'MANUAL_SUBSTITUTION' }),
    ).toThrow();
    expect(() => specificationVersion('1')).toThrow();
    expect(specificationVersion('"0"')).toBe(0);
  });
});
