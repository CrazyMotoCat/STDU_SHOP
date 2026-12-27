import type { Draft, Kind } from './types';
export type Issue = { field: string; message: string };
export const referencePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reserved = [
  'catalog',
  'panels',
  'engineering',
  'articles',
  'cases',
  'request-quote',
  'staff',
  'api',
  'health',
  'robots',
  'sitemap',
  'preview',
  'new',
  'edit',
];
const protectedSlugs: Record<string, Kind> = {
  automation: 'PANEL',
  monitoring: 'PANEL',
  distribution: 'PANEL',
  'building-systems': 'PANEL',
  design: 'SERVICE',
  programming: 'SERVICE',
  commissioning: 'SERVICE',
};
export function slugIssue(slug: string, kind: Kind): Issue | null {
  return !slugPattern.test(slug) ||
    slug.length > 120 ||
    reserved.includes(slug) ||
    (protectedSlugs[slug] && protectedSlugs[slug] !== kind)
    ? {
        field: 'slug',
        message:
          'Введите допустимый свободный адрес латиницей, соответствующий шаблону.',
      }
    : null;
}
export function validateDraft(payload: Draft, source: string | null): Issue[] {
  const issues: Issue[] = [];
  const text = (s: string, key: string, max: number, nonblank = false) => {
    if (
      [...s].length > max ||
      (nonblank && /^\p{White_Space}*$/u.test(s)) ||
      /[<>]/.test(s) ||
      [...s].some((ch) => {
        const cp = ch.codePointAt(0)!;
        return (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 127;
      }) ||
      /[\uD800-\uDFFF]/u.test(s) ||
      /(?:https?|ftp|file|data|javascript|mailto|tel):|\/\/|!?\[[^\]]*\]\s*\(/i.test(
        s,
      )
    )
      issues.push({
        field: key,
        message: 'Недопустимый текст или длина; до ' + max + ' символов.',
      });
  };
  const list = (
    items: string[],
    key: string,
    maxItems = 12,
    maxLength = 300,
  ) => {
    if (items.length > maxItems)
      issues.push({ field: key, message: 'Слишком много строк.' });
    items.forEach((s, i) => text(s, key + '.' + i, maxLength, true));
  };
  text(payload.title, 'title', 160);
  text(payload.description, 'description', 500);
  if (
    !Number.isInteger(payload.sortOrder) ||
    payload.sortOrder < 1 ||
    payload.sortOrder > 9999
  )
    issues.push({ field: 'sortOrder', message: 'Целое число от 1 до 9999.' });
  if (payload.seoTitle !== null) text(payload.seoTitle, 'seoTitle', 70, true);
  if (payload.seoDescription !== null)
    text(payload.seoDescription, 'seoDescription', 160, true);
  if (source !== null && !referencePattern.test(source))
    issues.push({
      field: 'sourceReference',
      message:
        'Служебный идентификатор: от 1 до 120 латинских букв, цифр, точек, дефисов и подчёркиваний.',
    });
  if (payload.kind === 'SERVICE' || payload.kind === 'PANEL') {
    list(payload.inputs, 'inputs');
    list(payload.options, 'options');
    list(payload.documents, 'documents');
    if (payload.items.length > 16)
      issues.push({ field: 'items', message: 'Не более 16 строк.' });
    payload.items.forEach((s, i) => {
      text(s.title, 'items.' + i + '.title', 160, true);
      text(s.description, 'items.' + i + '.description', 1000, true);
    });
    if (payload.kind === 'SERVICE') {
      text(payload.overviewIntro, 'overviewIntro', 500);
      list(payload.overviewBullets, 'overviewBullets');
    } else if (payload.panelMode === 'STANDARD') {
      if (payload.bom.length > 100)
        issues.push({ field: 'bom', message: 'Не более 100 позиций.' });
      payload.bom.forEach((b, i) => {
        const k = 'bom.' + i + '.';
        text(b.name, k + 'name', 160, true);
        text(b.unit, k + 'unit', 40, true);
        if (
          !/^(?:[1-9][0-9]{0,8}(?:\.[0-9]{0,5}[1-9])?|0\.[0-9]{0,5}[1-9])$/.test(
            b.quantity,
          )
        )
          issues.push({
            field: k + 'quantity',
            message: 'Положительное число с точкой, без завершающих нулей.',
          });
        if (b.reference.kind === 'PART_NUMBER')
          text(b.reference.partNumber, k + 'reference.partNumber', 160, true);
        else if (
          b.reference.productSlug.length > 160 ||
          !slugPattern.test(b.reference.productSlug)
        )
          issues.push({
            field: k + 'reference.productSlug',
            message: 'Укажите slug публичной карточки товара.',
          });
      });
    }
  } else if (payload.kind === 'ARTICLE') {
    text(payload.introduction, 'introduction', 2000);
    text(payload.explanation, 'explanation', 6000);
    text(payload.conclusions, 'conclusions', 2000);
    list(payload.recommendations, 'recommendations', 12, 500);
  } else {
    text(payload.objectDescription, 'objectDescription', 2000);
    text(payload.task, 'task', 2000);
    text(payload.workPerformed, 'workPerformed', 6000);
    text(payload.result, 'result', 2000);
  }
  // PostgreSQL JSONB size is authoritative; don't claim client approximation is exact.
  if (
    new TextEncoder().encode(
      JSON.stringify({ payload, sourceReference: source }),
    ).length > 131072
  )
    issues.push({ field: 'payload', message: 'Черновик слишком большой.' });
  return issues;
}
