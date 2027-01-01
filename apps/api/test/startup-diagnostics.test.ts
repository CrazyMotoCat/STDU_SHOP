import 'reflect-metadata';
import {
  ConsoleLogger,
  Controller,
  Get,
  Inject,
  Logger,
  Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { startApi, startupNestOptions } from '../src/startup.js';

const configuration = {
  APP_ENV: 'development',
  COOKIE_PROFILE: 'loopback',
  HOST: '127.0.0.1',
  PORT: '3001',
  STAFF_ORIGINS: 'http://127.0.0.1:3000',
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test',
  REDIS_URL: 'redis://127.0.0.1:6379/0',
  SESSION_HMAC_KEY: 'a'.repeat(64),
  RATE_LIMIT_KEY: 'b'.repeat(64),
};

function application() {
  return {
    init: vi.fn(async () => undefined),
    listen: vi.fn(async () => undefined),
    flushLogs: vi.fn(),
  };
}

describe('API startup diagnostics', () => {
  it('distinguishes invalid configuration without passing its value to logging', async () => {
    const create = vi.fn(async () => application());
    expect(
      await startApi({ ...configuration, PORT: 'private-test-input' }, create),
    ).toBe('API_CONFIG_FAILED');
    expect(create).not.toHaveBeenCalled();
  });

  it('exits the real entrypoint with only a static configuration failure marker', () => {
    const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const loader = new URL(
      '../../../node_modules/tsx/dist/loader.mjs',
      import.meta.url,
    ).href;
    const result = spawnSync(process.execPath, ['--import', loader, main], {
      env: {
        ...configuration,
        SystemRoot: process.env.SystemRoot,
        APP_ENV: 'CONFIDENTIAL_CONFIG_FIXTURE',
      },
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(
      JSON.stringify({ code: 'API_CONFIG_FAILED' }),
    );
  });

  it.each([
    ['blocked', 'process.stderr.write = () => false;'],
    [
      'throws',
      "process.stderr.write = () => { throw new Error('CONFIDENTIAL_WRITE_FIXTURE'); };",
    ],
    [
      'emits error',
      "process.stderr.write = () => { setImmediate(() => process.stderr.emit('error', new Error('CONFIDENTIAL_WRITE_FIXTURE'))); return false; };",
    ],
  ])(
    'has bounded fatal exit when the diagnostic stream %s and a live handle remains',
    (_name, fault) => {
      const main = new URL('../src/main.ts', import.meta.url).href;
      const loader = new URL(
        '../../../node_modules/tsx/dist/loader.mjs',
        import.meta.url,
      ).href;
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          loader,
          '--input-type=module',
          '--eval',
          `${fault} setInterval(() => {}, 250); await import(${JSON.stringify(main)});`,
        ],
        {
          env: {
            ...configuration,
            SystemRoot: process.env.SystemRoot,
            APP_ENV: 'CONFIDENTIAL_CONFIG_FIXTURE',
          },
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    },
  );

  it('distinguishes creation and initialization from bind failures', async () => {
    expect(
      await startApi(configuration, async () => {
        throw new Error('confidential fixture');
      }),
    ).toBe('API_INIT_FAILED');

    const app = application();
    app.init.mockRejectedValueOnce(new Error('confidential fixture'));
    expect(await startApi(configuration, async () => app)).toBe(
      'API_INIT_FAILED',
    );
    expect(app.listen).not.toHaveBeenCalled();
    expect(app.flushLogs).not.toHaveBeenCalled();

    app.listen.mockRejectedValueOnce(new Error('confidential fixture'));
    expect(await startApi(configuration, async () => app)).toBe(
      'API_LISTEN_FAILED',
    );
    expect(app.flushLogs).not.toHaveBeenCalled();
  });

  it('initializes, binds configured endpoint and restores normal logs on success', async () => {
    const app = application();
    expect(await startApi(configuration, async () => app)).toBeNull();
    expect(app.init).toHaveBeenCalledOnce();
    expect(app.listen).toHaveBeenCalledExactlyOnceWith(3001, '127.0.0.1');
    expect(app.flushLogs).toHaveBeenCalledOnce();
  });

  it('flushes real Nest startup logs and leaves later runtime logging active on success', async () => {
    const log = vi.fn();
    const logger = { log, error: log, warn: log, debug: log, verbose: log };
    class EmptyModule {}
    Module({})(EmptyModule);
    let candidate: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
    try {
      expect(
        await startApi(configuration, async () => {
          const app = await NestFactory.create(EmptyModule, {
            ...startupNestOptions,
            logger,
          });
          candidate = app;
          return {
            init: () => app.init(),
            // The helper forwards the configured endpoint (covered above);
            // bind the minimal control app to a kernel-selected free port.
            listen: () => app.listen(0, '127.0.0.1'),
            flushLogs: () => app.flushLogs(),
          };
        }),
      ).toBeNull();
      expect(log).toHaveBeenCalled();
      log.mockClear();
      Logger.log('RUNTIME_LOG_CONTROL');
      expect(log).toHaveBeenCalledWith('RUNTIME_LOG_CONTROL');
    } finally {
      await candidate?.close();
      Logger.overrideLogger(false);
      Logger.flush();
      Logger.overrideLogger(new ConsoleLogger());
    }
  });

  it('handles a real Nest DI initialization failure without flushing its diagnostic text', async () => {
    const log = vi.fn();
    const logger = { log, error: log, warn: log, debug: log, verbose: log };
    class BrokenController {
      constructor(_broken: unknown) {
        void _broken;
      }
    }
    Inject('broken')(BrokenController, undefined, 0);
    Controller()(BrokenController);
    class BrokenModule {}
    Module({
      controllers: [BrokenController],
      providers: [
        {
          provide: 'broken',
          useFactory: () => {
            throw new Error('CONFIDENTIAL_DI_FIXTURE');
          },
        },
      ],
    })(BrokenModule);
    try {
      expect(
        await startApi(configuration, () =>
          NestFactory.create(BrokenModule, { ...startupNestOptions, logger }),
        ),
      ).toBe('API_INIT_FAILED');
      expect(log).not.toHaveBeenCalled();
    } finally {
      // The production process exits on startup failure; clear the test
      // process's buffer without printing the synthetic exception.
      Logger.overrideLogger(false);
      Logger.flush();
      Logger.overrideLogger(new ConsoleLogger());
    }
  });

  it('handles real local bind failure and keeps the previous listener alive', async () => {
    const log = vi.fn();
    const logger = { log, error: log, warn: log, debug: log, verbose: log };
    class TestController {
      root() {
        return { ok: true };
      }
    }
    Controller()(TestController);
    Get()(
      TestController.prototype,
      'root',
      Object.getOwnPropertyDescriptor(TestController.prototype, 'root')!,
    );
    class TestModule {}
    Module({ controllers: [TestController] })(TestModule);

    const occupied = await NestFactory.create(TestModule, {
      logger: false,
      abortOnError: false,
    });
    await occupied.listen(0, '127.0.0.1');
    const port = (occupied.getHttpServer().address() as AddressInfo).port;
    let candidate: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
    try {
      // HTTPS configuration accepts arbitrary valid ports; no TLS service is
      // created by this minimal Nest test module.
      const env = {
        ...configuration,
        APP_ENV: 'production',
        COOKIE_PROFILE: 'https',
        PORT: String(port),
        STAFF_ORIGINS: 'https://test.invalid',
        PUBLIC_WEB_ORIGIN: 'https://test.invalid',
        TRUSTED_PROXY_ADDRESS: '127.0.0.1',
      };
      expect(
        await startApi(env, async () => {
          candidate = await NestFactory.create(TestModule, {
            ...startupNestOptions,
            logger,
          });
          return candidate;
        }),
      ).toBe('API_LISTEN_FAILED');
      expect(log).not.toHaveBeenCalled();
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({
        ok: true,
      });
    } finally {
      await candidate?.close();
      await occupied.close();
      Logger.overrideLogger(false);
      Logger.flush();
      Logger.overrideLogger(new ConsoleLogger());
    }
  });
});
