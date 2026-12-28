'use client';

import { useEffect, useRef, useState } from 'react';
import { loadMoreFilterDefinitions } from '../../app/catalog/directory-actions';
import type { ApiResult } from '../../lib/catalog/api';
import type {
  DirectoryPage,
  FilterDefinition,
} from '../../lib/catalog/directories';
import { technicalFilterHref } from '../../lib/catalog/query';
import {
  buildFilters,
  emptyFilter,
  filterLimit,
  readFilters,
  operatorsFor,
  numericDefinition,
  type FilterError,
  type FilterRow,
} from './technical-filters';
import { useDirectoryPage } from './use-directory-page';
import styles from './catalog.module.css';

type EditableRow = FilterRow & { manual?: boolean };
const manualCode = '__manual__';
const operatorLabels = {
  eq: 'Равно',
  contains: 'Содержит текст',
  range: 'Диапазон',
};

export function TechnicalFilterForm({
  action,
  categorySlug,
  pathLabel,
  initialFilters,
  preservedQuery,
  initialDirectory,
}: {
  action: string;
  categorySlug: string;
  pathLabel: string;
  initialFilters: string[];
  preservedQuery: string;
  initialDirectory: ApiResult<DirectoryPage<FilterDefinition>>;
}) {
  const [rows, setRows] = useState<EditableRow[]>(() =>
    readFilters(initialFilters),
  );
  const [error, setError] = useState<FilterError>();
  const [isApplying, setIsApplying] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const directory = useDirectoryPage(
    initialDirectory,
    (cursor) => loadMoreFilterDefinitions(categorySlug, cursor),
    (entry) => entry.code,
  );
  const canLoad =
    !directory.busy &&
    !directory.blocked &&
    Boolean(directory.nextCursor || directory.failed);
  useEffect(() => {
    function restore() {
      setIsApplying(false);
    }
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  function focus(index: number, field: keyof FilterRow | 'manual') {
    requestAnimationFrame(() => {
      const row = form.current?.querySelector<HTMLElement>(
        `[id="tech-${index}-${field}"]`,
      );
      (row ?? add.current)?.focus();
    });
  }

  function update(index: number, patch: Partial<EditableRow>) {
    setError(undefined);
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  }

  function apply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = buildFilters(rows, directory.items);
    if ('error' in result) {
      setError(result.error);
      const row = rows[result.error.index];
      const manual =
        row?.manual ||
        (row?.code &&
          !directory.items.some((entry) => entry.code === row.code));
      focus(
        result.error.index,
        result.error.field === 'code' && manual ? 'manual' : result.error.field,
      );
      return;
    }
    setIsApplying(true);
    window.location.assign(
      technicalFilterHref(action, preservedQuery, categorySlug, result.filters),
    );
  }

  return (
    <section
      className={styles.technicalFilter}
      aria-labelledby="technical-filter-title"
    >
      <div>
        <p className={styles.eyebrow}>ТОЧНАЯ КАТЕГОРИЯ</p>
        <h3 id="technical-filter-title">Технический фильтр</h3>
        <p>
          Поиск в разделе «{pathLabel}» без подкатегорий. Выберите
          характеристику и условие; код из прежней ссылки можно отредактировать
          вручную.
        </p>
        <div className={styles.directoryStatus} role="status">
          {directory.failed
            ? 'Не удалось загрузить характеристики. Условия из ссылки сохранены.'
            : !directory.items.length
              ? 'Нет опубликованных характеристик, доступных для подбора.'
              : directory.busy
                ? 'Загрузка характеристик…'
                : directory.attempted && !directory.nextCursor
                  ? 'Справочник характеристик загружен.'
                  : null}
        </div>
        {(directory.nextCursor || directory.failed || directory.attempted) && (
          <button
            type="button"
            className={`${styles.secondaryButton} ${styles.directoryLoad}`}
            aria-disabled={!canLoad}
            onClick={() => {
              if (canLoad) void directory.load();
            }}
          >
            {directory.blocked
              ? 'Продолжение справочника недоступно'
              : directory.failed
                ? 'Повторить загрузку характеристик'
                : directory.nextCursor
                  ? 'Загрузить ещё характеристики'
                  : 'Все характеристики загружены'}
          </button>
        )}
      </div>
      <form ref={form} onSubmit={apply}>
        {rows.length ? (
          <div className={styles.filterRows}>
            {rows.map((row, index) => {
              const definition = directory.items.find(
                (entry) => entry.code === row.code,
              );
              const legacy = Boolean(row.code && !definition);
              const manual = Boolean(row.manual || legacy);
              const options = operatorsFor(definition);
              const unit = definition?.unitLabel ?? definition?.unitCode;
              const numeric = numericDefinition(definition);
              const inputMode =
                definition?.valueType === 'INTEGER' ? 'numeric' : 'decimal';
              const issue = error?.index === index ? error : undefined;
              function inputProps(field: keyof FilterRow | 'manual') {
                const invalid =
                  issue?.field === (field === 'manual' ? 'code' : field);
                return {
                  id: `tech-${index}-${field}`,
                  'aria-invalid': invalid,
                  'aria-describedby': invalid ? 'technical-error' : undefined,
                };
              }
              return (
                <fieldset className={styles.filterRow} key={index}>
                  <legend className={styles.visuallyHidden}>
                    Параметр {index + 1}
                  </legend>
                  <label className={styles.field}>
                    <span>Характеристика</span>
                    <select
                      {...inputProps('code')}
                      aria-label="Характеристика"
                      value={row.manual ? manualCode : row.code}
                      onChange={(event) => {
                        const code = event.target.value;
                        if (code === manualCode) {
                          update(index, { ...emptyFilter, manual: true });
                          focus(index, 'manual');
                        } else {
                          update(index, {
                            ...emptyFilter,
                            code,
                            manual: false,
                          });
                        }
                      }}
                    >
                      <option value="">Выберите характеристику</option>
                      {legacy && !row.manual && (
                        <option value={row.code}>
                          Код из ссылки: {row.code}
                        </option>
                      )}
                      {directory.items.map((entry) => (
                        <option key={entry.code} value={entry.code}>
                          {entry.label}
                          {entry.unitLabel || entry.unitCode
                            ? ` · ${entry.unitLabel ?? entry.unitCode}`
                            : ''}
                        </option>
                      ))}
                      <option value={manualCode}>Указать код вручную</option>
                    </select>
                    {definition && (
                      <small>
                        {definition.label}
                        {unit ? ` · ${unit}` : ''}
                      </small>
                    )}
                  </label>
                  {manual && (
                    <label className={styles.field}>
                      <span>Код</span>
                      <input
                        {...inputProps('manual')}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        maxLength={80}
                        onChange={(event) =>
                          update(index, {
                            code: event.target.value,
                            manual: true,
                          })
                        }
                        placeholder="например voltage"
                        value={row.code}
                      />
                    </label>
                  )}
                  <label className={styles.field}>
                    <span>Условие</span>
                    <select
                      {...inputProps('operator')}
                      aria-label="Условие"
                      onChange={(event) => {
                        const operator = event.target
                          .value as FilterRow['operator'];
                        update(index, {
                          operator,
                          value:
                            row.operator === 'range'
                              ? row.value || row.upper
                              : row.value,
                          upper: '',
                        });
                      }}
                      value={row.operator}
                    >
                      {!options.includes(row.operator) && (
                        <option value={row.operator}>
                          Старое условие: {operatorLabels[row.operator]}
                        </option>
                      )}
                      {options.map((op) => (
                        <option key={op} value={op}>
                          {operatorLabels[op]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {row.operator === 'range' ? (
                    <div className={styles.rangeFields}>
                      <label className={styles.field}>
                        <span>От</span>
                        <input
                          {...inputProps('value')}
                          inputMode={inputMode}
                          maxLength={240}
                          placeholder="мин."
                          value={row.value}
                          onChange={(event) =>
                            update(index, { value: event.target.value })
                          }
                        />
                      </label>
                      <label className={styles.field}>
                        <span>До</span>
                        <input
                          {...inputProps('upper')}
                          inputMode={inputMode}
                          maxLength={240}
                          placeholder="макс."
                          value={row.upper}
                          onChange={(event) =>
                            update(index, { upper: event.target.value })
                          }
                        />
                      </label>
                      <small>
                        Границы включены. Можно заполнить только одно поле.
                        {unit && ` Единица: ${unit}.`}
                      </small>
                    </div>
                  ) : (
                    <label className={styles.field}>
                      <span>Значение</span>
                      {definition?.valueType === 'BOOLEAN' ||
                      definition?.valueType === 'ENUM' ? (
                        <select
                          {...inputProps('value')}
                          aria-label="Значение"
                          value={row.value}
                          onChange={(event) =>
                            update(index, { value: event.target.value })
                          }
                        >
                          <option value="">Выберите значение</option>
                          {(() => {
                            const values =
                              definition.valueType === 'BOOLEAN'
                                ? [
                                    { code: 'true', label: 'Да' },
                                    { code: 'false', label: 'Нет' },
                                  ]
                                : (definition.enumOptions ?? []);
                            return (
                              <>
                                {row.value &&
                                  !values.some(
                                    (entry) => entry.code === row.value,
                                  ) && (
                                    <option value={row.value}>
                                      Значение из ссылки: {row.value}
                                    </option>
                                  )}
                                {values.map((entry) => (
                                  <option key={entry.code} value={entry.code}>
                                    {entry.label}
                                  </option>
                                ))}
                              </>
                            );
                          })()}
                        </select>
                      ) : (
                        <input
                          {...inputProps('value')}
                          aria-label="Значение"
                          inputMode={numeric ? inputMode : undefined}
                          maxLength={240}
                          onChange={(event) =>
                            update(index, { value: event.target.value })
                          }
                          placeholder="значение параметра"
                          value={row.value}
                        />
                      )}
                      {definition?.valueType === 'ENUM' && row.value && (
                        <small>
                          {definition.enumOptions?.find(
                            (option) => option.code === row.value,
                          )?.label ?? row.value}
                        </small>
                      )}
                      {unit && <small>Единица: {unit}</small>}
                    </label>
                  )}
                  <button
                    aria-label={`Удалить параметр ${index + 1}`}
                    className={styles.removeFilter}
                    onClick={() => {
                      setError(undefined);
                      setRows((current) =>
                        current.filter((_, i) => i !== index),
                      );
                      focus(
                        Math.max(0, Math.min(index, rows.length - 2)),
                        'code',
                      );
                    }}
                    type="button"
                  >
                    ×
                  </button>
                  {issue && (
                    <p
                      className={styles.formError}
                      role="alert"
                      id="technical-error"
                    >
                      {issue.message}
                    </p>
                  )}
                </fieldset>
              );
            })}
          </div>
        ) : (
          <p className={styles.inlineNote}>
            Технические параметры пока не заданы.
          </p>
        )}
        <div className={styles.filterActions}>
          <button
            ref={add}
            className={styles.secondaryButton}
            disabled={rows.length >= filterLimit}
            onClick={() => {
              setRows((current) => [...current, { ...emptyFilter }]);
              focus(rows.length, 'code');
            }}
            type="button"
          >
            Добавить условие
          </button>
          {(rows.length > 0 || initialFilters.length > 0) && (
            <button
              className={styles.applyButton}
              disabled={isApplying}
              type="submit"
            >
              {isApplying
                ? 'Загрузка товаров…'
                : rows.length
                  ? 'Применить фильтры'
                  : 'Снять технические фильтры'}{' '}
              <span aria-hidden="true">{isApplying ? '◌' : '→'}</span>
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
