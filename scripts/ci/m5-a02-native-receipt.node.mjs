import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyM5A02Receipt } from './m5-a02-native-receipt.mjs';

// Invented parser controls only. Never native/hosted proof evidence.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const predecessor = {
  predecessorRolePermissionCodes: 58,
  predecessorPermissionProbeValues: 232,
  predecessorAuditRowCases: 7,
  predecessorChecks: 18,
  nativeDrafts: 3,
  nativeReceipts: 2,
  nativeBindings: 6,
  exactSuccessAudit: 3,
  wrongTargetAndNoDdl: true,
  immutableAndRollback: true,
};
const preimage = {
  fingerprint:
    '6a8852dd0ecfedc8d7d1491795a62f8affbc97892dedd688f906165fbd9db413',
  objects: 578,
};
const direct = {
  sqlDenies: 33,
  exactKnownScope: '333/11',
  partialKnownLine: '30/1',
  calculationVersions: 3,
  repeatedDigestDistinct: true,
  finalRootGeneration: 10,
  finalDraftOrdinal: 7,
  stalePostLockDenied: true,
  multiSourceSealDenied: true,
  postCasAppendDenied: true,
  commandSealExpiryDenied: true,
  calcCommandSealExpiryDenied: true,
  hiddenBillingQuotientDenied: true,
  oldHistoryPreserved: true,
  oldAuditParityCases: 7,
  installDenies: 6,
  lateRollback: true,
  installed: true,
  oldRuntimeDenied: true,
};
const runtime = {
  scope: 'OWNED_SYNTHETIC_PROCUREMENT_ONLY',
  http: 256,
  negativeHttp: 55,
  sqlDenials: 16,
  raceWitnesses: 6,
  cases: [
    'GENUINE_A01_UPGRADE_LEGACY_REPLAY_EXPLICIT_NEW_POLICY_HISTORY',
    'EXACT_FRACTION_PARTIAL_POINTER_GENERATION_HISTORY_PRIVATE_PROJECTIONS',
    'AUTH_CSRF_CLOSED_DTO_SEALED_EVIDENCE_AND_STALE_SOURCE_DENIAL',
    'NATIVE_CALC_OCC_EXACT_IDEMPOTENCY_STALE_AND_FRESH_REPLAY_AUTH',
    'REAL_POST_GUARD_REVOKE_REASSIGN_NATIVE_FENCES_SOURCE_AND_FX_EXPIRY',
    'LATE_LINE_SCOPE_COMMAND_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
  ],
};
const directDone = {
  profile: 'a02-v1',
  completed: true,
  phase: 'procurement-profile',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
};
const runtimeDone = {
  profile: 'A02_PROCUREMENT_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01',
  completed: true,
  phase: 'a02-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
};
const history = 'A01_PREDECESSOR_HISTORY_WITNESS';
const oldDenied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED';
const ready = 'A02_CHILD_READY_RESTRICTED';
const marker = (label, value) => label + ' ' + JSON.stringify(value);
const identity = (kind, mode, extra = {}) =>
  marker('A02_NATIVE_IDENTITY_' + kind, {
    mode,
    testedSha: sha,
    tree,
    ...extra,
  });
const schemaLines = (
  p = predecessor,
  im = preimage,
  d = direct,
  done = directDone,
) => [
  identity('BEGIN', 'SCHEMA_PROOF'),
  marker('A01_PREDECESSOR_PROOF', p),
  marker('A01_A02_CATALOG_PREIMAGE', im),
  marker('A02_PROCUREMENT_NATIVE_PROOF', d),
  JSON.stringify(done),
  identity('END', 'SCHEMA_PROOF'),
];
const httpLines = (r = runtime, done = runtimeDone) => [
  identity('BEGIN', 'HTTP_RUNTIME'),
  history,
  oldDenied,
  ready,
  marker('A02_RUNTIME_RECEIPT', r),
  'Test Files  1 passed (1)',
  'Tests  6 passed (6)',
  JSON.stringify(done),
  identity('END', 'HTTP_RUNTIME'),
];
const log = (lines) => lines.join('\n') + '\n';
const s = () => log(schemaLines()),
  h = () => log(httpLines());
