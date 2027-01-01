import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { root } from './lib.mjs';
import { withProcesses } from './process-lifecycle.mjs';

export function smokePorts(mode, env = process.env) {
  return {
    web: env.STDU_SMOKE_WEB_PORT ?? '3000',
    api: mode === 'host' ? '3001' : (env.STDU_SMOKE_API_PORT ?? '3001'),
    ingestion: env.STDU_SMOKE_INGESTION_PORT ?? '8000',
  };
}

export function hostDefinitions({ smoke = false } = {}) {
  const web = resolve(root, 'apps/web');
  const api = resolve(root, 'apps/api');
  const requireWeb = createRequire(resolve(web, 'package.json'));
  const requireRoot = createRequire(resolve(root, 'package.json'));
  const python = resolve(
    root,
    'services/ingestion/.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  const ports = smoke
    ? smokePorts('host')
    : { web: '3000', api: '3001', ingestion: '8000' };
  const hostEnv = smoke
    ? { ...process.env, API_INTERNAL_URL: `http://127.0.0.1:${ports.api}` }
    : process.env;
  return [
    {
      name: 'web',
      command: process.execPath,
      args: [
        requireWeb.resolve('next/dist/bin/next'),
        smoke ? 'start' : 'dev',
        '--hostname',
        '127.0.0.1',
        '--port',
        ports.web,
      ],
      cwd: web,
      env: { ...hostEnv, NEXT_TELEMETRY_DISABLED: '1' },
    },
    {
      name: 'api',
      command: process.execPath,
      args: smoke
        ? ['dist/main.js']
        : [requireRoot.resolve('tsx/cli'), 'watch', 'src/main.ts'],
      cwd: api,
      env: {
        ...hostEnv,
        HOST: '127.0.0.1',
        PORT: ports.api,
        INGESTION_INTERNAL_URL: smoke
          ? `http://127.0.0.1:${ports.ingestion}`
          : (process.env.INGESTION_INTERNAL_URL ?? 'http://127.0.0.1:8000'),
      },
    },
    {
      name: 'ingestion',
      env: hostEnv,
      command: python,
      args: [
        '-m',
        'uvicorn',
        'ingestion.main:app',
        '--no-access-log',
        '--log-config',
        resolve(root, 'services/ingestion/src/ingestion/uvicorn-logging.json'),
        '--host',
        '127.0.0.1',
        '--port',
        ports.ingestion,
        ...(smoke
          ? []
          : ['--reload', '--reload-dir', 'services/ingestion/src']),
      ],
    },
  ];
}

export function withHostApps(operation, options = {}) {
  return withProcesses(hostDefinitions(options), operation, options);
}
