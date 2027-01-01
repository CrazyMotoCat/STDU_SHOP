'use client';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import {
  InquiryOfferComparison,
  ScopedOffers,
  useSnapshot,
} from './inquiry-offer-comparison';
import type { ComparisonPage } from './offer-comparison';
import {
  amountOf,
  availableInquiries,
  availableInquiryPath,
  basePath,
  confirmedRun,
  confirmFileRow,
  coordinate,
  currentPlan,
  fileRows,
  retainedRuns,
  requiredPlan,
  PlanUnavailable,
  type Profile,
  type Read,
  type FileRow,
} from './extracted-comparison-context';
import w from './workspace.module.css';
import css from './inquiry-offer-comparison.module.css';

type Input = {
  read: Read;
  readOffers: (path: string) => Promise<ComparisonPage>;
  pdfEnabled: boolean;
};
export function InquiryFileMode(props: Input) {
  const [file, setFile] = useState(false);
  const focusMode = useRef(false);
  const switchTo = (v: boolean) => {
    if (v !== file) {
      focusMode.current = true;
      setFile(v);
    }
  };
  const mode = (
    <div role="group" aria-label="Источник строки" className={css.modeLine}>
      {[false, true].map((f) => (
        <button
          type="button"
          key={String(f)}
          aria-pressed={file === f}
          className={file === f ? w.primary : w.secondary}
          ref={(el) => {
            if (el && file === f && focusMode.current) {
              el.focus();
              focusMode.current = false;
            }
          }}
          onClick={() => switchTo(f)}
        >
          {f ? 'Из файла' : 'Прямая строка'}
        </button>
      ))}
      <span className={css.isolationTag}>Изолированный TEST-профиль</span>
    </div>
  );
  return file ? (
    <FileComparison {...props} mode={mode} />
  ) : (
    <InquiryOfferComparison
      read={props.read}
      readOffers={props.readOffers}
      sourceMode={mode}
    />
  );
}
function FileComparison({ mode, ...p }: Input & { mode: ReactNode }) {
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((v) => v + 1), []);
  return (
    <section className={w.card} aria-labelledby="src07-file-title">
      <div className={w.sectionHeading}>
        <div>
          <p className={w.eyebrow}>СОПОСТАВЛЕНИЕ ВРУЧНУЮ · М3</p>
          <h2 id="src07-file-title">Предложения для строки заявки</h2>
        </div>
      </div>
      {mode}
      <p className={w.muted}>
        Выберите исходную строку, затем сравните предложения без связи с
        каталогом. Выбор поставщика не сохраняется.
      </p>
      <FileForm key={refresh} {...p} reload={reload} />
    </section>
  );
}
type Selection = {
  inquiry: string;
  profile: Profile | '';
  run: string;
  plan: string;
  row: FileRow | null;
  open: boolean;
  attempt?: number;
  lost: boolean;
};
const empty: Selection = {
  inquiry: '',
  profile: '',
  run: '',
  plan: '',
  row: null,
  open: false,
  lost: false,
};
const short = (u: string) => '…' + u.slice(-8);
const openedAt = (s: string) => {
  const t = Date.parse(s);
  return Number.isFinite(t)
    ? new Intl.DateTimeFormat('ru-RU', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC',
      }).format(t) + ' UTC'
    : 'время не подтверждено';
};
const guarded =
  (read: Read, live: () => boolean): Read =>
  async (path) => {
    if (!live()) throw new Error('Проверка устарела.');
    const result = await read(path);
    if (!live()) throw new Error('Проверка устарела.');
    return result;
  };
