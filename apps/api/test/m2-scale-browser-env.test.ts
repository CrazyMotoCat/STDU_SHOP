import { afterEach, expect, it, vi } from 'vitest';
import { m2ScaleBrowserEnvironment } from './fixtures/m2-scale-ui.js';

afterEach(() => {
  vi.unstubAllEnvs();
});
it('the real scale browser receives OS/tool environment, never disposable DB or provider credentials', () => {
  vi.stubEnv('LD_LIBRARY_PATH', '/synthetic-runtime-libraries');
  vi.stubEnv('TMPDIR', '/synthetic-temp');
  for (const key of [
    'MIGRATION_DATABASE_URL',
    'STAFF_DATABASE_URL',
    'REDIS_URL',
    'SUPPLIER_INGESTION_TOKEN',
    'M23_TEST_RUN_PROOF',
    'M2_UNKNOWN_PROVIDER_TOKEN',
  ])
    vi.stubEnv(key, 'synthetic-sentinel');
  const env = m2ScaleBrowserEnvironment();
  expect(env.LD_LIBRARY_PATH).toBe('/synthetic-runtime-libraries');
  expect(env.TMPDIR).toBe('/synthetic-temp');
  for (const key of [
    'MIGRATION_DATABASE_URL',
    'STAFF_DATABASE_URL',
    'REDIS_URL',
    'SUPPLIER_INGESTION_TOKEN',
    'M23_TEST_RUN_PROOF',
    'M2_UNKNOWN_PROVIDER_TOKEN',
  ])
    expect(env).not.toHaveProperty(key);
});
