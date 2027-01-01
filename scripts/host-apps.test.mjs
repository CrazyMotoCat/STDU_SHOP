import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostDefinitions, smokePorts } from './host-apps.mjs';

afterEach(() => vi.unstubAllEnvs());

describe('host app ports', () => {
  it('uses the same smoke API endpoint for Next.js and FastAPI', () => {
    vi.stubEnv('API_INTERNAL_URL', 'http://127.0.0.1:19999');
    vi.stubEnv('STDU_SMOKE_WEB_PORT', '23000');
    vi.stubEnv('STDU_SMOKE_API_PORT', '23001');
    vi.stubEnv('STDU_SMOKE_INGESTION_PORT', '28000');

    const [web, api, ingestion] = hostDefinitions({ smoke: true });
    expect(web.args).toContain('23000');
    expect(web.env.API_INTERNAL_URL).toBe('http://127.0.0.1:3001');
    expect(api.env.PORT).toBe('3001');
    expect(smokePorts('compose').api).toBe('23001');
    expect(api.env.INGESTION_INTERNAL_URL).toBe('http://127.0.0.1:28000');
    expect(ingestion.args).toContain('28000');
    expect(ingestion.env.API_INTERNAL_URL).toBe(web.env.API_INTERNAL_URL);
    expect(ingestion.args).toContain('--no-access-log');
    expect(ingestion.args[ingestion.args.indexOf('--log-config') + 1]).toMatch(
      /uvicorn-logging\.json$/,
    );
  });

  it('keeps the normal development bindings', () => {
    vi.stubEnv('STDU_SMOKE_API_PORT', '23001');
    vi.stubEnv('API_INTERNAL_URL', 'http://127.0.0.1:3001');

    const [web, api, ingestion] = hostDefinitions();
    expect(web.args).toContain('3000');
    expect(api.env.PORT).toBe('3001');
    expect(ingestion.args).toContain('8000');
    expect(web.env.API_INTERNAL_URL).toBe('http://127.0.0.1:3001');
  });
});
