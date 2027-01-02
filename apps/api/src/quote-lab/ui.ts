/** Self-contained staff surface for the opt-in quotation lab, never loaded by the production app. */
export const STAFF_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<title>Бюро предложений · STDU / M5</title><link rel="stylesheet" href="/quote-lab.css"><script defer src="/quote-lab-staff.js"></script></head>
<body><a class="skip" href="#work">Перейти к работе</a>
<header class="mast"><div class="wrap mast-in"><div class="brand"><b class="brand-mark" aria-hidden="true">S</b><span>STDU <small>SHOP / ENGINEERING</small></span></div><span class="lab-label">M5 · Тестовый контур</span></div></header>
<main id="work" class="wrap"><div class="intro"><div><p class="eyebrow">Рабочее место / 05</p><h1>Бюро предложений</h1><p class="lede">От технической редакции до тестовой ссылки на КП. Инженер и менеджер подтверждают каждый этап отдельно.</p></div><aside class="notice"><strong>Только демонстрационные данные</strong><span>Ни один документ здесь не отправляется клиенту. Валюта DST и реквизиты продавцов вымышлены.</span></aside></div>
<nav class="rail" aria-label="Разделы рабочего места"><a href="#access">01 <span>Доступ</span></a><a href="#editor">02 <span>Черновик</span></a><a href="#release">03 <span>Выдача</span></a><a href="#journal">04 <span>Журнал</span></a></nav>
<noscript><p class="notice">Для этого локального стенда нужен JavaScript. Ключи не вводились и не отправлялись.</p></noscript>
<div id="status" role="status" aria-live="polite" aria-atomic="true">Введите тестовый ключ нужной роли. Можно начать с любой роли.</div>
<section class="sheet" id="access" aria-labelledby="access-title"><div class="section-head"><div class="section-title"><span class="num">01</span><div><h2 id="access-title">Доступ и техническая основа</h2><p>Два разных ключа. Они остаются только в памяти этой вкладки.</p></div></div><button id="forget" type="button" class="quiet" disabled>Очистить сеанс</button></div>
<div class="roles"><article class="role-card"><p class="eyebrow">ENGINEER</p><h3>Инженер</h3><div class="role-entry"><label for="engineer-key">Тестовый ключ инженера</label><div class="combo"><input id="engineer-key" type="password" autocomplete="off" spellcheck="false" autocapitalize="none" disabled><button type="button" id="engineer-connect" disabled>Подключить</button></div></div><p id="engineer-state" class="muted">Ключ не введён.</p><div class="task-line"><span id="basis-state" class="badge">Основа не проверена</span><button type="button" id="basis-approve" disabled>Утвердить техчасть</button></div></article>
<article class="role-card"><p class="eyebrow">MANAGER</p><h3>Менеджер</h3><div class="role-entry"><label for="manager-key">Тестовый ключ менеджера</label><div class="combo"><input id="manager-key" type="password" autocomplete="off" spellcheck="false" autocapitalize="none" disabled><button type="button" id="manager-connect" disabled>Подключить</button></div></div><p id="manager-state" class="muted">Ключ не введён.</p><div class="task-line"><span id="manager-badge" class="badge">Нет доступа</span><button type="button" id="refresh" class="quiet" disabled>Обновить состояние</button></div></article></div></section>

<section class="sheet" id="editor" aria-labelledby="editor-title"><div class="section-head"><div class="section-title"><span class="num">02</span><div><h2 id="editor-title">Подготовка черновика</h2><p>Один продавец, один расчёт и один комплект разделов.</p></div></div><span id="draft-badge" class="badge">Нет черновика</span></div>
<p class="locked-hint" id="editor-lock">Для редактирования подключите менеджера.</p>
<fieldset id="editor-set" disabled><legend class="sr">Параметры черновика</legend><div class="picker"><label for="draft-select">Рабочий черновик</label><select id="draft-select"><option value="">Новый черновик</option></select><button id="draft-reload" type="button" class="quiet">Сбросить правки</button></div>
<div id="draft-warning" class="warning" role="alert" hidden></div>
<div class="form-grid"><div class="field"><label for="seller">Продавец и профиль</label><select id="seller" required></select><small id="seller-desc">Расчёт зависит от выбранного продавца.</small></div>
<div class="field"><label for="expiry">Действует до</label><input id="expiry" required placeholder="2030-06-30T18:00:00+10:00" spellcheck="false" autocapitalize="none" aria-describedby="expiry-hint"><small id="expiry-hint">Укажите дату, время с секундами и часовой пояс: Z или ±ЧЧ:ММ. Актуальность срока проверяет сервер.</small></div>
<div class="field"><label for="presentation">Представление КП</label><select id="presentation" required><option value="">Выберите формат</option><option value="LINE">Построчно</option><option value="SUMMARY">Сводно по разделам</option><option value="MIXED">Смешанный формат</option></select></div>
<div class="field"><label for="predecessor">Предыдущая редакция</label><select id="predecessor"><option value="">Нет, самостоятельное КП</option></select><small>Выбор не закрывает старую ссылку. Замена выполняется отдельно.</small></div></div>
<fieldset class="composition" id="procurement-set" disabled><legend>Источник закупки</legend><p class="muted">Для модуля управления выберите учебное предложение и объясните выбор. Закупочные цены и обоснование видны только сотрудникам.</p>
<div class="form-grid"><div class="field"><label for="procurement-offer">Предложение поставщика</label><select id="procurement-offer"><option value="">Выберите предложение</option></select></div>
<div class="field"><label for="procurement-reason">Почему выбран этот источник?</label><input id="procurement-reason" maxlength="256" autocomplete="off"></div></div>
<p id="procurement-current" class="muted" role="status">Сначала выберите продавца.</p><div class="action-row"><button type="button" id="procurement-select" disabled>Подтвердить выбор источника</button><button type="button" id="procurement-apply" hidden>Применить подтверждённый выбор к черновику</button></div></fieldset>
<fieldset class="composition"><legend>Разделы и части комплекта</legend><p class="muted">Впишите одинаковый код части, чтобы объединить разделы, или разные коды, чтобы разделить их. Каждый раздел входит ровно в одну часть.</p><div id="section-map"></div><small id="detail-hint">Настройка построчной детализации доступна в смешанном формате.</small></fieldset>
<div class="field"><label for="terms">Условия предложения</label><textarea id="terms" rows="3" maxlength="4096" required placeholder="Укажите условия только для этого тестового КП."></textarea></div>
<div id="saved-preview" class="saved-preview" hidden><div class="quote-total"><div><p class="eyebrow">Проверка перед утверждением</p><strong id="saved-label"></strong></div><b id="saved-total"></b></div><details id="saved-details"><summary>Проверить строки расчёта, срок и условия</summary><div id="saved-lines" class="records"></div></details><small>Показана последняя сохранённая версия, без несохранённых правок. Суммы строк уже учитывают количество.</small></div>
<div class="action-row"><button type="button" id="draft-save" class="primary">Сохранить черновик</button><button type="button" id="draft-approve" disabled>Утвердить версию</button><small id="draft-help">Утверждение фиксирует сохранённую версию. Оно не выдаёт ссылку.</small></div></fieldset></section>

