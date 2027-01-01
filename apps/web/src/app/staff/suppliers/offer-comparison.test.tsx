import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  appendComparisonRows,
  ComparisonGroups,
  comparisonPath,
  groupComparisonRows,
  OfferComparison,
  type ComparisonOffer,
} from './offer-comparison';

const productId = '00000000-0000-4000-8000-000000000042';
const brandId = '00000000-0000-4000-8000-000000000043';
function offer(
  id: string,
  currency: string | null,
  price: string | null,
  extra: Partial<ComparisonOffer> = {},
): ComparisonOffer {
  return {
    id,
    supplierName: 'Тест ' + id,
    state: 'ACTIVE',
    freshness: 'CURRENT',
    matchStatus: 'UNMATCHED',
    currentRevision: {
      currency,
      purchaseCost: price,
      supplierPartNumber: 'SUP-42',
      originalPartNumber: 'OEM-42',
      manufacturerName: 'Тестовый завод <И>',
      sourceBrandText: 'Марка & источник',
      modification: 'M.01',
      modificationEvidence: 'SPECIFIED',
      sourceVatText: 'НДС как у источника',
      availabilityText: 'В наличии',
      leadTimeText: '1–3 дня',
      sourceObservedAt: '2026-03-04T10:20:30.125001+03:00',
      expiresAt: '2026-04-04T07:20:30.125002Z',
    },
    ...extra,
  };
}

describe('frozen supplier offer comparison', () => {
  it('uses the visible sort label alone as the combobox accessible name', () => {
    const markup = renderToStaticMarkup(
      <OfferComparison read={async () => ({ rows: [], nextCursor: null })} />,
    );
    expect(markup).toContain(
      'id="offer-comparison-sort-label">Цены в группе</span>',
    );
    expect(markup).toContain('aria-labelledby="offer-comparison-sort-label"');
  });

  it.each(['ASC', 'DESC'] as const)(
    'uses the exact server sort and filters (%s)',
    (direction) => {
      const path = comparisonPath(productId, direction);
      const url = new URL(path, 'https://fixture.invalid');
      expect(url.pathname).toBe('/v1/staff/supplier-offers');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        limit: '50',
        sortBy: 'purchaseCost',
        sortDirection: direction,
        catalogProductId: productId,
      });
      expect(
        new URL(comparisonPath('', direction), url).searchParams.has(
          'catalogProductId',
        ),
      ).toBe(false);
      expect(url.searchParams.has('cursor')).toBe(false);
    },
  );

  it('merges continuing currencies without sorting or coercing amounts', () => {
    const rub1 = offer('r1', 'RUB', '9007199254740993.000001');
    const rub2 = offer('r2', 'RUB', '9007199254740993.000002');
    const rub3 = offer('r3', 'RUB', null);
    const first = [offer('c1', 'CNY', '100'), rub1];
    const second = [
      rub2,
      rub3,
      offer('u1', 'USD', '1'),
      offer('n1', null, null),
    ];
    expect(
      groupComparisonRows(appendComparisonRows(first, second)).map(
        ({ currency, offers }) => [currency, offers.map(({ id }) => id)],
      ),
    ).toEqual([
      ['CNY', ['c1']],
      ['RUB', ['r1', 'r2', 'r3']],
      ['USD', ['u1']],
      [null, ['n1']],
    ]);
    const descending = [rub2, rub1, rub3];
    expect(groupComparisonRows(descending)[0]?.offers).toEqual(descending);
  });

  it('retains the first observed duplicate and original order until refresh', () => {
    const original = offer('1', 'RUB', '1');
    const moved = offer('1', 'USD', '10');
    const extra = offer('2', 'USD', '12');
    expect(appendComparisonRows([original], [moved, extra, extra])).toEqual([
      original,
      extra,
    ]);
    expect(appendComparisonRows([], [original, original])).toEqual([original]);
  });

  it('renders precise wire facts, exact product identity and separate states', () => {
    const row = offer('r1', 'RUB', '9007199254740993.000001', {
      catalogProductId: productId,
      freshness: 'STALE',
      matchStatus: 'REVIEW_REQUIRED',
    });
    const markup = renderToStaticMarkup(<ComparisonGroups rows={[row]} />);
    for (const text of [
      '9007199254740993.000001 RUB',
      'Цена устарела',
      'Связь требует проверки',
      'SUP-42',
      'OEM-42',
      'Тестовый завод &lt;И&gt;',
      'Марка &amp; источник',
      'Указана: M.01',
      'НДС как у источника',
      'В наличии',
      '1–3 дня',
      productId,
      'dateTime="2026-03-04T07:20:30.125001Z"',
      'dateTime="2026-04-04T07:20:30.125002Z"',
    ])
      expect(markup).toContain(text);
    expect(markup).not.toContain('button');
    expect(markup).not.toContain('input');
    expect(markup).not.toContain('href');
    expect(markup).toContain('scope="row"');
    expect(markup).toContain('scope="col"');
  });

  it('distinguishes known zero from absent purchase amount/unknown facts', () => {
    // Zero and trailing zeros are display robustness fixtures; they are not
    // created through R1-007's canonical positive-decimal input.
    const zero = offer('r1', 'RUB', '0.000000');
    const missing = offer('n1', null, null, {
      freshness: 'CURRENT',
      matchStatus: 'UNMATCHED',
      state: 'ARCHIVED',
      currentRevision: {
        purchaseCost: null,
        currency: null,
        brandId,
        modificationEvidence: 'UNKNOWN',
      },
    });
    const markup = renderToStaticMarkup(
      <ComparisonGroups rows={[zero, missing]} />,
    );
    expect(markup).toContain('0.000000 RUB');
    expect(markup).toContain('Цена актуальна');
    expect(markup).toContain('Цена не указана');
    expect(markup).toContain('Срок цены: не истёк');
    expect(markup).toContain('Валюта не указана');
    expect(markup).toContain('Связь не установлена');
    expect(markup).toContain('ID бренда');
    expect(markup).toContain(brandId);
    expect(markup).toContain('Неизвестна');
    expect(markup).toContain('Архивное');
    expect(markup).not.toContain('По запросу');
    expect(markup).not.toContain('undefined');
  });

  it('retains full source precision even in a legacy noncanonical read fixture', () => {
    const row = offer('r1', 'RUB', '123456789012345.123400', {
      freshness: 'UNKNOWN',
      currentRevision: {
        currency: 'RUB',
        purchaseCost: '123456789012345.123400',
        modificationEvidence: 'CONFIRMED_NONE',
      },
    });
    const markup = renderToStaticMarkup(<ComparisonGroups rows={[row]} />);
    expect(markup).toContain('123456789012345.123400 RUB');
    expect(markup).toContain('Подтверждено: без модификации');
    expect(markup).toContain('Актуальность цены неизвестна');
  });
});
