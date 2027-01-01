// R1-006 continuation is opaque, owner-scoped and ordered by the server.
// A malformed/repeating cursor must not turn a partial journal into success.
export type ImportRunListItem = Record<string, unknown> & {
  id: string;
  state: string;
  version: number;
  mappingVersion: number;
};

export function readImportRunPage(
  value: unknown,
  after: string | null,
  consumed: ReadonlySet<string>,
) {
  if (!value || typeof value !== 'object')
    throw new Error('Сервер вернул неожиданный список импортов.');
  const { data, meta } = value as { data?: unknown; meta?: unknown };
  if (
    !Array.isArray(data) ||
    data.length > 100 ||
    data.some(
      (row) =>
        !row ||
        typeof row.id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          row.id,
        ) ||
        typeof row.state !== 'string' ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1 ||
        !Number.isSafeInteger(row.mappingVersion) ||
        row.mappingVersion < 0,
    ) ||
    !meta ||
    typeof meta !== 'object' ||
    !('nextCursor' in meta)
  )
    throw new Error('Сервер вернул неполную страницу импортов.');
  const nextCursor = meta.nextCursor;
  if (
    nextCursor !== null &&
    (typeof nextCursor !== 'string' ||
      nextCursor.length > 256 ||
      !/^[A-Za-z0-9_-]+$/.test(nextCursor))
  )
    throw new Error('Сервер вернул неверный курсор импортов.');
  if (
    nextCursor &&
    (nextCursor === after || consumed.has(nextCursor) || data.length === 0)
  )
    throw new Error('Продолжение списка импортов неверно. Обновите список.');
  return { data: data as ImportRunListItem[], nextCursor };
}

export function mergeImportRuns(
  previous: ImportRunListItem[],
  incoming: ImportRunListItem[],
) {
  const byId = new Map(previous.map((run) => [run.id, run]));
  for (const run of incoming) {
    const known = byId.get(run.id);
    if (!known || run.version >= known.version) byId.set(run.id, run);
  }
  return [...byId.values()];
}

// The saved mapping itself is intentionally not returned by the existing API.
// The only positive persisted hint for an omitted sheet is an IGNORED row;
// source-parser INVALID rows remain errors, never silently become ignored.
export function isSourceOnlySheet(
  sheetIndex: number,
  rows: { sheetIndex: number; candidateState: string }[],
  localChoices: Readonly<Record<number, boolean>>,
) {
  return (
    localChoices[sheetIndex] ??
    rows.some(
      (row) =>
        row.sheetIndex === sheetIndex && row.candidateState === 'IGNORED',
    )
  );
}
