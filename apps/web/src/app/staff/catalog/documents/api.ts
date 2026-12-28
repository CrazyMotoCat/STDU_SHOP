import type { components } from '@stdu/catalog-client/document-schema';
import {
  MAX_PDF,
  validUuid,
  type Detail,
  type Product,
  type Session,
  type DraftBody,
  type PublishBody,
  type UploadCommand,
  type Asset,
  type RevisionDocument,
  type RevisionView,
  revisionAt,
  initialView,
} from './model';

type S = components['schemas'];
const base = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:3001';
const auth = '/v1/staff/auth';
const v1 = '/v1/staff/catalog/products';
const v2 = '/v2/staff/catalog/products';
export type Page<T> = { data: T[]; meta: { nextCursor: string | null } };
export type Context = {
  product: Detail;
  assets: Page<Asset>;
  documents: Record<RevisionView, RevisionDocument[]>;
  view: RevisionView;
};
const messages: Record<string, string> = {
  AUTH_REQUIRED: 'Сессия истекла. Войдите снова.',
  INVALID_CREDENTIALS: 'Проверьте email и пароль.',
  FORBIDDEN: 'Недостаточно прав для этой операции.',
  PASSWORD_CHANGE_REQUIRED: 'Сначала смените пароль сотрудника.',
  CSRF_INVALID: 'Защита сессии отклонила запрос. Обновите данные.',
  ORIGIN_FORBIDDEN: 'Запрос из неподтверждённого источника.',
  NOT_FOUND: 'Документ или редакция больше не доступны.',
  VALIDATION_ERROR: 'Проверьте значения полей.',
  VERSION_CONFLICT: 'Версия товара изменилась. Сверьте актуальную редакцию.',
  INVALID_STATE_TRANSITION: 'Состояние товара или документа изменилось.',
  PUBLICATION_NOT_READY:
    'Редакция или права/допуск ещё не готовы к публикации.',
  IDEMPOTENCY_CONFLICT:
    'Ключ загрузки уже занят другой командой. Не создавайте дубликат.',
  FILE_TOO_LARGE: 'Файл превышает лимит 20 МиБ.',
  UNSUPPORTED_MEDIA_TYPE: 'Поддерживается только оригинал PDF.',
  DEPENDENCY_UNAVAILABLE:
    'Сервис временно недоступен. Проверьте состояние перед повтором.',
  AUDIT_UNAVAILABLE: 'Не удалось надёжно записать историю операции.',
  INTERNAL_ERROR: 'Сервер не подтвердил результат.',
  RATE_LIMITED: 'Слишком много попыток. Попробуйте позднее.',
  ALREADY_AUTHENTICATED: 'Вход уже выполнен. Обновите сессию.',
};
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly requestId = '',
  ) {
    super(
      (Object.hasOwn(messages, code)
        ? messages[code]
        : status === 401
          ? messages.AUTH_REQUIRED
          : status === 403
            ? messages.FORBIDDEN
            : status === 409
              ? messages.VERSION_CONFLICT
              : 'Не удалось получить подтверждённый ответ сервера.') +
        (requestId && validUuid(requestId)
          ? ` Код запроса: ${requestId}.`
          : ''),
    );
  }
}
function pathId(id: string) {
  if (!validUuid(id)) throw new ApiError(400, 'VALIDATION_ERROR');
  return encodeURIComponent(id);
}
function url(path: string) {
  return base.startsWith('/')
    ? new URL(base.replace(/\/$/, '') + path, window.location.origin)
    : new URL(path, base);
}
async function response(path: string, init: RequestInit = {}) {
  const result = await fetch(url(path), {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!result.ok) {
    const body = (await result.json().catch(() => null)) as Partial<
      S['Error']
    > | null;
    throw new ApiError(
      result.status,
      typeof body?.code === 'string' ? body.code : '',
      typeof body?.requestId === 'string' ? body.requestId : '',
    );
  }
  return result;
}
async function json<T>(
  path: string,
  init: RequestInit = {},
  expected = 200,
): Promise<T> {
  const result = await response(path, init);
  if (result.status !== expected) throw new ApiError(502, 'INTERNAL_ERROR');
  const value = await result.json().catch(() => null);
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'data'))
    throw new ApiError(502, 'INTERNAL_ERROR');
  return value as T;
}
async function csrf(signal?: AbortSignal) {
  const { data } = await json<{ data: { token: string } }>(auth + '/csrf', {
    signal,
  });
  if (typeof data?.token !== 'string' || !data.token.length)
    throw new ApiError(502, 'INTERNAL_ERROR');
  return data.token;
}
// A fresh CSRF token is not proof that the actor who confirmed a command is
// still the actor using this browser. Check visibility and reauthenticate the
// expected staff session immediately before dispatch. The server independently
// binds the token to that session, including a change after the final check.
export type DispatchGuard = {
  assertVisible: () => void;
  reauthorize?: () => Promise<void>;
};
async function command<T>(
  path: string,
  method: 'POST' | 'PUT',
  body: unknown,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  guard.assertVisible();
  const token = await csrf(signal);
  guard.assertVisible();
  if (guard.reauthorize) await guard.reauthorize();
  guard.assertVisible();
  return json<T>(path, {
    signal,
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
    body: JSON.stringify(body),
  });
}
export function login(
  email: string,
  password: string,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  return command(auth + '/login', 'POST', { email, password }, signal, guard);
}
export function logout(signal: AbortSignal | undefined, guard: DispatchGuard) {
  return command(auth + '/logout', 'POST', {}, signal, guard);
}
export async function session(signal?: AbortSignal): Promise<Session> {
  type Profile = {
    id: string;
    displayName: string;
    passwordChangeRequired: boolean;
  };
  const { data: me } = await json<{ data: Profile }>(auth + '/me', { signal });
  const { data: perms } = await json<{
    data: { permissions: string[]; passwordChangeRequired: boolean };
  }>(auth + '/me/permissions', { signal });
  const { data: confirm } = await json<{ data: Profile }>(auth + '/me', {
    signal,
  });
  if (
    !me ||
    !confirm ||
    !perms ||
    !validUuid(me.id) ||
    me.id !== confirm.id ||
    me.passwordChangeRequired !== confirm.passwordChangeRequired ||
    me.passwordChangeRequired !== perms.passwordChangeRequired ||
    typeof me.displayName !== 'string' ||
    typeof perms.passwordChangeRequired !== 'boolean' ||
    !Array.isArray(perms.permissions) ||
    !perms.permissions.every((x) => typeof x === 'string')
  )
    throw new ApiError(401, 'AUTH_REQUIRED');
  return {
    id: me.id,
    displayName: me.displayName,
    permissions: perms.permissions,
    passwordChangeRequired: perms.passwordChangeRequired,
  };
}
function pageQuery(limit: number, cursor: string | null) {
  const p = new URLSearchParams({ limit: String(limit) });
  if (cursor) p.set('cursor', cursor);
  return '?' + p;
}
function checkPage<T>(value: Page<T>, max: number) {
  if (
    !Array.isArray(value.data) ||
    value.data.length > max ||
    !value.meta ||
    (value.meta.nextCursor !== null &&
      (typeof value.meta.nextCursor !== 'string' ||
        !value.meta.nextCursor ||
        value.meta.nextCursor.length > 1024))
  )
    throw new ApiError(502, 'INTERNAL_ERROR');
  return value;
}
export async function products(
  cursor: string | null = null,
  signal?: AbortSignal,
) {
  return checkPage(
    await json<Page<Product>>(v1 + pageQuery(50, cursor), { signal }),
    50,
  );
}
export async function assets(
  productId: string,
  cursor: string | null = null,
  signal?: AbortSignal,
) {
  return checkPage(
    await json<S['AssetListResponse']>(
      v2 + '/' + pathId(productId) + '/document-files' + pageQuery(100, cursor),
      { signal },
    ),
    100,
  );
}
export async function audit(
  productId: string,
  cursor: string | null = null,
  signal?: AbortSignal,
) {
  return checkPage(
    await json<S['AuditListResponse']>(
      v2 + '/' + pathId(productId) + '/document-audit' + pageQuery(50, cursor),
      { signal },
    ),
    50,
  );
}
export async function context(
  productId: string,
  signal?: AbortSignal,
  beforeFollowUp?: () => void,
): Promise<Context> {
  // The workspace can stop subsequent protected reads when the current tab
  // visibility epoch awaits reauthorization. Already-issued reads may finish.
  beforeFollowUp?.();
  const { data: product } = await json<{ data: Detail }>(
    v1 + '/' + pathId(productId),
    { signal },
  );
  if (product.id !== productId) throw new ApiError(502, 'INTERNAL_ERROR');
  beforeFollowUp?.();
  const views: RevisionView[] = ['draft', 'pending', 'published'];
  const [assetPage, docs] = await Promise.all([
    assets(productId, null, signal),
    Promise.all(
      views.map(async (view) => {
        const rev = revisionAt(product, view);
        if (!rev) return [];
        const { data } = await json<S['RevisionListResponse']>(
          v2 +
            '/' +
            pathId(productId) +
            '/revisions/' +
            pathId(rev.id) +
            '/documents',
          { signal },
        );
        if (!Array.isArray(data) || data.length > 100)
          throw new ApiError(502, 'INTERNAL_ERROR');
        return data;
      }),
    ),
  ]);
  beforeFollowUp?.();
  const { data: current } = await json<{ data: Detail }>(
    v1 + '/' + pathId(productId),
    { signal },
  );
  if (
    current.id !== product.id ||
    current.version !== product.version ||
    current.currentDraftRevisionId !== product.currentDraftRevisionId ||
    current.pendingRevisionId !== product.pendingRevisionId ||
    current.publishedRevisionId !== product.publishedRevisionId
  )
    throw new ApiError(409, 'VERSION_CONFLICT');
  return {
    product,
    assets: assetPage,
    view: initialView(product),
    documents: { draft: docs[0]!, pending: docs[1]!, published: docs[2]! },
  };
}
export async function upload(
  input: UploadCommand,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  guard.assertVisible();
  const token = await csrf(signal);
  guard.assertVisible();
  if (guard.reauthorize) await guard.reauthorize();
  const form = new FormData();
  // No local filename or path stored; bytes unchanged. Browser supplies multipart boundary.
  form.append(
    'file',
    new Blob([input.file], { type: 'application/pdf' }),
    'document.pdf',
  );
  form.append('sourceKind', input.sourceKind);
  form.append('sourceRef', input.sourceRef);
  form.append('publicationRightsRef', input.publicationRightsRef);
  guard.assertVisible();
  const receipt = await json<S['UploadResponse']>(
    v2 + '/' + pathId(input.productId) + '/document-files',
    {
      method: 'POST',
      signal,
      headers: { 'X-CSRF-Token': token, 'Idempotency-Key': input.key },
      body: form,
    },
    202,
  );
  if (
    receipt.data?.status !== 'QUARANTINED' ||
    !validUuid(receipt.data.assetId)
  )
    throw new ApiError(502, 'INTERNAL_ERROR');
  return receipt;
}
export function replaceDraft(
  id: string,
  body: DraftBody,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  return command<S['MutationResponse']>(
    v2 + '/' + pathId(id) + '/draft-documents',
    'PUT',
    body,
    signal,
    guard,
  );
}
export function submitDraft(
  id: string,
  expectedVersion: number,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  return command<{ data: { id: string; version: number } }>(
    v1 + '/' + pathId(id) + '/submit',
    'POST',
    { expectedVersion },
    signal,
    guard,
  );
}
export function publish(
  id: string,
  body: PublishBody,
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  return command<S['MutationResponse']>(
    v2 + '/' + pathId(id) + '/review-documents',
    'POST',
    body,
    signal,
    guard,
  );
}
export function revoke(
  id: string,
  assetId: string,
  body: S['RevokeBody'],
  signal: AbortSignal | undefined,
  guard: DispatchGuard,
) {
  return command<S['RevokeResponse']>(
    v2 + '/' + pathId(id) + '/document-files/' + pathId(assetId) + '/revoke',
    'POST',
    body,
    signal,
    guard,
  );
}
export async function download(
  id: string,
  assetId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const r = await response(
    v2 + '/' + pathId(id) + '/document-files/' + pathId(assetId) + '/content',
    { signal },
  );
  if (
    r.status !== 200 ||
    r.headers.get('content-type')?.toLowerCase() !== 'application/pdf' ||
    !r.body
  )
    throw new ApiError(502, 'INTERNAL_ERROR');
  const length = r.headers.get('content-length');
  if (
    length !== null &&
    (!/^\d+$/.test(length) || Number(length) < 1 || Number(length) > MAX_PDF)
  )
    throw new ApiError(502, 'INTERNAL_ERROR');
  const reader = r.body.getReader(),
    chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PDF) throw new ApiError(502, 'INTERNAL_ERROR');
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size || (length !== null && size !== Number(length)))
    throw new ApiError(502, 'INTERNAL_ERROR');
  return new Blob(chunks, { type: 'application/pdf' });
}
export function saveDownload(blob: Blob, assetId: string) {
  if (
    !validUuid(assetId) ||
    blob.type !== 'application/pdf' ||
    blob.size < 1 ||
    blob.size > MAX_PDF
  )
    throw new ApiError(502, 'INTERNAL_ERROR');
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = 'document-' + assetId + '.pdf';
  link.rel = 'noopener noreferrer';
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
}
