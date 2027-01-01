'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  type Check,
  type Run,
  type Candidate,
  type Target,
  type Row,
} from './contract';
import {
  SpecTransport,
  SpecError,
  messageFor,
  attempt,
  type Page,
} from './transport';
import css from './workbench.module.css';
export const canWorkOn = (
  assigned: string | null,
  actor: string,
  status: string,
) =>
  !!actor &&
  assigned === actor &&
  ['TRIAGE', 'NEEDS_CLARIFICATION', 'ENGINEERING_REVIEW'].includes(status);
export type Work = {
  client: SpecTransport;
  actorId: string;
  locked: boolean;
  review: boolean;
  approve: boolean;
  process: boolean;
  post: <T>(
    path: string,
    body: object,
    version: number | undefined,
    check: Check<T>,
    done?: (receipt: T) => void,
  ) => void;
};
const Context = createContext<Work | null>(null);
export const WorkProvider = Context.Provider;
export function useWork() {
  const v = useContext(Context);
  if (!v) throw new Error('Specification workspace required');
  return v;
}
export type Result<T> = { ok: true; data: T } | { ok: false; error: unknown };
function useLoad<T>(
  path: string | null,
  load: (path: string, signal: AbortSignal) => Promise<T>,
) {
  const [entry, setEntry] = useState<{ path: string; value: Result<T> } | null>(
    null,
  );
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    void load(path, abort.signal).then(
      (data) => {
        if (!abort.signal.aborted)
          setEntry({ path, value: { ok: true, data } });
      },
      (error) => {
        if (!abort.signal.aborted)
          setEntry({ path, value: { ok: false, error } });
      },
    );
    return () => abort.abort();
  }, [path, load]);
  return path !== null && entry?.path === path ? entry.value : null;
}
export function useOne<T>(path: string | null, check: Check<T>) {
  const { client } = useWork();
  const get = useCallback(
    (p: string, s: AbortSignal) => client.get(p, check, s),
    [client, check],
  );
  return useLoad(path, get);
}
export function usePage<T>(
  path: string | null,
  check: Check<T>,
  field: string,
) {
  const { client } = useWork();
  const [cursor, setCursor] = useState<{
    path: string;
    pages: (string | null)[];
  } | null>(null);
  const pages = cursor?.path === path ? cursor.pages : [null];
  const at = pages.at(-1);
  const endpoint =
    path &&
    path +
      (path.includes('?') ? '&' : '?') +
      'limit=20' +
      (at !== null && at !== undefined
        ? '&' + field + '=' + encodeURIComponent(at)
        : '');
  const get = useCallback(
    (p: string, s: AbortSignal) => client.list(p, check, s),
    [client, check],
  );
  const result = useLoad<Page<T>>(endpoint, get);
  const next = result?.ok ? result.data.next : null;
  const nav = (next || pages.length > 1) && (
    <nav aria-label="Страницы раздела" className={css.actions}>
      <button
        type="button"
        disabled={pages.length < 2}
        onClick={() => path && setCursor({ path, pages: pages.slice(0, -1) })}
      >
        Предыдущая страница
      </button>
      <span>Страница {pages.length}</span>
      <button
        type="button"
        disabled={!next || pages.includes(next)}
        onClick={() =>
          path && next && setCursor({ path, pages: [...pages, next] })
        }
      >
        Следующая страница
      </button>
    </nav>
  );
  return { result, nav };
}
export function ResultView<T>({
  value,
  children,
}: {
  value: Result<T> | null;
  children: (data: T) => ReactNode;
}) {
  if (!value)
    return (
      <p role="status" className={css.muted}>
        Загрузка…
      </p>
    );
  if (!value.ok)
    return (
      <p role="alert" className={css.warn}>
        {messageFor(value.error)}
      </p>
    );
  return <>{children(value.data)}</>;
}
export function isMissing(value: Result<unknown> | null) {
  return (
    value &&
    !value.ok &&
    value.error instanceof SpecError &&
    value.error.status === 404 &&
    value.error.code === 'NOT_FOUND'
  );
}
export function useCommands(client: SpecTransport, after: () => void) {
  type Pending = { send: (s: AbortSignal) => Promise<void> };
  const current = useRef<AbortController | null>(null);
  const pending = useRef<Pending | null>(null);
  const needsReload = useRef(false);
  const [mode, setMode] = useState<'ready' | 'busy' | 'retry' | 'stale'>(
    'ready',
  );
  const [message, setMessage] = useState('');
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
      pending.current = null;
      needsReload.current = false;
    },
    [],
  );
  useEffect(() => {
    if (mode === 'stale' || mode === 'retry') messageRef.current?.focus();
    else if (mode === 'ready' && message)
      messageRef.current?.focus({ preventScroll: true });
  }, [mode, message]);
  const send = async (task: Pending) => {
    if (current.current || needsReload.current || pending.current !== task)
      return;
    const ctl = new AbortController();
    current.current = ctl;
    setMode('busy');
    setMessage('Сохранение…');
    let saved = false;
    try {
      await task.send(ctl.signal);
      if (ctl.signal.aborted) return;
      saved = true;
      pending.current = null;
      setMode('ready');
      setMessage('Сервер подтвердил изменение.');
      after();
    } catch (e) {
      if (ctl.signal.aborted) return;
      const uncertain =
        !(e instanceof SpecError) ||
        e.status === 0 ||
        e.status >= 500 ||
        e.status === 429;
      if (uncertain && !saved) {
        setMode('retry');
        setMessage(
          messageFor(e) +
            ' Результат отправки не подтверждён. Повтор сохранит тот же ключ и исходные данные.',
        );
      } else {
        pending.current = null;
        needsReload.current =
          e instanceof SpecError && [404, 409].includes(e.status);
        setMode(needsReload.current ? 'stale' : 'ready');
        setMessage(
          messageFor(e) +
            (needsReload.current
              ? ' Сверьте текущее состояние, прежде чем повторять.'
              : ''),
        );
      }
    } finally {
      if (current.current === ctl) current.current = null;
    }
  };
  const post: Work['post'] = (path, body, version, check, done) => {
    if (current.current || pending.current || needsReload.current) return;
    const a = attempt(path, body, version, check);
    const task: Pending = {
      send: async (signal) => {
        const data = await client.post(a, signal);
        signal.throwIfAborted();
        done?.(data);
      },
    };
    pending.current = task;
    void send(task);
  };
  const reload = () => {
    if (current.current) return;
    pending.current = null;
    needsReload.current = false;
    setMode('ready');
    setMessage('Данные запрошены заново. Предыдущее действие не повторяется.');
    after();
  };
  return {
    post,
    locked: mode !== 'ready',
    busy: mode === 'busy',
    reload,
    feedback: (
      <>
        {message && (
          <p
            tabIndex={-1}
            ref={messageRef}
            className={
              mode === 'retry' || mode === 'stale' ? css.warn : css.muted
            }
            role={mode === 'busy' || mode === 'ready' ? 'status' : 'alert'}
          >
            {message}
          </p>
        )}
        {mode === 'retry' && (
          <button
            type="button"
            onClick={() => {
              if (pending.current) void send(pending.current);
            }}
          >
            Повторить ту же операцию
          </button>
        )}
      </>
    ),
  };
}
export const dt = (s: string) => new Date(s).toLocaleString('ru-RU');
const runNames: Record<Run['state'], string> = {
  COMPLETE: 'Завершено',
  NEEDS_MANUAL_REVIEW: 'Нужна ручная проверка',
  IN_PROGRESS: 'Обрабатывается',
  FAILED: 'Ошибка',
  CANCELLED: 'Отменено',
  REVOKED: 'Допуск отозван',
  EXPIRED: 'Допуск истёк',
};
export const runLabel = (s: Run['state']) => runNames[s];
export function location(c: Candidate['coordinate']) {
  return [
    c.sheet !== null ? 'Лист: ' + c.sheet : null,
    c.page !== null ? 'Страница ' + c.page : null,
    'Строка ' +
      c.row_start +
      (c.row_end !== c.row_start ? '–' + c.row_end : ''),
  ]
    .filter(Boolean)
    .join(' · ');
}
export function identity(t: Target) {
  return (
    t.identity.manufacturerName +
    ' · ' +
    t.identity.originalPartNumber +
    ' · ' +
    (t.identity.modification ?? 'без модификации')
  );
}
export function TargetView({ item }: { item: Target | null }) {
  if (!item) return <>Не выбрана</>;
  return (
    <div>
      {identity(item)}
      <small className={css.meta}>
        Бренд: {item.identity.brandId} · Товар: {item.productId} · Редакция:{' '}
        {item.revisionId} · Основание подтверждения: {item.confirmationRef}
      </small>
    </div>
  );
}
export function Warnings({ items }: { items: string[] }) {
  return items.length ? (
    <p className={css.warn}>Предупреждения: {items.join(' · ')}</p>
  ) : null;
}
export function RawRow({ item }: { item: Candidate }) {
  const f = item.parsed_fields;
  return (
    <article className={css.item} data-testid={'spec-source-' + item.ordinal}>
      <h5>
        Строка спецификации {item.ordinal} · {f.name || item.row_kind}
      </h5>
      <p>
        {location(item.coordinate)} · {item.row_kind} · Разбор:{' '}
        {item.mapping_confidence}
      </p>
      {item.hierarchy.length > 0 && (
        <p>
          Структура:{' '}
          {item.hierarchy
            .map((h) => h.label + ' (' + location(h.coordinate) + ')')
            .join(' / ')}
        </p>
      )}
      <p>
        Артикул: {f.sku ?? '—'} · Количество: {f.quantity_decimal ?? '—'} ·
        Единица: {f.unit ?? '—'}
      </p>
      {f.notes !== null && <p>Примечание источника: {f.notes}</p>}
      <Warnings items={item.warnings} />
      <details>
        <summary>Исходный текст и ячейки</summary>
        <p className={css.literal}>
          {item.original_text ?? 'Текст строки отсутствует.'}
        </p>
        <dl className={css.facts}>
          {item.original_cells.map((c, i) => (
            <div key={i}>
              <dt>
                {c.coordinate} · столбец {c.column} · {c.kind}
              </dt>
              <dd className={css.literal}>{c.value ?? 'Пусто'}</dd>
            </div>
          ))}
        </dl>
      </details>
    </article>
  );
}
export const rawUnit = (r: Row) =>
  r.candidate.original_cells.find(
    (c) => c.coordinate === r.unitCellCoordinate && c.kind === 'TEXT',
  )?.value ?? null;