<section class="sheet" id="release" aria-labelledby="release-title"><div class="section-head"><div class="section-title"><span class="num">03</span><div><h2 id="release-title">Редакция и выдача</h2><p>Ссылка и PDF относятся к одному неизменяемому снимку КП. Срок и доступность ссылки проверяет сервер.</p></div></div></div><p class="locked-hint" id="release-lock">После ручного утверждения здесь появится редакция для выдачи.</p>
<fieldset id="release-set" disabled><legend class="sr">Действия с редакцией</legend><div class="picker"><label for="revision-select">Утверждённая редакция</label><select id="revision-select"></select></div><div id="revision-summary" class="snapshot"></div>
<div class="action-row"><button type="button" id="issue" class="primary" disabled>Выдать весь комплект</button><button type="button" id="replace" disabled>Заменить предыдущую</button><button type="button" id="revoke" class="danger" disabled>Отозвать доступ</button><button type="button" id="archive-pdf" class="quiet" disabled>Скачать архивный PDF</button></div>
<div id="confirmation" class="warning" hidden><p id="confirmation-text"></p><div class="action-row"><button type="button" id="confirm-action" class="danger">Подтвердить</button><button type="button" id="cancel-action" class="quiet">Отмена</button></div></div>
<div id="issued" class="issued" hidden><p class="eyebrow">Выдан весь комплект</p><label for="issued-url">Ссылка получателя</label><input id="issued-url" readonly spellcheck="false" autocomplete="off"><div class="action-row"><a id="issued-link" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Открыть тестовое КП ↗</a><button type="button" id="copy-link" class="quiet">Скопировать ссылку</button></div><small>Ссылка предназначена только для этого стенда. Сервер проверяет срок и доступ при её открытии. Она показана сейчас и не восстанавливается из журнала. Никакого письма не отправлено.</small></div></fieldset></section>

