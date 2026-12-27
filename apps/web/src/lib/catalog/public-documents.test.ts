import { describe, expect, it, vi } from 'vitest';
import {
  getPublicPassports,
  parsePublicDocuments,
  publicDocumentBase,
} from './public-documents';

const slug = 'synthetic-passport';
const id = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000099';
const path = `/v2/public/catalog/products/${slug}/documents/${id}/content`;
const item = {
  id,
  kind: 'PASSPORT',
  displayName: 'Паспорт изделия',
  downloadPath: path,
};
const envelope = (data: unknown = [item]) => ({ data, meta: { requestId } });
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
const prod = {
  APP_ENV: 'production',
  NODE_ENV: 'production',
  API_INTERNAL_URL: 'http://api:3001',
  NEXT_PUBLIC_API_BASE_URL: '/api',
};
const dev = { APP_ENV: 'development', NODE_ENV: 'development' };

describe('public PASSPORT base is explicit and fail closed', () => {
  it('accepts same-origin rooted prefixes and explicit HTTPS public endpoints', () => {
    expect(publicDocumentBase('/', prod)).toBe('');
    expect(publicDocumentBase('/api/v1-proxy/', prod)).toBe('/api/v1-proxy');
    expect(publicDocumentBase('https://api.example.com/', prod)).toBe(
      'https://api.example.com',
    );
    expect(publicDocumentBase('https://api.example.com:8443/api', prod)).toBe(
      'https://api.example.com:8443/api',
    );
    expect(publicDocumentBase('http://127.0.0.1:38001/api', dev)).toBe(
      'http://127.0.0.1:38001/api',
    );
    expect(
      publicDocumentBase('http://127.0.0.1:3001', {
        APP_ENV: 'test',
        NODE_ENV: 'production',
      }),
    ).toBe('http://127.0.0.1:3001');
  });
  it.each([
    undefined,
    '',
    'api',
    ' ',
    '//evil.example.com',
    '//api',
    '/api//path',
    '/api/../bad',
    '/./api',
    '/api/..',
    '/api/%2e%2e',
    '/api%2fother',
    '/api?redirect=evil',
    '/api#x',
    '/api\\evil',
    '/api\n',
    'http://api.example.com',
    'http://api:3001',
    'https://api',
    'https://api.internal',
    'https://localhost',
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://127.1',
    'https://[::1]',
    'https://api.example.com.',
    'https://user:pass@api.example.com',
    'https://api.example.com/api?token=x',
    'https://api.example.com/api#x',
    'https://api.example.com/api/../other',
    'https://api.example.com/api/%2fother',
    'https://api.example.com\\evil',
    'https://api.example.com//evil',
    ' https://api.example.com',
    'https://api.example.com\n',
    'ftp://evil.example.com',
    'javascript:alert(1)',
    'data:text/plain,x',
    'https://api.example.com:99999',
    'http://127.0.0.1:3001',
  ])('rejects unsafe or unconfigured public base %s', (raw) => {
    expect(publicDocumentBase(raw, prod)).toBeNull();
  });
  it('loopback is limited to explicit dev/test origin, not normalized or internal hosts', () => {
    for (const raw of [
      'http://localhost:3001',
      'http://127.1:3001',
      'http://127.0.0.1',
      'http://127.0.0.1:80',
      'https://127.0.0.1:3001',
    ])
      expect(publicDocumentBase(raw, dev)).toBeNull();
    expect(
      publicDocumentBase('http://127.0.0.1:3001', {
        APP_ENV: 'production',
        NODE_ENV: 'development',
      }),
    ).toBeNull();
  });
});

describe('strict canonical public documents envelope', () => {
  it('accepts precise scope and order, including future supported kinds only for validation', () => {
    const scheme = {
      ...item,
      id: otherId,
      kind: 'SCHEME',
      displayName: 'Схема',
      downloadPath: path.replace(id, otherId),
    };
    expect(parsePublicDocuments(envelope([scheme, item]), slug)).toEqual([
      scheme,
      item,
    ]);
    expect(parsePublicDocuments(envelope([]), slug)).toEqual([]);
    expect(
      parsePublicDocuments(
        envelope([{ ...item, displayName: 'Я'.repeat(240) }]),
        slug,
      ),
    ).toHaveLength(1);
  });
  it.each([
    'https://evil.example.com/x',
    '//evil.example.com/x',
    `${path}?x=1`,
    `${path}#x`,
    path.replace(slug, 'other-product'),
    path.replace(id, otherId),
    path.replace('/documents/', '/documents/../'),
    path.replace('/documents/', '/%64ocuments/'),
    path.replace('/documents/', '/documents\\'),
    path + '/',
    path + '\n',
    '/v2/staff/catalog/products/private/document-files/private/content',
    '/api' + path,
  ])(
    'rejects noncanonical or differently scoped downloadPath %s',
    (downloadPath) => {
      expect(
        parsePublicDocuments(envelope([{ ...item, downloadPath }]), slug),
      ).toBeNull();
    },
  );
  it('fails closed on extra fields, duplicate IDs, wrong kind, malformed metadata, control/name/markup', () => {
    for (const value of [
      { ...envelope(), extra: true },
      { data: [item] },
      { ...envelope(), meta: { requestId: 'bad' } },
      { ...envelope(), meta: { requestId, extra: true } },
      envelope([item, item]),
      envelope([{ ...item, sourceRef: 'SECRET' }]),
      envelope([{ ...item, kind: 'OTHER' }]),
      envelope([{ ...item, id: id + '\n' }]),
      envelope([{ ...item, displayName: ' https://example.com' }]),
      envelope([{ ...item, displayName: '<script>' }]),
      envelope([{ ...item, displayName: 'Паспорт\u0000' }]),
      envelope([{ ...item, displayName: 'Паспорт\uFEFF' }]),
      envelope([{ ...item, displayName: 'a'.repeat(241) }]),
      envelope(Array.from({ length: 101 }, () => item)),
    ])
      expect(parsePublicDocuments(value, slug)).toBeNull();
    for (const badSlug of [
      '../other',
      'other/slug',
      slug + '\n',
      'UPPER',
      '',
      'a'.repeat(161),
    ])
      expect(parsePublicDocuments(envelope(), badSlug)).toBeNull();
  });
});

