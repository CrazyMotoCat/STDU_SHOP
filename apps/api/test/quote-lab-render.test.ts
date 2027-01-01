import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { renderQuotePdf } from '../src/quote-lab/pdf.js';
import {
  projectQuote,
  PUBLIC_QUOTE_JS,
  QuoteProjectionError,
  renderPublicQuoteHtml,
  renderQuotePrintHtml,
} from '../src/quote-lab/projection.js';
import type {
  LabDraft,
  LabLine,
  LabPresentation,
} from '../src/quote-lab/types.js';

const hiddenLine = 'Резервный стенд';
const keys = (value: object) => Object.keys(value).sort();
const line = (
  id: string,
  sectionId: string,
  title: string,
  quantity: string,
  baseMinor: string,
  taxMinor: string,
  totalMinor: string,
): LabLine => ({
  id,
  sectionId,
  title,
  quantity,
  unit: 'шт.',
  baseMinor,
  taxMinor,
  totalMinor,
  internalCostMinor: '58362243',
  internalSource: 'PRIVATE-FIXTURE-SOURCE',
});

function draft(presentation: LabPresentation = 'MIXED'): LabDraft {
  return {
    id: 'private-draft',
    version: 3,
    inquiryId: 'private-inquiry',
    technicalRevisionId: 'private-technical',
    createdAt: '2027-01-02T00:00:00Z',
    predecessorRevisionId: null,
    expiresAt: '2027-01-10T12:15:03+03:00',
    presentation,
    detailSectionIds: presentation === 'MIXED' ? ['sec-power'] : [],
    parts: [
      { id: 'part-two', sectionIds: ['sec-drive'] },
      { id: 'part-one', sectionIds: ['sec-power'] },
    ],
    terms: 'Стенд <условия> & "тест" и \'версия\'.',
    seller: {
      id: 'private-seller',
      profileVersion: 'private-profile',
      name: 'Лаборатория «Север»',
      bankDetails: 'Реквизиты: ДЕМО-16',
      taxLabel: 'Условный сбор А',
    },
    sections: [
      { id: 'sec-power', title: 'Питание' },
      { id: 'sec-drive', title: 'Привод' },
    ],
    calculation: {
      id: 'private-calculation',
      sellerId: 'private-seller',
      sellerProfileVersion: 'private-profile',
      technicalRevisionId: 'private-technical',
      currency: 'DST',
      scale: 2,
      ready: true,
      lines: [
        line(
          'one',
          'sec-power',
          'Панель <Т1>',
          '1.250',
          '10400',
          '20',
          '10420',
        ),
        line('two', 'sec-drive', hiddenLine, '2', '1000', '25', '1025'),
        line('three', 'sec-power', 'Контакт', '3', '17', '0', '17'),
      ],
    },
  };
}

function quote(presentation: LabPresentation = 'MIXED') {
  return projectQuote(draft(presentation), 'public-rev-1', 1);
}

