export type Value = Record<string, unknown>;
export type Session = {
  permissions: string[];
  passwordChangeRequired: boolean;
};
export const fixtureProfiles = ['offers-v1', 'mixed-v1'] as const;
export type FixtureProfile = (typeof fixtureProfiles)[number];
export type SourceState = 'ENABLED' | 'DISABLED';
export type SourceLimits = {
  maxRows: number;
  maxAttempts: number;
  timeoutMs: number;
};
export type Source = SourceLimits & {
  id: string;
  supplierId: string;
  version: number;
  state: SourceState;
  adapterVersion: 'fixture-json/1';
  fixtureKey: FixtureProfile;
};

export function supplierOptionLabel(
  item: { id: string; legalName: string },
  page: readonly { id: string; legalName: string }[],
): string {
  const name = item.legalName.trim();
  const normalized = name.toLocaleLowerCase('ru');
  const same = page.filter(
    (other) =>
      other.id !== item.id &&
      other.legalName.trim().toLocaleLowerCase('ru') === normalized,
  );
  if (!same.length && name) return name;
  const compact = item.id.replaceAll('-', '');
  let width = 6;
  while (
    width < compact.length &&
    same.some((other) =>
      other.id.replaceAll('-', '').endsWith(compact.slice(-width)),
    )
  )
    width++;
  return (name || 'Поставщик') + ' · …' + compact.slice(-width);
}

export const sourceLimitFields = [
  { key: 'maxRows', label: 'Максимум строк', min: 1, max: 100 },
  { key: 'maxAttempts', label: 'Максимум попыток', min: 1, max: 5 },
  { key: 'timeoutMs', label: 'Тайм-аут, мс', min: 100, max: 10000 },
] as const;

export function parseSourceLimits(values: FormData): SourceLimits | null {
  const limits: SourceLimits = { maxRows: 0, maxAttempts: 0, timeoutMs: 0 };
  for (const { key, min, max } of sourceLimitFields) {
    const raw = values.get(key);
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) return null;
    limits[key] = value;
  }
  return limits;
}

export type SourceCommand =
  | {
      method: 'POST';
      path: '/v1/staff/ingestion/sources';
      body: SourceLimits & {
        supplierId: string;
        adapterVersion: 'fixture-json/1';
        fixtureKey: FixtureProfile;
      };
    }
  | {
      method: 'PATCH';
      path: string;
      body: {
        expectedVersion: number;
        state: SourceState;
      } & Partial<SourceLimits>;
    };

