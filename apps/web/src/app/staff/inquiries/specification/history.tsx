'use client';
import { useState } from 'react';
import {
  action,
  diff,
  head,
  line,
  stateNames,
  type Head,
} from './engineering-contract';
import { ResultView, useOne, usePage, dt } from './ui';
import { LineSummary } from './technical';
import css from './workbench.module.css';
const events: Record<string, string> = {
  CREATE: 'Создан черновик',
  REVISE: 'Создана следующая редакция',
  SUBMIT: 'Передано на проверку',
  RETURN: 'Возвращено инженеру',
  APPROVE: 'Утверждено вручную',
  ADD_DISCUSSION: 'Добавлено обсуждение',
  RESPOND: 'Добавлен ответ',
  RESOLVE_DISCUSSION: 'Обсуждение закрыто',
};
export function History({ base }: { base: string }) {
  const versions = usePage(base + '/revisions', head, 'afterNumber');
  const history = usePage(base + '/events', action, 'afterSeq');
  const [opened, open] = useState('');
  const [from, setFrom] = useState<Head | null>(null),
    [to, setTo] = useState<Head | null>(null);
  const [pair, compare] = useState<{ from: string; to: string } | null>(null);
  const comparisons = usePage(
    pair
      ? base +
          '/compare?fromRevisionId=' +
          encodeURIComponent(pair.from) +
          '&toRevisionId=' +
          encodeURIComponent(pair.to)
      : null,
    diff,
    'afterOrdinal',
  );
  return (
    <section
      className={css.history}
      aria-label="История и сравнение"
      data-testid="eng-history"
    >
      <h4>Редакции и сравнение</h4>
      <ResultView value={versions.result}>
        {(pg) => {
          const choices = Array.from(
            new Map(
              [...pg.data, ...(from ? [from] : []), ...(to ? [to] : [])]
                .filter((v) => v.revisionId)
                .map((v) => [v.revisionId, v]),
            ).values(),
          ).sort((a, b) => (a.revisionNumber ?? 0) - (b.revisionNumber ?? 0));
          const choose = (value: string) =>
            choices.find((v) => v.revisionId === value) ?? null;
          return (
            <>
              <ul className={css.list}>
                {pg.data.map((r) => (
                  <li className={css.item} key={r.revisionId}>
                    <button
                      type="button"
                      data-testid={'eng-revision-' + r.revisionId}
                      onClick={() => open(r.revisionId ?? '')}
                    >
                      Открыть редакцию №{r.revisionNumber}
                    </button>
                    <p>
                      {stateNames[r.status]} ·{' '}
                      {r.authoredAt && dt(r.authoredAt)} · {r.reason}
                    </p>
                  </li>
                ))}
              </ul>
              {versions.nav}
              {opened && <Historical key={opened} base={base} id={opened} />}
              <div className={css.form}>
                <div className={css.fields}>
                  <label>
                    Исходная редакция
                    <select
                      data-testid="eng-compare-from"
                      value={from?.revisionId ?? ''}
                      onChange={(e) => {
                        setFrom(choose(e.target.value));
                        compare(null);
                      }}
                    >
                      <option value="">Выберите редакцию</option>
                      {choices.map((v) => (
                        <option key={v.revisionId} value={v.revisionId ?? ''}>
                          №{v.revisionNumber} · {stateNames[v.status]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Сравнить с редакцией
                    <select
                      data-testid="eng-compare-to"
                      value={to?.revisionId ?? ''}
                      onChange={(e) => {
                        setTo(choose(e.target.value));
                        compare(null);
                      }}
                    >
                      <option value="">Выберите редакцию</option>
                      {choices.map((v) => (
                        <option key={v.revisionId} value={v.revisionId ?? ''}>
                          №{v.revisionNumber} · {stateNames[v.status]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  type="button"
                  data-testid="eng-compare"
                  disabled={
                    !from?.revisionId ||
                    !to?.revisionId ||
                    from.revisionId === to.revisionId
                  }
                  onClick={() => {
                    if (from?.revisionId && to?.revisionId)
                      compare({ from: from.revisionId, to: to.revisionId });
                  }}
                >
                  Сравнить неизменяемые редакции
                </button>
              </div>
            </>
          );
        }}
      </ResultView>
      {pair && (
        <ResultView value={comparisons.result}>
          {(pg) => (
            <>
              {!pg.data.length && <p>Технические строки не изменились.</p>}
              {pg.data.map((c) => (
                <article
                  key={c.ordinal}
                  className={css.item}
                  data-testid={'eng-diff-' + c.ordinal}
                >
                  <h5>
                    Строка {c.ordinal} · изменено полей:{' '}
                    {c.changedFields.length}
                  </h5>
                  <div className={css.fields}>
                    <div>
                      <strong>Было · №{from?.revisionNumber}</strong>
                      <LineSummary item={c.before} />
                    </div>
                    <div>
                      <strong>Стало · №{to?.revisionNumber}</strong>
                      <LineSummary item={c.after} />
                    </div>
                  </div>
                  <details>
                    <summary>Точные изменённые поля</summary>
                    <dl className={css.facts}>
                      {c.changedFields.map((k) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd className={css.literal}>
                            Было:{' '}
                            {JSON.stringify(
                              c.before[k as keyof typeof c.before],
                            )}
                            <br />
                            Стало:{' '}
                            {JSON.stringify(c.after[k as keyof typeof c.after])}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </article>
              ))}
              {comparisons.nav}
            </>
          )}
        </ResultView>
      )}
      <h4>Журнал действий</h4>
      <ResultView value={history.result}>
        {(pg) => (
          <>
            <ol className={css.list}>
              {pg.data.map((e) => (
                <li key={e.sequence} className={css.item}>
                  <strong>
                    #{e.sequence} · {events[e.action] ?? e.action}
                  </strong>
                  <p>{e.reason}</p>
                  <small className={css.meta}>
                    {dt(e.at)} · {e.actorId} · SHA-256: {e.revisionDigest}
                  </small>
                </li>
              ))}
            </ol>
            {history.nav}
          </>
        )}
      </ResultView>
    </section>
  );
}
function Historical({ base, id }: { base: string; id: string }) {
  const path = base + '/revisions/' + encodeURIComponent(id);
  const header = useOne(path, head),
    lines = usePage(path + '/lines', line, 'afterOrdinal');
  return (
    <div className={css.item} data-testid="eng-historical">
      <ResultView value={header}>
        {(h) =>
          h.revisionId === id ? (
            <>
              <h5>Снимок редакции №{h.revisionNumber} · только чтение</h5>
              <p>
                {stateNames[h.status]} · {h.reason} · {h.authoredBy} ·{' '}
                {h.authoredAt && dt(h.authoredAt)}
              </p>
              <p className={css.meta}>
                SHA-256: {h.revisionDigest} · План: {h.planId}
              </p>
              {h.approval && (
                <p className={css.receipt}>
                  Утверждение этой редакции: {h.approval.actorId} ·{' '}
                  {dt(h.approval.at)} · {h.approval.revisionDigest}
                </p>
              )}
              <ResultView value={lines.result}>
                {(pg) => (
                  <>
                    {pg.data.map((l) => (
                      <div key={l.row.ordinal} className={css.reply}>
                        <strong>Строка {l.row.ordinal}</strong>
                        <LineSummary item={l} />
                      </div>
                    ))}
                    {lines.nav}
                  </>
                )}
              </ResultView>
            </>
          ) : (
            <p role="alert">Снимок не соответствует выбранной редакции.</p>
          )
        }
      </ResultView>
    </div>
  );
}
