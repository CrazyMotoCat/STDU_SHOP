import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  freshness,
  retainedPriceWindowDays,
} from '../src/suppliers/offer-freshness.js';

const day = 86400000;
const at = (days: number) => new Date(days * day);
const original = { recordedAt: at(0), purchaseCost: '100', currency: 'RUB' };

function copy() {
  return {
    purchaseCost: '100.00' as string | null,
    currency: 'RUB',
    sourceObservedAt: null as string | null,
    expiresAt: null as string | null,
  };
}

describe('supplier price retention across non-price edits', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('selects the elapsed-day policy for unchanged price and keeps an explicit deadline authoritative', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    expect(retainedPriceWindowDays(original, copy())).toBe(30);
    const carried = { ...copy(), expiresAt: at(30).toISOString() };
    expect(retainedPriceWindowDays(original, carried)).toBeNull();
    const row = {
      recordedAt: at(29),
      sourceObservedAt: null,
      expiresAt: at(30),
    };
    expect(freshness(row, at(29))).toBe('CURRENT');
    expect(freshness(row, at(30))).toBe('STALE');
    expect(freshness(row, at(31))).toBe('STALE');
  });

  it('does not replace explicit expiration or observation and respects missing policy', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '7');
    expect(
      retainedPriceWindowDays(original, {
        ...copy(),
        expiresAt: at(2).toISOString(),
      }),
    ).toBeNull();
    expect(
      retainedPriceWindowDays(original, {
        ...copy(),
        sourceObservedAt: at(1).toISOString(),
      }),
    ).toBeNull();
    expect(retainedPriceWindowDays(original, copy())).toBe(7);
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '');
    expect(retainedPriceWindowDays(original, copy())).toBeNull();
  });

  it('does not carry an old fallback for a new, changed or cleared price', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    expect(
      retainedPriceWindowDays({ ...original, purchaseCost: null }, copy()),
    ).toBeNull();
    for (const revision of [
      { ...copy(), purchaseCost: '101' },
      { ...copy(), currency: 'CNY' },
      { ...copy(), purchaseCost: null },
    ])
      expect(retainedPriceWindowDays(original, revision)).toBeNull();
  });
});
