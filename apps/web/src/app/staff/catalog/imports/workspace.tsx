'use client';

import CatalogNavigation, { SessionHelp } from '../navigation';
import {
  request as staffRequest,
  readAll,
  type Page,
  auth,
  type PermissionSet,
} from '../products/api';
import { useCallback, useEffect, useMemo, useState } from 'react';
import styles from './workspace.module.css';

type RecordValue = Record<string, unknown>;
type Run = RecordValue & {
  id: string;
  state: string;
  version: number;
  mappingVersion: number;
};
type Row = RecordValue & {
  id: string;
  sourceRowNumber: number;
  sheetIndex: number;
  version: number;
  candidateState: string;
};
type Reference = { id: string; name: string; slug: string; state: string };
type ColumnMap = {
  columnIndex: number;
  target: string;
  attributeDefinitionId?: string;
  categoryId?: string;
};
type SheetMap = {
  sheetIndex: number;
  headerRowNumber: number;
  fixedCategoryId?: string;
  fixedBrandId?: string;
  columnMappings: ColumnMap[];
  referenceMappings: {
    target: 'categoryId' | 'brandId';
    sourceValue: string;
    targetId: string;
  }[];
};

function withNewSheets(prior: Record<number, SheetMap>, rows: Row[]) {
  const next = { ...prior };
  for (const { sheetIndex, sourceRowNumber } of rows) {
    next[sheetIndex] ??= {
      sheetIndex,
      headerRowNumber: sourceRowNumber,
      columnMappings: [],
      referenceMappings: [],
    };
  }
  return next;
}

const targets = [
  ['displayName', 'Название'],
  ['summary', 'Краткое описание'],
  ['description', 'Описание'],
  ['manufacturerName', 'Производитель'],
  ['originalPartNumber', 'Артикул'],
  ['modification', 'Модификация'],
  ['categoryId', 'Категория из колонки'],
  ['brandId', 'Бренд из колонки'],
  ['attribute', 'Атрибут'],
];

function getData<T>(value: unknown): T {
  if (!value || typeof value !== 'object' || !('data' in value))
    throw new Error('Сервер вернул неожиданный ответ.');
  return (value as { data: T }).data;
}

