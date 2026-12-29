'use client';
import { useMemo, useState } from 'react';
import {
  group,
  planReceipt,
  row,
  target,
  type Plan,
  type Row,
  type Target,
  type Body,
  type Check,
  type Group,
} from './contract';
import {
  useWork,
  ResultView,
  type Result,
  usePage,
  isMissing,
  Warnings,
  location,
  identity,
  TargetView,
  rawUnit,
  dt,
} from './ui';
import css from './workbench.module.css';
import { SpecError, type Page } from './transport';
export function Matching({
  base,
  runId,
  result,
  rowCheck = row,
  groupCheck = group,
  groupsPageCheck,
  targetCheck,
  planCheck,
}: {
  base: string;
  runId: string;
  result: Result<Plan> | null;
  rowCheck?: Check<Row>;
  groupCheck?: Check<Group>;
  groupsPageCheck?: (p: Page<Group>) => boolean;
  targetCheck?: (row: Row) => Check<Target>;
  planCheck?: Check<Plan>;
}) {
  const w = useWork();
  const path = base + '/match-plans';
  const receipt = (previous: number): Check<Plan> =>
    planCheck
      ? (x: unknown): x is Plan =>
          planReceipt(runId, previous)(x) && planCheck(x)
      : planReceipt(runId, previous);

  return (
    <section className={css.panel} aria-labelledby="spec-match-title">
      <h3 id="spec-match-title">3. Сопоставление и дубли</h3>
      {isMissing(result) ? (
        <>
          <p>План сопоставления ещё не доступен.</p>
          {w.review && (
            <button
              type="button"
              data-testid="spec-refresh-plan"
              disabled={w.locked}
              onClick={() => w.post(path, {}, 0, receipt(0))}
            >
              Создать план сопоставления
            </button>
          )}
        </>
      ) : (
        <ResultView value={result}>
          {(p) =>
            p.runId !== runId ? (
              <p role="alert">Несовпадение запуска. Загрузите данные заново.</p>
            ) : (
              <>
                <p>
                  План №{p.version} · Строк: {p.rowCount} · Без решения:{' '}
                  {p.unresolvedCount} · Групп: {p.groupCount}
                </p>
                {p.needsRefresh && (
                  <p className={css.warn}>
                    План устарел. Сверьте заявку и каталог и явно пересоберите
                    план. Предыдущие решения сохраняются в истории.
                  </p>
                )}
                {w.review && p.isHead && (
                  <button
                    type="button"
                    data-testid="spec-refresh-plan"
                    disabled={w.locked}
                    onClick={() =>
                      w.post(path, {}, p.version, receipt(p.version))
                    }
                  >
                    Пересобрать план по актуальным данным
                  </button>
                )}
                <Planned
                  base={path + '/' + encodeURIComponent(p.planId)}
                  plan={p}
                  rowCheck={rowCheck}
                  groupCheck={groupCheck}
                  groupsPageCheck={groupsPageCheck}
                  targetCheck={targetCheck}
                  receipt={receipt}
                />
              </>
            )
          }
        </ResultView>
      )}
    </section>
  );
}
function Planned({
  base,
  plan: p,
  rowCheck,
  groupCheck,
  groupsPageCheck,
  targetCheck,
  receipt,
}: {
  base: string;
  plan: Plan;
  rowCheck: Check<Row>;
  groupCheck: Check<Group>;
  groupsPageCheck?: (p: Page<Group>) => boolean;
  targetCheck?: (row: Row) => Check<Target>;
  receipt: (previous: number) => Check<Plan>;
}) {
  const rows = usePage(base + '/rows', rowCheck, 'afterOrdinal');
  const groups = usePage(base + '/groups', groupCheck, 'after');
  const groupResult =
    groups.result?.ok && groupsPageCheck && !groupsPageCheck(groups.result.data)
      ? { ok: false as const, error: new SpecError(0, 'UNVERIFIED_RESPONSE') }
      : groups.result;
  const w = useWork();
  const editable = w.review && p.isHead && !p.needsRefresh;
  return (
    <>
      <h4>Строки плана</h4>
      <ResultView value={rows.result}>
        {(pg) => (
          <>
            <div className={css.rows}>
              {pg.data.map((r) => (
                <MatchRow
                  key={r.ref.ordinal}
                  item={r}
                  base={base}
                  plan={p}
                  editable={editable}
                  targetCheck={targetCheck}
                  receipt={receipt}
                />
              ))}
            </div>
            {rows.nav}
          </>
        )}
      </ResultView>
      <h4>Обратимые группы дублей</h4>
      <ResultView value={groupResult}>
        {(pg) => (
          <>
            {pg.data.length === 0 && <p>Подтверждённых дублей нет.</p>}
            {pg.data.map((g) => (
              <article
                key={g.id}
                data-testid={'spec-group-' + g.id}
                className={css.item}
              >
                <h5>
                  {g.quantityDecimal} {g.rawUnit} · строки{' '}
                  {g.memberOrdinals.join(', ')}
                </h5>
                <p>
                  {g.selected ? 'Строки сгруппированы' : 'Предложена группа'} ·
                  Исходные строки сохранены.
                </p>
                <details>
                  <summary>Вклад исходных строк</summary>
                  <ul>
                    {g.contributions.map((c, i) => (
                      <li key={i}>
                        {[
                          c.section.sheet,
                          c.section.page === null
                            ? null
                            : 'Стр. ' + c.section.page,
                          ...c.section.hierarchy.map((h) => h.label),
                        ]
                          .filter(Boolean)
                          .join(' / ')}{' '}
                        · Строки {c.memberOrdinals.join(', ')}:{' '}
                        {c.quantityDecimal} {g.rawUnit}
                      </li>
                    ))}
                  </ul>
                </details>
                {editable && (
                  <button
                    type="button"
                    data-testid="spec-group-toggle"
                    disabled={w.locked}
                    onClick={() =>
                      w.post(
                        base +
                          '/groups/' +
                          encodeURIComponent(g.id) +
                          '/selection',
                        {
                          selected: !g.selected,
                        } satisfies Body<'selectSpecificationDuplicateGroup'>,
                        p.version,
                        receipt(p.version),
                      )
                    }
                  >
                    {g.selected ? 'Разгруппировать' : 'Сгруппировать'}
                  </button>
                )}
              </article>
            ))}
            {groups.nav}
          </>
        )}
      </ResultView>
    </>
  );
}
function MatchRow({
  item: r,
  plan: p,
  base,
  editable,
  targetCheck,
  receipt,
}: {
  item: Row;
  plan: Plan;
  base: string;
  editable: boolean;
  targetCheck?: (row: Row) => Check<Target>;
  receipt: (previous: number) => Check<Plan>;
}) {
  const w = useWork();
  const [expanded, expand] = useState(false);
  const [product, choose] = useState('');
  const [chosen, setChosen] = useState<Target | null>(null);
  const [confirmed, confirm] = useState(false);
  const [unit, setUnit] = useState(false);
  const [reason, setReason] = useState('');
  const candidateCheck = useMemo(
    () => (targetCheck ? targetCheck(r) : target),
    [targetCheck, r],
  );
  const more = usePage(
    expanded ? base + '/rows/' + r.ref.ordinal + '/catalog-candidates' : null,
    candidateCheck,
    'after',
  );
  const candidates =
    expanded && more.result?.ok ? more.result.data.data : r.exactSkuCandidates;
  const u = rawUnit(r);
  const submit = (kind: 'MANUAL_IDENTIFICATION' | 'MARK_UNRESOLVED') => {
    if (
      !reason.trim() ||
      !editable ||
      (kind === 'MANUAL_IDENTIFICATION' && (!chosen || !confirmed))
    )
      return;
    const common = {
      ordinal: r.ref.ordinal,
      rowDigest: r.ref.candidateDigest,
      reason: reason.trim(),
    };
    const body: Body<'decideSpecificationMatch'> =
      kind === 'MANUAL_IDENTIFICATION' && chosen
        ? {
            ...common,
            kind,
            productId: chosen.productId,
            revisionId: chosen.revisionId,
            modificationEvidence:
              chosen.identity.modification === null
                ? 'CONFIRMED_NONE'
                : 'SPECIFIED',
            confirmedUnitLiteral: unit ? u : null,
          }
        : {
            ...common,
            kind: 'MARK_UNRESOLVED',
            productId: null,
            revisionId: null,
            modificationEvidence: null,
            confirmedUnitLiteral: null,
          };
    w.post(base + '/decisions', body, p.version, receipt(p.version));
  };
  return (
    <article
      className={css.item}
      data-testid={'spec-match-row-' + r.ref.ordinal}
    >
      <h5>
        Строка {r.ref.ordinal} ·{' '}
        {r.candidate.parsed_fields.name ?? r.candidate.row_kind}
      </h5>
      <p>
        {location(r.ref.coordinate)} · Артикул:{' '}
        {r.candidate.parsed_fields.sku ?? '—'}
      </p>
      <p>
        {r.status === 'EXACT_CONFIRMED'
          ? 'Идентичность подтверждена'
          : r.status === 'NOT_DATA'
            ? 'Структурная строка'
            : 'Требуется ручная проверка'}{' '}
        · {r.reason}
      </p>
      <Warnings items={r.candidate.warnings} />
      {r.catalog && <TargetView item={r.catalog} />}
      {(r.rowConfirmationRef || r.confirmedUnitLiteral !== null) && (
        <p className={css.meta}>
          Подтверждение строки: {r.rowConfirmationRef ?? '—'} · Единица:{' '}
          {r.confirmedUnitLiteral ?? 'не подтверждена'}
        </p>
      )}
      {r.manualDecision && (
        <p className={css.meta}>
          Последнее ручное решение: {r.manualDecision.reason} ·{' '}
          {r.manualDecision.actorId} · {dt(r.manualDecision.decidedAt)}
        </p>
      )}
      {r.candidate.row_kind === 'DATA' && (
        <>
          <p>
            <strong>
              Точных кандидатов по артикулу: {r.exactSkuCandidateCount}.
            </strong>{' '}
            Совпадение артикула само по себе не подтверждает идентичность.
          </p>
          {r.exactSkuCandidateCount > 0 && (
            <details>
              <summary>Сведения о кандидатах</summary>
              <ul>
                {candidates.map((t) => (
                  <li key={t.productId}>
                    <TargetView item={t} />
                  </li>
                ))}
              </ul>
            </details>
          )}
          {r.exactSkuCandidateCount > r.exactSkuCandidates.length &&
            !expanded && (
              <button type="button" onClick={() => expand(true)}>
                Все точные кандидаты
              </button>
            )}
          {expanded && (
            <ResultView value={more.result}>
              {() => more.nav ?? null}
            </ResultView>
          )}
          {editable && (
            <fieldset disabled={w.locked} className={css.form}>
              <legend>Ручное решение по строке {r.ref.ordinal}</legend>
              {candidates.length > 0 && (
                <label>
                  Точная позиция каталога
                  <select
                    data-testid="spec-candidate"
                    value={product}
                    onChange={(e) => {
                      const id = e.target.value;
                      choose(id);
                      setChosen(
                        candidates.find((c) => c.productId === id) ?? null,
                      );
                      confirm(false);
                      setUnit(false);
                    }}
                  >
                    <option value="">Выберите позицию</option>
                    {chosen &&
                      !candidates.some(
                        (c) => c.productId === chosen.productId,
                      ) && (
                        <option value={chosen.productId}>
                          {identity(chosen)} · {chosen.productId}
                        </option>
                      )}
                    {candidates.map((t) => (
                      <option key={t.productId} value={t.productId}>
                        {identity(t)} · {t.productId}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {chosen && (
                <>
                  <TargetView item={chosen} />
                  <label className={css.check}>
                    <input
                      data-testid="spec-confirm-identity"
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => confirm(e.target.checked)}
                    />
                    Проверены бренд, производитель, артикул и модификация
                  </label>
                  {u !== null && (
                    <label className={css.check}>
                      <input
                        data-testid="spec-confirm-unit"
                        type="checkbox"
                        checked={unit}
                        onChange={(e) => setUnit(e.target.checked)}
                      />
                      Подтверждаю исходную единицу: «{u}»
                    </label>
                  )}
                </>
              )}
              <label>
                Основание решения
                <input
                  data-testid="spec-match-reason"
                  maxLength={2048}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <div className={css.actions}>
                <button
                  type="button"
                  data-testid="spec-identify"
                  disabled={!reason.trim() || !chosen || !confirmed}
                  onClick={() => submit('MANUAL_IDENTIFICATION')}
                >
                  Подтвердить точную позицию
                </button>
                <button
                  type="button"
                  data-testid="spec-unresolve"
                  disabled={!reason.trim()}
                  onClick={() => submit('MARK_UNRESOLVED')}
                >
                  Оставить без сопоставления
                </button>
              </div>
            </fieldset>
          )}
        </>
      )}
    </article>
  );
}
