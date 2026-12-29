'use client';
import { useState } from 'react';
import {
  engineeringReceipt,
  discussion,
  kinds,
  type Head,
  type Discussion,
  type Line,
  type Command,
} from './engineering-contract';
import { usePage, useWork, ResultView, dt, location } from './ui';
import css from './workbench.module.css';
const labels: Record<Discussion['kind'], string> = {
  QUESTION: 'Вопрос',
  REMARK: 'Замечание',
  COMMENT: 'Комментарий',
  CHECK_ITEM: 'Пункт проверки',
};
export function Discussions({
  base,
  h,
  review,
  lines,
}: {
  base: string;
  h: Head;
  review: boolean;
  lines: Line[];
}) {
  const w = useWork();
  const list = usePage(base + '/discussions', discussion, 'afterSeq');
  const [kind, pick] = useState<Discussion['kind']>('QUESTION'),
    [blocking, block] = useState(false),
    [ordinal, select] = useState(''),
    [text, setText] = useState('');
  const selected = lines.find((l) => String(l.row.ordinal) === ordinal);
  const allowsBlock = kind !== 'COMMENT' && h.status !== 'APPROVED';
  const send = (cmd: Command) =>
    w.post(
      base + '/commands',
      cmd,
      h.version,
      engineeringReceipt(h, cmd.kind, cmd.planId, w.actorId),
    );
  const active = review && h.isHead && !!h.planId && !!h.revisionDigest;
  return (
    <section aria-label="Инженерные обсуждения">
      <h4>Вопросы, замечания и ответы</h4>
      {active && (
        <fieldset
          className={css.form}
          disabled={w.locked}
          data-testid="eng-discussion-form"
        >
          <legend>Новое внутреннее обсуждение</legend>
          <div className={css.fields}>
            <label>
              Тип обсуждения
              <select
                data-testid="eng-discussion-kind"
                value={kind}
                onChange={(e) => {
                  if (kinds(e.target.value)) pick(e.target.value);
                  block(false);
                }}
              >
                {Object.entries(labels).map(([v, n]) => (
                  <option key={v} value={v}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Привязка к строке
              <select
                data-testid="eng-discussion-ordinal"
                value={ordinal}
                onChange={(e) => select(e.target.value)}
              >
                <option value="">Вся редакция</option>
                {lines.map((l) => (
                  <option key={l.row.ordinal} value={l.row.ordinal}>
                    Строка {l.row.ordinal} · {location(l.row.coordinate)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {allowsBlock && (
            <label className={css.check}>
              <input
                data-testid="eng-blocking"
                type="checkbox"
                checked={blocking}
                onChange={(e) => block(e.target.checked)}
              />
              Блокирует утверждение до ответа и закрытия
            </label>
          )}
          <label>
            Текст обсуждения
            <textarea
              data-testid="eng-discussion-text"
              value={text}
              maxLength={2048}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <button
            type="button"
            data-testid="eng-discussion-add"
            disabled={!text.trim() || (!!ordinal && !selected)}
            onClick={() => {
              if (h.planId && h.revisionDigest && (!ordinal || selected))
                send({
                  kind: 'ADD_DISCUSSION',
                  planId: h.planId,
                  revisionDigest: h.revisionDigest,
                  discussionKind: kind,
                  blocking: allowsBlock && blocking,
                  ordinal: selected?.row.ordinal ?? null,
                  rowDigest: selected?.row.candidateDigest ?? null,
                  text: text.trim(),
                });
            }}
          >
            Добавить обсуждение
          </button>
        </fieldset>
      )}
      <ResultView value={list.result}>
        {(pg) => (
          <>
            {!pg.data.length && <p>Обсуждений пока нет.</p>}
            {pg.data.map((d) => (
              <Thread
                key={d.discussionId}
                d={d}
                h={h}
                active={active}
                send={send}
              />
            ))}
            {list.nav}
          </>
        )}
      </ResultView>
    </section>
  );
}
function Thread({
  d,
  h,
  active,
  send,
}: {
  d: Discussion;
  h: Head;
  active: boolean;
  send: (cmd: Command) => void;
}) {
  const w = useWork();
  const [response, respond] = useState(''),
    [reason, resolve] = useState('');
  const open = d.kind !== 'COMMENT' && !d.resolution;
  return (
    <article
      className={css.item}
      data-testid={'eng-discussion-' + d.discussionId}
    >
      <h5>
        {labels[d.kind]} · {d.row ? 'Строка ' + d.row.ordinal : 'Вся редакция'}
        {d.resolution
          ? ' · Закрыто'
          : d.blocking
            ? ' · Блокирует утверждение'
            : ''}
      </h5>
      <p className={css.literal}>{d.text}</p>
      <small className={css.meta}>
        {d.authorId} · {dt(d.at)} · SHA-256 редакции: {d.revisionDigest}
      </small>
      {d.responses.map((r, i) => (
        <div className={css.reply} key={i}>
          <strong>Ответ</strong>
          <p className={css.literal}>{r.text}</p>
          <small className={css.meta}>
            {r.actorId} · {dt(r.at)} · {r.revisionDigest}
          </small>
        </div>
      ))}
      {d.resolution && (
        <div className={css.reply}>
          <strong>Решение</strong>
          <p>{d.resolution.reason}</p>
          <small className={css.meta}>
            {d.resolution.actorId} · {dt(d.resolution.at)} ·{' '}
            {d.resolution.revisionDigest}
          </small>
        </div>
      )}
      {active && open && (
        <fieldset className={css.form} disabled={w.locked}>
          <legend>Ответить или закрыть</legend>
          <label>
            Ответ
            <textarea
              data-testid="eng-response-text"
              maxLength={2048}
              value={response}
              onChange={(e) => respond(e.target.value)}
            />
          </label>
          <button
            type="button"
            data-testid="eng-respond"
            disabled={!response.trim()}
            onClick={() => {
              if (h.planId && h.revisionDigest)
                send({
                  kind: 'RESPOND',
                  discussionId: d.discussionId,
                  planId: h.planId,
                  revisionDigest: h.revisionDigest,
                  text: response.trim(),
                });
            }}
          >
            Добавить ответ
          </button>
          <label>
            Основание закрытия
            <input
              data-testid="eng-resolution-reason"
              maxLength={2048}
              value={reason}
              onChange={(e) => resolve(e.target.value)}
            />
          </label>
          <button
            type="button"
            data-testid="eng-resolve"
            disabled={!reason.trim() || !d.responses.length}
            onClick={() => {
              if (h.planId && h.revisionDigest)
                send({
                  kind: 'RESOLVE_DISCUSSION',
                  discussionId: d.discussionId,
                  planId: h.planId,
                  revisionDigest: h.revisionDigest,
                  reason: reason.trim(),
                });
            }}
          >
            Закрыть обсуждение
          </button>
        </fieldset>
      )}
    </article>
  );
}
