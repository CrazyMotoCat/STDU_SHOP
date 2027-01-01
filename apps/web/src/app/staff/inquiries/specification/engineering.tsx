'use client';
import { useState } from 'react';
import type { Check } from './contract';
import type { Page } from './transport';
import {
  head,
  engineeringReceipt,
  line,
  stateNames,
  mayApprove,
  type Head,
  type Line,
  type Command,
  type Approve,
} from './engineering-contract';
import { ResultView, useOne, usePage, useWork, Warnings, dt } from './ui';
import { TechnicalRow } from './technical';
import { Discussions } from './discussions';
import { History } from './history';
import css from './workbench.module.css';
export function Engineering({
  base,
  runId,
  freshPlanId,
  headCheck = head,
  lineCheck = line,
  approvalLinesCheck,
}: {
  base: string;
  runId: string;
  freshPlanId: string | null;
  headCheck?: Check<Head>;
  lineCheck?: Check<Line>;
  approvalLinesCheck?: (p: Page<Line>) => boolean;
}) {
  const result = useOne(base + '/current', headCheck);
  return (
    <section
      className={css.panel}
      aria-labelledby="eng-title"
      data-testid="eng-current"
      data-run-id={runId}
    >
      <h3 id="eng-title">4. Инженерная проверка</h3>
      <ResultView value={result}>
        {(h) =>
          h.isHead ? (
            <Current
              base={base}
              h={h}
              freshPlan={!!freshPlanId && h.currentPlanId === freshPlanId}
              lineCheck={lineCheck}
              approvalLinesCheck={approvalLinesCheck}
              headCheck={headCheck}
            />
          ) : (
            <p role="alert">
              Текущая редакция не подтверждена сервером. Сверьте данные.
            </p>
          )
        }
      </ResultView>
    </section>
  );
}
export function Summary({ h }: { h: Head }) {
  return (
    <>
      <p
        className={css.state}
        data-testid="eng-status"
        data-status={h.status}
        data-version={h.version}
        data-revision-id={h.revisionId ?? ''}
      >
        {h.revisionNumber === null
          ? ''
          : 'Редакция №' + h.revisionNumber + ' · '}
        {stateNames[h.status]}
        {h.needsRefresh ? ' · данные устарели' : ''}
      </p>
      {h.revisionDigest && (
        <p className={css.meta}>
          Автор: {h.authoredBy} · {h.authoredAt && dt(h.authoredAt)} · Причина:{' '}
          {h.reason}
          <br />
          ID: {h.revisionId} · SHA-256: {h.revisionDigest}
          <br />
          План: {h.planId}
        </p>
      )}
      {h.approval && (
        <p className={h.needsRefresh || !h.isHead ? css.warn : css.receipt}>
          {h.needsRefresh || !h.isHead
            ? 'Историческое утверждение'
            : 'Утверждено вручную'}{' '}
          · {h.approval.actorId} · {dt(h.approval.at)} · SHA-256:{' '}
          {h.approval.revisionDigest}
        </p>
      )}
    </>
  );
}
function Current({
  base,
  h,
  freshPlan,
  lineCheck,
  approvalLinesCheck,
  headCheck,
}: {
  base: string;
  h: Head;
  freshPlan: boolean;
  lineCheck: Check<Line>;
  approvalLinesCheck?: (p: Page<Line>) => boolean;
  headCheck: Check<Head>;
}) {
  const w = useWork();
  const [reason, setReason] = useState('');
  const [agree, setAgree] = useState(false);
  const [allowReset, setAllowReset] = useState(false);
  const lines = usePage(
    h.revisionId
      ? base + '/revisions/' + encodeURIComponent(h.revisionId) + '/lines'
      : null,
    lineCheck,
    'afterOrdinal',
  );
  const verifiedLines =
    !!lines.result?.ok &&
    !!lines.result.data.data.length &&
    (!approvalLinesCheck || approvalLinesCheck(lines.result.data));
  const checkedReceipt =
    (kind: Command['kind'] | 'APPROVE', pid: string): Check<Head> =>
    (x: unknown): x is Head =>
      engineeringReceipt(h, kind, pid, w.actorId)(x) && headCheck(x);
  const review = w.review && h.capabilities.review;
  const approve = w.approve && h.capabilities.approve;
  const canEdit =
    review && !!h.revisionId && h.status !== 'IN_REVIEW' && !h.needsRefresh;
  const canSubmit = h.status === 'DRAFT' && !h.needsRefresh;
  const canReset = freshPlan && h.needsRefresh && h.status !== 'IN_REVIEW';
  const reasoned = reason.trim();
  function transition(
    kind: 'CREATE' | 'SUBMIT' | 'RETURN' | 'REVISE' | 'APPROVE',
    reset = false,
  ) {
    if (!reasoned || w.locked || ((kind === 'CREATE' || reset) && !freshPlan))
      return;
    const pid = kind === 'CREATE' || reset ? h.currentPlanId : h.planId;
    if (!pid) return;
    if (kind === 'APPROVE') {
      if (
        !approve ||
        !agree ||
        !mayApprove(h, verifiedLines) ||
        !h.revisionDigest
      )
        return;
      w.post(
        base + '/approve',
        {
          kind,
          planId: pid,
          revisionDigest: h.revisionDigest,
          reason: reasoned,
        } satisfies Approve,
        h.version,
        checkedReceipt(kind, pid),
      );
      return;
    }
    if (!review || (reset && !allowReset)) return;
    let cmd: Command;
    if (kind === 'CREATE')
      cmd = { kind, planId: pid, revisionDigest: null, reason: reasoned };
    else if (!h.revisionDigest) return;
    else if (kind === 'REVISE')
      cmd = {
        kind,
        planId: pid,
        revisionDigest: h.revisionDigest,
        reason: reasoned,
        resetSource: reset,
        changes: [],
      };
    else
      cmd = {
        kind,
        planId: pid,
        revisionDigest: h.revisionDigest,
        reason: reasoned,
      };
    w.post(
      base + '/commands',
      cmd,
      h.version,
      checkedReceipt(cmd.kind, cmd.planId),
    );
  }
  return (
    <>
      <Summary h={h} />
      {h.status !== 'NONE' && (
        <>
          <p>
            Без технического решения: {h.unresolvedCount} · Блокирующих
            обсуждений: {h.blockingDiscussionCount}
          </p>
          <Warnings items={h.blockingWarningCodes} />
        </>
      )}
      {h.needsRefresh && (
        <p className={css.warn}>
          План, каталог или назначение изменились. Старое утверждение не
          действует для новых данных. При необходимости верните редакцию с
          проверки, пересоберите план и явно создайте новый черновик.
        </p>
      )}
      {!freshPlan && h.status === 'NONE' && (
        <p>
          Для новой технической редакции нужен актуальный план сопоставления.
        </p>
      )}
      {(review || (approve && h.status === 'IN_REVIEW')) && (
        <fieldset className={css.form} disabled={w.locked}>
          <legend>Действие с редакцией</legend>
          <label>
            Основание действия
            <input
              data-testid="eng-reason"
              maxLength={2048}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setAgree(false);
              }}
              placeholder="Что проверено или почему требуется изменение"
            />
          </label>
          <div className={css.actions}>
            {review && h.status === 'NONE' && freshPlan && (
              <button
                type="button"
                disabled={!reasoned}
                data-testid="eng-create"
                onClick={() => transition('CREATE')}
              >
                Создать технический черновик
              </button>
            )}
            {review && canSubmit && (
              <button
                type="button"
                disabled={!reasoned}
                data-testid="eng-submit"
                onClick={() => transition('SUBMIT')}
              >
                Передать на проверку
              </button>
            )}
            {review && h.status === 'IN_REVIEW' && (
              <button
                type="button"
                disabled={!reasoned}
                data-testid="eng-return"
                onClick={() => transition('RETURN')}
              >
                Вернуть на доработку
              </button>
            )}
            {review &&
              !h.needsRefresh &&
              (h.status === 'APPROVED' || h.status === 'RETURNED') && (
                <button
                  type="button"
                  data-testid="eng-revise"
                  disabled={!reasoned}
                  onClick={() => transition('REVISE')}
                >
                  Создать следующую редакцию
                </button>
              )}
          </div>
          {review && canReset && (
            <>
              <label className={css.check}>
                <input
                  type="checkbox"
                  checked={allowReset}
                  onChange={(e) => setAllowReset(e.target.checked)}
                />
                Создать новый черновик из текущего плана без переноса
                технических правок и утверждения
              </label>
              <button
                type="button"
                disabled={!reasoned || !allowReset}
                onClick={() => transition('REVISE', true)}
              >
                Пересоздать из актуального плана
              </button>
            </>
          )}
          {approve && h.status === 'IN_REVIEW' && (
            <>
              <label className={css.check}>
                <input
                  data-testid="eng-approve-check"
                  type="checkbox"
                  disabled={!mayApprove(h, verifiedLines)}
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                />
                Я проверил техническую часть и утверждаю именно редакцию №
                {h.revisionNumber} с указанным отпечатком
              </label>
              <button
                type="button"
                data-testid="eng-approve"
                disabled={!agree || !reasoned || !mayApprove(h, verifiedLines)}
                onClick={() => transition('APPROVE')}
              >
                Утвердить техническую часть вручную
              </button>
            </>
          )}
        </fieldset>
      )}
      {h.revisionId && (
        <>
          <h4>Технические строки</h4>
          <ResultView value={lines.result}>
            {(pg) => (
              <>
                {pg.data.length === 0 && (
                  <p>Технических строк нет. Утверждение недоступно.</p>
                )}
                <div className={css.rows}>
                  {pg.data.map((l) => (
                    <TechnicalRow
                      key={l.row.ordinal}
                      item={l}
                      base={base}
                      h={h}
                      editable={canEdit}
                    />
                  ))}
                </div>
                {lines.nav}
              </>
            )}
          </ResultView>
          <Discussions
            base={base}
            h={h}
            review={review}
            lines={lines.result?.ok ? lines.result.data.data : []}
          />
          <History base={base} />
        </>
      )}
    </>
  );
}
