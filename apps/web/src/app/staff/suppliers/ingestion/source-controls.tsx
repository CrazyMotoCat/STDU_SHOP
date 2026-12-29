'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  readPage,
  request,
  StaffRequestError,
} from '../../catalog/references/api';
import styles from '../workspace.module.css';
import layout from './ingestion.module.css';
import {
  createSourceCommand,
  editSourceLimits,
  fixtureProfiles,
  sourceLimitFields,
  supplierOptionLabel,
  toggleSourceCommand,
  type Source,
  type SourceCommand,
  type SourceLimits,
} from './model';

const defaults: SourceLimits = { maxRows: 50, maxAttempts: 1, timeoutMs: 3000 };
type SupplierOption = { id: string; legalName: string; state: string };

function SupplierChoice({
  canRead,
  failed,
}: {
  canRead: boolean;
  failed: (error: unknown) => void;
}) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<{
    rows: SupplierOption[];
    next: string | null;
    cursor: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    setPage(null);
    void readPage<SupplierOption>(
      '/v1/staff/suppliers?state=ACTIVE',
      cursor,
      controller.signal,
    )
      .then(({ data, meta }) => {
        if (!controller.signal.aborted)
          setPage({
            rows: data.filter((item) => item.state === 'ACTIVE'),
            next: meta.nextCursor,
            cursor,
          });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(true);
          failed(cause);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [canRead, cursor, retry, failed]);

  if (!canRead)
    return (
      <label>
        UUID активного поставщика
        <input
          name="supplierId"
          required
          placeholder="UUID поставщика"
          autoComplete="off"
        />
      </label>
    );
  return (
    <>
      <label>
        Активный поставщик
        <select
          key={cursor ?? 'first'}
          name="supplierId"
          required
          defaultValue=""
          disabled={loading || error || page?.cursor !== cursor}
        >
          <option value="">Выберите поставщика</option>
          {page?.rows.map((item) => (
            <option key={item.id} value={item.id}>
              {supplierOptionLabel(item, page.rows)}
            </option>
          ))}
        </select>
      </label>
      {loading && <small role="status">Загрузка поставщиков…</small>}
      {error && (
        <button
          className={styles.secondary}
          type="button"
          onClick={() => setRetry((value) => value + 1)}
        >
          Повторить загрузку поставщиков
        </button>
      )}
      {page && !page.rows.length && (
        <small>Активных поставщиков на странице нет.</small>
      )}
      {(cursor || page?.next) && (
        <div className={styles.actions}>
          {cursor && (
            <button
              type="button"
              className={styles.secondary}
              disabled={loading}
              onClick={() => setCursor(null)}
            >
              В начало списка поставщиков
            </button>
          )}
          {page?.next && page.next !== cursor && (
            <button
              type="button"
              className={styles.secondary}
              disabled={loading}
              onClick={() => setCursor(page.next)}
            >
              Следующие поставщики
            </button>
          )}
        </div>
      )}
    </>
  );
}

function SupplierIdentity({
  id,
  canRead,
  failed,
}: {
  id: string;
  canRead: boolean;
  failed: (error: unknown) => void;
}) {
  const [profile, setProfile] = useState<{
    id: string;
    legalName: string;
  } | null>(null);
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    // Resolve only the supplier of the open editor, never every row in the source list.
    void request<{ data: { id: string; legalName: string } }>(
      '/v1/staff/suppliers/' + id,
      { signal: controller.signal },
    )
      .then(({ data }) => {
        if (
          !controller.signal.aborted &&
          data.id === id &&
          typeof data.legalName === 'string'
        )
          setProfile({ id, legalName: data.legalName });
      })
      .catch((cause: unknown) => {
        if (
          !controller.signal.aborted &&
          cause instanceof StaffRequestError &&
          cause.status === 401
        )
          failed(cause);
      });
    return () => controller.abort();
  }, [id, canRead, failed]);
  const label =
    canRead && profile?.id === id && profile.legalName.trim()
      ? profile.legalName.trim()
      : '…' + id.slice(-8);
  return (
    <div className={layout.supplierIdentity}>
      <span>Поставщик: {label}</span>
      <details>
        <summary>Идентификатор поставщика</summary>
        <code>{id}</code>
      </details>
    </div>
  );
}

