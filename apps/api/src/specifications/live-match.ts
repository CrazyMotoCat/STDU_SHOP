import type { DuplicatePlan } from './specification-grouping.js';
import { proposeDuplicates, ungroup } from './specification-grouping.js';
import { proposeSpecificationMatches } from './specification-matching.js';
import {
  canonicalDigest,
  type CatalogSnapshot,
  type RowIdentityEvidence,
  type SourceExtraction,
} from './specification-match-types.js';

export interface CatalogEvidenceSnapshot {
  snapshot: CatalogSnapshot;
  facts: readonly unknown[];
}
export interface MatchProjection {
  plan: DuplicatePlan;
  selectedGroupIds: readonly string[];
}
export type DecisionKind = 'MANUAL_IDENTIFICATION' | 'MARK_UNRESOLVED';
export type MatchAction = 'REFRESH' | DecisionKind | 'GROUP' | 'UNGROUP';
export interface DecisionBody {
  ordinal: number;
  rowDigest: string;
  kind: DecisionKind;
  productId: string | null;
  revisionId: string | null;
  modificationEvidence: 'SPECIFIED' | 'CONFIRMED_NONE' | null;
  confirmedUnitLiteral: string | null;
  reason: string;
}
export interface MatchCommand {
  kind: MatchAction;
  expectedVersion: number;
  expectedPlanId: string | null;
  body: Record<string, unknown>;
}
export interface StoredDecision {
  kind: DecisionKind;
  ordinal: number;
  productId: string | null;
  revisionId: string | null;
  evidence: RowIdentityEvidence | null;
}
export interface MatchContext {
  inquiryVersion: number;
  catalog: CatalogEvidenceSnapshot;
  choices: StoredDecision[];
  previous: {
    planId: string;
    version: number;
    projection: MatchProjection;
  } | null;
  extraction: SourceExtraction;
}
const denied = () => new Error('SPECIFICATION_MATCH_COMMAND_INVALID');

/** The current trusted database snapshot is the sole catalogue input. The
 * request cannot supply a product projection, source row, evidence or authority. */
export function buildMatchProjection(
  runId: string,
  requestId: string,
  actorId: string,
  context: MatchContext,
  command: MatchCommand,
): { projection: MatchProjection; decision: StoredDecision | null } {
  const snapshot = context.catalog.snapshot;
  if (command.kind === 'GROUP' || command.kind === 'UNGROUP') {
    const before = context.previous?.projection;
    if (!before) throw denied();
    const restored = ungroup(before.plan); // replays entire exact raw inventory
    if (canonicalDigest(restored.snapshot) !== canonicalDigest(snapshot))
      throw denied();
    const id = command.body.groupId;
    if (typeof id !== 'string' || !before.plan.groups.some((g) => g.id === id))
      throw denied();
    const selected = new Set(before.selectedGroupIds);
    if (command.kind === 'GROUP') selected.add(id);
    else selected.delete(id);
    return {
      projection: { plan: before.plan, selectedGroupIds: [...selected].sort() },
      decision: null,
    };
  }
  // Existing immutable manual decisions remain provenance, not timeless links.
  // Never follow a changed published revision, or turn a unique SKU into proof.
  const evidence: RowIdentityEvidence[] = [];
  for (const item of context.choices) {
    if (item.kind !== 'MANUAL_IDENTIFICATION' || !item.evidence) continue;
    const known = snapshot.records.find(
      (c) =>
        c.productId === item.productId &&
        c.publishedRevisionId === item.revisionId,
    );
    if (
      known &&
      known.identityConfirmed &&
      canonicalDigest(known.rootIdentity) ===
        canonicalDigest(item.evidence.identity)
    )
      evidence.push(item.evidence);
  }
  let decision: StoredDecision | null = null;
  if (
    command.kind === 'MANUAL_IDENTIFICATION' ||
    command.kind === 'MARK_UNRESOLVED'
  ) {
    const body = command.body as unknown as DecisionBody;
    const initial = proposeSpecificationMatches(
      runId,
      context.extraction,
      snapshot,
      [],
    );
    const row = initial.rows.find((r) => r.ref.ordinal === body.ordinal);
    if (
      !row ||
      row.candidate.row_kind !== 'DATA' ||
      row.ref.candidateDigest !== body.rowDigest
    )
      throw denied();
    const old = evidence.findIndex((e) => e.row.ordinal === body.ordinal);
    if (old !== -1) evidence.splice(old, 1);
    let proof: RowIdentityEvidence | null = null;
    if (command.kind === 'MANUAL_IDENTIFICATION') {
      const known = snapshot.records.find(
        (c) =>
          c.productId === body.productId &&
          c.publishedRevisionId === body.revisionId,
      );
      if (
        !known ||
        !known.identityConfirmed ||
        !known.activeBrand ||
        known.publicationState !== 'PUBLISHED' ||
        !row.skuCellCoordinate ||
        (known.rootIdentity.modification === null
          ? 'CONFIRMED_NONE'
          : 'SPECIFIED') !== body.modificationEvidence
      )
        throw denied();
      const rawSku = row.candidate.original_cells.find(
        (cell) => cell.coordinate === row.skuCellCoordinate,
      );
      if (
        rawSku?.kind !== 'TEXT' ||
        !rawSku.value ||
        rawSku.value.normalize('NFC').replace(/^ +| +$/g, '') !==
          known.rootIdentity.originalPartNumber
      )
        throw denied();
      const rawUnit = row.candidate.original_cells.find(
        (cell) => cell.coordinate === row.unitCellCoordinate,
      );
      if (
        body.confirmedUnitLiteral !== null &&
        (rawUnit?.kind !== 'TEXT' ||
          rawUnit.value !== body.confirmedUnitLiteral)
      )
        throw denied();
      proof = {
        row: row.ref,
        skuCellCoordinate: row.skuCellCoordinate,
        identity: known.rootIdentity,
        modificationEvidence: body.modificationEvidence!,
        confirmedUnitLiteral: body.confirmedUnitLiteral,
        confirmed: true,
        confirmationRef: actorId + ':' + requestId,
      };
      evidence.push(proof);
    }
    decision = {
      kind: command.kind,
      ordinal: body.ordinal,
      productId: body.productId,
      revisionId: body.revisionId,
      evidence: proof,
    };
  }
  const matching = proposeSpecificationMatches(
    runId,
    context.extraction,
    snapshot,
    evidence,
  );
  if (
    decision?.kind === 'MANUAL_IDENTIFICATION' &&
    matching.rows.find((r) => r.ref.ordinal === decision!.ordinal)?.status !==
      'EXACT_CONFIRMED'
  )
    throw denied();
  const plan = proposeDuplicates(matching);
  if (canonicalDigest(ungroup(plan)) !== canonicalDigest(matching))
    throw denied();
  // Any evidence/catalog change invalidates previous technical grouping
  // selection. Historic plans still retain their previous selection.
  return { projection: { plan, selectedGroupIds: [] }, decision };
}
