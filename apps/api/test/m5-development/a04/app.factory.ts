import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import type { Redis } from 'ioredis';
import {
  DATABASE,
  PrismaDatabase,
  REDIS,
} from '../../../src/database/database.module.js';
import {
  HttpBoundaryFilter,
  installRequestBoundary,
} from '../../../src/identity/http-boundary.js';
import { StaffError } from '../../../src/identity/errors.js';
import {
  assertA04RuntimeTarget,
  type A04Receipt,
} from './install/ownership.js';
import { A04DevelopmentModule } from './module.js';
import {
  assertA04Profile,
  assertRedisProof,
  type RedisProof,
} from './profile.js';
import { qIngress } from './ingress.js';

// Explicit test-only startup. The caller supplies owner-pinned receipt (no
// credentials), the runtime's actual pooled database identity and Redis are
// verified before init/listen. No normal AppModule or scanner import.
export async function createA04DevelopmentApp(
  receipt: A04Receipt,
  redisProof: RedisProof,
  configure?: (app: INestApplication) => void | Promise<void>,
) {
  assertA04Profile(receipt, redisProof);
  const app = await NestFactory.create(
    A04DevelopmentModule.forReceipt(receipt),
    {
      bodyParser: false,
      abortOnError: false,
      logger: false,
    },
  );
  try {
    await assertA04RuntimeTarget(app.get<PrismaDatabase>(DATABASE), receipt);
    await assertRedisProof(app.get<Redis>(REDIS), redisProof);
    app.getHttpAdapter().getInstance().disable('x-powered-by');
    app.use(installRequestBoundary);
    app.use(qIngress);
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
    await assertA04RuntimeTarget(app.get<PrismaDatabase>(DATABASE), receipt);
    await assertRedisProof(app.get<Redis>(REDIS), redisProof);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
