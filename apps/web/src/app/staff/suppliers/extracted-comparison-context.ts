// M3 consumes the retained isolated M4 read model; it does not dispatch a
// parser, create/refresh a plan, or submit an identification or a purchase.
import {
  plan,
  record,
  row,
  run,
  uuid,
  type Run,
  type Row,
} from '../inquiries/specification/contract';
import {
  pdfRunEnvelope,
  pdfRunListEnvelope,
  type PdfRun,
} from '../inquiries/specification/pdf-contract';
import {
  pdfPlanFor,
  pdfMatchRowFor,
} from '../inquiries/specification/pdf-workbench';
import type { InquiryOption } from './inquiry-comparison-context';

export type Profile = 'csv' | 'pdf';
export type Read = (path: string) => Promise<unknown>;
const limit = 50;
const invalid = (): never => {
  throw new Error('Не удалось подтвердить данные источника.');
};
export const requiredPlan =
  'План изменился либо требует обновления. Сравнение скрыто. Перечитайте текущий план или выберите другой завершённый запуск.';
export class PlanUnavailable extends Error {}

export function availableInquiryPath(cursor: string | null) {
  const p = new URLSearchParams({ limit: '20' });
  if (cursor) p.set('cursor', cursor);
  return '/v1/staff/inquiries?' + p;
}
export function availableInquiries(value: unknown): {
  options: InquiryOption[];
  next: string | null;
} {
  if (
    !record(value) ||
    !record(value.meta) ||
    !Array.isArray(value.data) ||
    value.data.length > 20
  )
    return invalid();
  const next = value.meta.nextCursor;
  if (next !== null && (typeof next !== 'string' || !next || next.length > 512))
    return invalid();
  const options = value.data.map((i) => {
    if (
      !record(i) ||
      !uuid(i.id) ||
      !['EQUIPMENT', 'PANELS', 'ENGINEERING'].includes(String(i.kind)) ||
      typeof i.publicReference !== 'string' ||
      !i.publicReference ||
      Array.from(i.publicReference).length > 128
    )
      return invalid();
    return { id: i.id, publicReference: i.publicReference };
  });
  if (new Set(options.map((i) => i.id)).size !== options.length)
    return invalid();
  return { options, next };
}
export function basePath(inquiryId: string, profile: Profile) {
  if (!uuid(inquiryId) || (profile !== 'pdf' && profile !== 'csv'))
    return invalid();
  return (
    '/v1/staff/specifications/inquiries/' +
    inquiryId +
    '/' +
    (profile === 'pdf' ? 'pdf-extractions' : 'extractions')
  );
}
function envelope(value: unknown, paged: boolean) {
  if (
    !record(value) ||
    !record(value.meta) ||
    !uuid(value.meta.requestId) ||
    !Object.hasOwn(value, 'data') ||
    Object.keys(value).length !== 2 ||
    Object.keys(value.meta).length !== (paged ? 2 : 1) ||
    (paged && !Object.hasOwn(value.meta, 'nextCursor'))
  )
    return invalid();
  return { data: value.data, next: value.meta.nextCursor };
}
export type ScopedRun =
  { profile: 'csv'; value: Run } | { profile: 'pdf'; value: PdfRun };