const verify = (
  schema = s(),
  http = h(),
  expectedSha = sha,
  expectedTree = tree,
) => verifyM5A02Receipt(schema, http, expectedSha, expectedTree);
const badSchemas = (lines) => {
  for (const bad of lines) assert.throws(() => verify(log(bad)));
};
const badHttp = (lines) => {
  for (const bad of lines) assert.throws(() => verify(s(), log(bad)));
};

test('exact two native modes, predecessor and bounded sanitized git-bound output', () => {
  const actual = verify();
  assert.equal(actual.testedSha, sha);
  assert.equal(actual.tree, tree);
  assert.equal(actual.scope, 'PROCUREMENT_ONLY_NOT_FULL_A02');
  assert.deepEqual(actual.predecessor, predecessor);
  assert.deepEqual(actual.preimage, preimage);
  assert.deepEqual(actual.schema, direct);
  assert.deepEqual(actual.http, {
    cases: 6,
    requests: 256,
    negative: 55,
    sqlDenials: 16,
    nativeRaceWitnesses: 6,
    genuineA01History: true,
    oldA01WriterDenied: true,
    restrictedChild: true,
  });
  assert.deepEqual(actual.cleanup, {
    directSchemaPostgres: true,
    httpPostgres: true,
    httpRedis: true,
  });
  assert.equal(actual.DOCKER_RESOURCES, 'NOT_USED');
  // ANSI colour on unrelated runner text or native summary is tolerated.
  const colored = log(
    httpLines().map((line, i) =>
      i === 5 ? '\u001b[32m' + line + '\u001b[0m' : line,
    ),
  );
  assert.deepEqual(verify(s(), colored), actual);
});
test('rejects missing, duplicate or wrong-mode predecessor/native markers', () => {
  const schema = schemaLines(),
    http = httpLines();
  badSchemas([
    schema.filter((_, i) => i !== 1),
    schema.filter((_, i) => i !== 2),
    schema.filter((_, i) => i !== 3),
    [...schema.slice(0, 4), schema[3], ...schema.slice(4)],
    [...schema.slice(0, 4), schema[1], ...schema.slice(4)],
    [...schema.slice(0, 4), schema[2], ...schema.slice(4)],
    schema.map((x, i) => (i === 3 ? 'A02_PROCUREMENT_NATIVE_PROOF' : x)),
    [schema[0], schema[2], schema[1], ...schema.slice(3)],
    [...schema.slice(0, 4), ready, ...schema.slice(4)],
    [
      ...schema.slice(0, 4),
      'A02_PROCUREMENT_NATIVE_FAILED phase=procurement-profile',
      ...schema.slice(4),
    ],
  ]);
  badHttp([
    http.filter((_, i) => i !== 1),
    http.filter((_, i) => i !== 2),
    http.filter((_, i) => i !== 3),
    http.filter((_, i) => i !== 4),
    [...http.slice(0, 4), history, ...http.slice(4)],
    [...http.slice(0, 4), ready, ...http.slice(4)],
    [...http.slice(0, 4), oldDenied, ...http.slice(4)],
    [...http.slice(0, 5), http[4], ...http.slice(5)],
    http.map((x, i) => (i === 2 ? 'A01_CHILD_DIAGNOSTIC Error: INVENTED' : x)),
    [http[0], http[2], http[1], ...http.slice(3)],
    [
      ...http.slice(0, 5),
      'A02_CHILD_DIAGNOSTIC Error: failed',
      ...http.slice(5),
    ],
    [...http.slice(0, 5), schema[3], ...http.slice(5)],
  ]);
});
test('rejects changed predecessor parity, catalog preimage, native results and flags', () => {
  badSchemas([
    schemaLines({ ...predecessor, predecessorPermissionProbeValues: 231 }),
    schemaLines({ ...predecessor, nativeReceipts: 1 }),
    schemaLines({ ...predecessor, wrongTargetAndNoDdl: false }),
    schemaLines({ ...predecessor, immutableAndRollback: false }),
    schemaLines({ ...predecessor, rawSecret: 'forbidden' }),
    schemaLines(predecessor, { ...preimage, fingerprint: '0'.repeat(64) }),
    schemaLines(predecessor, { ...preimage, objects: 577 }),
    schemaLines(predecessor, { ...preimage, unknown: true }),
    ...[
      { sqlDenies: 32 },
      { installDenies: 5 },
      { oldAuditParityCases: 6 },
      { exactKnownScope: '333/10' },
      { partialKnownLine: '0/1' },
      { calculationVersions: 2 },
      { repeatedDigestDistinct: false },
      { finalRootGeneration: 9 },
      { finalDraftOrdinal: 6 },
      { stalePostLockDenied: false },
      { multiSourceSealDenied: false },
      { postCasAppendDenied: false },
      { commandSealExpiryDenied: false },
      { calcCommandSealExpiryDenied: false },
      { hiddenBillingQuotientDenied: false },
      { oldHistoryPreserved: false },
      { lateRollback: false },
      { installed: false },
      { oldRuntimeDenied: false },
      { rawSecret: 'forbidden' },
    ].map((delta) =>
      schemaLines(predecessor, preimage, { ...direct, ...delta }),
    ),
  ]);
});
test('strict JSON duplicate-key, noncanonical and extra completion detection', () => {
  const schema = schemaLines(),
    http = httpLines();
  badSchemas([
    schema.map((x, i) =>
      i === 3
        ? x.replace('{"sqlDenies":33', '{"sqlDenies":33,"sqlDenies":33')
        : x,
    ),
    schema.map((x, i) =>
      i === 3 ? x.replace('{"sqlDenies":33', '{"sqlDenies": 33') : x,
    ),
    schema.map((x, i) =>
      i === 4
        ? x.replace(
            '{"profile":"a02-v1"',
            '{"profile":"a02-v1","profile":"a02-v1"',
          )
        : x,
    ),
    [
      ...schema.slice(0, 5),
      JSON.stringify({ completed: true, ...directDone }),
      ...schema.slice(5),
    ],
  ]);
  badHttp([
    http.map((x, i) =>
      i === 4 ? x.replace('"http":256', '"http":256,"http":256') : x,
    ),
    http.map((x, i) => (i === 4 ? x.replace('"http":256', '"http": 256') : x)),
    [
      ...http.slice(0, 8),
      JSON.stringify({ mode: runtimeDone.mode, ...runtimeDone }),
      ...http.slice(8),
    ],
    [
      ...http.slice(0, 8),
      JSON.stringify({ profile: 'invented', completed: true }),
      ...http.slice(8),
    ],
    httpLines({ ...runtime, leak: 'private' }),
  ]);
});
test('no skip/failed/todo, exact six case identities and actual counts/summary', () => {
  const http = httpLines();
  badHttp([
    httpLines({ ...runtime, http: 255 }),
    httpLines({ ...runtime, negativeHttp: 54 }),
    httpLines({ ...runtime, negativeHttp: 257 }),
    httpLines({ ...runtime, sqlDenials: 15 }),
    httpLines({ ...runtime, raceWitnesses: 5 }),
    httpLines({ ...runtime, scope: 'INVENTED' }),
    httpLines({
      ...runtime,
      cases: [...runtime.cases.slice(0, 5), 'INVENTED'],
    }),
    httpLines({
      ...runtime,
      cases: [runtime.cases[0], ...runtime.cases.slice(0, 5)],
    }),
    httpLines({ ...runtime, cases: runtime.cases.slice(0, 5) }),
    http.map((x, i) => (i === 5 ? 'Test Files  1 passed (2)' : x)),
    http.map((x, i) => (i === 6 ? 'Tests  5 passed (6)' : x)),
    http.filter((_, i) => i !== 5),
    http.filter((_, i) => i !== 6),
    [...http.slice(0, 7), 'Tests  6 passed (6)', ...http.slice(7)],
    [...http.slice(0, 7), 'Tests  7 passed (7)', ...http.slice(7)],
    ...['1 skipped', '2 failed', '1 todo', '1 cancelled', 'skipped 1'].map(
      (text) => [...http.slice(0, 7), text, ...http.slice(7)],
    ),
  ]);
});
test('cleanup mandatory, incomplete/foreign process or Docker/profiles denied', () => {
  badSchemas([
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      completed: false,
    }),
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      cleanup: { postgres: false },
    }),
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      application: 'MOUNTED',
    }),
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      redis: 'USED',
    }),
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      docker: 'USED',
    }),
    schemaLines(predecessor, preimage, direct, {
      ...directDone,
      phase: 'wrong',
    }),
    schemaLines().filter((_, i) => i !== 4),
  ]);
  badHttp([
    httpLines(runtime, { ...runtimeDone, complete: true, completed: false }),
    httpLines(runtime, {
      ...runtimeDone,
      cleanup: { postgres: true, redis: false },
    }),
    httpLines(runtime, {
      ...runtimeDone,
      cleanupFailures: ['FOREIGN_PROCESS'],
    }),
    httpLines(runtime, { ...runtimeDone, DOCKER_RESOURCES: 'USED' }),
    httpLines(runtime, { ...runtimeDone, phase: 'wrong' }),
    httpLines(runtime, { ...runtimeDone, mode: 'wrong' }),
    httpLines().filter((_, i) => i !== 7),
  ]);
});
test('exact per-mode beginning/end SHA and tree, no reordered or appended proof', () => {
  const schema = schemaLines(),
    http = httpLines();
  for (const [a, b] of [
    ['wrong', tree],
    [sha, 'wrong'],
    [sha + '\n', tree],
    [sha, 'B'.repeat(40)],
    ['short', tree],
  ])
    assert.throws(() => verify(s(), h(), a, b));
  badSchemas([
    schema.map((x, i) =>
      i === 0
        ? identity('BEGIN', 'SCHEMA_PROOF', { testedSha: 'c'.repeat(40) })
        : x,
    ),
    schema.map((x, i) =>
      i === 5 ? identity('END', 'SCHEMA_PROOF', { tree: 'c'.repeat(40) }) : x,
    ),
    schema.map((x, i) => (i === 0 ? identity('BEGIN', 'HTTP_RUNTIME') : x)),
    schema.filter((_, i) => i !== 0),
    schema.filter((_, i) => i !== 5),
    [schema[0], schema[0], ...schema.slice(1)],
    [...schema, 'unexpected after END'],
    [schema[1], schema[0], ...schema.slice(2)],
  ]);
  badHttp([
    http.map((x, i) =>
      i === 0
        ? identity('BEGIN', 'HTTP_RUNTIME', { testedSha: 'c'.repeat(40) })
        : x,
    ),
    http.map((x, i) =>
      i === 8 ? identity('END', 'HTTP_RUNTIME', { tree: 'c'.repeat(40) }) : x,
    ),
    http.filter((_, i) => i !== 8),
    [...http, 'unexpected after END'],
  ]);
  assert.throws(() => verify(s(), h(), 'c'.repeat(40), tree));
  assert.throws(() => verify(s(), h(), sha, 'c'.repeat(40)));
  assert.throws(() => verify('x'.repeat(1024 * 1024 + 1), h()));
  assert.throws(() => verify(s(), []));
});

test('CLI fails closed without echoing any unexpected private payload, path or PASS marker', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a02-receipt-parser-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // only this test's own invented control files
  const schema = join(dir, 'schema-control.log'),
    http = join(dir, 'http-control.log');
  const sentinel = 'PRIVATE_CONTROL_SENTINEL_DO_NOT_ECHO';
  writeFileSync(
    schema,
    log(
      schemaLines(predecessor, preimage, {
        ...direct,
        unexpectedPrivate: sentinel,
      }),
    ),
    { mode: 0o600 },
  );
  writeFileSync(http, h(), { mode: 0o600 });
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./m5-a02-native-receipt.mjs', import.meta.url)),
      schema,
      http,
      sha,
      tree,
    ],
    { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH ?? '' } },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'A02-P native receipt verification failed; private diagnostics not published\n',
  );
  assert(!result.stderr.includes(sentinel) && !result.stderr.includes(dir));
});
