import {
  applyTechnicalChanges,
  initializeTechnicalLines,
} from './engineering-technical-lines.js';
import type {
  TechnicalLine,
  LineChange,
  LineChangeKind,
} from './engineering-line-types.js';
import type { DuplicatePlan } from './specification-grouping.js';
import {
  canonicalDigest,
  type CatalogMatch,
} from './specification-match-types.js';

export type EngineeringChangeBody = Readonly<{
  ordinal: number;
  rowDigest: string;
  kind: LineChangeKind;
  productId: string | null;
  revisionId: string | null;
  quantityDecimal: string | null;
  unitLiteral: string | null;
  technicalNote: string | null;
  reason: string;
}>;
type Base = Readonly<{ planId: string; revisionDigest: string | null }>;
export type EngineeringCommandBody =
  | (Base &
      Readonly<{
        kind: 'CREATE' | 'SUBMIT' | 'RETURN' | 'APPROVE';
        reason: string;
      }>)
  | (Base &
      Readonly<{
        kind: 'REVISE';
        reason: string;
        resetSource: boolean;
        changes: readonly EngineeringChangeBody[];
      }>)
  | (Base &
      Readonly<{
        kind: 'ADD_DISCUSSION';
        discussionKind: 'COMMENT' | 'QUESTION' | 'REMARK' | 'CHECK_ITEM';
        blocking: boolean;
        ordinal: number | null;
        rowDigest: string | null;
        text: string;
      }>)
  | (Base & Readonly<{ kind: 'RESPOND'; discussionId: string; text: string }>)
  | (Base &
      Readonly<{
        kind: 'RESOLVE_DISCUSSION';
        discussionId: string;
        reason: string;
      }>);

export type EngineeringContext = Readonly<{
  atMs: number;
  plan: DuplicatePlan;
  baseline: readonly TechnicalLine[];
  targets: readonly { match: CatalogMatch }[];
  reset: boolean;
  blockingWarnings: readonly string[];
  engineerId: string;
}>;

/** The DB supplies the immutable current plan, baseline and exact audited
 * catalogue target facts. The browser never supplies a snapshot or authority.
 * The SQL append independently reconstructs the complete projected inventory. */
export function buildLiveEngineeringLines(
  context: EngineeringContext,
  command: EngineeringCommandBody,
  actorId: string,
  requestId: string,
): readonly TechnicalLine[] | null {
  if (command.kind !== 'CREATE' && command.kind !== 'REVISE') return null;
  const source = initializeTechnicalLines(context.plan);
  if (
    canonicalDigest([...source.blockingSourceWarnings].sort()) !==
    canonicalDigest(context.blockingWarnings)
  )
    throw new Error('ENGINEERING_SOURCE_WARNINGS_MISMATCH');
  if (
    context.reset &&
    canonicalDigest(source.lines) !== canonicalDigest(context.baseline)
  )
    throw new Error('ENGINEERING_BASELINE_MISMATCH');
  if (actorId !== context.engineerId)
    throw new Error('ENGINEERING_ACTOR_INVALID');
  const changes: LineChange[] =
    command.kind === 'REVISE'
      ? command.changes.map((edit) => {
          const line = context.baseline.find(
            (item) => item.row.ordinal === edit.ordinal,
          );
          if (!line || line.row.candidateDigest !== edit.rowDigest)
            throw new Error('ENGINEERING_SOURCE_ROW_MISMATCH');
          return {
            row: line.row,
            kind: edit.kind,
            selectedProductId: edit.productId,
            selectedRevisionId: edit.revisionId,
            quantityDecimal: edit.quantityDecimal,
            unitLiteral: edit.unitLiteral,
            technicalNote: edit.technicalNote,
            reason: edit.reason,
            manualRef: actorId + ':' + requestId + ':' + edit.ordinal,
          };
        })
      : [];
  return changes.length
    ? applyTechnicalChanges(
        context.baseline,
        changes,
        source.matching,
        {
          actorId,
          responsibleEngineerId: context.engineerId,
          atMs: context.atMs,
        },
        context.targets.map((t) => t.match),
        new Set(
          context.baseline.flatMap((l) =>
            l.lastManualChange?.priorCatalog
              ? [canonicalDigest(l.lastManualChange.priorCatalog)]
              : [],
          ),
        ),
      )
    : context.baseline;
}
