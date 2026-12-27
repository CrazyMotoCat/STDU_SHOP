import { describe, expect, it } from 'vitest';
import {
  parseContentInitializerArgs,
  resolveContentInitializerIdentity,
} from '../src/cli/content-permissions.js';

const args = [
  '--target-user-id',
  '00000000-0000-4000-8000-000000000001',
  '--expected-target-ref',
  'R1-018-TEST.fixture',
  '--expected-endpoint',
  '127.0.0.1:49123',
  '--expected-database',
  'stdu_r1_018_test_fixture',
  '--expected-role',
  'stdu_runtime',
  '--owner-approval-ref',
  'TEST.proof',
  '--operator',
  'test-operator',
];
const env = {
  STDU_CONTENT_TARGET_REF: 'R1-018-TEST.fixture',
  STAFF_DATABASE_URL:
    'postgresql://stdu_runtime:synthetic@127.0.0.1:49123/stdu_r1_018_test_fixture',
};

describe('content initializer pre-connection identity checks', () => {
  it('requires explicit exact proof and every target option', () => {
    expect(() =>
      parseContentInitializerArgs(args.filter((_, i) => ![10, 11].includes(i))),
    ).toThrow('OWNER_APPROVAL_REQUIRED');
    expect(() =>
      parseContentInitializerArgs([...args, '--operator', 'another']),
    ).toThrow('VALIDATION_ERROR');
    expect(() =>
      parseContentInitializerArgs(
        args.map((v) => (v === 'stdu_runtime' ? 'postgres' : v)),
      ),
    ).toThrow('VALIDATION_ERROR');
    expect(() =>
      parseContentInitializerArgs(
        args.map((v) => (v === 'TEST.proof' ? 'https://not-proof.invalid' : v)),
      ),
    ).toThrow('VALIDATION_ERROR');
  });
  it('checks exact direct loopback target and refuses another restored clone/role', async () => {
    const input = parseContentInitializerArgs(args);
    const checked = await resolveContentInitializerIdentity(input, env);
    expect(checked.identity).toEqual({
      address: '127.0.0.1',
      port: 49123,
      database: 'stdu_r1_018_test_fixture',
      role: 'stdu_runtime',
      tlsRequired: false,
    });
    for (const bad of [
      { ...env, STDU_CONTENT_TARGET_REF: 'other-deployment' },
      {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL.replace(
          ':49123/',
          ':49124/',
        ),
      },
      {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL.replace(
          'fixture',
          'another',
        ),
      },
      {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL.replace(
          'stdu_runtime:',
          'other:',
        ),
      },
      {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL + '?host=127.0.0.2',
      },
      {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL.replace(
          '127.0.0.1',
          'localhost',
        ),
      },
    ])
      await expect(
        resolveContentInitializerIdentity(input, bad),
      ).rejects.toMatchObject({ code: 'TARGET_NOT_ELIGIBLE' });
  });
  it('does not contact an unverified remote endpoint', async () => {
    const input = parseContentInitializerArgs(
      args.map((v) => (v === '127.0.0.1:49123' ? 'example.invalid:49123' : v)),
    );
    await expect(
      resolveContentInitializerIdentity(input, {
        ...env,
        STAFF_DATABASE_URL: env.STAFF_DATABASE_URL.replace(
          '127.0.0.1',
          'example.invalid',
        ),
      }),
    ).rejects.toMatchObject({ code: 'TARGET_NOT_ELIGIBLE' });
  });
});
