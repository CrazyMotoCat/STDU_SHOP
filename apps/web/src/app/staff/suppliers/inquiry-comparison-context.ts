// M3 reads an existing immutable EQUIPMENT submission; it never creates
// a catalog match, changes the inquiry, or records a sourcing decision.
type ObjectMap = Record<string, unknown>;
export type InquiryOption = { id: string; publicReference: string };
export type SubmittedLine = {
  title: string;
  sku: string | null;
  manufacturer: string | null;
  modification: string | null;
  quantity: string;
  unit: string;
};
export type InquiryLines = InquiryOption & { lines: SubmittedLine[] };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const amount = /^(?=.*[1-9])(?:0|[1-9][0-9]{0,11})(?:[.,][0-9]{1,6})?$/;
function object(value: unknown): ObjectMap {
  if (!value || Array.isArray(value) || typeof value !== 'object')
    throw new Error('Сервер не подтвердил данные заявки.');
  return value as ObjectMap;
}
// The frozen API counts Unicode characters and preserves the submitted text.
function boundedText(value: unknown, min: number, max: number): string {
  if (
    typeof value !== 'string' ||
    Array.from(value).length < min ||
    Array.from(value).length > max
  )
    throw new Error('Сервер не подтвердил данные заявки.');
  return value;
}
function required(value: unknown, max: number): string {
  return boundedText(value, 1, max);
}
function optional(value: unknown, max: number): string | null {
  return value === undefined || value === null
    ? null
    : boundedText(value, 0, max);
}
function option(value: unknown): InquiryOption {
  const x = object(value);
  if (x.kind !== 'EQUIPMENT' || typeof x.id !== 'string' || !uuid.test(x.id))
    throw new Error('Сервер не подтвердил заявку на оборудование.');
  return { id: x.id, publicReference: required(x.publicReference, 128) };
}
export function equipmentQueuePath(cursor: string | null) {
  const p = new URLSearchParams({ kind: 'EQUIPMENT', limit: '20' });
  if (cursor) p.set('cursor', cursor);
  return '/v1/staff/inquiries?' + p.toString();
}
export function readEquipmentQueue(response: unknown): {
  options: InquiryOption[];
  next: string | null;
} {
  const body = object(response);
  const c = object(body.meta).nextCursor;
  if (
    !Array.isArray(body.data) ||
    body.data.length > 20 ||
    (c !== null && (typeof c !== 'string' || !c.length || c.length > 512))
  )
    throw new Error('Список заявок не подтверждён.');
  const options = body.data.map(option);
  if (new Set(options.map((o) => o.id)).size !== options.length)
    throw new Error('Список заявок содержит повтор.');
  return { options, next: c };
}
export function readEquipmentLines(
  response: unknown,
  expected: InquiryOption,
): InquiryLines {
  const raw = object(object(response).data);
  const confirmed = option(raw);
  if (
    confirmed.id !== expected.id ||
    confirmed.publicReference !== expected.publicReference ||
    !Array.isArray(raw.equipmentLines) ||
    !raw.equipmentLines.length ||
    raw.equipmentLines.length > 50
  )
    throw new Error('Запрошенная заявка не подтверждена.');
  // Deliberately project at this boundary. Do not retain contacts, notes,
  // submitted slug hints, actor IDs, or the full detail response in UI state.
  const lines = raw.equipmentLines.map((value) => {
    const row = object(value);
    const quantity = required(row.quantity, 19);
    if (!amount.test(quantity))
      throw new Error('Количество строки не подтверждено.');
    return {
      title: required(row.rawTitle, 500),
      sku: optional(row.originalSku, 160),
      manufacturer: optional(row.manufacturerName, 200),
      modification: optional(row.modification, 200),
      quantity,
      unit: required(row.unit, 40),
    };
  });
  return { ...confirmed, lines };
}
export function sameSubmittedLine(
  a: SubmittedLine,
  b: SubmittedLine | undefined,
) {
  return (
    !!b &&
    a.title === b.title &&
    a.sku === b.sku &&
    a.manufacturer === b.manufacturer &&
    a.modification === b.modification &&
    a.quantity === b.quantity &&
    a.unit === b.unit
  );
}
