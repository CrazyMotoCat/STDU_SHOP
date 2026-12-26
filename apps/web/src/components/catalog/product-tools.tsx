'use client';
import { useRef, useState } from 'react';
import styles from './catalog.module.css';
import tools from './product-tools.module.css';

type Parameter = {
  group: string;
  attributeCode: string;
  label: string;
  value: string;
};
function normalize(text: string) {
  return text
    .toLocaleLowerCase('ru')
    .replaceAll('ё', 'е')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/\s+/g, '');
}

export function ParameterTable({
  title,
  parameters,
}: {
  title: string;
  parameters: Parameter[];
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const term = normalize(query);
  const matches = parameters.filter(
    ({ label, value }) =>
      normalize(label).includes(term) || normalize(value).includes(term),
  );
  const groups = new Map<string, Parameter[]>();
  for (const parameter of matches) {
    const rows = groups.get(parameter.group) ?? [];
    rows.push(parameter);
    groups.set(parameter.group, rows);
  }
  function clear() {
    setQuery('');
    input.current?.focus();
  }
  return (
    <>
      <div className={tools.search}>
        <input
          type="search"
          ref={input}
          aria-label="Поиск по характеристикам"
          placeholder="Параметр или значение"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        {query && (
          <button type="button" onClick={clear}>
            Сбросить
          </button>
        )}
      </div>
      <p role="status" className={tools.count}>
        {matches.length
          ? `Показано ${matches.length} из ${parameters.length}`
          : 'Совпадений нет. Измените запрос или сбросьте поиск.'}
      </p>
      {matches.length > 0 && (
        <div className={styles.attributeTableWrap}>
          <table className={`${styles.attributeTable} ${tools.parameters}`}>
            <caption className={styles.visuallyHidden}>{title}</caption>
            <thead>
              <tr>
                <th scope="col">Параметр</th>
                <th scope="col">Значение</th>
              </tr>
            </thead>
            {Array.from(groups, ([group, rows]) => (
              <tbody key={group}>
                {groups.size > 1 && (
                  <tr>
                    <th scope="rowgroup" colSpan={2} className={tools.group}>
                      {group} · {rows.length}
                    </th>
                  </tr>
                )}
                {rows.map((attribute) => (
                  <tr key={attribute.attributeCode}>
                    <th scope="row">{attribute.label}</th>
                    <td>{attribute.value}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </>
  );
}

export function CopyPartNumber({ number }: { number: string }) {
  const [message, setMessage] = useState('');
  const code = useRef<HTMLElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(number);
      setMessage('Скопировано');
    } catch {
      const selection = window.getSelection();
      if (selection && code.current) {
        selection.selectAllChildren(code.current);
        setMessage('Артикул выделен. Скопируйте его вручную.');
      } else setMessage('Скопируйте артикул вручную.');
    }
  }
  return (
    <div className={tools.part}>
      <code ref={code} className={styles.productCode}>
        {number}
      </code>
      <button type="button" onClick={copy} aria-label="Скопировать артикул">
        Копировать
      </button>
      <span role="status">{message}</span>
    </div>
  );
}
