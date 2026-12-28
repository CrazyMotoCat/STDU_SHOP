import type { CatalogMatch, RowRef } from './specification-match-types.js';

// Synthetic technical projection only. These are not persisted spec-line
// entities, actual catalog links, staff approvals, or transport DTOs.
export type LineResolution =
  | 'UNRESOLVED'
  | 'EXACT_STAGE_PROPOSAL'
  | 'MANUAL_IDENTIFICATION'
  | 'MANUAL_SUBSTITUTION';
export type LineChangeKind =
  | 'TECHNICAL_EDIT'
  | 'MANUAL_IDENTIFICATION'
  | 'MANUAL_SUBSTITUTION'
  | 'MARK_UNRESOLVED';
export type TechnicalLine = Readonly<{
  row: RowRef;
  originGroupId: string | null;
  resolution: LineResolution;
  catalog: CatalogMatch | null;
  quantityDecimal: string | null;
  unitLiteral: string | null;
  technicalNote: string | null;
  unresolved: readonly string[];
  lastManualChange: Readonly<{
    kind: LineChangeKind;
    actorId: string;
    atMs: number;
    manualRef: string;
    reason: string;
    priorCatalog: CatalogMatch | null;
  }> | null;
}>;
export type LineChange = Readonly<{
  row: RowRef;
  kind: LineChangeKind;
  selectedProductId: string | null;
  selectedRevisionId: string | null;
  quantityDecimal: string | null;
  unitLiteral: string | null;
  technicalNote: string | null;
  reason: string;
  manualRef: string;
}>;
export type TechnicalContext = Readonly<{
  actorId: string;
  responsibleEngineerId: string;
  atMs: number;
}>;
