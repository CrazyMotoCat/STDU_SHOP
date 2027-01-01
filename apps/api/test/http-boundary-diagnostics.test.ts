import 'reflect-metadata';
import { Controller, Get, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  HttpBoundaryFilter,
  installRequestBoundary,
} from '../src/identity/http-boundary.js';

class LegacyRoutes {
  unknownFailure() {
    throw new Error('CONFIDENTIAL_HTTP_FIXTURE');
  }

  unavailable() {
    throw new HttpException({ statusCode: 503, message: 'Unavailable' }, 503);
  }

  readiness() {
    throw new HttpException(
      { status: 'not_ready', checks: { redis: 'down' } },
      503,
    );
  }
}

Controller()(LegacyRoutes);
Get('legacy-failure')(
  LegacyRoutes.prototype,
  'unknownFailure',
  Object.getOwnPropertyDescriptor(LegacyRoutes.prototype, 'unknownFailure')!,
);
Get('legacy-unavailable')(
  LegacyRoutes.prototype,
  'unavailable',
  Object.getOwnPropertyDescriptor(LegacyRoutes.prototype, 'unavailable')!,
);
Get('health/ready')(
  LegacyRoutes.prototype,
  'readiness',
  Object.getOwnPropertyDescriptor(LegacyRoutes.prototype, 'readiness')!,
);
class TestModule {}
Module({ controllers: [LegacyRoutes] })(TestModule);

describe('legacy HTTP diagnostics preserve response contracts', () => {
  let app: Awaited<ReturnType<typeof NestFactory.create>>;
  let base: string;
  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    app.use(installRequestBoundary);
    app.useGlobalFilters(new HttpBoundaryFilter());
    await app.listen(0, '127.0.0.1');
    base =
      'http://127.0.0.1:' + (app.getHttpServer().address() as AddressInfo).port;
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each([
    [
      '/legacy-failure',
      500,
      { statusCode: 500, message: 'Internal server error' },
    ],
    ['/legacy-unavailable', 503, { statusCode: 503, message: 'Unavailable' }],
  ] as const)(
    'logs only a request ID and fixed code for %s',
    async (path, status, body) => {
      const log = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const spoofedId = 'c6127d72-8b84-4f4a-b452-e426d0e01c48';
        const response = await fetch(
          base + path + '?CONFIDENTIAL_QUERY_FIXTURE',
          {
            headers: {
              'x-request-id': spoofedId,
              cookie: 'secret=CONFIDENTIAL_COOKIE_FIXTURE',
            },
          },
        );
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual(body);
        const requestId = response.headers.get('x-request-id');
        expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
        expect(requestId).not.toBe(spoofedId);
        expect(log).toHaveBeenCalledExactlyOnceWith(
          JSON.stringify({
            code: status === 503 ? 'DEPENDENCY_UNAVAILABLE' : 'INTERNAL_ERROR',
            requestId,
          }),
        );
      } finally {
        log.mockRestore();
      }
    },
  );

  it('does not log ordinary readiness polling failure or change the 503 body', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await fetch(base + '/health/ready');
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: 'not_ready',
        checks: { redis: 'down' },
      });
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
