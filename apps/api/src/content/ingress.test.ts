import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { contentIngress, CONTENT_BODY_LIMIT } from './ingress.js';
import { installRequestBoundary } from '../identity/http-boundary.js';
import { StaffError } from '../identity/errors.js';
describe('content transport through the actual ordered Express parsers', () => {
  let server: Server, origin: string;
  beforeAll(async () => {
    const app = express();
    app.use(installRequestBoundary);
    app.use(contentIngress);
    app.use(express.json({ limit: '2mb' }));
    app.post(['/v1/staff/content/pages', '/legacy'], (req, res) =>
      res.json({ title: req.body.title }),
    );
    app.use(
      (err: unknown, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) return next(err);
        if (err instanceof StaffError) {
          res.status(err.getStatus()).json({ code: err.code });
          return;
        }
        res.sendStatus(500);
      },
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((ok, fail) =>
        server.close((e) => (e ? fail(e) : ok())),
      );
    }
  });
  const post = (
    path: string,
    body: BodyInit,
    headers: Record<string, string> = {},
  ) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
  it('retains the established request id/cache boundary on malformed content', async () => {
    const r = await post(
      '/V1/STAFF/CONTENT/PAGES/',
      '{"title":"Test","\\u0074itle":"Test"}',
    );
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ code: 'VALIDATION_ERROR' });
    expect(r.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });
  it('bounds uncompressed and gzip-expanded wire bytes inclusively, without changing legacy parsing', async () => {
    const start = '{"title":"OK"}';
    const raw =
      start + ' '.repeat(CONTENT_BODY_LIMIT - Buffer.byteLength(start));
    expect((await post('/v1/staff/content/pages', raw)).status).toBe(200);
    expect((await post('/v1/staff/content/pages', raw + ' ')).status).toBe(413);
    expect(
      (
        await post(
          '/v1/staff/content/pages',
          new Uint8Array(gzipSync(raw + ' ')),
          { 'Content-Encoding': 'gzip' },
        )
      ).status,
    ).toBe(413);
    expect((await post('/legacy', raw + ' ')).status).toBe(200);
  });
  it('rejects unsupported types/encodings, invalid UTF‑8 and damaged compressed bodies', async () => {
    const base = '/v1/staff/content/pages';
    expect(
      (await post(base, '{}', { 'Content-Type': 'text/plain' })).status,
    ).toBe(415);
    expect(
      (await post(base, '{}', { 'Content-Encoding': 'not-supported' })).status,
    ).toBe(415);
    expect((await post(base, Uint8Array.from([0xc3, 0x28]))).status).toBe(400);
    expect(
      (await post(base, '{}', { 'Content-Encoding': 'gzip' })).status,
    ).toBe(400);
  });
});
