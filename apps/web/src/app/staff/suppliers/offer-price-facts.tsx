/** The API owns both states. Never infer freshness from the match or the browser clock. */
export function priceFreshnessLabel(
  value: unknown,
  purchaseCost: unknown,
): string {
  // A null amount and a known validity window are independent wire facts.
  // Describe that window without implying that a priced offer exists.
  if (
    purchaseCost === null ||
    purchaseCost === undefined ||
    purchaseCost === ''
  ) {
    if (value === 'CURRENT') return 'Срок цены: не истёк';
    if (value === 'STALE') return 'Срок цены: истёк';
    return 'Срок цены: неизвестен';
  }
  switch (value) {
    case 'CURRENT':
      return 'Цена актуальна';
    case 'STALE':
      return 'Цена устарела';
    default:
      return 'Актуальность цены неизвестна';
  }
}

export function catalogMatchLabel(value: unknown): string {
  switch (value) {
    case 'CURRENT':
      return 'подтверждена';
    case 'REVIEW_REQUIRED':
      return 'требует проверки';
    case 'UNMATCHED':
      return 'не установлена';
    default:
      return 'статус неизвестен';
  }
}

function OfferInstant({ value, absent }: { value: unknown; absent: string }) {
  // Normalize only whole seconds; Date would truncate the source's µs.
  if (typeof value !== 'string') return <>{absent}</>;
  const parts =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.exec(
      value,
    );
  if (!parts) return <>{absent}</>;
  const localSeconds = parts[1]!.toUpperCase();
  const wall = new Date(localSeconds + 'Z');
  if (
    localSeconds.startsWith('0000-') ||
    !Number.isFinite(wall.getTime()) ||
    wall.toISOString().slice(0, 19) !== localSeconds
  )
    return <>{absent}</>;
  const instant = new Date(localSeconds + parts[3]!.toUpperCase());
  const utcYear = instant.getUTCFullYear();
  if (!Number.isFinite(utcYear) || utcYear < 1 || utcYear > 9999)
    return <>{absent}</>;
  const utc = instant.toISOString().replace(/\.000Z$/, '') + (parts[2] ?? '');
  return <time dateTime={utc + 'Z'}>{utc.replace('T', ' ')} UTC</time>;
}

export function OfferPriceDates({
  sourceObservedAt,
  expiresAt,
}: {
  sourceObservedAt: unknown;
  expiresAt: unknown;
}) {
  return (
    <>
      <small>
        Дата источника:{' '}
        <OfferInstant value={sourceObservedAt} absent="не указана" />
      </small>
      <small>
        Срок в версии: <OfferInstant value={expiresAt} absent="не указан" />
      </small>
    </>
  );
}
