export function configuredFreshnessDays() {
  const raw = process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
  if (!raw || !/^[1-9][0-9]{0,4}$/.test(raw)) return null;
  const days = Number(raw);
  return days <= 36500 ? days : null;
}

export function freshness(
  row: {
    expiresAt: Date | null;
    sourceObservedAt: Date | null;
    recordedAt: Date;
  },
  now = new Date(),
) {
  if (row.expiresAt) return row.expiresAt <= now ? 'STALE' : 'CURRENT';
  const days = configuredFreshnessDays();
  if (days === null) return 'UNKNOWN';
  const reference = row.sourceObservedAt ?? row.recordedAt;
  return reference.getTime() + days * 86400000 <= now.getTime()
    ? 'STALE'
    : 'CURRENT';
}

// Stored NUMERIC values must never take Decimal.toString()'s exponent form.
// The offer contract carries exact, plain decimal text; do not use Number.
export function canonicalDecimal(value: { toFixed(): string } | string | null) {
  if (value === null) return null;
  const fixed = typeof value === 'string' ? value : value.toFixed();
  return fixed.includes('.')
    ? fixed.replace(/0+$/, '').replace(/\.$/, '')
    : fixed;
}

// A new ingestion revision may carry forward an identical undated price.
// This selects the policy only. Compute its deadline from the immutable
// recorded_at in PostgreSQL, never from a projected JavaScript Date.
export function retainedPriceWindowDays(
  current: {
    purchaseCost: { toFixed(): string } | string | null;
    currency: string | null;
  },
  revision: {
    purchaseCost?: string | null;
    currency?: string | null;
    sourceObservedAt?: string | null;
    expiresAt?: string | null;
  },
) {
  if (
    revision.expiresAt != null ||
    revision.sourceObservedAt != null ||
    current.purchaseCost === null ||
    revision.purchaseCost == null ||
    current.currency !== revision.currency ||
    canonicalDecimal(current.purchaseCost) !==
      canonicalDecimal(revision.purchaseCost)
  )
    return null;
  return configuredFreshnessDays();
}
