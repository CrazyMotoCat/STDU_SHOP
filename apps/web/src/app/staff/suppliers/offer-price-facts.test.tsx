import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  catalogMatchLabel,
  OfferPriceDates,
  priceFreshnessLabel,
} from './offer-price-facts';

describe('staff supplier offer price facts (R1-007 / SRC-06)', () => {
  it.each([
    ['CURRENT', 'Цена актуальна'],
    ['STALE', 'Цена устарела'],
    ['UNKNOWN', 'Актуальность цены неизвестна'],
    [undefined, 'Актуальность цены неизвестна'],
  ])('labels authoritative price freshness %s', (value, label) => {
    expect(priceFreshnessLabel(value, '0.0000')).toBe(label);
  });

  it.each([
    ['CURRENT', 'Срок цены: не истёк'],
    ['STALE', 'Срок цены: истёк'],
    ['UNKNOWN', 'Срок цены: неизвестен'],
  ])(
    'describes the validity window without implying an amount for %s',
    (value, label) => {
      expect(priceFreshnessLabel(value, null)).toBe(label);
    },
  );

  it.each([
    ['CURRENT', 'подтверждена'],
    ['REVIEW_REQUIRED', 'требует проверки'],
    ['UNMATCHED', 'не установлена'],
    [undefined, 'статус неизвестен'],
  ])('labels the independent catalog link %s', (value, label) => {
    expect(catalogMatchLabel(value)).toBe(label);
  });

  it('shows observation and explicit expiry as distinct UTC instants', () => {
    const html = renderToStaticMarkup(
      <OfferPriceDates
        sourceObservedAt="2026-03-01T04:30:00+05:00"
        expiresAt="2026-03-02T00:00:00.125Z"
      />,
    );
    expect(html).toContain(
      'Дата источника: <time dateTime="2026-02-28T23:30:00Z">2026-02-28 23:30:00 UTC</time>',
    );
    expect(html).toContain(
      'Срок в версии: <time dateTime="2026-03-02T00:00:00.125Z">2026-03-02 00:00:00.125 UTC</time>',
    );
  });

  it('preserves microseconds exactly when normalizing UTC and offset instants', () => {
    const html = renderToStaticMarkup(
      <OfferPriceDates
        sourceObservedAt="2026-12-01T00:00:00.125001Z"
        expiresAt="2026-12-01T02:45:00.000001+03:30"
      />,
    );
    expect(html).toContain(
      '<time dateTime="2026-12-01T00:00:00.125001Z">2026-12-01 00:00:00.125001 UTC</time>',
    );
    expect(html).toContain(
      '<time dateTime="2026-11-30T23:15:00.000001Z">2026-11-30 23:15:00.000001 UTC</time>',
    );
  });

  it.each([
    '2026-12-01',
    '2026-12-01T00:00:00',
    '2026-02-30T00:00:00Z',
    '2026-11-01T24:00:00Z',
    '2026-11-01T01:00:00+09:90',
    '0000-01-01T01:00:00Z',
    '0001-01-01T00:00:00+00:01',
    '9999-12-31T23:59:59-00:01',
    'not-an-instant',
  ])('does not invent dates for invalid or unzoned value %s', (value) => {
    const html = renderToStaticMarkup(
      <OfferPriceDates sourceObservedAt={value} expiresAt={value} />,
    );
    expect(html).toContain('Дата источника: не указана');
    expect(html).toContain('Срок в версии: не указан');
    expect(html).not.toContain('<time');
  });

  it('does not invent a date when neither timestamp was recorded', () => {
    const html = renderToStaticMarkup(
      <OfferPriceDates sourceObservedAt={null} expiresAt={null} />,
    );
    expect(html).toContain('Дата источника: не указана');
    expect(html).toContain('Срок в версии: не указан');
    expect(html).not.toContain('<time');
  });

  it('leaves explicit expiry absent even with an observed date', () => {
    const html = renderToStaticMarkup(
      <OfferPriceDates
        sourceObservedAt="2027-01-05T00:00:00Z"
        expiresAt={null}
      />,
    );
    expect(html).toContain('2027-01-05 00:00:00 UTC');
    expect(html).toContain('Срок в версии: не указан');
  });
});