<section class="sheet" id="journal" aria-labelledby="journal-title"><div class="section-head"><div class="section-title"><span class="num">04</span><div><h2 id="journal-title">Журнал и ответы</h2><p>История сохраняет точную редакцию; ответы получателя не создают заказ.</p></div></div></div><div class="journals">
<article><h3>История редакций</h3><div id="history" class="records"><p class="muted">Доступно менеджеру.</p></div></article><article><h3>Обратная связь</h3><div id="feedback" class="records"><p class="muted">Доступно менеджеру.</p></div></article></div><details id="audit-details"><summary>Журнал действий и выдач</summary><div id="audit" class="records"><p class="muted">Доступно менеджеру.</p></div></details></section></main>
<footer><div class="wrap"><b>STDU / Бюро предложений</b><span>Изолированный стенд M5 · без внешней отправки</span></div></footer></body></html>`;

export const STAFF_CSS = `
:root{color-scheme:light;--ink:#172a2c;--muted:#52666b;--green:#006965;--deep:#10282b;--line:#cbd6d5;--paper:#fbfcfa;--wash:#edf2ef;--warn:#7f420e;--shadow:0 6px 25px #152b2f09;font:16px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;color:var(--ink);background:#edf1ed}button,input,textarea,select{font:inherit;color:inherit}button,a,input,select,textarea,summary{touch-action:manipulation}button,a{font-weight:650}button,input,textarea,select{border:1px solid #93a6a6;border-radius:6px;min-height:44px;background:white}button{padding:.49rem .85rem;cursor:pointer;line-height:1.35}button:enabled:hover,.quiet:enabled:hover{background:#e2eeeb;border-color:#427472}button:disabled,fieldset:disabled :is(input,textarea,select,button){opacity:.61;cursor:not-allowed}fieldset:disabled{color:#455759}button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #b95518;outline-offset:3px}input,textarea,select{padding:.55rem .65rem;min-width:0;width:100%;max-width:100%}textarea{resize:vertical}a{color:var(--green)}[hidden]{display:none!important}.sr,.skip:not(:focus){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.skip:focus{position:absolute;background:white;padding:.75rem;z-index:5;left:1rem;top:1rem}
.wrap{width:min(1120px,100% - 48px);margin-inline:auto}.mast{background:var(--deep);color:#eaf4ed;border-bottom:3px solid #b3db75}.mast-in,footer .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-block:16px}.brand{display:flex;align-items:center;gap:11px;font:bold 1.02rem/1.16 ui-monospace,monospace;letter-spacing:.08em}.brand small{display:block;color:#a8c8c0;font:650 .61rem/1.7 ui-monospace,monospace;letter-spacing:.08em}.brand-mark{display:grid;place-items:center;width:34px;height:34px;border:1px solid #b7d9bb;border-radius:8px;color:#d4efa6;font-size:1.4rem}.lab-label,.badge,.num,.eyebrow,.rail>a{font-family:ui-monospace,Consolas,monospace}.lab-label{font-size:.77rem;letter-spacing:.035em;color:#d6e5d7}.intro{display:grid;grid-template-columns:1.8fr 1fr;gap:48px;align-items:end;padding-block:42px 25px}.eyebrow{margin:0 0 .45rem;font-weight:750;font-size:.73rem;letter-spacing:.11em;text-transform:uppercase;color:#136b63}.intro h1{margin:0;font-size:clamp(2.15rem,4.35vw,4.35rem);line-height:1.03;letter-spacing:-.055em}.lede{max-width:680px;margin:.8rem 0 0;font-size:1.05rem;color:#364f51}.notice{border-left:3px solid #55977e;padding:.3rem 0 .3rem 1rem;color:#405754;font-size:.89rem}.notice strong,.notice span{display:block}.notice strong{color:var(--ink);margin-bottom:.28rem}.rail{display:flex;flex-wrap:wrap;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.rail>a{font-size:.76rem;letter-spacing:.035em;padding:.7rem 1.5rem .7rem 0;text-decoration:none}.rail>a span{color:#375050;font-family:system-ui,sans-serif;font-size:.83rem}.rail>a:hover span{text-decoration:underline}#status{border-left:3px solid #2e7a70;background:#e0eae4;padding:.65rem .85rem;margin:16px 0;color:#174e43;font-size:.9rem;overflow-wrap:anywhere}#status[data-kind=bad],.warning{border-left:3px solid #ad661e;background:#fff2db;color:#60330d}.sheet{background:var(--paper);border:1px solid var(--line);border-radius:11px;box-shadow:var(--shadow);padding:clamp(17px,3vw,31px);margin:0 0 18px;scroll-margin-top:12px}.section-head,.section-title,.action-row,.combo,.task-line{display:flex;align-items:center;gap:11px}.section-head{justify-content:space-between;align-items:start;gap:14px;flex-wrap:wrap;margin-bottom:19px}.section-title{align-items:flex-start}.section-title h2,h3{margin:0;line-height:1.18}.section-title h2{font-size:clamp(1.3rem,2.4vw,1.8rem);letter-spacing:-.035em}.section-title p,.muted,.locked-hint{margin:.26rem 0;color:var(--muted);font-size:.88rem}.num{flex:none;padding:.13rem .38rem;background:#e2eae4;color:#23584e;border-radius:4px;font-size:.79rem;line-height:1.6;font-weight:700}.roles,.journals,.form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px}.role-card{min-width:0;border:1px solid var(--line);border-radius:8px;background:#f4f7f3;padding:16px}.role-card h3,.journals h3{font-size:1.14rem;margin-bottom:.8rem}.combo{gap:7px;align-items:stretch}.combo button{flex:none}.role-card>.muted{margin:.55rem 0 .9rem}.task-line{flex-wrap:wrap;justify-content:space-between}.badge{display:inline-block;font-size:.71rem;font-weight:700;letter-spacing:.025em;line-height:1.45;padding:.26rem .52rem;border:1px solid #b7cac4;background:#edf3ef;color:#395958;border-radius:99px;overflow-wrap:anywhere}.badge[data-ready=yes]{color:#145338;border-color:#74aa80;background:#e3f2db}.primary{background:#006560;color:white;border-color:#006560}.primary:enabled:hover{background:#074d4a;color:white}.quiet{background:transparent}.danger{color:#823c18;border-color:#bb9079}
fieldset{min-width:0;margin:0;padding:0;border:0}label,.composition legend{display:block;font-weight:660;font-size:.89rem;margin-bottom:.3rem}.field{min-width:0}.field small,.composition>small,.action-row small,.issued small{display:block;font-size:.78rem;color:var(--muted);line-height:1.45;margin-top:.32rem}.picker{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--wash);padding:12px;border-radius:7px;margin-bottom:16px}.picker label{margin:0}.picker select{width:auto;min-width:140px;flex:1;max-width:100%}.composition{border-block:1px solid var(--line);margin:18px 0;padding:10px 0 14px}.composition legend{padding-right:7px}.composition .muted{margin:0 0 8px}.map-row{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:12px;align-items:center;padding:9px 0;border-bottom:1px dashed #d9e1df}.map-row strong,.record,.snapshot,.notice,.locked-hint,select{overflow-wrap:anywhere}.map-row label{font-size:.78rem}.map-row .check{display:flex;align-items:center;gap:7px;font-size:.78rem;margin:0}.check input{width:20px;min-height:20px;height:20px;accent-color:var(--green);flex:none}.saved-preview{margin:16px 0;padding:13px;border:1px solid #b6cbc0;border-radius:6px;background:#edf4e9}.quote-total{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:end;gap:6px 12px}.quote-total p{margin:0}.quote-total b{font-size:1.28rem;color:#194e3f}.saved-preview small{display:block;color:var(--muted);font-size:.77rem}.saved-preview details{margin:.5rem 0}.action-row{flex-wrap:wrap;margin-top:16px}.action-row small{flex:1;min-width:min(100%,170px);margin:0}.locked-hint{border-left:2px solid #9db1ad;padding:.32rem .75rem;margin:.5rem 0 1rem}.warning,.issued{padding:12px 14px;margin:12px 0;border-radius:4px}.warning p,.issued p{margin:0 0 .5rem}.issued{background:#e4f0e2;border-left:3px solid #437a4b}.issued .action-row{margin:.6rem 0}.issued a{padding:.45rem 0}.issued input{font-family:ui-monospace,monospace;font-size:.83rem}.snapshot{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.snapshot dl{margin:0;padding:8px 10px;background:#f1f4ef;border-radius:4px;min-width:0}.snapshot dt{font-size:.72rem;color:var(--muted)}.snapshot dd{margin:2px 0 0;font-weight:650;white-space:pre-wrap;overflow-wrap:anywhere}.journals article{min-width:0}.records{display:grid;gap:8px}.record{border-left:2px solid #b9cfbf;background:#f0f4ef;padding:8px 11px;font-size:.84rem;white-space:pre-wrap}.record strong{display:block;font-size:.87rem}.record span{display:block;color:#465b59}.records>.muted{padding:.35rem 0}details{margin-top:16px;border-top:1px solid var(--line);padding-top:12px}summary{cursor:pointer;font-weight:650;margin-bottom:.6rem}footer{color:#556768;font-size:.78rem;padding-bottom:24px}footer .wrap{border-top:1px solid var(--line);flex-wrap:wrap}
@media(max-width:700px){.wrap{width:calc(100% - 28px)}.intro{grid-template-columns:1fr;gap:15px;padding-block:24px 18px}.roles,.journals,.form-grid{grid-template-columns:1fr}.section-head{gap:8px}.map-row{grid-template-columns:1fr 1fr;gap:6px 12px}.map-row>strong{grid-column:1/-1}.section-title{gap:7px}.rail>a{padding-right:1rem}.picker select{flex-basis:100%}.action-row small{flex-basis:100%}}
@media(max-width:380px){.wrap{width:calc(100% - 18px)}.sheet{padding:13px}.role-card{padding:11px}.snapshot{grid-template-columns:1fr}.combo{flex-wrap:wrap}.combo input{flex:1 1 130px}.lab-label{font-size:.66rem}.map-row{grid-template-columns:1fr}.rail>a{padding:.5rem .6rem .5rem 0}.section-title h2{font-size:1.22rem}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}@media(forced-colors:active){button,input,select,textarea,.badge,.sheet,.record,.notice,.warning,.issued,.num{border:1px solid CanvasText}button:disabled{color:GrayText}}
`;

export const STAFF_JS = String.raw`
(() => {
  'use strict';
  const by = (id) => document.getElementById(id);
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const modes = new Map([['LINE','Построчно'], ['SUMMARY','По разделам'], ['MIXED','Смешанный']]);
  const actions = new Map([['TECHNICAL_APPROVED','Утверждена техчасть'],['TECHNICAL_LINES_APPROVED','Зафиксированы технические строки'],['PROCUREMENT_SELECTED','Выбран источник закупки'],['DRAFT_PROCUREMENT_BOUND','Выбор закупки применён к черновику'],['DRAFT_CREATED','Создан черновик'],['DRAFT_UPDATED','Изменён черновик'],['REVISION_APPROVED','Утверждена редакция'],['ACCESS_ISSUED','Выдан весь комплект'],['ACCESS_REVOKED','Отозван доступ'],['REVISION_REPLACED','Редакция заменена'],['FEEDBACK_RECORDED','Записан ответ']]);
  const keys = {engineer:'', manager:''};
  let fixture = null, state = null, basis = null, busy = false, session = 0;
  let editor = {id:'',version:null,dirty:false,selectionId:''};
  let offers=[], selections=[], menuVersion=0;
  let rows = [], pending = null, shown = null, uncertain = false;
  const localDownloads = new Set();
  const setStatus = (s, bad = false) => {
    by('status').textContent = s;
    by('status').dataset.kind = bad ? 'bad' : 'ok';
  };
  const opt = (value, label) => {const o = el('option',label); o.value = value; return o;};
  const rev = (id) => state && state.revisions.find((r) => r.id === id);
  const draft = (id) => state && state.drafts.find((d) => d.id === id);
  const approvedVersion = (id, version) => state && state.revisions.find((r) => r.draftId === id && r.draftVersion === version);
  const revLabel = (r) => 'КП №' + r.number + ' · ' + r.snapshot.seller.name;
  const accessFor = (id) => state.accesses.find((a) => a.revisionId === id);
  const replacedBy = (id) => state.replacements.find((r) => r.previousRevisionId === id);
  function life(r) {
    if (replacedBy(r.id)) return 'Заменена';
    const a = accessFor(r.id);
    if (a && a.revokedAt) return 'Доступ отозван';
    return a ? 'Комплект выдан · срок проверяет сервер' : 'Утверждена, не выдана';
  }
  function showInstant(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? 'Время недоступно' : d.toLocaleString('ru-RU', {timeZone:'UTC',hour12:false}) + ' UTC';
  }
  function money(raw) {
    const s = String(raw);
    if (!/^-?\d+$/.test(s)) return 'Недоступно';
    const neg = s.startsWith('-');
    const digits = (neg ? s.slice(1) : s).padStart(3, '0');
    return (neg ? '−' : '') + digits.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,'\u00a0') + ',' + digits.slice(-2) + ' DST';
  }
  function warn(id, text) {
    const node=by(id);
    node.hidden = !text;
    node.textContent = text || '';
  }
  function fieldError(control, message) {
    control.setAttribute('aria-invalid','true');
    control.focus();
    const error = new Error(message); error.local = true; error.field = control; throw error;
  }
  function problem(message) {const error = new Error(message); error.local = true; throw error;}
  const lockDisconnected = () => !keys.manager || !fixture || !state;
  const selection = () => selections.find(s=>s.sellerId===by('seller').value);
  const priced = () => fixture?.calculations.some(c=>c.sellerId===by('seller').value&&c.ready===true);
  const choicePending = () => !!(by('procurement-offer').value || by('procurement-reason').value);
  const offerLabel = (o) => o.label+' · '+o.unitPrice+' '+o.currency+'/'+o.unit;
  function resetMenu() {
    const sellerId=by('seller').value;
    by('procurement-offer').replaceChildren(opt('','Выберите предложение'),...offers.filter(o=>o.sellerId===sellerId).map(o=>opt(o.offerRevisionId,offerLabel(o))));
    by('procurement-reason').value='';
    menuVersion=selection()?.version||0;
  }
  function paint() {
    const disconnected = lockDisconnected();
    for (const role of ['engineer','manager']) {
      by(role+'-key').disabled = busy || !!keys[role];
      by(role+'-connect').disabled = busy || !!keys[role];
      by(role+'-state').textContent = keys[role] ? (role === 'engineer' ? 'Ключ принят. Право инженера проверяется при утверждении.' : 'Менеджер подключён к тестовому контуру.') : 'Ключ не введён.';
    }
    by('forget').disabled = busy || (!keys.engineer && !keys.manager && !by('engineer-key').value && !by('manager-key').value);
    by('basis-state').textContent = basis === null ? 'Основа не проверена' : basis ? 'Техчасть утверждена' : 'Ждёт решения инженера';
    by('basis-state').dataset.ready = basis ? 'yes':'no';
    by('basis-approve').disabled = busy || !keys.engineer || basis !== false;
    by('manager-badge').textContent = disconnected ? 'Нет доступа' : 'Рабочее место открыто';
    by('manager-badge').dataset.ready = disconnected ? 'no':'yes';
    by('refresh').disabled = busy || disconnected;
    by('editor-set').disabled = busy || disconnected;
    by('editor-lock').hidden = !disconnected && basis === true;
    by('editor-lock').textContent = disconnected ? 'Для редактирования подключите менеджера.' : 'Черновик можно подготовить. Сохранение откроется после утверждения техчасти инженером.';
    const current = draft(editor.id), stale = editor.id && (!current || current.version !== editor.version);
    const approved = !!(editor.id && approvedVersion(editor.id,editor.version));
    const selected=selection(), eligible=!!selected&&priced(), attached=eligible&&editor.selectionId===selected.id, pendingChoice=choicePending();
    const offer=offers.find(o=>o.sellerId===selected?.sellerId&&o.offerRevisionId===selected.selection.offerRevisionId);
    const locked=busy||disconnected||!basis||!by('seller').value||uncertain;
    by('procurement-set').disabled=locked;
    by('procurement-select').disabled=locked||!by('procurement-offer').value||!by('procurement-reason').value.trim();
    by('procurement-apply').hidden=!eligible||attached;
    by('procurement-apply').disabled=locked||pendingChoice;
    const hint=!by('seller').value?'Сначала выберите продавца.':!selected?'Источник не выбран.':('Подтверждён выбор v'+selected.version+': '+(offer?offerLabel(offer):selected.selection.offerRevisionId)+' · Причина: '+selected.selection.reason+(!eligible?' · Источник больше не подходит для расчёта. Выберите допустимое предложение.':attached?' · Применён к черновику.':' · Не применён к этому черновику.'));
    if(by('procurement-current').textContent!==hint)by('procurement-current').textContent=hint;
    by('draft-badge').textContent = disconnected ? 'Нет черновика' : (editor.id ? 'Версия ' + editor.version + (approved ? ' · утверждена':'') : 'Новый черновик') + (editor.dirty ? ' · есть правки':'');
    by('draft-save').disabled = busy || disconnected || !basis || !attached || pendingChoice || !!stale || uncertain || (!!editor.id && !editor.dirty);
    by('draft-approve').disabled = busy || disconnected || !basis || !attached || pendingChoice || current?.procurement?.id!==editor.selectionId || !editor.id || editor.dirty || !!stale || uncertain || approved;
    by('draft-approve').textContent = editor.id ? (approved ? 'Версия '+editor.version+' утверждена' : 'Утвердить версию '+editor.version) : 'Утвердить версию';
    by('draft-help').textContent = pendingChoice ? 'Подтвердите новый источник или очистите предложение и обоснование.' : !attached && !approved ? 'Для сохранения нужен подтверждённый выбор закупки именно для этого продавца.' : approved ? 'Снимок неизменяем. Сохранённые правки образуют следующую версию.' : editor.dirty ? 'Перед утверждением сохраните изменения.' : 'Утверждение фиксирует сохранённую версию. Оно не выдаёт ссылку.';
    if (stale) warn('draft-warning','Сохранённая версия изменилась в другом сеансе. Скопируйте нужные правки и нажмите «Сбросить правки», чтобы загрузить актуальную версию.');
    else if (!uncertain) warn('draft-warning','');
    by('predecessor').disabled = !!editor.id;
    by('release-set').disabled = busy || disconnected || !state.revisions.length;
    const r = (!disconnected) && rev(by('revision-select').value), a = r && accessFor(r.id);
    by('release-lock').hidden = !!r;
    by('issue').disabled = busy || uncertain || !r || !r.snapshot.procurement || !!a || !!replacedBy(r.id) || (!!r.predecessorRevisionId && !!replacedBy(r.predecessorRevisionId));
    by('replace').disabled = busy || uncertain || !r || !r.predecessorRevisionId || !a || !!a.revokedAt || !!replacedBy(r.id) || !!replacedBy(r.predecessorRevisionId);
    by('revoke').disabled = busy || uncertain || !r || !a || !!a.revokedAt;
    by('confirm-action').disabled = busy || uncertain || !pending;
    by('archive-pdf').disabled = busy || !r || !a;
  }
  async function api(key,path,method='GET',body) {
    if (!key || !path.startsWith('/api/staff/')) problem('Нет доступа к этому разделу.');
    const options = {method,headers:{Authorization:'Bearer '+key,Accept:'application/json'},cache:'no-store',credentials:'omit',mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'};
    if (body !== undefined) {options.headers['Content-Type']='application/json'; options.body=JSON.stringify(body);}
    let res;
    try {res = await fetch(path,options);} catch {const e=new Error();e.network=true;e.mutation=method!=='GET';throw e;}
    if (!res.ok) {const e=new Error();e.http=res.status;e.mutation=method!=='GET';throw e;}
    if (res.status===204) return null;
    try {return await res.json();} catch {const e=new Error();e.network=true;e.mutation=method!=='GET';throw e;}
  }
  const descriptions = {
    400:'Проверьте срок, обязательные поля, разделы и формат данных.',
    401:'Ключ не принят. Введите действующий тестовый ключ этой роли.',
    403:'У этого ключа нет нужной роли. Действия инженера и менеджера выполняются разными ключами.',
    404:'Запись не найдена или больше недоступна.',
    409:'Версия или состояние уже изменились, либо переход сейчас недопустим. Обновите состояние и сверьте журнал.'
  };
  async function run(task) {
    if (busy) return;
    const original = session; let errorField = null;
    busy=true; paint();
    try {await task();}
    catch(e) {
      if(session!==original) return;
      errorField = e.field;
      if (e.network && e.mutation) {uncertain=true;warn('draft-warning','Сервер мог принять действие. Не повторяйте его: сначала обновите состояние и сверьте журнал.');}
      const message = e.local ? e.message : descriptions[e.http] || (e.network ? 'Нет достоверного ответа стенда.' : 'Не удалось прочитать ответ стенда.');
      setStatus(message + (e.network && e.mutation ? ' Не повторяйте действие до проверки журнала.' : ''),true);
    } finally {if(session===original){busy=false;paint();if(errorField && !errorField.disabled)errorField.focus();}}
  }
  function clearIssued() {
    shown=null; by('issued-url').value=''; by('issued-link').removeAttribute('href'); by('issued').hidden=true;
  }
  function clearPending() {pending=null;by('confirmation').hidden=true;by('confirmation-text').textContent='';}
  function showIssued(result,id) {
    if (!result || typeof result.path!=='string' || !/^\/quote\/[A-Za-z0-9_-]+$/.test(result.path) || !result.accessId) {
      uncertain=true;problem('Выдача могла состояться, но безопасную ссылку показать не удалось. Не повторяйте: проверьте журнал.');
    }
    clearIssued();
    shown={revisionId:id,accessId:result.accessId};
    by('issued-url').value=new URL(result.path,location.origin).href;
    by('issued-link').href=result.path;
    by('issued').hidden=false;
  }
  function record(head,lines) {
    const box=el('div',undefined,'record');
    box.append(el('strong',head));
    for (const line of lines.filter(Boolean)) box.append(el('span',line));
    return box;
  }
  function putRecords(id,items,empty) {by(id).replaceChildren(...(items.length ? items : [el('p',empty,'muted')]));}
  function describeRev(id) {const r=rev(id);return r ? 'КП №'+r.number : id;}
  function journals() {
    const later=(a,b)=>a>b?-1:a<b?1:0;
    putRecords('history',[...state.revisions].sort((a,b)=>b.number-a.number).map(r=>record(revLabel(r),[
      life(r)+' · версия черновика '+r.draftVersion,
      money(r.publicQuote.totals.totalMinor)+' · '+(modes.get(r.publicQuote.presentation)||r.publicQuote.presentation),
      'Утверждена '+showInstant(r.approvedAt)+' · '+r.approvedBy,
      r.predecessorRevisionId ? 'Основание замены: '+describeRev(r.predecessorRevisionId) : '',
      replacedBy(r.id) ? 'Заменена на '+describeRev(replacedBy(r.id).nextRevisionId) : ''
    ])),'Утверждённых редакций пока нет.');
    putRecords('feedback',[...state.feedback].sort((a,b)=>later(a.at,b.at)).map(f=>record(
      (f.kind==='INTEREST'?'Есть интерес':'Запрошена доработка')+' · '+describeRev(f.revisionId),[f.message,showInstant(f.at)])),'Ответов получателя пока нет.');
    const auditRows = [...state.audit].sort((a,b)=>later(a.at,b.at)).map(a=>record(actions.get(a.action)||a.action,[showInstant(a.at)+' · '+a.actorId,'Объект: '+a.subjectId]));
    const accessRows = [...state.accesses].sort((a,b)=>later(a.issuedAt,b.issuedAt)).map(a=>record('Комплект · '+describeRev(a.revisionId),[
      'Части: '+a.partIds.join(', '),'Выдан: '+showInstant(a.issuedAt),a.revokedAt ? 'Отозван: '+showInstant(a.revokedAt) : '', 'Запись выдачи: '+a.id
    ]));
    putRecords('audit',[...accessRows,...auditRows],'Событий пока нет.');
  }
  function snapshot() {
    const r=rev(by('revision-select').value); const list=[];
    if (r) {
      const q=r.publicQuote;
      const labelSec=(ids)=>ids.map(id=>r.snapshot.sections.find(s=>s.id===id)?.title||id).join(', ');
      const facts=[['Состояние',life(r)],['Итого за весь комплект',money(q.totals.totalMinor)],['Продавец',q.seller.name],['Действует до',showInstant(q.expiresAt)],['Показ позиций',modes.get(q.presentation)||q.presentation],['Предыдущая редакция',r.predecessorRevisionId?describeRev(r.predecessorRevisionId):'Нет'],
        ...q.parts.map(p=>['Часть '+p.id,labelSec(p.sectionIds)]),['Условия',q.terms]];
      if(!r.snapshot.procurement&&!accessFor(r.id))facts.push(['Выдача ссылки','В этой исторической версии не зафиксирован источник закупки. Для новой выдачи сохраните и утвердите новую версию.']);
      for(const [name,value] of facts){const d=el('dl');d.append(el('dt',name),el('dd',value));list.push(d);}
    }
    by('revision-summary').replaceChildren(...list);
    if (shown && (!r || r.id!==shown.revisionId || replacedBy(r.id) || state.accesses.some(a=>a.id===shown.accessId&&a.revokedAt))) clearIssued();
  }
  function releaseList(id) {
    const ordered=[...state.revisions].sort((a,b)=>b.number-a.number);
    by('revision-select').replaceChildren(...(ordered.length ? ordered.map(r=>opt(r.id,revLabel(r))) : [opt('','Пока нет редакций')]));
    if(id&&ordered.some(r=>r.id===id)) by('revision-select').value=id;
    clearPending();snapshot();
  }
  function deskList() {
    by('draft-select').replaceChildren(opt('','Новый черновик'),...state.drafts.map(d=>opt(d.id,d.seller.name+' · v'+d.version+' · '+d.id)));
    by('draft-select').value=editor.id;
  }
  function modeControls() {
    const mixed=by('presentation').value==='MIXED';
    for (const row of rows) {
      row.check.disabled=!mixed;
      if(!mixed) row.check.checked=by('presentation').value==='LINE';
    }
    by('detail-hint').textContent=mixed?'Отметьте хотя бы один подробный раздел и оставьте хотя бы один сводный.':'Построчный формат раскрывает все разделы, сводный показывает только суммы.';
  }
  function savedPreview(d) {
    const box=by('saved-preview'); box.hidden=!d;
    by('saved-label').textContent='';by('saved-total').textContent='';
    by('saved-lines').replaceChildren();by('saved-details').open=false;
    if(!d)return;
    const c=d.calculation;
    by('saved-label').textContent='Черновик v'+d.version+' · '+d.seller.name;
    const amounts=c.lines.map(l=>l.totalMinor);
    by('saved-total').textContent=(c.currency==='DST'&&c.scale===2&&amounts.every(v=>/^\d+$/.test(v))) ? money(amounts.reduce((sum,n)=>sum+BigInt(n),0n).toString()) : 'Сумма недоступна';
    const items=[record('Профиль '+d.seller.profileVersion, [d.seller.bankDetails,d.seller.taxLabel,'Расчёт: '+c.id,'Техническая редакция: '+d.technicalRevisionId]),
      record('Условия сохранённой версии',[d.terms,'Действует до: '+showInstant(d.expiresAt),'Представление: '+(modes.get(d.presentation)||d.presentation)])];
    if(d.procurement) items.push(record('Источник закупки · выбор v'+d.procurement.version,[d.procurement.selection.offerRevisionId,d.procurement.selection.reason]));
    for(const section of d.sections){
      const part=d.parts.find(p=>p.sectionIds.includes(section.id));
      const detailed=d.presentation==='LINE'||(d.presentation==='MIXED'&&d.detailSectionIds.includes(section.id));
      const lines=c.lines.filter(l=>l.sectionId===section.id).map(l=>l.title+' · '+l.quantity+' '+l.unit+' · итог '+money(l.totalMinor)+' (база '+money(l.baseMinor)+', налог '+money(l.taxMinor)+')');
      items.push(record(section.title+' · часть '+(part?.id||'?'),[(detailed?'В КП видны позиции':'В КП видна только сумма раздела'),...lines]));
    }
    by('saved-lines').replaceChildren(...items);
  }
  function sellerDescription() {
    const s=fixture?.sellers.find(x=>x.id===by('seller').value);
    const c=fixture?.calculations.find(x=>x.sellerId===s?.id);
    by('seller-desc').textContent=s ? 'Профиль '+s.profileVersion+' · '+s.taxLabel+(c?.ready ? ' · расчёт '+c.id : '') : 'Расчёт зависит от выбранного продавца.';
  }
  function seedEditor(id) {
    const d=draft(id);
    editor={id:d?.id||'',version:d?.version||null,dirty:false,selectionId:d?.procurement?.id||''};
    by('draft-select').value=editor.id;
    by('seller').replaceChildren(opt('','Выберите продавца'),...fixture.sellers.map(s=>opt(s.id,s.name)));
    const r=d&&approvedVersion(d.id,d.version), parent=r?.id||d?.predecessorRevisionId||'';
    const predecessors=[...state.revisions].filter(x=>!replacedBy(x.id)||x.id===parent).sort((a,b)=>b.number-a.number);
    by('predecessor').replaceChildren(opt('','Нет, самостоятельное КП'),...predecessors.map(x=>opt(x.id,revLabel(x))));
    by('predecessor').value=parent;by('seller').value=d?.seller.id||'';by('expiry').value=d?.expiresAt||'';
    by('presentation').value=d?.presentation||'';by('terms').value=d?.terms||'';
    rows=[];const nodes=[];
    fixture.sections.forEach((s,i)=>{
      const part=d?.parts.find(p=>p.sectionIds.includes(s.id));
      const row=el('div',undefined,'map-row'), partLabel=el('label','Код части');
      const detailLabel=el('label',undefined,'check'), input=el('input'), check=el('input');
      input.id='part-'+(i+1);input.value=part?.id||'part-1';input.maxLength=96;input.autocomplete='off';input.spellcheck=false;input.dataset.section=s.id;
      input.setAttribute('aria-label','Код части: '+s.title);
      partLabel.htmlFor=input.id;partLabel.append(input);
      check.type='checkbox';check.id='detail-'+(i+1);check.dataset.section=s.id;check.checked=!!d?.detailSectionIds.includes(s.id);check.setAttribute('aria-label','Показать позиции: '+s.title);
      detailLabel.htmlFor=check.id;detailLabel.append(check,el('span','Показать позиции'));
      row.append(el('strong',s.title),partLabel,detailLabel);nodes.push(row);rows.push({id:s.id,input,check});
    });
    by('section-map').replaceChildren(...nodes);
    by('editor-set').querySelectorAll('[aria-invalid]').forEach(n=>n.removeAttribute('aria-invalid'));
    modeControls();sellerDescription();resetMenu();savedPreview(d);paint();
  }
  function install(data, options={}) {
    if(!data || data.fixture?.kind!=='SYNTHETIC_ONLY' || !Array.isArray(data.fixture.sellers) || !Array.isArray(data.fixture.sections) || !Array.isArray(data.fixture.calculations) ||
      typeof data.basisApproved!=='boolean' || !Array.isArray(data.procurementOffers) || !Array.isArray(data.procurementSelections) || !data.state || ['drafts','revisions','accesses','replacements','feedback','audit'].some(k=>!Array.isArray(data.state[k]))) problem('Стенд не вернул ожидаемый синтетический профиль.');
    const previousRev=by('revision-select').value;
    fixture=data.fixture;state=data.state;basis=data.basisApproved;offers=data.procurementOffers;selections=data.procurementSelections;uncertain=false;
    const wanted=options.draftId===undefined ? editor.id : options.draftId;
    if ((!editor.dirty&&!choicePending()) || options.reseed) seedEditor(wanted);
    else if((selection()?.version||0)!==menuVersion)resetMenu();
    deskList();releaseList(options.revisionId===undefined ? previousRev : options.revisionId);journals();paint();
  }
  async function load(options) {
    const active=session;
    const data=await api(keys.manager,'/api/staff/state');
    if(session===active) install(data,options);
  }
  function readDraft() {
    const sellerId=by('seller').value,expiresAt=by('expiry').value.trim(),presentation=by('presentation').value,terms=by('terms').value;
    if(!sellerId)fieldError(by('seller'),'Выберите продавца для этой калькуляции.');
    if(!priced()||!editor.selectionId||editor.selectionId!==selection()?.id||choicePending())fieldError(by('procurement-offer'),'Подтвердите и примените актуальный источник закупки.');
    if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(expiresAt)||!Number.isFinite(Date.parse(expiresAt)))fieldError(by('expiry'),'Укажите точную дату ISO с секундами и явным часовым поясом, например 2030-06-30T18:00:00+10:00.');
    if(!modes.has(presentation))fieldError(by('presentation'),'Выберите представление КП.');
    const parts=new Map(),detailSectionIds=[];
    for(const row of rows){
      const id=row.input.value.trim();
      if(!/^[A-Za-z0-9_-]{1,96}$/.test(id))fieldError(row.input,'Код части: от 1 до 96 латинских букв, цифр или знаков _ -');
      if(!parts.has(id))parts.set(id,[]);
      parts.get(id).push(row.id);
      if(presentation==='MIXED'&&row.check.checked)detailSectionIds.push(row.id);
    }
    if(presentation==='MIXED'&&(!detailSectionIds.length||detailSectionIds.length===rows.length))fieldError(rows[0].check,'Для смешанного формата отметьте часть разделов, но не все.');
    if(!terms.trim() || terms.length>4096)fieldError(by('terms'),'Введите условия предложения, не более 4096 символов.');
    return {sellerId,procurementSelectionId:editor.selectionId,expiresAt,presentation,detailSectionIds,parts:Array.from(parts,([id,sectionIds])=>({id,sectionIds})),terms,predecessorRevisionId:by('predecessor').value||null};
  }
  function endpoint(type,id,suffix='') {return '/api/staff/'+type+'/'+encodeURIComponent(id)+suffix;}
  function forget() {
    ++session;keys.engineer='';keys.manager='';
    for (const url of localDownloads) URL.revokeObjectURL(url);
    localDownloads.clear();fixture=null;state=null;basis=null;busy=false;uncertain=false;
    editor={id:'',version:null,dirty:false,selectionId:''};offers=[];selections=[];resetMenu();rows=[];clearPending();clearIssued();
    for(const id of ['engineer-key','manager-key','terms','expiry','presentation']) by(id).value='';
    for(const id of ['seller','section-map','revision-select','revision-summary']) by(id).replaceChildren();
    by('draft-select').replaceChildren(opt('','Новый черновик'));by('predecessor').replaceChildren(opt('','Нет, самостоятельное КП'));
    by('audit-details').open=false;savedPreview(null);
    for(const id of ['history','feedback','audit']) putRecords(id,[],'Доступно менеджеру.');
    by('seller-desc').textContent='Расчёт зависит от выбранного продавца.';
    by('editor-set').querySelectorAll('[aria-invalid]').forEach(n=>n.removeAttribute('aria-invalid'));
    paint();setStatus('Сеанс очищен. Для продолжения снова введите тестовый ключ.');
  }
  async function connect(role) {
    const active=session,field=by(role+'-key'),key=field.value.trim();
    if(!key)fieldError(field,'Введите тестовый ключ для выбранной роли.');
    if(key===keys[role==='engineer'?'manager':'engineer'])fieldError(field,'Инженеру и менеджеру нужны разные тестовые ключи.');
    const data=await api(key,role==='engineer'?'/api/staff/basis':'/api/staff/state');
    if(session!==active)return;
    if(role==='engineer'){
      if(typeof data?.approved!=='boolean')problem('Не удалось проверить техническую основу.');
      keys.engineer=key;basis=data.approved;
    }else{
      keys.manager=key;
      try{install(data,{reseed:true});}catch(e){keys.manager='';throw e;}
    }
    field.value='';field.removeAttribute('aria-invalid');setStatus(role==='engineer'?'Инженерный ключ принят. Техчасть не утверждается автоматически.':'Менеджер подключён. Черновики и журнал загружены.');
  }
  async function selectProcurement() {
    const active=session, sellerId=by('seller').value, offerRevisionId=by('procurement-offer').value, reason=by('procurement-reason').value.trim(),expectedVersion=menuVersion;
    if(!sellerId||!basis||!offerRevisionId||!reason)problem('Выберите предложение и укажите причину.');
    const saved=await api(keys.manager,'/api/staff/procurement/select','POST',{sellerId,expectedVersion,offerRevisionId,reason});
    if(session!==active)return;
    if(!saved||typeof saved.id!=='string'||saved.version!==expectedVersion+1||saved.sellerId!==sellerId||saved.selection?.offerRevisionId!==offerRevisionId){uncertain=true;problem('Не удалось проверить сохранённый выбор. Обновите журнал.');}
    editor.selectionId=saved.id;editor.dirty=true;resetMenu();
    try{await load();}catch(e){uncertain=true;throw e;}
    setStatus(editor.selectionId===selection()?.id?'Выбор источника подтверждён. Сохраните черновик отдельно.':'Выбор уже изменился в другом сеансе. Сверьте подтверждённую версию.');
  }
  async function saveDraft() {
    const input=readDraft(),id=editor.id, active=session;
    const payload=id ? {expectedVersion:editor.version,input} : input;
    const saved=await api(keys.manager,id?endpoint('drafts',id):'/api/staff/drafts',id?'PUT':'POST',payload);
    if(session!==active)return;
    if(typeof saved?.id!=='string'){uncertain=true;problem('Сохранение могло пройти, но стенд не вернул идентификатор. Обновите журнал.');}
    try{await load({draftId:saved.id,reseed:true});}catch(e){uncertain=true;throw e;}
    setStatus('Черновик сохранён: версия '+saved.version+'. Утверждение выполняется отдельно.');
  }
  async function approveDraft() {
    const id=editor.id,v=editor.version,active=session;
    if(!id||editor.dirty||draft(id)?.version!==v||!editor.selectionId||draft(id)?.procurement?.id!==selection()?.id||choicePending())problem('Выберите точную сохранённую версию без правок.');
    const result=await api(keys.manager,endpoint('drafts',id,'/approve'),'POST',{expectedVersion:v});
    if(session!==active)return;
    if(typeof result?.id!=='string'){uncertain=true;problem('Стенд не подтвердил идентификатор редакции. Проверьте журнал.');}
    try{await load({draftId:id,revisionId:result.id,reseed:true});}catch(e){uncertain=true;throw e;}
    setStatus('Версия '+v+' утверждена. Ссылка не выдана.');
  }
  async function issue() {
    const r=rev(by('revision-select').value),active=session;
    if(!r)problem('Выберите утверждённую редакцию.');
    const result=await api(keys.manager,endpoint('revisions',r.id,'/issue'),'POST',{partIds:r.snapshot.parts.map(p=>p.id)});
    if(session!==active)return;
    showIssued(result,r.id);
    try{await load({revisionId:r.id});}catch{uncertain=true;setStatus('Комплект выдан и ссылка показана. Не выдавайте повторно: обновите журнал.',true);return;}
    setStatus('Весь комплект КП №'+r.number+' выдан. Откройте или сохраните ссылку. Клиенту ничего не отправлено.');
  }
  async function archivePdf() {
    const active=session, r=rev(by('revision-select').value);
    if(!r || !accessFor(r.id))problem('Архивный PDF появляется после выдачи всего комплекта.');
    let response;
    try{response=await fetch(endpoint('revisions',r.id,'/pdf'),{headers:{Authorization:'Bearer '+keys.manager,Accept:'application/pdf'},cache:'no-store',credentials:'omit',mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'});}
    catch{const e=new Error();e.network=true;throw e;}
    if(!response.ok){const e=new Error();e.http=response.status;throw e;}
    if(!/^application\/pdf\b/i.test(response.headers.get('Content-Type')||''))problem('Сервер не вернул архивный PDF.');
    const blob=await response.blob();
    if(session!==active)return;
    if(blob.size<5 || blob.size>12*1024*1024 || await blob.slice(0,5).text()!=='%PDF-')problem('Не удалось проверить формат архивного PDF.');
    if(session!==active)return;
    const url=URL.createObjectURL(blob), a=el('a');
    localDownloads.add(url);a.href=url;a.download='quote-v'+r.number+'.pdf';a.hidden=true;
    document.body.append(a);a.click();a.remove();
    window.setTimeout(()=>{if(localDownloads.delete(url))URL.revokeObjectURL(url);},30000);
    setStatus('Архивный PDF выбранной редакции передан браузеру для скачивания.');
  }
  function propose(kind) {
    const r=rev(by('revision-select').value);if(!r)return;
    pending={kind,id:r.id,previous:r.predecessorRevisionId};
    by('confirmation').hidden=false;
    by('confirm-action').textContent=kind==='replace'?'Подтвердить замену':'Подтвердить отзыв';
    by('confirmation-text').textContent=kind==='replace'?'Явно заменить '+describeRev(pending.previous)+' на КП №'+r.number+'? Прежняя ссылка перестанет открываться.':'Отозвать доступ к КП №'+r.number+'? Ссылка и PDF получателя перестанут открываться, а снимок останется в журнале.';
    paint();by('confirm-action').focus();
  }
  async function confirmAction() {
    const p=pending,active=session;
    if(!p||by('revision-select').value!==p.id)problem('Снова выберите редакцию для этого действия.');
    const payload=p.kind==='replace'?{previousRevisionId:p.previous}:{};
    await api(keys.manager,endpoint('revisions',p.id,'/'+p.kind),'POST',payload);
    if(session!==active)return;
    if(p.kind==='revoke'&&shown?.revisionId===p.id)clearIssued();
    clearPending();try{await load({revisionId:p.id});}catch(e){uncertain=true;throw e;}
    setStatus(p.kind==='replace'?'Предыдущая редакция заменена: старая ссылка закрыта.':'Доступ получателя отозван. История сохранена.');
  }
  function mark(e) {
    const n=e.target;
    if(n===by('draft-select')||!n.matches('input,textarea,select'))return;
    n.removeAttribute('aria-invalid');
    if(n===by('procurement-offer')||n===by('procurement-reason')){paint();return;}
    editor.dirty=true;
    if(n===by('presentation'))modeControls();
    if(n===by('seller')){editor.selectionId='';sellerDescription();resetMenu();}
    paint();
  }
  by('editor-set').addEventListener('input',mark);
  by('editor-set').addEventListener('change',mark);
  by('draft-select').addEventListener('change',()=>{
    const old=editor.id,next=by('draft-select').value;
    if((editor.dirty||choicePending()) && next!==old && !window.confirm('Переключить черновик и сбросить несохранённые правки?')){by('draft-select').value=old;return;}
    seedEditor(next);setStatus(next?'Загружена сохранённая версия черновика.':'Новый черновик. Укажите продавца, срок и формат.');
  });
  by('draft-reload').addEventListener('click',()=>{
    if((editor.dirty||choicePending())&&!window.confirm('Сбросить несохранённые правки в этом черновике?'))return;
    run(async()=>{await load({draftId:editor.id,reseed:true});setStatus('Загружено актуальное состояние.');});
  });
  by('revision-select').addEventListener('change',()=>{clearPending();snapshot();paint();});
  for(const role of ['engineer','manager']){
    by(role+'-connect').addEventListener('click',()=>run(()=>connect(role)));
    by(role+'-key').addEventListener('input',e=>{e.target.removeAttribute('aria-invalid');paint();});
    by(role+'-key').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();run(()=>connect(role));}});
  }
  by('basis-approve').addEventListener('click',()=>run(async()=>{
    const active=session;
    await api(keys.engineer,'/api/staff/basis/approve','POST',{});
    if(session!==active)return;
    basis=true;
    if(keys.manager){try{await load();}catch(e){uncertain=true;throw e;}}
    setStatus('Инженер утвердил техническую основу. Коммерческая редакция ещё требует отдельного решения менеджера.');
  }));
  by('refresh').addEventListener('click',()=>run(async()=>{await load();setStatus('Состояние и ответы получателя обновлены.');}));
  by('procurement-select').addEventListener('click',()=>run(selectProcurement));
  by('procurement-apply').addEventListener('click',()=>{const s=selection();if(!s||!priced()||choicePending())return;editor.selectionId=s.id;editor.dirty=true;paint();setStatus('Выбор v'+s.version+' применён. Сохраните черновик отдельно.');});
  by('draft-save').addEventListener('click',()=>run(saveDraft));
  by('draft-approve').addEventListener('click',()=>run(approveDraft));
  by('issue').addEventListener('click',()=>run(issue));
  by('archive-pdf').addEventListener('click',()=>run(archivePdf));
  by('replace').addEventListener('click',()=>propose('replace'));
  by('revoke').addEventListener('click',()=>propose('revoke'));
  by('cancel-action').addEventListener('click',()=>{const id=pending?.kind;clearPending();paint();if(id)by(id).focus();});
  by('confirm-action').addEventListener('click',()=>run(confirmAction));
  by('copy-link').addEventListener('click',async()=>{
    if(!shown||by('issued').hidden)return;
    try{if(!navigator.clipboard)throw new Error();await navigator.clipboard.writeText(by('issued-url').value);setStatus('Тестовая ссылка скопирована по вашему запросу.');}
    catch{by('issued-url').focus();by('issued-url').select();setStatus('Ссылка выделена. Скопируйте её вручную.');}
  });
  by('forget').addEventListener('click',()=>{forget();by('engineer-key').focus();});
  window.addEventListener('pagehide',forget);
  clearIssued();paint();
})();
`;
