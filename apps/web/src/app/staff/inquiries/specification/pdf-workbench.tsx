'use client';
import { useMemo, useState, type ComponentType } from 'react';
import type { components } from '@stdu/staff-client/pdf-technical-schema';
import {
  matching,
  plan,
  row,
  target,
  shape,
  uuid,
  type Check,
  type Plan,
  type Row,
  type Group,
  type Target,
} from './contract';
import { head, line, type Head, type Line } from './engineering-contract';
import type { Page } from './transport';
import {
  pdfCandidateFor,
  pdfCandidateListEnvelope,
  pdfRun,
  pdfRunEnvelope,
  pdfRunListEnvelope,
  PDF_OVERLAP_WARNING,
  type PdfRun,
  type PdfCandidate,
  type PdfRunEnvelope,
  type PdfRunListEnvelope,
  type PdfCandidateListEnvelope,
} from './pdf-contract';
import {
  pdfReviewHeadAllowed,
  type PdfHandoffScope,
} from './pdf-handoff-contract';
import { PdfHandoffPanel, usePdfScopedEnvelope } from './pdf-handoff';
import { Matching } from './matching';
import { Engineering } from './engineering';
import {
  useWork,
  WorkProvider,
  ResultView,
  Warnings,
  dt,
  runLabel,
  type Result,
} from './ui';
import css from './workbench.module.css';

type Document = {
  id: string;
  originalFilename: string;
  sizeBytes: number;
  detectedMimeType: string;
  securityState: string;
};
export type PdfExtractionWorkspaceProps = {
  base: string;
  documents: Document[];
  inquiryVersion: number;
  selected: string;
  openRun: (value: string) => void;
};
const ROOT = '/v1/staff/specifications/inquiries/';
export function pdfInquiryFromBase(base: string): string | null {
  if (!base.startsWith(ROOT)) return null;
  const id = base.slice(ROOT.length);
  return uuid(id) && id === id.toLowerCase() ? id : null;
}
export function canRequestPdfExtraction(
  document: Document,
  version: number,
  processAllowed: boolean,
  verifiedList: boolean,
): boolean {
  // This is an affordance, not admission. The server must independently check
  // the exact receipt/current scan qualification and processing permission.
  return (
    processAllowed &&
    verifiedList &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    version <= 999999999 &&
    uuid(document.id) &&
    document.id === document.id.toLowerCase() &&
    document.detectedMimeType === 'application/pdf' &&
    (document.sizeBytes === 967 || document.sizeBytes === 8351) &&
    document.securityState === 'CLEAN'
  );
}
export function pdfPlanFor(run: PdfRun): Check<Plan> {
  return matching(
    plan,
    (p) =>
      pdfRun(run) &&
      !!run.result &&
      p.runId === run.runId &&
      p.isHead &&
      p.rowCount === run.candidateCount &&
      p.groupCount === 0 &&
      p.selectedGroupIds.length === 0 &&
      p.version > 0 &&
      p.unresolvedCount <= run.candidateCount / 2,
  );
}
export const noPdfGroup: Check<Group> = (x): x is Group => {
  void x;
  return false;
};
export const pdfGroupsPage = (p: Page<Group>): boolean =>
  p.data.length === 0 && p.next === null;
