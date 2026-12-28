'use client';
import type { Bom, Draft, Section } from '../../../../lib/content/types';
import type { Issue } from '../../../../lib/content/validation';
import styles from './workspace.module.css';
type FieldProps = {
  name: string;
  label: string;
  value: string;
  set: (v: string) => void;
  readOnly: boolean;
  issues: Issue[];
  multiline?: boolean;
  max?: number;
};
export function Field({
  name,
  label,
  value,
  set,
  readOnly,
  issues,
  multiline,
  max,
}: FieldProps) {
  const err = issues.find((x) => x.field === name)?.message;
  const id = 'field-' + name;
  const shared = {
    id,
    value,
    readOnly,
    'aria-invalid': !!err,
    'aria-describedby': err ? id + '-error' : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      set(e.target.value),
  };
  return (
    <div className={styles.field}>
      <label htmlFor={id}>
        {label}
        {max && (
          <span className={styles.count}>
            {' '}
            · {[...value].length}/{max}
          </span>
        )}
      </label>
      {multiline ? (
        <textarea {...shared} rows={max && max > 1000 ? 5 : 3} />
      ) : (
        <input {...shared} />
      )}
      {err && (
        <p id={id + '-error'} className={styles.error}>
          {err}
        </p>
      )}
    </div>
  );
}
type Props = {
  payload: Draft;
  source: string | null;
  onChange: (v: Draft) => void;
  onSource: (v: string | null) => void;
  readOnly: boolean;
  issues: Issue[];
};
export default function Editor({
  payload: p,
  source,
  onChange,
  onSource,
  readOnly,
  issues,
}: Props) {
  const field = (
    name: string,
    label: string,
    value: string,
    set: (v: string) => void,
    max: number,
    multiline = false,
  ) => (
    <Field
      key={name}
      {...{ name, label, value, set, readOnly, issues, max, multiline }}
    />
  );
  const list = (
    key: string,
    label: string,
    items: string[],
    set: (v: string[]) => void,
    maxLength = 300,
  ) => (
    <fieldset className={styles.group} key={key} id={'field-' + key}>
      <legend>{label}</legend>
      {items.map((v, i) => (
        <div key={i} className={styles.row}>
          {field(
            key + '.' + i,
            label + ' · ' + (i + 1),
            v,
            (s) => set(items.map((old, j) => (j === i ? s : old))),
            maxLength,
            true,
          )}
          {!readOnly && (
            <button
              type="button"
              className={styles.secondary}
              aria-label={'Убрать ' + label + ' ' + (i + 1)}
              onClick={() => set(items.filter((_, j) => j !== i))}
            >
              Убрать
            </button>
          )}
        </div>
      ))}
      {!readOnly && (
        <button
          type="button"
          className={styles.secondary}
          disabled={items.length >= 12}
          onClick={() => set([...items, ''])}
        >
          Добавить пункт
        </button>
      )}
      {!items.length && <p className={styles.hint}>Пока нет пунктов.</p>}
    </fieldset>
  );
  const composed = (items: Section[], set: (v: Section[]) => void) => (
    <fieldset className={styles.group} id="field-items">
      <legend>
        {p.kind === 'SERVICE' ? 'Состав работ' : 'Ориентировочный состав'}
      </legend>
      {items.map((r, i) => (
        <div key={i} className={styles.group}>
          <p className={styles.hint}>Позиция {i + 1}</p>
          {field(
            'items.' + i + '.title',
            'Название',
            r.title,
            (s) => set(items.map((x, j) => (j === i ? { ...x, title: s } : x))),
            160,
          )}
          {field(
            'items.' + i + '.description',
            'Пояснение',
            r.description,
            (s) =>
              set(
                items.map((x, j) => (j === i ? { ...x, description: s } : x)),
              ),
            1000,
            true,
          )}
          {!readOnly && (
            <button
              type="button"
              className={styles.secondary}
              aria-label={'Убрать позицию ' + (i + 1)}
              onClick={() => set(items.filter((_, j) => j !== i))}
            >
              Убрать
            </button>
          )}
        </div>
      ))}
      {!readOnly && (
        <button
          type="button"
          className={styles.secondary}
          disabled={items.length >= 16}
          onClick={() => set([...items, { title: '', description: '' }])}
        >
          Добавить позицию
        </button>
      )}
    </fieldset>
  );
  const bom = (items: Bom[], set: (v: Bom[]) => void) => (
    <fieldset className={styles.group} id="field-bom">
      <legend>Типовая спецификация (BOM)</legend>
      <p className={styles.hint}>
        Используйте только подтверждённые позиции. Slug — идентификатор
        публичной карточки товара, не URL; доступность проверяется в
        предпросмотре.
      </p>
      {items.map((b, i) => {
        const change = (x: Bom) =>
            set(items.map((old, j) => (j === i ? x : old))),
          k = 'bom.' + i + '.';
        return (
          <div className={styles.group} key={i}>
            <p>Позиция {i + 1}</p>
            {field(
              k + 'name',
              'Название',
              b.name,
              (v) => change({ ...b, name: v }),
              160,
            )}
            {field(
              k + 'quantity',
              'Количество',
              b.quantity,
              (v) => change({ ...b, quantity: v }),
              16,
            )}
            {field(
              k + 'unit',
              'Единица',
              b.unit,
              (v) => change({ ...b, unit: v }),
              40,
            )}
            <label className={styles.field}>
              Тип ссылки
              <select
                disabled={readOnly}
                value={b.reference.kind}
                onChange={(e) =>
                  change({
                    ...b,
                    reference:
                      e.target.value === 'PRODUCT'
                        ? { kind: 'PRODUCT', productSlug: '' }
                        : { kind: 'PART_NUMBER', partNumber: '' },
                  })
                }
              >
                <option value="PART_NUMBER">Артикул</option>
                <option value="PRODUCT">Публичный товар</option>
              </select>
            </label>
            {b.reference.kind === 'PART_NUMBER'
              ? field(
                  k + 'reference.partNumber',
                  'Артикул',
                  b.reference.partNumber,
                  (v) =>
                    change({
                      ...b,
                      reference: { kind: 'PART_NUMBER', partNumber: v },
                    }),
                  160,
                )
              : field(
                  k + 'reference.productSlug',
                  'Slug товара',
                  b.reference.productSlug,
                  (v) =>
                    change({
                      ...b,
                      reference: { kind: 'PRODUCT', productSlug: v },
                    }),
                  160,
                )}
            {!readOnly && (
              <button
                className={styles.secondary}
                type="button"
                aria-label={'Убрать строку BOM ' + (i + 1)}
                onClick={() => set(items.filter((_, j) => j !== i))}
              >
                Убрать
              </button>
            )}
          </div>
        );
      })}
      {!readOnly && (
        <button
          className={styles.secondary}
          type="button"
          disabled={items.length >= 100}
          onClick={() =>
            set([
              ...items,
              {
                name: '',
                unit: '',
                quantity: '1',
                reference: { kind: 'PART_NUMBER', partNumber: '' },
              },
            ])
          }
        >
          Добавить позицию BOM
        </button>
      )}
    </fieldset>
  );
  return (
    <>
      <h3>Основные сведения</h3>
      <p className={styles.hint}>
        Эти поля увидит посетитель только после отдельного решения о публикации.
      </p>
      {field(
        'title',
        'Заголовок',
        p.title,
        (v) => onChange({ ...p, title: v }),
        160,
      )}
      {field(
        'description',
        'Краткое описание',
        p.description,
        (v) => onChange({ ...p, description: v }),
        500,
        true,
      )}
      {(p.kind === 'SERVICE' || p.kind === 'PANEL') && (
        <>
          <details open className={styles.block}>
            <summary>
              Содержание {p.kind === 'SERVICE' ? 'услуги' : 'щита'}
            </summary>
            {p.kind === 'PANEL' && (
              <label className={styles.field}>
                Режим
                <select
                  value={p.panelMode}
                  disabled={readOnly}
                  onChange={(e) => {
                    if (e.target.value === 'DIRECTION') {
                      if (
                        p.panelMode === 'STANDARD' &&
                        p.bom.length &&
                        !window.confirm(
                          'Очистить позиции BOM в новом черновике?',
                        )
                      )
                        return;
                      onChange({ ...p, panelMode: 'DIRECTION', bom: [] });
                    } else onChange({ ...p, panelMode: 'STANDARD', bom: [] });
                  }}
                >
                  <option value="DIRECTION">Направление — ориентир</option>
                  <option value="STANDARD">Типовой щит</option>
                </select>
              </label>
            )}
            {list('inputs', 'Исходные данные', p.inputs, (v) =>
              onChange({ ...p, inputs: v }),
            )}
            {composed(p.items, (v) => onChange({ ...p, items: v }))}
            {list(
              'options',
              p.kind === 'SERVICE' ? 'Варианты работ' : 'Опции',
              p.options,
              (v) => onChange({ ...p, options: v }),
            )}
            {list(
              'documents',
              'Перечень ожидаемых документов',
              p.documents,
              (v) => onChange({ ...p, documents: v }),
            )}
          </details>
          {p.kind === 'SERVICE' ? (
            <details className={styles.block}>
              <summary>Карточка в обзоре услуг</summary>
              {field(
                'overviewIntro',
                'Вступление в обзоре',
                p.overviewIntro,
                (v) => onChange({ ...p, overviewIntro: v }),
                500,
                true,
              )}
              {list(
                'overviewBullets',
                'Пункты в обзоре',
                p.overviewBullets,
                (v) => onChange({ ...p, overviewBullets: v }),
              )}
            </details>
          ) : p.panelMode === 'STANDARD' ? (
            bom(p.bom, (v) => onChange({ ...p, bom: v }))
          ) : null}
        </>
      )}
      {p.kind === 'ARTICLE' && (
        <details className={styles.block} open>
          <summary>Разделы статьи</summary>
          {field(
            'introduction',
            'Введение',
            p.introduction,
            (v) => onChange({ ...p, introduction: v }),
            2000,
            true,
          )}
          {field(
            'explanation',
            'Техническое объяснение',
            p.explanation,
            (v) => onChange({ ...p, explanation: v }),
            6000,
            true,
          )}
          {field(
            'conclusions',
            'Выводы',
            p.conclusions,
            (v) => onChange({ ...p, conclusions: v }),
            2000,
            true,
          )}
          {list(
            'recommendations',
            'Рекомендации',
            p.recommendations,
            (v) => onChange({ ...p, recommendations: v }),
            500,
          )}
        </details>
      )}
      {p.kind === 'CASE' && (
        <details className={styles.block} open>
          <summary>Материал кейса</summary>
          {field(
            'objectDescription',
            'Обезличенное описание объекта',
            p.objectDescription,
            (v) => onChange({ ...p, objectDescription: v }),
            2000,
            true,
          )}
          {field(
            'task',
            'Задача',
            p.task,
            (v) => onChange({ ...p, task: v }),
            2000,
            true,
          )}
          {field(
            'workPerformed',
            'Выполненная работа',
            p.workPerformed,
            (v) => onChange({ ...p, workPerformed: v }),
            6000,
            true,
          )}
          {field(
            'result',
            'Подтверждённый результат',
            p.result,
            (v) => onChange({ ...p, result: v }),
            2000,
            true,
          )}
        </details>
      )}
      <details className={styles.block}>
        <summary>Порядок и SEO</summary>
        {field(
          'sortOrder',
          'Порядок в разделе',
          Number.isNaN(p.sortOrder) ? '' : String(p.sortOrder),
          (v) =>
            onChange({ ...p, sortOrder: /^[0-9]+$/.test(v) ? Number(v) : NaN }),
          4,
        )}
        {field(
          'seoTitle',
          'SEO-заголовок',
          p.seoTitle ?? '',
          (v) => onChange({ ...p, seoTitle: v === '' ? null : v }),
          70,
        )}
        {field(
          'seoDescription',
          'SEO-описание',
          p.seoDescription ?? '',
          (v) => onChange({ ...p, seoDescription: v === '' ? null : v }),
          160,
          true,
        )}
        <p className={styles.hint}>
          Адрес вычисляется из типа и slug. Индексация выключена.
        </p>
      </details>
      <details className={styles.block}>
        <summary>Служебное основание</summary>
        {field(
          'sourceReference',
          'Идентификатор источника',
          source ?? '',
          (v) => onSource(v === '' ? null : v),
          120,
        )}
        <p className={styles.hint}>
          Не указывайте контакты, пароли, пути, URL или секреты. Только
          служебный непрозрачный идентификатор.
        </p>
      </details>
    </>
  );
}