function usableCsv(r: Run) {
  return (
    !!r.result &&
    ((r.state === 'COMPLETE' && r.result.status === 'CANDIDATES_ONLY') ||
      (r.state === 'NEEDS_MANUAL_REVIEW' &&
        r.result.status === 'NEEDS_MANUAL_REVIEW')) &&
    r.result.contract_version === 'R1-011-synthetic-candidates-draft.1' &&
    r.result.parser_version === 'specification-extraction/0.1.0' &&
    r.result.sheet_names.length === 0 &&
    r.result.page_count === null &&
    r.candidateCount > 0 &&
    r.candidateCount <= 2048
  );
}
function usablePdf(r: PdfRun) {
  return r.state === 'COMPLETE' && r.result?.page_count === 2;
}
export function retainedRuns(
  value: unknown,
  profile: Profile,
  after: string | null,
): { items: ScopedRun[]; next: string | null; overlap: boolean } {
  if (profile === 'pdf') {
    if (!pdfRunListEnvelope(value, { after, limit })) return invalid();
    return {
      items: value.data
        .filter(usablePdf)
        .map((value) => ({ profile: 'pdf', value })),
      next: value.meta.nextCursor,
      overlap: value.data.some(
        (r) =>
          r.result?.page_count === 16 &&
          r.result.warnings.includes('PDF_OVERLAPPING_STREAMS'),
      ),
    };
  }
  const { data, next } = envelope(value, true);
  if (!Array.isArray(data) || data.length > limit || !data.every(run))
    return invalid();
  let prev = after;
  for (const r of data) {
    if (prev !== null && r.runId <= prev) return invalid();
    prev = r.runId;
  }
  if (next !== null && (!uuid(next) || data.length !== limit || next !== prev))
    return invalid();
  return {
    items: data.filter(usableCsv).map((value) => ({ profile: 'csv', value })),
    next,
    overlap: false,
  };
}
function sameRun(a: ScopedRun, b: ScopedRun) {
  // Extraction results are immutable. Revalidating a retained selection must
  // not silently adopt a different header, even under the same run and hash.
  const left = a.value.result,
    right = b.value.result;
  return (
    a.profile === b.profile &&
    a.value.runId === b.value.runId &&
    a.value.documentId === b.value.documentId &&
    a.value.createdAt === b.value.createdAt &&
    a.value.candidateCount === b.value.candidateCount &&
    left !== null &&
    right !== null &&
    left.original.sha256 === right.original.sha256 &&
    left.original.size_bytes === right.original.size_bytes &&
    left.status === right.status &&
    left.warnings.length === right.warnings.length &&
    left.warnings.every(
      (warning, index) => warning === right.warnings[index],
    ) &&
    (a.profile !== 'pdf' ||
      (b.profile === 'pdf' &&
        a.value.scanReceiptSha256 === b.value.scanReceiptSha256 &&
        a.value.manifestSha256 === b.value.manifestSha256))
  );
}
export async function confirmedRun(
  read: Read,
  base: string,
  selected: ScopedRun,
): Promise<ScopedRun> {
  const value = await read(base + '/' + selected.value.runId);
  let current: ScopedRun;
  if (selected.profile === 'pdf') {
    if (
      !pdfRunEnvelope(value, {
        runId: selected.value.runId,
        documentId: selected.value.documentId,
      }) ||
      !usablePdf(value.data)
    )
      return invalid();
    current = { profile: 'pdf', value: value.data };
  } else {
    const { data } = envelope(value, false);
    if (!run(data) || !usableCsv(data)) return invalid();
    current = { profile: 'csv', value: data };
  }
  if (!sameRun(current, selected)) return invalid();
  return current;
}
export type PlanIdentity = { id: string; version: number; count: number };
export async function currentPlan(
  read: Read,
  base: string,
  source: ScopedRun,
): Promise<PlanIdentity> {
  let value: unknown;
  try {
    value = await read(
      base + '/' + source.value.runId + '/match-plans/current',
    );
  } catch (e) {
    if ((e as { status?: number })?.status === 404)
      throw new PlanUnavailable(
        'Текущего плана нет или он недоступен. Выберите другой завершённый запуск.',
      );
    throw e;
  }
  const { data } = envelope(value, false);
  if (
    !plan(data) ||
    data.runId !== source.value.runId ||
    !data.isHead ||
    data.needsRefresh ||
    data.version < 1 ||
    data.version > 999999999 ||
    data.rowCount !== source.value.candidateCount ||
    data.unresolvedCount > data.rowCount ||
    (source.profile === 'pdf' && !pdfPlanFor(source.value)(data))
  )
    throw new PlanUnavailable(requiredPlan);
  return { id: data.planId, version: data.version, count: data.rowCount };
}
export type FileRow = {
  ordinal: number;
  sourceDigest: string;
  candidateDigest: string;
  page: number | null;
  start: number;
  end: number;
  sku: string;
  name: string | null;
  quantity: string | null;
  unit: string | null;
  after: number;
};
export function coordinate(r: FileRow) {
  const lines = r.start === r.end ? String(r.start) : r.start + '–' + r.end;
  if (r.page === null)
    return (r.start === r.end ? 'Строка CSV ' : 'Строки CSV ') + lines;
  return (
    'Страница ' +
    r.page +
    ' · ' +
    (r.start === r.end ? 'строка ' : 'строки ') +
    lines
  );
}
export function amountOf(r: FileRow) {
  return [r.quantity ?? 'Не указано', r.unit].filter(Boolean).join(' ');
}
// Raw source cells are used only to corroborate that the returned parsed SKU is
// literal. No raw fields, notes, contacts or pricing data enter component state.
function project(r: Row, after: number): FileRow | null {
  const c = r.candidate,
    p = c.parsed_fields,
    coord = r.ref.coordinate;
  if (
    c.row_kind !== 'DATA' ||
    r.status !== 'NEEDS_MANUAL_REVIEW' ||
    r.catalog !== null ||
    r.rowConfirmationRef !== null ||
    r.exactSkuCandidateCount !== 0 ||
    r.exactSkuCandidates.length !== 0 ||
    !p.sku?.trim()
  )
    return null;
  const literal = c.original_cells.find(
    (cell) => cell.coordinate === r.skuCellCoordinate,
  );
  const canonical = (s: string) => s.normalize('NFC').replace(/^ +| +$/g, '');
  if (
    r.reason === 'SOURCE_SKU_UNCERTAIN' ||
    r.reason === 'SOURCE_SKU_PROJECTION_MISMATCH' ||
    literal?.kind !== 'TEXT' ||
    !literal.value ||
    p.sku.trimStart().startsWith('=') ||
    Array.from(canonical(p.sku)).length > 160 ||
    canonical(literal.value) !== canonical(p.sku)
  )
    return null;
  return {
    ordinal: r.ref.ordinal,
    sourceDigest: r.ref.sourceDigest,
    candidateDigest: r.ref.candidateDigest,
    page: coord.page,
    start: coord.row_start,
    end: coord.row_end,
    sku: p.sku,
    name: p.name,
    quantity: p.quantity_decimal,
    unit: p.unit,
    after,
  };
}
export async function rowPage(
  read: Read,
  base: string,
  source: ScopedRun,
  head: PlanIdentity,
  after: number,
) {
  const url =
    base +
    '/' +
    source.value.runId +
    '/match-plans/' +
    head.id +
    '/rows?limit=' +
    limit +
    (after ? '&afterOrdinal=' + after : '');
  const { data, next } = envelope(await read(url), true);
  if (
    !Array.isArray(data) ||
    data.length !== Math.min(limit, head.count - after)
  )
    return invalid();
  const valid = source.profile === 'pdf' ? pdfMatchRowFor(source.value) : row;
  const items: FileRow[] = [];
  let digest: string | undefined;
  for (const [index, r] of data.entries()) {
    if (!valid(r)) return invalid();
    const a = r.ref.coordinate,
      b = r.candidate.coordinate;
    if (
      r.ref.ordinal !== after + index + 1 ||
      r.ref.ordinal !== r.candidate.ordinal ||
      a.sheet !== null ||
      b.sheet !== null ||
      a.page !== b.page ||
      (source.profile === 'csv' && a.page !== null) ||
      a.row_start !== b.row_start ||
      a.row_end !== b.row_end ||
      a.row_start < 1 ||
      a.row_end < a.row_start ||
      (digest !== undefined && digest !== r.ref.sourceDigest)
    )
      return invalid();
    digest = r.ref.sourceDigest;
    const item = project(r, after);
    if (item) items.push(item);
  }
  const end = after + data.length;
  if (next !== (end < head.count ? end : null)) return invalid();
  return { items, next: next as number | null, digest };
}
export const samePlan = (a: PlanIdentity, b: PlanIdentity) =>
  a.id === b.id && a.version === b.version && a.count === b.count;
