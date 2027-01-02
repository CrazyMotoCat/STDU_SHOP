import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyM5A02LReceipt } from './m5-a02-l-native-receipt.mjs';
// Invented parser controls only, never actual native or hosted evidence.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const digest = 'c'.repeat(64);
const cases = Object.freeze([
  'legacy_a01_p_c_history_replay',
  'exact_sales_authority_rounding_discounts_methods',
  'explicit_unknown_sales_and_cost_coverage',
  'rbac_and_closed_applicable_sales_choices',
  'native_occ_rollback_retry_and_common_source_expiry',
  'restart_all_immutable_histories',
]);
const predecessorProof = Object.freeze({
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
});
const preimageProof = Object.freeze({
  fingerprint:
    '6a8852dd0ecfedc8d7d1491795a62f8affbc97892dedd688f906165fbd9db413',
  objects: 578,
});
const nativeProof = Object.freeze({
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
});
const compositionPreimage = Object.freeze({
  fingerprint:
    'a6ce2e73ea05d6f5310debf66a9a2fa46d19a204e3863041bc776af9f31eaec7',
  objects: 1061,
});
const compositionInstall = Object.freeze({
  preimage: compositionPreimage,
  rollback: true,
  staleRole: false,
  oldProfileRejected: true,
  markerAccess: 'read-only',
});
const compositionProof = Object.freeze({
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
});