export function pdfTargetFor(r: Row): Check<Target> {
  const sku =
    r.candidate.row_kind === 'DATA' ? r.candidate.parsed_fields.sku : null;
  return matching(
    target,
    (t) => !!sku && t.identity.originalPartNumber === sku,
  );
}
type GeneratedPdfRow = components['schemas']['SpecPdfMatchRow'];
export function pdfMatchRowFor(run: PdfRun): Check<Row & GeneratedPdfRow> {
  const validCandidate = pdfCandidateFor(run);
  return (value): value is Row & GeneratedPdfRow =>
    matching(row, (r) => {
      if (!validCandidate(r.candidate)) return false;
      const c = r.candidate;
      if (
        r.ref.ordinal !== c.ordinal ||
        r.ref.coordinate.page !== c.coordinate.page ||
        r.ref.coordinate.row_start !== c.coordinate.row_start ||
        r.ref.coordinate.row_end !== c.coordinate.row_end ||
        r.ref.coordinate.sheet !== null
      )
        return false;
      if (c.row_kind === 'HEADER')
        return (
          r.status === 'NOT_DATA' &&
          r.catalog === null &&
          r.rowConfirmationRef === null &&
          r.confirmedUnitLiteral === null &&
          r.exactSkuCandidateCount === 0 &&
          r.exactSkuCandidates.length === 0 &&
          r.manualDecision === null
        );
      const [sku, quantity, unit] = c.original_cells;
      if (
        !sku ||
        !quantity ||
        !unit ||
        r.status === 'NOT_DATA' ||
        r.skuCellCoordinate !== sku.coordinate ||
        r.quantityCellCoordinate !== quantity.coordinate ||
        r.unitCellCoordinate !== unit.coordinate ||
        r.notesCellCoordinate !== null ||
        r.exactSkuCandidates.length !==
          Math.min(r.exactSkuCandidateCount, 12) ||
        !r.exactSkuCandidates.every(pdfTargetFor(r)) ||
        new Set(r.exactSkuCandidates.map((t) => t.productId)).size !==
          r.exactSkuCandidates.length ||
        (r.confirmedUnitLiteral !== null &&
          r.confirmedUnitLiteral !== unit.value)
      )
        return false;
      return r.status === 'EXACT_CONFIRMED'
        ? r.catalog !== null &&
            r.catalog.identity.originalPartNumber === c.parsed_fields.sku &&
            !!r.rowConfirmationRef
        : r.catalog === null &&
            r.rowConfirmationRef === null &&
            r.confirmedUnitLiteral === null;
    })(value);
}
export function pdfLineFor(run: PdfRun): Check<Line> {
  const width = run.result?.page_count === 2 ? 2 : 4;
  return matching(line, (l) => {
    if (!pdfRun(run) || !run.result || l.originGroupId !== null) return false;
    const o = l.row.ordinal,
      coord = l.row.coordinate;
    if (o < 2 || o > run.candidateCount || o % 2 !== 0) return false;
    const page = Math.floor((o - 1) / width) + 1,
      logical = ((o - 1) % width) + 1;
    return (
      coord.sheet === null &&
      coord.page === page &&
      coord.row_start === logical &&
      coord.row_end === logical
    );
  });
}
export function pdfApprovalLinesFor(run: PdfRun): (p: Page<Line>) => boolean {
  const lineCheck = pdfLineFor(run);
  return (p) =>
    pdfRun(run) &&
    run.result?.page_count === 2 &&
    p.next === null &&
    p.data.length === 2 &&
    [0, 1].every((i) => {
      const l = p.data[i];
      return (
        lineCheck(l) &&
        l.row.ordinal === (i + 1) * 2 &&
        l.resolution !== 'UNRESOLVED' &&
        l.catalog !== null &&
        l.quantityDecimal !== null &&
        /^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/u.test(l.quantityDecimal) &&
        /[1-9]/u.test(l.quantityDecimal) &&
        l.unitLiteral !== null &&
        !!l.unitLiteral.trim() &&
        Array.from(l.unitLiteral).length <= 160 &&
        !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(l.unitLiteral) &&
        !/^[=+@-]/u.test(l.unitLiteral.trimStart()) &&
        l.unresolved.length === 0
      );
    }) &&
    p.data[0]?.row.sourceDigest === p.data[1]?.row.sourceDigest &&
    p.data[0]?.row.candidateDigest !== p.data[1]?.row.candidateDigest;
}
function scopedData<T>(
  check: Check<T>,
): Check<{ data: T; meta: { requestId: string } }> {
  return shape<{ data: T; meta: { requestId: string } }>({
    data: check,
    meta: shape<{ requestId: string }>({
      requestId: matching(uuid, (x) => x === x.toLowerCase()),
    }),
  });
}
function mapResult<T>(value: Result<{ data: T }> | null): Result<T> | null {
  return value?.ok ? { ok: true, data: value.data.data } : value;
}
// The lead will add these optional checks to the reused components on exact
// 10 integration. The default CSV behavior remains byte-for-byte unchanged.
const PdfMatching = Matching as ComponentType<{
  base: string;
  runId: string;
  result: Result<Plan> | null;
  rowCheck: Check<Row>;
  planCheck: Check<Plan>;
  groupCheck: Check<Group>;
  groupsPageCheck: (p: Page<Group>) => boolean;
  targetCheck: (r: Row) => Check<Target>;
}>;
const PdfEngineering = Engineering as ComponentType<{
  base: string;
  runId: string;
  freshPlanId: string | null;
  headCheck: Check<Head>;
  lineCheck: Check<Line>;
  approvalLinesCheck: (p: Page<Line>) => boolean;
}>;
const LIMIT = 20;
type Cursor<T extends string | number | null> = { path: string; stack: T[] };
function useCursor<T extends string | number | null>(path: string, initial: T) {
  const [state, setState] = useState<Cursor<T> | null>(null);
  const stack = state?.path === path ? state.stack : [initial];
  const after = stack.at(-1) ?? initial;
  const next = (cursor: T) => {
    if (cursor !== null && !stack.includes(cursor))
      setState({ path, stack: [...stack, cursor] });
  };
  const prev = () => {
    if (stack.length > 1) setState({ path, stack: stack.slice(0, -1) });
  };
  return { stack, after, next, prev };
}
function PageNav({
  label,
  prefix,
  navId,
  current,
  back,
  forward,
  canForward,
  canBack,
}: {
  label: string;
  prefix: string;
  navId?: string;
  current: number;
  back: () => void;
  forward: () => void;
  canForward: boolean;
  canBack: boolean;
}) {
  const w = useWork();
  return (
    <nav
      aria-label={label}
      data-testid={navId ?? prefix + '-nav'}
      className={css.actions}
    >
      <button
        type="button"
        data-testid={prefix + '-prev'}
        disabled={w.locked || !canBack}
        onClick={back}
      >
        Предыдущая страница
      </button>
      <span>Страница {current}</span>
      <button
        type="button"
        data-testid={prefix + '-next'}
        disabled={w.locked || !canForward}
        onClick={forward}
      >
        Следующая страница
      </button>
    </nav>
  );
}
/** Mounted only on the explicit isolated PDF build flag by the existing
 * inquiry workbench. Selection remains owned by that parent, so mutations
 * remount data panels without losing the selected run or retry mutex. */
