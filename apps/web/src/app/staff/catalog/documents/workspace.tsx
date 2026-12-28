'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import * as api from './api';
import {
  access,
  sameSession,
  bindingItems,
  canAttach,
  canDownload,
  editableDraft,
  initialView,
  makeDraft,
  makePublish,
  nextOrder,
  pendingReview,
  productStatus,
  revisionAt,
  revisionViewLabel,
  sameBindings,
  validBindings,
  validPlain,
  validUuid,
  MAX_DOCUMENTS,
  type Asset,
  type Audit,
  type DraftItem,
  type Product,
  type RevisionView,
  type RightsInput,
  type Session,
  type UploadCommand,
} from './model';
import {
  AssetLibrary,
  AuditPanel,
  BindingList,
  DraftEditor,
  PublicationForm,
  UploadPanel,
} from './panels';
import styles from './documents.module.css';

const emptyPage = <T,>(): api.Page<T> => ({
  data: [],
  meta: { nextCursor: null },
});
const unknownError =
  'Не удалось получить подтверждённый ответ. Проверьте соединение и актуальное состояние перед повтором.';
class SessionChanged extends Error {
  constructor() {
    super('Сотрудник или права доступа изменились. Откройте товар заново.');
  }
}
class VisibilityPending extends Error {
  constructor() {
    super(
      'Вкладка была неактивна. Дождитесь повторной проверки сессии, затем обновите данные или повторите действие вручную.',
    );
  }
}
const message = (e: unknown) =>
  e instanceof api.ApiError ||
  e instanceof SessionChanged ||
  e instanceof VisibilityPending
    ? e.message
    : unknownError;
const uncertain = (e: unknown) =>
  !(e instanceof api.ApiError) || e.status >= 500 || e.status === 409;
function appendPage<T>(
  current: api.Page<T>,
  next: api.Page<T>,
  key: (x: T) => string,
) {
  if (next.meta.nextCursor && next.meta.nextCursor === current.meta.nextCursor)
    throw new api.ApiError(502, 'INTERNAL_ERROR');
  const map = new Map(current.data.map((x) => [key(x), x]));
  for (const x of next.data) map.set(key(x), x);
  return { data: [...map.values()], meta: next.meta };
}

