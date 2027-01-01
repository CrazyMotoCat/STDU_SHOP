import { describe, expect, it } from 'vitest';
import {
  browserInputs,
  catalogReadTarget,
  labInputs,
  labMigrationInputs,
} from './lab-inputs.mjs';

describe('M2 isolated input allowlists', () => {
  it('only carries explicit tool paths, strips all generated and ambient secret/provider/redirect configuration from a browser', () => {
    const input = {
      PATH: '/tools',
      HOME: '/home/runner',
      LD_LIBRARY_PATH: '/lib',
      TMPDIR: '/owned',
      PLAYWRIGHT_BROWSERS_PATH: '/browser',
      M2_FINAL_PG_BIN: '/pg',
      M2_FINAL_AV_DB: '/signatures',
      PRISMA_SCHEMA_ENGINE_BINARY: '/engine',
      NODE_OPTIONS: 'flag',
      CHECKPOINT_DISABLE: 'ambient-ignored',
      PGOPTIONS: 'flag',
      HTTP_PROXY: 'proxy',
      SUPPLIER_INGESTION_TOKEN: 'sentinel',
      STAFF_DATABASE_URL: 'sentinel',
      M2_FINAL_UNRECOGNIZED: 'sentinel',
      OPENAI_API_KEY: 'synthetic-sentinel',
    };
    expect(labInputs(input)).toEqual({
      PATH: '/tools',
      HOME: '/home/runner',
      LD_LIBRARY_PATH: '/lib',
      TMPDIR: '/owned',
      PLAYWRIGHT_BROWSERS_PATH: '/browser',
      PRISMA_SCHEMA_ENGINE_BINARY: '/engine',
      M2_FINAL_PG_BIN: '/pg',
      M2_FINAL_AV_DB: '/signatures',
    });
    expect(browserInputs(input)).toEqual({
      PATH: '/tools',
      HOME: '/home/runner',
      LD_LIBRARY_PATH: '/lib',
      TMPDIR: '/owned',
      TZ: 'UTC',
      LANG: 'C.UTF-8',
    });
  });
  it('fixes the synthetic migration checkpoint opt-out without inheriting arbitrary settings', () => {
    const base = {
      PATH: '/tools',
      HOME: '/owned-home',
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      NEXT_TELEMETRY_DISABLED: '1',
      XDG_CONFIG_HOME: '/owned-config',
      PRISMA_SCHEMA_ENGINE_BINARY: '/engine',
      CHECKPOINT_DISABLE: '0',
      MIGRATION_DATABASE_URL: 'untrusted-sentinel',
      STDU_RUNTIME_PASSWORD: 'untrusted-sentinel',
      STAFF_DATABASE_URL: 'untrusted-sentinel',
      NODE_OPTIONS: 'untrusted-flag',
      HTTP_PROXY: 'untrusted-proxy',
      OPENAI_API_KEY: 'synthetic-sentinel',
      M2_FINAL_UNRECOGNIZED: 'untrusted-setting',
    };
    expect(
      labMigrationInputs(
        base,
        'owned-synthetic-url',
        'owned-synthetic-password',
      ),
    ).toEqual({
      PATH: '/tools',
      HOME: '/owned-home',
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      NEXT_TELEMETRY_DISABLED: '1',
      XDG_CONFIG_HOME: '/owned-config',
      PRISMA_SCHEMA_ENGINE_BINARY: '/engine',
      MIGRATION_DATABASE_URL: 'owned-synthetic-url',
      STDU_RUNTIME_PASSWORD: 'owned-synthetic-password',
      CHECKPOINT_DISABLE: '1',
    });
    expect(labInputs(base)).not.toHaveProperty('CHECKPOINT_DISABLE');
    expect(browserInputs(base)).not.toHaveProperty('CHECKPOINT_DISABLE');
  });
  it.each([
    '/v1/public/catalog/products?q=test',
    '/v2/public/example',
    '/health/live',
    '/v1/public/catalog/products?q=%2F%2Fexample.invalid',
  ])('only routes an origin-form public GET to the owned API: %s', (raw) => {
    expect(catalogReadTarget('GET', raw)).toMatchObject({
      hostname: '127.0.0.1',
      port: 3001,
      path: raw,
    });
  });
  it.each([
    'https://example.invalid/v1/public/catalog',
    '//example.invalid/v1/public/catalog',
    '/\\example.invalid/v1/public/run',
    '/v1/public/a#fragment',
    '/v1/public/../../staff/x',
    '/v1/public/%2e%2e/staff',
    '/v1/staff/catalog/products',
    ' /v1/public/x',
    '/v1/public/x\n',
  ])('rejects unsafe/nonpublic target without any network: %s', (raw) => {
    expect(catalogReadTarget('GET', raw)).toBeNull();
  });
  it('rejects non-read methods', () => {
    expect(catalogReadTarget('POST', '/v1/public/anything')).toBeNull();
  });
});
