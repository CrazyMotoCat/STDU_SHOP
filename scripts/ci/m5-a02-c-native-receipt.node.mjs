import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyM5A02CReceipt } from './m5-a02-c-native-receipt.mjs';

// Invented parser controls only, never actual native or hosted evidence.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const a01 = {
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
const pPreimage = {
  fingerprint:
    '6a8852dd0ecfedc8d7d1491795a62f8affbc97892dedd688f906165fbd9db413',
  objects: 578,
};
const p = {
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
const cPreimage = {
  fingerprint:
    'a6ce2e73ea05d6f5310debf66a9a2fa46d19a204e3863041bc776af9f31eaec7',
  objects: 1061,
};
const install = {
  preimage: cPreimage,
  rollback: true,
  staleRole: false,
  oldProfileRejected: true,
  markerAccess: 'read-only',
};
const c = {
  sqlDenies: 19,
  exactCombinedScope: '2589/55',
  oldProcurementScope: '333/11',
  originalFutureConfirmationDenied: true,
  malformedReasonsDenied: 3,
  atomicHistory: true,
  computedProjections: true,
  missingProjectionDenied: 2,
  finalDraftPlanExpiryDenied: true,
  immutable: true,
};
const directDone = {
  profile: 'a02-c-v1',
  completed: true,
  phase: 'composition-native-proof',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
};
const runtime = {
  scope: 'OWNED_SYNTHETIC_COMPOSITION_ONLY',
  http: 148,
  negativeHttp: 18,
  sqlDenials: 0,
  raceWitnesses: 2,
  cLateFailureWitnesses: 2,
  cPlanExpiryWitnesses: 1,
  cases: [
    'legacy_history_replay',
    'exact_adopted_composition',
    'explicit_unknown_composition_and_coverage',
    'rbac_and_closed_slots',
    'occ_replay_stale_pointer',
    'restart_immutable_history',
  ],
};
const runtimeDone = {
  profile: 'A02_COMPOSITION_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P',
  completed: true,
  phase: 'a02-c-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
};
const hA = 'A01_PREDECESSOR_HISTORY_WITNESS',
  hP = 'A02_P_PREDECESSOR_HISTORY_WITNESS',
  aDenied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED',
  pDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_OWNED_TARGET_UNVERIFIED',
  ready = 'A02_C_CHILD_READY_RESTRICTED';
const marker = (label, value) => label + ' ' + JSON.stringify(value);
const id = (kind, mode, extra = {}) =>
  marker('A02_C_NATIVE_IDENTITY_' + kind, {
    mode,
    testedSha: sha,
    tree,
    ...extra,
  });
const schemaLines = () => [
  id('BEGIN', 'SCHEMA_PROOF'),
  marker('A01_PREDECESSOR_PROOF', a01),
  marker('A01_A02_CATALOG_PREIMAGE', pPreimage),
  marker('A02_PROCUREMENT_NATIVE_PROOF', p),
  marker('A02_C_CATALOG_PREIMAGE', cPreimage),
  marker('A02_C_NATIVE_INSTALL_PROOF', install),
  marker('A02_C_NATIVE_DOMAIN_PROOF', c),
  JSON.stringify(directDone),
  id('END', 'SCHEMA_PROOF'),
];
const httpLines = () => [
  id('BEGIN', 'HTTP_RUNTIME'),
  hA,
  aDenied,
  hP,
  pDenied,
  aDenied,
  ready,
  marker('A02_C_RUNTIME_RECEIPT', runtime),
  'Test Files  1 passed (1)',
  'Tests  6 passed (6)',
  JSON.stringify(runtimeDone),
  id('END', 'HTTP_RUNTIME'),
];
const log = (lines) => lines.join('\n') + '\n';
const S = () => log(schemaLines()),
  H = () => log(httpLines());
const verify = (sl = S(), hl = H(), key = sha, keyTree = tree) =>
  verifyM5A02CReceipt(sl, hl, key, keyTree);
const edit = (lines, index, value) =>
  lines.map((line, i) => (i === index ? value : line));
const remove = (lines, index) => lines.filter((_, i) => i !== index);
const add = (lines, index, value) => [
  ...lines.slice(0, index),
  value,
  ...lines.slice(index),
];
const refuseS = (variants) => {
  for (const bad of variants) assert.throws(() => verify(log(bad)));
};
const refuseH = (variants) => {
  for (const bad of variants) assert.throws(() => verify(S(), log(bad)));
};

test('exact canonical direct and HTTP modes publish only bounded acceptance evidence', () => {
  const actual = verify();
  assert.equal(actual.testedSha, sha);
  assert.equal(actual.tree, tree);
  assert.equal(actual.scope, 'COST_AND_SELLABLE_COVERAGE_ONLY_NOT_FULL_A02');
  assert.deepEqual(actual.predecessorA01, a01);
  assert.deepEqual(actual.predecessorAPreimage, pPreimage);
  assert.deepEqual(actual.predecessorP, p);
  assert.deepEqual(actual.compositionPreimage, cPreimage);
  assert.deepEqual(actual.compositionInstall, install);
  assert.deepEqual(actual.schema, c);
  assert.deepEqual(actual.http, {
    cases: 6,
    requests: 148,
    negative: 18,
    sqlDenials: 0,
    nativeRaceWitnesses: 2,
    lateFailureWitnesses: 2,
    planExpiryWitnesses: 1,
    genuineA01History: true,
    genuineA02PHistory: true,
    oldA01WriterDeniedAfter03: true,
    oldA01WriterDeniedAfter04: true,
    oldA02PWriterDeniedAfter04: true,
    restrictedChild: true,
  });
  assert.deepEqual(actual.cleanup, {
    directSchemaPostgres: true,
    httpPostgres: true,
    httpRedis: true,
  });
  assert.equal(actual.DOCKER_RESOURCES, 'NOT_USED');
  const colored = log(
    edit(httpLines(), 9, '\u001b[32mTests  6 passed (6)\u001b[0m'),
  );
  assert.deepEqual(verify(S(), colored), actual);
});
test('all six ordered direct receipts unique, no wrong-mode/failure records', () => {
  const s = schemaLines(),
    h = httpLines();
  for (let i = 1; i <= 6; i++)
    refuseS([remove(s, i), add(s, 7, s[i]), edit(s, i, s[i].split(' ')[0])]);
  refuseS([
    [s[0], s[2], s[1], ...s.slice(3)],
    add(s, 7, ready),
    add(s, 7, h[7]),
    add(s, 7, hA),
    add(s, 7, 'A02_C_NATIVE_FAILED phase=composition-native-proof'),
    add(s, 7, aDenied),
  ]);
  for (let i = 1; i <= 6; i++) refuseH([add(h, 10, s[i])]);
  refuseH([
    add(h, 10, 'A02-C native acceptance did not complete: a02-c-real-runtime'),
    add(h, 10, 'A02_CHILD_DIAGNOSTIC Error: unknown'),
    add(h, 10, 'A02_C_CHILD_DIAGNOSTIC unfamiliar'),
  ]);
});
test('all predecessor counts, exact catalog pins, installation flags and C19 rational proof required', () => {
  const s = schemaLines();
  for (const delta of [
    { predecessorPermissionProbeValues: 231 },
    { nativeReceipts: 1 },
    { immutableAndRollback: false },
    { rawSecret: 'FORBIDDEN' },
  ])
    refuseS([
      edit(s, 1, marker('A01_PREDECESSOR_PROOF', { ...a01, ...delta })),
    ]);
  for (const delta of [
    { fingerprint: '0'.repeat(64) },
    { objects: 577 },
    { extra: true },
  ])
    refuseS([
      edit(
        s,
        2,
        marker('A01_A02_CATALOG_PREIMAGE', { ...pPreimage, ...delta }),
      ),
    ]);
  for (const delta of [
    { sqlDenies: 32 },
    { installDenies: 5 },
    { exactKnownScope: '333/10' },
    { oldHistoryPreserved: false },
    { calcCommandSealExpiryDenied: false },
    { extra: true },
  ])
    refuseS([
      edit(s, 3, marker('A02_PROCUREMENT_NATIVE_PROOF', { ...p, ...delta })),
    ]);
  for (const delta of [
    { fingerprint: '0'.repeat(64) },
    { objects: 1060 },
    { extra: true },
  ])
    refuseS([
      edit(s, 4, marker('A02_C_CATALOG_PREIMAGE', { ...cPreimage, ...delta })),
    ]);
  for (const delta of [
    { preimage: { ...cPreimage, objects: 1060 } },
    { rollback: false },
    { staleRole: true },
    { oldProfileRejected: false },
    { markerAccess: 'write' },
    { extra: true },
  ])
    refuseS([
      edit(
        s,
        5,
        marker('A02_C_NATIVE_INSTALL_PROOF', { ...install, ...delta }),
      ),
    ]);
  for (const delta of [
    { sqlDenies: 18 },
    { exactCombinedScope: '0/1' },
    { oldProcurementScope: '333/10' },
    { originalFutureConfirmationDenied: false },
    { malformedReasonsDenied: 2 },
    { atomicHistory: false },
    { computedProjections: false },
    { missingProjectionDenied: 1 },
    { finalDraftPlanExpiryDenied: false },
    { immutable: false },
    { unexpected: 'private' },
  ])
    refuseS([
      edit(s, 6, marker('A02_C_NATIVE_DOMAIN_PROOF', { ...c, ...delta })),
    ]);
});
test('both genuine histories and precisely three old-profile refusals, restricted child', () => {
  const h = httpLines();
  for (let i = 1; i <= 6; i++) refuseH([remove(h, i), add(h, 7, h[i])]);
  refuseH([
    edit(h, 2, pDenied),
    edit(h, 4, aDenied),
    edit(h, 5, pDenied),
    edit(h, 4, 'A01_CHILD_DIAGNOSTIC Error: arbitrary'),
    [h[0], h[1], h[3], h[2], ...h.slice(4)],
    [h[0], h[1], h[2], h[3], h[5], h[4], ...h.slice(6)],
    add(h, 7, 'A01_CHILD_DIAGNOSTIC Error: other'),
    edit(h, 6, ready + ' extra'),
  ]);
});
test('exact six distinct cases and 148/18/2 late and cutoff counters; reject skipped/failure summaries', () => {
  const h = httpLines();
  for (const delta of [
    { http: 147 },
    { http: 149 },
    { negativeHttp: 17 },
    { sqlDenials: 1 },
    { raceWitnesses: 1 },
    { cLateFailureWitnesses: 1 },
    { cPlanExpiryWitnesses: 0 },
    { scope: 'INVENTED' },
    { cases: runtime.cases.slice(0, 5) },
    { cases: [runtime.cases[0], ...runtime.cases.slice(0, 5)] },
    { extra: 'forbidden' },
  ])
    refuseH([
      edit(h, 7, marker('A02_C_RUNTIME_RECEIPT', { ...runtime, ...delta })),
    ]);
  refuseH([
    edit(h, 8, 'Test Files  1 passed (2)'),
    edit(h, 9, 'Tests  5 passed (6)'),
    remove(h, 8),
    remove(h, 9),
    add(h, 10, h[9]),
    add(h, 10, 'Tests  7 passed (7)'),
  ]);
  for (const text of [
    '1 skipped',
    '2 failed',
    '1 cancelled',
    '1 todo',
    'skipped 1',
  ])
    refuseH([add(h, 10, text)]);
});
test('reject duplicate keys, noncanonical JSON, unknown JSON records or receipt payloads', () => {
  const s = schemaLines(),
    h = httpLines();
  refuseS([
    edit(
      s,
      6,
      s[6].replace('{"sqlDenies":19', '{"sqlDenies":19,"sqlDenies":19'),
    ),
    edit(s, 6, s[6].replace('{"sqlDenies":19', '{"sqlDenies": 19')),
    edit(
      s,
      7,
      s[7].replace(
        '{"profile":"a02-c-v1"',
        '{"profile":"a02-c-v1","profile":"a02-c-v1"',
      ),
    ),
    add(s, 8, JSON.stringify({ completed: true, ...directDone })),
  ]);
  refuseH([
    edit(h, 7, h[7].replace('"http":148', '"http":148,"http":148')),
    edit(h, 7, h[7].replace('"http":148', '"http": 148')),
    add(h, 11, JSON.stringify({ profile: 'invented', completed: true })),
    add(h, 11, JSON.stringify({ mode: runtimeDone.mode, ...runtimeDone })),
  ]);
});
test('mandatory exact per-mode completion and owned cleanup, no Docker or wrong profile', () => {
  const s = schemaLines(),
    h = httpLines();
  for (const delta of [
    { completed: false },
    { cleanup: { postgres: false } },
    { redis: 'USED' },
    { docker: 'USED' },
    { application: 'MOUNTED' },
    { phase: 'other' },
  ])
    refuseS([edit(s, 7, JSON.stringify({ ...directDone, ...delta }))]);
  for (const delta of [
    { completed: false },
    { cleanup: { postgres: true, redis: false } },
    { cleanupFailures: ['FOREIGN_PROCESS'] },
    { DOCKER_RESOURCES: 'USED' },
    { mode: 'other' },
    { profile: 'other' },
    { phase: 'wrong' },
  ])
    refuseH([edit(h, 10, JSON.stringify({ ...runtimeDone, ...delta }))]);
  refuseS([remove(s, 7)]);
  refuseH([remove(h, 10)]);
});
test('per-mode first/last SHA/tree binding, no appended or reordered evidence', () => {
  const s = schemaLines(),
    h = httpLines();
  for (const [x, y] of [
    ['wrong', tree],
    [sha + '\n', tree],
    [sha, 'B'.repeat(40)],
    [sha, 'c'.repeat(40)],
    ['c'.repeat(40), tree],
  ])
    assert.throws(() => verify(S(), H(), x, y));
  refuseS([
    edit(s, 0, id('BEGIN', 'HTTP_RUNTIME')),
    edit(s, 0, id('BEGIN', 'SCHEMA_PROOF', { testedSha: 'c'.repeat(40) })),
    edit(s, 8, id('END', 'SCHEMA_PROOF', { tree: 'c'.repeat(40) })),
    remove(s, 0),
    remove(s, 8),
    [s[1], s[0], ...s.slice(2)],
    [...s, 'unexpected after END'],
    [s[0], s[0], ...s.slice(1)],
  ]);
  refuseH([
    edit(h, 0, id('BEGIN', 'SCHEMA_PROOF')),
    edit(h, 11, id('END', 'HTTP_RUNTIME', { testedSha: 'c'.repeat(40) })),
    remove(h, 0),
    remove(h, 11),
    [...h, 'unexpected after END'],
  ]);
  assert.throws(() => verify('x'.repeat(1024 * 1024 + 1), H()));
  assert.throws(() => verify(S(), []));
});
test('CLI fails closed, no private paths, malformed payload or PASS echoed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a02-c-parser-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // only own invented controls
  const schema = join(dir, 'schema-control.log'),
    http = join(dir, 'http-control.log'),
    link = join(dir, 'link.log');
  const sentinel = 'PRIVATE_CONTROL_SENTINEL_DO_NOT_ECHO';
  writeFileSync(
    schema,
    log(
      edit(
        schemaLines(),
        6,
        marker('A02_C_NATIVE_DOMAIN_PROOF', {
          ...c,
          unexpectedPrivate: sentinel,
        }),
      ),
    ),
    { mode: 0o600 },
  );
  writeFileSync(http, H(), { mode: 0o600 });
  symlinkSync(schema, link);
  const cli = fileURLToPath(
    new URL('./m5-a02-c-native-receipt.mjs', import.meta.url),
  );
  function rejected(path) {
    const result = spawnSync(process.execPath, [cli, path, http, sha, tree], {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: process.env.PATH ?? '' },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(
      result.stderr,
      'A02-C native receipt verification failed; private diagnostics not published\n',
    );
    assert(!result.stderr.includes(sentinel) && !result.stderr.includes(dir));
  }
  rejected(schema);
  rejected(link);
  writeFileSync(schema, 'x'.repeat(1024 * 1024 + 1), { mode: 0o600 });
  rejected(schema);
});
