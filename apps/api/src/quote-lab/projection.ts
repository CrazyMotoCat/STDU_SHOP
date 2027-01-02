import type {
  LabDraft,
  PublicLine,
  PublicQuote,
  PublicSection,
} from './types.js';

/** Safe, constant diagnostics only. Never echo a fixture or a source identifier. */
export class QuoteProjectionError extends Error {
  constructor() {
    super('QUOTE_PROJECTION_INVALID');
    this.name = 'QuoteProjectionError';
  }
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new QuoteProjectionError();
}

function minor(value: string): bigint {
  ensure(typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value));
  return BigInt(value);
}

function unique(values: readonly string[]): Set<string> {
  const keys = new Set(values);
  ensure(keys.size === values.length && !keys.has(''));
  return keys;
}

function money(base: bigint, tax: bigint) {
  return {
    baseMinor: base.toString(),
    taxMinor: tax.toString(),
    totalMinor: (base + tax).toString(),
  };
}

/**
 * The sole private -> recipient boundary. Copy individual allowed scalars only.
 * An aggregate-only section has no public lines, not merely hidden DOM rows.
 * Sales line amounts are already rounded extended amounts, not unit prices.
 */
export function projectQuote(
  draft: LabDraft,
  revisionId: string,
  number: number,
): PublicQuote {
  const { calculation, seller, presentation } = draft;
  ensure(revisionId && Number.isSafeInteger(number) && number > 0);
  ensure(
    calculation.ready === true &&
      calculation.sellerId === seller.id &&
      calculation.sellerProfileVersion === seller.profileVersion &&
      calculation.technicalRevisionId === draft.technicalRevisionId &&
      calculation.currency === 'DST' &&
      calculation.scale === 2,
  );
  ensure(['LINE', 'SUMMARY', 'MIXED'].includes(presentation));
  ensure(
    draft.sections.length > 0 &&
      draft.parts.length > 0 &&
      calculation.lines.length > 0,
  );
  const sectionIds = unique(draft.sections.map((s) => s.id));
  const details = unique(draft.detailSectionIds);
  ensure(
    [...details].every((id) => sectionIds.has(id)) &&
      (presentation === 'MIXED'
        ? details.size > 0 && details.size < sectionIds.size
        : details.size === 0),
  );
  unique(draft.parts.map((p) => p.id));
  const parts = draft.parts.map((p) => {
    ensure(p.sectionIds.length > 0);
    return { id: p.id, sectionIds: [...p.sectionIds] };
  });
  const partition = unique(parts.flatMap((p) => p.sectionIds));
  ensure(
    partition.size === sectionIds.size &&
      [...partition].every((id) => sectionIds.has(id)),
  );

  const sums = new Map(
    draft.sections.map((s) => [
      s.id,
      { base: 0n, tax: 0n, lines: [] as PublicLine[] },
    ]),
  );
  unique(calculation.lines.map((l) => l.id));
  let base = 0n;
  let tax = 0n;
  for (const l of calculation.lines) {
    const s = sums.get(l.sectionId);
    ensure(s);
    ensure(
      l.baseMinor !== null &&
        l.taxMinor !== null &&
        l.totalMinor !== null &&
        l.internalCostMinor !== null,
    );
    const lineBase = minor(l.baseMinor);
    const lineTax = minor(l.taxMinor);
    ensure(lineBase + lineTax === minor(l.totalMinor));
    s.base += lineBase;
    s.tax += lineTax;
    if (presentation === 'LINE' || details.has(l.sectionId)) {
      s.lines.push({
        id: l.id,
        title: l.title,
        quantity: l.quantity,
        unit: l.unit,
        baseMinor: l.baseMinor,
        taxMinor: l.taxMinor,
        totalMinor: l.totalMinor,
      });
    }
    base += lineBase;
    tax += lineTax;
  }
  const sections: PublicSection[] = draft.sections.map(({ id, title }) => {
    const s = sums.get(id);
    ensure(s);
    return {
      id,
      title,
      detail: presentation === 'LINE' || details.has(id),
      lines: s.lines,
      ...money(s.base, s.tax),
    };
  });
  return {
    revisionId,
    revisionNo: number,
    seller: {
      name: seller.name,
      bankDetails: seller.bankDetails,
      taxLabel: seller.taxLabel,
    },
    expiresAt: draft.expiresAt,
    currency: calculation.currency,
    scale: calculation.scale,
    presentation,
    terms: draft.terms,
    parts,
    sections,
    totals: money(base, tax),
  };
}

