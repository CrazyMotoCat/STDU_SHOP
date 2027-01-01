import { array, num, record, str, uuid, type Check } from './contract';

type Access = {
  url: (path: string) => URL;
  token: () => string;
  actorId: string;
  endSession: (expiredToken: string) => void;
};
const explanation: Record<string, string> = {
  VERSION_CONFLICT:
    'Данные изменились. Ваше изменение не применено автоматически.',
  IDEMPOTENCY_KEY_REUSED: 'Эта отправка относится к другому состоянию.',
  INVALID_STATE_TRANSITION: 'Операция недоступна в текущем состоянии.',
  VALIDATION_ERROR: 'Сервер отклонил введённые данные.',
  FORBIDDEN: 'Недостаточно прав.',
  NOT_FOUND: 'Данные недоступны для этого сеанса.',
  DEPENDENCY_UNAVAILABLE: 'Сервис временно недоступен.',
};
export class SpecError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
  ) {
    super(
      (explanation[code] ??
        (status === 401
          ? 'Сеанс завершён.'
          : 'Не удалось подтвердить ответ сервера.')) +
        (requestId ? ' Запрос: ' + requestId : ''),
    );
  }
}
const invalid = () => new SpecError(0, 'UNVERIFIED_RESPONSE');
const exactPdfEnvelope = (
  path: string,
  body: { data: unknown; meta: Record<string, unknown> },
  paged: boolean,
) => {
  if (!path.includes('/pdf-extractions')) return;
  if (
    Object.keys(body).length !== 2 ||
    Object.keys(body.meta).length !== (paged ? 2 : 1) ||
    !Object.hasOwn(body.meta, 'requestId') ||
    (paged && !Object.hasOwn(body.meta, 'nextCursor'))
  )
    throw invalid();
};

export type Page<T> = { data: T[]; next: string | null };
export type Attempt<T> = Readonly<{
  path: string;
  body: string;
  version: number | undefined;
  key: string;
  check: Check<T>;
}>;
export function attempt<T>(
  path: string,
  body: object,
  version: number | undefined,
  check: Check<T>,
): Attempt<T> {
  if (version !== undefined && (!num(version) || version > 999999999))
    throw invalid();
  return {
    path,
    body: JSON.stringify(body),
    version,
    key: crypto.randomUUID(),
    check,
  };
}
// This client is scoped to one mounted staff session. No local or session
// storage for private rows/credentials. The CSRF challenge is session-bound.
export class SpecTransport {
  constructor(
    private readonly access: Access,
    // Window.fetch has a browser-specific receiver; do not invoke it as
    // SpecTransport.send on the default native path.
    private readonly send: typeof fetch = (...args) => fetch(...args),
  ) {}
  // Capture the session before its first IO. This binding never follows a later
  // token, including when a previously unacknowledged write is retried.
  private boundToken: string | undefined;
  private ended = false;
  private invalidate() {
    if (!this.ended) {
      this.ended = true;
      this.access.endSession(this.boundToken ?? '');
    }
  }
  private session(signal: AbortSignal) {
    signal.throwIfAborted();
    const current = this.access.token();
    if (this.boundToken === undefined) this.boundToken = current;
    if (this.ended || !current || current !== this.boundToken) {
      this.invalidate();
      throw new SpecError(401, 'SESSION_CHANGED');
    }
    return this.boundToken;
  }
  private async envelope(
    path: string,
    signal: AbortSignal,
    init: RequestInit = {},
  ) {
    this.session(signal);
    const response = await this.send(this.access.url(path), {
      ...init,
      signal,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json', ...init.headers },
    });
    const body: unknown = await response.json().catch(() => null);
    this.session(signal);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) this.invalidate();
      throw new SpecError(
        response.status,
        record(body) && str(body.code) ? body.code : 'HTTP_ERROR',
        record(body) && uuid(body.requestId) ? body.requestId : undefined,
      );
    }
    if (
      response.status !== 200 ||
      !record(body) ||
      !Object.hasOwn(body, 'data') ||
      !record(body.meta) ||
      !uuid(body.meta.requestId)
    )
      throw invalid();
    return body as { data: unknown; meta: Record<string, unknown> };
  }
  private async verifySession(signal: AbortSignal, write = false) {
    const before = this.session(signal);
    const challenge = await this.envelope('/v1/staff/auth/csrf', signal);
    const same =
      !!before &&
      before === this.access.token() &&
      record(challenge.data) &&
      challenge.data.context === 'STAFF' &&
      challenge.data.token === before;
    if (!same) {
      this.invalidate();
      throw new SpecError(401, 'SESSION_CHANGED');
    }
    if (write) {
      const me = await this.envelope('/v1/staff/auth/me', signal);
      if (
        !record(me.data) ||
        me.data.id !== this.access.actorId ||
        me.data.passwordChangeRequired !== false ||
        this.access.token() !== before
      ) {
        this.invalidate();
        throw new SpecError(401, 'SESSION_CHANGED');
      }
    }
    return this.session(signal);
  }
  async get<T>(path: string, check: Check<T>, signal: AbortSignal): Promise<T> {
    let data: unknown;
    try {
      const body = await this.envelope(path, signal);
      exactPdfEnvelope(path, body, false);
      data = body.data;
    } catch (e) {
      if (e instanceof SpecError && e.status === 404)
        await this.verifySession(signal);
      throw e;
    }
    await this.verifySession(signal);
    this.session(signal);
    if (!check(data)) throw invalid();
    return data;
  }
  /** Preserve the complete original response for the profile-specific closed
   * PDF envelope check. The same native fetch and current-session fence apply.
   */
  async getScopedEnvelope<T>(
    path: string,
    check: Check<T>,
    signal: AbortSignal,
  ): Promise<T> {
    let body: unknown;
    try {
      body = await this.envelope(path, signal);
    } catch (e) {
      if (e instanceof SpecError && e.status === 404)
        await this.verifySession(signal);
      throw e;
    }
    await this.verifySession(signal);
    this.session(signal);
    if (!check(body)) throw invalid();
    return body;
  }
  async list<T>(
    path: string,
    check: Check<T>,
    signal: AbortSignal,
  ): Promise<Page<T>> {
    const body = await this.envelope(path, signal);
    exactPdfEnvelope(path, body, true);
    const { data, meta } = body;
    await this.verifySession(signal);
    this.session(signal);
    if (
      !array(check)(data) ||
      data.length > 50 ||
      !(
        meta.nextCursor === null ||
        num(meta.nextCursor) ||
        (str(meta.nextCursor) &&
          meta.nextCursor.length > 0 &&
          meta.nextCursor.length <= 128)
      )
    )
      throw invalid();
    return {
      data,
      next: meta.nextCursor === null ? null : String(meta.nextCursor),
    };
  }
  async post<T>(a: Attempt<T>, signal: AbortSignal): Promise<T> {
    const token = await this.verifySession(signal, true);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CSRF-Token': token,
      'Idempotency-Key': a.key,
    };
    if (a.version !== undefined) headers['If-Match'] = '"' + a.version + '"';
    const body = await this.envelope(a.path, signal, {
      method: 'POST',
      headers,
      body: a.body,
    });
    await this.verifySession(signal);
    this.session(signal);
    exactPdfEnvelope(a.path, body, false);
    if (!a.check(body.data)) throw invalid();
    return body.data;
  }
}
export const messageFor = (caught: unknown) =>
  caught instanceof SpecError ? caught.message : 'Связь с сервером прервана.';