export function SourceControls({
  source,
  busy,
  pending,
  canReadSuppliers,
  save,
  repeat,
  failed,
  dirtyChanged,
  openChanged,
}: {
  source: Source | null;
  busy: boolean;
  pending: boolean;
  canReadSuppliers: boolean;
  save: (intent: SourceCommand) => void;
  repeat: () => void;
  failed: (error: unknown) => void;
  dirtyChanged: (value: boolean) => void;
  openChanged: (value: boolean) => void;
}) {
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [formError, setFormError] = useState('');
  const dirty = useRef(false);
  function open(next: typeof mode) {
    if (
      dirty.current &&
      !window.confirm('Отбросить несохранённые настройки источника?')
    )
      return;
    dirty.current = false;
    dirtyChanged(false);
    setMode(next);
    openChanged(next !== null);
    setFormError('');
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const intent =
      mode === 'create'
        ? createSourceCommand(values)
        : source && editSourceLimits(source, values);
    if (!intent) {
      setFormError(
        'Проверьте поставщика, профиль и лимиты. Для сохранения измените хотя бы одно значение.',
      );
      return;
    }
    setFormError('');
    save(intent);
  }
  if (pending)
    return (
      <div
        className={layout.sourceBox}
        role="group"
        aria-label="Повтор сохранения источника"
      >
        <strong>Результат сохранения не подтверждён</strong>
        <p>
          Не создавайте источник заново. Повторите эту команду в текущей
          вкладке: её ключ и значения сохранены.
        </p>
        <button
          className={styles.secondary}
          type="button"
          disabled={busy}
          onClick={repeat}
        >
          Повторить ту же команду
        </button>
      </div>
    );
  return (
    <section
      className={layout.sourceBox}
      aria-label="Настройки TEST-источников"
    >
      <h3>Настройки TEST-источников</h3>
      <p>
        Здесь только учебные наборы. Сохранение и включение не запускают
        обработку.
      </p>
      {!mode && (
        <div className={styles.actions}>
          <button
            className={styles.secondary}
            type="button"
            disabled={busy}
            onClick={() => open('create')}
          >
            Создать TEST-источник
          </button>
          {source && (
            <button
              className={styles.secondary}
              type="button"
              disabled={busy}
              onClick={() => open('edit')}
            >
              Настроить выбранный источник
            </button>
          )}
        </div>
      )}
      {mode && (
        <form
          onSubmit={submit}
          onChange={() => {
            dirty.current = true;
            dirtyChanged(true);
            setFormError('');
          }}
        >
          <fieldset disabled={busy} className={layout.sourceFields}>
            <legend>
              {mode === 'create' ? 'Новый TEST-источник' : 'Изменение лимитов'}
            </legend>
            {mode === 'create' ? (
              <>
                <SupplierChoice canRead={canReadSuppliers} failed={failed} />
                <label>
                  Набор данных
                  <select name="fixtureKey" required defaultValue="">
                    <option value="">Выберите набор</option>
                    {fixtureProfiles.map((key) => (
                      <option key={key} value={key}>
                        {key === 'offers-v1'
                          ? 'Предложения'
                          : 'Предложения и ошибочные строки'}{' '}
                        · {key}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  Адаптер: fixture-json/1. Новый источник будет включён для
                  ручного запуска.
                </small>
              </>
            ) : (
              source && (
                <>
                  <p className={layout.meta}>
                    {source.fixtureKey} · версия {source.version} ·{' '}
                    {source.state === 'ENABLED' ? 'Включён' : 'Отключён'}
                  </p>
                  <SupplierIdentity
                    id={source.supplierId}
                    canRead={canReadSuppliers}
                    failed={failed}
                  />
                </>
              )
            )}
            {sourceLimitFields.map(({ key, label, min, max }) => (
              <label key={key}>
                {label} ({min}–{max})
                <input
                  name={key}
                  type="number"
                  step={1}
                  required
                  min={min}
                  max={max}
                  defaultValue={
                    (mode === 'edit' && source ? source : defaults)[key]
                  }
                />
              </label>
            ))}
            <small>
              {mode === 'edit'
                ? 'Сохранение создаёт новую версию. Ожидающие задания старой версии могут завершиться без обработки.'
                : 'Поставщика и набор нельзя заменить после создания.'}
            </small>
            {formError && (
              <p role="alert" className={styles.error}>
                {formError}
              </p>
            )}
            <div className={styles.actions}>
              <button className={styles.primary} type="submit">
                {mode === 'create'
                  ? 'Сохранить новый источник'
                  : 'Сохранить лимиты'}
              </button>
              <button
                className={styles.secondary}
                type="button"
                onClick={() => open(null)}
              >
                Отмена
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {!mode && source && (
        <div className={layout.sourceState}>
          <small>Изменение состояния создаст новую версию источника.</small>
          <small>
            {source.fixtureKey} · версия {source.version} ·{' '}
            {source.state === 'ENABLED' ? 'Включён' : 'Отключён'}
          </small>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => save(toggleSourceCommand(source))}
          >
            {source.state === 'ENABLED'
              ? 'Отключить выбранный источник'
              : 'Включить выбранный источник'}
          </button>
        </div>
      )}
    </section>
  );
}
