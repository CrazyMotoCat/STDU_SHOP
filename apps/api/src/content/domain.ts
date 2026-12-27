import { isDeepStrictEqual } from 'node:util';
import { StaffError } from '../identity/errors.js';
import {
  assure,
  fitsNamed,
  invalid,
  nonblank,
  storedInvalid,
} from './shapes.js';
export type Kind = 'SERVICE' | 'PANEL' | 'ARTICLE' | 'CASE';
type Common = {
  kind: Kind;
  title: string;
  description: string;
  sortOrder: number;
  seoTitle: string | null;
  seoDescription: string | null;
};
type Sections = {
  inputs: string[];
  items: { title: string; description: string }[];
  options: string[];
  documents: string[];
};
export type Reference =
  | { kind: 'PART_NUMBER'; partNumber: string }
  | { kind: 'PRODUCT'; productSlug: string };
type Line<R> = { name: string; quantity: string; unit: string; reference: R };
export type Payload = Common &
  (
    | ({
        kind: 'SERVICE';
        overviewIntro: string;
        overviewBullets: string[];
      } & Sections)
    | ({
        kind: 'PANEL';
        panelMode: 'DIRECTION' | 'STANDARD';
        bom: Line<Reference>[];
      } & Sections)
    | {
        kind: 'ARTICLE';
        introduction: string;
        explanation: string;
        conclusions: string;
        recommendations: string[];
      }
    | {
        kind: 'CASE';
        objectDescription: string;
        task: string;
        workPerformed: string;
        result: string;
      }
  );
export type Create = {
  slug: string;
  payload: Payload;
  sourceReference: string | null;
};
export type Save = {
  expectedVersion: number;
  payload: Payload;
  sourceReference: string | null;
};
export type Publish = {
  expectedVersion: number;
  draftRevisionId: string;
  ownerApprovalReference: string;
  confirmFactsAndRights: true;
  engineeringApprovalReference: string | null;
};
export type Withdraw = {
  expectedVersion: number;
  publishedRevisionId: string;
  reason: 'OWNER_REQUESTED' | 'CONTENT_CORRECTION' | 'RIGHTS_REVOKED';
};
const typeBound: Readonly<Record<string, Kind>> = {
  automation: 'PANEL',
  monitoring: 'PANEL',
  distribution: 'PANEL',
  'building-systems': 'PANEL',
  design: 'SERVICE',
  programming: 'SERVICE',
  commissioning: 'SERVICE',
};
const roots: Record<Kind, string> = {
  SERVICE: 'engineering',
  PANEL: 'panels',
  ARTICLE: 'articles',
  CASE: 'cases',
};
export const canonicalPath = (kind: Kind, slug: string) =>
  '/' + roots[kind] + '/' + slug;
