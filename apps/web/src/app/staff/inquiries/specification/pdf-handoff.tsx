'use client';
import { useEffect, useMemo, useState } from 'react';
import { type Check } from './contract';
import {
  pdfHandoffCommand,
  pdfHandoffEnvelopeFor,
  pdfHandoffFor,
  type PdfHandoffScope,
  type PdfHandoff,
} from './pdf-handoff-contract';
import { SpecError, type SpecTransport } from './transport';
import { useWork, ResultView, isMissing, dt, type Result } from './ui';
import css from './workbench.module.css';

// Shared implementation belongs to the lead's 10 integration. Never fall
// back to the older projected/normalized response for a PDF read.
type ScopedReader = {
  getScopedEnvelope<T>(
    path: string,
    check: Check<T>,
    signal: AbortSignal,
  ): Promise<T>;
};
export async function readPdfScopedEnvelope<T>(
  client: SpecTransport,
  path: string,
  check: Check<T>,
  signal: AbortSignal,
): Promise<T> {
  const reader = client as SpecTransport & Partial<ScopedReader>;
  signal.throwIfAborted();
  if (typeof reader.getScopedEnvelope !== 'function')
    throw new SpecError(0, 'UNVERIFIED_RESPONSE');
  const result = await reader.getScopedEnvelope(path, check, signal);
  signal.throwIfAborted();
  // A second local closed validation costs little and refuses an unexpected
  // projection from a future shared transport implementation.
  if (!check(result)) throw new SpecError(0, 'UNVERIFIED_RESPONSE');
  return result;
}
export function usePdfScopedEnvelope<T>(
  path: string | null,
  check: Check<T>,
): Result<T> | null {
  const { client } = useWork();
  const [entry, setEntry] = useState<{
    client: SpecTransport;
    path: string;
    check: Check<T>;
    result: Result<T>;
  } | null>(null);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    void readPdfScopedEnvelope(client, path, check, abort.signal).then(
      (data) => {
        if (!abort.signal.aborted)
          setEntry({ client, path, check, result: { ok: true, data } });
      },
      (error) => {
        if (!abort.signal.aborted)
          setEntry({ client, path, check, result: { ok: false, error } });
      },
    );
    return () => abort.abort();
  }, [client, path, check]);
  return path !== null &&
    entry?.client === client &&
    entry.path === path &&
    entry.check === check
    ? entry.result
    : null;
}