export default function DocumentWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [products, setProducts] = useState<api.Page<Product>>(emptyPage);
  const [productsLoaded, setProductsLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [context, setContext] = useState<api.Context | null>(null);
  const [view, setView] = useState<RevisionView>('draft');
  const [draft, setDraft] = useState<DraftItem[]>([]);
  const [rights, setRights] = useState<Record<string, RightsInput>>({});
  const [audit, setAudit] = useState<api.Page<Audit> | null>(null);
  const [stale, setStale] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<UploadCommand | null>(
    null,
  );
  const [uploadReset, setUploadReset] = useState(0);
  const [uploadDirty, setUploadDirty] = useState(false);
  const [assetReset, setAssetReset] = useState(0);
  const [revokeDirty, setRevokeDirty] = useState(false);
  const lock = useRef(false);
  const active = useRef<AbortController | null>(null);
  const queuedRecheck = useRef(false);
  const visibilityCheck = useRef<() => void>(() => {});
  const allowed = access(session);
  const product = context?.product;
  const draftDirty = Boolean(
    context && !sameBindings(draft, bindingItems(context.documents.draft)),
  );
  const rightsDirty = Object.values(rights).some(
    (x) => x.confirmed || x.confirmationRef || x.rightsTerm || x.deadline,
  );
  const hasChanges =
    draftDirty ||
    rightsDirty ||
    uploadDirty ||
    Boolean(pendingUpload) ||
    revokeDirty;
  const disabled = busy || checking || stale;
  const canEdit = Boolean(product && editableDraft(product));
  const rows = context?.documents[view] ?? [];
  const revision = product && revisionAt(product, view);
  const publishedBody =
    product &&
    context &&
    makePublish(
      product,
      context.documents.pending,
      context.assets.data,
      rights,
    );
  const productSearch = search.trim().toLocaleLowerCase('ru-RU');
  const filtered = products.data.filter((item) =>
    [
      item.slug,
      item.manufacturerName,
      item.originalPartNumber,
      item.modification,
    ].some((v) => v?.toLocaleLowerCase('ru-RU').includes(productSearch)),
  );

  function confirmDiscard() {
    return (
      !hasChanges ||
      window.confirm(
        'Сбросить несохранённые данные? Если загрузка не подтвердилась, оригинал уже мог поступить в карантин.',
      )
    );
  }
  function clearContext() {
    setSelectedId(null);
    setContext(null);
    setDraft([]);
    setRights({});
    setAudit(null);
    setStale(false);
    setPendingUpload(null);
    setUploadDirty(false);
    setRevokeDirty(false);
    setUploadReset((x) => x + 1);
    setAssetReset((x) => x + 1);
  }
  function installSession(value: Session | null) {
    sessionRef.current = value;
    setSession(value);
    setProducts(emptyPage());
    setProductsLoaded(false);
    setNotice('');
    setError('');
    setSearch('');
    clearContext();
  }
  function show(next: api.Context, preferred?: RevisionView) {
    setContext(next);
    setSelectedId(next.product.id);
    setView(
      preferred && revisionAt(next.product, preferred)
        ? preferred
        : initialView(next.product),
    );
    setDraft(bindingItems(next.documents.draft));
    setRights({});
    setAudit(null);
    setStale(false);
    setRevokeDirty(false);
    setAssetReset((x) => x + 1);
  }
  function visibilityPending() {
    return queuedRecheck.current || document.visibilityState !== 'visible';
  }
  function beforeProtectedFollowUp() {
    if (visibilityPending()) throw new VisibilityPending();
  }
  async function bootstrap(signal: AbortSignal, openLink = false) {
    const next = await api.session(signal);
    if (signal.aborted) return;
    installSession(next);
    if (!access(next).read) return;
    beforeProtectedFollowUp();
    const first = await api.products(null, signal);
    if (signal.aborted) return;
    beforeProtectedFollowUp();
    setProducts(first);
    setProductsLoaded(true);
    if (openLink) {
      const target = new URLSearchParams(window.location.search).get(
        'productId',
      );
      if (target && validUuid(target)) {
        setSelectedId(target.toLowerCase());
        const initial = await api.context(
          target.toLowerCase(),
          signal,
          beforeProtectedFollowUp,
        );
        if (!signal.aborted) show(initial);
      }
    }
  }
  async function verify(signal: AbortSignal) {
    let now: Session;
    try {
      now = await api.session(signal);
    } catch (e) {
      if (!signal.aborted) installSession(null);
      throw e;
    }
    if (!sameSession(sessionRef.current, now)) {
      installSession(now);
      // A new employee or changed permission set does not inherit the previous
      // command or its product scope. Load fresh data only on explicit action.
      throw new SessionChanged();
    }
    sessionRef.current = now;
    setSession(now);
    return now;
  }
  function dispatchGuard(signal: AbortSignal): api.DispatchGuard {
    return {
      assertVisible: beforeProtectedFollowUp,
      reauthorize: async () => {
        beforeProtectedFollowUp();
        await verify(signal);
      },
    };
  }
  // Release the single operation lock without exposing old private data. A
  // visibility event during bootstrap, another command or recheck is always
  // drained after that operation. Only the latest visible, verified epoch
  // may leave the sensitive workbench unhidden.
  function finishOperation(controller: AbortController) {
    if (active.current !== controller) return;
    active.current = null;
    lock.current = false;
    if (controller.signal.aborted) return;
    setBusy(false);
    if (document.visibilityState !== 'visible') {
      queuedRecheck.current = true;
      setChecking(true);
    } else if (queuedRecheck.current) {
      setChecking(true);
      queueMicrotask(() => {
        if (queuedRecheck.current && !lock.current) visibilityCheck.current();
      });
    } else {
      setChecking(false);
    }
  }
  async function run(
    action: (signal: AbortSignal) => Promise<void>,
    options: {
      verify?: boolean;
      preserveMessages?: boolean;
      visibilityOnly?: boolean;
    } = {},
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const controller = new AbortController();
    active.current = controller;
    if (!options.preserveMessages) {
      setError('');
      setNotice('');
    }
    try {
      if (options.verify !== false) await verify(controller.signal);
      // Do not start a new user command after a tab/session visibility change.
      // An already-sent mutation may have committed; never cancel or retry it
      // here. Keep the forms and let the employee repeat an unsent action.
      if (!options.visibilityOnly) beforeProtectedFollowUp();
      await action(controller.signal);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof api.ApiError && caught.status === 401)
        installSession(null);
      else if (caught instanceof api.ApiError && caught.status === 403) {
        // Clear all privileged content before a permission/origin/CSRF denial is rechecked.
        installSession(null);
        try {
          const now = await api.session(controller.signal);
          installSession(now);
          if (access(now).read && !visibilityPending()) {
            setProducts(await api.products(null, controller.signal));
            setProductsLoaded(true);
          }
        } catch {
          installSession(null);
        }
      }
      setError(message(caught));
    } finally {
      finishOperation(controller);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    lock.current = true;
    if (document.visibilityState !== 'visible') queuedRecheck.current = true;
    void bootstrap(controller.signal, true)
      .catch((e) => {
        if (!controller.signal.aborted) {
          if (e instanceof api.ApiError && [401, 403].includes(e.status))
            installSession(null);
          if (!(e instanceof api.ApiError && e.status === 401))
            setError(message(e));
        }
      })
      .finally(() => finishOperation(controller));
    return () => {
      queuedRecheck.current = false;
      active.current?.abort();
      active.current = null;
      controller.abort();
      lock.current = false;
    };
    // Bootstrap once; subsequent reads and commands are explicit.
  }, []);
  useEffect(() => {
    if (!hasChanges && !busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasChanges, busy]);
  visibilityCheck.current = () => {
    // Queue *both* transitions, including a second transition while we are
    // awaiting the previous session check. Never unhide from an outer finally.
    queuedRecheck.current = true;
    setChecking(true);
    if (document.visibilityState !== 'visible' || lock.current) return;
    queuedRecheck.current = false;
    if (!sessionRef.current) {
      setChecking(false);
      return;
    }
    void run(async () => {}, { preserveMessages: true, visibilityOnly: true });
  };
  useEffect(() => {
    const handler = () => visibilityCheck.current();
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(
      async (signal) => {
        await api.login(
          String(data.get('email') ?? ''),
          String(data.get('password') ?? ''),
          signal,
          { assertVisible: beforeProtectedFollowUp },
        );
        form.reset();
        await bootstrap(signal, true);
      },
      { verify: false },
    );
  }
  function selectProduct(id: string) {
    if (
      busy ||
      checking ||
      !allowed.read ||
      !validUuid(id) ||
      !confirmDiscard()
    )
      return;
    void run(async (signal) => {
      clearContext();
      setSelectedId(id);
      show(await api.context(id, signal, beforeProtectedFollowUp));
    });
  }
  function refreshContext() {
    if (!selectedId || busy || checking || !allowed.read) return;
    if (
      (draftDirty || rightsDirty || revokeDirty) &&
      !window.confirm(
        'Обновить серверную редакцию и сбросить локальные правки состава/прав?',
      )
    )
      return;
    // Keep an ambiguous upload command (including its original File and idempotency key) intact.
    void run(async (signal) => {
      setStale(true);
      show(
        await api.context(selectedId, signal, beforeProtectedFollowUp),
        view,
      );
      setNotice('Серверное состояние обновлено.');
    });
  }
  async function refreshAfter(
    signal: AbortSignal,
    id: string,
    preferred?: RevisionView,
  ) {
    setStale(true);
    const next = await api.context(id, signal, beforeProtectedFollowUp);
    show(next, preferred);
    // Refresh the currently loaded product's summary without losing the list page.
    setProducts((old) => ({
      ...old,
      data: old.data.map((p) => (p.id === id ? next.product : p)),
    }));
  }
  function sendUpload(command: UploadCommand) {
    if (
      !product ||
      !allowed.write ||
      disabled ||
      product.publicationState === 'ARCHIVED' ||
      command.productId !== product.id
    )
      return;
    if (pendingUpload && command !== pendingUpload) return;
    void run(async (signal) => {
      setPendingUpload(command);
      let receipt: Awaited<ReturnType<typeof api.upload>>;
      try {
        receipt = await api.upload(command, signal, dispatchGuard(signal));
      } catch (e) {
        if (e instanceof api.ApiError && [400, 413, 415].includes(e.status))
          setPendingUpload(null);
        throw e;
      }
      setPendingUpload(null);
      setUploadReset((x) => x + 1);
      setUploadDirty(false);
      setNotice(
        `Оригинал № ${receipt.data.assetId.slice(-8)} принят в карантин. Это ещё не технический допуск.`,
      );
      try {
        beforeProtectedFollowUp();
        const next = await api.assets(product.id, null, signal);
        setContext((old) =>
          old?.product.id === product.id ? { ...old, assets: next } : old,
        );
      } catch (e) {
        setStale(true);
        throw e;
      }
    });
  }
  function stopUploadRetry() {
    if (
      !pendingUpload ||
      busy ||
      !window.confirm(
        'Прекратить повтор? Сервер мог уже принять этот оригинал. Сначала обновите список и убедитесь, что новой загрузки не нужно.',
      )
    )
      return;
    setPendingUpload(null);
    setUploadReset((x) => x + 1);
    setUploadDirty(false);
    setStale(true);
    setError('');
    setNotice('Повтор отменён. Обновите список перед новой загрузкой.');
  }
  function attach(asset: Asset) {
    if (
      !context ||
      !allowed.write ||
      disabled ||
      !canEdit ||
      !canAttach(asset) ||
      draft.length >= MAX_DOCUMENTS ||
      draft.some((x) => x.assetId === asset.assetId) ||
      !context.assets.data.some((x) => x.assetId === asset.assetId)
    )
      return;
    setDraft((old) => [
      ...old,
      {
        assetId: asset.assetId,
        kind: 'PASSPORT',
        displayName: 'Паспорт изделия',
        sortOrder: nextOrder(old),
      },
    ]);
    setView('draft');
    setNotice('Паспорт добавлен локально. Сохраните состав черновика.');
    setError('');
  }
  function save() {
    if (!product || !allowed.write || disabled || !draftDirty) return;
    const body = makeDraft(product, draft);
    if (!body) return;
    void run(async (signal) => {
      try {
        const receipt = await api.replaceDraft(
          product.id,
          body,
          signal,
          dispatchGuard(signal),
        );
        if (receipt.data.id !== product.id)
          throw new api.ApiError(502, 'INTERNAL_ERROR');
        setNotice('Состав черновика сохранён. Публикация не выполнена.');
        await refreshAfter(signal, product.id, 'draft');
      } catch (e) {
        if (uncertain(e)) setStale(true);
        throw e;
      }
    });
  }
  function submit() {
    if (
      !product ||
      !allowed.submit ||
      disabled ||
      !canEdit ||
      draftDirty ||
      !context?.documents.draft.length ||
      pendingUpload
    )
      return;
    if (
      !window.confirm(
        'Отправить сохранённую редакцию товара на проверку? Публичная карточка не изменится.',
      )
    )
      return;
    void run(async (signal) => {
      try {
        const receipt = await api.submitDraft(
          product.id,
          product.version,
          signal,
          dispatchGuard(signal),
        );
        if (receipt.data.id !== product.id)
          throw new api.ApiError(502, 'INTERNAL_ERROR');
        setNotice('Сохранённая редакция отправлена на проверку.');
        await refreshAfter(signal, product.id, 'pending');
      } catch (e) {
        if (uncertain(e)) setStale(true);
        throw e;
      }
    });
  }
  function publish() {
    if (
      !product ||
      !context ||
      !allowed.publish ||
      disabled ||
      view !== 'pending' ||
      pendingUpload
    )
      return;
    const body = makePublish(
      product,
      context.documents.pending,
      context.assets.data,
      rights,
    );
    if (!body) return;
    if (
      !window.confirm(
        `Опубликовать редакцию № ${product.pendingRevision!.revisionNo} вместе с ${body.attestations.length} паспортами? Предыдущая опубликованная редакция будет заменена.`,
      )
    )
      return;
    void run(async (signal) => {
      const currentBody = makePublish(
        product,
        context.documents.pending,
        context.assets.data,
        rights,
      );
      if (!currentBody) {
        setError('Проверьте актуальные сроки прав.');
        return;
      }
      try {
        const receipt = await api.publish(
          product.id,
          currentBody,
          signal,
          dispatchGuard(signal),
        );
        if (receipt.data.id !== product.id)
          throw new api.ApiError(502, 'INTERNAL_ERROR');
        setNotice('Сервер подтвердил публикацию редакции и прав на паспорта.');
        await refreshAfter(signal, product.id, 'published');
      } catch (e) {
        if (uncertain(e)) setStale(true);
        throw e;
      }
    });
  }
  function revoke(asset: Asset, reason: string) {
    if (
      !product ||
      !context ||
      !allowed.revoke ||
      disabled ||
      asset.status === 'REVOKED' ||
      !validPlain(reason, 1000) ||
      !context.assets.data.some(
        (a) => a.assetId === asset.assetId && a.status !== 'REVOKED',
      )
    )
      return;
    if (
      (draftDirty || rightsDirty || pendingUpload) &&
      !window.confirm(
        'Отзыв независим от состава. Обновить редакцию после отзыва, сбросив локальные правки?',
      )
    )
      return;
    void run(async (signal) => {
      try {
        const receipt = await api.revoke(
          product.id,
          asset.assetId,
          { reason },
          signal,
          dispatchGuard(signal),
        );
        if (
          receipt.data.assetId !== asset.assetId ||
          receipt.data.status !== 'REVOKED'
        )
          throw new api.ApiError(502, 'INTERNAL_ERROR');
        setNotice('Оригинал отозван. Доступ к нему закрыт, история сохранена.');
        await refreshAfter(signal, product.id, view);
      } catch (e) {
        if (uncertain(e)) setStale(true);
        throw e;
      }
    });
  }
  function download(assetId: string) {
    if (
      !product ||
      !context ||
      !allowed.read ||
      disabled ||
      !context.assets.data.some((a) => a.assetId === assetId && canDownload(a))
    )
      return;
    void run(async (signal) => {
      const blob = await api.download(product.id, assetId, signal);
      await verify(signal);
      beforeProtectedFollowUp();
      api.saveDownload(blob, assetId);
      setNotice('Подтверждённый оригинал передан для скачивания.');
    });
  }
  function loadMoreAssets() {
    if (
      !product ||
      !context ||
      disabled ||
      !allowed.read ||
      !context.assets.meta.nextCursor
    )
      return;
    const old = context.assets;
    void run(async (signal) => {
      const next = await api.assets(product.id, old.meta.nextCursor, signal);
      setContext((value) =>
        value?.product.id === product.id
          ? { ...value, assets: appendPage(old, next, (a) => a.assetId) }
          : value,
      );
    });
  }
  function loadAudit(more = false) {
    if (
      !product ||
      !allowed.audit ||
      busy ||
      checking ||
      (more && !audit?.meta.nextCursor)
    )
      return;
    const old = audit;
    void run(async (signal) => {
      const page = await api.audit(
        product.id,
        more ? old!.meta.nextCursor : null,
        signal,
      );
      setAudit(more && old ? appendPage(old, page, (e) => e.eventId) : page);
    });
  }
  function productList(more = false) {
    if (
      !allowed.read ||
      busy ||
      checking ||
      (more && !products.meta.nextCursor)
    )
      return;
    const old = products;
    void run(async (signal) => {
      const next = await api.products(
        more ? old.meta.nextCursor : null,
        signal,
      );
      setProducts(more ? appendPage(old, next, (p) => p.id) : next);
      setProductsLoaded(true);
    });
  }

  return (
    <main className={styles.shell} aria-busy={busy || checking}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>SHOP-STDU · РАБОЧЕЕ МЕСТО КАТАЛОГА</p>
          <nav className={styles.breadcrumbs} aria-label="Разделы каталога">
            <Link
              href="/staff/catalog/products"
              onNavigate={(e) => {
                if (busy || !confirmDiscard()) e.preventDefault();
              }}
            >
              Товары
            </Link>
            <span aria-hidden="true">/</span>
            <span aria-current="page">Документы</span>
          </nav>
          <h1>Паспорта товаров</h1>
          <p className={styles.subtitle}>
            Оригиналы PDF, состав редакции и отдельное решение о публикации.
          </p>
        </div>
        {session && !checking && (
          <div className={styles.identity}>
            <span>{session.displayName}</span>
            <button
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                if (confirmDiscard())
                  void run(
                    async (signal) => {
                      await api.logout(signal, dispatchGuard(signal));
                      installSession(null);
                    },
                    { verify: false },
                  );
              }}
            >
              Выйти
            </button>
          </div>
        )}
      </header>
      {error && !checking && (
        <div className={styles.error} role="alert">
          <strong>Не удалось выполнить операцию</strong>
          <p>{error}</p>
        </div>
      )}
      {notice && !checking && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {checking && (
        <div className={styles.card} role="status">
          Проверяем права сотрудника…
        </div>
      )}
      {!session ? (
        checking ? null : (
          <section
            className={`${styles.card} ${styles.login}`}
            aria-labelledby="login-heading"
          >
            <h2 id="login-heading">Вход сотрудника</h2>
            <p className={styles.muted}>
              Документы хранятся в закрытом разделе.
            </p>
            <form className={styles.form} onSubmit={login}>
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                  disabled={busy}
                />
              </label>
              <label>
                Пароль
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  disabled={busy}
                />
              </label>
              <button disabled={busy} type="submit">
                Войти
              </button>
            </form>
          </section>
        )
      ) : !allowed.read ? (
        <section className={styles.card}>
          <h2>Раздел недоступен</h2>
          <p role="status">
            {session.passwordChangeRequired
              ? 'Сначала смените пароль сотрудника в основном рабочем месте.'
              : 'Для доступа нужны разрешения на чтение товаров и документов. Обратитесь к администратору.'}
          </p>
          <button
            className={styles.secondary}
            disabled={busy}
            type="button"
            onClick={() =>
              void run(
                async (signal) => {
                  await bootstrap(signal);
                },
                { verify: false },
              )
            }
          >
            Проверить права снова
          </button>
        </section>
      ) : (
        <div hidden={checking}>
          <div className={styles.permissionBar}>
            <span>
              <span className={styles.lockIcon} aria-hidden="true">
                ●
              </span>{' '}
              Закрытый раздел
            </span>
            <div aria-label="Доступные операции">
              <span>Чтение</span>
              {allowed.write && <span>Запись</span>}
              {allowed.submit && <span>Отправка на проверку</span>}
              {allowed.publish && <span>Публикация</span>}
              {allowed.revoke && <span>Отзыв</span>}
              {allowed.audit && <span>История</span>}
            </div>
          </div>
          <div className={styles.workspace}>
            <aside
              className={`${styles.card} ${styles.products}`}
              aria-labelledby="products-heading"
            >
              <div className={styles.cardHead}>
                <h2 id="products-heading">Товары</h2>
                <span className={styles.count}>{products.data.length}</span>
              </div>
              <label>
                Поиск среди загруженных
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Артикул или производитель"
                />
              </label>
              <button
                className={styles.secondary}
                type="button"
                disabled={busy}
                onClick={() => productList()}
              >
                Обновить список
              </button>
              {filtered.length ? (
                <ul className={styles.productRows}>
                  {filtered.map((item) => (
                    <li key={item.id}>
                      <button
                        className={styles.productButton}
                        type="button"
                        disabled={busy}
                        aria-current={
                          selectedId === item.id ? 'true' : undefined
                        }
                        onClick={() => selectProduct(item.id)}
                      >
                        <strong>{item.originalPartNumber || item.slug}</strong>
                        <span>
                          {item.manufacturerName || item.slug}
                          {item.modification ? ` · ${item.modification}` : ''}
                        </span>
                        <span className={styles.productState}>
                          {productStatus[item.publicationState]}
                          {item.pendingRevisionId &&
                          item.publicationState === 'PUBLISHED'
                            ? ' · новая редакция на проверке'
                            : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.muted}>
                  {busy
                    ? 'Загрузка…'
                    : productsLoaded
                      ? 'Нет товаров на загруженной странице.'
                      : 'Список пока не загружен. Обновите список товаров.'}
                </p>
              )}
              {products.meta.nextCursor && (
                <button
                  className={styles.secondary}
                  type="button"
                  disabled={busy}
                  onClick={() => productList(true)}
                >
                  Показать ещё товары
                </button>
              )}
            </aside>
            <div className={styles.detail}>
              {!context || !product ? (
                <section className={`${styles.card} ${styles.start}`}>
                  <div className={styles.startIcon} aria-hidden="true">
                    PDF
                  </div>
                  <h2>
                    {selectedId
                      ? 'Карточка ещё не загружена'
                      : 'Выберите товар'}
                  </h2>
                  <p>
                    {selectedId
                      ? 'Обновите данные, чтобы получить текущие редакции и оригиналы.'
                      : 'Выберите товар в списке. Здесь появятся состав черновика, текущий допуск оригиналов и решение по редакции.'}
                  </p>
                  {selectedId && (
                    <button
                      className={styles.secondary}
                      type="button"
                      disabled={busy}
                      onClick={refreshContext}
                    >
                      Повторить загрузку товара
                    </button>
                  )}
                </section>
              ) : (
                <>
                  <section
                    className={`${styles.card} ${styles.contextCard}`}
                    aria-labelledby="context-heading"
                  >
                    <div className={styles.contextTop}>
                      <div>
                        <p className={styles.caption}>Контекст товара</p>
                        <h2 id="context-heading">
                          {(
                            product.pendingRevision ??
                            product.editorRevision ??
                            product.publishedRevision
                          )?.displayName ?? product.slug}
                        </h2>
                        <p className={styles.muted}>
                          {product.manufacturerName || '—'} ·{' '}
                          {product.originalPartNumber || product.slug}
                        </p>
                      </div>
                      <div className={styles.contextMeta}>
                        <span className={`${styles.badge} ${styles.neutral}`}>
                          {productStatus[product.publicationState]}
                        </span>
                        <span className={styles.version}>
                          Версия {product.version}
                        </span>
                      </div>
                    </div>
                    <div className={styles.steps} aria-label="Этапы работы">
                      <span className={styles.step}>
                        <b>1</b> Оригинал и карантин
                      </span>
                      <span className={styles.step}>
                        <b>2</b> Состав редакции
                      </span>
                      <span className={styles.step}>
                        <b>3</b> Права и решение
                      </span>
                    </div>
                    <div className={styles.contextFoot}>
                      <span className={styles.muted}>
                        Публикация — только вручную. Пока редакция на проверке,
                        посетитель видит прежнюю версию.
                      </span>
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={busy}
                        onClick={refreshContext}
                      >
                        Обновить карточку
                      </button>
                    </div>
                  </section>
                  {stale && (
                    <div className={styles.warning} role="alert">
                      <strong>Данные требуют сверки</strong>
                      <p>
                        Обновите карточку. Пока актуальная версия не загружена,
                        изменение и скачивание заблокированы; запрос не будет
                        повторён автоматически.
                      </p>
                    </div>
                  )}
                  <div className={styles.columns}>
                    <section
                      className={styles.card}
                      aria-labelledby="revision-heading"
                    >
                      <div className={styles.cardHead}>
                        <div>
                          <p className={styles.caption}>02 · Состав</p>
                          <h2 id="revision-heading">Документы редакции</h2>
                        </div>
                      </div>
                      <nav
                        aria-label="Редакции товара"
                        className={styles.revisionTabs}
                      >
                        {(['draft', 'pending', 'published'] as const).map(
                          (tab) => {
                            const r = revisionAt(product, tab);
                            return (
                              <button
                                key={tab}
                                type="button"
                                className={styles.tab}
                                aria-pressed={view === tab}
                                disabled={busy || !r}
                                onClick={() => setView(tab)}
                              >
                                <span>{revisionViewLabel[tab]}</span>
                                <small>{r ? `№ ${r.revisionNo}` : 'нет'}</small>
                              </button>
                            );
                          },
                        )}
                      </nav>
                      {revision ? (
                        <>
                          <div className={styles.revisionInfo}>
                            <span>Редакция № {revision.revisionNo}</span>
                            <small>V2 · {rows.length} докум.</small>
                          </div>
                          {view === 'draft' && allowed.write && canEdit ? (
                            <DraftEditor
                              rows={draft}
                              saved={context.documents.draft}
                              assets={context.assets.data}
                              busy={disabled}
                              dirty={draftDirty}
                              valid={validBindings(draft)}
                              onChange={setDraft}
                              onSave={save}
                            />
                          ) : (
                            <BindingList rows={rows} />
                          )}
                          {view === 'draft' && canEdit && allowed.submit && (
                            <div className={styles.submitStep}>
                              <h3>Передать на проверку</h3>
                              <p className={styles.muted}>
                                Состав должен быть сохранён. Отправка не
                                публикует товар и не подтверждает права.
                              </p>
                              <button
                                type="button"
                                disabled={
                                  disabled ||
                                  draftDirty ||
                                  !context.documents.draft.length ||
                                  Boolean(pendingUpload)
                                }
                                className={styles.secondary}
                                onClick={submit}
                              >
                                Отправить редакцию на проверку
                              </button>
                            </div>
                          )}
                          {view === 'pending' &&
                          pendingReview(product) &&
                          allowed.publish ? (
                            <PublicationForm
                              rows={context.documents.pending}
                              assets={context.assets.data}
                              inputs={rights}
                              busy={disabled || Boolean(pendingUpload)}
                              ready={Boolean(publishedBody)}
                              hasMore={Boolean(context.assets.meta.nextCursor)}
                              onChange={(id, value) =>
                                setRights((old) => ({ ...old, [id]: value }))
                              }
                              onPublish={publish}
                            />
                          ) : (
                            view === 'pending' && (
                              <p className={styles.muted}>
                                Публикация с паспортами доступна сотруднику с
                                отдельными правами на решение. Возврат и
                                отклонение — в обычном рабочем месте товаров.
                              </p>
                            )
                          )}
                          {view === 'published' && (
                            <p className={styles.muted}>
                              Это сохранённый состав опубликованной редакции.
                              Доступ к каждому оригиналу всё равно зависит от
                              текущего допуска, прав и отзыва.
                            </p>
                          )}
                        </>
                      ) : (
                        <div className={styles.empty}>
                          <strong>Нет редакции для работы</strong>
                          <p>
                            Создайте или измените черновик в разделе «Товары».
                          </p>
                        </div>
                      )}
                    </section>
                    <div className={styles.sideActions}>
                      {allowed.write &&
                        product.publicationState !== 'ARCHIVED' && (
                          <UploadPanel
                            key={product.id + ':upload:' + uploadReset}
                            productId={product.id}
                            busy={disabled}
                            running={busy || checking}
                            pending={pendingUpload}
                            submit={sendUpload}
                            abandon={stopUploadRetry}
                            onDirty={setUploadDirty}
                          />
                        )}
                      <AssetLibrary
                        key={product.id + ':assets:' + assetReset}
                        context={context}
                        draft={draft}
                        busy={busy || checking}
                        stale={stale}
                        canWrite={allowed.write}
                        canRevoke={allowed.revoke}
                        canEdit={canEdit}
                        onMore={loadMoreAssets}
                        onRefresh={refreshContext}
                        onAttach={attach}
                        onDownload={download}
                        onRevoke={revoke}
                        onDirty={setRevokeDirty}
                      />
                    </div>
                  </div>
                  {allowed.audit && (
                    <AuditPanel
                      page={audit}
                      busy={busy || checking}
                      onLoad={() => loadAudit()}
                      onMore={() => loadAudit(true)}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