describe('isolated M5 recipient projection', () => {
  it.each<LabPresentation>(['LINE', 'SUMMARY', 'MIXED'])(
    '%s includes each extended charge exactly once and only discloses requested line detail',
    (view) => {
      const q = quote(view);
      expect(q.totals).toEqual({
        baseMinor: '11417',
        taxMinor: '45',
        totalMinor: '11462',
      });
      expect(
        q.sections.map((s) => [s.baseMinor, s.taxMinor, s.totalMinor]),
      ).toEqual([
        ['10417', '20', '10437'],
        ['1000', '25', '1025'],
      ]);
      expect(q.sections.map((s) => s.lines.map((l) => l.id))).toEqual(
        view === 'LINE'
          ? [['one', 'three'], ['two']]
          : view === 'SUMMARY'
            ? [[], []]
            : [['one', 'three'], []],
      );
      expect(q.sections.map((s) => s.detail)).toEqual([
        view !== 'SUMMARY',
        view === 'LINE',
      ]);
      expect(q.parts.map((p) => p.sectionIds)).toEqual([
        ['sec-drive'],
        ['sec-power'],
      ]);
      if (view !== 'LINE') expect(JSON.stringify(q)).not.toContain(hiddenLine);
    },
  );
  it('permits only named public fields at every nesting level, without sharing mutable input references', () => {
    const d = draft('LINE');
    for (const object of [
      d,
      d.parts[0]!,
      d.sections[0]!,
      d.seller,
      d.calculation,
      ...d.calculation.lines,
    ]) {
      Object.assign(object, {
        internalMargin: 'PRIVATE-MARGIN-SENTINEL',
        extra: { privateNote: 'DO-NOT-EXPORT' },
      });
    }
    const q = projectQuote(d, 'public-rev-1', 1);
    expect(keys(q)).toEqual([
      'currency',
      'expiresAt',
      'parts',
      'presentation',
      'revisionId',
      'revisionNo',
      'scale',
      'sections',
      'seller',
      'terms',
      'totals',
    ]);
    expect(keys(q.parts[0]!)).toEqual(['id', 'sectionIds']);
    expect(keys(q.sections[0]!)).toEqual([
      'baseMinor',
      'detail',
      'id',
      'lines',
      'taxMinor',
      'title',
      'totalMinor',
    ]);
    expect(keys(q.sections[0]!.lines[0]!)).toEqual([
      'baseMinor',
      'id',
      'quantity',
      'taxMinor',
      'title',
      'totalMinor',
      'unit',
    ]);
    expect(keys(q.seller)).toEqual(['bankDetails', 'name', 'taxLabel']);
    expect(keys(q.totals)).toEqual(['baseMinor', 'taxMinor', 'totalMinor']);
    const before = JSON.stringify(q);
    d.sections[0]!.title = 'mutated';
    d.parts[0]!.sectionIds.reverse();
    d.parts[0]!.sectionIds.push('mutated');
    d.seller.name = 'mutated';
    d.calculation.lines[0]!.title = 'mutated';
    expect(JSON.stringify(q)).toBe(before);
    for (const text of [
      before,
      renderPublicQuoteHtml(q),
      renderQuotePrintHtml(q),
    ]) {
      for (const value of [
        '58362243',
        'PRIVATE-',
        'private-',
        'DO-NOT-EXPORT',
        'internalCostMinor',
        'internalSource',
        'internalMargin',
        'sellerId',
        'tokenHash',
        'audit',
      ])
        expect(text).not.toContain(value);
    }
  });
  it('retains the minor places above Number.MAX_SAFE_INTEGER in JSON, portal and print', () => {
    const d = draft();
    const item = d.calculation.lines[0]!;
    item.baseMinor = '90071992547409931234';
    item.taxMinor = '2';
    item.totalMinor = '90071992547409931236';
    const q = projectQuote(d, 'public-rev-1', 1);
    expect(q.totals).toEqual({
      baseMinor: '90071992547409932251',
      taxMinor: '27',
      totalMinor: '90071992547409932278',
    });
    for (const html of [renderPublicQuoteHtml(q), renderQuotePrintHtml(q)])
      expect(html.replace(/\s/g, '')).toContain('900719925474099322,78');
  });
  type Change = (x: LabDraft) => void;
  it.each<[string, Change]>([
    [
      'unready calculation',
      (x) => {
        x.calculation.ready = false;
      },
    ],
    [
      'wrong seller version',
      (x) => {
        x.seller.profileVersion = 'other';
      },
    ],
    [
      'wrong revision',
      (x) => {
        x.technicalRevisionId = 'other';
      },
    ],
    [
      'overlap',
      (x) => {
        x.parts[0]!.sectionIds.push('sec-power');
      },
    ],
    [
      'uncovered section',
      (x) => {
        x.parts.pop();
      },
    ],
    [
      'unknown section',
      (x) => {
        x.parts[0]!.sectionIds[0] = 'other';
      },
    ],
    [
      'line in unknown section',
      (x) => {
        x.calculation.lines[0]!.sectionId = 'other';
      },
    ],
    [
      'duplicate line ID',
      (x) => {
        x.calculation.lines[1]!.id = x.calculation.lines[0]!.id;
      },
    ],
    [
      'unknown detail',
      (x) => {
        x.detailSectionIds = ['other'];
      },
    ],
    [
      'full detail as mixed',
      (x) => {
        x.detailSectionIds.push('sec-drive');
      },
    ],
    [
      'unreconciled row',
      (x) => {
        x.calculation.lines[0]!.totalMinor = '10421';
      },
    ],
    [
      'scientific notation',
      (x) => {
        x.calculation.lines[0]!.baseMinor = '104e2';
      },
    ],
    [
      'leading zeros',
      (x) => {
        x.calculation.lines[0]!.taxMinor = '020';
      },
    ],
    [
      'negative values',
      (x) => {
        x.calculation.lines[0]!.taxMinor = '-1';
      },
    ],
  ])('does not project %s', (_label, change) => {
    const d = draft();
    change(d);
    expect(() => projectQuote(d, 'revision', 1)).toThrow(QuoteProjectionError);
  });
  it('renders the same order, dates and safe user text in the portal and print, with interactivity only on the portal', () => {
    const q = quote();
    const publicHtml = renderPublicQuoteHtml(q);
    const paper = renderQuotePrintHtml(q);
    for (const html of [publicHtml, paper]) {
      expect(html.indexOf('<h4>Привод')).toBeLessThan(
        html.indexOf('<h4>Питание'),
      );
      expect(html).toContain('Панель &lt;Т1&gt;');
      expect(html).toContain(
        'Стенд &lt;условия&gt; &amp; &quot;тест&quot; и &#39;версия&#39;.',
      );
      expect(html).toContain('datetime="2027-01-10T12:15:03+03:00"');
      expect(html).toContain('09:15:03 UTC');
      expect(html).toContain('Идентификатор версии: public-rev-1');
      expect(html).toContain('1.250 шт.');
      expect(html).toContain('114,62');
      expect(html).not.toContain(hiddenLine);
      expect(html).not.toContain('<условия>');
      expect(html).not.toMatch(/https?:\/\//);
    }
    expect(publicHtml.match(/<script\b/g)).toHaveLength(1);
    expect(publicHtml).toContain('<script defer src="/quote-lab-public.js">');
    expect(publicHtml).toContain('role="status"');
    expect(paper).not.toMatch(/<(script|form|a)\b/i);
  });
});

const configured = process.env.QUOTE_LAB_CHROMIUM_PATH;
const browserAvailable = Boolean(
  configured ||
  existsSync(chromium.executablePath()) ||
  process.env.QUOTE_LAB_PDF_PROOF === '1',
);
const hasPoppler =
  spawnSync('pdftotext', ['-v'], { timeout: 2000, stdio: 'ignore' }).status ===
  0;
const longTimeout = 45_000;

describe('isolated M5 browser and PDF witnesses (local Chromium only)', () => {
  it.runIf(browserAvailable)(
    'produces an actual tagged PDF and closes the print context',
    async () => {
      const result = await renderQuotePdf(quote());
      expect(result.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(result.subarray(-32).toString('ascii')).toContain('%%EOF');
      expect(result.toString('latin1')).toContain('/StructTreeRoot');
    },
    longTimeout,
  );
  it.runIf(browserAvailable && hasPoppler)(
    'preserves searchable Cyrillic and all approved sections in a multi-page PDF without staff/summary-only text',
    async () => {
      const d = draft();
      for (let i = 1; i <= 38; i++)
        d.calculation.lines.push(
          line(
            'extra-' + i,
            'sec-power',
            'Испытательный модуль ' + i,
            '1',
            '100',
            '0',
            '100',
          ),
        );
      const bytes = await renderQuotePdf(projectQuote(d, 'public-rev-1', 1));
      const extract = spawnSync('pdftotext', ['-layout', '-', '-'], {
        input: bytes,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      });
      expect(extract.status, extract.stderr).toBe(0);
      const text = extract.stdout.replace(/\s+/g, ' ');
      expect(
        extract.stdout.split('\f').filter((p) => p.trim()).length,
      ).toBeGreaterThan(1);
      for (const value of [
        'Лаборатория «Север»',
        'ДЕМО-16',
        'Условный сбор А',
        'Панель <Т1>',
        '1.250 шт.',
        'Привод',
        'Питание',
        'Испытательный модуль 38',
        'Стенд <условия> & "тест"',
        '152,62',
      ])
        expect(text).toContain(value);
      for (const value of [
        hiddenLine,
        'private-',
        '58362243',
        'PRIVATE-',
        'Контур клиента',
        'Выразить интерес',
        '/api/public/',
        '/quote/',
      ])
        expect(text).not.toContain(value);
    },
    longTimeout,
  );
  it.runIf(browserAvailable)(
    'fits mobile and desktop, requests only local assets and retries feedback with one event ID',
    async () => {
      const browser = await chromium.launch({
        executablePath: configured || undefined,
        timeout: 15_000,
      });
      try {
        const context = await browser.newContext({
          viewport: { width: 360, height: 800 },
        });
        const page = await context.newPage();
        const posts: { eventId: string; kind: string; message?: string }[] = [];
        const unexpected: string[] = [];
        const origin = 'http://127.0.0.1:18151';
        const url = '/quote/only-local-fixture';
        await context.route('**/*', async (route) => {
          const req = route.request(),
            u = new URL(req.url());
          if (
            u.origin === origin &&
            req.method() === 'GET' &&
            u.pathname === url
          )
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: renderPublicQuoteHtml(quote()),
            });
          if (
            u.origin === origin &&
            req.method() === 'GET' &&
            u.pathname === '/quote-lab-public.js'
          )
            return route.fulfill({
              contentType: 'application/javascript; charset=utf-8',
              body: PUBLIC_QUOTE_JS,
            });
          if (
            u.origin === origin &&
            req.method() === 'POST' &&
            u.pathname === '/api/public/quotes/only-local-fixture/feedback'
          ) {
            posts.push(req.postDataJSON());
            return route.fulfill({
              status: posts.length === 1 ? 503 : posts.length === 3 ? 404 : 201,
              contentType: 'application/json',
              body: '{}',
            });
          }
          unexpected.push(req.method() + ' ' + u.pathname);
          return route.abort();
        });
        await page.goto(origin + url);
        expect(
          await page
            .getByRole('link', { name: 'Скачать PDF' })
            .getAttribute('href'),
        ).toBe(url + '/pdf');
        for (const width of [320, 360, 1440]) {
          await page.setViewportSize({ width, height: 800 });
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          expect(
            await page
              .getByRole('heading', { name: 'Предмет предложения' })
              .isVisible(),
          ).toBe(true);
        }
        const note = page.getByRole('textbox', {
          name: 'Комментарий (необязательно)',
        });
        await note.fill('Проверочный отклик');
        const interest = page.getByRole('button', { name: 'Выразить интерес' });
        await interest.click();
        await page
          .getByText('Отправка не подтверждена.', { exact: false })
          .waitFor();
        await interest.click();
        await page
          .getByText('Интерес отмечен. Заказ не создан.', { exact: true })
          .waitFor();
        expect(posts).toHaveLength(2);
        expect(posts[1]).toEqual(posts[0]);
        expect(posts[0]).toEqual({
          eventId: expect.stringMatching(/^[\da-f-]{36}$/i),
          kind: 'INTEREST',
          message: 'Проверочный отклик',
        });
        await interest.click();
        await page.getByText('Этот отклик уже записан.').waitFor();
        expect(posts).toHaveLength(2);
        await page.getByRole('button', { name: 'Запросить изменения' }).click();
        await page
          .getByText('Ссылка больше недоступна.', { exact: false })
          .waitFor();
        expect(await interest.isDisabled()).toBe(true);
        expect(posts[2]?.eventId).not.toBe(posts[0]?.eventId);
        expect(posts[2]?.kind).toBe('REVISION_REQUESTED');
        expect(
          await page.getByRole('link', { name: 'Скачать PDF' }).count(),
        ).toBe(0);
        expect(unexpected).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    longTimeout,
  );
});
