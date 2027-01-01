'use client';

import CatalogNavigation, { SessionHelp } from '../navigation';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  auth,
  catalog,
  mutate,
  readAll,
  request,
  RequestError,
  type Brand,
  type Category,
  type Detail,
  type PermissionSet,
  type Product,
  type Revision,
} from './api';
import ProductEditor, { LocalDraft, type DraftInput } from './editor';
import ProductMediaEditor from './media-editor';
import styles from '../imports/workspace.module.css';
import layout from './products.module.css';

const labels = {
  DRAFT: 'Черновик',
  PENDING_REVIEW: 'На проверке',
  PUBLISHED: 'Опубликован',
  ARCHIVED: 'Архив',
};

function RevisionSummary({ revision }: { revision: Revision }) {
  return (
    <>
      <h3>{revision.displayName}</h3>
      <dl className={layout.facts}>
        <dt>Редакция</dt>
        <dd>{revision.revisionNo}</dd>
        <dt>Категория</dt>
        <dd>{revision.categoryNameSnapshot}</dd>
        <dt>Бренд</dt>
        <dd>{revision.brandNameSnapshot ?? '—'}</dd>
        <dt>Производитель</dt>
        <dd>{revision.manufacturerNameSnapshot ?? '—'}</dd>
        <dt>Артикул</dt>
        <dd>{revision.originalPartNumberSnapshot ?? '—'}</dd>
        {revision.modificationSnapshot && (
          <>
            <dt>Модификация</dt>
            <dd>{revision.modificationSnapshot}</dd>
          </>
        )}
      </dl>
      {revision.summary && <p>{revision.summary}</p>}
      {revision.description && (
        <p className={layout.description}>{revision.description}</p>
      )}
      {revision.attributes.length > 0 && (
        <dl className={layout.facts}>
          {revision.attributes.map((item) => (
            <div key={item.attributeCode}>
              <dt>{item.label}</dt>
              <dd>
                {typeof item.value === 'object'
                  ? item.value.label
                  : typeof item.value === 'boolean'
                    ? item.value
                      ? 'Да'
                      : 'Нет'
                    : item.value}{' '}
                {item.unitLabel}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

// The API returns history newest first. A returned revision takes
// precedence over the live one until a replacement is saved.
function editableBase(item: Detail | null) {
  if (!item || item.pendingRevision || item.publicationState === 'ARCHIVED')
    return null;
  const live = item.publishedRevision;
  return (
    item.editorRevision ??
    item.revisionHistory.find(
      (r) =>
        (r.state === 'RETURNED' || r.state === 'REJECTED') &&
        (!live || Date.parse(r.createdAt) > Date.parse(live.createdAt)),
    ) ??
    live
  );
}

export default function CatalogProductsWorkspace() {
  const [session, setSession] = useState<PermissionSet | null>(null);
  const [checking, setChecking] = useState(true);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [selected, setSelected] = useState<Detail | null>(null);
  const [copy, setCopy] = useState<Revision | null>(null);
  const [reason, setReason] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const [busy, setBusy] = useState(false);
  const [staleId, setStaleId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const [mediaDirty, setMediaDirty] = useState(false);
  const [latest, setLatest] = useState<Detail | null>(null);
  const [conflict, setConflict] = useState(false);
  const [localCopy, setLocalCopy] = useState<DraftInput | null>(null);
  const [editorReset, setEditorReset] = useState(0);
  const hasLocalChanges =
    dirty || mediaDirty || Boolean(localCopy) || Boolean(reason.trim());

  function confirmDiscard() {
    return (
      !hasLocalChanges || window.confirm('Сбросить несохранённые изменения?')
    );
  }

  useEffect(() => {
    if (error)
      document
        .getElementById('catalog-product-error')
        ?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const lock = useRef(false);
  const can = (permission: string) => session?.permissions.includes(permission);
  const read = !session?.passwordChangeRequired && can('catalog.products.read');
  const edit =
    read && can('catalog.products.write') && can('catalog.references.read');

  useEffect(() => {
    const controller = new AbortController();
    void request<{ data: PermissionSet }>(auth + '/me/permissions', {
      signal: controller.signal,
    })
      .then(({ data }) => setSession(data))
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof RequestError && error.status === 401)
        )
          setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    void readAll<Product>(catalog + '/products', controller.signal)
      .then(setProducts)
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [read]);

  useEffect(() => {
    if (!edit) return;
    const controller = new AbortController();
    void Promise.all([
      readAll<Category>(catalog + '/categories', controller.signal),
      readAll<Brand>(catalog + '/brands', controller.signal),
    ])
      .then(([nextCategories, nextBrands]) => {
        setCategories(nextCategories);
        setBrands(nextBrands);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [edit]);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Операция не выполнена.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await run(async () => {
      await mutate(auth + '/login', 'POST', {
        email: data.get('email'),
        password: data.get('password'),
      });
      form.reset();
      setSession(
        (await request<{ data: PermissionSet }>(auth + '/me/permissions')).data,
      );
    });
  }

  async function fetchProduct(id: string) {
    const { data } = await request<{ data: Detail }>(
      catalog + '/products/' + id,
    );
    return data;
  }

  function resetEditor() {
    setCopy(null);
    setReason('');
    setDirty(false);
    setMediaDirty(false);
    setLatest(null);
    setConflict(false);
    setLocalCopy(null);
    setEditorReset((value) => value + 1);
  }

  function create(source?: Revision) {
    if (!confirmDiscard()) return;
    resetEditor();
    setCopy(source ?? null);
    setDirty(Boolean(source));
    setSelected(null);
    setCreating(true);
    setError('');
    setNotice('');
    requestAnimationFrame(() => heading.current?.focus());
  }

  function showProduct(data: Detail) {
    resetEditor();
    setSelected(data);
    requestAnimationFrame(() => heading.current?.focus());
    setCreating(false);
    setStaleId(null);
  }

  async function open(id: string) {
    showProduct(await fetchProduct(id));
  }

  async function refreshProduct(id: string) {
    const data = await fetchProduct(id);
    if (hasLocalChanges && !staleId) {
      if (data.version !== selected?.version) {
        setLatest(data);
        setConflict(true);
      } else {
        setNotice(
          'Серверная редакция не изменилась. Ваш ввод сохранён в форме.',
        );
      }
      return;
    }
    showProduct(data);
  }

  async function command(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT',
    data: unknown,
    message: string,
  ) {
    await run(async () => {
      const response = await mutate<{ id: string }>(
        catalog + '/products' + path,
        method,
        data,
      ).catch((error: unknown) => {
        if (
          method !== 'POST' &&
          error instanceof RequestError &&
          error.status === 409
        ) {
          setConflict(true);
          setLatest(null);
        }
        throw error;
      });
      // The command has committed. Prevent a second write until the new version is loaded.
      const id = selected?.id ?? response.data.id;
      setStaleId(id);
      setNotice(message);
      await open(id);
      setProducts(await readAll<Product>(catalog + '/products'));
    });
  }

  const query = search.trim().toLocaleLowerCase();
  const rows = products.filter(
    (item) =>
      (!state || item.publicationState === state) &&
      [
        item.slug,
        item.originalPartNumber,
        item.manufacturerName,
        item.modification,
      ].some((value) => value?.toLocaleLowerCase().includes(query)),
  );
  const base = editableBase(selected);
  const revision =
    selected?.pendingRevision ??
    base ??
    selected?.publishedRevision ??
    selected?.revisionHistory[0];
  const latestBase = editableBase(latest);
  const pending = selected?.pendingRevision;
  const draft = selected?.editorRevision;
  const locked = busy || Boolean(staleId);
  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>SHOP-STDU · РАБОЧЕЕ МЕСТО</p>
          <h1>Управление товарами</h1>
        </div>
        <div className={layout.actions}>
          <Link
            href="/catalog"
            onNavigate={(event) => {
              if (!confirmDiscard()) event.preventDefault();
            }}
          >
            Публичный каталог
          </Link>
          {session && (
            <button
              disabled={busy}
              type="button"
              onClick={() => {
                if (!confirmDiscard()) return;
                void run(async () => {
                  await mutate(auth + '/logout', 'POST', {});
                  resetEditor();
                  setSession(null);
                  setSelected(null);
                  setCreating(false);
                  setProducts([]);
                  setStaleId(null);
                  setCategories([]);
                  setBrands([]);
                });
              }}
            >
              Выйти
            </button>
          )}
        </div>
      </header>
      <CatalogNavigation
        current="products"
        dirty={hasLocalChanges}
        session={session}
      />
      {error && (
        <p id="catalog-product-error" className={styles.error} role="alert">
          {error} {session && <SessionHelp message={error} />}
        </p>
      )}
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {checking ? (
        <p role="status">Проверка сессии…</p>
      ) : !session && error.startsWith('HTTP 403.') ? (
        <p className={styles.panel}>У вашей роли нет доступа к разделу.</p>
      ) : !session ? (
        <section className={styles.loginCard}>
          <h2>Вход сотрудника</h2>
          <form className={styles.form} onSubmit={login}>
            <label>
              Email
              <input
                type="email"
                name="email"
                autoComplete="username"
                required
              />
            </label>
            <label>
              Пароль
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
              />
            </label>
            <button disabled={busy} type="submit">
              Войти
            </button>
          </form>
        </section>
      ) : !read ? (
        <p className={styles.panel} role="status">
          {session.passwordChangeRequired
            ? 'Для доступа сначала смените пароль сотрудника.'
            : 'У вашей роли нет доступа к просмотру товаров.'}
        </p>
      ) : (
        <div className={layout.workspace}>
          <section
            className={styles.panel}
            aria-labelledby="product-list-heading"
          >
            <div className={layout.actions}>
              <h2 id="product-list-heading">Товары</h2>
              {edit && (
                <button
                  disabled={locked}
                  type="button"
                  onClick={() => create()}
                >
                  Новый товар
                </button>
              )}
            </div>
            <div className={styles.form}>
              <label>
                Артикул, производитель, модификация или URL
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <label>
                Статус
                <select
                  value={state}
                  onChange={(event) => setState(event.target.value)}
                >
                  <option value="">Все статусы</option>
                  {Object.entries(labels).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={busy}
                type="button"
                onClick={() =>
                  void run(async () => {
                    setProducts(await readAll<Product>(catalog + '/products'));
                    if (staleId) await open(staleId);
                  })
                }
              >
                Обновить список
              </button>
            </div>
            {rows.length ? (
              <ul className={layout.rows}>
                {rows.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-current={
                        selected?.id === item.id ? 'true' : undefined
                      }
                      disabled={busy}
                      onClick={() => {
                        if (item.id === selected?.id) {
                          void run(() => refreshProduct(item.id));
                        } else if (confirmDiscard()) {
                          void run(() => open(item.id));
                        }
                      }}
                    >
                      <strong>{item.originalPartNumber || item.slug}</strong>
                      <span>
                        {[item.manufacturerName, item.modification]
                          .filter(Boolean)
                          .join(' · ') || item.slug}
                      </span>
                      <span>
                        {labels[item.publicationState]}
                        {item.publicationState === 'PUBLISHED' &&
                          item.currentDraftRevisionId &&
                          ' · есть черновик'}
                        {item.publicationState === 'PUBLISHED' &&
                        item.pendingRevisionId
                          ? ' · новая редакция на проверке'
                          : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Товары не найдены.</p>
            )}
          </section>
          <section
            className={styles.panel}
            aria-labelledby="product-detail-heading"
          >
            <h2 ref={heading} tabIndex={-1} id="product-detail-heading">
              {creating
                ? copy
                  ? 'Черновик на основе товара'
                  : 'Новый товар'
                : selected
                  ? 'Карточка товара'
                  : 'Редактор'}
            </h2>
            {creating && edit ? (
              <ProductEditor
                key={editorReset}
                product={null}
                copy={copy}
                onDirty={setDirty}
                categories={categories}
                brands={brands}
                busy={locked}
                save={(data) =>
                  void command('', 'POST', data, 'Черновик создан.')
                }
              />
            ) : selected ? (
              <>
                <p>
                  <code>{selected.slug}</code> ·{' '}
                  {labels[selected.publicationState]}
                </p>
                {revision && <RevisionSummary revision={revision} />}
                {base?.decisionReason && (
                  <p className={styles.notice}>
                    Замечание проверяющего — {base.decisionReason}
                  </p>
                )}
                {selected.publishedRevision &&
                  (pending || draft || base !== selected.publishedRevision) && (
                    <p className={styles.notice}>
                      На витрине остаётся редакция{' '}
                      {selected.publishedRevision.revisionNo} до публикации
                      изменений.
                    </p>
                  )}
                {edit && revision && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => create(revision)}
                  >
                    Создать на основе
                  </button>
                )}
                {selected.revisionHistory.length > 0 && (
                  <details className={layout.editor}>
                    <summary>
                      История редакций ({selected.revisionHistory.length})
                    </summary>
                    {selected.revisionHistory.map((r) => (
                      <p key={r.id}>
                        № {r.revisionNo} · {r.displayName} ·{' '}
                        {
                          {
                            ...labels,
                            RETURNED: 'На исправлении',
                            REJECTED: 'Отклонена',
                            WITHDRAWN: 'Отозвана',
                            SUPERSEDED: 'Заменена',
                          }[r.state]
                        }{' '}
                        · {new Date(r.createdAt).toLocaleString('ru-RU')} ·
                        Автор {r.createdByUserId} {r.decisionReason}
                      </p>
                    ))}
                  </details>
                )}
                {conflict && (
                  <p role="status" className={styles.error}>
                    Конфликт версий или состояния. Ваш ввод сохранён в форме.
                    {!latest &&
                      ' Обновите карточку, чтобы посмотреть серверную редакцию.'}
                  </p>
                )}
                {latest && (
                  <section
                    className={styles.panel}
                    aria-label="Актуальная серверная редакция"
                  >
                    <h3>Актуальная серверная редакция</h3>
                    <p>{labels[latest.publicationState]}</p>
                    {(() => {
                      const current =
                        latest.pendingRevision ??
                        latestBase ??
                        latest.publishedRevision;
                      return current && <RevisionSummary revision={current} />;
                    })()}
                    {!latestBase && (
                      <p>
                        Сейчас на сервере нет доступного для редактирования
                        черновика.
                      </p>
                    )}
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() => {
                        if (confirmDiscard()) {
                          showProduct(latest);
                          setError('');
                        }
                      }}
                    >
                      Сбросить правки и открыть актуальную редакцию
                    </button>
                  </section>
                )}
                {localCopy && (
                  <LocalDraft
                    input={localCopy}
                    categories={categories}
                    brands={brands}
                  />
                )}
                {edit && base && (
                  <details
                    className={layout.editor}
                    open={Boolean(draft || base.decisionReason || dirty)}
                  >
                    <summary>
                      {draft
                        ? 'Редактировать черновик'
                        : base.decisionReason
                          ? 'Исправить редакцию'
                          : 'Редактировать опубликованный товар'}
                    </summary>
                    <ProductEditor
                      key={editorReset}
                      onDirty={setDirty}
                      conflict={conflict}
                      onTransfer={
                        latest && latestBase
                          ? (input) => {
                              if (
                                localCopy &&
                                !window.confirm(
                                  'Заменить предыдущую копию несохранённых данных?',
                                )
                              )
                                return;
                              showProduct(latest);
                              setLocalCopy(input);
                              setError('');
                            }
                          : undefined
                      }
                      product={selected}
                      revision={base}
                      categories={categories}
                      brands={brands}
                      busy={locked || mediaDirty}
                      save={(data) => {
                        if (
                          localCopy &&
                          !window.confirm(
                            'Сохранить заполненный черновик и закрыть копию прежних правок?',
                          )
                        )
                          return;
                        void command(
                          '/' + selected.id,
                          'PATCH',
                          data,
                          'Изменения сохранены.',
                        );
                      }}
                    />
                  </details>
                )}
                {draft &&
                  !pending &&
                  can('files.metadata.read') &&
                  can('catalog.products.media.write') && (
                    <ProductMediaEditor
                      key={editorReset}
                      path={catalog + '/products/' + selected.id + '/media'}
                      disabled={
                        locked || dirty || Boolean(localCopy) || conflict
                      }
                      onDirty={setMediaDirty}
                      save={(items) =>
                        void command(
                          '/' + selected.id + '/media',
                          'PUT',
                          { expectedVersion: selected.version, items },
                          'Обложка и порядок фото сохранены в черновике.',
                        )
                      }
                    />
                  )}
                <div className={layout.actions}>
                  {draft &&
                    !pending &&
                    can('catalog.products.submit') &&
                    hasLocalChanges && (
                      <p id="catalog-unsaved" role="status">
                        Есть несохранённые изменения. Сначала сохраните
                        черновик.
                      </p>
                    )}
                  {draft && !pending && can('catalog.products.submit') && (
                    <button
                      aria-describedby={
                        hasLocalChanges ? 'catalog-unsaved' : undefined
                      }
                      disabled={locked || hasLocalChanges || conflict}
                      type="button"
                      onClick={() =>
                        !hasLocalChanges &&
                        !conflict &&
                        void command(
                          '/' + selected.id + '/submit',
                          'POST',
                          { expectedVersion: selected.version },
                          'Редакция отправлена на проверку.',
                        )
                      }
                    >
                      Отправить на проверку
                    </button>
                  )}
                  {pending && can('catalog.products.publish') && (
                    <form
                      className={styles.form}
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!reason.trim() || locked || conflict) return;
                        void command(
                          '/' + selected.id + '/review',
                          'POST',
                          {
                            expectedVersion: selected.version,
                            revisionId: pending.id,
                            decision: 'RETURN_FOR_CHANGES',
                            reason: reason.trim(),
                          },
                          'Редакция возвращена на исправление.',
                        );
                      }}
                    >
                      <label>
                        Причина возврата
                        <textarea
                          required
                          maxLength={1000}
                          value={reason}
                          disabled={locked}
                          onChange={(event) => setReason(event.target.value)}
                        />
                      </label>
                      <button
                        type="submit"
                        className={styles.secondary}
                        disabled={locked || conflict || !reason.trim()}
                      >
                        Вернуть на исправление
                      </button>
                    </form>
                  )}
                  {pending && can('catalog.products.publish') && (
                    <button
                      disabled={locked || conflict || hasLocalChanges}
                      type="button"
                      onClick={() =>
                        void command(
                          '/' + selected.id + '/review',
                          'POST',
                          {
                            expectedVersion: selected.version,
                            revisionId: pending.id,
                            decision: 'PUBLISH',
                          },
                          'Редакция опубликована.',
                        )
                      }
                    >
                      Опубликовать редакцию {pending.revisionNo}
                    </button>
                  )}
                  {selected.publicationState !== 'ARCHIVED' &&
                    can('catalog.products.archive') && (
                      <button
                        className={styles.danger}
                        type="button"
                        disabled={locked || hasLocalChanges || conflict}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Архивировать товар «' +
                                selected.slug +
                                '»? Карточка исчезнет с витрины, незавершённая проверка будет отменена.',
                            )
                          )
                            void command(
                              '/' + selected.id + '/archive',
                              'POST',
                              { expectedVersion: selected.version },
                              'Товар архивирован.',
                            );
                        }}
                      >
                        Архивировать
                      </button>
                    )}
                  {selected.publishedRevision && (
                    <Link
                      onNavigate={(event) => {
                        if (!confirmDiscard()) event.preventDefault();
                      }}
                      target="_blank"
                      rel="noopener noreferrer"
                      href={
                        '/catalog/product/' + encodeURIComponent(selected.slug)
                      }
                    >
                      Публичная карточка
                    </Link>
                  )}
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => void run(() => refreshProduct(selected.id))}
                  >
                    Обновить карточку
                  </button>
                </div>
              </>
            ) : (
              <p>
                {edit
                  ? 'Выберите товар из списка или создайте черновик.'
                  : 'Выберите товар из списка. Создание и редактирование недоступны.'}
              </p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
