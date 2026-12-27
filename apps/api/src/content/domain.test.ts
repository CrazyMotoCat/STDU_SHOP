import { describe, it, expect } from 'vitest';
import { strictJson } from './json.js';
import { assure, fitsNamed, outgoing } from './shapes.js';
import {
  validSlug,
  checkCreate,
  canonicalPath,
  reviewIssues,
  publishable,
  project,
  publicSummary,
  changed,
  storedPayload,
  state,
  expectPointer,
  nextVersion,
  type Payload,
  type Publish,
} from './domain.js';
import { decodeCursor, encodeCursor, slicePage } from './cursors.js';
import { parseQuery } from './route-spec.js';
const common = {
  title: 'Пример',
  description: 'Синтетический текст',
  sortOrder: 1,
  seoTitle: null,
  seoDescription: null,
};
const sections = {
  inputs: ['Вход'],
  items: [{ title: 'Раздел', description: 'Описание' }],
  options: [],
  documents: [],
};
const service: Payload = {
  ...common,
  kind: 'SERVICE',
  ...sections,
  overviewIntro: 'Обзор',
  overviewBullets: ['Пункт'],
};
const article: Payload = {
  ...common,
  kind: 'ARTICLE',
  introduction: 'Ввод',
  explanation: 'Текст',
  conclusions: 'Вывод',
  recommendations: [],
};
const caseStudy: Payload = {
  ...common,
  kind: 'CASE',
  objectDescription: 'Пример',
  task: 'Задача',
  workPerformed: 'Работа',
  result: 'Итог',
};
const direction: Payload = {
  ...common,
  kind: 'PANEL',
  panelMode: 'DIRECTION',
  ...sections,
  bom: [],
};
const panel: Payload = {
  ...common,
  kind: 'PANEL',
  panelMode: 'STANDARD',
  ...sections,
  bom: [
    {
      name: 'Пример',
      quantity: '0.000001',
      unit: 'шт.',
      reference: { kind: 'PRODUCT', productSlug: 'synthetic-component' },
    },
  ],
};
const id = '81111111-2222-4333-8444-555555555555';
const decision: Publish = {
  expectedVersion: 2,
  draftRevisionId: id,
  ownerApprovalReference: 'TEST.2',
  confirmFactsAndRights: true,
  engineeringApprovalReference: null,
};
const visible = new Set(['synthetic-component']);
describe('closed fixed-template data', () => {
  it.each([service, article, caseStudy, direction, panel])(
    'accepts a complete synthetic $kind and computes its public relative path',
    (p) => {
      expect(
        checkCreate({
          slug: 'synthetic-example',
          sourceReference: 'TEST.1',
          payload: p,
        }).payload,
      ).toEqual(p);
      expect(reviewIssues(p, 'TEST.1', visible)).toEqual([]);
      expect(() =>
        assure('PublishedPayload', project(p, visible)),
      ).not.toThrow();
      expect(canonicalPath(p.kind, 'demo')).toMatch(
        /^\/(engineering|panels|articles|cases)\/demo$/,
      );
    },
  );
  it('keeps bounded partial drafts, but never silently normalizes or publishes them', () => {
    const p = {
      ...service,
      title: '  ',
      overviewIntro: '',
      overviewBullets: [],
    };
    expect(fitsNamed('DraftPayload', p)).toBe(true);
    expect(reviewIssues(p, null, visible).map((x) => x.field)).toEqual([
      'title',
      'sourceReference',
      'overviewIntro',
      'overviewBullets',
    ]);
    expect(() => publishable(p, null, visible, decision)).toThrow();
    expect(() => outgoing('PublishedPayload', project(p, visible))).toThrow();
  });
  it('separates saved source refs and proof, requires STANDARD evidence, suppresses unavailable product identity', () => {
    expect(() => publishable(panel, 'TEST', visible, decision)).toThrow();
    expect(() =>
      publishable(panel, 'TEST', visible, {
        ...decision,
        engineeringApprovalReference: 'ENG.2',
      }),
    ).not.toThrow();
    expect(() =>
      publishable(panel, 'TEST', new Set(), {
        ...decision,
        engineeringApprovalReference: 'ENG.2',
      }),
    ).toThrow();
    expect(() =>
      publishable(service, 'TEST', visible, {
        ...decision,
        engineeringApprovalReference: 'ENG.2',
      }),
    ).toThrow();
    const result = project(panel, new Set());
    expect(JSON.stringify(result)).not.toContain('synthetic-component');
    expect(result).toHaveProperty('bom.0.reference', { kind: 'UNAVAILABLE' });
    expect(JSON.stringify(panel)).toContain('synthetic-component');
    expect(publicSummary(panel, 'example')).not.toHaveProperty('bom');
  });
  it('handles Unicode scalars, closed references, input types and reserved root slugs', () => {
    expect(
      fitsNamed('DraftPayload', { ...service, title: '🛠'.repeat(160) }),
    ).toBe(true);
    expect(
      fitsNamed('DraftPayload', { ...service, title: '🛠'.repeat(161) }),
    ).toBe(false);
    for (const title of [
      '<tag>',
      'http:item',
      '[demo](ref)',
      '\u0007',
      '\ud800',
    ])
      expect(fitsNamed('DraftPayload', { ...service, title })).toBe(false);
    expect(fitsNamed('DraftPayload', { ...service, inputs: ['\u0085'] })).toBe(
      false,
    );
    for (const v of ['01', '1.0', '1e1', '0', '0.0000001', 1])
      expect(fitsNamed('Quantity', v)).toBe(false);
    expect(
      fitsNamed('DraftPayload', {
        ...service,
        items: [{ title: 'A', description: 'B', opaque: 1 }],
      }),
    ).toBe(false);
    expect(fitsNamed('DraftPayload', { ...service, sortOrder: '1' })).toBe(
      false,
    );
    expect(validSlug('robots')).toBe(false);
    expect(validSlug('a'.repeat(120))).toBe(true);
    expect(validSlug('a'.repeat(121))).toBe(false);
    expect(validSlug('design', 'PANEL')).toBe(false);
    expect(() =>
      storedPayload({ ...service, privateValue: 'example' }, 'SERVICE', 1, 1),
    ).toThrow();
    expect(() => storedPayload(service, 'PANEL', 1, 1)).toThrow();
  });
  it('only records sorted changed field names, never evidence or field values', () => {
    const before = { payload: service, sourceReference: 'Test.1' };
    expect(changed(before, { ...before })).toEqual([]);
    expect(
      changed(before, {
        sourceReference: 'Test.2',
        payload: { ...service, title: 'Синтетика' },
      }),
    ).toEqual(['sourceReference', 'title']);
    expect(state(null, id, true)).toBe('PUBLISHED');
    expect(state(id, null, true)).toBe('WITHDRAWN_WITH_DRAFT');
    expect(state(null, null, true)).toBe('WITHDRAWN');
    expect(() => expectPointer(null, id)).toThrow();
    expect(() => nextVersion(2147483647)).toThrow();
  });
});
describe('bounded canonical inputs', () => {
  it('decodes UTF‑8 before duplicate checks at each level, preserving equivalent JSON integer notation', () => {
    const parse = (raw: string) => strictJson(Buffer.from(raw));
    for (const s of ['1', '1.0', '1e0', '100e-2']) expect(parse(s)).toBe(1);
    for (const s of [
      '{"a":1,"a":2}',
      '{"t":{"name":1,"\\u006eame":2}}',
      '[1,]',
      '"\\udc00"',
      '1e2000',
      '1.00000000000000001',
      '1.5',
    ])
      expect(() => parse(s)).toThrow();
    expect(() => strictJson(Uint8Array.from([0xc3, 0x28]))).toThrow();
    expect(parse(JSON.stringify({ field: 'a"b' }))).toEqual({ field: 'a"b' });
  });
  it('requires query allowlists, each value once and strict page limits', () => {
    expect(parseQuery('listPublicContent', '/x?kind=PANEL')).toMatchObject({
      kind: 'PANEL',
      pageSize: 24,
    });
    expect(parseQuery('getContentPage', '/x')).toMatchObject({
      history: 'REVISIONS',
      pageSize: 20,
    });
    for (const q of [
      'kind=PANEL&kind=PANEL',
      'kind=PANEL&offset=0',
      'kind=PANEL&pageSize=01',
      'kind=PANEL&pageSize=101',
      'kind=PANEL&pageSize=1e0',
      '',
    ])
      expect(() => parseQuery('listPublicContent', '/x?' + q)).toThrow();
  });
  it('canonicalizes scope and SQL keyset positions, accepts exact finite microseconds but never ambiguous cursors', () => {
    const base = {
      v: 1,
      s: 'audit',
      p: id,
      t: '1700000000123456',
      i: id,
    } as const;
    expect(decodeCursor(encodeCursor(base), { s: 'audit', p: id })).toEqual(
      base,
    );
    for (const t of ['0', '-1', '-210866803200000000', '999999999999999999'])
      expect(
        decodeCursor(encodeCursor({ ...base, t }), { s: 'audit', p: id })?.t,
      ).toBe(t);
    for (const t of [
      '-210866803200000001',
      '-0',
      '01',
      '+1',
      '1000000000000000000',
    ])
      expect(() =>
        decodeCursor(encodeCursor({ ...base, t }), { s: 'audit', p: id }),
      ).toThrow();
    expect(() =>
      decodeCursor(encodeCursor(base) + '=', { s: 'audit', p: id }),
    ).toThrow();
    expect(() =>
      decodeCursor(encodeCursor(base), { s: 'rev', p: id }),
    ).toThrow();
    const reordered = Buffer.from(
      JSON.stringify({ s: 'audit', v: 1, p: id, t: base.t, i: id }),
    ).toString('base64url');
    expect(() => decodeCursor(reordered, { s: 'audit', p: id })).toThrow();
    const { items, nextCursor } = slicePage([4, 3, 2], 2, (n) => ({
      v: 1,
      s: 'rev',
      p: id,
      n,
    }));
    expect(items).toEqual([4, 3]);
    expect(decodeCursor(nextCursor!, { s: 'rev', p: id })?.n).toBe(3);
  });
});
