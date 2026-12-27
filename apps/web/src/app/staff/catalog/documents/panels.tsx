'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { Context, Page } from './api';
import {
  assetStatus,
  rightsStatus,
  documentKind,
  sourceKind,
  displayTime,
  blankRights,
  canAttach,
  canDownload,
  validFile,
  validRef,
  validPlain,
  MAX_DOCUMENTS,
  type Asset,
  type Audit,
  type DraftItem,
  type RevisionDocument,
  type RightsInput,
  type UploadCommand,
} from './model';
import styles from './documents.module.css';

export function Status({ status }: { status: Asset['status'] }) {
  const tone =
    status === 'ELIGIBLE'
      ? styles.good
      : status === 'QUARANTINED'
        ? styles.wait
        : status === 'REVOKED' || status === 'REJECTED'
          ? styles.bad
          : styles.neutral;
  return (
    <span className={`${styles.badge} ${tone}`}>
      <span aria-hidden="true" className={styles.dot} />
      {assetStatus[status] ?? 'Недоступен'}
    </span>
  );
}
export function UploadPanel({
  productId,
  busy,
  running,
  pending,
  submit,
  abandon,
  onDirty,
}: {
  productId: string;
  busy: boolean;
  running: boolean;
  pending: UploadCommand | null;
  submit: (command: UploadCommand) => void;
  abandon: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<Asset['sourceKind'] | ''>('');
  const [source, setSource] = useState('');
  const [rights, setRights] = useState('');
  const [error, setError] = useState('');
  useEffect(
    () => onDirty(Boolean(file || kind || source || rights || pending)),
    [file, kind, source, rights, pending, onDirty],
  );
  const ready =
    validFile(file) && kind !== '' && validRef(source) && validRef(rights);
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (pending) {
      submit(pending);
      return;
    }
    if (!ready || !file || !kind) {
      setError(
        'Выберите один PDF до 20 МиБ и заполните обе ссылки на доказательства.',
      );
      return;
    }
    if (!globalThis.crypto?.randomUUID) {
      setError(
        'Защищённый идентификатор загрузки недоступен. Проверьте подключение.',
      );
      return;
    }
    setError('');
    submit({
      productId,
      key: crypto.randomUUID(),
      file,
      sourceKind: kind,
      sourceRef: source,
      publicationRightsRef: rights,
    });
  }
  return (
    <section className={styles.card} aria-labelledby="upload-heading">
      <div className={styles.cardHead}>
        <div>
          <p className={styles.caption}>01 · Оригинал</p>
          <h2 id="upload-heading">Загрузить паспорт</h2>
        </div>
        <span className={`${styles.badge} ${styles.neutral}`}>
          PDF · до 20 МиБ
        </span>
      </div>
      <p className={styles.muted}>
        Оригинал поступит в закрытый карантин. Проверка содержания и решение о
        публикации не заменяют подтверждение прав.
      </p>
      {pending && running && (
        <p role="status" className={styles.muted}>
          Выполняется запрос. Ввод сохранён до ответа сервера.
        </p>
      )}
      {pending && !running && (
        <div role="status" className={styles.warning}>
          <strong>Результат загрузки не подтверждён.</strong>
          <p>
            Повтор отправит тот же файл, сведения и ключ. Не создавайте новую
            загрузку, пока не сверите список.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <form className={styles.form} onSubmit={send}>
        <fieldset disabled={busy || Boolean(pending)} className={styles.fields}>
          <label className={styles.wide}>
            Оригинал PDF{' '}
            <span className={styles.filePicker}>
              <span className={styles.chooseFile}>Выбрать PDF</span>
              <span className={styles.fileName}>
                {file?.name ?? 'Файл не выбран'}
              </span>
              <input
                aria-label="Оригинал PDF"
                type="file"
                accept=".pdf,application/pdf"
                required
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError('');
                }}
              />
            </span>
          </label>
          {file && (
            <p className={`${styles.muted} ${styles.wide}`} aria-live="polite">
              {(file.size / 1024).toLocaleString('ru-RU', {
                maximumFractionDigits: 1,
              })}{' '}
              КиБ{!validFile(file) && ' · Проверьте формат и размер'}
            </p>
          )}
          <label className={styles.wide}>
            Происхождение документа
            <select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as Asset['sourceKind'] | '')
              }
              required
            >
              <option value="">Выберите источник…</option>
              <option value="OWNED">Собственный документ</option>
              <option value="AUTHORIZED_THIRD_PARTY">
                Сторонний документ с подтверждёнными правами
              </option>
            </select>
          </label>
          <label>
            Ссылка на источник (ID)
            <input
              value={source}
              onChange={(event) => setSource(event.target.value)}
              maxLength={240}
              placeholder="Например: SRC.001"
              required
              autoComplete="off"
            />
          </label>
          <label>
            Ссылка на основание прав (ID)
            <input
              value={rights}
              onChange={(event) => setRights(event.target.value)}
              maxLength={240}
              placeholder="Например: RIGHTS.001"
              required
              autoComplete="off"
            />
          </label>
        </fieldset>
        <p className={styles.muted}>
          ID — номер или код записи, не URL. Обе ссылки остаются только в
          рабочем месте сотрудника.
        </p>
        <div className={styles.actions}>
          <button type="submit" disabled={busy || (!pending && !ready)}>
            {pending && running
              ? 'Выполняется запрос…'
              : pending
                ? 'Повторить ту же загрузку'
                : 'Загрузить в карантин'}
          </button>
          {pending && (
            <button
              className={styles.secondary}
              type="button"
              disabled={busy}
              onClick={abandon}
            >
              Прекратить повтор
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

export function AssetLibrary({
  context,
  draft,
  busy,
  stale,
  canWrite,
  canRevoke,
  canEdit,
  onMore,
  onRefresh,
  onAttach,
  onDownload,
  onRevoke,
  onDirty,
}: {
  context: Context;
  draft: DraftItem[];
  busy: boolean;
  stale: boolean;
  canWrite: boolean;
  canRevoke: boolean;
  canEdit: boolean;
  onMore: () => void;
  onRefresh: () => void;
  onAttach: (asset: Asset) => void;
  onDownload: (assetId: string) => void;
  onRevoke: (asset: Asset, reason: string) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  useEffect(
    () => onDirty(Boolean(revoking && (reason || confirmed))),
    [revoking, reason, confirmed, onDirty],
  );
  const assets = context.assets.data;
  return (
    <section className={styles.card} aria-labelledby="assets-heading">
      <div className={styles.cardHead}>
        <div>
          <p className={styles.caption}>Закрытое хранилище товара</p>
          <h2 id="assets-heading">
            Оригиналы PDF <span className={styles.count}>{assets.length}</span>
          </h2>
        </div>
        <button
          className={styles.secondary}
          type="button"
          disabled={busy}
          onClick={onRefresh}
        >
          Обновить
        </button>
      </div>
      <p className={styles.muted}>
        «Проверен» означает действующий технический допуск. Без отдельного
        решения и действующих прав документ не публикуется.
      </p>
      {assets.length ? (
        <ul className={styles.assets}>
          {assets.map((asset) => {
            const attached = draft.some((x) => x.assetId === asset.assetId);
            return (
              <li className={styles.asset} key={asset.assetId}>
                <div className={styles.assetTop}>
                  <div className={styles.fileMark} aria-hidden="true">
                    PDF
                  </div>
                  <div className={styles.assetTitle}>
                    <strong>{sourceKind[asset.sourceKind]}</strong>
                    <span>№ {asset.assetId.slice(-8)}</span>
                  </div>
                  <Status status={asset.status} />
                </div>
                <dl className={styles.assetFacts}>
                  <div>
                    <dt>Источник</dt>
                    <dd>{asset.sourceRef}</dd>
                  </div>
                  <div>
                    <dt>Основание прав</dt>
                    <dd>{asset.publicationRightsRef}</dd>
                  </div>
                  <div>
                    <dt>Загружен</dt>
                    <dd>{displayTime(asset.uploadedAt)}</dd>
                  </div>
                  {asset.revokedAt && (
                    <div>
                      <dt>Отозван</dt>
                      <dd>{displayTime(asset.revokedAt)}</dd>
                    </div>
                  )}
                </dl>
                <div className={styles.actions}>
                  {canDownload(asset) && (
                    <button
                      type="button"
                      className={styles.secondary}
                      disabled={busy || stale}
                      onClick={() => onDownload(asset.assetId)}
                    >
                      Скачать PDF
                    </button>
                  )}
                  {canWrite && canEdit && (
                    <button
                      type="button"
                      className={styles.secondary}
                      disabled={
                        busy ||
                        stale ||
                        attached ||
                        !canAttach(asset) ||
                        draft.length >= MAX_DOCUMENTS
                      }
                      onClick={() => onAttach(asset)}
                    >
                      {attached
                        ? 'В составе черновика'
                        : 'Добавить как паспорт'}
                    </button>
                  )}
                  {canRevoke && asset.status !== 'REVOKED' && (
                    <button
                      type="button"
                      className={styles.linkDanger}
                      disabled={busy || stale}
                      onClick={() => {
                        setRevoking(asset.assetId);
                        setReason('');
                        setConfirmed(false);
                      }}
                    >
                      Отозвать…
                    </button>
                  )}
                </div>
                {canRevoke &&
                  asset.status !== 'REVOKED' &&
                  !stale &&
                  revoking === asset.assetId && (
                    <form
                      className={styles.revoke}
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!busy && confirmed && validPlain(reason, 1000))
                          onRevoke(asset, reason);
                      }}
                    >
                      <h3>Безвозвратный отзыв оригинала</h3>
                      <p>
                        Отзыв прекратит доступ к этому оригиналу во всех его
                        редакциях. История и файл сохранятся. Восстановление
                        невозможно.
                      </p>
                      <label>
                        Причина отзыва (внутренняя)
                        <textarea
                          rows={3}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          required
                          maxLength={2000}
                          disabled={busy}
                          placeholder="Укажите причину без ссылок или разметки"
                        />
                      </label>
                      <label className={styles.check}>
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                          disabled={busy}
                        />
                        Понимаю, что отзыв необратим.
                      </label>
                      <div className={styles.actions}>
                        <button
                          type="submit"
                          className={styles.danger}
                          disabled={
                            busy || !confirmed || !validPlain(reason, 1000)
                          }
                        >
                          Подтвердить отзыв
                        </button>
                        <button
                          type="button"
                          className={styles.secondary}
                          disabled={busy}
                          onClick={() => {
                            setRevoking(null);
                            setReason('');
                            setConfirmed(false);
                          }}
                        >
                          Отмена
                        </button>
                      </div>
                    </form>
                  )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className={styles.empty}>
          <strong>Пока нет оригиналов</strong>
          <p>Загрузите паспорт, если у вашей роли есть право записи.</p>
        </div>
      )}
      {context.assets.meta.nextCursor && (
        <button
          className={styles.secondary}
          type="button"
          disabled={busy || stale}
          onClick={onMore}
        >
          Показать ещё оригиналы
        </button>
      )}
    </section>
  );
}

export function BindingList({ rows }: { rows: RevisionDocument[] }) {
  return rows.length ? (
    <ul className={styles.bindings}>
      {rows.map((row) => (
        <li className={styles.binding} key={row.assetId}>
          <div className={styles.bindingHead}>
            <div>
              <span className={styles.caption}>
                {documentKind[row.kind]} · позиция {row.sortOrder}
              </span>
              <strong>{row.displayName}</strong>
            </div>
            <Status status={row.status} />
          </div>
          <p className={styles.muted}>
            {rightsStatus[row.publicationRightsStatus]}
            {row.rightsValidUntil && ` · ${displayTime(row.rightsValidUntil)}`}
          </p>
        </li>
      ))}
    </ul>
  ) : (
    <div className={styles.empty}>
      <strong>Нет документов в этой редакции</strong>
      <p>Оригиналы в карантине не становятся частью карточки автоматически.</p>
    </div>
  );
}
export function DraftEditor({
  rows,
  saved,
  assets,
  busy,
  onChange,
  onSave,
  dirty,
  valid,
}: {
  rows: DraftItem[];
  saved: RevisionDocument[];
  assets: Asset[];
  busy: boolean;
  onChange: (rows: DraftItem[]) => void;
  onSave: () => void;
  dirty: boolean;
  valid: boolean;
}) {
  return (
    <>
      {rows.length ? (
        <ul className={styles.bindings}>
          {[...rows].map((row) => {
            const existing = saved.find((x) => x.assetId === row.assetId);
            const status =
              assets.find((x) => x.assetId === row.assetId)?.status ??
              existing?.status;
            const pilot = row.kind === 'PASSPORT';
            return (
              <li className={styles.binding} key={row.assetId}>
                <div className={styles.bindingHead}>
                  <div>
                    <span className={styles.caption}>
                      {documentKind[row.kind]} · № {row.assetId.slice(-8)}
                    </span>
                    <strong>
                      {existing ? 'В редакции' : 'Добавлен локально'}
                    </strong>
                  </div>
                  {status && <Status status={status} />}
                </div>
                {pilot ? (
                  <div className={styles.bindingFields}>
                    <label>
                      Название паспорта
                      <input
                        value={row.displayName}
                        disabled={busy}
                        maxLength={480}
                        onChange={(e) =>
                          onChange(
                            rows.map((x) =>
                              x.assetId === row.assetId
                                ? { ...x, displayName: e.target.value }
                                : x,
                            ),
                          )
                        }
                        required
                      />
                    </label>
                    <label>
                      Позиция
                      <input
                        type="number"
                        min="0"
                        max="2147483647"
                        step="1"
                        value={Number.isNaN(row.sortOrder) ? '' : row.sortOrder}
                        disabled={busy}
                        onChange={(e) =>
                          onChange(
                            rows.map((x) =>
                              x.assetId === row.assetId
                                ? { ...x, sortOrder: e.target.valueAsNumber }
                                : x,
                            ),
                          )
                        }
                        required
                      />
                    </label>
                    <button
                      type="button"
                      className={styles.linkDanger}
                      disabled={busy}
                      onClick={() =>
                        onChange(rows.filter((x) => x.assetId !== row.assetId))
                      }
                    >
                      Убрать из состава
                    </button>
                  </div>
                ) : (
                  <p>
                    {row.displayName} · позиция {row.sortOrder} · сохранится без
                    изменений (в этом разделе редактируются паспорта).
                  </p>
                )}
                {existing && (
                  <p className={styles.muted}>
                    {rightsStatus[existing.publicationRightsStatus]}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className={styles.empty}>
          <strong>Состав черновика пуст</strong>
          <p>
            Добавьте паспорт из списка оригиналов ниже. Это ещё не публикация.
          </p>
        </div>
      )}
      {dirty && (
        <p className={styles.warning} role="status">
          Есть несохранённые изменения состава. Сохраните их вручную.
        </p>
      )}
      {!valid && (
        <p className={styles.error} role="alert">
          Укажите непустое название без разметки или ссылок и уникальную целую
          позицию каждого документа.
        </p>
      )}
      <div className={styles.actions}>
        <button
          disabled={busy || !dirty || !valid}
          type="button"
          onClick={onSave}
        >
          Сохранить состав черновика
        </button>
      </div>
      <p className={styles.muted}>
        Удаление из состава меняет только черновик. Для прекращения доступа к
        оригиналу нужен отдельный отзыв.
      </p>
    </>
  );
}

export function PublicationForm({
  rows,
  assets,
  inputs,
  busy,
  ready,
  onChange,
  onPublish,
  hasMore,
}: {
  rows: RevisionDocument[];
  assets: Asset[];
  inputs: Record<string, RightsInput>;
  busy: boolean;
  ready: boolean;
  onChange: (id: string, value: RightsInput) => void;
  onPublish: () => void;
  hasMore: boolean;
}) {
  const mixed = rows.some((x) => x.kind !== 'PASSPORT');
  const missing = rows.some(
    (x) => !assets.some((a) => a.assetId === x.assetId),
  );
  const blocked = rows.some(
    (x) =>
      x.status !== 'ELIGIBLE' ||
      assets.find((a) => a.assetId === x.assetId)?.status !== 'ELIGIBLE',
  );
  if (!rows.length)
    return (
      <p className={styles.muted}>
        Документов для V2-решения нет. Пустая редакция публикуется в обычном
        рабочем месте товаров.
      </p>
    );
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && ready) onPublish();
      }}
      aria-labelledby="rights-heading"
    >
      <h3 id="rights-heading">03 · Подтвердить права и опубликовать</h3>
      <div className={styles.warning}>
        Технический допуск не подтверждает права. Для каждой записи проверьте
        основание прав, укажите документ подтверждения и срок. Решение публикует
        всю редакцию товара.
      </div>
      {mixed && (
        <p role="status" className={styles.error}>
          В редакции есть документы других видов. В PASSPORT-разделе нельзя
          публиковать неполный набор.
        </p>
      )}
      {missing && (
        <p role="status" className={styles.warning}>
          {hasMore
            ? 'Загрузите остальные страницы оригиналов, чтобы увидеть все основания прав.'
            : 'Для части документов не найдены основания прав. Обновите данные.'}
        </p>
      )}
      {!missing && blocked && (
        <p role="status" className={styles.warning}>
          Не все оригиналы имеют действующий допуск. Публикация недоступна.
        </p>
      )}
      {rows.map((row) => {
        const asset = assets.find((a) => a.assetId === row.assetId),
          value = inputs[row.assetId] ?? blankRights();
        const change = (patch: Partial<RightsInput>) =>
          onChange(row.assetId, { ...value, ...patch });
        const disabled =
          busy ||
          mixed ||
          !asset ||
          asset.status !== 'ELIGIBLE' ||
          row.status !== 'ELIGIBLE';
        return (
          <fieldset
            className={`${styles.fields} ${styles.rights}`}
            key={row.assetId}
            disabled={disabled}
          >
            <legend>{row.displayName}</legend>
            <div className={`${styles.wide} ${styles.evidence}`}>
              <span>Основание прав из оригинала</span>
              <strong>{asset?.publicationRightsRef ?? 'Не загружено'}</strong>
              <Status status={row.status} />
            </div>
            <label className={styles.wide}>
              Ссылка на подтверждение прав (ID)
              <input
                required
                value={value.confirmationRef}
                onChange={(e) =>
                  change({ confirmationRef: e.target.value, confirmed: false })
                }
                maxLength={240}
                placeholder="CONFIRM.001"
                autoComplete="off"
              />
            </label>
            <label className={styles.wide}>
              Срок действия прав
              <select
                required
                value={value.rightsTerm}
                onChange={(e) =>
                  change({
                    rightsTerm: e.target.value as RightsInput['rightsTerm'],
                    deadline: '',
                    confirmed: false,
                  })
                }
              >
                <option value="">Выберите срок…</option>
                <option value="FINITE">До указанного момента (UTC)</option>
                <option value="PERPETUAL">Бессрочно</option>
              </select>
            </label>
            {value.rightsTerm === 'FINITE' && (
              <label className={styles.wide}>
                Дата и время окончания (UTC)
                <input
                  type="datetime-local"
                  step={60}
                  value={value.deadline}
                  onChange={(e) =>
                    change({ deadline: e.target.value, confirmed: false })
                  }
                  required
                />
                <small>
                  Указывайте время в UTC, не локальное время устройства.
                </small>
              </label>
            )}
            <label className={`${styles.check} ${styles.wide}`}>
              <input
                type="checkbox"
                checked={value.confirmed}
                onChange={(e) => change({ confirmed: e.target.checked })}
                required
              />
              Я проверил основание и подтверждаю права публикации этого
              оригинала на указанный срок.
            </label>
          </fieldset>
        );
      })}
      <button
        type="submit"
        className={styles.primary}
        disabled={busy || !ready}
      >
        Опубликовать редакцию с паспортами
      </button>
    </form>
  );
}

const auditLabels: Record<Audit['action'], string> = {
  'catalog.document.uploaded': 'Загрузка в карантин',
  'catalog.document.eligibility_finalized': 'Результат технической проверки',
  'catalog.document.draft_bound': 'Изменение состава',
  'catalog.document.publication_attested': 'Подтверждение прав и публикация',
  'catalog.document.revoked': 'Отзыв оригинала',
};
export function AuditPanel({
  page,
  busy,
  onLoad,
  onMore,
}: {
  page: Page<Audit> | null;
  busy: boolean;
  onLoad: () => void;
  onMore: () => void;
}) {
  return (
    <section className={styles.card} aria-labelledby="audit-heading">
      <div className={styles.cardHead}>
        <div>
          <p className={styles.caption}>Только по выбранному товару</p>
          <h2 id="audit-heading">История документов</h2>
        </div>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={onLoad}
        >
          {page ? 'Обновить историю' : 'Показать историю'}
        </button>
      </div>
      {!page ? (
        <p className={styles.muted}>
          История загружается только по запросу сотрудника.
        </p>
      ) : page.data.length ? (
        <ul className={styles.audit}>
          {page.data.map((e) => (
            <li key={e.eventId}>
              <strong>{auditLabels[e.action] ?? e.action}</strong>
              <span className={styles.muted}>
                {displayTime(e.occurredAt)} ·{' '}
                {e.actorKind === 'STAFF' ? 'Сотрудник' : 'Система'}
                {e.actorId ? ` · ${e.actorId.slice(0, 8)}` : ''}
              </span>
              <span
                className={`${styles.badge} ${e.outcome === 'SUCCESS' ? styles.good : styles.bad}`}
              >
                {e.outcome === 'SUCCESS'
                  ? 'Выполнено'
                  : e.outcome === 'DENIED'
                    ? 'Отказ'
                    : 'Ошибка'}{' '}
                · {e.reasonCode}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>Нет событий.</div>
      )}
      {page?.meta.nextCursor && (
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={onMore}
        >
          Показать ещё события
        </button>
      )}
    </section>
  );
}
