'use client';

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  catalogMatchLabel,
  OfferPriceDates,
  priceFreshnessLabel,
} from './offer-price-facts';
import workspaceStyles from './workspace.module.css';
import styles from './offer-comparison.module.css';

export type ComparisonOffer = {
  id: string;
  supplierName: string;
  state: string;
  catalogProductId?: unknown;
  freshness?: unknown;
  matchStatus?: unknown;
  currentRevision: Record<string, unknown>;
};

type SortDirection = 'ASC' | 'DESC';
export type ComparisonPage = {
  rows: ComparisonOffer[];
  nextCursor: string | null;
};
type ReadPage = (
  path: string,
  isCurrent?: () => boolean,
) => Promise<ComparisonPage>;

export function comparisonPath(productId: string, direction: SortDirection) {
  const params = new URLSearchParams({
    limit: '50',
    sortBy: 'purchaseCost',
    sortDirection: direction,
  });
  if (productId) params.set('catalogProductId', productId);
  return '/v1/staff/supplier-offers?' + params.toString();
}

function stated(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function currencyOf(offer: ComparisonOffer): string | null {
  const currency = stated(offer.currentRevision.currency);
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
}

// Order belongs to the confirmed API page. Never re-sort money in the browser.
// If a row moved across pages during concurrent edits, retain its first
// observed version until an explicit refresh rather than displaying it twice.
export function appendComparisonRows(
  previous: ComparisonOffer[],
  next: ComparisonOffer[],
) {
  const byId = new Map(previous.map((offer) => [offer.id, offer]));
  for (const offer of next) if (!byId.has(offer.id)) byId.set(offer.id, offer);
  return [...byId.values()];
}

export function groupComparisonRows(rows: ComparisonOffer[]) {
  const groups = new Map<string | null, ComparisonOffer[]>();
  for (const offer of rows) {
    const currency = currencyOf(offer);
    const group = groups.get(currency);
    if (group) group.push(offer);
    else groups.set(currency, [offer]);
  }
  return [...groups].map(([currency, offers]) => ({ currency, offers }));
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className={styles.fact}>
      <small>{label}</small>
      {children}
    </span>
  );
}

function modificationLabel(revision: Record<string, unknown>) {
  const modification = stated(revision.modification);
  switch (revision.modificationEvidence) {
    case 'SPECIFIED':
      return modification
        ? 'Указана: ' + modification
        : 'Указана, значение отсутствует';
    case 'CONFIRMED_NONE':
      return 'Подтверждено: без модификации';
    case 'UNKNOWN':
    default:
      return modification ? modification + ' · не подтверждена' : 'Неизвестна';
  }
}

function rowFacts(
  offer: ComparisonOffer,
): { title: string; content: ReactNode }[] {
  const revision = offer.currentRevision;
  const amount = stated(revision.purchaseCost);
  const currency = currencyOf(offer);
  const brand = stated(revision.sourceBrandText);
  const brandId = stated(revision.brandId);
  const productId = stated(offer.catalogProductId);
  return [
    {
      title: 'Поставщик',
      content: (
        <>
          <strong>{stated(offer.supplierName) ?? 'Не указан'}</strong>
          <small>
            {offer.state === 'ACTIVE'
              ? 'Активное'
              : offer.state === 'ARCHIVED'
                ? 'Архивное'
                : 'Статус неизвестен'}
          </small>
        </>
      ),
    },
    {
      title: 'Артикулы',
      content: (
        <>
          <Fact label="Поставщика">
            {stated(revision.supplierPartNumber) ?? 'Не указан'}
          </Fact>
          <Fact label="Оригинальный">
            {stated(revision.originalPartNumber) ?? 'Не указан'}
          </Fact>
        </>
      ),
    },
    {
      title: 'Техническая идентичность',
      content: (
        <>
          <Fact label="Производитель">
            {stated(revision.manufacturerName) ?? 'Не указан'}
          </Fact>
          <Fact label="Бренд по источнику">{brand ?? 'Не указан'}</Fact>
          {!brand && brandId && <Fact label="ID бренда">{brandId}</Fact>}
          <Fact label="Модификация">{modificationLabel(revision)}</Fact>
        </>
      ),
    },
    {
      title: 'Связь с каталогом',
      content: (
        <>
          <span className={styles.match}>
            Связь {catalogMatchLabel(offer.matchStatus)}
          </span>
          <Fact label="ID товара">{productId ?? 'Не указан'}</Fact>
        </>
      ),
    },
    {
      title: 'Закупочная цена / НДС',
      content: (
        <>
          <strong className={styles.price}>
            {amount ?? 'Цена не указана'}
            {amount && currency ? ' ' + currency : ''}
          </strong>
          {!currency && <small>Валюта не указана</small>}
          <span
            className={
              offer.freshness === 'STALE'
                ? styles.stale
                : offer.freshness === 'CURRENT' && amount
                  ? styles.current
                  : styles.muted
            }
          >
            {priceFreshnessLabel(offer.freshness, amount)}
          </span>
          <Fact label="НДС по источнику">
            {stated(revision.sourceVatText) ?? 'Не указан'}
          </Fact>
        </>
      ),
    },
    {
      title: 'Наличие и поставка',
      content: (
        <>
          <Fact label="Наличие">
            {stated(revision.availabilityText) ?? 'Не указано'}
          </Fact>
          <Fact label="Срок поставки">
            {stated(revision.leadTimeText) ?? 'Не указан'}
          </Fact>
        </>
      ),
    },
    {
      title: 'Даты (UTC)',
      content: (
        <OfferPriceDates
          sourceObservedAt={revision.sourceObservedAt}
          expiresAt={revision.expiresAt}
        />
      ),
    },
  ];
}