const escapes: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function h(text: string): string {
  return text.replace(/[&<>"']/g, (c) => escapes[c]!);
}

const groupDigits = new Intl.NumberFormat('ru-RU', {
  useGrouping: true,
  maximumFractionDigits: 0,
});

/** Render two minor places without ever converting a monetary amount to Number. */
function amount(value: string) {
  const x = minor(value);
  return `${groupDigits.format(x / 100n)},${(x % 100n).toString().padStart(2, '0')}`;
}

const displayDate = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'long',
  timeStyle: 'medium',
  timeZone: 'UTC',
});

const viewLabel = {
  LINE: 'По позициям',
  SUMMARY: 'Сводно по разделам',
  MIXED: 'С выборочной детализацией',
} as const;

// No remote fonts, images, tracking or page-dependent print assets.
const documentCss = `
:root{color-scheme:light;--ink:#172e31;--muted:#415d60;--line:#c5d6d4;--accent:#086861;--cream:#f6f7f3}
*{box-sizing:border-box}html{font:100%/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}body{margin:0;background:#e8eeeb;color:var(--ink);overflow-wrap:anywhere}button,textarea{font:inherit}button,a{touch-action:manipulation}
a{color:var(--accent);text-underline-offset:.18em}a:focus-visible,button:focus-visible,textarea:focus-visible{outline:3px solid #aa5708;outline-offset:3px}
.skip{position:absolute;left:1rem;top:0;background:white;z-index:2;transform:translateY(-160%)}.skip:focus{transform:none}
.sheet{max-width:66rem;margin:2.5rem auto;background:white;border:1px solid var(--line);border-radius:1rem;overflow:clip}
.mast{padding:1rem clamp(1.1rem,5vw,3.8rem);display:flex;align-items:center;justify-content:space-between;gap:1em;background:#173a3b;color:white;font-size:.81rem}
.wordmark{font-weight:780;letter-spacing:.12em}.labtag{border-left:3px solid #eda550;padding-left:.65em;font-weight:650}
main{padding:clamp(1.15rem,4vw,3rem) clamp(1.1rem,5vw,3.8rem) 2rem}.eyebrow,.overline{font-size:.77rem;letter-spacing:.1em;text-transform:uppercase;font-weight:750;color:var(--accent);margin:0 0 .45rem}
h1,h2,h3,h4,p{margin:0}h1{font-size:clamp(2rem,4.2vw,3.7rem);line-height:1.04;letter-spacing:-.043em;max-width:17ch}h2{font-size:clamp(1.3rem,2.4vw,1.8rem);line-height:1.2;letter-spacing:-.025em}h3{font-size:1.12rem}h4{font-size:1rem}
.intro{margin:1rem 0 1.7rem;color:var(--muted);max-width:58ch}.summary{display:grid;grid-template-columns:1.3fr minmax(0,1fr);gap:1.3rem;align-items:center;padding:1.25rem 1.45rem;border:1px solid #94b5af;border-left:5px solid var(--accent);background:#eff6f2;border-radius:.45rem}.grand{display:block;font-size:clamp(1.75rem,4vw,2.8rem);font-weight:740;line-height:1.12;font-variant-numeric:tabular-nums;letter-spacing:-.04em}.grand small{font-size:.52em;font-weight:700;letter-spacing:0}
dl{margin:0}dt{font-weight:500;color:var(--muted)}dd{margin:0;font-weight:650}.stats>div,.subtotals>div{display:flex;justify-content:space-between;gap:1rem}.stats>div+div{margin-top:.25em}.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1rem;margin:1.5rem 0 2.2rem}.facts dt,.info dt{font-size:.84rem;margin-bottom:.17rem}
.parts{border-top:1px solid var(--line);padding-top:1.5rem}.part{margin:1.65rem 0}.part-title{display:flex;gap:.7rem;align-items:baseline}.index{font:700 .88rem/1.3 ui-monospace,monospace;color:var(--accent);background:#e5efeb;padding:.23rem .45rem;border-radius:.25rem}
.section{margin:1rem 0 1.35rem}.section h4{margin-bottom:.45rem}table{border-collapse:collapse;table-layout:auto;width:100%;margin:.5rem 0 .7rem;font-size:.9rem}th,td{text-align:right;vertical-align:top;padding:.45rem .45rem;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}thead th{background:#edf2ef;font-weight:650}th:first-child{text-align:left}tbody th{font-weight:550;min-width:9rem}
.subtotals{display:flex;flex-wrap:wrap;gap:.2rem 1.35rem;justify-content:flex-end;font-size:.86rem}.subtotals>div{gap:.4rem}.part-note,.hint,.footer{color:var(--muted);font-size:.9rem}
.info{background:var(--cream);padding:1.15rem 1.3rem;border:1px solid var(--line);border-radius:.45rem}.info dl{display:grid;gap:1rem;margin-top:.85rem}.info dd{font-weight:500;white-space:pre-line}.actions{display:flex;align-items:center;flex-wrap:wrap;gap:.65rem;margin-top:1rem}.actions button,.download{font-weight:650;padding:.55rem .85rem;border:1px solid var(--accent);border-radius:.35rem;color:var(--accent);background:white;cursor:pointer;text-decoration:none}.actions button.primary{background:var(--accent);color:white}.actions button:disabled{opacity:.55;cursor:not-allowed}.download{display:inline-block;margin-top:1rem}
.feedback{margin-top:2rem;padding-top:1.5rem;border-top:1px solid var(--line)}.feedback .hint{margin:.5rem 0 1rem}.feedback fieldset{margin:0;padding:0;border:0;min-width:0}.feedback label{display:block;font-weight:650;margin-bottom:.35rem}.feedback textarea{width:100%;max-width:40rem;min-height:5rem;resize:vertical;border:1px solid #7e9a98;border-radius:.35rem;padding:.65rem;background:white;color:var(--ink)}.status{min-height:1.5em;margin-top:.65rem;font-weight:620}.footer{margin-top:1.5rem}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}[hidden]{display:none!important}
@media screen and (max-width:46rem){.sheet{margin:0;border:0;border-radius:0}.facts{grid-template-columns:1fr 1fr}.summary{grid-template-columns:1fr;gap:.8rem}.stats{max-width:27rem}.subtotals{justify-content:flex-start}.mast{align-items:flex-start}}
@media screen and (max-width:39rem){.facts{grid-template-columns:1fr;gap:.65rem}.subtotals{display:grid;grid-template-columns:1fr}.section thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}.section table,.section tbody,.section tr,.section tbody th{display:block}.section tr{padding:.5rem 0;border-top:1px solid var(--line)}.section tbody th{padding:0 0 .25rem;border:0}.section td{display:grid;grid-template-columns:minmax(5rem,1fr) minmax(0,1fr);gap:.5rem;border:0;padding:.1rem 0}.section td:before{content:attr(data-label);text-align:left;color:var(--muted)}.mast{font-size:.74rem;gap:.5rem}}
@page{size:A4;margin:13mm 14mm 16mm}@media print{html{font-size:10pt}body{background:white;color:#162625}.sheet{margin:0;max-width:none;border:0;border-radius:0;overflow:visible}.mast{background:white;color:#162625;border-bottom:1px solid #9db8b3;padding:.3rem 0 .75rem}.labtag{border-color:#627875}main{padding:1.15rem 0 0}h1{font-size:2.5rem}.intro{margin:.6rem 0 1.15rem}.summary{padding:1rem;break-inside:avoid}.facts{margin:1rem 0 1.1rem}.part{margin:1.1rem 0}.part-title,h2,h3,h4{break-after:avoid}.section{margin:.6rem 0 1rem}thead{display:table-header-group}tr,.subtotals,.info>dl>div{break-inside:avoid}.screen-only{display:none!important}.info,.summary{background:white}.footer{font-size:.77rem}.info{margin-top:.7rem}}
`;

