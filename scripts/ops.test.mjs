import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireFreePort } from './lib.mjs';
import { checkOrdinaryUpPorts } from './docker-target.mjs';
import { composeUp } from './ops.mjs';

vi.mock('./lib.mjs', () => ({
  composeArgs: vi.fn(),
  project: 'fixture',
  root: process.cwd(),
  run: vi.fn(),
  loadLocalEnv: vi.fn(),
  requireFreePort: vi.fn(),
  requireLocalDocker: vi.fn(),
  reportFailure: vi.fn(),
}));
vi.mock('./host-apps.mjs', () => ({ withHostApps: vi.fn() }));

const empty = { states: {}, resources: { containers: [] } };
const running = (service, port) => ({ service, ports: [{ port }] });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('STDU_ISOLATED_TEST', '0');
  for (const key of [
    'COMPOSE_FILE',
    'COMPOSE_PROJECT_NAME',
    'COMPOSE_PROFILES',
    'COMPOSE_REMOVE_ORPHANS',
    'COMPOSE_COMPATIBILITY',
    'COMPOSE_ENV_FILES',
    'COMPOSE_PATH_SEPARATOR',
  ])
    vi.stubEnv(key, '');
});
afterEach(() => vi.unstubAllEnvs());

describe('ordinary Compose published ports', () => {
  it('checks only the two full-mode loopback ports; smoke overrides cannot retarget ordinary up', async () => {
    vi.stubEnv('STDU_SMOKE_WEB_PORT', '23000');
    vi.stubEnv('STDU_SMOKE_API_PORT', '23001');
    await checkOrdinaryUpPorts(empty);
    expect(requireFreePort.mock.calls).toEqual([[3000], [3001]]);
  });
  it('skips only ports actually bound by already running confirmed services', async () => {
    await checkOrdinaryUpPorts({
      states: { web: { running: true }, api: { running: true } },
      resources: { containers: [running('web', 3000), running('api', 3001)] },
    });
    expect(requireFreePort).not.toHaveBeenCalled();
    await checkOrdinaryUpPorts({
      states: { web: { running: true }, api: { running: true } },
      resources: { containers: [running('web', 3000), running('api', 9999)] },
    });
    expect(requireFreePort.mock.calls).toEqual([[3001]]);
  });
  it('rejects an occupied required port before operation', async () => {
    vi.mocked(requireFreePort).mockImplementation(async (port) => {
      if (port === 3001) throw new Error('test port occupied');
    });
    await expect(checkOrdinaryUpPorts(empty)).rejects.toThrow(
      'test port occupied',
    );
    expect(requireFreePort.mock.calls).toEqual([[3000], [3001]]);
  });
  it('ordinary commands cannot switch to the disposable smoke profile', async () => {
    vi.stubEnv('STDU_ISOLATED_TEST', '1');
    await expect(composeUp()).rejects.toThrow(/isolated smoke profile/);
    expect(requireFreePort).not.toHaveBeenCalled();
  });
  it('host dependency ports use the exact configured values and actual bound owners', async () => {
    vi.stubEnv('POSTGRES_HOST_PORT', '15432');
    vi.stubEnv('REDIS_HOST_PORT', '16379');
    await checkOrdinaryUpPorts(
      {
        states: { postgres: { running: true } },
        resources: { containers: [running('postgres', 15432)] },
      },
      true,
    );
    expect(requireFreePort.mock.calls).toEqual([[16379]]);
    vi.stubEnv('REDIS_HOST_PORT', 'invalid');
    await expect(checkOrdinaryUpPorts(empty, true)).rejects.toThrow(
      /Invalid local/,
    );
  });
  it('rejects unexpected Compose model controls', async () => {
    vi.stubEnv('COMPOSE_REMOVE_ORPHANS', 'true');
    await expect(composeUp()).rejects.toThrow(/Conflicting Compose override/);
    expect(requireFreePort).not.toHaveBeenCalled();
  });
});
