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

export function existingDecimal(value: string) {
  const [integer, fraction = ''] = value.split('.');
  return integer + '.' + fraction.replace(/0+$/, '');
}

// A new revision gets a new recordedAt. Freeze the old fallback deadline
// only when carrying the same undated price into that revision.
export function retainPriceDeadline(
  current: {
    recordedAt: Date;
    purchaseCost: { toString(): string } | null;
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
    revision.expiresAt ||
    revision.sourceObservedAt ||
    current.purchaseCost === null ||
    revision.purchaseCost == null ||
    current.currency !== revision.currency ||
    existingDecimal(current.purchaseCost.toString()) !==
      existingDecimal(revision.purchaseCost)
  )
    return;
  const days = configuredFreshnessDays();
  if (days === null) return;
  const deadline = current.recordedAt.getTime() + days * 86400000;
  revision.expiresAt = new Date(deadline).toISOString();
}