const columnTitles = [
  'Поставщик',
  'Артикулы',
  'Техническая идентичность',
  'Связь с каталогом',
  'Закупочная цена / НДС',
  'Наличие и поставка',
  'Даты (UTC)',
];

export function ComparisonGroups({ rows }: { rows: ComparisonOffer[] }) {
  return (
    <>
      {groupComparisonRows(rows).map(({ currency, offers }) => {
        const title = currency ?? 'Валюта не указана';
        return (
          <section
            className={styles.currencyGroup}
            aria-label={title}
            key={currency ?? ''}
          >
            <div className={styles.groupHeading}>
              <h3>{title}</h3>
              <small>Загружено: {offers.length}</small>
            </div>
            <table
              className={styles.desktopTable}
              aria-label={'Предложения: ' + title}
            >
              <thead>
                <tr>
                  {columnTitles.map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {offers.map((offer) => (
                  <tr key={offer.id}>
                    {rowFacts(offer).map(({ title: label, content }, index) =>
                      index === 0 ? (
                        <th key={label} scope="row">
                          <div className={styles.cell}>{content}</div>
                        </th>
                      ) : (
                        <td key={label}>
                          <div className={styles.cell}>{content}</div>
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className={styles.mobileCards}>
              {offers.map((offer) => (
                <article
                  className={styles.offerCard}
                  key={offer.id}
                  aria-label={'Предложение: ' + offer.supplierName}
                >
                  <dl>
                    {rowFacts(offer).map(({ title: label, content }) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd className={styles.cell}>{content}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

type ReadState = {
  rows: ComparisonOffer[];
  nextCursor: string | null;
  seen: string[];
  phase: 'loading' | 'ready' | 'error';
  error?: string;
};

function errorText(caught: unknown) {
  return caught instanceof Error
    ? caught.message
    : 'Не удалось загрузить предложения.';
}

export function ComparisonResults({
  path,
  read,
  localSearch,
}: {
  path: string;
  read: ReadPage;
  localSearch?: string;
}) {
  const [page, setPage] = useState<ReadState>({
    rows: [],
    nextCursor: null,
    seen: [],
    phase: 'loading',
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const active = useRef<object | null>(null);
  const lock = useRef<object | null>(null);

  useEffect(() => {
    const generation = {};
    active.current = generation;
    void read(path, () => active.current === generation).then(
      (first) => {
        if (active.current !== generation) return;
        setPage({
          rows: appendComparisonRows([], first.rows),
          nextCursor: first.nextCursor,
          seen: [],
          phase: 'ready',
        });
      },
      (caught: unknown) => {
        if (active.current !== generation) return;
        setPage({
          rows: [],
          nextCursor: null,
          seen: [],
          phase: 'error',
          error: errorText(caught),
        });
      },
    );
    return () => {
      if (active.current === generation) active.current = null;
    };
  }, [path, read]);

  async function loadMore() {
    const cursor = page.nextCursor;
    if (!active.current || !cursor || page.phase !== 'ready' || lock.current)
      return;
    const generation = active.current;
    const request = {};
    lock.current = request;
    setLoadingMore(true);
    setPage((previous) => ({ ...previous, error: undefined }));
    try {
      const next = await read(
        path + '&cursor=' + encodeURIComponent(cursor),
        () => active.current === generation,
      );
      if (active.current !== generation) return;
      if (
        next.nextCursor &&
        (next.nextCursor === cursor || page.seen.includes(next.nextCursor))
      ) {
        setPage((previous) => ({
          ...previous,
          nextCursor: null,
          error: 'Сервер повторил курсор. Обновите сравнение.',
        }));
        return;
      }
      setPage((previous) => ({
        rows: appendComparisonRows(previous.rows, next.rows),
        nextCursor: next.nextCursor,
        seen: [...previous.seen, cursor],
        phase: 'ready',
      }));
    } catch (caught) {
      if (active.current !== generation) return;
      const status = (caught as { status?: unknown } | null)?.status;
      if (status === 401 || status === 403) {
        setPage({
          rows: [],
          nextCursor: null,
          seen: [],
          phase: 'error',
          error: errorText(caught),
        });
      } else {
        setPage((previous) => ({ ...previous, error: errorText(caught) }));
      }
    } finally {
      if (lock.current === request) {
        lock.current = null;
        if (active.current === generation) setLoadingMore(false);
      }
    }
  }

  // This optional search covers only rows received from the staff API. Never
  // send customer wording to a supplier, put it in a URL, or infer a match.
  const needle = localSearch?.trim().toLocaleLowerCase('ru') ?? '';
  const visibleRows = needle
    ? page.rows.filter((offer) =>
        [
          offer.supplierName,
          offer.currentRevision.supplierPartNumber,
          offer.currentRevision.originalPartNumber,
          offer.currentRevision.manufacturerName,
          offer.currentRevision.sourceBrandText,
          offer.currentRevision.modification,
        ].some(
          (value) =>
            typeof value === 'string' &&
            value.toLocaleLowerCase('ru').includes(needle),
        ),
      )
    : page.rows;
  return (
    <div aria-busy={page.phase === 'loading' || loadingMore}>
      {page.phase === 'loading' && (
        <p className={workspaceStyles.muted} role="status">
          Загрузка предложений…
        </p>
      )}
      {page.error && (
        <p className={workspaceStyles.error} role="alert">
          {page.error}
        </p>
      )}
      {page.phase === 'ready' && (
        <>
          <p className={workspaceStyles.muted} role="status">
            Загружено предложений: {page.rows.length}
            {page.nextCursor ? ' · есть продолжение' : ''}
            {localSearch !== undefined
              ? ' · показано: ' + visibleRows.length
              : ''}
          </p>
          {visibleRows.length ? (
            <ComparisonGroups rows={visibleRows} />
          ) : (
            <p className={workspaceStyles.muted}>
              {needle
                ? 'Среди загруженных предложений совпадений нет.'
                : 'По этому фильтру предложений нет.'}
            </p>
          )}
          {page.nextCursor && (
            <button
              className={workspaceStyles.secondary}
              disabled={loadingMore}
              type="button"
              onClick={() => void loadMore()}
            >
              {loadingMore ? 'Загрузка…' : 'Загрузить ещё предложения'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function OfferComparison({ read }: { read: ReadPage }) {
  const [productDraft, setProductDraft] = useState('');
  const [productId, setProductId] = useState('');
  const [direction, setDirection] = useState<SortDirection>('ASC');
  const [refresh, setRefresh] = useState(0);
  const path = comparisonPath(productId, direction);

  function applyProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProductId(productDraft.trim());
    setRefresh((value) => value + 1);
  }

  return (
    <section
      className={workspaceStyles.card}
      aria-labelledby="offer-comparison-title"
    >
      <div className={workspaceStyles.sectionHeading + ' ' + styles.heading}>
        <div>
          <p className={workspaceStyles.eyebrow}>ПРОСМОТР · М3</p>
          <h2 id="offer-comparison-title">Сравнение предложений</h2>
        </div>
        <button
          className={workspaceStyles.secondary}
          type="button"
          onClick={() => setRefresh((value) => value + 1)}
        >
          Обновить сравнение
        </button>
      </div>
      <p className={workspaceStyles.muted}>
        Цены сгруппированы по валюте. Сравнение не выбирает поставщика и не
        оформляет закупку.
      </p>
      <div className={styles.controls}>
        <form className={styles.productFilter} onSubmit={applyProduct}>
          <label>
            Точный ID товара (необязательно)
            <input
              name="catalogProductId"
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
              maxLength={36}
              placeholder="Пусто — все предложения"
              value={productDraft}
              onChange={(event) => setProductDraft(event.target.value)}
            />
          </label>
          <button className={workspaceStyles.primary} type="submit">
            Применить
          </button>
        </form>
        <label>
          <span id="offer-comparison-sort-label">Цены в группе</span>
          <select
            aria-labelledby="offer-comparison-sort-label"
            value={direction}
            onChange={(event) =>
              setDirection(event.target.value === 'DESC' ? 'DESC' : 'ASC')
            }
          >
            <option value="ASC">По возрастанию</option>
            <option value="DESC">По убыванию</option>
          </select>
        </label>
        <span className={styles.noConversion}>БЕЗ ПЕРЕСЧЁТА ВАЛЮТ</span>
      </div>
      <p className={workspaceStyles.muted}>
        Фильтр: {productId || 'Все предложения'}. НДС указан как у источника.
        «Не указан» не означает нулевое значение или бессрочность. Даты в UTC.
      </p>
      <ComparisonResults key={path + ':' + refresh} path={path} read={read} />
    </section>
  );
}
