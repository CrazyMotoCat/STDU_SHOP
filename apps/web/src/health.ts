import { randomUUID } from 'node:crypto';

type ReadinessCode =
  'READINESS_UP' | 'READINESS_DOWN' | 'READINESS_UNREACHABLE';
const uuid4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function readinessHandler(
  baseUrl: () => string | undefined,
  request: typeof fetch = fetch,
) {
  let previous: ReadinessCode | undefined;
  function observe(code: ReadinessCode, peer: string | null = null) {
    if (previous === code) return;
    previous = code;
    // The peer is the direct *response* of the configured Nest API. Never read
    // an incoming request ID, URL, body, cookie or exception for diagnostic output.
    const requestId =
      peer !== null && peer.length === 36 && uuid4.test(peer)
        ? peer
        : randomUUID();
    try {
      console.error(JSON.stringify({ code, requestId }));
    } catch {
      /* No diagnostic sink has authority over a health response. */
    }
  }

  return async (): Promise<Response> => {
    try {
      const base = baseUrl();
      if (!base) throw new Error('API_INTERNAL_URL is required');
      const response = await request(new URL('/health/ready', base), {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const up = response.status === 200;
      observe(
        up ? 'READINESS_UP' : 'READINESS_DOWN',
        response.headers.get('x-request-id'),
      );
      return up
        ? Response.json({ status: 'ready' })
        : Response.json({ status: 'not_ready' }, { status: 503 });
    } catch {
      observe('READINESS_UNREACHABLE');
      return Response.json({ status: 'not_ready' }, { status: 503 });
    }
  };
}
