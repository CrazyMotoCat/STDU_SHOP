import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  freshness,
  retainPriceDeadline,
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

  it('keeps the original deadline across edits before and after expiry', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    const revision = copy();
    retainPriceDeadline(original, revision);
    expect(revision.expiresAt).toBe(at(30).toISOString());
    const row = {
      recordedAt: at(29),
      sourceObservedAt: null,
      expiresAt: new Date(revision.expiresAt!),
    };
    expect(freshness(row, at(29))).toBe('CURRENT');
    expect(freshness(row, at(30))).toBe('STALE');
    expect(freshness(row, at(31))).toBe('STALE');
    retainPriceDeadline({ ...original, recordedAt: at(31) }, revision);
    expect(revision.expiresAt).toBe(at(30).toISOString());
  });

  it('respects explicit expiry, observed dates and missing policy', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '7');
    const explicit = { ...copy(), expiresAt: at(2).toISOString() };
    retainPriceDeadline(original, explicit);
    expect(explicit.expiresAt).toBe(at(2).toISOString());
    const dated = { ...copy(), sourceObservedAt: at(1).toISOString() };
    retainPriceDeadline(original, dated);
    expect(dated.expiresAt).toBeNull();
    const expired = copy();
    retainPriceDeadline(original, expired);
    expect(expired.expiresAt).toBe(at(7).toISOString());
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '');
    const unknown = copy();
    retainPriceDeadline(original, unknown);
    expect(unknown.expiresAt).toBeNull();
  });

  it('does not pin an old fallback to a new, changed or cleared price', () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    const added = copy();
    retainPriceDeadline({ ...original, purchaseCost: null }, added);
    expect(added.expiresAt).toBeNull();
    for (const revision of [
      { ...copy(), purchaseCost: '101' },
      { ...copy(), currency: 'CNY' },
      { ...copy(), purchaseCost: null },
    ]) {
      retainPriceDeadline(original, revision);
      expect(revision.expiresAt).toBeNull();
    }
  });
});