export function validSlug(v: unknown, kind?: Kind): v is string {
  return (
    typeof v === 'string' &&
    fitsNamed('ContentSlug', v) &&
    (!kind || !Object.hasOwn(typeBound, v) || typeBound[v] === kind)
  );
}
export function input<T>(shape: string, v: unknown): T {
  assure(shape, v);
  return v as T;
}
export function checkCreate(value: unknown) {
  const c = input<Create>('CreateContentPage', value);
  if (!validSlug(c.slug, c.payload.kind)) invalid();
  return c;
}
export function storedPayload(
  v: unknown,
  kind: Kind,
  order: number,
  schemaVersion: number,
): Payload {
  if (schemaVersion !== 1) storedInvalid();
  assure('DraftPayload', v, storedInvalid);
  const p = v as Payload;
  if (p.kind !== kind || p.sortOrder !== order) storedInvalid();
  return p;
}
export function productSlugs(p: Payload) {
  return p.kind !== 'PANEL'
    ? []
    : [
        ...new Set(
          p.bom.flatMap(({ reference: r }) =>
            r.kind === 'PRODUCT' ? [r.productSlug] : [],
          ),
        ),
      ].sort();
}
type Issue = {
  field: string;
  code:
    | 'REQUIRED_TEXT'
    | 'REQUIRED_LIST'
    | 'SOURCE_REQUIRED'
    | 'BOM_REQUIRED'
    | 'PRODUCT_NOT_PUBLISHED';
};
export function reviewIssues(
  p: Payload,
  source: string | null,
  visible: ReadonlySet<string>,
): Issue[] {
  const issues: Issue[] = [];
  const add = (field: string, code: Issue['code']) => {
    if (issues.length < 100) issues.push({ field, code });
  };
  const must = (field: string, v: string) => {
    if (!nonblank(v)) add(field, 'REQUIRED_TEXT');
  };
  const items = (field: string, v: unknown[]) => {
    if (!v.length) add(field, 'REQUIRED_LIST');
  };
  must('title', p.title);
  must('description', p.description);
  if (source === null) add('sourceReference', 'SOURCE_REQUIRED');
  switch (p.kind) {
    case 'SERVICE':
      items('inputs', p.inputs);
      items('items', p.items);
      must('overviewIntro', p.overviewIntro);
      items('overviewBullets', p.overviewBullets);
      break;
    case 'PANEL':
      items('inputs', p.inputs);
      items('items', p.items);
      if (p.panelMode === 'STANDARD' && !p.bom.length)
        add('bom', 'BOM_REQUIRED');
      p.bom.forEach(({ reference: r }, i) => {
        if (r.kind === 'PRODUCT' && !visible.has(r.productSlug))
          add('bom[' + i + '].reference', 'PRODUCT_NOT_PUBLISHED');
      });
      break;
    case 'ARTICLE':
      must('introduction', p.introduction);
      must('explanation', p.explanation);
      must('conclusions', p.conclusions);
      break;
    case 'CASE':
      must('objectDescription', p.objectDescription);
      must('task', p.task);
      must('workPerformed', p.workPerformed);
      must('result', p.result);
      break;
  }
  return issues;
}
export function publishable(
  p: Payload,
  source: string | null,
  visible: ReadonlySet<string>,
  cmd: Publish,
) {
  const standard = p.kind === 'PANEL' && p.panelMode === 'STANDARD';
  if (!standard && cmd.engineeringApprovalReference !== null) invalid();
  if (
    (standard && cmd.engineeringApprovalReference === null) ||
    reviewIssues(p, source, visible).length
  )
    throw new StaffError('PUBLICATION_NOT_READY');
}
// Deliberate field-level projection from a validated revision, never spread a DB row or a stored payload.
export function project(p: Payload, visible: ReadonlySet<string>) {
  const common = {
    kind: p.kind,
    title: p.title,
    description: p.description,
    sortOrder: p.sortOrder,
    seoTitle: p.seoTitle,
    seoDescription: p.seoDescription,
  };
  if (p.kind === 'ARTICLE')
    return {
      ...common,
      introduction: p.introduction,
      explanation: p.explanation,
      conclusions: p.conclusions,
      recommendations: [...p.recommendations],
    };
  if (p.kind === 'CASE')
    return {
      ...common,
      objectDescription: p.objectDescription,
      task: p.task,
      workPerformed: p.workPerformed,
      result: p.result,
    };
  const sections = {
    inputs: [...p.inputs],
    items: p.items.map(({ title, description }) => ({ title, description })),
    options: [...p.options],
    documents: [...p.documents],
  };
  if (p.kind === 'SERVICE')
    return {
      ...common,
      ...sections,
      overviewIntro: p.overviewIntro,
      overviewBullets: [...p.overviewBullets],
    };
  return {
    ...common,
    ...sections,
    panelMode: p.panelMode,
    bom: p.bom.map(({ name, quantity, unit, reference: r }) => ({
      name,
      quantity,
      unit,
      reference:
        r.kind === 'PART_NUMBER'
          ? { kind: 'PART_NUMBER', partNumber: r.partNumber }
          : visible.has(r.productSlug)
            ? { kind: 'PRODUCT', productSlug: r.productSlug }
            : { kind: 'UNAVAILABLE' },
    })),
  };
}
export function publicSummary(p: Payload, slug: string) {
  const common = {
    kind: p.kind,
    slug,
    canonicalPath: canonicalPath(p.kind, slug),
    title: p.title,
    description: p.description,
    sortOrder: p.sortOrder,
  };
  return p.kind === 'SERVICE'
    ? {
        ...common,
        overviewIntro: p.overviewIntro,
        overviewBullets: [...p.overviewBullets],
      }
    : common;
}
export function changed(
  previous: { payload: Payload; sourceReference: string | null } | null,
  next: { payload: Payload; sourceReference: string | null },
) {
  const n = next.payload as Record<string, unknown>,
    old = previous?.payload as Record<string, unknown> | undefined;
  const names = Object.keys(n).filter(
    (key) =>
      key !== 'kind' &&
      (!old ||
        !isDeepStrictEqual(structuredClone(n[key]), structuredClone(old[key]))),
  );
  if (!previous || previous.sourceReference !== next.sourceReference)
    names.push('sourceReference');
  return names.sort();
}
export type PageState =
  | 'DRAFT_ONLY'
  | 'PUBLISHED_WITH_DRAFT'
  | 'PUBLISHED'
  | 'WITHDRAWN'
  | 'WITHDRAWN_WITH_DRAFT';
export function state(
  draft: string | null,
  published: string | null,
  ever: boolean,
): PageState {
  if (published) return draft ? 'PUBLISHED_WITH_DRAFT' : 'PUBLISHED';
  if (draft) return ever ? 'WITHDRAWN_WITH_DRAFT' : 'DRAFT_ONLY';
  if (!ever) storedInvalid();
  return 'WITHDRAWN';
}
export function expectPointer(current: string | null, supplied: string) {
  if (current === null) throw new StaffError('INVALID_STATE_TRANSITION');
  if (current !== supplied.toLowerCase())
    throw new StaffError('VERSION_CONFLICT');
}
export function nextVersion(n: number) {
  if (n >= 2147483647) throw new StaffError('INVALID_STATE_TRANSITION');
  return n + 1;
}
