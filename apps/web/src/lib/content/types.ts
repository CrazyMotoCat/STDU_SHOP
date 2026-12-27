// UI-specific narrows of reproducible frozen R1-018 schema.
// Empty BOM is required for DIRECTION. Staff detail explicitly requests REVISIONS.
import type { components } from '@stdu/content-client/schema';
type S = components['schemas'];
export type Kind = S['ContentKind'];
export type State = S['PageState'];
export type Common = Pick<
  S['DraftServicePayload'],
  'title' | 'description' | 'sortOrder' | 'seoTitle' | 'seoDescription'
>;
export type Section = S['SectionItem'];
export type DirectionFields = Pick<
  S['DraftServicePayload'],
  'inputs' | 'items' | 'options' | 'documents'
>;
export type Service = S['DraftServicePayload'];
export type Part = S['PartNumberReference'];
export type Product = S['ProductReference'];
export type Unavailable = S['UnavailableProductReference'];
export type Bom<R = Part | Product> = Omit<S['BomInputItem'], 'reference'> & {
  reference: R;
};
export type PanelDirection = Omit<S['DraftPanelDirectionPayload'], 'bom'> & {
  bom: [];
};
export type PanelStandard<R = Part | Product> = Omit<
  S['DraftPanelStandardPayload'],
  'bom'
> & { bom: Bom<R>[] };
export type Article = S['DraftArticlePayload'];
export type Case = S['DraftCasePayload'];
export type Draft = Service | PanelDirection | PanelStandard | Article | Case;
export type PreviewPayload =
  | Service
  | PanelDirection
  | PanelStandard<Part | Product | Unavailable>
  | Article
  | Case;
export type Receipt = S['StaffPageReceipt'];
export type PageIdentity = Omit<S['StaffPageListItem'], 'title'>;
export type ListItem = S['StaffPageListItem'];
export type RevisionSummary = S['RevisionSummary'];
export type Revision = Omit<S['StaffRevision'], 'payload'> & { payload: Draft };
export type RevisionHistory = S['RevisionHistory'];
export type Detail = Omit<
  S['StaffPageDetail'],
  'latestRevision' | 'publishedRevision' | 'history'
> & {
  latestRevision: Revision;
  publishedRevision: Revision | null;
  history: RevisionHistory;
};
export type Readiness = S['ReadinessIssue'];
export type Preview = Omit<S['StaffDraftPreview'], 'content'> & {
  content: PreviewPayload;
};
export type Create = Omit<S['CreateContentPage'], 'payload'> & {
  payload: Draft;
};
export type Save = Omit<S['SaveContentDraft'], 'payload'> & { payload: Draft };
export type Publish = S['PublishContentPage'];
export type WithdrawReason = S['WithdrawReason'];
export type Withdraw = S['WithdrawContentPage'];
export type PermissionSet = {
  userId: string;
  permissions: string[];
  passwordChangeRequired: boolean;
};
export const KINDS: Record<Kind, string> = {
  SERVICE: 'Услуга',
  PANEL: 'Электрощит',
  ARTICLE: 'Статья',
  CASE: 'Кейс',
};
export const STATES: Record<State, string> = {
  DRAFT_ONLY: 'Не опубликована',
  PUBLISHED: 'На сайте',
  PUBLISHED_WITH_DRAFT: 'На сайте · есть черновик',
  WITHDRAWN: 'Снята с публикации',
  WITHDRAWN_WITH_DRAFT: 'Снята · есть черновик',
};
export const PREFIX: Record<Kind, string> = {
  SERVICE: 'engineering',
  PANEL: 'panels',
  ARTICLE: 'articles',
  CASE: 'cases',
};
export const canonical = (kind: Kind, slug: string) =>
  '/' + PREFIX[kind] + '/' + slug;
export function blank(kind: Kind): Draft {
  const common: Common = {
    title: '',
    description: '',
    sortOrder: 1,
    seoTitle: null,
    seoDescription: null,
  };
  const direction: DirectionFields = {
    inputs: [],
    items: [],
    options: [],
    documents: [],
  };
  switch (kind) {
    case 'SERVICE':
      return {
        ...common,
        ...direction,
        kind,
        overviewIntro: '',
        overviewBullets: [],
      };
    case 'PANEL':
      return { ...common, ...direction, kind, panelMode: 'DIRECTION', bom: [] };
    case 'ARTICLE':
      return {
        ...common,
        kind,
        introduction: '',
        explanation: '',
        conclusions: '',
        recommendations: [],
      };
    case 'CASE':
      return {
        ...common,
        kind,
        objectDescription: '',
        task: '',
        workPerformed: '',
        result: '',
      };
  }
}
