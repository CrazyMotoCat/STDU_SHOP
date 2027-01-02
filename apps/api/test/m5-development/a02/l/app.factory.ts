import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import type { Redis } from 'ioredis';
import {
  DATABASE,
  PrismaDatabase,
  REDIS,
} from '../../../../src/database/database.module.js';
import {
  HttpBoundaryFilter,
  installRequestBoundary,
} from '../../../../src/identity/http-boundary.js';
import { StaffError } from '../../../../src/identity/errors.js';
import {
  assertA02LRuntimeTarget,
  type A02LReceipt,
} from './install/ownership.js';
import { A02LDevelopmentModule } from './module.js';
import {
  assertA02LProfile,
  assertRedisProof,
  type RedisProof,
} from './profile.js';
import { m5Ingress } from '../../ingress.js';

// Explicit test-only startup. The caller supplies owner-pinned receipt (no
// credentials), the runtime's actual pooled database identity and Redis are
// verified before init/listen. No normal AppModule or scanner import.
export async function createA02LDevelopmentApp(
  receipt: A02LReceipt,
  redisProof: RedisProof,
  configure?: (app: INestApplication) => void | Promise<void>,
) {
  assertA02LProfile(receipt, redisProof);
  const app = await NestFactory.create(
    A02LDevelopmentModule.forReceipt(receipt),
    {
      bodyParser: false,
      abortOnError: false,
      logger: false,
    },
  );
  try {
    await assertA02LRuntimeTarget(app.get<PrismaDatabase>(DATABASE), receipt);
    await assertRedisProof(app.get<Redis>(REDIS), redisProof);
    app.getHttpAdapter().getInstance().disable('x-powered-by');
    app.use(installRequestBoundary);
    app.use(m5Ingress);
    app.use(
      express.json({ limit: '64kb', strict: true, type: 'application/json' }),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        exceptionFactory: (errors) =>
          new StaffError(
            'VALIDATION_ERROR',
            errors.slice(0, 100).map((e) => ({
              field: e.property.slice(0, 100),
              code: 'INVALID',
            })),
          ),
      }),
    );
    app.useGlobalFilters(new HttpBoundaryFilter());
    if (configure) await configure(app);
    await app.init();
    // Recheck actual owner marker and Redis nonce immediately before the caller
    // can expose a listener. Neither proof gives business permissions.
    await assertA02LRuntimeTarget(app.get<PrismaDatabase>(DATABASE), receipt);
    await assertRedisProof(app.get<Redis>(REDIS), redisProof);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
