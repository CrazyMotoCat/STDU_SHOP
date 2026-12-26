'use client';

import { useEffect, useRef, useState } from 'react';
import { technicalFilterHref } from '../../lib/catalog/query';
import {
  buildFilters,
  emptyFilter,
  filterLimit,
  readFilters,
  type FilterError,
  type FilterRow,
} from './technical-filters';
import styles from './catalog.module.css';

export function TechnicalFilterForm({
  action,
  categorySlug,
  pathLabel,
  initialFilters,
  preservedQuery,
}: {
  action: string;
  categorySlug: string;
  pathLabel: string;
  initialFilters: string[];
  preservedQuery: string;
}) {
  const [rows, setRows] = useState(() => readFilters(initialFilters));
  const [error, setError] = useState<FilterError>();
  const [isApplying, setIsApplying] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    function restore() {
      setIsApplying(false);
    }
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  function focus(index: number, field: keyof FilterRow) {
    requestAnimationFrame(() => {
      const input = form.current?.querySelector<HTMLInputElement>(
        `[id="tech-${index}-${field}"]`,
      );
      (input ?? add.current)?.focus();
    });
  }

  function update(index: number, patch: Partial<FilterRow>) {
    setError(undefined);
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  }

  function apply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = buildFilters(rows);
    if ('error' in result) {
      setError(result.error);
      focus(result.error.index, result.error.field);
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
          Поиск в разделе «{pathLabel}» без подкатегорий. Введите код
          характеристики из спецификации.
        </p>
      </div>
      <form ref={form} onSubmit={apply}>
        {rows.length ? (
          <div className={styles.filterRows}>
            {rows.map((row, index) => {
              const issue = error?.index === index ? error : undefined;
              function inputProps(field: keyof FilterRow) {
                const invalid = issue?.field === field;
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
                    <span>Код</span>
                    <input
                      {...inputProps('code')}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={80}
                      onChange={(event) =>
                        update(index, { code: event.target.value })
                      }
                      placeholder="например voltage"
                      value={row.code}
                    />
                  </label>
                  <label className={styles.field}>
                    <span>Условие</span>
                    <select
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
                      <option value="eq">Равно</option>
                      <option value="contains">Содержит текст</option>
                      <option value="range">Диапазон</option>
                    </select>
                  </label>
                  {row.operator === 'range' ? (
                    <div className={styles.rangeFields}>
                      <label className={styles.field}>
                        <span>От</span>
                        <input
                          {...inputProps('value')}
                          inputMode="decimal"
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
                          inputMode="decimal"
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
                      </small>
                    </div>
                  ) : (
                    <label className={styles.field}>
                      <span>Значение</span>
                      <input
                        {...inputProps('value')}
                        maxLength={240}
                        onChange={(event) =>
                          update(index, { value: event.target.value })
                        }
                        placeholder="значение параметра"
                        value={row.value}
                      />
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
              setRows((current) => [...current, emptyFilter]);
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
