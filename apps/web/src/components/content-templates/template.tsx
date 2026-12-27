import type { PreviewPayload } from '../../lib/content/types';
import { KINDS } from '../../lib/content/types';
import styles from './template.module.css';

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <section>
      <h3>{title}</h3>
      {items.length ? (
        <ul>
          {items.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>Сведения пока не указаны.</p>
      )}
    </section>
  );
}
export default function ContentTemplate({
  content: c,
}: {
  content: PreviewPayload;
}) {
  return (
    <article className={styles.template} aria-label="Предпросмотр содержания">
      <header>
        <p>{KINDS[c.kind]}</p>
        <h2>{c.title || 'Без заголовка'}</h2>
        <p>{c.description}</p>
      </header>
      <div className={styles.body}>
        {c.kind === 'SERVICE' || c.kind === 'PANEL' ? (
          <>
            <List title="Исходные данные" items={c.inputs} />
            <section>
              <h3>
                {c.kind === 'SERVICE'
                  ? 'Состав работ'
                  : 'Ориентировочный состав шкафа'}
              </h3>
              {c.items.length ? (
                <dl>
                  {c.items.map((row, i) => (
                    <div key={i}>
                      <dt>{row.title}</dt>
                      <dd>{row.description}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className={styles.note}>Состав пока не указан.</p>
              )}
            </section>
            {c.kind === 'PANEL' &&
              (c.panelMode === 'STANDARD' ? (
                <section>
                  <h3>Типовая спецификация</h3>
                  {c.bom.length ? (
                    <ul className={styles.bom}>
                      {c.bom.map((row, i) => (
                        <li key={i}>
                          <strong>{row.name}</strong>
                          <span>
                            {row.quantity} {row.unit}
                          </span>
                          <span>
                            {row.reference.kind === 'PART_NUMBER'
                              ? row.reference.partNumber
                              : row.reference.kind === 'PRODUCT'
                                ? row.reference.productSlug
                                : 'Ссылка на товар недоступна'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className={styles.note}>Позиции пока не указаны.</p>
                  )}
                </section>
              ) : (
                <p className={styles.note}>
                  Утверждённая спецификация с артикулами и количеством пока не
                  опубликована.
                </p>
              ))}
            <List
              title={
                c.kind === 'SERVICE' ? 'Варианты работ' : 'Возможные опции'
              }
              items={c.options}
            />
            <List title="Документация" items={c.documents} />
            <p className={styles.note}>
              Перечень для согласования. Готовые файлы для скачивания пока не
              опубликованы.
            </p>
            <aside className={styles.note}>
              <strong>Запрос по проекту</strong>
              <p>
                Переход к существующей форме запроса (
                {c.kind === 'SERVICE' ? 'инженерные услуги' : 'электрощиты'}). В
                предпросмотре переход отключён.
              </p>
            </aside>
          </>
        ) : c.kind === 'ARTICLE' ? (
          <>
            <section>
              <h3>Введение</h3>
              <p>{c.introduction}</p>
            </section>
            <section>
              <h3>Техническое объяснение</h3>
              <p>{c.explanation}</p>
            </section>
            <section>
              <h3>Выводы</h3>
              <p>{c.conclusions}</p>
            </section>
            <List title="Рекомендации" items={c.recommendations} />
          </>
        ) : (
          <>
            <section>
              <h3>Объект</h3>
              <p>{c.objectDescription}</p>
            </section>
            <section>
              <h3>Задача</h3>
              <p>{c.task}</p>
            </section>
            <section>
              <h3>Выполненная работа</h3>
              <p>{c.workPerformed}</p>
            </section>
            <section>
              <h3>Результат</h3>
              <p>{c.result}</p>
            </section>
          </>
        )}
      </div>
    </article>
  );
}
