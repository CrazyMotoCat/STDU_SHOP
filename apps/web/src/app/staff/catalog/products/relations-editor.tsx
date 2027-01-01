'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { components } from '@stdu/catalog-client/schema';
import {
  auth,
  catalog,
  request,
  RequestError,
  type Detail,
  type PermissionSet,
  type Product,
} from './api';
import styles from '../imports/workspace.module.css';
import layout from './products.module.css';

export type Relation = components['schemas']['CatalogProductRelation'];
type RelationType = Relation['relationType'];
export type RelationSource = {
  id: string;
  version: number;
  revisionId: string;
};
const relationLabels: Record<RelationType, string> = {
  ACCESSORY: 'Аксессуар',
  COMPATIBLE_EQUIPMENT: 'Совместимое оборудование',
};
const maxSort = 2147483647;
const uuid4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const choiceKey = (id: string, revision: string) => `${id}:${revision}`;
const relationKey = (row: Relation) =>
  `${row.targetProductId}:${row.relationType}`;

export function relationDraft(product: Detail | null): RelationSource | null {
  const draft = product?.editorRevision;
  if (
    !product ||
    !draft ||
    draft.state !== 'DRAFT' ||
    product.publicationState === 'ARCHIVED' ||
    product.pendingRevisionId ||
    product.pendingRevision ||
    product.currentDraftRevisionId !== draft.id
  )
    return null;
  return { id: product.id, version: product.version, revisionId: draft.id };
}

export function sameRelationDraft(a: RelationSource, b: RelationSource | null) {
  return Boolean(
    b &&
    a.id === b.id &&
    a.version === b.version &&
    a.revisionId === b.revisionId,
  );
}

export function relationTargets(products: Product[], sourceId: string) {
  return products.flatMap((item) =>
    item.id !== sourceId &&
    uuid4.test(item.id) &&
    item.publicationState === 'PUBLISHED' &&
    item.publishedRevisionId &&
    uuid4.test(item.publishedRevisionId)
      ? [
          {
            item,
            revisionId: item.publishedRevisionId,
            key: choiceKey(item.id, item.publishedRevisionId),
          },
        ]
      : [],
  );
}

export function isCurrentRelation(
  row: Relation,
  products: Product[],
  sourceId: string,
) {
  return (
    row.targetProductId !== sourceId &&
    products.some(
      (item) =>
        item.id === row.targetProductId &&
        item.publicationState === 'PUBLISHED' &&
        item.publishedRevisionId === row.targetRevisionId,
    )
  );
}

export function validRelations(
  value: unknown,
  sourceId: string,
): value is Relation[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  if (
    !value.every(
      (row) =>
        row &&
        typeof row === 'object' &&
        typeof row.targetProductId === 'string' &&
        uuid4.test(row.targetProductId) &&
        row.targetProductId !== sourceId &&
        typeof row.targetRevisionId === 'string' &&
        uuid4.test(row.targetRevisionId) &&
        (row.relationType === 'ACCESSORY' ||
          row.relationType === 'COMPATIBLE_EQUIPMENT') &&
        Number.isInteger(row.sortOrder) &&
        row.sortOrder >= 0 &&
        row.sortOrder <= maxSort &&
        Object.keys(row).length === 4,
    )
  )
    return false;
  return (
    new Set(value.map(relationKey)).size === value.length &&
    new Set(value.map((row) => row.sortOrder)).size === value.length
  );
}

export function appendRelation(
  items: Relation[],
  target: ReturnType<typeof relationTargets>[number],
  relationType: RelationType,
): Relation[] {
  if (
    items.length >= 100 ||
    items.some(
      (row) =>
        row.targetProductId === target.item.id &&
        row.relationType === relationType,
    )
  )
    return items;
  // Preserve all existing orders, including sparse/high orders accepted by the API.
  const used = new Set(items.map((row) => row.sortOrder));
  let sortOrder = Math.max(-1, ...used) + 1;
  if (sortOrder > maxSort) {
    sortOrder = 0;
    while (used.has(sortOrder)) sortOrder++;
  }
  return [
    ...items,
    {
      targetProductId: target.item.id,
      targetRevisionId: target.revisionId,
      relationType,
      sortOrder,
    },
  ].sort((a, b) => a.sortOrder - b.sortOrder);
}

