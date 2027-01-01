import test from 'node:test';
import { completeGuarded, cleanupError } from './operator-finalization.mjs';
import assert from 'node:assert/strict';
import { operatorConfig, verifyOperatorArgs } from './operator-database.mjs';
import {
  sameIdentity,
  validateIdentity,
  validIdentityInput,
} from './postgres-control.mjs';
import { verifyOperatorReceipt } from '../../../scripts/ci/m1-operator-native-receipt.mjs';
const password = 'synthetic-only:' + 'p'.repeat(32);
const config = {
  APP_ENV: 'development',
  POSTGRES_USER: 'stdu',
  POSTGRES_DB: 'stdu',
  POSTGRES_HOST_PORT: '15432',
  POSTGRES_PASSWORD: password,
  STDU_RUNTIME_PASSWORD: 's'.repeat(32),
  MIGRATION_DATABASE_URL:
    'postgresql://stdu:' +
    encodeURIComponent(password) +
    '@127.0.0.1:15432/stdu',
};
test('only canonical explicit local operator target with separate secrets', () => {
  assert.equal(operatorConfig(config).password, password);
  for (const fn of [
    (u) => u + '?',
    (u) => u + '#',
    (u) => u + '?host=%2Ftmp',
    (u) => u + '?schema=other',
    (u) => u.replace('127.0.0.1', 'localhost'),
    (u) => u.replace(':15432', ':5432'),
    (u) => u.replace('/stdu', '/other'),
    (u) => u.replace('stdu:', 'other:'),
    (u) => u.replace('127.0.0.1', 'example.invalid'),
  ]) {
    assert.throws(() =>
      operatorConfig({
        ...config,
        MIGRATION_DATABASE_URL: fn(config.MIGRATION_DATABASE_URL),
      }),
    );
  }
  for (const v of [
    { APP_ENV: 'production' },
    { POSTGRES_DB: 'postgres' },
    { POSTGRES_DB: 'template1' },
    { POSTGRES_USER: 'stdu_runtime' },
    { POSTGRES_PASSWORD: 'bad' },
    { STDU_RUNTIME_PASSWORD: password },
  ])
    assert.throws(() => operatorConfig({ ...config, ...v }));
});
test('developer command cannot replace target, load a second config or confirm a reset', () => {
  for (const args of [
    [],
    ['--create-only'],
    ['--name', 'review'],
    ['--name', 'review', '--create-only'],
    ['--create-only', '--name', 'review'],
  ])
    verifyOperatorArgs('dev', args);
  for (const args of [
    ['--url', 'other'],
    ['--config', 'fake'],
    ['--force-reset'],
    ['--create-only', '--create-only'],
    ['--create-only --name review'],
    ['--name', '../../other'],
  ])
    assert.throws(() => verifyOperatorArgs('dev', args));
  for (const mode of ['role', 'deploy', 'reset'])
    assert.throws(() => verifyOperatorArgs(mode, ['--name', 'fake']));
});
test('receipt and connected PostgreSQL facts must match', () => {
  const f = {
    systemId: '1234567890123456',
    database: 'stdu',
    databaseOid: '16384',
    user: 'stdu',
    sessionUser: 'stdu',
    owner: 'stdu',
    publicOid: '2200',
    publicOwner: 'pg_database_owner',
    schemas: ['public'],
    started: '1780000000.1',
    primary: true,
    major: 18,
  };
  assert.equal(validateIdentity(f, 'stdu', 'stdu'), f);
  for (const change of [
    { schemas: ['other', 'public'] },
    { primary: false },
    { major: 17 },
    { sessionUser: 'other' },
    { publicOwner: 'other' },
  ])
    assert.throws(() => validateIdentity({ ...f, ...change }, 'stdu', 'stdu'));
  for (const change of [
    { systemId: '88888888888' },
    { databaseOid: '3' },
    { publicOid: '4' },
    { owner: 'other' },
    { started: '1780000010.1' },
  ])
    assert.throws(() => sameIdentity(f, { ...f, ...change }, true));
  for (const k of [null, undefined, 'bad user', 'template0', 'template1'])
    assert.throws(() => validIdentityInput(k, 'stdu'));
});
test('native evidence cannot count missing or ambiguous outcomes as a pass', () => {
  const a = 'a'.repeat(40),
    b = 'b'.repeat(40);
  for (const raw of [
    '',
    'M1_OPERATOR_NATIVE_PASS:' + a + ':' + b,
    'M1_OPERATOR_NATIVE_RECEIPT {}\nM1_OPERATOR_NATIVE_PASS:' + a + ':' + b,
    'M1_OPERATOR_NATIVE_RECEIPT {}\nM1_OPERATOR_NATIVE_PASS:' +
      a +
      ':' +
      b +
      '\nM1_OPERATOR_NATIVE_PASS:' +
      a +
      ':' +
      b,
  ])
    assert.throws(() => verifyOperatorReceipt(raw, a, b));
});

test('signal during final quiescence cannot turn into success', async () => {
  const controller = new AbortController();
  let closed = false;
  const abort = () => controller.abort();
  process.on('SIGTERM', abort);
  try {
    await assert.rejects(
      completeGuarded(
        async () => 0,
        async () => {
          process.emit('SIGTERM');
          closed = true;
        },
        controller.signal,
      ),
    );
    assert.equal(closed, true);
  } finally {
    process.removeListener('SIGTERM', abort);
  }
});
test('remote uncertainty is sticky even when closing the SQL session also fails', async () => {
  let checked = 0;
  for (const [operation, cleanup] of [
    [
      async () => {
        throw cleanupError();
      },
      async () => {
        throw new Error('test disconnect');
      },
    ],
    [
      async () => 0,
      async () => {
        throw new Error('test catalog changed');
      },
    ],
    [
      async () => {
        throw cleanupError();
      },
      async () => {
        checked++;
      },
    ],
  ])
    await assert.rejects(completeGuarded(operation, cleanup), {
      code: 'M1_DB_CLEANUP_UNCONFIRMED',
    });
  assert.equal(checked, 1);
});