async function recheck(
  read: Read,
  base: string,
  source: ScopedRun,
  head: PlanIdentity,
) {
  if (!samePlan(await currentPlan(read, base, source), head))
    throw new PlanUnavailable(requiredPlan);
}
export async function fileRows(
  read: Read,
  base: string,
  source: ScopedRun,
  head: PlanIdentity,
) {
  await recheck(read, base, source, head);
  const result: FileRow[] = [];
  let cursor: number | null = 0,
    digest: string | undefined;
  do {
    const page = await rowPage(read, base, source, head, cursor);
    if (digest !== undefined && digest !== page.digest) return invalid();
    digest = page.digest;
    result.push(...page.items);
    cursor = page.next;
  } while (cursor !== null);
  await recheck(read, base, source, head);
  return result;
}
export async function confirmFileRow(
  read: Read,
  base: string,
  source: ScopedRun,
  head: PlanIdentity,
  chosen: FileRow,
) {
  const live = await confirmedRun(read, base, source);
  await recheck(read, base, live, head);
  const page = await rowPage(read, base, live, head, chosen.after);
  const r = page.items.find((i) => i.ordinal === chosen.ordinal);
  if (
    !r ||
    r.sourceDigest !== chosen.sourceDigest ||
    r.candidateDigest !== chosen.candidateDigest ||
    r.page !== chosen.page ||
    r.start !== chosen.start ||
    r.end !== chosen.end ||
    r.sku !== chosen.sku ||
    r.name !== chosen.name ||
    r.quantity !== chosen.quantity ||
    r.unit !== chosen.unit
  )
    throw new PlanUnavailable(requiredPlan);
  await recheck(read, base, live, head);
}