export function PdfHandoffPanel({
  base,
  scope,
}: {
  base: string;
  scope: PdfHandoffScope;
}) {
  const w = useWork();
  const command = pdfHandoffCommand(scope);
  const allowed = w.approve && !!command;
  const check = useMemo(() => pdfHandoffEnvelopeFor(scope), [scope]);
  const result = usePdfScopedEnvelope(
    allowed ? base + '/handoff' : null,
    check,
  );
  const [confirmed, confirm] = useState<string | null>(null);
  const confirmation = command
    ? [
        scope.actorId,
        scope.inquiryId,
        scope.inquiryVersion,
        scope.run.runId,
        scope.run.scanReceiptSha256,
        scope.run.manifestSha256,
        command.body.revisionId,
        command.body.revisionDigest,
        command.body.planId,
        command.body.eventHeadDigest,
        command.version,
      ].join(':')
    : null;
  const missing = allowed && isMissing(result);
  return (
    <section
      className={css.panel}
      aria-labelledby="pdf-handoff-title"
      data-testid="pdf-handoff"
    >
      <h3 id="pdf-handoff-title">5. Техническая передача PDF</h3>
      <p className={css.muted}>
        Фиксация только текущей утверждённой редакции одного запуска. Она не
        устанавливает полноту всей заявки и не разрешает формирование КП.
      </p>
      {!allowed && (
        <p
          data-testid="pdf-handoff-unavailable"
          className={scope.run.result?.page_count === 16 ? css.warn : css.muted}
        >
          {scope.run.result?.page_count === 16
            ? 'Передача заблокирована: перекрывающиеся физические потоки PDF.'
            : scope.head.needsRefresh
              ? 'Редакция или исходный план устарели. Сверьте данные с сервером.'
              : 'Требуется актуальное ручное утверждение ответственным инженером без нерешённых позиций, предупреждений и блокирующих обсуждений.'}
        </p>
      )}
      {allowed &&
        (missing ? (
          <p className={css.muted}>
            Текущая техническая передача не подтверждена сервером. Допуск будет
            проверен повторно при явном запросе.
          </p>
        ) : (
          <ResultView value={result}>
            {(r) => <Receipt item={r.data} />}
          </ResultView>
        ))}
      {missing && command && confirmation !== null && (
        <fieldset className={css.form} disabled={w.locked}>
          <legend>Ручная фиксация технической передачи</legend>
          <p className={css.meta}>
            Редакция №{scope.head.revisionNumber} · SHA-256:{' '}
            {command.body.revisionDigest} · Событие №{command.version}
          </p>
          <label className={css.check}>
            <input
              type="checkbox"
              data-testid="pdf-handoff-confirm"
              checked={confirmed === confirmation}
              onChange={(e) => confirm(e.target.checked ? confirmation : null)}
            />
            Подтверждаю передачу именно этой утверждённой технической редакции
            одного PDF-запуска.
          </label>
          <button
            type="button"
            data-testid="pdf-handoff-issue"
            disabled={confirmed !== confirmation}
            onClick={() => {
              if (
                w.locked ||
                !allowed ||
                !missing ||
                confirmed !== confirmation
              )
                return;
              // Uses the single shared OCC, CSRF, UUID retry key and command mutex.
              w.post(
                base + '/handoff',
                command.body,
                command.version,
                pdfHandoffFor(scope),
              );
            }}
          >
            Зафиксировать техническую передачу
          </button>
        </fieldset>
      )}
    </section>
  );
}
function Receipt({ item: r }: { item: PdfHandoff }) {
  return (
    <article
      className={css.item}
      data-testid="pdf-handoff-receipt"
      data-handoff-id={r.handoffId}
      data-handoff-digest={r.handoffDigest}
    >
      <h4>Техническая передача подтверждена сервером</h4>
      <p className={css.receipt}>
        Только один запуск · Полнота всей заявки не установлена · КП недоступно
      </p>
      <dl className={css.facts}>
        <div>
          <dt>Расписка</dt>
          <dd>
            {r.handoffId} · {dt(r.issuedAt)}
          </dd>
        </div>
        <div>
          <dt>SHA-256 передачи</dt>
          <dd>{r.handoffDigest}</dd>
        </div>
        <div>
          <dt>Утверждённая редакция №{r.revisionNumber}</dt>
          <dd>
            {r.revisionId} · {r.revisionDigest}
          </dd>
        </div>
        <div>
          <dt>Точное событие №{r.eventSequence}</dt>
          <dd>{r.eventHeadDigest}</dd>
        </div>
        <div>
          <dt>Событие утверждения</dt>
          <dd>{r.approvalEventDigest}</dd>
        </div>
        <div>
          <dt>План и каталог</dt>
          <dd>
            {r.planId} · {r.planDigest} · {r.catalogDigest}
          </dd>
        </div>
        <div>
          <dt>Неизменяемый источник PDF</dt>
          <dd>
            {r.source.sizeBytes} байт · SHA-256: {r.source.sha256}
          </dd>
        </div>
        <div>
          <dt>Хэш допуска сканирования</dt>
          <dd>{r.source.scanReceiptSha256}</dd>
        </div>
        <div>
          <dt>Манифест физических потоков</dt>
          <dd>{r.source.manifestSha256}</dd>
        </div>
        <div>
          <dt>Хэш извлечения</dt>
          <dd>{r.source.extractionDigest}</dd>
        </div>
        <div>
          <dt>Хэш происхождения всех исходных строк</dt>
          <dd>{r.source.rowOriginDigest}</dd>
        </div>
      </dl>
      <h4>Переданные технические строки</h4>
      <ul className={css.list}>
        {r.lines.map((l) => (
          <li
            className={css.item}
            key={l.ordinal}
            data-testid={'pdf-handoff-line-' + l.ordinal}
          >
            <h5>
              Строка {l.ordinal} · {l.quantityDecimal}{' '}
              <span className={css.literal}>«{l.unitLiteral}»</span>
            </h5>
            <p className={css.meta}>
              Товар {l.productId} · опубликованная редакция{' '}
              {l.productRevisionId}
            </p>
            <p>
              Страница {l.origin.page} · логическая строка {l.origin.rowStart} ·
              физический поток {l.origin.streamOrdinal} · объект{' '}
              {l.origin.objectId}
            </p>
            <details>
              <summary>Точная привязка источника</summary>
              <dl className={css.facts}>
                <div>
                  <dt>Исходные байты</dt>
                  <dd>
                    Смещение {l.origin.rawOffset} · {l.origin.rawSize} байт ·
                    SHA-256: {l.origin.rawSha256}
                  </dd>
                </div>
                <div>
                  <dt>Декодированный поток</dt>
                  <dd>
                    {l.origin.decodedSize} байт · SHA-256:{' '}
                    {l.origin.decodedSha256}
                  </dd>
                </div>
                <div>
                  <dt>Хэш ссылки на строку</dt>
                  <dd>{l.rowRefDigest}</dd>
                </div>
                <div>
                  <dt>Хэш кандидата</dt>
                  <dd>{l.candidateDigest}</dd>
                </div>
              </dl>
            </details>
          </li>
        ))}
      </ul>
    </article>
  );
}
