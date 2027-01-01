'use client';
import { useState } from 'react';
import { target, uuid } from './contract';
import {
  engineeringReceipt,
  type Edit,
  type Line,
  type Command,
  type Head,
  changes,
} from './engineering-contract';
import {
  useWork,
  TargetView,
  Warnings,
  useOne,
  ResultView,
  location,
} from './ui';
import css from './workbench.module.css';
const editNames: Record<Edit['kind'], string> = {
  TECHNICAL_EDIT: 'Количество, единица или примечание',
  MANUAL_IDENTIFICATION: 'Идентифицировать вручную',
  MANUAL_SUBSTITUTION: 'Выбрать замену вручную',
  MARK_UNRESOLVED: 'Снять связь с каталогом',
};
export function LineSummary({ item: l }: { item: Line }) {
  return (
    <>
      <p>
        {location(l.row.coordinate)} · {l.resolution}
      </p>
      <TargetView item={l.catalog} />
      <p>
        Количество: <strong>{l.quantityDecimal ?? '—'}</strong> · Единица:{' '}
        <strong>{l.unitLiteral ?? '—'}</strong> · Примечание:{' '}
        {l.technicalNote ?? '—'}
      </p>
      {l.originGroupId && (
        <p className={css.meta}>Группа источника: {l.originGroupId}</p>
      )}
      <Warnings items={l.unresolved} />
      {l.lastManualChange && (
        <p className={css.meta}>
          Изменение: {l.lastManualChange.reason} · {l.lastManualChange.actorId}{' '}
          · {new Date(l.lastManualChange.atMs).toLocaleString('ru-RU')}
        </p>
      )}
    </>
  );
}
export function TechnicalRow({
  item: l,
  base,
  h,
  editable,
}: {
  item: Line;
  base: string;
  h: Head;
  editable: boolean;
}) {
  const w = useWork();
  const [edit, setEdit] = useState(false);
  return (
    <article className={css.item} data-testid={'eng-line-' + l.row.ordinal}>
      <h5>Техническая строка {l.row.ordinal}</h5>
      <LineSummary item={l} />
      {editable && (
        <button
          type="button"
          disabled={w.locked}
          aria-expanded={edit}
          data-testid="eng-edit"
          onClick={() => setEdit(!edit)}
        >
          {edit ? 'Закрыть правку' : 'Изменить строку в новой редакции'}
        </button>
      )}
      {editable && edit && <LineEditor l={l} h={h} base={base} />}
    </article>
  );
}
function LineEditor({ l, h, base }: { l: Line; h: Head; base: string }) {
  const w = useWork();
  const [kind, pick] = useState<Edit['kind']>('TECHNICAL_EDIT');
  const [qty, quantity] = useState(l.quantityDecimal ?? '');
  const [unit, setUnit] = useState(l.unitLiteral ?? '');
  const [note, setNote] = useState(l.technicalNote ?? '');
  const [reason, setReason] = useState('');
  const [product, setProduct] = useState('');
  const [rev, setRev] = useState('');
  const [lookup, look] = useState('');
  const [agree, setAgree] = useState(false);
  const chosen = useOne(lookup || null, target);
  const needsTarget =
    kind === 'MANUAL_IDENTIFICATION' || kind === 'MANUAL_SUBSTITUTION';
  const match =
    needsTarget &&
    chosen?.ok &&
    chosen.data.productId === product &&
    chosen.data.revisionId === rev
      ? chosen.data
      : null;
  const prior = kind === 'TECHNICAL_EDIT' ? l.catalog : null;
  const next = needsTarget ? match : prior;
  const validQty =
    !qty ||
    (/^(?:0|[1-9][0-9]{0,95})(?:\.[0-9]{1,96})?$/.test(qty) &&
      /[1-9]/.test(qty));
  const changed =
    (qty || null) !== l.quantityDecimal ||
    (unit || null) !== l.unitLiteral ||
    (note || null) !== l.technicalNote ||
    (next?.productId ?? null) !== (l.catalog?.productId ?? null) ||
    (next?.revisionId ?? null) !== (l.catalog?.revisionId ?? null);
  const validTarget =
    !needsTarget ||
    (!!match &&
      agree &&
      (kind !== 'MANUAL_SUBSTITUTION' ||
        l.catalog?.productId !== match.productId));
  const canSave = changed && validTarget && validQty && !!reason.trim();
  function save() {
    if (!canSave || !h.planId || !h.revisionDigest || w.locked) return;
    const change: Edit = {
      ordinal: l.row.ordinal,
      rowDigest: l.row.candidateDigest,
      kind,
      productId: next?.productId ?? null,
      revisionId: next?.revisionId ?? null,
      quantityDecimal: qty || null,
      unitLiteral: unit || null,
      technicalNote: note || null,
      reason: reason.trim(),
    };
    const cmd: Command = {
      kind: 'REVISE',
      planId: h.planId,
      revisionDigest: h.revisionDigest,
      reason: reason.trim(),
      resetSource: false,
      changes: [change],
    };
    w.post(
      base + '/commands',
      cmd,
      h.version,
      engineeringReceipt(h, cmd.kind, cmd.planId, w.actorId),
    );
  }
  return (
    <fieldset disabled={w.locked} className={css.form}>
      <legend>Новая редакция строки {l.row.ordinal}</legend>
      <p className={css.muted}>
        Сохранение создаст черновик. Предыдущая редакция останется без
        изменений; утверждение не переносится.
      </p>
      <label>
        Тип правки
        <select
          data-testid="eng-change-kind"
          value={kind}
          onChange={(e) => {
            if (changes(e.target.value)) pick(e.target.value);
            look('');
            setAgree(false);
          }}
        >
          {Object.entries(editNames)
            .filter(([k]) =>
              k === 'MANUAL_IDENTIFICATION'
                ? !l.catalog
                : k === 'MARK_UNRESOLVED'
                  ? !!l.catalog
                  : true,
            )
            .map(([v, name]) => (
              <option key={v} value={v}>
                {name}
              </option>
            ))}
        </select>
      </label>
      {needsTarget && (
        <>
          <p>
            Укажите известные точные идентификаторы опубликованной позиции.
            Автоматический подбор замен не выполняется.
          </p>
          <label>
            UUID товара
            <input
              data-testid="eng-target-product"
              value={product}
              onChange={(e) => {
                setProduct(e.target.value.trim());
                look('');
                setAgree(false);
              }}
            />
          </label>
          <label>
            UUID опубликованной редакции
            <input
              data-testid="eng-target-revision"
              value={rev}
              onChange={(e) => {
                setRev(e.target.value.trim());
                look('');
                setAgree(false);
              }}
            />
          </label>
          <button
            type="button"
            data-testid="eng-target-lookup"
            disabled={!uuid(product) || !uuid(rev)}
            onClick={() =>
              look(
                base +
                  '/catalog-targets/' +
                  encodeURIComponent(product) +
                  '?revisionId=' +
                  encodeURIComponent(rev),
              )
            }
          >
            Проверить позицию в каталоге
          </button>
          {lookup && (
            <ResultView value={chosen}>
              {(t) => (
                <>
                  <TargetView item={t} />
                  {match && (
                    <label className={css.check}>
                      <input
                        data-testid="eng-target-confirm"
                        type="checkbox"
                        checked={agree}
                        onChange={(e) => setAgree(e.target.checked)}
                      />
                      Подтверждаю выбор этой позиции и её редакции
                    </label>
                  )}
                </>
              )}
            </ResultView>
          )}
        </>
      )}
      <div className={css.fields}>
        <label>
          Количество (точная десятичная строка)
          <input
            data-testid="eng-quantity"
            inputMode="decimal"
            maxLength={193}
            value={qty}
            aria-invalid={!validQty}
            onChange={(e) => quantity(e.target.value)}
          />
        </label>
        <label>
          Единица
          <input
            data-testid="eng-unit"
            maxLength={160}
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
          />
        </label>
      </div>
      {!validQty && (
        <p className={css.warn}>
          Введите положительное количество, например 0.125. Округление не
          применяется.
        </p>
      )}
      <label>
        Техническое примечание
        <textarea
          data-testid="eng-note"
          maxLength={2048}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <label>
        Причина изменения
        <input
          data-testid="eng-edit-reason"
          maxLength={2048}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <button
        type="button"
        data-testid="eng-save-line"
        disabled={!canSave}
        onClick={save}
      >
        Сохранить новую редакцию
      </button>
    </fieldset>
  );
}