export function moveRelation(
  items: Relation[],
  index: number,
  target: number,
): Relation[] {
  const row = items[index];
  const adjacent = items[target];
  if (!row || !adjacent) return items;
  const next = [...items];
  next[index] = { ...adjacent, sortOrder: row.sortOrder };
  next[target] = { ...row, sortOrder: adjacent.sortOrder };
  return next;
}

export function sameRelations(a: Relation[], b: Relation[]) {
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const other = b[i];
      return (
        row.targetProductId === other?.targetProductId &&
        row.targetRevisionId === other.targetRevisionId &&
        row.relationType === other.relationType &&
        row.sortOrder === other.sortOrder
      );
    })
  );
}

type Read = (path: string) => Promise<unknown>;
const sourceChanged =
  'Черновик изменился. Обновите карточку и проверьте редакцию.';
export type RelationAuthority = { actorId: string; token: string };
export class RelationAuthorityChanged extends Error {
  constructor() {
    super(
      'Сессия или права изменились либо доступ запрещён. Войдите заново и откройте черновик.',
    );
  }
}
export function isRelationAuthorityLost(error: unknown) {
  return (
    error instanceof RelationAuthorityChanged ||
    (error instanceof RequestError &&
      (error.status === 401 || error.status === 403))
  );
}
const data = (body: unknown) =>
  body && typeof body === 'object' && 'data' in body ? body.data : null;
function csrf(body: unknown) {
  const value = data(body);
  if (
    !value ||
    typeof value !== 'object' ||
    !('context' in value) ||
    value.context !== 'STAFF' ||
    !('token' in value) ||
    typeof value.token !== 'string' ||
    !value.token ||
    value.token.length > 512
  )
    throw new RelationAuthorityChanged();
  return value.token;
}
function actor(body: unknown) {
  const value = data(body);
  if (
    !value ||
    typeof value !== 'object' ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !uuid4.test(value.id) ||
    !('passwordChangeRequired' in value) ||
    value.passwordChangeRequired !== false
  )
    throw new RelationAuthorityChanged();
  return value.id;
}
export function canEditRelations(session: PermissionSet | null) {
  return Boolean(
    session &&
    session.passwordChangeRequired === false &&
    Array.isArray(session.permissions) &&
    session.permissions.includes('catalog.products.read') &&
    session.permissions.includes('catalog.products.relations.write'),
  );
}
export const relationRead: Read = (path) =>
  request(path, { redirect: 'error', referrerPolicy: 'no-referrer' });
export async function readRelationAuthority(get: Read = relationRead) {
  const first = actor(await get(auth + '/me'));
  const token = csrf(await get(auth + '/csrf'));
  const profile = actor(await get(auth + '/me'));
  const permissions = data(
    await get(auth + '/me/permissions'),
  ) as PermissionSet | null;
  if (
    !canEditRelations(permissions) ||
    first !== profile ||
    token !== csrf(await get(auth + '/csrf'))
  )
    throw new RelationAuthorityChanged();
  return { actorId: profile, token };
}
export function sameRelationAuthority(
  a: RelationAuthority | null,
  b: RelationAuthority | null,
) {
  return Boolean(a && b && a.actorId === b.actorId && a.token === b.token);
}
export async function verifyRelationAuthority(
  authority: RelationAuthority,
  get: Read = relationRead,
) {
  if (!sameRelationAuthority(authority, await readRelationAuthority(get)))
    throw new RelationAuthorityChanged();
}

// Read all current staff target pages under the same bound session, rejecting
// repeated cursors, duplicate roots and malformed pages instead of displaying
// a partially fetched target list.
export async function readRelationTargets(get: Read) {
  const products: Product[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const result = (await get(catalog + '/products?' + params)) as {
      data?: unknown;
      meta?: { nextCursor?: unknown };
    } | null;
    if (
      !Array.isArray(result?.data) ||
      result.data.length > 100 ||
      !result.meta ||
      !(
        result.meta.nextCursor === null ||
        (typeof result.meta.nextCursor === 'string' &&
          /^[A-Za-z0-9_-]{1,256}$/.test(result.meta.nextCursor) &&
          result.data.length > 0)
      )
    )
      throw new Error('Список целевых товаров не подтверждён.');
    for (const item of result.data) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !uuid4.test(item.id) ||
        ids.has(item.id)
      )
        throw new Error('Список целевых товаров не подтверждён.');
      ids.add(item.id);
      products.push(item as Product);
    }
    cursor = result.meta.nextCursor;
    if (cursor && seen.has(cursor))
      throw new Error('Список целевых товаров не подтверждён.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return products;
}

