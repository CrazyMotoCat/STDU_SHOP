'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ComparisonResults,
  comparisonPath,
  type ComparisonPage,
} from './offer-comparison';
import {
  equipmentQueuePath,
  readEquipmentQueue,
  readEquipmentLines,
  sameSubmittedLine,
  type InquiryOption,
  type InquiryLines,
  type SubmittedLine,
} from './inquiry-comparison-context';
import w from './workspace.module.css';
import css from './inquiry-offer-comparison.module.css';

type Read = (path: string) => Promise<unknown>;
type Offers = (path: string) => Promise<ComparisonPage>;
type Snapshot<T> =
  | { phase: 'loading' }
  | { phase: 'error'; error: unknown }
  | { phase: 'ready'; value: T };
export function useSnapshot<T>(
  load: (live: () => boolean) => Promise<T>,
): Snapshot<T> {
  const [last, set] = useState<{
    owner: typeof load;
    result: Snapshot<T>;
  } | null>(null);
  useEffect(() => {
    let current = true;
    void load(() => current).then(
      (value) => {
        if (current) set({ owner: load, result: { phase: 'ready', value } });
      },
      (error: unknown) => {
        if (current) set({ owner: load, result: { phase: 'error', error } });
      },
    );
    return () => {
      current = false;
    };
  }, [load]);
  return last?.owner === load ? last.result : { phase: 'loading' };
}