function sectionMarkup(section: PublicSection) {
  const rows = section.detail
    ? `<table><caption class="sr">Позиции раздела «${h(section.title)}», суммы в DST</caption><thead><tr><th scope="col">Позиция</th><th scope="col">Количество</th><th scope="col">Без налога</th><th scope="col">Налог</th><th scope="col">Всего</th></tr></thead><tbody>${section.lines.map((l) => `<tr><th scope="row">${h(l.title)}</th><td data-label="Количество">${h(l.quantity)} ${h(l.unit)}</td><td data-label="Без налога">${amount(l.baseMinor)}</td><td data-label="Налог">${amount(l.taxMinor)}</td><td data-label="Всего">${amount(l.totalMinor)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="part-note">Сводный раздел, без детализации позиций.</p>';
  const sums = `<dl class="subtotals"><div><dt>Без налога</dt><dd>${amount(section.baseMinor)}</dd></div><div><dt>Налог</dt><dd>${amount(section.taxMinor)}</dd></div><div><dt>Итого по разделу</dt><dd>${amount(section.totalMinor)} DST</dd></div></dl>`;
  return `<section class="section"><h4>${h(section.title)}</h4>${rows}${sums}</section>`;
}

const feedbackForm = `<section class="feedback screen-only" aria-labelledby="feedback-title"><h2 id="feedback-title">Ответить на предложение</h2><p class="hint" id="feedback-hint">Отклик останется в тестовом контуре. Он не подтверждает сделку и не создаёт заказ.</p><form id="quote-feedback" method="post" aria-describedby="feedback-hint"><fieldset disabled><legend class="sr">Отправить отклик</legend><label for="feedback-message">Комментарий (необязательно)</label><textarea id="feedback-message" maxlength="500" rows="3" autocomplete="off"></textarea><div class="actions"><button type="submit" class="primary" name="kind" value="INTEREST">Выразить интерес</button><button type="submit" name="kind" value="REVISION_REQUESTED">Запросить изменения</button></div></fieldset></form><p id="feedback-status" class="status" role="status" aria-live="polite"></p><noscript><p>Чтобы отправить отклик, включите JavaScript.</p></noscript></section>`;

/** Served locally as a static asset. No quote, actor, token or provider config is embedded. */
export const PUBLIC_QUOTE_JS = String.raw`
(() => {
  'use strict';
  const page = /^\/quote\/([A-Za-z0-9_-]{1,128})\/?$/.exec(location.pathname);
  const form = document.getElementById('quote-feedback');
  const box = form?.querySelector('fieldset');
  const message = document.getElementById('feedback-message');
  const status = document.getElementById('feedback-status');
  const pdf = document.getElementById('quote-pdf');
  if (!page || !pdf) return;
  pdf.href = '/quote/' + page[1] + '/pdf'; pdf.hidden = false;
  if (!form || !box || !message || !status || typeof crypto.randomUUID !== 'function') return;
  const endpoint = '/api/public/quotes/' + page[1] + '/feedback';
  form.action = endpoint;
  box.disabled = false;
  let attempt = null;
  let busy = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const kind = event.submitter?.value;
    if (kind !== 'INTEREST' && kind !== 'REVISION_REQUESTED') return;
    const note = message.value.trim();
    if (!attempt || attempt.kind !== kind || attempt.note !== note) {
      attempt = {kind, note, id: crypto.randomUUID(), sent: false};
    }
    if (attempt.sent) { status.textContent = 'Этот отклик уже записан.'; return; }
    busy = true; box.disabled = true;
    form.setAttribute('aria-busy', 'true');
    status.textContent = 'Отправляем отклик…';
    let inactive = false;
    try {
      const result = await fetch(endpoint, {
        method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'omit',
        cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000),
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ eventId: attempt.id, kind, ...(note ? { message: note } : {}) }),
      });
      if (result.ok) {
        attempt.sent = true;
        status.textContent = kind === 'INTEREST' ? 'Интерес отмечен. Заказ не создан.' : 'Запрос изменений записан.';
      } else if (result.status === 404) {
        inactive = true; pdf.hidden = true; pdf.removeAttribute('href');
        status.textContent = 'Ссылка больше недоступна. Отклик не подтверждён.';
      } else if (result.status === 409) {
        status.textContent = 'Отклик не подтверждён из-за конфликта. Обновите страницу.';
      } else {
        status.textContent = 'Отправка не подтверждена. Проверьте текст и повторите.';
      }
    } catch { status.textContent = 'Подтверждения нет. Можно повторить тот же отклик.'; }
    finally { busy = false; box.disabled = inactive; form.removeAttribute('aria-busy'); }
  });
})();`;

function documentMarkup(q: PublicQuote, interactive: boolean) {
  ensure(
    Number.isSafeInteger(q.revisionNo) &&
      q.revisionNo > 0 &&
      q.currency === 'DST' &&
      q.scale === 2,
  );
  const sections = new Map(q.sections.map((s) => [s.id, s]));
  const parts = q.parts
    .map((p, index) => {
      const content = p.sectionIds
        .map((id) => {
          const s = sections.get(id);
          ensure(s);
          return sectionMarkup(s);
        })
        .join('');
      return `<article class="part"><div class="part-title"><span class="index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><h3>Часть ${index + 1}</h3></div>${content}</article>`;
    })
    .join('');
  const expiry = displayDate.format(new Date(q.expiresAt));
  const script = interactive
    ? '<script defer src="/quote-lab-public.js"></script>'
    : '';
  const skip = interactive
    ? '<a href="#proposal" class="skip screen-only">Перейти к предложению</a>'
    : '';
  const pdf = interactive
    ? '<a class="download screen-only" id="quote-pdf" hidden>Скачать PDF</a>'
    : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>Коммерческое предложение №${q.revisionNo} · STDU SHOP</title><style>${documentCss}</style>${script}</head><body>${skip}<div class="sheet"><header class="mast"><span class="wordmark">STDU / SHOP</span><span class="labtag">Тестовый контур</span></header><main id="proposal"><p class="eyebrow">Предложение · версия ${q.revisionNo}</p><h1>Коммерческое предложение №${q.revisionNo}</h1><p class="intro">Демонстрационное предложение на синтетических данных. Это не счёт для оплаты.</p>
<section class="summary" aria-label="Итоговая стоимость"><div><p class="overline">Итого с налогом</p><strong class="grand">${amount(q.totals.totalMinor)} <small>DST</small></strong></div><dl class="stats"><div><dt>Без налога</dt><dd>${amount(q.totals.baseMinor)}</dd></div><div><dt>Налог</dt><dd>${amount(q.totals.taxMinor)}</dd></div></dl></section>
<dl class="facts"><div><dt>Продавец</dt><dd>${h(q.seller.name)}</dd></div><div><dt>Действует до</dt><dd><time datetime="${h(q.expiresAt)}">${h(expiry)} UTC</time></dd></div><div><dt>Представление</dt><dd>${h(viewLabel[q.presentation])}</dd></div></dl>
<section class="parts" aria-labelledby="scope"><p class="eyebrow">Состав</p><h2 id="scope">Предмет предложения</h2>${parts}</section><section class="info" aria-labelledby="terms"><h2 id="terms">Реквизиты и условия</h2><dl><div><dt>Реквизиты продавца</dt><dd>${h(q.seller.bankDetails)}</dd></div><div><dt>Налоговый профиль</dt><dd>${h(q.seller.taxLabel)}</dd></div><div><dt>Условия предложения</dt><dd>${h(q.terms)}</dd></div></dl></section>${pdf}${interactive ? feedbackForm : ''}
<footer class="footer">Идентификатор версии: ${h(q.revisionId)} · Все суммы в условной валюте DST.</footer></main></div></body></html>`;
}

export function renderPublicQuoteHtml(quote: PublicQuote): string {
  return documentMarkup(quote, true);
}

export function renderQuotePrintHtml(quote: PublicQuote): string {
  return documentMarkup(quote, false);
}