// The relations response has no revision or version. Bracket it with the
// selected immutable draft/root version and a session-bound credential.
// A different actor/session must never inherit an already opened edit form.
export async function loadDraftRelations(
  source: RelationSource,
  get: Read,
  readTargets: () => Promise<Product[]>,
) {
  const authority = await readRelationAuthority(get);
  const path = catalog + '/products/' + source.id;
  const first = data(await get(path)) as Detail | null;
  if (!sameRelationDraft(source, relationDraft(first)))
    throw new Error(sourceChanged);
  const items = data(await get(path + '/relations'));
  const products = await readTargets();
  const last = data(await get(path)) as Detail | null;
  if (!sameRelationDraft(source, relationDraft(last)))
    throw new Error(sourceChanged);
  await verifyRelationAuthority(authority, get);
  if (!validRelations(items, source.id))
    throw new Error(
      'Сервер вернул недопустимый список связей. Изменения заблокированы.',
    );
  return {
    items: [...items].sort((a, b) => a.sortOrder - b.sortOrder),
    authority,
    products,
  };
}

function targetLabel(item: Product) {
  return (
    [item.originalPartNumber, item.manufacturerName, item.modification]
      .filter(Boolean)
      .join(' · ') || item.slug
  );
}

export default function ProductRelationsEditor({
  source,
  disabled,
  onDirty,
  save,
  authorityRef,
  onAuthorityLost,
}: {
  source: RelationSource;
  disabled: boolean;
  onDirty: (dirty: boolean) => void;
  save: (items: Relation[], authority: RelationAuthority) => void;
  authorityRef: RefObject<RelationAuthority | null>;
  onAuthorityLost: () => void;
}) {
  const [original, setOriginal] = useState<Relation[] | null>(null);
  const [items, setItems] = useState<Relation[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [authority, setAuthority] = useState<RelationAuthority | null>(null);
  const [targetKey, setTargetKey] = useState('');
  const [relationType, setRelationType] = useState<RelationType>('ACCESSORY');
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const refreshAbort = useRef<AbortController | null>(null);
  const reportAuthorityLost = useEffectEvent(onAuthorityLost);
  const { id, version, revisionId } = source;
  useEffect(() => {
    const controller = new AbortController();
    let loaded: RelationAuthority | null = null;
    const get: Read = (path) =>
      request(path, {
        signal: controller.signal,
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    void loadDraftRelations({ id, version, revisionId }, get, () =>
      readRelationTargets(get),
    )
      .then(({ items, authority, products }) => {
        if (controller.signal.aborted) return;
        loaded = authority;
        authorityRef.current = authority;
        setOriginal(items);
        setItems(items);
        setProducts(products);
        setAuthority(authority);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          if (isRelationAuthorityLost(cause)) reportAuthorityLost();
          else setError(cause instanceof Error ? cause.message : sourceChanged);
        }
      });
    return () => {
      controller.abort();
      refreshAbort.current?.abort();
      if (authorityRef.current === loaded) authorityRef.current = null;
    };
  }, [id, version, revisionId, authorityRef]);

  async function refreshTargets() {
    if (!authority || refreshAbort.current) return;
    const controller = new AbortController();
    refreshAbort.current = controller;
    setRefreshing(true);
    setError('');
    const get: Read = (path) =>
      request(path, {
        signal: controller.signal,
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    try {
      await verifyRelationAuthority(authority, get);
      const latest = await readRelationTargets(get);
      await verifyRelationAuthority(authority, get);
      if (!controller.signal.aborted) setProducts(latest);
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (isRelationAuthorityLost(cause)) onAuthorityLost();
        else setError(cause instanceof Error ? cause.message : sourceChanged);
      }
    } finally {
      if (refreshAbort.current === controller) refreshAbort.current = null;
      if (!controller.signal.aborted) setRefreshing(false);
    }
  }

  const blocked = disabled || refreshing;
  const targets = relationTargets(products, id);
  const target = targets.find((item) => item.key === targetKey);
  const duplicate =
    target &&
    items.some(
      (row) =>
        row.targetProductId === target.item.id &&
        row.relationType === relationType,
    );
  const changed = Boolean(original && !sameRelations(original, items));
  const stale = items.some((row) => !isCurrentRelation(row, products, id));

  function update(next: Relation[], choice = targetKey) {
    setItems(next);
    setTargetKey(choice);
    onDirty(
      Boolean(choice) || Boolean(original && !sameRelations(original, next)),
    );
  }

  return (
    <details className={layout.editor} open>
      <summary>Аксессуары и совместимое оборудование черновика</summary>
      <p>
        Связи задаются вручную к точной опубликованной редакции товара.
        Сохранение не публикует черновик и не подбирает аналоги.
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {!original ? (
        !error && <p role="status">Проверка редакции и загрузка связей…</p>
      ) : (
        <>
          {items.length ? (
            <ol className={layout.mediaList}>
              {items.map((row, index) => {
                const item = products.find((p) => p.id === row.targetProductId);
                return (
                  <li key={relationKey(row)}>
                    <strong>
                      {relationLabels[row.relationType]} —{' '}
                      {item ? targetLabel(item) : row.targetProductId}
                    </strong>
                    <p>
                      Закреплённая редакция: <code>{row.targetRevisionId}</code>
                    </p>
                    {!isCurrentRelation(row, products, id) && (
                      <p className={styles.error} role="status">
                        Целевая редакция больше не является текущей. Удалите
                        связь и при необходимости выберите товар вручную заново.
                      </p>
                    )}
                    <div className={layout.actions}>
                      <button
                        type="button"
                        aria-label={`Переместить связь ${index + 1} выше`}
                        disabled={blocked || index === 0}
                        onClick={() =>
                          update(moveRelation(items, index, index - 1))
                        }
                      >
                        Выше
                      </button>
                      <button
                        type="button"
                        aria-label={`Переместить связь ${index + 1} ниже`}
                        disabled={blocked || index === items.length - 1}
                        onClick={() =>
                          update(moveRelation(items, index, index + 1))
                        }
                      >
                        Ниже
                      </button>
                      <button
                        type="button"
                        aria-label={`Удалить связь ${index + 1}`}
                        disabled={blocked}
                        onClick={() =>
                          update(items.filter((_, n) => n !== index))
                        }
                      >
                        Удалить
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p>У черновика пока нет связанных товаров.</p>
          )}
          <button
            type="button"
            disabled={blocked || !authority}
            onClick={() => void refreshTargets()}
          >
            Обновить список целевых товаров
          </button>
          <fieldset
            className={styles.form}
            disabled={blocked || items.length >= 100}
          >
            <legend>Добавить ручную связь ({items.length}/100)</legend>
            <label>
              Опубликованный товар и редакция
              <select
                value={targetKey}
                onChange={(event) => update(items, event.target.value)}
              >
                <option value="">Выберите товар</option>
                {targetKey && !target && (
                  <option value={targetKey} disabled>
                    Выбранная редакция больше не доступна
                  </option>
                )}
                {targets.map(({ item, revisionId, key }) => (
                  <option key={key} value={key}>
                    {targetLabel(item)} — {revisionId}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Тип ручной связи
              <select
                value={relationType}
                onChange={(event) =>
                  setRelationType(event.target.value as RelationType)
                }
              >
                {Object.entries(relationLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!target || Boolean(duplicate)}
              onClick={() =>
                target &&
                update(appendRelation(items, target, relationType), '')
              }
            >
              Добавить связь
            </button>
            {duplicate && <p role="status">Такая связь уже существует.</p>}
          </fieldset>
          <button
            type="button"
            disabled={
              blocked || !changed || Boolean(targetKey) || stale || !authority
            }
            onClick={() => authority && save(items, authority)}
          >
            Сохранить связи в черновике
          </button>
          {targetKey && (
            <p role="status">
              Добавьте выбранную связь или очистите выбор перед сохранением.
            </p>
          )}
        </>
      )}
    </details>
  );
}
