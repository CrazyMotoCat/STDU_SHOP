import type { components } from '@stdu/catalog-client/document-schema';
import type { Detail, Product, Revision } from '../products/api';

type S = components['schemas'];
export type Asset = S['StaffAsset'];
export type RevisionDocument = S['RevisionItem'];
export type DraftItem = S['DraftItem'];
export type DraftBody = S['ReplaceDraftBody'];
export type Rights = S['RightsAttestation'];
export type PublishBody = S['PublishBody'];
export type UploadBody = Omit<S['UploadBody'], 'file'> & { file: File };
export type UploadCommand = UploadBody & { key: string; productId: string };
export type Audit = S['AuditEntry'];
export type { Detail, Product, Revision };
export const MAX_PDF = 20 * 1024 * 1024;
export const MAX_DOCUMENTS = 100;
export const permissions = {
  productRead: 'catalog.products.read',
  read: 'catalog.products.documents.v2.read',
  write: 'catalog.products.documents.v2.write',
  submit: 'catalog.products.submit',
  publish: 'catalog.products.publish',
  approve: 'catalog.products.documents.v2.approve',
  revoke: 'catalog.products.documents.v2.revoke',
  audit: 'audit.read',
} as const;
export type Session = {
  id: string;
  displayName: string;
  permissions: string[];
  passwordChangeRequired: boolean;
};
export function access(session: Session | null) {
  const can = (key: string) => Boolean(session?.permissions.includes(key));
  const read = Boolean(
    session &&
    !session.passwordChangeRequired &&
    can(permissions.productRead) &&
    can(permissions.read),
  );
  return {
    read,
    write: read && can(permissions.write),
    // Submission is the established V1 product action; it does not imply V2 write or approval.
    submit: read && can(permissions.submit),
    publish: read && can(permissions.publish) && can(permissions.approve),
    revoke: read && can(permissions.revoke),
    audit: read && can(permissions.audit),
  };
}
export function sameSession(a: Session | null, b: Session | null) {
  return Boolean(
    a &&
    b &&
    a.id === b.id &&
    a.passwordChangeRequired === b.passwordChangeRequired &&
    [...a.permissions].sort().join('\n') ===
      [...b.permissions].sort().join('\n'),
  );
}
export function validUuid(value: string) {
  return (
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}
export const assetStatus = {
  QUARANTINED: 'Карантин',
  ELIGIBLE: 'Проверен',
  REJECTED: 'Отклонён проверкой',
  UNAVAILABLE: 'Допуск недействителен',
  REVOKED: 'Отозван',
} satisfies Record<Asset['status'], string>;
export const rightsStatus = {
  NOT_ATTESTED: 'Права не подтверждены',
  VALID_FINITE: 'Права подтверждены до срока',
  VALID_PERPETUAL: 'Бессрочные права подтверждены',
  EXPIRED: 'Срок прав истёк',
  REVOKED: 'Отозван',
} satisfies Record<RevisionDocument['publicationRightsStatus'], string>;
export const productStatus = {
  DRAFT: 'Черновик',
  PENDING_REVIEW: 'На проверке',
  PUBLISHED: 'Опубликован',
  ARCHIVED: 'Архив',
} satisfies Record<Product['publicationState'], string>;
export const documentKind = {
  PASSPORT: 'Паспорт',
  SCHEME: 'Схема',
  CERTIFICATE: 'Сертификат',
} satisfies Record<DraftItem['kind'], string>;
export const sourceKind = {
  OWNED: 'Собственный документ',
  AUTHORIZED_THIRD_PARTY: 'Сторонний документ с правами',
} satisfies Record<Asset['sourceKind'], string>;
export const validRef = (v: string) =>
  v.length >= 1 &&
  v.length <= 240 &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(v) &&
  !/\s/u.test(v);
export function validPlain(v: string, max: number) {
  return (
    v === v.trim() &&
    !/^[\p{White_Space}\uFEFF]|[\p{White_Space}\uFEFF]$/u.test(v) &&
    /[^\p{White_Space}\uFEFF]/u.test(v) &&
    [...v].length <= max &&
    !/[\uD800-\uDFFF<>]/u.test(v) &&
    !/\p{Cc}/u.test(v) &&
    !/(?:https?|ftp|file|javascript|data|mailto|tel):|\/\/|!\[|\]\(/i.test(v)
  );
}
export function validFile(file: File | null) {
  return Boolean(
    file &&
    file.size > 0 &&
    file.size <= MAX_PDF &&
    (file.type === 'application/pdf' ||
      (!file.type && /\.pdf$/i.test(file.name))),
  );
}
export type RevisionView = 'draft' | 'pending' | 'published';
export const revisionViewLabel = {
  draft: 'Черновик',
  pending: 'На проверке',
  published: 'Опубликовано',
} as const;
export function revisionAt(product: Detail, view: RevisionView) {
  return view === 'draft'
    ? product.editorRevision
    : view === 'pending'
      ? product.pendingRevision
      : product.publishedRevision;
}
export function initialView(product: Detail): RevisionView {
  return product.pendingRevision
    ? 'pending'
    : product.editorRevision
      ? 'draft'
      : 'published';
}
export function editableDraft(product: Detail) {
  return (
    product.publicationState !== 'ARCHIVED' &&
    !product.pendingRevisionId &&
    Boolean(
      product.editorRevision &&
      product.editorRevision.state === 'DRAFT' &&
      product.currentDraftRevisionId === product.editorRevision.id,
    )
  );
}
export function pendingReview(product: Detail) {
  return (
    product.publicationState !== 'ARCHIVED' &&
    Boolean(
      product.pendingRevision &&
      product.pendingRevision.state === 'PENDING_REVIEW' &&
      product.pendingRevisionId === product.pendingRevision.id,
    )
  );
}
export function bindingItems(items: readonly RevisionDocument[]): DraftItem[] {
  return items.map(({ assetId, kind, displayName, sortOrder }) => ({
    assetId,
    kind,
    displayName,
    sortOrder,
  }));
}
export function ordered(items: readonly DraftItem[]) {
  return [...items].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.assetId.localeCompare(b.assetId),
  );
}
export function sameBindings(a: readonly DraftItem[], b: readonly DraftItem[]) {
  const x = ordered(a),
    y = ordered(b);
  return (
    x.length === y.length &&
    x.every(
      (v, i) =>
        v.assetId === y[i]?.assetId &&
        v.kind === y[i]?.kind &&
        v.displayName === y[i]?.displayName &&
        v.sortOrder === y[i]?.sortOrder,
    )
  );
}
export function validBindings(items: readonly DraftItem[]) {
  return (
    items.length <= MAX_DOCUMENTS &&
    new Set(items.map((x) => x.assetId)).size === items.length &&
    new Set(items.map((x) => x.sortOrder)).size === items.length &&
    items.every(
      (x) =>
        validUuid(x.assetId) &&
        Object.hasOwn(documentKind, x.kind) &&
        validPlain(x.displayName, 240) &&
        Number.isInteger(x.sortOrder) &&
        x.sortOrder >= 0 &&
        x.sortOrder <= 2147483647,
    )
  );
}
export function nextOrder(items: readonly DraftItem[]) {
  const max = Math.max(
    -1,
    ...items.map((x) => x.sortOrder).filter(Number.isInteger),
  );
  if (max < 2147483647) return max + 1;
  const used = new Set(items.map((x) => x.sortOrder));
  for (let i = 0; i <= MAX_DOCUMENTS; i++) if (!used.has(i)) return i;
  return 0;
}
export function makeDraft(
  product: Detail,
  items: readonly DraftItem[],
): DraftBody | null {
  if (!editableDraft(product) || !validBindings(items)) return null;
  return {
    expectedVersion: product.version,
    baseRevisionId: product.editorRevision!.id,
    items: ordered(items),
  };
}
export type RightsInput = {
  confirmationRef: string;
  rightsTerm: '' | 'FINITE' | 'PERPETUAL';
  deadline: string;
  confirmed: boolean;
};
export const blankRights = (): RightsInput => ({
  confirmationRef: '',
  rightsTerm: '',
  deadline: '',
  confirmed: false,
});
/** The datetime-local browser control is explicitly labelled UTC, never local time. */
export function utcDeadline(value: string, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value) || value.length !== 16)
    return null;
  const iso = value + ':00Z';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) &&
    date.getTime() > now &&
    date.toISOString().slice(0, 16) === value
    ? iso
    : null;
}
/** Use all exact pending bindings; never attest a partial or mixed-kind set in the PASSPORT pilot. */
export function makePublish(
  product: Detail,
  items: readonly RevisionDocument[],
  assets: readonly Asset[],
  inputs: Record<string, RightsInput>,
  now = Date.now(),
): PublishBody | null {
  if (
    !pendingReview(product) ||
    !items.length ||
    items.length > MAX_DOCUMENTS ||
    new Set(items.map((x) => x.assetId)).size !== items.length
  )
    return null;
  const attestations: Rights[] = [];
  for (const item of items) {
    const asset = assets.find((a) => a.assetId === item.assetId);
    const input = inputs[item.assetId];
    if (
      item.kind !== 'PASSPORT' ||
      item.status !== 'ELIGIBLE' ||
      asset?.status !== 'ELIGIBLE' ||
      !input?.confirmed ||
      !validRef(asset.publicationRightsRef) ||
      !validRef(input.confirmationRef)
    )
      return null;
    const common = {
      assetId: item.assetId,
      confirmRights: true as const,
      rightsRef: asset.publicationRightsRef,
      confirmationRef: input.confirmationRef,
    };
    if (input.rightsTerm === 'PERPETUAL')
      attestations.push({
        ...common,
        rightsTerm: 'PERPETUAL',
        rightsValidUntil: null,
      });
    else if (input.rightsTerm === 'FINITE') {
      const date = utcDeadline(input.deadline, now);
      if (!date) return null;
      attestations.push({
        ...common,
        rightsTerm: 'FINITE',
        rightsValidUntil: date,
      });
    } else return null;
  }
  return {
    expectedVersion: product.version,
    revisionId: product.pendingRevision!.id,
    decision: 'PUBLISH',
    attestations,
  };
}
export function displayTime(iso: string | null) {
  // Preserve the exact server instant; do not silently round an audit timestamp to ms.
  return iso ? iso.replace('T', ' ').replace(/Z$/, ' UTC') : '—';
}
export function canDownload(asset: Pick<Asset, 'status'>) {
  return asset.status === 'ELIGIBLE';
}
export function canAttach(asset: Asset) {
  return asset.status === 'ELIGIBLE' || asset.status === 'QUARANTINED';
}
