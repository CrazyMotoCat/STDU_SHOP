import type {
  Create,
  Detail,
  Kind,
  ListItem,
  PermissionSet,
  Preview,
  Publish,
  Receipt,
  Save,
  Withdraw,
} from './types';
const base = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:3001';
const pages = '/v1/staff/content/pages';
const auth = '/v1/staff/auth';
type Response<T> = { data: T; meta: { requestId: string } };
type Page = {
  data: ListItem[];
  meta: { requestId: string; pageSize: number; nextCursor: string | null };
};
export type ErrorField = { field: string; code: string };
export class RequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly fields: ErrorField[] = [],
  ) {
    super('HTTP ' + status + ' · ' + code);
  }
}
export class UnknownResult extends Error {}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = base.startsWith('/')
    ? new URL(base.replace(/\/$/, '') + path, location.origin)
    : new URL(path, base);
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      typeof body?.code === 'string' && /^[A-Z_]{1,64}$/.test(body.code)
        ? body.code
        : 'REQUEST_FAILED';
    const fields: ErrorField[] = Array.isArray(body?.fields)
      ? body.fields
          .slice(0, 100)
          .filter(
            (x: ErrorField) =>
              typeof x?.field === 'string' &&
              typeof x.code === 'string' &&
              /^[a-zA-Z0-9_.[\]-]{1,100}$/.test(x.field),
          )
          .map((x: ErrorField) => ({ field: x.field, code: x.code }))
      : [];
    throw new RequestError(response.status, code, fields);
  }
  if (!body || typeof body !== 'object' || !('data' in body))
    throw new Error('Invalid response');
  return body as T;
}
async function mutate<T>(
  path: string,
  method: 'POST' | 'PUT',
  body: unknown,
): Promise<T> {
  const {
    data: { token },
  } = await request<{ data: { token: string } }>(auth + '/csrf');
  try {
    return (
      await request<Response<T>>(path, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(body),
      })
    ).data;
  } catch (error) {
    if (error instanceof RequestError && error.status < 500) throw error;
    throw new UnknownResult('Mutation result unknown');
  }
}
const pagePath = (id: string) => pages + '/' + encodeURIComponent(id);
export const contentApi = {
  permissions: async (): Promise<PermissionSet> => {
    const first = (await request<{ data: { id: string } }>(auth + '/me')).data
      .id;
    const permissions = (
      await request<{ data: Omit<PermissionSet, 'userId'> }>(
        auth + '/me/permissions',
      )
    ).data;
    const last = (await request<{ data: { id: string } }>(auth + '/me')).data
      .id;
    if (!first || first !== last) throw new RequestError(401, 'AUTH_REQUIRED');
    return { ...permissions, userId: first };
  },
  login: (email: string, password: string) =>
    mutate<unknown>(auth + '/login', 'POST', { email, password }),
  logout: () => mutate<unknown>(auth + '/logout', 'POST', {}),
  list: (kind: Kind | '', cursor: string | null) => {
    const q = new URLSearchParams({ pageSize: '50' });
    if (kind) q.set('kind', kind);
    if (cursor) q.set('cursor', cursor);
    return request<Page>(pages + '?' + q);
  },
  detail: async (id: string, cursor?: string) => {
    const q = new URLSearchParams({ history: 'REVISIONS', pageSize: '20' });
    if (cursor) q.set('cursor', cursor);
    return (await request<Response<Detail>>(pagePath(id) + '?' + q)).data;
  },
  preview: async (id: string, revisionId: string) =>
    (
      await request<Response<Preview>>(
        pagePath(id) + '/preview?' + new URLSearchParams({ revisionId }),
      )
    ).data,
  create: (body: Create) => mutate<Receipt>(pages, 'POST', body),
  save: (id: string, body: Save) =>
    mutate<Receipt>(pagePath(id) + '/draft', 'PUT', body),
  publish: (id: string, body: Publish) =>
    mutate<Receipt>(pagePath(id) + '/publish', 'POST', body),
  withdraw: (id: string, body: Withdraw) =>
    mutate<Receipt>(pagePath(id) + '/withdraw', 'POST', body),
};
export function errorMessage(error: unknown): string {
  if (error instanceof RequestError) {
    const explanation: Record<string, string> = {
      AUTH_REQUIRED: 'Войдите повторно.',
      FORBIDDEN: 'Недостаточно прав для этой операции.',
      PASSWORD_CHANGE_REQUIRED: 'Сначала смените пароль.',
      CSRF_INVALID: 'Защищённый запрос отклонён.',
      ORIGIN_FORBIDDEN: 'Источник запроса запрещён.',
      VERSION_CONFLICT: 'Серверная редакция изменилась.',
      SLUG_CONFLICT: 'Этот адрес уже занят.',
      INVALID_STATE_TRANSITION: 'Операция недоступна для текущего состояния.',
      PUBLICATION_NOT_READY: 'Черновик не готов к публикации.',
      VALIDATION_ERROR: 'Проверьте значения полей.',
      NOT_FOUND: 'Запись не найдена.',
      FILE_TOO_LARGE: 'Данные превышают допустимый объём.',
    };
    return (
      explanation[error.code] ??
      (error.status === 401
        ? 'Сессия истекла.'
        : error.status === 403
          ? 'Доступ запрещён.'
          : 'Не удалось выполнить запрос.')
    );
  }
  return 'Не удалось получить подтверждение от сервера.';
}