export default function CatalogImportsWorkspace() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [checking, setChecking] = useState(true);
  const read = permissions?.includes('catalog.products.read');
  const write = permissions?.includes('catalog.products.write');
  const references = permissions?.includes('catalog.references.read');
  const [runs, setRuns] = useState<Run[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Reference[]>([]);
  const [brands, setBrands] = useState<Reference[]>([]);
  const [sheetMaps, setSheetMaps] = useState<Record<number, SheetMap>>({});
  const [referenceDraft, setReferenceDraft] = useState<Record<number, string>>(
    {},
  );
  const [rowCursor, setRowCursor] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [csvEncoding, setCsvEncoding] = useState('UTF-8');
  const [csvDelimiter, setCsvDelimiter] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const canProcess = write && references;
  const counts = run?.rowCounts as RecordValue | undefined;
  const canMap = canProcess && !counts?.applied && !counts?.rejected;
  const [mappingDirty, setMappingDirty] = useState(false);
  const canDecide =
    canProcess &&
    !mappingDirty &&
    run &&
    ['PREVIEW_READY', 'PREVIEW_PARTIAL', 'COMPLETED_WITH_ISSUES'].includes(
      run.state,
    );
  const canPreview =
    canProcess &&
    !mappingDirty &&
    run &&
    run.mappingVersion > 0 &&
    (run.state === 'MAPPED' || canDecide);
  function discardMapping() {
    return (
      !mappingDirty ||
      window.confirm('Сбросить несохранённое сопоставление колонок?')
    );
  }

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())) {
      const { data } = await staffRequest<{ data: { token: string } }>(
        auth + '/csrf',
      );
      headers.set('X-CSRF-Token', data.token);
    }
    return staffRequest<RecordValue>(path, { ...init, headers });
  }, []);
  const checkSession = useCallback(async (signal?: AbortSignal) => {
    const { data } = await staffRequest<{ data: PermissionSet }>(
      auth + '/me/permissions',
      { signal },
    );
    if (!signal?.aborted)
      setPermissions(data.passwordChangeRequired ? [] : data.permissions);
  }, []);
  const loadReferences = useCallback(async () => {
    const [categories, brands] = await Promise.all([
      readAll<Reference>('/v1/staff/catalog/categories'),
      readAll<Reference>('/v1/staff/catalog/brands'),
    ]);
    setCategories(categories.filter((item) => item.state === 'ACTIVE'));
    setBrands(brands.filter((item) => item.state === 'ACTIVE'));
  }, []);

  const loadRuns = useCallback(async () => {
    const result = getData<Run[]>(
      await request('/v1/staff/catalog/imports?pageSize=100'),
    );
    setRuns(result);
  }, [request]);

  const loadRun = useCallback(
    async (id: string, reset = false, saved?: Run) => {
      setBusy(true);
      setError('');
      try {
        const selected = getData<Run>(
          await request(`/v1/staff/catalog/imports/${id}`),
        );
        // A run response contains versions, never the saved sheet mappings.
        if (!reset && !saved && mappingDirty && run?.id === id) {
          setMessage('');
          if (
            selected.version !== run.version ||
            selected.mappingVersion !== run.mappingVersion
          ) {
            setError(
              `Конфликт версий. На сервере версия ${selected.version}, ваши изменения основаны на версии ${run.version}. Ввод сохранён в этой вкладке. Скопируйте нужные значения перед сбросом.`,
            );
          } else {
            setMessage(
              'Версия не изменилась. Несохранённые данные и открытые строки оставлены без изменений.',
            );
          }
          return;
        }
        const base = saved ?? run;
        const clear =
          reset ||
          base?.id !== id ||
          base.mappingVersion !== selected.mappingVersion;
        const rowResponse = await request(
          `/v1/staff/catalog/imports/${id}/rows?pageSize=100`,
        );
        const listed = getData<Row[]>(rowResponse);
        const meta = rowResponse.meta as RecordValue | undefined;
        setRowCursor(
          typeof meta?.nextCursor === 'string' ? meta.nextCursor : null,
        );
        setRun(selected);
        setRows(listed);
        if (clear) {
          if (reset) setMessage('');
          setReferenceDraft({});
          setMappingDirty(false);
        }
        setSheetMaps((prior) => withNewSheets(clear ? {} : prior, listed));
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : 'Не удалось открыть импорт.',
        );
      } finally {
        setBusy(false);
      }
    },
    [request, mappingDirty, run],
  );

  const loadMoreRows = useCallback(async () => {
    if (!run || !rowCursor) return;
    setBusy(true);
    setError('');
    try {
      const result = await request(
        `/v1/staff/catalog/imports/${run.id}/rows?pageSize=100&cursor=${encodeURIComponent(rowCursor)}`,
      );
      const listed = getData<Row[]>(result);
      setSheetMaps((prior) => withNewSheets(prior, listed));
      setRows((prior) => [...prior, ...listed]);
      const meta = result.meta as RecordValue | undefined;
      setRowCursor(
        typeof meta?.nextCursor === 'string' ? meta.nextCursor : null,
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось загрузить следующие строки.',
      );
    } finally {
      setBusy(false);
    }
  }, [request, rowCursor, run]);

  const refresh = useCallback(async () => {
    await loadRuns();
    if (run) await loadRun(run.id);
  }, [loadRun, loadRuns, run]);

  useEffect(() => {
    if (!read) return;
    void Promise.all([loadRuns(), references && loadReferences()]).catch(
      (caught: unknown) =>
        setError(
          caught instanceof Error
            ? caught.message
            : 'Не удалось загрузить данные.',
        ),
    );
  }, [read, references, loadReferences, loadRuns]);

  useEffect(() => {
    const controller = new AbortController();
    void staffRequest(auth + '/me', { signal: controller.signal })
      .then(() => checkSession(controller.signal))
      .catch((error) => {
        if (!controller.signal.aborted && error.status !== 401)
          setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [checkSession]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await request(auth + '/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      setPassword('');
      await checkSession();
    } catch (caught) {
      setError(
        caught instanceof Error && !caught.message.startsWith('HTTP 401.')
          ? caught.message
          : 'Вход не выполнен.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !discardMapping()) return;
    const uploadForm = event.currentTarget;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const form = new FormData();
      form.set('file', file);
      if (file.name.toLowerCase().endsWith('.csv')) {
        form.set('csvEncoding', csvEncoding);
        if (csvDelimiter) form.set('csvDelimiter', csvDelimiter);
      }
      const result = getData<Run>(
        await request('/v1/staff/catalog/imports', {
          method: 'POST',
          body: form,
          headers: { 'Idempotency-Key': crypto.randomUUID() },
        }),
      );
      setRun(result);
      uploadForm.reset();
      setFile(null);
      setSheetMaps({});
      setReferenceDraft({});
      setMappingDirty(false);
      setRows([]);
      setRowCursor(null);
      await Promise.all([loadRuns(), loadRun(result.id, true)]);
      setMessage(
        'Источник сохранён приватно; его статус безопасности остался UNCHECKED.',
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Загрузка не выполнена.',
      );
    } finally {
      setBusy(false);
    }
  }

  const sheets = useMemo(
    () =>
      [...new Set(rows.map((item) => item.sheetIndex))].sort((a, b) => a - b),
    [rows],
  );

  function updateSheet(sheetIndex: number, update: Partial<SheetMap>) {
    setSheetMaps((prior) => ({
      ...prior,
      [sheetIndex]: { ...prior[sheetIndex]!, ...update },
    }));
  }

  function updateColumn(
    sheetIndex: number,
    columnIndex: number,
    target: string,
  ) {
    const sheet = sheetMaps[sheetIndex]!;
    const existing = sheet.columnMappings.find(
      (item) => item.columnIndex === columnIndex,
    );
    const columnMappings = sheet.columnMappings.filter(
      (item) => item.columnIndex !== columnIndex,
    );
    if (target !== '')
      columnMappings.push({
        columnIndex,
        target,
        ...(target === 'attribute' && existing?.attributeDefinitionId
          ? {
              attributeDefinitionId: existing.attributeDefinitionId,
              categoryId: existing.categoryId,
            }
          : {}),
      });
    updateSheet(sheetIndex, {
      columnMappings: columnMappings.sort(
        (a, b) => a.columnIndex - b.columnIndex,
      ),
    });
  }

  async function saveMapping() {
    if (!run || !canMap || busy || rowCursor || !mappingDirty) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const selectedSheets = sheets.map((index) => {
        const sheet = sheetMaps[index];
        if (!sheet) throw new Error('Для листа не найдено сопоставление.');
        const referenceText = referenceDraft[index];
        if (referenceText === undefined) return sheet;
        let referenceMappings: SheetMap['referenceMappings'];
        try {
          referenceMappings = JSON.parse(
            referenceText,
          ) as SheetMap['referenceMappings'];
        } catch {
          throw new Error(
            `Reference mappings для листа ${index + 1} должны быть корректным JSON-массивом.`,
          );
        }
        if (!Array.isArray(referenceMappings))
          throw new Error(
            `Reference mappings листа ${index + 1} должны быть массивом.`,
          );
        return { ...sheet, referenceMappings };
      });
      const result = getData<Run>(
        await request(`/v1/staff/catalog/imports/${run.id}/mapping`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedVersion: run.version,
            mappingSchemaVersion: 1,
            sheetMappings: selectedSheets,
          }),
        }),
      );
      setRun(result);
      setMappingDirty(false);
      setMessage('Mapping сохранён с контролем версии.');
      await loadRun(run.id, false, result);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Mapping не сохранён.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    if (!run || !canPreview || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = getData<Run>(
        await request(`/v1/staff/catalog/imports/${run.id}/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      setRun(result);
      await loadRun(run.id);
      setMessage('Предпросмотр пересчитан по сохранённым исходным строкам.');
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Предпросмотр не выполнен.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function decide(row: Row, action: string) {
    if (!run || !canDecide || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const body: RecordValue = {
        expectedRowVersion: row.version,
        action,
        reasonCode:
          action === 'ACCEPT_CREATE' || action === 'ACCEPT_REVISION'
            ? undefined
            : 'OTHER',
      };
      if (action === 'ACCEPT_REVISION') {
        body.expectedProductVersion = row.expectedProductVersion;
        body.expectedCurrentRevisionId = row.expectedCurrentRevisionId;
      }
      const result = await request(
        `/v1/staff/catalog/imports/${run.id}/rows/${row.id}/decision`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        },
      );
      const decision = getData<RecordValue>(result);
      setMessage(
        `Решение ${decision.outcome} записано для строки ${row.sourceRowNumber}.`,
      );
      await refresh();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Решение не записано.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await request('/v1/staff/auth/logout', { method: 'POST' });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Выход не подтверждён сервером.',
      );
      return;
    } finally {
      setBusy(false);
    }
    setMappingDirty(false);
    setPermissions(null);
    setFile(null);
    setCategories([]);
    setBrands([]);
    setMessage('');
    setError('');
    setRun(null);
    setRows([]);
    setRuns([]);

    setSheetMaps({});
    setReferenceDraft({});
  }

  if (checking) return <main className={styles.shell}>Проверка сессии…</main>;
  if (!permissions)
    return (
      <main className={styles.shell}>
        <CatalogNavigation current="imports" dirty={false} />
        {error.startsWith('HTTP 403.') ? (
          <p role="alert">У вашей роли нет доступа к импорту. {error}</p>
        ) : (
          <section className={styles.loginCard}>
            <p className={styles.eyebrow}>STDU · STAFF WORKSPACE</p>
            <h1>Импорт каталога</h1>
            <p>
              Войдите в защищённую рабочую область. Доступ к исходным строкам
              проверяется сервером.
            </p>
            <form onSubmit={login} className={styles.form}>
              <label>
                Email
                <input
                  autoComplete="username"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label>
                Пароль
                <input
                  autoComplete="current-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </label>
              <button disabled={busy}>{busy ? 'Проверка…' : 'Войти'}</button>
            </form>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
          </section>
        )}
      </main>
    );

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>SHOP-STDU · РАБОЧЕЕ МЕСТО</p>
          <h1>Ручной импорт</h1>
          <p>
            Загрузка, проверка и поштучные решения. Публикация остаётся
            отдельным действием.
          </p>
        </div>
        <button
          className={styles.secondary}
          disabled={busy}
          onClick={() => {
            if (
              discardMapping() &&
              (!file || window.confirm('Отменить выбор файла и выйти?'))
            )
              void logout();
          }}
        >
          Выйти
        </button>
      </header>
      <CatalogNavigation
        current="imports"
        dirty={mappingDirty || Boolean(file)}
      />
      {error && (
        <p role="alert" className={styles.error}>
          {error} <SessionHelp message={error} />
        </p>
      )}
      {message && (
        <p role="status" className={styles.notice}>
          {message}
        </p>
      )}
      {!read ? <p role="status">У вашей роли нет доступа к импорту.</p> : null}
      {read && !write && (
        <p>
          Только просмотр. Для загрузки и обработки строк нужны права записи
          товаров.
        </p>
      )}
      {read && write && !references && (
        <p>
          Для сопоставления, проверки и решений нужен доступ к справочникам.
        </p>
      )}
      {read && write && (
        <section className={styles.panel}>
          <h2>Новый источник</h2>
          <form onSubmit={upload} className={styles.uploadForm}>
            <label>
              CSV или XLSX
              <input
                disabled={busy}
                data-testid="import-file"
                type="file"
                accept=".csv,.xlsx"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                required
              />
            </label>
            {file?.name.toLowerCase().endsWith('.csv') && (
              <>
                <label>
                  Кодировка
                  <select
                    value={csvEncoding}
                    onChange={(event) => setCsvEncoding(event.target.value)}
                  >
                    <option>UTF-8</option>
                    <option>WINDOWS-1251</option>
                  </select>
                </label>
                <label>
                  Разделитель
                  <select
                    value={csvDelimiter}
                    onChange={(event) => setCsvDelimiter(event.target.value)}
                  >
                    <option value="">Определить однозначно</option>
                    <option value=",">Запятая</option>
                    <option value=";">Точка с запятой</option>
                    <option value="\t">Табуляция</option>
                  </select>
                </label>
              </>
            )}
            <button disabled={busy || !file}>
              {busy ? 'Загрузка…' : 'Загрузить приватно'}
            </button>
          </form>
        </section>
      )}
      {read && (
        <div className={styles.columns}>
          <section className={styles.panel}>
            <div className={styles.panelTitle}>
              <h2>Импорты</h2>
              <button
                className={styles.secondary}
                disabled={busy}
                onClick={() =>
                  void loadRuns().catch((error) => setError(error.message))
                }
              >
                Обновить
              </button>
            </div>
            {runs.length === 0 ? (
              <p className={styles.muted}>Пока нет импортов.</p>
            ) : (
              <ul className={styles.runList}>
                {runs.map((item) => (
                  <li key={item.id}>
                    <button
                      className={item.id === run?.id ? styles.selectedRun : ''}
                      disabled={busy}
                      onClick={() => {
                        const switching = item.id !== run?.id;
                        if (!switching || discardMapping())
                          void loadRun(item.id, switching);
                      }}
                    >
                      <strong>{String(item.originalFilename)}</strong>
                      <span>
                        {item.state} · {String(item.uploadedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {run && (
            <section className={styles.panel}>
              <div className={styles.panelTitle}>
                <div>
                  <h2>{String(run.originalFilename)}</h2>
                  <p className={styles.muted}>
                    {run.state} · версия {run.version} · mapping{' '}
                    {run.mappingVersion}
                  </p>
                </div>
                <button
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void loadRun(run.id)}
                >
                  Перечитать
                </button>
                {mappingDirty && (
                  <button
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => {
                      if (discardMapping()) void loadRun(run.id, true);
                    }}
                  >
                    Сбросить ввод и перечитать
                  </button>
                )}
              </div>
              <div className={styles.summary}>
                <span>
                  Строк:{' '}
                  {String(
                    (run.rowCounts as RecordValue | undefined)?.total ??
                      rows.length,
                  )}
                </span>
                <span>
                  Готово:{' '}
                  {String(
                    (run.rowCounts as RecordValue | undefined)?.ready ?? 0,
                  )}
                </span>
                <span>
                  Применено:{' '}
                  {String(
                    (run.rowCounts as RecordValue | undefined)?.applied ?? 0,
                  )}
                </span>
              </div>
              <p className={styles.muted}>
                SHA-256: <code>{String(run.sourceSha256 ?? '—')}</code>
              </p>
            </section>
          )}
        </div>
      )}
      {read && run && (
        <>
          <section className={styles.panel}>
            <div className={styles.panelTitle}>
              <div>
                <h2>Сопоставление и предпросмотр</h2>
                <p className={styles.muted}>
                  Выберите заголовок и назначьте поля. Фиксированные справочники
                  действуют только на этот лист.
                  {run.mappingVersion > 0 &&
                    ' Форма показывает только локальный ввод. Сохранённые настройки не загружаются. Новое сохранение заменит их.'}
                  {rowCursor &&
                    ' Перед сохранением загрузите все строки, чтобы проверить каждый лист.'}
                </p>
              </div>
              {mappingDirty && (
                <p role="status">Сохраните изменения перед проверкой строк.</p>
              )}
              <div className={styles.actions}>
                <button
                  className={styles.secondary}
                  disabled={
                    busy || !canMap || Boolean(rowCursor) || !mappingDirty
                  }
                  onClick={() => void saveMapping()}
                >
                  Сохранить mapping
                </button>
                <button
                  disabled={busy || !canPreview}
                  onClick={() => void preview()}
                >
                  Проверить строки
                </button>
              </div>
            </div>
            <fieldset
              disabled={busy || !canMap}
              className={styles.sheetGrid}
              onChange={() => setMappingDirty(true)}
            >
              {sheets.map((index) => {
                const sheet = sheetMaps[index];
                const header = rows.find(
                  (item) =>
                    item.sheetIndex === index &&
                    item.sourceRowNumber === sheet?.headerRowNumber,
                );
                const cells = Array.isArray(header?.sourceCells)
                  ? (header.sourceCells as RecordValue[])
                  : [];
                return (
                  <article className={styles.sheetCard} key={index}>
                    <h3>
                      Лист {index + 1} ·{' '}
                      {String(
                        rows.find((item) => item.sheetIndex === index)
                          ?.sheetName ?? 'CSV',
                      )}
                    </h3>
                    <label>
                      Строка заголовка
                      <input
                        type="number"
                        min="1"
                        value={sheet?.headerRowNumber ?? 1}
                        onChange={(event) =>
                          updateSheet(index, {
                            headerRowNumber: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                    <div className={styles.referenceGrid}>
                      <label>
                        Фиксированная категория
                        <select
                          value={sheet?.fixedCategoryId ?? ''}
                          onChange={(event) =>
                            updateSheet(index, {
                              fixedCategoryId: event.target.value || undefined,
                            })
                          }
                        >
                          <option value="">Не задана</option>
                          {categories.map((item) => (
                            <option value={item.id} key={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Фиксированный бренд
                        <select
                          value={sheet?.fixedBrandId ?? ''}
                          onChange={(event) =>
                            updateSheet(index, {
                              fixedBrandId: event.target.value || undefined,
                            })
                          }
                        >
                          <option value="">Не задан</option>
                          {brands.map((item) => (
                            <option value={item.id} key={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {cells.map((cell) => {
                      const columnIndex = Number(cell.columnIndex);
                      const mapping = sheet?.columnMappings.find(
                        (item) => item.columnIndex === columnIndex,
                      );
                      return (
                        <div className={styles.mapRow} key={columnIndex}>
                          <span>
                            <b>{columnIndex + 1}.</b>{' '}
                            {String(
                              cell.rawValue || `Колонка ${columnIndex + 1}`,
                            )}
                          </span>
                          <select
                            aria-label={`Назначение колонки ${columnIndex + 1}`}
                            value={mapping?.target ?? ''}
                            onChange={(event) =>
                              updateColumn(
                                index,
                                columnIndex,
                                event.target.value,
                              )
                            }
                          >
                            <option value="">Не использовать</option>
                            {targets.map(([value, label]) => (
                              <option value={value} key={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                          {mapping?.target === 'attribute' && (
                            <>
                              <input
                                aria-label={`Attribute definition ${columnIndex + 1}`}
                                placeholder="AttributeDefinition UUID"
                                value={mapping.attributeDefinitionId ?? ''}
                                onChange={(event) =>
                                  updateColumnAttribute(
                                    index,
                                    columnIndex,
                                    event.target.value,
                                    mapping.categoryId ??
                                      sheet?.fixedCategoryId ??
                                      '',
                                  )
                                }
                              />
                              <input
                                aria-label={`Attribute category ${columnIndex + 1}`}
                                placeholder="Category UUID"
                                value={
                                  mapping.categoryId ??
                                  sheet?.fixedCategoryId ??
                                  ''
                                }
                                onChange={(event) =>
                                  updateColumnAttribute(
                                    index,
                                    columnIndex,
                                    mapping.attributeDefinitionId ?? '',
                                    event.target.value,
                                  )
                                }
                              />
                            </>
                          )}
                        </div>
                      );
                    })}
                    <label>
                      Явные справочные сопоставления (JSON)
                      <textarea
                        rows={4}
                        aria-label={`Reference mappings sheet ${index + 1}`}
                        value={
                          referenceDraft[index] ??
                          JSON.stringify(
                            sheet?.referenceMappings ?? [],
                            null,
                            2,
                          )
                        }
                        onChange={(event) =>
                          setReferenceDraft((prior) => ({
                            ...prior,
                            [index]: event.target.value,
                          }))
                        }
                      />
                    </label>
                  </article>
                );
              })}
            </fieldset>
          </section>
          <section className={styles.panel}>
            <div className={styles.panelTitle}>
              <div>
                <h2>Строки источника</h2>
                <p className={styles.muted}>
                  Сырые данные видны только после серверной проверки доступа.
                  Каждое решение отправляется отдельно.
                </p>
              </div>
            </div>
            {rows.map((row) => (
              <article
                className={styles.rowCard}
                key={row.id}
                data-testid="import-row"
              >
                <div className={styles.rowHeading}>
                  <strong>
                    Лист {row.sheetIndex + 1}, строка {row.sourceRowNumber}
                  </strong>
                  <span className={styles.state}>{row.candidateState}</span>
                </div>
                <div className={styles.rowData}>
                  <div>
                    <h4>Исходные ячейки</h4>
                    <pre>{JSON.stringify(row.sourceCells, null, 2)}</pre>
                  </div>
                  <div>
                    <h4>Нормализованный кандидат</h4>
                    <pre>
                      {JSON.stringify(row.normalizedCandidate, null, 2)}
                    </pre>
                  </div>
                </div>
                {Array.isArray(row.validationIssues) &&
                  row.validationIssues.length > 0 && (
                    <p className={styles.error}>
                      Проверки: {JSON.stringify(row.validationIssues)}
                    </p>
                  )}
                <RowHistory key={row.version} runId={run.id} rowId={row.id} />
                {canDecide && (
                  <div className={styles.actions}>
                    {row.candidateState === 'NEW' ||
                    row.candidateState === 'NO_DEDUP_KEY' ? (
                      <button
                        disabled={busy}
                        onClick={() => void decide(row, 'ACCEPT_CREATE')}
                      >
                        Создать DRAFT
                      </button>
                    ) : null}
                    {row.candidateState === 'EXACT_MATCH' ? (
                      <button
                        disabled={busy}
                        onClick={() => void decide(row, 'ACCEPT_REVISION')}
                      >
                        Создать DRAFT-редакцию
                      </button>
                    ) : null}
                    {!['APPLIED', 'REJECTED', 'HEADER', 'IGNORED'].includes(
                      row.candidateState,
                    ) && (
                      <>
                        <button
                          className={styles.secondary}
                          disabled={busy}
                          onClick={() => void decide(row, 'HOLD')}
                        >
                          Отложить
                        </button>
                        <button
                          className={styles.danger}
                          disabled={busy}
                          onClick={() => void decide(row, 'REJECT')}
                        >
                          Отклонить строку
                        </button>
                      </>
                    )}
                  </div>
                )}
              </article>
            ))}
            {rowCursor && (
              <button
                className={styles.secondary}
                disabled={busy}
                onClick={() => void loadMoreRows()}
              >
                Загрузить следующие строки
              </button>
            )}
          </section>
        </>
      )}
    </main>
  );

  function updateColumnAttribute(
    sheetIndex: number,
    columnIndex: number,
    attributeDefinitionId: string,
    categoryId: string,
  ) {
    setSheetMaps((prior) => {
      const sheet = prior[sheetIndex]!;
      return {
        ...prior,
        [sheetIndex]: {
          ...sheet,
          columnMappings: sheet.columnMappings.map((item) =>
            item.columnIndex === columnIndex
              ? {
                  ...item,
                  target: 'attribute',
                  ...(attributeDefinitionId ? { attributeDefinitionId } : {}),
                  ...(categoryId ? { categoryId } : {}),
                }
              : item,
          ),
        },
      };
    });
  }
}

type Decision = {
  id: string;
  action: string;
  outcome: string;
  createdAt: string;
  mappingVersion: number;
  conflictCode?: string | null;
};
function RowHistory({ runId, rowId }: { runId: string; rowId: string }) {
  const [entries, setEntries] = useState<Decision[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ pageSize: '50' });
      if (cursor) params.set('cursor', cursor);
      const { data, meta } = await staffRequest<Page<Decision>>(
        '/v1/staff/catalog/imports/' +
          runId +
          '/rows/' +
          rowId +
          '/history?' +
          params,
      );
      setEntries((prior) => [...(prior ?? []), ...data]);
      setCursor(meta.nextCursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'История недоступна.');
    } finally {
      setLoading(false);
    }
  }
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && !entries && !loading) void load();
      }}
    >
      <summary>История решений</summary>
      {entries?.length === 0 && <p>Решений пока нет.</p>}
      {entries?.map((entry) => (
        <p key={entry.id}>
          {new Date(entry.createdAt).toLocaleString('ru-RU')} · {entry.action} →{' '}
          {entry.outcome} · Версия сопоставления {entry.mappingVersion}{' '}
          {entry.conflictCode}
        </p>
      ))}
      {loading && <p role="status">Загрузка истории…</p>}
      {error && (
        <p role="alert">
          {error} <SessionHelp message={error} />
        </p>
      )}
      {(cursor || error) && (
        <button type="button" disabled={loading} onClick={() => void load()}>
          {error ? 'Повторить' : 'Загрузить ещё решения'}
        </button>
      )}
    </details>
  );
}
