'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  contentApi,
  errorMessage,
  RequestError,
  UnknownResult,
} from '../../../../lib/content/api';
import {
  blank,
  canonical,
  KINDS,
  STATES,
  type Detail,
  type Draft,
  type Kind,
  type ListItem,
  type PermissionSet,
  type Preview,
  type Receipt,
  type WithdrawReason,
} from '../../../../lib/content/types';
import {
  referencePattern,
  slugIssue,
  validateDraft,
  type Issue,
} from '../../../../lib/content/validation';
import ContentTemplate from '../../../../components/content-templates/template';
import Editor, { Field } from './editor';
import styles from './workspace.module.css';

type Tab = 'draft' | 'preview' | 'publish';
type Sync = {
  kind: 'conflict' | 'unknown' | 'receipt';
  id: string | null;
  receipt?: Receipt;
  action: string;
  current?: Detail;
  searched?: boolean;
};
type Retained = {
  userId: string;
  form: Draft;
  source: string | null;
  slug: string;
  creating: boolean;
  id: string | null;
  pending: Sync | null;
  dirty: boolean;
};
const reasonLabels: Record<WithdrawReason, string> = {
  OWNER_REQUESTED: 'Решение владельца',
  CONTENT_CORRECTION: 'Корректировка содержания',
  RIGHTS_REVOKED: 'Права отозваны',
};
const issueLabels: Record<string, string> = {
  REQUIRED_TEXT: 'Обязательный текст',
  REQUIRED_LIST: 'Обязательный список',
  SOURCE_REQUIRED: 'Нужен источник',
  BOM_REQUIRED: 'Нужна типовая спецификация',
  PRODUCT_NOT_PUBLISHED: 'Товар недоступен публично',
};
type Confirm = {
  kind: 'publish' | 'withdraw';
  id: string;
  version: number;
  revisionId: string;
  revisionNo: number;
  ownerApprovalReference: string;
  engineeringApprovalReference: string | null;
  reason: WithdrawReason;
};
export default function Workspace() {
  const [session, setSession] = useState<PermissionSet | null>(null),
    [checking, setChecking] = useState(true),
    [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<ListItem[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [filter, setFilter] = useState<Kind | ''>(''),
    [listError, setListError] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null),
    [form, setForm] = useState<Draft | null>(null),
    [source, setSource] = useState<string | null>(null),
    [creating, setCreating] = useState(false),
    [slug, setSlug] = useState('');
  const [tab, setTab] = useState<Tab>('draft'),
    [preview, setPreview] = useState<Preview | null>(null),
    [sync, setSync] = useState<Sync | null>(null),
    [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [retained, setRetained] = useState<Retained | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [approval, setApproval] = useState(''),
    [engineering, setEngineering] = useState(''),
    [rights, setRights] = useState(false),
    [reason, setReason] = useState<WithdrawReason>('OWNER_REQUESTED'),
    [confirm, setConfirm] = useState<Confirm | null>(null);
  const reauth = useRef<() => Promise<void>>(async () => {});
  const lock = useRef(false),
    mounted = useRef(false),
    dialog = useRef<HTMLDialogElement>(null),
    cancelButton = useRef<HTMLButtonElement>(null),
    titleRef = useRef<HTMLHeadingElement>(null),
    invoker = useRef<HTMLElement | null>(null);
  const read =
    !!session?.permissions.includes('content.pages.read') &&
    !session.passwordChangeRequired;
  const write = read && !!session?.permissions.includes('content.pages.write'),
    publish = read && !!session?.permissions.includes('content.pages.publish');
  const dirty =
    !!form &&
    (creating
      ? JSON.stringify(form) !== JSON.stringify(blank(form.kind)) ||
        source !== null ||
        slug !== ''
      : JSON.stringify(form) !==
          JSON.stringify(detail?.latestRevision.payload) ||
        source !== detail?.latestRevision.sourceReference);
  function resetProof() {
    dialog.current?.close();
    setApproval('');
    setEngineering('');
    setRights(false);
    setReason('OWNER_REQUESTED');
    setConfirm(null);
  }
  function rememberLocal(pending?: Sync) {
    if (session && form && (dirty || sync || pending)) {
      const backlog = pending ?? sync;
      setRetained({
        userId: session.userId,
        form,
        source,
        slug,
        creating,
        id: detail?.id ?? null,
        pending: backlog ? { ...backlog, current: undefined } : null,
        dirty,
      });
    }
  }
  function wipe() {
    setRows([]);
    setCursor(null);
    setDetail(null);
    setForm(null);
    setSource(null);
    setSlug('');
    setCreating(false);
    setPreview(null);
    setIssues([]);
    setSync(null);
    resetProof();
    setHistoryCursor(null);
    setTab('draft');
  }
  function install(d: Detail) {
    setDetail(d);
    setCreating(false);
    setSlug(d.slug);
    setForm(d.latestRevision.payload);
    setSource(d.latestRevision.sourceReference);
    setPreview(null);
    setSync(null);
    setIssues([]);
    resetProof();
    setTab('draft');
    setHistoryCursor(d.history.nextCursor);
  }
  function mayLeave() {
    return (
      (!dirty && !sync && !retained) ||
      window.confirm('Оставить несохранённые или не сверенные изменения?')
    );
  }
  useEffect(() => {
    mounted.current = true;
    const init = async () => {
      try {
        const next = await contentApi.permissions();
        if (mounted.current) setSession(next);
      } catch (e) {
        if (mounted.current && !(e instanceof RequestError && e.status === 401))
          setError(errorMessage(e));
      } finally {
        if (mounted.current) setChecking(false);
      }
    };
    void init();
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!dirty && !sync && !retained) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, sync, retained]);
  // No session data in browser persistence or SSR. Drop data on leaving/returning
  // from bfcache and revalidate the session when this tab regains visibility.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    const onHide = (e: PageTransitionEvent) => {
      if (e.persisted)
        document.getElementById('main')?.setAttribute('hidden', '');
    };
    window.addEventListener('pageshow', onShow);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);
  reauth.current = () => run(async () => {});
  useEffect(() => {
    let timer: number | undefined;
    const root = () => document.getElementById('main');
    const check = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (!session) {
        root()?.removeAttribute('data-session-check');
        return;
      }
      root()?.setAttribute('data-session-check', '');
      if (document.visibilityState !== 'visible') return;
      if (lock.current) {
        timer = window.setTimeout(check, 50);
        return;
      }
      void reauth
        .current()
        .finally(() => root()?.removeAttribute('data-session-check'));
    };
    document.addEventListener('visibilitychange', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      if (timer !== undefined) window.clearTimeout(timer);
      root()?.removeAttribute('data-session-check');
    };
  }, [session?.userId]);
  async function refreshList(kind: Kind | '', after: string | null = null) {
    setListError(false);
    try {
      const r = await contentApi.list(kind, after);
      setRows((old) =>
        after
          ? [
              ...old,
              ...r.data.filter((item) => !old.some((x) => x.id === item.id)),
            ]
          : r.data,
      );
      setCursor(r.meta.nextCursor);
    } catch (e) {
      setListError(true);
      throw e;
    }
  }
  useEffect(() => {
    if (read) void run(() => refreshList(filter));
  }, [read]);
  async function handleReadError(e: unknown, pending?: Sync) {
    setError(errorMessage(e));
    if (e instanceof RequestError && e.status === 401) {
      rememberLocal(pending);
      setSession(null);
      wipe();
      return;
    }
    if (e instanceof RequestError && e.status === 403) {
      try {
        const s = await contentApi.permissions();
        if (s.userId !== session?.userId) {
          setRetained(null);
          setSession(null);
          wipe();
          return;
        }
        setSession(s);
        resetProof();
        if (
          !s.permissions.includes('content.pages.read') ||
          s.passwordChangeRequired
        ) {
          rememberLocal(pending);
          wipe();
        }
      } catch {
        rememberLocal(pending);
        setSession(null);
        wipe();
      }
    }
  }
  async function run(
    action: () => Promise<void>,
    required?: 'write' | 'publish',
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (session) {
        let s: PermissionSet;
        try {
          s = await contentApi.permissions();
        } catch (e) {
          rememberLocal();
          setSession(null);
          wipe();
          setError(errorMessage(e));
          return;
        }
        if (s.userId !== session.userId) {
          setRetained(null);
          wipe();
          setSession(null);
          setError('Сотрудник сменился. Войдите повторно.');
          return;
        }
        setSession(s);
        if (
          !s.permissions.includes('content.pages.publish') ||
          s.passwordChangeRequired
        )
          resetProof();
        if (
          read &&
          (!s.permissions.includes('content.pages.read') ||
            s.passwordChangeRequired)
        ) {
          rememberLocal();
          wipe();
          setError('Нет доступа к контенту.');
          return;
        }
        if (
          required &&
          (!s.permissions.includes('content.pages.read') ||
            !s.permissions.includes('content.pages.' + required) ||
            s.passwordChangeRequired)
        ) {
          setError('Разрешение отозвано. Операция не отправлена.');
          return;
        }
      }
      await action();
    } catch (e) {
      await handleReadError(e);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function renewSession() {
    const next = await contentApi.permissions();
    if (retained && retained.userId !== next.userId) setRetained(null);
    wipe();
    setSession(next);
  }
  function restoreLocal() {
    if (!retained || session?.userId !== retained.userId || !read) return;
    const saved = retained;
    void run(
      async () => {
        if (saved.dirty && !write) return;
        if (saved.id || saved.pending?.id) {
          const current = await contentApi.detail(
            saved.pending?.id ?? saved.id!,
          );
          install(current);
          if (saved.dirty) {
            setForm(saved.form);
            setSource(saved.source);
          }
          setSync({
            ...(saved.pending ?? {
              kind: 'conflict' as const,
              id: current.id,
              action: 'Восстановление ввода',
            }),
            current,
          });
        } else {
          setDetail(null);
          setCreating(saved.creating);
          setSlug(saved.slug);
          setForm(saved.form);
          setSource(saved.source);
          setSync(saved.pending);
        }
        setRetained(null);
        setTab('draft');
        setNotice(
          'Ввод возвращён в эту вкладку. Перед записью сверьте серверную редакцию.',
        );
      },
      saved.dirty ? 'write' : undefined,
    );
  }
  function focusIssue(field: string) {
    requestAnimationFrame(() => {
      const el = document.getElementById('field-' + field);
      if (el) {
        el.closest('details')?.setAttribute('open', '');
        if (el instanceof HTMLFieldSetElement) el.tabIndex = -1;
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
      } else titleRef.current?.focus();
    });
  }
  function validate(): boolean {
    if (!form) return false;
    const list = validateDraft(form, source);
    if (creating) {
      const invalid = slugIssue(slug, form.kind);
      if (invalid) list.unshift(invalid);
    }
    setIssues(list);
    if (list.length) {
      setError('Проверьте отмеченные поля.');
      focusIssue(list[0]!.field);
      return false;
    }
    return true;
  }
  const open = (id: string) => {
    if (!mayLeave()) return;
    void run(async () => {
      install(await contentApi.detail(id));
      requestAnimationFrame(() => titleRef.current?.focus());
    });
  };
  const begin = () => {
    if (!write || !mayLeave()) return;
    setDetail(null);
    setCreating(true);
    setSlug('');
    setSource(null);
    setForm(blank('SERVICE'));
    setPreview(null);
    setIssues([]);
    setSync(null);
    setTab('draft');
    resetProof();
    requestAnimationFrame(() => titleRef.current?.focus());
  };
  async function command(
    action: string,
    id: string | null,
    work: () => Promise<Receipt>,
    required: 'write' | 'publish' = 'write',
  ) {
    await run(async () => {
      let response: Receipt;
      try {
        response = await work();
        if (!validReceipt(response, id, detail?.version))
          throw new UnknownResult('Malformed acknowledgement');
      } catch (e) {
        if (e instanceof UnknownResult) {
          setSync({ kind: 'unknown', id, action });
          setPreview(null);
          setError(
            'Ответ не получен. Операция могла завершиться; сначала сверьте состояние.',
          );
          return;
        }
        if (
          e instanceof RequestError &&
          e.status === 409 &&
          e.code !== 'SLUG_CONFLICT'
        ) {
          setSync({ kind: 'conflict', id, action });
          setPreview(null);
          setError(errorMessage(e));
          return;
        }
        if (e instanceof RequestError && e.fields.length) {
          const fields = e.fields.map((x) => ({
            field: x.field
              .replace(/^payload\./, '')
              .replace(/\[(\d+)\]/g, '.$1'),
            message: 'Сервер отклонил поле.',
          }));
          setIssues(fields);
          focusIssue(fields[0]!.field);
        }
        throw e;
      }
      // The server acknowledged commit. Until detail is reloaded, prohibit another write.
      setSync({ kind: 'receipt', id: response.id, receipt: response, action });
      setPreview(null);
      setNotice(
        action + ' Сервер подтвердил команду; уточняем текущую редакцию.',
      );
      try {
        const current = await contentApi.detail(response.id);
        install(current);
        setNotice(
          current.version === response.version
            ? action
            : 'Команда подтверждена; серверная редакция уже изменилась. Показано актуальное состояние.',
        );
      } catch (e) {
        await handleReadError(e, {
          kind: 'receipt',
          id: response.id,
          receipt: response,
          action,
        });
        return;
      }
      try {
        await refreshList(filter);
      } catch (e) {
        await handleReadError(e);
      }
    }, required);
  }
  function save() {
    if (!form || !write || sync || !validate()) return;
    if (creating) {
      const data = { slug, payload: form, sourceReference: source };
      void command('Черновик создан.', null, () => contentApi.create(data));
    } else if (detail) {
      const data = {
        expectedVersion: detail.version,
        payload: form,
        sourceReference: source,
      };
      void command('Черновик сохранён.', detail.id, () =>
        contentApi.save(detail.id, data),
      );
    }
  }
  function readPreview(nextTab: Tab) {
    setTab(nextTab);
    resetProof();
    setPreview(null);
    if (!detail?.currentDraftRevisionId || sync) return;
    const id = detail.id,
      revisionId = detail.currentDraftRevisionId,
      version = detail.version;
    void run(async () => {
      try {
        const p = await contentApi.preview(id, revisionId);
        if (
          p.id !== id ||
          p.draftRevisionId !== revisionId ||
          p.version !== version ||
          p.slug !== detail.slug ||
          p.canonicalPath !== canonical(detail.kind, detail.slug) ||
          p.content.kind !== detail.kind ||
          p.draftRevisionNo !== detail.latestRevisionNo
        ) {
          setSync({ kind: 'conflict', id, action: 'Предпросмотр' });
          setError('Редакция изменилась. Сначала сверьте состояние.');
          return;
        }
        setPreview(p);
      } catch (e) {
        if (e instanceof RequestError && e.status === 409)
          setSync({ kind: 'conflict', id, action: 'Предпросмотр' });
        throw e;
      }
    });
  }
  function changeTab(next: Tab) {
    if (next === 'draft') {
      setTab(next);
      setPreview(null);
      resetProof();
      return;
    }
    readPreview(next);
  }
  function verifySync() {
    if (!sync) return;
    const pending = sync;
    void run(async () => {
      if (pending.id) {
        const current = await contentApi.detail(pending.id);
        if (pending.kind === 'receipt') {
          install(current);
          setNotice(
            'Команда подтверждена. Показано текущее серверное состояние.',
          );
        } else {
          setSync({ ...pending, current });
          setNotice(
            'Получена актуальная серверная редакция. Сравните с вашим вводом перед повторным действием.',
          );
        }
      } else {
        const seen = new Set<string>();
        let token: string | null = null,
          found: ListItem | undefined;
        for (let i = 0; i < 5; i++) {
          const r = await contentApi.list('', token);
          found = r.data.find((x) => x.slug === slug);
          if (found || !r.meta.nextCursor || seen.has(r.meta.nextCursor)) break;
          token = r.meta.nextCursor;
          seen.add(token);
        }
        if (found) {
          const current = await contentApi.detail(found.id);
          setSync({ ...pending, id: found.id, current });
          setNotice(
            'Найдена страница с тем же адресом. Сверьте её с вашим вводом.',
          );
        } else {
          setSync({ ...pending, searched: true });
          setNotice(
            'В проверенной части списка адрес не найден. Результат создания остаётся неизвестным. Повтор с тем же адресом требует отдельного решения; сервер проверяет уникальность.',
          );
        }
      }
    });
  }
  function discardConflict(keepForm: boolean) {
    if (!sync?.current) return;
    const current = sync.current;
    if (keepForm && (!write || !form || form.kind !== current.kind)) return;
    const local = form,
      localSource = source;
    install(current);
    if (keepForm && local) {
      setForm(local);
      setSource(localSource);
      setNotice(
        'Правки перенесены в новый ввод. Сохраните вручную после сравнения.',
      );
    } else setNotice('Открыта актуальная серверная редакция.');
  }
  function openConfirm(kind: 'publish' | 'withdraw') {
    if (!detail || sync || dirty || !publish) return;
    const revisionId =
      kind === 'publish'
        ? detail.currentDraftRevisionId
        : detail.publishedRevisionId;
    if (!revisionId) return;
    if (
      kind === 'publish' &&
      (!preview?.readyForReview ||
        preview.draftRevisionId !== revisionId ||
        preview.version !== detail.version ||
        !rights ||
        !referencePattern.test(approval) ||
        (preview.content.kind === 'PANEL' &&
          preview.content.panelMode === 'STANDARD' &&
          !referencePattern.test(engineering)))
    )
      return;
    invoker.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const standard =
      preview?.content.kind === 'PANEL' &&
      preview.content.panelMode === 'STANDARD';
    setConfirm({
      kind,
      id: detail.id,
      version: detail.version,
      revisionId,
      revisionNo:
        kind === 'publish'
          ? detail.latestRevisionNo
          : detail.publishedRevision!.revisionNo,
      ownerApprovalReference: approval,
      engineeringApprovalReference: standard ? engineering : null,
      reason,
    });
    requestAnimationFrame(() => {
      if (!dialog.current?.open) dialog.current?.showModal();
      cancelButton.current?.focus();
    });
  }
  function closeConfirm() {
    dialog.current?.close();
    setConfirm(null);
    requestAnimationFrame(() => invoker.current?.focus());
  }
  function submitConfirm() {
    const c = confirm;
    if (!c) return;
    closeConfirm();
    if (c.kind === 'publish')
      void command(
        'Редакция опубликована.',
        c.id,
        () =>
          contentApi.publish(c.id, {
            expectedVersion: c.version,
            draftRevisionId: c.revisionId,
            ownerApprovalReference: c.ownerApprovalReference,
            confirmFactsAndRights: true,
            engineeringApprovalReference: c.engineeringApprovalReference,
          }),
        'publish',
      );
    else
      void command(
        'Страница снята с публикации.',
        c.id,
        () =>
          contentApi.withdraw(c.id, {
            expectedVersion: c.version,
            publishedRevisionId: c.revisionId,
            reason: c.reason,
          }),
        'publish',
      );
  }
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = event.currentTarget,
      data = new FormData(f);
    void run(async () => {
      await contentApi.login(
        String(data.get('email')),
        String(data.get('password')),
      );
      f.reset();
      await renewSession();
    });
  }
  const standard =
    preview?.content.kind === 'PANEL' &&
    preview.content.panelMode === 'STANDARD';
  const canDecide =
    publish &&
    !busy &&
    !sync &&
    !dirty &&
    !!detail?.currentDraftRevisionId &&
    preview?.readyForReview &&
    preview.version === detail.version &&
    preview.draftRevisionId === detail.currentDraftRevisionId &&
    rights &&
    referencePattern.test(approval) &&
    (!standard || referencePattern.test(engineering));
  const title = form?.title || detail?.slug || 'Новая страница';
  return (
    <main className={styles.shell} id="main">
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>SHOP-STDU · РАБОЧЕЕ МЕСТО</p>
          <h1>Редактор страниц</h1>
          <p className={styles.hint}>
            Четыре фиксированных шаблона. Черновики не видны посетителям.
          </p>
        </div>
        {session && (
          <button
            className={styles.secondary}
            disabled={busy}
            onClick={() => {
              if (mayLeave())
                void run(async () => {
                  try {
                    setRetained(null);
                    await contentApi.logout();
                  } finally {
                    setSession(null);
                    wipe();
                  }
                });
            }}
          >
            Выйти
          </button>
        )}
      </header>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {retained && session?.userId === retained.userId && read && (
        <section className={styles.warning} data-private>
          <p>
            В этой вкладке сохранён ваш ввод из прежней сессии. Он не сохранён
            на сервере автоматически.
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy || (retained.dirty && !write)}
              onClick={restoreLocal}
            >
              Восстановить мой ввод
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'Удалить локальный ввод из памяти этой вкладки?',
                  )
                )
                  setRetained(null);
              }}
            >
              Отказаться от ввода
            </button>
          </div>
        </section>
      )}
      {checking ? (
        <p role="status">Проверка сессии…</p>
      ) : !session ? (
        <section className={styles.login + ' ' + styles.panel}>
          <h2>Вход сотрудника</h2>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void run(renewSession)}
          >
            Проверить сессию
          </button>
          <form onSubmit={login}>
            <label className={styles.field}>
              Email
              <input
                type="email"
                name="email"
                required
                autoComplete="username"
              />
            </label>
            <label className={styles.field}>
              Пароль
              <input
                type="password"
                name="password"
                required
                autoComplete="current-password"
              />
            </label>
            <button className={styles.primary} type="submit" disabled={busy}>
              Войти
            </button>
          </form>
        </section>
      ) : !read ? (
        <p className={styles.panel}>
          {session.passwordChangeRequired
            ? 'Сначала смените пароль сотрудника.'
            : 'Нет доступа к контенту.'}
        </p>
      ) : (
        <div className={styles.workspace} data-private>
          <section className={styles.panel} aria-labelledby="page-list-title">
            <h2 id="page-list-title">Страницы</h2>
            {write && (
              <button
                className={styles.primary}
                disabled={busy || !!sync}
                onClick={begin}
              >
                Новая страница
              </button>
            )}
            <label className={styles.field}>
              Шаблон
              <select
                aria-label="Фильтр по шаблону"
                disabled={busy}
                value={filter}
                onChange={(e) => {
                  const k = e.target.value as Kind | '';
                  setFilter(k);
                  void run(() => refreshList(k));
                }}
              >
                <option value="">Все шаблоны</option>
                {Object.entries(KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <button
              className={styles.secondary}
              disabled={busy}
              onClick={() => void run(() => refreshList(filter))}
            >
              Обновить список
            </button>
            {listError ? (
              <p role="status">Список не загружен. Повторите чтение.</p>
            ) : rows.length ? (
              <ul className={styles.records}>
                {rows.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      disabled={busy}
                      aria-current={detail?.id === r.id ? 'true' : undefined}
                      onClick={() => open(r.id)}
                    >
                      <strong>{r.title || r.slug}</strong>
                      <span>
                        {KINDS[r.kind]} · {STATES[r.state]}
                      </span>
                      <span>{canonical(r.kind, r.slug)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{busy ? 'Загрузка…' : 'Материалов пока нет.'}</p>
            )}
            {cursor && !listError && (
              <button
                className={styles.secondary}
                disabled={busy}
                onClick={() => void run(() => refreshList(filter, cursor))}
              >
                Следующая страница
              </button>
            )}
          </section>
          <section className={styles.panel} aria-label="Выбранная страница">
            {!form ? (
              <p>Выберите страницу или создайте черновик.</p>
            ) : (
              <>
                <div className={styles.hero}>
                  <p>{KINDS[form.kind]}</p>
                  <h2 tabIndex={-1} ref={titleRef}>
                    {title}
                  </h2>
                  <p>{canonical(form.kind, slug || '…')}</p>
                  <div className={styles.badges}>
                    <span className={styles.badge}>
                      {detail?.publishedRevision
                        ? 'На сайте · №' + detail.publishedRevision.revisionNo
                        : detail
                          ? STATES[detail.state]
                          : 'Не опубликована'}
                    </span>
                    {detail?.currentDraftRevisionId && (
                      <span className={styles.badge + ' ' + styles.draft}>
                        Черновик · №{detail.latestRevisionNo}
                      </span>
                    )}
                    {dirty && (
                      <span className={styles.badge + ' ' + styles.draft}>
                        Несохранённые правки
                      </span>
                    )}
                  </div>
                </div>
                {sync && (
                  <section
                    className={styles.warning}
                    aria-label="Сверка состояния"
                  >
                    <h3>
                      {sync.kind === 'receipt'
                        ? 'Команда подтверждена'
                        : sync.kind === 'unknown'
                          ? 'Результат не подтверждён'
                          : 'Конфликт редакций'}
                    </h3>
                    <p>
                      Перед следующей записью необходимо сверить текущее
                      состояние. Ввод остаётся в форме.
                    </p>
                    <button
                      className={styles.secondary}
                      disabled={busy}
                      onClick={verifySync}
                    >
                      Проверить состояние
                    </button>
                    {!sync.id && sync.searched && write && creating && (
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Повторить создание этого же черновика с неизменным адресом? Предыдущий результат не подтверждён.',
                            )
                          ) {
                            const body = {
                              slug,
                              payload: form,
                              sourceReference: source,
                            };
                            void command('Черновик создан.', null, () =>
                              contentApi.create(body),
                            );
                          }
                        }}
                      >
                        Повторить создание с тем же адресом
                      </button>
                    )}
                    {sync.current && (
                      <>
                        <p>
                          На сервере: версия {sync.current.version},{' '}
                          {STATES[sync.current.state]}, редакция №
                          {sync.current.latestRevisionNo}.
                        </p>
                        <dl className={styles.info}>
                          <div>
                            <dt>Ваш заголовок</dt>
                            <dd>{form.title || 'Без заголовка'}</dd>
                          </div>
                          <div>
                            <dt>Серверный заголовок</dt>
                            <dd>
                              {sync.current.latestRevision.payload.title ||
                                'Без заголовка'}
                            </dd>
                          </div>
                        </dl>
                        <details>
                          <summary>Актуальное содержимое</summary>
                          <ContentTemplate
                            content={sync.current.latestRevision.payload}
                          />
                          <p>
                            Служебное основание:{' '}
                            {sync.current.latestRevision.sourceReference ??
                              'Не указано'}
                          </p>
                        </details>
                        <div className={styles.actions}>
                          <button
                            className={styles.secondary}
                            disabled={busy}
                            onClick={() => discardConflict(false)}
                          >
                            Открыть актуальную редакцию
                          </button>
                          {write && (
                            <button
                              className={styles.secondary}
                              disabled={busy}
                              onClick={() => discardConflict(true)}
                            >
                              Перенести мои правки в новый ввод
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </section>
                )}
                {!creating && (
                  <nav className={styles.tabs} aria-label="Работа с редакцией">
                    {(
                      [
                        ['draft', 'Черновик'],
                        ['preview', 'Предпросмотр'],
                        ['publish', 'Публикация'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        type="button"
                        key={key}
                        aria-pressed={tab === key}
                        disabled={busy}
                        onClick={() => changeTab(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </nav>
                )}
                {tab === 'draft' ? (
                  <>
                    {creating && (
                      <>
                        <label className={styles.field}>
                          Шаблон
                          <select
                            aria-label="Шаблон новой страницы"
                            value={form.kind}
                            disabled={busy || !!sync}
                            onChange={(e) => {
                              if (
                                !dirty ||
                                window.confirm(
                                  'Заменить введённый материал новым шаблоном?',
                                )
                              ) {
                                setForm(blank(e.target.value as Kind));
                                setIssues([]);
                              }
                            }}
                          >
                            {Object.entries(KINDS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Field
                          name="slug"
                          label="Постоянный slug"
                          value={slug}
                          set={setSlug}
                          readOnly={busy || !!sync}
                          issues={issues}
                          max={120}
                        />
                      </>
                    )}
                    {!creating && !detail?.currentDraftRevisionId && (
                      <p className={styles.notice}>
                        Текущего черновика нет. Сохранение создаст новую
                        редакцию из этого ввода.
                      </p>
                    )}
                    <Editor
                      payload={form}
                      source={source}
                      onChange={setForm}
                      onSource={setSource}
                      readOnly={!write || busy || !!sync}
                      issues={issues}
                    />
                    <div className={styles.actions}>
                      {write && (
                        <button
                          type="button"
                          className={styles.primary}
                          disabled={busy || !!sync}
                          onClick={save}
                        >
                          {creating ? 'Создать черновик' : 'Сохранить черновик'}
                        </button>
                      )}
                      {detail && (
                        <button
                          type="button"
                          className={styles.secondary}
                          disabled={busy || !!sync}
                          onClick={() => changeTab('preview')}
                        >
                          Предпросмотр сохранённой редакции
                        </button>
                      )}
                    </div>
                  </>
                ) : tab === 'preview' ? (
                  preview ? (
                    <>
                      <div className={styles.notice}>
                        <strong>
                          Предпросмотр черновика №{preview.draftRevisionNo}
                        </strong>
                        <p>
                          {preview.publishedRevisionNo
                            ? 'Посетителям доступна редакция №' +
                              preview.publishedRevisionNo
                            : 'Страница недоступна посетителям.'}
                          {dirty
                            ? ' Показан сохранённый черновик; несохранённый ввод не показан.'
                            : ''}
                        </p>
                      </div>
                      <ContentTemplate content={preview.content} />
                      <SavedMetadata preview={preview} />
                    </>
                  ) : (
                    <p>
                      {busy
                        ? 'Загрузка предпросмотра…'
                        : 'Нет доступного сохранённого черновика для предпросмотра.'}
                    </p>
                  )
                ) : (
                  <>
                    <h3>Публикация страницы</h3>
                    <p className={styles.hint}>
                      Подтверждение относится к точной сохранённой редакции.
                      Источник и согласие проверяются отдельно.
                    </p>
                    <dl className={styles.info}>
                      <div>
                        <dt>Сейчас на сайте</dt>
                        <dd>
                          {detail?.publishedRevision
                            ? 'Редакция №' + detail.publishedRevision.revisionNo
                            : 'Не опубликована'}
                        </dd>
                      </div>
                      <div>
                        <dt>К публикации</dt>
                        <dd>
                          {detail?.currentDraftRevisionId
                            ? 'Черновик №' + detail.latestRevisionNo
                            : 'Нет черновика'}
                        </dd>
                      </div>
                    </dl>
                    {!publish ? (
                      <p>Необходимо отдельное право публикации.</p>
                    ) : (
                      <>
                        {dirty && (
                          <p className={styles.warning}>
                            Сначала сохраните или отмените несохранённый ввод.
                          </p>
                        )}
                        {preview && !preview.readyForReview && (
                          <div className={styles.warning}>
                            <p>Черновик не готов к публикации:</p>
                            <ul>
                              {preview.issues.map((x, i) => (
                                <li key={i}>
                                  {x.field}: {issueLabels[x.code]}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {preview && (
                          <>
                            <h3>
                              Сохранённая редакция №{preview.draftRevisionNo} к
                              проверке
                            </h3>
                            <ContentTemplate content={preview.content} />
                            <SavedMetadata preview={preview} />
                          </>
                        )}
                        {preview?.readyForReview && (
                          <>
                            <label className={styles.field}>
                              Основание одобрения владельцем
                              <input
                                value={approval}
                                onChange={(e) => setApproval(e.target.value)}
                                disabled={busy || !!sync}
                              />
                            </label>
                            {standard && (
                              <label className={styles.field}>
                                Основание инженерного подтверждения BOM
                                <input
                                  value={engineering}
                                  onChange={(e) =>
                                    setEngineering(e.target.value)
                                  }
                                  disabled={busy || !!sync}
                                />
                              </label>
                            )}
                            <label className={styles.checkbox}>
                              <input
                                type="checkbox"
                                checked={rights}
                                onChange={(e) => setRights(e.target.checked)}
                                disabled={busy || !!sync}
                              />
                              Факты и права подтверждены для этой редакции
                            </label>
                          </>
                        )}
                        <button
                          type="button"
                          className={styles.primary}
                          disabled={!canDecide}
                          onClick={() => openConfirm('publish')}
                        >
                          Опубликовать
                          {detail?.currentDraftRevisionId
                            ? ' редакцию №' + detail.latestRevisionNo
                            : ''}
                        </button>
                        {detail?.publishedRevision && (
                          <section className={styles.block}>
                            <h3>Снять с публикации</h3>
                            <p>
                              Публичная редакция станет недоступна. Адрес и
                              история сохранятся.
                              {detail.currentDraftRevisionId
                                ? ' Текущий черновик также будет снят с редактирования; потребуется новый.'
                                : ''}
                            </p>
                            <label className={styles.field}>
                              Причина
                              <select
                                value={reason}
                                onChange={(e) =>
                                  setReason(e.target.value as WithdrawReason)
                                }
                                disabled={busy || !!sync}
                              >
                                {Object.entries(reasonLabels).map(([k, v]) => (
                                  <option value={k} key={k}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button
                              type="button"
                              className={styles.danger}
                              disabled={busy || !!sync || dirty}
                              onClick={() => openConfirm('withdraw')}
                            >
                              Снять с публикации
                            </button>
                          </section>
                        )}
                      </>
                    )}
                  </>
                )}
                {detail && (
                  <details className={styles.block}>
                    <summary>История редакций</summary>
                    <ul>
                      {detail.history.items.map((r) => (
                        <li key={r.id}>
                          Редакция №{r.revisionNo} · {r.createdAt}
                        </li>
                      ))}
                    </ul>
                    {historyCursor && (
                      <button
                        className={styles.secondary}
                        disabled={busy || !!sync}
                        onClick={() =>
                          void run(async () => {
                            const r = await contentApi.detail(
                              detail.id,
                              historyCursor,
                            );
                            if (r.version !== detail.version) {
                              setSync({
                                kind: 'conflict',
                                id: detail.id,
                                action: 'История',
                                current: r,
                              });
                              return;
                            }
                            setDetail({
                              ...detail,
                              history: {
                                ...r.history,
                                items: [
                                  ...detail.history.items,
                                  ...r.history.items,
                                ],
                              },
                            });
                            setHistoryCursor(r.history.nextCursor);
                          })
                        }
                      >
                        Более ранние редакции
                      </button>
                    )}
                  </details>
                )}
              </>
            )}
          </section>
        </div>
      )}
      <dialog
        data-private
        ref={dialog}
        className={styles.dialog}
        aria-labelledby="decision-title"
        onCancel={(e) => {
          e.preventDefault();
          closeConfirm();
        }}
      >
        {confirm && (
          <>
            <h3 id="decision-title">
              {confirm.kind === 'publish' ? 'Опубликовать' : 'Снять'} редакцию №
              {confirm.revisionNo}?
            </h3>
            <p>{form && canonical(form.kind, slug)}.</p>
            <p>
              {confirm.kind === 'publish'
                ? 'Именно сохранённая редакция заменит прежнюю публикацию.'
                : 'Публичная страница станет недоступна, история сохранится. Для повторной публикации нужен новый проверенный черновик.'}
            </p>
            <div className={styles.actions}>
              <button
                type="button"
                ref={cancelButton}
                className={styles.secondary}
                onClick={closeConfirm}
              >
                Отмена
              </button>
              <button
                type="button"
                className={
                  confirm.kind === 'publish' ? styles.primary : styles.danger
                }
                onClick={submitConfirm}
              >
                Подтвердить
              </button>
            </div>
          </>
        )}
      </dialog>
    </main>
  );
}

function SavedMetadata({ preview }: { preview: Preview }) {
  const c = preview.content;
  return (
    <section
      className={styles.block}
      aria-label="Данные обзора и SEO сохранённой редакции"
    >
      <h3>Обзор и SEO</h3>
      <dl className={styles.info}>
        <div>
          <dt>Порядок</dt>
          <dd>{c.sortOrder}</dd>
        </div>
        <div>
          <dt>SEO-заголовок</dt>
          <dd>{c.seoTitle ?? 'Из заголовка страницы'}</dd>
        </div>
        <div>
          <dt>SEO-описание</dt>
          <dd>{c.seoDescription ?? 'Из краткого описания'}</dd>
        </div>
      </dl>
      {c.kind === 'SERVICE' && (
        <>
          <h4>Карточка в обзоре</h4>
          <p>{c.overviewIntro}</p>
          <ul>
            {c.overviewBullets.map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function validReceipt(
  r: Receipt,
  id: string | null,
  priorVersion: number | undefined,
) {
  const uuid = (v: unknown) =>
    typeof v === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
  return (
    !!r &&
    uuid(r.id) &&
    (!id || r.id === id) &&
    Number.isSafeInteger(r.version) &&
    r.version === (id ? (priorVersion ?? 0) + 1 : 1) &&
    Number.isSafeInteger(r.latestRevisionNo) &&
    r.latestRevisionNo > 0 &&
    uuid(r.latestRevisionId) &&
    (r.currentDraftRevisionId === null ||
      r.currentDraftRevisionId === r.latestRevisionId) &&
    (r.publishedRevisionId === null || uuid(r.publishedRevisionId)) &&
    Object.hasOwn(STATES, r.state)
  );
}