export function InquiryOfferComparison({
  read,
  readOffers,
  sourceMode,
}: {
  read: Read;
  readOffers: Offers;
  sourceMode?: ReactNode;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<InquiryOption | null>(null);
  const [refresh, setRefresh] = useState(0);
  const cursor = cursors.at(-1) ?? null;
  const load = useCallback(
    async () => ({
      page: readEquipmentQueue(await read(equipmentQueuePath(cursor))),
      refresh,
    }),
    [read, cursor, refresh],
  );
  const queue = useSnapshot(load);
  const options = queue.phase === 'ready' ? queue.value.page.options : [];
  const next = queue.phase === 'ready' ? queue.value.page.next : null;
  const selectedCurrent = options.find(
    (x) =>
      x.id === selected?.id && x.publicReference === selected.publicReference,
  );
  return (
    <section className={w.card} aria-labelledby="src07-title">
      <div className={w.sectionHeading}>
        <div>
          <p className={w.eyebrow}>СОПОСТАВЛЕНИЕ ВРУЧНУЮ · М3</p>
          <h2 id="src07-title">Предложения для строки заявки</h2>
        </div>
      </div>
      {sourceMode}
      <p className={w.muted}>
        Выберите исходную строку, затем сравните предложения без связи с
        каталогом. Выбор поставщика не сохраняется.
      </p>
      <div className={css.source}>
        <div className={css.step}>
          <span aria-hidden="true">1</span>
          <h3>Заявка на оборудование</h3>
        </div>
        {queue.phase === 'loading' ? (
          <p className={w.muted} role="status">
            Загрузка доступных заявок…
          </p>
        ) : queue.phase === 'error' ? (
          <p className={w.error} role="alert">
            Не удалось подтвердить список доступных заявок.
          </p>
        ) : options.length ? (
          <label className={css.limited}>
            <span id="src07-inquiry-label">Номер доступной заявки</span>
            <select
              aria-labelledby="src07-inquiry-label"
              value={selectedCurrent?.id ?? ''}
              onChange={(e) =>
                setSelected(
                  options.find((o) => o.id === e.target.value) ?? null,
                )
              }
            >
              <option value="">Выберите заявку</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.publicReference}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className={w.muted}>На этой странице доступных заявок нет.</p>
        )}
        <div className={css.links}>
          <button
            type="button"
            className={w.secondary}
            onClick={() => {
              setSelected(null);
              setRefresh((i) => i + 1);
            }}
          >
            Обновить список заявок
          </button>
          {cursors.length > 0 && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => {
                setSelected(null);
                setCursors((c) => c.slice(0, -1));
              }}
            >
              Предыдущая страница заявок
            </button>
          )}
          {next && !cursors.includes(next) && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => {
                setSelected(null);
                setCursors((c) => [...c, next]);
              }}
            >
              Следующая страница заявок
            </button>
          )}
          {next && cursors.includes(next) && (
            <p role="alert" className={w.error}>
              Сервер повторил страницу. Вернитесь к предыдущей или обновите
              список.
            </p>
          )}
        </div>
      </div>
      {selectedCurrent && (
        <Source
          key={selectedCurrent.id + ':' + refresh}
          inquiry={selectedCurrent}
          read={read}
          readOffers={readOffers}
        />
      )}
    </section>
  );
}
function Source({
  inquiry,
  read,
  readOffers,
}: {
  inquiry: InquiryOption;
  read: Read;
  readOffers: Offers;
}) {
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState({
    position: 0,
    open: false,
    lost: false,
  });
  const { position, open, lost } = selection;
  const detailPath = '/v1/staff/inquiries/' + encodeURIComponent(inquiry.id);
  const readDetail = useCallback(
    async () => readEquipmentLines(await read(detailPath), inquiry),
    [read, detailPath, inquiry],
  );
  const load = useCallback(
    async () => ({ detail: await readDetail(), reload }),
    [readDetail, reload],
  );
  const detail = useSnapshot(load);
  const current =
    detail.phase === 'ready' && !lost ? detail.value.detail : null;
  const row = position > 0 ? current?.lines[position - 1] : undefined;
  // A late response from a previous A → B → A navigation must not
  // invalidate the newer selection, even if its position is the same.
  const invalidate = useCallback(
    () =>
      setSelection((live) =>
        live === selection ? { ...live, lost: true } : live,
      ),
    [selection],
  );
  function refresh() {
    setSelection({ position: 0, open: false, lost: false });
    setReload((i) => i + 1);
  }
  if (lost || detail.phase === 'error')
    return (
      <div className={css.source}>
        <p role="alert" className={w.error}>
          Строка или доступ к заявке не подтверждены. Сравнение скрыто.
        </p>
        <button className={w.secondary} onClick={refresh} type="button">
          Заново открыть заявку
        </button>
      </div>
    );
  if (!current)
    return (
      <p className={w.muted} role="status">
        Загрузка исходных строк…
      </p>
    );
  return (
    <>
      <div className={css.source}>
        <div className={css.step}>
          <span aria-hidden="true">2</span>
          <h3>Исходная строка</h3>
        </div>
        <label className={css.limited}>
          <span id="src07-line-label">Позиция в заявке</span>
          <select
            aria-labelledby="src07-line-label"
            value={position || ''}
            onChange={(e) => {
              setSelection({
                position: Number(e.target.value),
                open: false,
                lost: false,
              });
            }}
          >
            <option value="">Выберите строку</option>
            {current.lines.map((l, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}. {l.title} · {l.quantity} {l.unit}
              </option>
            ))}
          </select>
        </label>
        {row && (
          <div className={css.summary}>
            <div className={css.lineHead}>
              <span className={css.pill}>
                {current.publicReference} · строка {position} из{' '}
                {current.lines.length}
              </span>
              <strong>{row.title}</strong>
            </div>
            <dl className={css.facts}>
              {[
                ['Исходный артикул', row.sku?.trim() ? row.sku : 'Не указан'],
                [
                  'Производитель',
                  row.manufacturer?.trim() ? row.manufacturer : 'Не указан',
                ],
                [
                  'Модификация',
                  row.modification?.trim() ? row.modification : 'Не указана',
                ],
                ['Количество', row.quantity + ' ' + row.unit],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {!open && (
              <button
                className={w.primary}
                type="button"
                onClick={() =>
                  setSelection((live) => ({ ...live, open: true }))
                }
              >
                Сравнить предложения без связи
              </button>
            )}
          </div>
        )}
      </div>
      {open && row && (
        <ScopedOffers
          key={inquiry.id + ':' + position}
          row={row}
          position={position}
          readDetail={readDetail}
          readOffers={readOffers}
          invalidate={invalidate}
        />
      )}
    </>
  );
}
export function ScopedOffers(
  props: {
    readOffers: Offers;
    invalidate: () => void;
  } & (
    | {
        row: SubmittedLine;
        position: number;
        readDetail: () => Promise<InquiryLines>;
        verifySource?: never;
      }
    | {
        verifySource: (live: () => boolean) => Promise<void>;
        row?: never;
        position?: never;
        readDetail?: never;
      }
  ),
) {
  const { row, position, readDetail, verifySource, readOffers, invalidate } =
    props;
  const [direction, setDirection] = useState<'ASC' | 'DESC'>('ASC');
  const [needle, setNeedle] = useState('');
  const [refresh, setRefresh] = useState(0);
  const path = comparisonPath('', direction) + '&matchStatus=UNMATCHED';
  const scopedRead = useCallback(
    async (path: string, isCurrent: () => boolean = () => true) => {
      const checkpoint = () => {
        if (!isCurrent()) throw new Error('Проверка устарела.');
      };
      const verify = async () => {
        checkpoint();
        try {
          if (verifySource) await verifySource(isCurrent);
          else {
            const source = await readDetail();
            if (!sameSubmittedLine(row, source.lines[position - 1]))
              throw new Error('row changed');
          }
          checkpoint();
        } catch {
          if (isCurrent()) invalidate();
          throw new Error('Строка заявки не подтверждена.');
        }
      };
      await verify();
      let page: ComparisonPage;
      try {
        page = await readOffers(path);
      } catch (error) {
        if (
          isCurrent() &&
          ((error as { status?: number })?.status === 401 ||
            (error as { status?: number })?.status === 403)
        )
          invalidate();
        throw error;
      }
      await verify();
      if (
        !page.rows.every(
          (x) => x.matchStatus === 'UNMATCHED' && x.catalogProductId == null,
        )
      )
        throw new Error('Сервер не подтвердил фильтр предложений без связи.');
      return page;
    },
    [row, position, readDetail, verifySource, readOffers, invalidate],
  );
  return (
    <section className={css.offers} aria-labelledby="src07-offers">
      <div className={css.step}>
        <span aria-hidden="true">3</span>
        <h3 id="src07-offers">Предложения без связи с каталогом</h3>
      </div>
      <p className={w.muted}>
        Это реестр, а не результаты автоматического подбора к строке.
        Сравнивайте артикул и технические признаки вручную. Цены не
        пересчитываются между валютами.
      </p>
      <div className={css.filters}>
        <label>
          <span id="src07-search-label">
            Поиск среди загруженных предложений
          </span>
          <input
            aria-labelledby="src07-search-label"
            type="search"
            maxLength={160}
            value={needle}
            placeholder="Поставщик, артикул или производитель"
            onChange={(e) => setNeedle(e.target.value)}
          />
        </label>
        <label>
          <span id="src07-sort-label">Цены в группе</span>
          <select
            aria-labelledby="src07-sort-label"
            value={direction}
            onChange={(e) =>
              setDirection(e.target.value === 'DESC' ? 'DESC' : 'ASC')
            }
          >
            <option value="ASC">По возрастанию</option>
            <option value="DESC">По убыванию</option>
          </select>
        </label>
        <button
          type="button"
          className={w.secondary}
          onClick={() => setRefresh((i) => i + 1)}
        >
          Обновить
        </button>
      </div>
      <ComparisonResults
        key={path + ':' + refresh}
        path={path}
        read={scopedRead}
        localSearch={needle}
      />
    </section>
  );
}
