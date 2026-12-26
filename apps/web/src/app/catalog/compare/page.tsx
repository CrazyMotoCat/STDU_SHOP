import {
  getPublicProduct,
  formatAttributeValue,
  type PublicProduct,
} from '../../../lib/catalog/api';
import {
  comparisonRows,
  validItems,
} from '../../../components/catalog/comparison';
import { RemoveItem } from '../../../components/catalog/compare-button';
import styles from '../../../components/catalog/compare.module.css';

export const metadata = {
  title: 'Сравнение оборудования | STDU SHOP',
  robots: { index: false, follow: false },
};

type Props = { searchParams: Promise<{ item?: string | string[] }> };

export default async function ComparePage({ searchParams }: Props) {
  const { item } = await searchParams;
  const items = validItems(typeof item === 'string' ? [item] : (item ?? []));
  const results = await Promise.all(
    items.map(async (slug) => ({ slug, result: await getPublicProduct(slug) })),
  );
  const groups = new Map<string, PublicProduct[]>();
  for (const { result } of results) {
    if (!result.ok) continue;
    const product = result.data.data;
    const category = product.category.slug;
    const group = groups.get(category) ?? [];
    group.push(product);
    groups.set(category, group);
  }
  return (
    <main className={`container ${styles.page}`} id="main" tabIndex={-1}>
      <a href="/catalog">← Каталог оборудования</a>
      <h1>Сравнение оборудования</h1>
      <p>
        Можно выбрать до четырёх товаров. Сравнивайте модели одной категории.
      </p>
      {!items.length && (
        <p>
          Список пуст. <a href="/catalog">Выберите товары в каталоге</a>.
        </p>
      )}
      {results.map(({ slug, result }) =>
        result.ok ? null : (
          <p key={slug} className={styles.notice}>
            {result.kind === 'not-found' || result.kind === 'validation'
              ? 'Товар недоступен'
              : 'Не удалось загрузить товар'}{' '}
            · {slug} <RemoveItem items={items} slug={slug} />
          </p>
        ),
      )}
      {Array.from(groups, ([category, products]) => {
        const rows = comparisonRows(products);
        const title = products[0]?.category.name;
        const differences = rows.filter((row) => row.different).length;
        const incomplete = rows.some((row) => row.incomplete);
        return (
          <section key={category} className={styles.group}>
            <h2>{title}</h2>
            {products.length === 1 ? (
              <p>Для сравнения добавьте ещё один товар этой категории.</p>
            ) : (
              <p>
                Отличия выделены цветом и знаком ≠. Прочерк означает отсутствие
                данных.
                {incomplete && ' Пропуски сами по себе не считаются отличиями.'}
              </p>
            )}
            {products.length > 1 && rows.length > 0 && (
              <div className={styles.controls}>
                <label>
                  <input
                    key={JSON.stringify([category, differences, items])}
                    type="checkbox"
                    disabled={differences === 0}
                  />
                  Только отличия
                </label>
                <span>
                  {differences
                    ? `Параметры с отличиями · ${differences} из ${rows.length}`
                    : incomplete
                      ? 'По доступным значениям различий не выявлено'
                      : 'Сравниваемые характеристики совпадают'}
                </span>
              </div>
            )}
            <div
              className={styles.scroll}
              role="region"
              aria-label={title}
              tabIndex={0}
            >
              <table aria-label={`Сравнение · ${title}`}>
                <thead>
                  <tr>
                    <th scope="col">Модель</th>
                    {products.map((product) => (
                      <th key={product.slug} scope="col">
                        <a href={`/catalog/product/${product.slug}`}>
                          {product.displayName}
                        </a>
                        <RemoveItem items={items} slug={product.slug} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Бренд</th>
                    {products.map((p) => (
                      <td key={p.slug}>{p.brand?.name?.trim() || '—'}</td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row">Производитель</th>
                    {products.map((p) => (
                      <td key={p.slug}>{p.manufacturerName?.trim() || '—'}</td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row">Артикул</th>
                    {products.map((p) => (
                      <td key={p.slug}>{p.originalPartNumber ?? '—'}</td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row">Модификация</th>
                    {products.map((p) => (
                      <td key={p.slug}>{p.modification?.trim() || '—'}</td>
                    ))}
                  </tr>
                  {rows.map((row) => (
                    <tr
                      key={row.key}
                      className={
                        row.different ? styles.difference : styles.same
                      }
                    >
                      <th scope="row">
                        {row.different ? '≠ ' : ''}
                        {row.label}
                      </th>
                      {row.cells.map((cell, index) => (
                        <td key={products[index]?.slug}>
                          {cell ? formatAttributeValue(cell) : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <p>
                Для этих товаров нет опубликованных параметров для сравнения.
              </p>
            )}
          </section>
        );
      })}
    </main>
  );
}