export function PdfExtractionWorkspace(props: PdfExtractionWorkspaceProps) {
  const inquiryId = pdfInquiryFromBase(props.base);
  if (!inquiryId)
    return <p role="alert">Контекст PDF-заявки не подтверждён.</p>;
  return (
    <section
      className={css.panel}
      aria-labelledby="pdf-workspace-title"
      data-testid="pdf-workspace"
    >
      <h2 id="pdf-workspace-title">PDF-TEXT-1 · Техническая спецификация</h2>
      <p className={css.muted}>
        Изолированный контур утверждённых тестовых PDF. Оригиналы не выдаются.
        Извлечение не является утверждением технической части.
      </p>
      <PdfExtractionList {...props} inquiryId={inquiryId} />
    </section>
  );
}
function PdfExtractionList({
  base,
  documents,
  inquiryVersion,
  selected,
  openRun,
  inquiryId,
}: PdfExtractionWorkspaceProps & { inquiryId: string }) {
  const w = useWork(),
    path = base + '/pdf-extractions';
  const cursors = useCursor<string | null>(path, null);
  const check = useMemo<Check<PdfRunListEnvelope>>(
    () =>
      (x): x is PdfRunListEnvelope =>
        pdfRunListEnvelope(x, { after: cursors.after, limit: LIMIT }),
    [cursors.after],
  );
  const endpoint =
    path +
    '?limit=' +
    LIMIT +
    (cursors.after ? '&after=' + encodeURIComponent(cursors.after) : '');
  const result = usePdfScopedEnvelope(endpoint, check);
  return (
    <ResultView value={result}>
      {(pg) => (
        <>
          <section className={css.panel}>
            <h3>1. PDF-документы и извлечения</h3>
            <p className={css.muted}>
              Статус проверки файла не равен допуску к обработке. При запросе
              сервер отдельно проверяет квалификацию, актуальность источника и
              полномочия.
            </p>
            <ul className={css.list}>
              {documents
                .filter((d) => d.detectedMimeType === 'application/pdf')
                .map((d) => (
                  <li
                    className={css.item}
                    key={d.id}
                    data-testid={'pdf-document-' + d.id}
                  >
                    <strong>{d.originalFilename}</strong>
                    <p>
                      PDF · {d.sizeBytes} байт · Статус проверки:{' '}
                      {d.securityState}
                    </p>
                    {canRequestPdfExtraction(
                      d,
                      inquiryVersion,
                      w.process,
                      true,
                    ) && (
                      <button
                        type="button"
                        data-testid="pdf-start"
                        disabled={w.locked}
                        onClick={() =>
                          w.post(
                            base +
                              '/documents/' +
                              encodeURIComponent(d.id) +
                              '/pdf-extractions',
                            {},
                            inquiryVersion,
                            matching(pdfRun, (r) => r.documentId === d.id),
                            (r) => openRun(r.runId),
                          )
                        }
                      >
                        Запросить извлечение PDF (допуск проверит сервер)
                      </button>
                    )}
                  </li>
                ))}
            </ul>
            {!documents.some(
              (d) => d.detectedMimeType === 'application/pdf',
            ) && <p>Нет доступных PDF-вложений.</p>}
            <h4>Сохранённые PDF-запуски</h4>
            <ul className={css.list}>
              {pg.data.map((r) => (
                <li key={r.runId}>
                  <button
                    className={css.runButton}
                    type="button"
                    data-testid={'pdf-run-' + r.runId}
                    aria-pressed={selected === r.runId}
                    disabled={w.locked}
                    onClick={() => openRun(r.runId)}
                  >
                    <strong>
                      {documents.find((d) => d.id === r.documentId)
                        ?.originalFilename ?? 'Документ ' + r.documentId}
                    </strong>{' '}
                    · {runLabel(r.state)} · {dt(r.createdAt)}
                    <small>Открыть PDF-запуск {r.runId}</small>
                  </button>
                </li>
              ))}
            </ul>
            {!pg.data.length && <p>На этой странице PDF-запусков нет.</p>}
            {(pg.meta.nextCursor !== null || cursors.stack.length > 1) && (
              <PageNav
                label="Страницы PDF-запусков"
                prefix="pdf-run-page"
                current={cursors.stack.length}
                canBack={cursors.stack.length > 1}
                back={cursors.prev}
                canForward={
                  pg.meta.nextCursor !== null &&
                  !cursors.stack.includes(pg.meta.nextCursor)
                }
                forward={() => {
                  if (pg.meta.nextCursor !== null)
                    cursors.next(pg.meta.nextCursor);
                }}
              />
            )}
          </section>
          {selected !== '' &&
            (uuid(selected) && selected === selected.toLowerCase() ? (
              <PdfRunDetail
                key={selected}
                base={path + '/' + encodeURIComponent(selected)}
                runId={selected}
                inquiryId={inquiryId}
                inquiryVersion={inquiryVersion}
              />
            ) : (
              <p role="alert">Идентификатор PDF-запуска не подтверждён.</p>
            ))}
        </>
      )}
    </ResultView>
  );
}
function PdfRunDetail({
  base,
  runId,
  inquiryId,
  inquiryVersion,
}: {
  base: string;
  runId: string;
  inquiryId: string;
  inquiryVersion: number;
}) {
  const w = useWork();
  const check = useMemo<Check<PdfRunEnvelope>>(
    () =>
      (x): x is PdfRunEnvelope =>
        pdfRunEnvelope(x, { runId }),
    [runId],
  );
  const result = usePdfScopedEnvelope(base, check);
  return (
    <ResultView value={result}>
      {({ data: r }) => (
        <>
          <section
            className={css.panel}
            data-testid="pdf-run-detail"
            data-run-id={r.runId}
          >
            <h3>2. Источник PDF и исходные строки</h3>
            <p>
              <strong>{runLabel(r.state)}</strong> · Строк: {r.candidateCount} ·
              Создан: {dt(r.createdAt)}
            </p>
            <dl className={css.facts}>
              <div>
                <dt>Профиль</dt>
                <dd>{r.profile}</dd>
              </div>
              <div>
                <dt>Хэш допуска сканирования</dt>
                <dd data-testid="pdf-scan-receipt">{r.scanReceiptSha256}</dd>
              </div>
              <div>
                <dt>Хэш манифеста физических потоков</dt>
                <dd data-testid="pdf-manifest">{r.manifestSha256}</dd>
              </div>
              {r.result && (
                <>
                  <div>
                    <dt>Исходный PDF</dt>
                    <dd>
                      {r.result.original.size_bytes} байт · SHA-256:{' '}
                      {r.result.original.sha256}
                    </dd>
                  </div>
                  <div>
                    <dt>Количество страниц</dt>
                    <dd data-testid="pdf-page-count">{r.result.page_count}</dd>
                  </div>
                  <div>
                    <dt>Парсер</dt>
                    <dd>{r.result.parser_version}</dd>
                  </div>
                </>
              )}
            </dl>
            {w.process && r.state === 'IN_PROGRESS' && (
              <button
                type="button"
                data-testid="pdf-cancel"
                disabled={w.locked}
                onClick={() =>
                  w.post(
                    base + '/cancel',
                    {},
                    undefined,
                    matching(
                      pdfRun,
                      (receipt) =>
                        receipt.runId === r.runId &&
                        receipt.documentId === r.documentId &&
                        receipt.scanReceiptSha256 === r.scanReceiptSha256 &&
                        receipt.manifestSha256 === r.manifestSha256 &&
                        (receipt.state === 'REVOKED' ||
                          receipt.state === 'CANCELLED'),
                    ),
                  )
                }
              >
                Отменить обработку PDF
              </button>
            )}
            {r.result && (
              <>
                <p className={css.muted}>
                  Нумерация логических строк следует физическому порядку потоков
                  PDF, а не визуальным таблицам. Исходные пробелы, повторные
                  заголовки и значения сохранены.
                </p>
                <Warnings items={r.result.warnings} />
                {r.result.warnings.includes(PDF_OVERLAP_WARNING) && (
                  <p className={css.warn} data-testid="pdf-overlap-warning">
                    PDF_OVERLAPPING_STREAMS: физические потоки накладываются
                    друг на друга. Визуальная таблица не подтверждена;
                    утверждение и техническая передача заблокированы.
                  </p>
                )}
                <PdfSourceRows base={base} run={r} />
              </>
            )}
          </section>
          {r.result && (
            <PdfRunReview
              base={base}
              run={r}
              inquiryId={inquiryId}
              inquiryVersion={inquiryVersion}
            />
          )}
        </>
      )}
    </ResultView>
  );
}
function PdfSourceRows({ base, run }: { base: string; run: PdfRun }) {
  const path = base + '/candidates',
    cursors = useCursor<number>(path, 0);
  const check = useMemo<Check<PdfCandidateListEnvelope>>(
    () =>
      (x): x is PdfCandidateListEnvelope =>
        pdfCandidateListEnvelope(x, run, {
          after: cursors.after,
          limit: LIMIT,
        }),
    [run, cursors.after],
  );
  const result = usePdfScopedEnvelope(
    path + '?limit=' + LIMIT + '&after=' + cursors.after,
    check,
  );
  return (
    <ResultView value={result}>
      {(pg) => (
        <>
          <div className={css.rows}>
            {pg.data.map((c) => (
              <PdfRawRow key={c.ordinal} item={c} />
            ))}
          </div>
          {!pg.data.length && <p>Исходных строк нет.</p>}
          {(pg.meta.nextCursor !== null || cursors.stack.length > 1) && (
            <PageNav
              label="Страницы исходных строк PDF"
              prefix="pdf-source"
              navId="pdf-source-page-nav"
              current={cursors.stack.length}
              canBack={cursors.stack.length > 1}
              back={cursors.prev}
              canForward={
                pg.meta.nextCursor !== null &&
                !cursors.stack.includes(pg.meta.nextCursor)
              }
              forward={() => {
                if (pg.meta.nextCursor !== null)
                  cursors.next(pg.meta.nextCursor);
              }}
            />
          )}
        </>
      )}
    </ResultView>
  );
}
function PdfRawRow({ item: c }: { item: PdfCandidate }) {
  return (
    <article className={css.item} data-testid={'pdf-source-' + c.ordinal}>
      <h5>
        Строка спецификации {c.ordinal} ·{' '}
        {c.row_kind === 'HEADER' ? 'Повторяемый заголовок' : 'Исходная позиция'}
      </h5>
      <p>
        Страница {c.coordinate.page} · логическая строка{' '}
        {c.coordinate.row_start} · {c.mapping_confidence}
      </p>
      <p>
        Артикул: {c.parsed_fields.sku ?? '—'} · Количество:{' '}
        {c.parsed_fields.quantity_decimal ?? '—'} · Единица:{' '}
        {c.parsed_fields.unit ?? '—'}
      </p>
      <details>
        <summary>Исходный текст и ячейки</summary>
        <p className={css.literal}>{c.original_text}</p>
        <dl className={css.facts}>
          {c.original_cells.map((cell) => (
            <div key={cell.coordinate}>
              <dt>
                {cell.coordinate} · столбец {cell.column} · {cell.kind}
              </dt>
              <dd className={css.literal}>«{cell.value}»</dd>
            </div>
          ))}
        </dl>
      </details>
    </article>
  );
}
function PdfRunReview({
  base,
  run,
  inquiryId,
  inquiryVersion,
}: {
  base: string;
  run: PdfRun;
  inquiryId: string;
  inquiryVersion: number;
}) {
  const w = useWork(),
    overlap = run.result?.page_count === 16,
    engBase = base + '/engineering';
  const planCheck = useMemo(() => pdfPlanFor(run), [run]);
  const planEnvelopeCheck = useMemo(() => scopedData(planCheck), [planCheck]);
  const headCheck = useMemo(
    () => matching(head, (h) => pdfReviewHeadAllowed(run, h)),
    [run],
  );
  const envelopeCheck = useMemo(() => scopedData(headCheck), [headCheck]);
  const rowCheck = useMemo(() => pdfMatchRowFor(run), [run]);
  const match = mapResult(
    usePdfScopedEnvelope(base + '/match-plans/current', planEnvelopeCheck),
  );
  const current = usePdfScopedEnvelope(engBase + '/current', envelopeCheck);
  const freshPlanId =
    match?.ok && match.data.isHead && !match.data.needsRefresh
      ? match.data.planId
      : null;
  // Even independently re-fetched engineering heads must satisfy headCheck.
  // The provider independently removes all PDF 16p approval controls.
  return (
    <WorkProvider value={{ ...w, approve: w.approve && !overlap }}>
      <PdfMatching
        base={base}
        runId={run.runId}
        result={match}
        rowCheck={rowCheck}
        planCheck={planCheck}
        groupCheck={noPdfGroup}
        groupsPageCheck={pdfGroupsPage}
        targetCheck={pdfTargetFor}
      />
      <div
        data-testid="pdf-engineering-gate"
        data-run-id={run.runId}
        data-state={
          current === null ? 'loading' : current.ok ? 'ready' : 'unavailable'
        }
      >
        <ResultView value={current}>
          {({ data: h }) => (
            <PdfReviewPanels
              base={engBase}
              run={run}
              h={h}
              freshPlanId={freshPlanId}
              headCheck={headCheck}
              inquiryId={inquiryId}
              inquiryVersion={inquiryVersion}
            />
          )}
        </ResultView>{' '}
      </div>
    </WorkProvider>
  );
}
function PdfReviewPanels({
  base,
  run,
  h,
  freshPlanId,
  headCheck,
  inquiryId,
  inquiryVersion,
}: {
  base: string;
  run: PdfRun;
  h: Head;
  freshPlanId: string | null;
  headCheck: Check<Head>;
  inquiryId: string;
  inquiryVersion: number;
}) {
  const w = useWork();
  const lineCheck = useMemo(() => pdfLineFor(run), [run]);
  const approvalLinesCheck = useMemo(() => pdfApprovalLinesFor(run), [run]);
  const scope = useMemo<PdfHandoffScope>(
    () => ({
      inquiryId,
      inquiryVersion,
      run,
      head: h,
      freshPlanId,
      actorId: w.actorId,
    }),
    [inquiryId, inquiryVersion, run, h, freshPlanId, w.actorId],
  );
  return (
    <>
      <PdfEngineering
        base={base}
        runId={run.runId}
        freshPlanId={freshPlanId}
        headCheck={headCheck}
        lineCheck={lineCheck}
        approvalLinesCheck={approvalLinesCheck}
      />
      <PdfHandoffPanel base={base} scope={scope} />
    </>
  );
}