function Field({
  label,
  value,
  placeholder,
  items,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  items: { value: string; title: string }[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span>{label}</span>
      <select
        aria-label={label}
        disabled={disabled || items.length === 0}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{placeholder}</option>
        {items.map((o) => (
          <option key={o.value} value={o.value}>
            {o.title}
          </option>
        ))}
      </select>
    </label>
  );
}
function FileForm({
  read,
  readOffers,
  pdfEnabled,
  reload,
}: Input & { reload: () => void }) {
  const [selection, set] = useState<Selection>(empty);
  const [queueCursors, setQueueCursors] = useState<string[]>([]);
  const [runCursors, setRunCursors] = useState<string[]>([]);
  const queueCursor = queueCursors.at(-1) ?? null,
    runCursor = runCursors.at(-1) ?? null;
  const queue = useSnapshot(
    useCallback(
      async () =>
        availableInquiries(await read(availableInquiryPath(queueCursor))),
      [queueCursor, read],
    ),
  );
  const options = queue.phase === 'ready' ? queue.value.options : [];
  const inquiry = options.find((i) => i.id === selection.inquiry);
  const profile =
    inquiry &&
    selection.profile &&
    !(selection.profile === 'pdf' && !pdfEnabled)
      ? selection.profile
      : null;
  const base = inquiry && profile ? basePath(inquiry.id, profile) : null;
  const runs = useSnapshot(
    useCallback(
      async () =>
        base && profile
          ? retainedRuns(
              await read(
                base + '?limit=50' + (runCursor ? '&after=' + runCursor : ''),
              ),
              profile,
              runCursor,
            )
          : null,
      [base, profile, read, runCursor],
    ),
  );
  const page = runs.phase === 'ready' ? runs.value : null;
  const selected = page?.items.find((i) => i.value.runId === selection.run);
  const snapshot = useSnapshot(
    useCallback(
      async (live: () => boolean) => {
        if (!base || !selected) return null;
        const get = guarded(read, live);
        const source = await confirmedRun(get, base, selected);
        return { source, head: await currentPlan(get, base, source) };
      },
      [read, base, selected],
    ),
  );
  const plan =
    snapshot.phase === 'ready' && !selection.lost ? snapshot.value : null;
  const picked = plan && plan.head.id === selection.plan ? plan : null;
  const rows = useSnapshot(
    useCallback(
      async (live: () => boolean) =>
        picked && base
          ? fileRows(guarded(read, live), base, picked.source, picked.head)
          : null,
      [read, base, picked],
    ),
  );
  const items = rows.phase === 'ready' ? rows.value : null;
  const row = items?.find((i) => i === selection.row);
  const verify = useCallback(
    async (live: () => boolean) => {
      if (!base || !picked || !row) throw new Error(requiredPlan);
      await confirmFileRow(
        guarded(read, live),
        base,
        picked.source,
        picked.head,
        row,
      );
    },
    [read, base, picked, row],
  );
  const invalidate = useCallback(
    () =>
      set((now) =>
        now === selection
          ? { ...now, row: null, open: false, lost: true }
          : now,
      ),
    [selection],
  );
  function pages(which: 'queue' | 'run', cursor: string | null) {
    if (which === 'queue') {
      set(empty);
      setRunCursors([]);
      setQueueCursors((s) => (cursor ? [...s, cursor] : s.slice(0, -1)));
    } else {
      set({ ...empty, inquiry: selection.inquiry, profile: selection.profile });
      setRunCursors((s) => (cursor ? [...s, cursor] : s.slice(0, -1)));
    }
  }
  let notice = '';
  if (selection.lost) notice = requiredPlan;
  else if (queue.phase === 'error' || runs.phase === 'error')
    notice =
      'Не удалось подтвердить доступ к источникам. Сравнение недоступно.';
  else if (snapshot.phase === 'error' || rows.phase === 'error') {
    const e =
      snapshot.phase === 'error'
        ? snapshot.error
        : rows.phase === 'error'
          ? rows.error
          : null;
    notice =
      e instanceof PlanUnavailable
        ? e.message
        : 'Доступ к запуску, плану или строкам не подтверждён. Сравнение скрыто.';
  } else if (queue.phase === 'ready' && !options.length)
    notice = 'На этой странице доступных заявок нет.';
  else if (page && !page.items.length)
    notice = 'На этой странице нет завершённых запусков разрешённого профиля.';
  else if (items && !items.length)
    notice =
      'В текущем плане нет строк с разобранным артикулом без точных кандидатов. Выберите другой запуск.';
  const load =
    queue.phase === 'loading' ||
    (base && runs.phase === 'loading') ||
    (selected && snapshot.phase === 'loading') ||
    (picked && rows.phase === 'loading');
  const next = queue.phase === 'ready' ? queue.value.next : null;
  return (
    <>
      <div className={css.source}>
        <div className={css.step}>
          <span aria-hidden="true">1</span>
          <h3>Заявка и извлечённая спецификация</h3>
        </div>
        <p className={w.muted}>
          Только уже завершённые извлечения в доступных тестовых заявках. Здесь
          не запускаем обработку файлов.
        </p>
        <div className={css.fileFields}>
          <Field
            label="Номер доступной заявки"
            placeholder="Выберите заявку"
            value={inquiry?.id ?? ''}
            items={options.map((o) => ({
              value: o.id,
              title: o.publicReference,
            }))}
            onChange={(inquiry) => {
              setRunCursors([]);
              set({ ...empty, inquiry });
            }}
          />
          <Field
            label="Профиль источника"
            placeholder="Выберите источник"
            value={profile ?? ''}
            disabled={!inquiry}
            items={[
              { value: 'csv', title: 'CSV · изолированный v1' },
              ...(pdfEnabled
                ? [{ value: 'pdf', title: 'PDF-TEXT-1 · sealed synthetic' }]
                : []),
            ]}
            onChange={(p) => {
              setRunCursors([]);
              set({
                ...empty,
                inquiry: selection.inquiry,
                profile: p === 'csv' || (p === 'pdf' && pdfEnabled) ? p : '',
              });
            }}
          />
          <Field
            label="Завершённый запуск"
            placeholder="Выберите запуск"
            value={selected?.value.runId ?? ''}
            items={
              page?.items.map((r) => ({
                value: r.value.runId,
                title:
                  short(r.value.runId) +
                  ' · ' +
                  openedAt(r.value.createdAt) +
                  ' · завершён',
              })) ?? []
            }
            onChange={(run) =>
              set({
                ...empty,
                inquiry: selection.inquiry,
                profile: selection.profile,
                run,
              })
            }
          />
          <Field
            label="План сопоставления"
            placeholder="Выберите текущий план"
            value={picked?.head.id ?? ''}
            items={
              plan
                ? [
                    {
                      value: plan.head.id,
                      title:
                        'Редакция ' +
                        plan.head.version +
                        ' · ' +
                        short(plan.head.id) +
                        ' · текущая',
                    },
                  ]
                : []
            }
            onChange={(plan) =>
              set({
                ...empty,
                inquiry: selection.inquiry,
                profile: selection.profile,
                run: selection.run,
                plan,
              })
            }
          />
        </div>
        {picked && rows.phase !== 'error' && (
          <div className={css.planState} role="status">
            <strong>Текущий план подтверждён</strong>
            <span>Режим: только чтение</span>
            <span>Редакция {picked.head.version} · актуальная</span>
          </div>
        )}
        {load && (
          <p role="status" className={w.muted}>
            Загрузка доступных данных…
          </p>
        )}
        {page?.overlap && (
          <p role="status" className={css.blocked}>
            Запуск PDF с перекрывающимися потоками не участвует в сравнении.
            Требуется отдельная проверка.
          </p>
        )}
        {notice && (
          <p role="status" className={css.blocked}>
            {notice}
          </p>
        )}
        {next && queueCursors.includes(next) && (
          <p role="alert" className={css.blocked}>
            Сервер повторил страницу заявок. Перечитайте доступные данные.
          </p>
        )}
        <div className={css.links}>
          <button type="button" className={w.secondary} onClick={reload}>
            Перечитать доступные данные
          </button>
          {!!queueCursors.length && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => pages('queue', null)}
            >
              Предыдущая страница заявок
            </button>
          )}
          {next && !queueCursors.includes(next) && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => pages('queue', next)}
            >
              Следующая страница заявок
            </button>
          )}
          {!!runCursors.length && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => pages('run', null)}
            >
              Предыдущая страница запусков
            </button>
          )}
          {page?.next && (
            <button
              type="button"
              className={w.secondary}
              onClick={() => pages('run', page.next)}
            >
              Следующая страница запусков
            </button>
          )}
        </div>
      </div>
      {picked && items && items.length > 0 && (
        <div className={css.source}>
          <div className={css.step}>
            <span aria-hidden="true">2</span>
            <h3>Несопоставленная исходная строка</h3>
          </div>
          <p className={w.muted}>
            Доступны строки с разобранным артикулом, для которых в выбранном
            текущем плане нет точных кандидатов каталога.
          </p>
          <div className={css.limited}>
            <Field
              label="Позиция в извлечении"
              placeholder="Выберите строку"
              value={row?.ordinal.toString() ?? ''}
              items={items.map((i) => ({
                value: String(i.ordinal),
                title:
                  'Поз. ' +
                  i.ordinal +
                  ' · ' +
                  coordinate(i) +
                  ' · ' +
                  i.sku +
                  ' · ' +
                  amountOf(i),
              }))}
              onChange={(v) =>
                set({
                  ...selection,
                  row: items.find((i) => String(i.ordinal) === v) ?? null,
                  open: false,
                  lost: false,
                })
              }
            />
          </div>
          {row && (
            <div className={css.summary}>
              <div className={css.lineHead}>
                <span className={css.pill}>
                  {inquiry?.publicReference} · поз. {row.ordinal} · план v
                  {picked.head.version}
                </span>
                <strong>
                  {row.name?.trim()
                    ? row.name
                    : 'Наименование в результате не указано'}
                </strong>
              </div>
              <dl className={css.facts}>
                {[
                  ['Артикул из разбора', row.sku],
                  ['Количество', amountOf(row)],
                  ['Координата источника', coordinate(row)],
                  ['Состояние каталога', '0 точных кандидатов в плане'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <p className={css.readonlyTip}>
                Нужна ручная проверка; связи с каталогом нет. Это факт выбранной
                редакции плана, не подтверждение идентичности во всём каталоге.
              </p>
              <button
                className={w.primary}
                type="button"
                aria-expanded={selection.open}
                onClick={() =>
                  set({
                    ...selection,
                    open: true,
                    attempt: (selection.attempt ?? 0) + 1,
                  })
                }
              >
                Сравнить предложения без связи
              </button>
            </div>
          )}
        </div>
      )}
      {row && selection.open && (
        <ScopedOffers
          key={[
            base,
            selected?.value.runId,
            picked?.head.id,
            picked?.head.version,
            row.ordinal,
            row.sourceDigest,
            row.candidateDigest,
            selection.attempt,
          ].join(':')}
          verifySource={verify}
          invalidate={invalidate}
          readOffers={readOffers}
        />
      )}
    </>
  );
}
