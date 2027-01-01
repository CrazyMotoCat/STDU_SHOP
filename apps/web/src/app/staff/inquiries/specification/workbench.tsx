'use client';
import { useCallback, useMemo, useState } from 'react';
import { run, candidate, plan, matching, type Run } from './contract';
import {
  WorkProvider,
  useWork,
  useCommands,
  useOne,
  usePage,
  ResultView,
  RawRow,
  Warnings,
  dt,
  runLabel,
} from './ui';
import { SpecTransport } from './transport';
import { Matching } from './matching';
import { Engineering } from './engineering';
import { PdfExtractionWorkspace } from './pdf-workbench';
import shared from '../workspace.module.css';
import css from './workbench.module.css';

const PDF_PROFILE_ENABLED =
  process.env.NEXT_PUBLIC_M46_SPECIFICATIONS === 'v1' &&
  process.env.NEXT_PUBLIC_M46_PDF_POSITIVE === 'sealed-synthetic-v1';

type Document = {
  id: string;
  originalFilename: string;
  sizeBytes: number;
  detectedMimeType: string;
  securityState: string;
};
export type WorkbenchProps = {
  inquiryId: string;
  inquiryVersion: number;
  actorId: string;
  documents: Document[];
  process: boolean;
  review: boolean;
  approve: boolean;
  apiUrl: (path: string) => URL;
  token: () => string;
  endSession: (expiredToken: string) => void;
  reloadInquiry: () => Promise<void>;
};
export default function SpecificationWorkbench({
  inquiryId,
  inquiryVersion,
  actorId,
  documents,
  process,
  review,
  approve,
  apiUrl,
  token,
  endSession,
  reloadInquiry,
}: WorkbenchProps) {
  const [generation, setGeneration] = useState(0);
  const [selected, openRun] = useState('');
  const [pdfSelected, openPdfRun] = useState('');
  const pdfEnabled = PDF_PROFILE_ENABLED;
  const [format, setFormat] = useState<'csv' | 'pdf'>(
    pdfEnabled ? 'pdf' : 'csv',
  );
  const client = useMemo(
    () => new SpecTransport({ url: apiUrl, actorId, token, endSession }),
    [apiUrl, actorId, token, endSession],
  );
  const update = useCallback(() => setGeneration((v) => v + 1), []);
  const command = useCommands(client, update);
  const base =
    '/v1/staff/specifications/inquiries/' + encodeURIComponent(inquiryId);
  return (
    <section
      className={shared.card + ' ' + css.root}
      aria-labelledby="spec-workspace-title"
      data-testid="spec-workbench"
    >
      <header className={css.top}>
        <div>
          <p className={shared.eyebrow}>Работа со спецификацией</p>
          <h2 id="spec-workspace-title">Спецификация и инженерная проверка</h2>
        </div>
        <button
          type="button"
          disabled={command.busy}
          onClick={() => {
            command.reload();
            void reloadInquiry();
          }}
        >
          Сверить с сервером
        </button>
      </header>
      <p className={css.muted}>
        Исходные строки остаются неизменными. Решения по номенклатуре и
        утверждение технической редакции принимает инженер.
      </p>
      {command.feedback}
      <WorkProvider
        value={{
          client,
          actorId,
          post: command.post,
          locked: command.locked,
          process,
          review,
          approve,
        }}
      >
        {pdfEnabled && (
          <nav aria-label="Формат спецификации" className={css.actions}>
            <button
              type="button"
              aria-pressed={format === 'pdf'}
              disabled={command.busy}
              onClick={() => setFormat('pdf')}
            >
              PDF
            </button>
            <button
              type="button"
              aria-pressed={format === 'csv'}
              disabled={command.busy}
              onClick={() => setFormat('csv')}
            >
              CSV
            </button>
          </nav>
        )}
        {pdfEnabled && format === 'pdf' ? (
          <PdfExtractionWorkspace
            key={'pdf-' + generation}
            base={base}
            documents={documents}
            inquiryVersion={inquiryVersion}
            selected={pdfSelected}
            openRun={openPdfRun}
          />
        ) : (
          <ExtractionList
            key={generation}
            base={base}
            documents={documents}
            inquiryVersion={inquiryVersion}
            selected={selected}
            openRun={openRun}
          />
        )}
      </WorkProvider>
    </section>
  );
}
function ExtractionList({
  base,
  documents,
  inquiryVersion,
  selected,
  openRun,
}: {
  base: string;
  documents: Document[];
  inquiryVersion: number;
  selected: string;
  openRun: (id: string) => void;
}) {
  const w = useWork();
  const runs = usePage(base + '/extractions', run, 'after');
  return (
    <ResultView value={runs.result}>
      {(page) => (
        <>
          <section className={css.panel}>
            <h3>1. Документы и извлечения</h3>
            <p className={css.muted}>
              Сканирование и допуск к обработке проверяются отдельно. Оригиналы
              здесь не выдаются.
            </p>
            <ul className={css.list}>
              {documents.map((d) => (
                <li
                  className={css.item}
                  key={d.id}
                  data-testid={'spec-document-' + d.id}
                >
                  <strong>{d.originalFilename}</strong>
                  <p>
                    {d.detectedMimeType} · {d.sizeBytes} байт · Статус проверки:{' '}
                    {d.securityState}
                  </p>
                  {w.process &&
                    d.securityState === 'CLEAN' &&
                    d.detectedMimeType === 'text/csv' && (
                      <button
                        type="button"
                        data-testid="spec-start"
                        disabled={w.locked}
                        onClick={() =>
                          w.post(
                            base +
                              '/documents/' +
                              encodeURIComponent(d.id) +
                              '/extractions',
                            {},
                            inquiryVersion,
                            matching(
                              run,
                              (receipt) => receipt.documentId === d.id,
                            ),
                            (r) => openRun(r.runId),
                          )
                        }
                      >
                        Запросить извлечение
                      </button>
                    )}
                </li>
              ))}
            </ul>
            {!documents.length && <p>Нет доступных вложений.</p>}
            <h4>Сохранённые запуски</h4>
            <ul className={css.list}>
              {page.data.map((r) => (
                <li key={r.runId}>
                  <button
                    className={css.runButton}
                    type="button"
                    data-testid={'spec-run-' + r.runId}
                    aria-pressed={r.runId === selected}
                    disabled={w.locked}
                    onClick={() => openRun(r.runId)}
                  >
                    <strong>
                      {documents.find((d) => d.id === r.documentId)
                        ?.originalFilename ?? 'Документ ' + r.documentId}
                    </strong>{' '}
                    · {runLabel(r.state)} · {dt(r.createdAt)}
                    <small>Открыть запуск {r.runId}</small>
                  </button>
                </li>
              ))}
            </ul>
            {!page.data.length && <p>На этой странице запусков нет.</p>}
            {runs.nav}
          </section>
          {selected && (
            <RunDetail
              key={selected}
              base={base + '/extractions/' + encodeURIComponent(selected)}
              runId={selected}
            />
          )}
        </>
      )}
    </ResultView>
  );
}
function RunDetail({ base, runId }: { base: string; runId: string }) {
  const w = useWork();
  const result = useOne(base, run);
  return (
    <ResultView value={result}>
      {(r) =>
        r.runId !== runId ? (
          <p role="alert">Запуск не подтверждён сервером.</p>
        ) : (
          <>
            <section className={css.panel} data-testid="spec-run-detail">
              <h3>2. Источник и исходные строки</h3>
              <p>
                <strong>{runLabel(r.state)}</strong> · Строк: {r.candidateCount}{' '}
                · Создан: {dt(r.createdAt)}
              </p>
              {r.result && (
                <>
                  <p className={css.meta}>
                    Оригинал: {r.result.original.format},{' '}
                    {r.result.original.size_bytes} байт · SHA-256:{' '}
                    {r.result.original.sha256} · Парсер:{' '}
                    {r.result.parser_version}
                  </p>
                  <Warnings items={r.result.warnings} />
                </>
              )}
              {w.process && r.state === 'IN_PROGRESS' && (
                <button
                  type="button"
                  disabled={w.locked}
                  onClick={() =>
                    w.post(
                      base + '/cancel',
                      {},
                      undefined,
                      matching(
                        run,
                        (receipt) =>
                          receipt.runId === runId &&
                          receipt.documentId === r.documentId,
                      ),
                    )
                  }
                >
                  Отменить обработку
                </button>
              )}
              {r.result && <SourceRows base={base} />}
            </section>
            {r.result && <RunReview base={base} run={r} />}
          </>
        )
      }
    </ResultView>
  );
}
function SourceRows({ base }: { base: string }) {
  const { result, nav } = usePage(
    base + '/candidates',
    candidate,
    'afterOrdinal',
  );
  return (
    <ResultView value={result}>
      {(p) => (
        <>
          <div className={css.rows}>
            {p.data.map((c) => (
              <RawRow key={c.ordinal} item={c} />
            ))}
          </div>
          {!p.data.length && <p>Исходных строк нет.</p>}
          {nav}
        </>
      )}
    </ResultView>
  );
}
function RunReview({ base, run }: { base: string; run: Run }) {
  const match = useOne(base + '/match-plans/current', plan);
  const freshPlanId =
    match?.ok &&
    match.data.runId === run.runId &&
    match.data.isHead &&
    !match.data.needsRefresh
      ? match.data.planId
      : null;
  return (
    <>
      <Matching base={base} runId={run.runId} result={match} />
      <Engineering
        base={base + '/engineering'}
        runId={run.runId}
        freshPlanId={freshPlanId}
      />
    </>
  );
}