const salesPreimage = Object.freeze({
  fingerprint:
    'bd55ed2c7c027726554938c6184e0d025b8b19277fdec86a8a208281303bffc5',
  objects: 1775,
});
const salesInstall = Object.freeze({
  preimage: salesPreimage,
  rollback: true,
  oldProfilesDenied: true,
  priorRowsByteInvariant: true,
  markerAccess: 'read-only',
});
const salesProof = Object.freeze({
  sqlDenies: 22,
  exactCost: '2589/55',
  exactSales: { base: '60.53', component: '30.53', total: '91.06' },
  nonterminatingTargetMethod: true,
  authorityFirstTie: true,
  duplicateCurrentCatalogDenied: true,
  retiredCatalogDenied: true,
  retiredVersionRevivalDenied: 2,
  finalDraftPlanExpiryDenied: true,
  finalCalcPlanExpiryDenied: true,
  missingProjectionDenied: 2,
  atomicHistory: true,
  computedProjections: true,
  immutable: true,
});
const schemaDone = Object.freeze({
  profile: 'a02-l-v1',
  completed: true,
  phase: 'sales-native-proof',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
});
const runtimeProof = Object.freeze({
  scope: 'OWNED_SYNTHETIC_SALES_ARITHMETIC_ONLY',
  http: 213,
  negativeHttp: 19,
  sqlDenials: 0,
  raceWitnesses: 2,
  lLateFailureWitnesses: 2,
  lSourceExpiryWitnesses: 1,
  cases,
});
const httpDone = Object.freeze({
  profile: 'A02_SALES_ARITHMETIC_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P_AND_A02_C',
  completed: true,
  phase: 'a02-l-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const historyA01 = 'A01_PREDECESSOR_HISTORY_WITNESS',
  historyP = 'A02_P_PREDECESSOR_HISTORY_WITNESS',
  historyC = 'A02_C_PREDECESSOR_HISTORY_WITNESS',
  a01Denied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED',
  pDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_OWNED_TARGET_UNVERIFIED',
  cDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_C_OWNED_TARGET_UNVERIFIED',
  ready = 'A02_L_CHILD_READY_RESTRICTED';

const mark = (label, payload) => label + ' ' + JSON.stringify(payload);
const identity = (kind, mode, extra = {}) =>
  mark('A02_L_NATIVE_IDENTITY_' + kind, {
    mode,
    testedSha: sha,
    tree,
    ...extra,
  });
const schemaLines = () => [
  identity('BEGIN', 'SCHEMA_PROOF'),
  mark('A01_PREDECESSOR_PROOF', predecessorProof),
  mark('A01_A02_CATALOG_PREIMAGE', preimageProof),
  mark('A02_PROCUREMENT_NATIVE_PROOF', nativeProof),
  mark('A02_C_CATALOG_PREIMAGE', compositionPreimage),
  mark('A02_C_NATIVE_INSTALL_PROOF', compositionInstall),
  mark('A02_C_NATIVE_DOMAIN_PROOF', compositionProof),
  mark('A02_L_CATALOG_PREIMAGE', salesPreimage),
  mark('A02_L_NATIVE_INSTALL_PROOF', salesInstall),
  mark('A02_L_NATIVE_DOMAIN_PROOF', { ...salesProof, catalogDigest: digest }),
  JSON.stringify(schemaDone),
  identity('END', 'SCHEMA_PROOF'),
];
const httpLines = () => [
  identity('BEGIN', 'HTTP_RUNTIME'),
  historyA01,
  a01Denied,
  historyP,
  pDenied,
  a01Denied,
  historyC,
  cDenied,
  pDenied,
  a01Denied,
  ready,
  mark('A02_L_RUNTIME_RECEIPT', runtimeProof),
  'Test Files  1 passed (1)',
  'Tests  6 passed (6)',
  JSON.stringify(httpDone),
  identity('END', 'HTTP_RUNTIME'),
];
const log = (lines) => lines.join('\n') + '\n',
  S = () => log(schemaLines()),
  H = () => log(httpLines());
const verify = (sl = S(), hl = H(), key = sha, keyTree = tree) =>
  verifyM5A02LReceipt(sl, hl, key, keyTree);
const edit = (lines, i, value) => lines.map((l, n) => (n === i ? value : l));
const remove = (lines, i) => lines.filter((_, n) => n !== i);
const insert = (lines, i, value) => [
  ...lines.slice(0, i),
  value,
  ...lines.slice(i),
];
const swap = (lines, i, j) =>
  lines.map((l, n) => (n === i ? lines[j] : n === j ? lines[i] : l));
const refuseS = (variants) => {
  for (const bad of variants) assert.throws(() => verify(log(bad)));
};
const refuseH = (variants) => {
  for (const bad of variants) assert.throws(() => verify(S(), log(bad)));
};

test('exact canonical direct and HTTP receipts; only bounded public evidence, dynamic catalog hash not echoed', () => {
  const actual = verify();
  assert.equal(actual.testedSha, sha);
  assert.equal(actual.tree, tree);
  assert.equal(actual.scope, 'SALES_ARITHMETIC_ONLY_NOT_FULL_M5');
  assert.deepEqual(actual.predecessorA01, predecessorProof);
  assert.deepEqual(actual.predecessorAPreimage, preimageProof);
  assert.deepEqual(actual.predecessorP, nativeProof);
  assert.deepEqual(actual.compositionPreimage, compositionPreimage);
  assert.deepEqual(actual.compositionInstall, compositionInstall);
  assert.deepEqual(actual.predecessorC, compositionProof);
  assert.deepEqual(actual.salesPreimage, salesPreimage);
  assert.deepEqual(actual.salesInstall, salesInstall);
  assert.deepEqual(actual.schema, {
    ...salesProof,
    catalogDigestValidated: true,
  });
  assert.equal(JSON.stringify(actual).includes(digest), false);
  assert.deepEqual(actual.http, {
    cases: 6,
    requests: 213,
    negative: 19,
    sqlDenials: 0,
    nativeRaceWitnesses: 2,
    lateFailureWitnesses: 2,
    commonSourceExpiryWitnesses: 1,
    genuineA01History: true,
    genuineA02PHistory: true,
    genuineA02CHistory: true,
    oldA01WriterDeniedAfter03: true,
    oldA01WriterDeniedAfter04: true,
    oldA02PWriterDeniedAfter04: true,
    oldA01WriterDeniedAfter05: true,
    oldA02PWriterDeniedAfter05: true,
    oldA02CWriterDeniedAfter05: true,
    restrictedChild: true,
  });
  assert.deepEqual(actual.cleanup, {
    directSchemaPostgres: true,
    httpPostgres: true,
    httpRedis: true,
  });
  assert.equal(actual.DOCKER_RESOURCES, 'NOT_USED');
  assert.deepEqual(
    verify(
      log(
        edit(
          schemaLines(),
          9,
          mark('A02_L_NATIVE_DOMAIN_PROOF', {
            ...salesProof,
            catalogDigest: 'd'.repeat(64),
          }),
        ),
      ),
      H(),
    ),
    actual,
  );
  assert.deepEqual(
    verify(
      S(),
      log(
        insert(
          edit(httpLines(), 13, '\u001b[32mTests  6 passed (6)\u001b[0m'),
          1,
          'RUN v5.0.5 synthetic test',
        ),
      ),
    ),
    actual,
  );
});
test('all nine direct markers exact unique ordered, no other mode or arbitrary lines', () => {
  const s = schemaLines(),
    h = httpLines();
  for (let i = 1; i <= 9; i++) {
    refuseS([
      remove(s, i),
      insert(s, 10, s[i]),
      edit(s, i, s[i].split(' ')[0]),
    ]);
    refuseH([insert(h, 14, s[i])]);
    if (i < 9) refuseS([swap(s, i, i + 1)]);
  }
  refuseS([
    insert(s, 10, ready),
    insert(s, 10, h[11]),
    insert(s, 10, a01Denied),
    insert(s, 10, 'untracked diagnostic'),
    insert(s, 10, 'A02_L_NATIVE_FAILED phase=synthetic'),
  ]);
  refuseH([
    insert(h, 14, 'A02-L native acceptance did not complete: synthetic'),
    insert(h, 14, 'A02_L_NATIVE_UNKNOWN'),
    insert(h, 14, 'A02_C_CHILD_READY_RESTRICTED'),
    insert(h, 14, 'A02_L_CHILD_DIAGNOSTIC Error: arbitrary'),
  ]);
});
test('predecessor proofs, both preimages, exact L22/91.06 installation, bounds and retirement are required', () => {
  const s = schemaLines();
  const variations = [
    [
      1,
      'A01_PREDECESSOR_PROOF',
      predecessorProof,
      [
        { predecessorPermissionProbeValues: 231 },
        { nativeReceipts: 1 },
        { immutableAndRollback: false },
        { rawSecret: 'FORBIDDEN' },
      ],
    ],
    [
      2,
      'A01_A02_CATALOG_PREIMAGE',
      preimageProof,
      [{ fingerprint: '0'.repeat(64) }, { objects: 577 }],
    ],
    [
      3,
      'A02_PROCUREMENT_NATIVE_PROOF',
      nativeProof,
      [
        { sqlDenies: 32 },
        { installDenies: 5 },
        { exactKnownScope: '333/10' },
        { oldHistoryPreserved: false },
        { calcCommandSealExpiryDenied: false },
      ],
    ],
    [
      4,
      'A02_C_CATALOG_PREIMAGE',
      compositionPreimage,
      [{ fingerprint: '0'.repeat(64) }, { objects: 1060 }],
    ],
    [
      5,
      'A02_C_NATIVE_INSTALL_PROOF',
      compositionInstall,
      [
        { rollback: false },
        { oldProfileRejected: false },
        { staleRole: true },
        { markerAccess: 'write' },
      ],
    ],
    [
      6,
      'A02_C_NATIVE_DOMAIN_PROOF',
      compositionProof,
      [
        { sqlDenies: 18 },
        { exactCombinedScope: '2589/54' },
        { missingProjectionDenied: 1 },
        { originalFutureConfirmationDenied: false },
        { finalDraftPlanExpiryDenied: false },
      ],
    ],
    [
      7,
      'A02_L_CATALOG_PREIMAGE',
      salesPreimage,
      [{ fingerprint: '0'.repeat(64) }, { objects: 1774 }],
    ],
    [
      8,
      'A02_L_NATIVE_INSTALL_PROOF',
      salesInstall,
      [
        { preimage: { ...salesPreimage, objects: 1774 } },
        { rollback: false },
        { oldProfilesDenied: false },
        { priorRowsByteInvariant: false },
        { markerAccess: 'write' },
      ],
    ],
    [
      9,
      'A02_L_NATIVE_DOMAIN_PROOF',
      { ...salesProof, catalogDigest: digest },
      [
        { sqlDenies: 21 },
        { exactCost: '2589/54' },
        { exactSales: { base: '60.53', component: '30.53', total: '91.07' } },
        { nonterminatingTargetMethod: false },
        { authorityFirstTie: false },
        { duplicateCurrentCatalogDenied: false },
        { retiredCatalogDenied: false },
        { retiredVersionRevivalDenied: 1 },
        { finalDraftPlanExpiryDenied: false },
        { finalCalcPlanExpiryDenied: false },
        { missingProjectionDenied: 1 },
        { atomicHistory: false },
        { computedProjections: false },
        { immutable: false },
        { catalogDigest: 'f'.repeat(63) },
        { catalogDigest: 'f'.repeat(64) + '\n' },
        { catalogDigest: 'F'.repeat(64) },
        { catalogDigest: 17 },
        { catalogDigest: null },
      ],
    ],
  ];
  for (const [i, label, base, ds] of variations) {
    for (const delta of [...ds, { extra: 'forbidden' }])
      refuseS([edit(s, i, mark(label, { ...base, ...delta }))]);
  }
  const noDigest = { ...salesProof };
  refuseS([edit(s, 9, mark('A02_L_NATIVE_DOMAIN_PROOF', noDigest))]);
});
test('three genuine predecessor histories and exactly six expected old-profile diagnostic refusals, one restricted child', () => {
  const h = httpLines();
  for (let i = 1; i <= 10; i++) {
    refuseH([remove(h, i), insert(h, 11, h[i])]);
    if (i < 10 && h[i] !== h[i + 1]) refuseH([swap(h, i, i + 1)]);
  }
  refuseH([
    edit(h, 2, pDenied),
    edit(h, 4, a01Denied),
    edit(h, 7, pDenied),
    edit(h, 8, cDenied),
    edit(h, 9, pDenied),
    edit(h, 9, 'A01_CHILD_DIAGNOSTIC Error: unrelated'),
    edit(h, 10, ready + ' extra'),
    insert(h, 11, 'A01_CHILD_DIAGNOSTIC Error: other'),
  ]);
});
test('exact six cases and 213/19/0/2 +2 late/1 cutoff; no failed, skipped or duplicate test summaries', () => {
  const h = httpLines();
  for (const delta of [
    { http: 212 },
    { http: 214 },
    { negativeHttp: 18 },
    { sqlDenials: 1 },
    { raceWitnesses: 1 },
    { lLateFailureWitnesses: 1 },
    { lSourceExpiryWitnesses: 0 },
    { scope: 'INVENTED' },
    { cases: cases.slice(0, 5) },
    { cases: [...cases.slice(0, 5), cases[0]] },
    { extra: 'forbidden' },
  ])
    refuseH([
      edit(h, 11, mark('A02_L_RUNTIME_RECEIPT', { ...runtimeProof, ...delta })),
    ]);
  refuseH([
    edit(h, 12, 'Test Files  1 passed (2)'),
    edit(h, 13, 'Tests  5 passed (6)'),
    remove(h, 12),
    remove(h, 13),
    insert(h, 14, h[13]),
    insert(h, 14, 'Tests 7 passed (7)'),
  ]);
  for (const x of [
    '1 skipped',
    '2 failed',
    '1 cancelled',
    '1 todo',
    'skipped 1',
    'Error: unexpected',
    'FAIL ordinary',
    'A02_L_NATIVE_FAILED',
  ])
    refuseH([insert(h, 14, x)]);
});
test('canonical JSON and one exact cleanup record; no private/malformed extra receipts', () => {
  const s = schemaLines(),
    h = httpLines();
  refuseS([
    edit(
      s,
      9,
      s[9].replace('{"sqlDenies":22', '{"sqlDenies":22,"sqlDenies":22'),
    ),
    edit(s, 9, s[9].replace('{"sqlDenies":22', '{"sqlDenies": 22')),
    edit(
      s,
      10,
      s[10].replace(
        '{"profile":"a02-l-v1"',
        '{"profile":"a02-l-v1","profile":"a02-l-v1"',
      ),
    ),
    insert(s, 11, JSON.stringify({ completed: true, ...schemaDone })),
  ]);
  refuseH([
    edit(h, 11, h[11].replace('"http":213', '"http":213,"http":213')),
    edit(h, 11, h[11].replace('"http":213', '"http": 213')),
    insert(h, 15, JSON.stringify({ profile: 'invented', completed: true })),
    insert(h, 15, JSON.stringify({ mode: httpDone.mode, ...httpDone })),
  ]);
});
test('mandatory per-mode exact identity, cleanup and no Docker, no appended or reordered evidence', () => {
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
    refuseS([edit(s, 10, JSON.stringify({ ...schemaDone, ...delta }))]);
  for (const delta of [
    { completed: false },
    { cleanup: { postgres: true, redis: false } },
    { cleanupFailures: ['FOREIGN_PROCESS'] },
    { DOCKER_RESOURCES: 'USED' },
    { mode: 'other' },
    { profile: 'other' },
    { phase: 'wrong' },
  ])
    refuseH([edit(h, 14, JSON.stringify({ ...httpDone, ...delta }))]);
  for (const [a, b] of [
    ['wrong', tree],
    [sha + '\n', tree],
    [sha, 'B'.repeat(40)],
    [sha, 'd'.repeat(40)],
    ['d'.repeat(40), tree],
  ])
    assert.throws(() => verify(S(), H(), a, b));
  refuseS([
    edit(s, 0, identity('BEGIN', 'HTTP_RUNTIME')),
    edit(
      s,
      0,
      identity('BEGIN', 'SCHEMA_PROOF', { testedSha: 'd'.repeat(40) }),
    ),
    edit(s, 11, identity('END', 'SCHEMA_PROOF', { tree: 'd'.repeat(40) })),
    remove(s, 0),
    remove(s, 11),
    remove(s, 10),
    swap(s, 0, 1),
    [...s, 'unexpected after END'],
    insert(s, 1, s[0]),
  ]);
  refuseH([
    edit(h, 0, identity('BEGIN', 'SCHEMA_PROOF')),
    edit(h, 15, identity('END', 'HTTP_RUNTIME', { testedSha: 'd'.repeat(40) })),
    remove(h, 0),
    remove(h, 15),
    remove(h, 14),
    [...h, 'unexpected after END'],
    insert(h, 1, h[0]),
    insert(h, 14, '\u0000'),
  ]);
  assert.throws(() => verify('x'.repeat(1024 * 1024 + 1), H()));
  assert.throws(() => verify(S(), []));
});
test('CLI bounded files and redacted failure; no sentinel, path, partial proof or leaked assertion', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a02-l-parser-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // only own invented controls
  const schema = join(dir, 'schema-control.log'),
    http = join(dir, 'http-control.log'),
    link = join(dir, 'link.log'),
    huge = join(dir, 'huge.log'),
    invalid = join(dir, 'invalid.log');
  const sentinel = 'PRIVATE_CONTROL_SENTINEL_DO_NOT_ECHO';
  writeFileSync(
    schema,
    log(
      edit(
        schemaLines(),
        9,
        mark('A02_L_NATIVE_DOMAIN_PROOF', {
          ...salesProof,
          catalogDigest: digest,
          rawSecret: sentinel,
        }),
      ),
    ),
  );
  writeFileSync(http, H());
  symlinkSync(schema, link);
  writeFileSync(huge, 'x'.repeat(1024 * 1024 + 1));
  writeFileSync(invalid, Buffer.from([0xff, 0xfe]));
  const cli = fileURLToPath(
    new URL('./m5-a02-l-native-receipt.mjs', import.meta.url),
  );
  for (const file of [schema, link, huge, invalid, dir]) {
    const run = spawnSync(process.execPath, [cli, file, http, sha, tree], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.equal(
      run.stderr,
      'A02-L native receipt verification failed; private diagnostics not published\n',
    );
    assert(!run.stderr.includes(dir) && !run.stderr.includes(sentinel));
  }
  writeFileSync(schema, S());
  const run = spawnSync(process.execPath, [cli, schema, http, sha, tree], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
  });
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  assert.equal(
    run.stdout,
    'A02_L_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(verify()) + '\n',
  );
});
