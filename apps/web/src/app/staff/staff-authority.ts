import { auth, request } from './catalog/products/api';
import {
  parseStaffNavigationSession,
  type StaffNavigationSession,
} from './sections';

type Read = (path: string) => Promise<unknown>;
export type StaffAuthority = {
  actorId: string;
  csrf: string;
  session: StaffNavigationSession;
};

export class StaffAuthorityChanged extends Error {
  constructor() {
    super(
      'Сессия или права изменились. Проверьте рабочее место и повторите действие.',
    );
  }
}
const read: Read = (path) =>
  request(path, { redirect: 'error', referrerPolicy: 'no-referrer' });
function data(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    !('data' in value) ||
    !value.data ||
    typeof value.data !== 'object'
  )
    throw new StaffAuthorityChanged();
  return value.data as Record<string, unknown>;
}
function actor(value: unknown) {
  const profile = data(value);
  if (
    typeof profile.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      profile.id,
    ) ||
    typeof profile.passwordChangeRequired !== 'boolean'
  )
    throw new StaffAuthorityChanged();
  return {
    id: profile.id,
    passwordChangeRequired: profile.passwordChangeRequired,
  };
}
export async function readCsrfToken(
  context: 'LOGIN' | 'STAFF',
  get: Read = read,
) {
  const csrf = data(await get(auth + '/csrf'));
  if (
    csrf.context !== context ||
    typeof csrf.token !== 'string' ||
    !csrf.token ||
    csrf.token.length > 512
  )
    throw new StaffAuthorityChanged();
  return csrf.token;
}

// The token is bound to the server's session. Bracket both the identity and
// permissions reads with it; never combine responses from different sessions.
export async function readStaffAuthority(
  get: Read = read,
): Promise<StaffAuthority> {
  const first = actor(await get(auth + '/me'));
  const csrf = await readCsrfToken('STAFF', get);
  const profile = actor(await get(auth + '/me'));
  const session = parseStaffNavigationSession(
    data(await get(auth + '/me/permissions')),
  );
  const finalCsrf = await readCsrfToken('STAFF', get);
  if (
    !session ||
    first.id !== profile.id ||
    csrf !== finalCsrf ||
    first.passwordChangeRequired !== profile.passwordChangeRequired ||
    profile.passwordChangeRequired !== session.passwordChangeRequired
  )
    throw new StaffAuthorityChanged();
  return { actorId: profile.id, csrf, session };
}

export function sameStaffAuthority(
  a: StaffAuthority | null,
  b: StaffAuthority,
) {
  return Boolean(
    a &&
    a.actorId === b.actorId &&
    a.csrf === b.csrf &&
    a.session.passwordChangeRequired === b.session.passwordChangeRequired &&
    [...a.session.permissions].sort().join('\n') ===
      [...b.session.permissions].sort().join('\n'),
  );
}

export function submitStaffCommand(
  path: string,
  method: 'POST' | 'PUT',
  body: unknown,
  csrf: string,
) {
  // Do not fetch a new token here: a session switch must reject the command,
  // not silently rebind a password or logout to another employee.
  return request(path, {
    method,
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify(body),
  });
}
