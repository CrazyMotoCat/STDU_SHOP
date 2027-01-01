import { describe, expect, it, vi } from 'vitest';
import { readinessHandler } from './health';

describe('web readiness', () => {
  it('checks API readiness without caching', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const response = await readinessHandler(() => 'http://api:3001', request)();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ready' });
    expect(request.mock.calls[0]?.[0].toString()).toBe(
      'http://api:3001/health/ready',
    );
    expect(request.mock.calls[0]?.[1]?.cache).toBe('no-store');
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
  it('propagates an unavailable API as 503', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));
    expect(
      (await readinessHandler(() => 'http://api:3001', request)()).status,
    ).toBe(503);
  });
  it('sanitizes connection errors and missing configuration', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('private secret'));
    const response = await readinessHandler(() => 'http://api:3001', request)();
    expect(await response.text()).not.toContain('secret');
    expect(response.status).toBe(503);
    expect((await readinessHandler(() => undefined, request)()).status).toBe(
      503,
    );
  });
});

const uuid4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
describe('web diagnostic trust boundary', () => {
  it('uses the literal UUID only from a direct response, suppresses repeats and ignores response text', async () => {
    const peer = 'ec0f8715-0408-423f-9155-ea963d533daf';
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const request = vi.fn<typeof fetch>();
    const get = readinessHandler(() => 'http://api:3001', request);
    try {
      const bad = new Response('PRIVATE_RESPONSE', {
        status: 503,
        headers: { 'x-request-id': peer },
      });
      request.mockResolvedValue(bad);
      await get();
      await get();
      expect(log.mock.calls).toEqual([
        [JSON.stringify({ code: 'READINESS_DOWN', requestId: peer })],
      ]);
      request.mockRejectedValue(new Error('PRIVATE_DRIVER'));
      expect((await get()).status).toBe(503);
      await get();
      expect(log.mock.calls).toHaveLength(2);
      expect(JSON.parse(log.mock.calls[1]![0])).toEqual({
        code: 'READINESS_UNREACHABLE',
        requestId: expect.stringMatching(uuid4),
      });
      expect(log.mock.calls[1]![0]).not.toContain(peer);
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE');
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    null,
    'PRIVATE_ID',
    '491c55d1-468d-1e72-b970-a60974bc39e8',
    '00000000-0000-4000-8000-000000000000, PRIVATE_ID',
  ])(
    'does not promote a missing, invalid, non-v4 or duplicated upstream ID',
    async (peer) => {
      const log = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const request = vi.fn<typeof fetch>().mockResolvedValue(
          new Response(null, {
            headers: peer ? { 'x-request-id': peer } : undefined,
          }),
        );
        expect(
          (await readinessHandler(() => 'http://api:3001', request)()).status,
        ).toBe(200);
        const row = JSON.parse(log.mock.calls[0]![0]);
        expect(row).toEqual({
          code: 'READINESS_UP',
          requestId: expect.stringMatching(uuid4),
        });
        expect(row.requestId).not.toBe(peer);
      } finally {
        log.mockRestore();
      }
    },
  );

  it('preserves health results if the diagnostic stream cannot write', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {
      throw new Error('PRIVATE_SINK');
    });
    try {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 200 }));
      expect(
        await (
          await readinessHandler(() => 'http://api:3001', request)()
        ).json(),
      ).toEqual({ status: 'ready' });
    } finally {
      log.mockRestore();
    }
  });
});