// Only a complete, matching server receipt confirms a source mutation.
export function sourceReceipt(
  response: unknown,
  command: SourceCommand,
  previous: Source | null,
): Source | null {
  if (!response || typeof response !== 'object' || !('data' in response))
    return null;
  const data = response.data;
  if (!data || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  if (
    typeof value.id !== 'string' ||
    !uuid(value.id) ||
    typeof value.supplierId !== 'string' ||
    !uuid(value.supplierId) ||
    value.adapterVersion !== 'fixture-json/1' ||
    !fixtureProfiles.some((profile) => profile === value.fixtureKey)
  )
    return null;
  const expected =
    command.method === 'POST'
      ? { ...command.body, version: 1, state: 'ENABLED' }
      : previous && {
          ...previous,
          ...command.body,
          version: command.body.expectedVersion + 1,
        };
  if (
    !expected ||
    (command.method === 'PATCH' && (!previous || value.id !== previous.id)) ||
    value.supplierId.toLowerCase() !== expected.supplierId.toLowerCase() ||
    value.version !== expected.version ||
    value.state !== expected.state ||
    value.fixtureKey !== expected.fixtureKey ||
    sourceLimitFields.some(({ key }) => value[key] !== expected[key])
  )
    return null;
  return value as Source;
}

export function createSourceCommand(values: FormData): SourceCommand | null {
  const limits = parseSourceLimits(values);
  const supplierId = values.get('supplierId');
  const fixtureKey = values.get('fixtureKey');
  if (
    !limits ||
    typeof supplierId !== 'string' ||
    !uuid(supplierId) ||
    !fixtureProfiles.some((profile) => profile === fixtureKey)
  )
    return null;
  return {
    method: 'POST',
    path: '/v1/staff/ingestion/sources',
    body: {
      supplierId,
      adapterVersion: 'fixture-json/1',
      fixtureKey: fixtureKey as FixtureProfile,
      ...limits,
    },
  };
}

export function editSourceLimits(
  source: Source,
  values: FormData,
): SourceCommand | null {
  const limits = parseSourceLimits(values);
  if (
    !limits ||
    sourceLimitFields.every(({ key }) => source[key] === limits[key])
  )
    return null;
  return {
    method: 'PATCH',
    path: '/v1/staff/ingestion/sources/' + source.id,
    body: { expectedVersion: source.version, state: source.state, ...limits },
  };
}

export function toggleSourceCommand(source: Source): SourceCommand {
  return {
    method: 'PATCH',
    path: '/v1/staff/ingestion/sources/' + source.id,
    body: {
      expectedVersion: source.version,
      state: source.state === 'ENABLED' ? 'DISABLED' : 'ENABLED',
    },
  };
}
export type Run = {
  id: string;
  sourceId: string;
  state: string;
  processed: number;
  candidateCount: number;
  errorCount: number;
};
export type Row = {
  id: string;
  runId: string;
  rowNumber: number;
  version: number;
  reviewState: string;
  normalized: Value | null;
  warnings: string[];
  errorCode: string | null;
};
export type Decision = {
  id: string;
  decision: string;
  reason: string;
  actorId: string;
  createdAt: string;
};
export type Application = Value & {
  id: string;
  offerId: string;
  revisionId: string;
  createdAt: string;
};
export type Offer = {
  id: string;
  version: number;
  freshness: string;
  currentRevision: Value & { id: string };
};
export type Preview = {
  row: Row;
  offer: Offer;
  original: Value | null;
  fields: {
    field: string;
    current: unknown;
    proposed: unknown;
    state: string;
  }[];
  eligible: boolean;
  blockedReason: string | null;
  application: Application | null;
  conflicts: {
    id: string;
    actorUserId: string | null;
    reasonCode: string | null;
    createdAt: string;
  }[];
};

export const freshnessLabels: Record<string, string> = {
  CURRENT: 'CURRENT · Цена актуальна',
  STALE: 'STALE · Цена устарела — требуется уточнение',
  UNKNOWN: 'UNKNOWN · Актуальность цены неизвестна',
};
export const stateLabels: Record<string, string> = {
  QUEUED: 'В очереди',
  RUNNING: 'Обработка',
  RETRY_WAIT: 'Ожидание повтора',
  COMPLETE: 'Завершён',
  PARTIAL: 'Частично обработан',
  FAILED: 'Ошибка',
  PENDING: 'Ожидает проверки',
  ACCEPTED: 'Одобрено',
  REJECTED: 'Отклонено',
  ERROR: 'Ошибка строки',
  NEW: 'Новое значение',
  CHANGED: 'Изменено',
  UNCHANGED: 'Без изменений',
  MISSING: 'Нет в источнике · сохраняется текущее',
};
export const fieldLabels: Record<string, string> = {
  supplierPartNumber: 'Артикул поставщика',
  sourceBrandText: 'Бренд по источнику',
  manufacturerName: 'Производитель',
  originalPartNumber: 'Оригинальный артикул',
  modification: 'Модификация',
  purchaseCost: 'Закупочная цена',
  currency: 'Валюта',
  sourceVatText: 'НДС по источнику',
  availabilityText: 'Наличие по источнику',
  leadTimeText: 'Срок поставки',
  sourceObservedAt: 'Дата источника',
  sourceUrl: 'Ссылка на источник',
};
export function display(value: unknown): string {
  return value === null || value === undefined || value === ''
    ? 'Не указано'
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
}
export function uuid(value: string) {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    value,
  );
}
export type Attempt = { signature: string; key: string };
export function commandAttempt(
  previous: Attempt | null,
  path: string,
  body: unknown,
  create: () => string,
): Attempt {
  const signature = path + '\n' + JSON.stringify(body);
  return previous?.signature === signature
    ? previous
    : { signature, key: create() };
}

export type CreateInspection = {
  row: Row;
  original: Value | null;
  supplierId: string;
  decisionEligible: boolean;
  decisionId: string | null;
  brands: { id: string; name: string }[];
};
export type CreateInput = {
  supplierId: string;
  brandId: string;
  decisionId: string;
  expectedRowVersion: number;
};
export type CreatePreview = {
  eligible: boolean;
  blockedReason: string | null;
  previewToken: string | null;
  supplierId: string;
  identity: {
    brandId: string;
    brandName: string;
    manufacturerName: string;
    originalPartNumber: string;
    modificationEvidence: string;
    modification: string | null;
  } | null;
  duplicates: {
    offerId: string;
    version: number;
    revisionId: string;
    state: string;
  }[];
};
export type Provenance = Application & {
  operation: 'CREATE' | 'UPDATE';
  rowId: string;
  runId: string;
  sourceId: string;
  sourceHash: string;
  decisionId: string;
  actorId: string;
  version: number;
  baseRevisionId: string | null;
};

export const createBlockedLabels: Record<string, string> = {
  ACTIVE_DUPLICATE:
    'у поставщика уже есть активное предложение с этой идентичностью.',
  NEEDS_REVIEW: 'возможное совпадение требует ручной проверки.',
  INCOMPLETE_IDENTITY: 'исходных данных недостаточно для точной идентификации.',
  SOURCE_DISABLED: 'источник отключён.',
  SOURCE_CHANGED: 'версия источника изменилась.',
  SUPPLIER_INACTIVE: 'поставщик неактивен.',
  SUPPLIER_MISMATCH: 'строка относится к другому поставщику.',
  NOT_ACCEPTED: 'строка ещё не принята.',
  INVALID_CANDIDATE: 'состояние строки или запуска не допускает создание.',
  ALREADY_APPLIED: 'строка уже применена.',
};