describe('server-only current-render PASSPORT read', () => {
  it('reads one fixed public list with no credentials, no-store and no redirect, not bytes or private host in link', async () => {
    const scheme = {
      ...item,
      id: otherId,
      kind: 'SCHEME',
      downloadPath: path.replace(id, otherId),
    };
    const fetcher = vi.fn(async () => json(envelope([scheme, item])));
    const result = await getPublicPassports(slug, prod, fetcher);
    expect(result).toEqual({
      kind: 'available',
      passports: [{ id, displayName: item.displayName, href: '/api' + path }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      new URL(
        'http://api:3001/v2/public/catalog/products/' + slug + '/documents',
      ),
      expect.objectContaining({
        cache: 'no-store',
        redirect: 'error',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('http://api:3001');
  });
  it('uses explicit HTTPS browser endpoint, not API_INTERNAL_URL or API result authority', async () => {
    const fetcher = vi.fn(async () => json(envelope()));
    expect(
      await getPublicPassports(
        slug,
        { ...prod, NEXT_PUBLIC_API_BASE_URL: 'https://public.example.com/api' },
        fetcher,
      ),
    ).toEqual({
      kind: 'available',
      passports: [
        {
          id,
          displayName: item.displayName,
          href: 'https://public.example.com/api' + path,
        },
      ],
    });
  });
  it('never queries public docs on demo, unknown config or invalid current slug', async () => {
    const fetcher = vi.fn(async () => json(envelope()));
    expect(
      await getPublicPassports(
        slug,
        { ...prod, APP_ENV: 'test', CATALOG_TEST_SITE_ENABLED: 'true' },
        fetcher,
      ),
    ).toEqual({ kind: 'demo' });
    expect(
      await getPublicPassports(
        slug,
        { ...prod, NEXT_PUBLIC_API_BASE_URL: undefined },
        fetcher,
      ),
    ).toEqual({ kind: 'unconfigured' });
    expect(
      await getPublicPassports(
        slug,
        { ...prod, NEXT_PUBLIC_API_BASE_URL: '//evil.example.com' },
        fetcher,
      ),
    ).toEqual({ kind: 'unconfigured' });
    expect(await getPublicPassports(slug + '\n', prod, fetcher)).toEqual({
      kind: 'unavailable',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('distinguishes confirmed empty, unsupported kind-only, missing current scope, and dependency/invalid response', async () => {
    const scheme = { ...item, kind: 'SCHEME' };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(envelope([])))
      .mockResolvedValueOnce(json(envelope([scheme])))
      .mockResolvedValueOnce(json({ code: 'NOT_FOUND' }, 404))
      .mockResolvedValueOnce(json({ code: 'DEPENDENCY_UNAVAILABLE' }, 503))
      .mockResolvedValueOnce(
        json(envelope([{ ...item, downloadPath: path + '?x=1' }])),
      )
      .mockRejectedValueOnce(new Error('redirect blocked'));
    for (const kind of [
      'empty',
      'empty',
      'not-found',
      'unavailable',
      'unavailable',
      'unavailable',
    ])
      expect(await getPublicPassports(slug, prod, fetcher)).toEqual({ kind });
  });
  it('bounded body and exact JSON content type fail closed', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(envelope()), {
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('x'.repeat(256 * 1024 + 1), {
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(envelope()), {
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': '9999999',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{garbled', {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    for (let i = 0; i < 4; i++)
      expect(await getPublicPassports(slug, prod, fetcher)).toEqual({
        kind: 'unavailable',
      });
  });
  it('subsequent renders see approval and terminal revoke, with no stale cache', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(envelope([])))
      .mockResolvedValueOnce(json(envelope()))
      .mockResolvedValueOnce(json(envelope([])))
      .mockResolvedValueOnce(json({ code: 'NOT_FOUND' }, 404));
    expect((await getPublicPassports(slug, prod, fetcher)).kind).toBe('empty');
    expect((await getPublicPassports(slug, prod, fetcher)).kind).toBe(
      'available',
    );
    expect((await getPublicPassports(slug, prod, fetcher)).kind).toBe('empty');
    expect((await getPublicPassports(slug, prod, fetcher)).kind).toBe(
      'not-found',
    );
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});
