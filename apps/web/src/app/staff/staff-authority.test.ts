import { describe, expect, it, vi } from 'vitest';
import {
  readCsrfToken,
  readStaffAuthority,
  sameStaffAuthority,
  StaffAuthorityChanged,
} from './staff-authority';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const profile = (actor = id, required = false) => ({
  data: { id: actor, passwordChangeRequired: required },
});
const csrf = (token = 'session-a', context = 'STAFF') => ({
  data: { token, context },
});
const permissions = (codes = ['catalog.products.read'], required = false) => ({
  data: { permissions: codes, passwordChangeRequired: required },
});

function sequence(values: unknown[]) {
  return vi.fn(async (path: string) => {
    if (!path.startsWith('/v1/staff/auth/')) throw Error('Unexpected endpoint');
    if (!values.length) throw Error('Unexpected request');
    const value = values.shift();
    if (value instanceof Error) throw value;
    return value;
  });
}
describe('staff authority binding', () => {
  it('brackets identity and permissions with the same session token', async () => {
    const get = sequence([profile(), csrf(), profile(), permissions(), csrf()]);
    const result = await readStaffAuthority(get);
    expect(result).toEqual({
      actorId: id,
      csrf: 'session-a',
      session: permissions().data,
    });
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/v1/staff/auth/me',
      '/v1/staff/auth/csrf',
      '/v1/staff/auth/me',
      '/v1/staff/auth/me/permissions',
      '/v1/staff/auth/csrf',
    ]);
    expect(
      sameStaffAuthority(result, { ...result, session: permissions().data }),
    ).toBe(true);
    expect(sameStaffAuthority(result, { ...result, actorId: other })).toBe(
      false,
    );
    expect(sameStaffAuthority(result, { ...result, csrf: 'new-session' })).toBe(
      false,
    );
    expect(
      sameStaffAuthority(result, { ...result, session: permissions([]).data }),
    ).toBe(false);
    expect(sameStaffAuthority(null, result)).toBe(false);
  });
  it('rejects actor switches, token rotation, changed password state and malformed rights', async () => {
    for (const values of [
      [profile(), csrf(), profile(other), permissions(), csrf()],
      [profile(), csrf(), profile(), permissions(), csrf('session-b')],
      [profile(), csrf(), profile(id, true), permissions([], true), csrf()],
      [profile(), csrf(), profile(), permissions([], true), csrf()],
      [
        profile(),
        csrf(),
        profile(),
        { data: { permissions: [42], passwordChangeRequired: false } },
        csrf(),
      ],
      [profile(), csrf('challenge', 'LOGIN')],
    ])
      await expect(readStaffAuthority(sequence(values))).rejects.toBeInstanceOf(
        StaffAuthorityChanged,
      );
  });
  it('propagates failed reads and never treats a login challenge as a staff token', async () => {
    const failure = Error('unavailable');
    await expect(readStaffAuthority(sequence([failure]))).rejects.toBe(failure);
    await expect(
      readCsrfToken('STAFF', sequence([csrf('challenge', 'LOGIN')])),
    ).rejects.toBeInstanceOf(StaffAuthorityChanged);
    await expect(
      readCsrfToken('LOGIN', sequence([csrf('bound', 'STAFF')])),
    ).rejects.toBeInstanceOf(StaffAuthorityChanged);
    expect(
      await readCsrfToken('LOGIN', sequence([csrf('challenge', 'LOGIN')])),
    ).toBe('challenge');
  });
});
