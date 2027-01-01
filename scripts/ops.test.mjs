import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compose, requireFreePort, runningServices } from './lib.mjs';
import { composeUp } from './ops.mjs';

vi.mock('./lib.mjs', () => ({
  compose: vi.fn(),
  loadLocalEnv: vi.fn(),
  requireFreePort: vi.fn(),
  requireLocalDocker: vi.fn(),
  runningServices: vi.fn(),
  reportFailure: vi.fn(),
}));
vi.mock('./host-apps.mjs', () => ({ withHostApps: vi.fn() }));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe('full Compose ports', () => {
  it('checks only the two ports published on the host', async () => {
    vi.stubEnv('STDU_ISOLATED_TEST', '0');
    vi.mocked(runningServices).mockResolvedValue([]);
    await composeUp();
    expect(requireFreePort.mock.calls).toEqual([[3000], [3001]]);
    expect(compose).toHaveBeenCalledExactlyOnceWith([
      'up',
      '-d',
      '--build',
      '--wait',
      '--wait-timeout',
      '180',
    ]);
  });

  it('does not reject ports owned by the already running Compose apps', async () => {
    vi.mocked(runningServices).mockResolvedValue(['web', 'api']);
    await composeUp();
    expect(requireFreePort).not.toHaveBeenCalled();
    expect(compose).toHaveBeenCalledOnce();
  });

  it.each([
    ['0', '23000', '23001', 3000, 3001],
    ['1', '23000', '23001', 23000, 23001],
    ['1', '', '', 3000, 3001],
  ])(
    'checks the mapped ports before starting (isolated=%s, web=%s, api=%s)',
    async (isolated, webOverride, apiOverride, webPort, apiPort) => {
      vi.stubEnv('STDU_ISOLATED_TEST', isolated);
      vi.stubEnv('STDU_SMOKE_WEB_PORT', webOverride);
      vi.stubEnv('STDU_SMOKE_API_PORT', apiOverride);
      vi.mocked(runningServices).mockResolvedValue([]);
      vi.mocked(requireFreePort).mockImplementation(async (port) => {
        if (port === apiPort) throw new Error('test port occupied');
      });

      await expect(composeUp()).rejects.toThrow('test port occupied');
      expect(requireFreePort.mock.calls).toEqual([[webPort], [apiPort]]);
      expect(compose).not.toHaveBeenCalled();
    },
  );
});
