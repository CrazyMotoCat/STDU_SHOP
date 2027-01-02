'use client';

import { useState } from 'react';
import styles from './catalog-facet-form.module.css';
import catalog from './catalog.module.css';

type Option = { code: string; label: string; count?: number };
const shortList = 7;

function searchKey(value: string) {
  return value
    .toLocaleLowerCase('ru')
    .replaceAll('ё', 'е')
    .replace(/[х×]/g, 'x')
    .replace(/(\d)\.(?=\d)/g, '$1,')
    .replace(/\s+/g, '');
}

export function FacetOptionList({
  name,
  label,
  options,
  values,
  multiple = false,
  onChange,
}: {
  name: string;
  label: string;
  options: Option[];
  values: string[];
  multiple?: boolean;
  onChange: (values: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const term = searchKey(search);
  const matches = term
    ? options.filter((option) => searchKey(option.label).includes(term))
    : options;
  const longList = options.length > shortList;
  const hiddenSelections = matches
    .slice(shortList)
    .filter((option) => values.includes(option.code));
  const visible =
    expanded || term
      ? matches
      : [
          ...matches.slice(0, Math.max(0, shortList - hiddenSelections.length)),
          ...hiddenSelections,
        ];

  return (
    <>
      {values.map((value) => (
        <input key={value} type="hidden" name={name} value={value} />
      ))}
      {longList && (
        <label>
          <span>Поиск значений</span>
          <input
            type="search"
            aria-label={`Поиск значений: ${label}`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                event.preventDefault();
            }}
          />
        </label>
      )}
      <fieldset className={styles.choices}>
        <legend className={catalog.visuallyHidden}>{label}</legend>
        {visible.map((option) => (
          <label key={option.code}>
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={`option-${name}`}
              value={option.code}
              checked={values.includes(option.code)}
              aria-label={option.label}
              aria-description={
                option.count === undefined
                  ? undefined
                  : `Товаров: ${option.count}`
              }
              onChange={(event) =>
                onChange(
                  multiple
                    ? event.currentTarget.checked
                      ? [...values, option.code]
                      : values.filter((value) => value !== option.code)
                    : [option.code],
                )
              }
            />
            <span className={styles.choiceLabel}>
              {option.label}
              {option.count !== undefined && (
                <small aria-hidden="true">{option.count}</small>
              )}
            </span>
          </label>
        ))}
        {term && !visible.length && (
          <p className={styles.noMatches} role="status">
            Совпадений нет
          </p>
        )}
      </fieldset>
      {(values.length > 0 || (!term && longList)) && (
        <div className={styles.optionActions}>
          {!term && longList && (
            <button type="button" onClick={() => setExpanded(!expanded)}>
              {expanded
                ? 'Свернуть список'
                : `Показать все (${options.length})`}
            </button>
          )}
          {values.length > 0 && (
            <button
              type="button"
              aria-label={`Очистить: ${label}`}
              onClick={() => onChange([])}
            >
              Очистить
            </button>
          )}
        </div>
      )}
    </>
  );
}
