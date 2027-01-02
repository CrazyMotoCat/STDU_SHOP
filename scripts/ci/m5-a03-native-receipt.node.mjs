import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyM5A03Receipt } from './m5-a03-native-receipt.mjs';
// Invented parser controls only, never actual native or hosted evidence.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const digest = 'c'.repeat(64);
const cases = Object.freeze([
  'legacy_a01_p_c_l_history_replay',
  'explicit_required_scope_exact_signed_net_thresholds',
  'explicit_unknown_incomplete_undefined_and_signed_loss',
  'financial_role_scope_closed_decision_and_replay',
  'explicit_same_manager_reject_fresh_checks_race_stale_overlay',
  'ordinary_late_decision_rollback_retry_common_expiry_restart',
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
const marginPreimage = {
  fingerprint:
    '2300cdd1b2520e828fd08367f8ab6a55b399f2e053ece6d0c60d2f38e9b0d0ac',
  objects: 2512,
};
const marginInstall = {
  preimage: marginPreimage,
  rollback: true,
  oldProfilesDenied: true,
  priorRowsByteInvariant: true,
  markerAccess: 'read-only',
};
const marginProof = {
  sqlDenies: 31,
  exactCost: '2589/55',
  net: '60.53',
  profit: '14803/1100',
  wholeMargin: '14803/66583',
  separateActorGrant: true,
  ungrantedActorDenied: true,
  twoDecisionsPreserveCalculation: true,
  rejectRecalculationFreshChecks: true,
  unknownPolicyNoChecks: true,
  fixtureRevivalDenies: 2,
  missingProjectionDenied: 2,
  postCasDraftExpiryDenied: true,
  postCasCalculationExpiryDenied: true,
  postCasDecisionExpiryDenied: true,
  atomicHistory: true,
  computedProjections: true,
  immutable: true,
};
const schemaDone = {
  profile: 'a03-margin-v1',
  completed: true,
  phase: 'margin-native-proof',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
};
const runtimeProof = {
  scope: 'OWNED_SYNTHETIC_MARGIN_CONTROL_ONLY',
  http: 256,
  negativeHttp: 29,
  sqlDenials: 0,
  raceWitnesses: 2,
  mLateFailureWitnesses: 2,
  mSourceExpiryWitnesses: 1,
  cases,
};
const httpDone = {
  profile: 'A03_MARGIN_CONTROL_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L',
  completed: true,
  phase: 'a03-margin-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
};
const history = (p) => p + '_PREDECESSOR_HISTORY_WITNESS';
const deny = (p) =>
  'A01_CHILD_DIAGNOSTIC Error: ' + p + '_OWNED_TARGET_UNVERIFIED';
const mark = (label, payload) => label + ' ' + JSON.stringify(payload);
const identity = (kind, mode, extra = {}) =>
  mark('A03_NATIVE_IDENTITY_' + kind, { mode, testedSha: sha, tree, ...extra });
const proofRows = [
  ['A01_PREDECESSOR_PROOF', predecessorProof],
  ['A01_A02_CATALOG_PREIMAGE', preimageProof],
  ['A02_PROCUREMENT_NATIVE_PROOF', nativeProof],
  ['A02_C_CATALOG_PREIMAGE', compositionPreimage],
  ['A02_C_NATIVE_INSTALL_PROOF', compositionInstall],
  ['A02_C_NATIVE_DOMAIN_PROOF', compositionProof],
  ['A02_L_CATALOG_PREIMAGE', salesPreimage],
  ['A02_L_NATIVE_INSTALL_PROOF', salesInstall],
  ['A02_L_NATIVE_DOMAIN_PROOF', { ...salesProof, catalogDigest: digest }],
  ['A03_CATALOG_PREIMAGE', marginPreimage],
  ['A03_NATIVE_INSTALL_PROOF', marginInstall],
  ['A03_NATIVE_DOMAIN_PROOF', marginProof],
];
const S = () => [
  identity('BEGIN', 'SCHEMA_PROOF'),
  ...proofRows.map(([name, value]) => mark(name, value)),
  JSON.stringify(schemaDone),
  identity('END', 'SCHEMA_PROOF'),
];
const historyRows = [
  history('A01'),
  deny('A01'),
  history('A02_P'),
  deny('A02'),
  deny('A01'),
  history('A02_C'),
  deny('A02_C'),
  deny('A02'),
  deny('A01'),
  history('A02_L'),
  deny('A02_L'),
  deny('A02_C'),
  deny('A02'),
  deny('A01'),
  'A03_CHILD_READY_RESTRICTED',
];
const H = () => [
  identity('BEGIN', 'HTTP_RUNTIME'),
  ...historyRows,
  mark('A03_RUNTIME_RECEIPT', runtimeProof),
  'Test Files  1 passed (1)',
  'Tests  6 passed (6)',
  JSON.stringify(httpDone),
  identity('END', 'HTTP_RUNTIME'),
];
const log = (a) => a.join('\n') + '\n';
const v = (s = S(), h = H(), key = sha, keyTree = tree) =>
  verifyM5A03Receipt(log(s), log(h), key, keyTree);
const edit = (a, i, x) => a.map((y, j) => (j === i ? x : y));
const remove = (a, i) => a.filter((_, j) => j !== i);
const insert = (a, i, x) => [...a.slice(0, i), x, ...a.slice(i)];
const swap = (a, i, j) => edit(edit(a, i, a[j]), j, a[i]);
const badS = (a) => assert.throws(() => v(a, H()));
const badH = (a) => assert.throws(() => v(S(), a));
test('exact canonical direct and HTTP receipts; all four predecessor scopes and restricted current profile', () => {
  const r = v();
  assert.equal(r.testedSha, sha);
  assert.equal(r.tree, tree);
  assert.equal(r.scope, 'MARGIN_CONTROL_ONLY_NOT_FULL_M5_NOT_READINESS');
  assert.deepEqual(r.predecessorA01, predecessorProof);
  assert.deepEqual(r.predecessorAPreimage, preimageProof);
  assert.deepEqual(r.predecessorP, nativeProof);
  assert.deepEqual(r.compositionPreimage, compositionPreimage);
  assert.deepEqual(r.compositionInstall, compositionInstall);
  assert.deepEqual(r.predecessorC, compositionProof);
  assert.deepEqual(r.salesPreimage, salesPreimage);
  assert.deepEqual(r.salesInstall, salesInstall);
  assert.deepEqual(r.predecessorL, {
    ...salesProof,
    catalogDigestValidated: true,
  });
  assert.deepEqual(r.marginPreimage, marginPreimage);
  assert.deepEqual(r.marginInstall, marginInstall);
  assert.deepEqual(r.schema, marginProof);
  assert.equal(JSON.stringify(r).includes(digest), false);
  assert.deepEqual(r.http, {
    cases: 6,
    requests: 256,
    negative: 29,
    sqlDenials: 0,
    nativeRaceWitnesses: 2,
    lateFailureWitnesses: 2,
    commonSourceExpiryWitnesses: 1,
    genuineA01History: true,
    genuineA02PHistory: true,
    genuineA02CHistory: true,
    genuineA02LHistory: true,
    oldA01WriterDeniedAfter03: true,
    oldA01WriterDeniedAfter04: true,
    oldA02PWriterDeniedAfter04: true,
    oldA01WriterDeniedAfter05: true,
    oldA02PWriterDeniedAfter05: true,
    oldA02CWriterDeniedAfter05: true,
    oldA01WriterDeniedAfter06: true,
    oldA02PWriterDeniedAfter06: true,
    oldA02CWriterDeniedAfter06: true,
    oldA02LWriterDeniedAfter06: true,
    restrictedChild: true,
  });
  assert.deepEqual(r.cleanup, {
    directSchemaPostgres: true,
    httpPostgres: true,
    httpRedis: true,
  });
  assert.equal(r.DOCKER_RESOURCES, 'NOT_USED');
  assert.deepEqual(
    v(
      edit(
        S(),
        9,
        mark('A02_L_NATIVE_DOMAIN_PROOF', {
          ...salesProof,
          catalogDigest: 'd'.repeat(64),
        }),
      ),
    ),
    r,
  );
  assert.deepEqual(
    v(
      S(),
      insert(
        edit(H(), 18, '\u001b[32mTests  6 passed (6)\u001b[0m'),
        1,
        'RUN v5.0.5 synthetic parser control',
      ),
    ),
    r,
  );
});
test('all twelve native receipts exact once in exact order; no wrong-mode proof', () => {
  const s = S(),
    h = H();
  for (let i = 1; i <= 12; i++) {
    badS(remove(s, i));
    badS(insert(s, 13, s[i]));
    badS(edit(s, i, s[i].split(' ')[0]));
    if (i < 12) badS(swap(s, i, i + 1));
    badH(insert(h, 19, s[i]));
  }
  for (const x of [
    'untracked diagnostic',
    'A03_NATIVE_FAILED',
    'A03_CHILD_READY_RESTRICTED',
    h[16],
    historyRows[1],
  ])
    badS(insert(s, 13, x));
});
test('every fixed proof field is independently mandatory, including all 06 money and final-seal proofs', () => {
  for (const [i, [name, p]] of proofRows.entries()) {
    for (const [k, val] of Object.entries(p)) {
      const wrong =
        typeof val === 'boolean'
          ? !val
          : typeof val === 'number'
            ? val + 1
            : typeof val === 'string'
              ? 'INVALID_CONTROL'
              : null;
      badS(edit(S(), i + 1, mark(name, { ...p, [k]: wrong })));
      const missing = { ...p };
      delete missing[k];
      badS(edit(S(), i + 1, mark(name, missing)));
    }
    badS(edit(S(), i + 1, mark(name, { ...p, extra: 'forbidden' })));
  }
  const p = proofRows[8][1];
  for (const x of [
    'f'.repeat(63),
    'F'.repeat(64),
    'f'.repeat(64) + '\n',
    17,
    null,
  ])
    badS(
      edit(
        S(),
        9,
        mark('A02_L_NATIVE_DOMAIN_PROOF', { ...p, catalogDigest: x }),
      ),
    );
});
test('four historical witnesses and ten exact old-profile denials, expected restricted child only', () => {
  const h = H();
  for (let i = 1; i <= 15; i++) {
    badH(remove(h, i));
    badH(insert(h, 16, h[i]));
    if (i < 15 && h[i] !== h[i + 1]) badH(swap(h, i, i + 1));
  }
  for (const x of [
    'A03_CHILD_READY_RESTRICTED extra',
    'A01_CHILD_DIAGNOSTIC Error: arbitrary',
    'A03_NATIVE_UNKNOWN',
    'A02_L_CHILD_READY_RESTRICTED',
  ])
    badH(insert(h, 16, x));
});
test('all six ordinary cases, 256/29/0/2 +2 late/1 cutoff; no skip or failure', () => {
  const h = H();
  const variants = [
    { http: 255 },
    { http: 257 },
    { negativeHttp: 28 },
    { sqlDenials: 1 },
    { raceWitnesses: 1 },
    { mLateFailureWitnesses: 1 },
    { mSourceExpiryWitnesses: 0 },
    { scope: 'UNKNOWN' },
    { cases: cases.slice(0, 5) },
    { cases: [...cases.slice(0, 5), cases[0]] },
    { extra: 'forbidden' },
  ];
  for (const d of variants)
    badH(edit(h, 16, mark('A03_RUNTIME_RECEIPT', { ...runtimeProof, ...d })));
  for (const x of [
    '1 skipped',
    '2 failed',
    '1 cancelled',
    '1 todo',
    'skipped 1',
    'Error: unexpected',
    'FAIL ordinary',
    'A03_NATIVE_FAILED',
    'A03 native acceptance did not complete: synthetic',
  ])
    badH(insert(h, 19, x));
  for (const [i, x] of [
    [17, 'Test Files  1 passed (2)'],
    [18, 'Tests  5 passed (6)'],
  ]) {
    badH(edit(h, i, x));
    badH(remove(h, i));
    badH(insert(h, 19, h[i]));
  }
});
test('strict canonical JSON and exactly one complete cleanup, actual identity first/last', () => {
  const s = S(),
    h = H();
  badS(
    edit(
      s,
      12,
      s[12].replace('"sqlDenies":31', '"sqlDenies":31,"sqlDenies":31'),
    ),
  );
  badS(edit(s, 12, s[12].replace('"sqlDenies":31', '"sqlDenies": 31')));
  badH(edit(h, 16, h[16].replace('"http":256', '"http":256,"http":256')));
  badH(edit(h, 16, h[16].replace('"http":256', '"http": 256')));
  badS(insert(s, 14, JSON.stringify({ completed: true, ...schemaDone })));
  badH(insert(h, 20, JSON.stringify({ mode: httpDone.mode, ...httpDone })));
  for (const delta of [
    { completed: false },
    { cleanup: { postgres: false } },
    { redis: 'USED' },
    { docker: 'USED' },
    { application: 'MOUNTED' },
    { phase: 'wrong' },
  ])
    badS(edit(s, 13, JSON.stringify({ ...schemaDone, ...delta })));
  for (const delta of [
    { completed: false },
    { cleanup: { postgres: true, redis: false } },
    { cleanupFailures: ['FOREIGN_PROCESS'] },
    { DOCKER_RESOURCES: 'USED' },
    { mode: 'other' },
    { profile: 'other' },
    { phase: 'wrong' },
  ])
    badH(edit(h, 19, JSON.stringify({ ...httpDone, ...delta })));
  for (const [a, b] of [
    ['wrong', tree],
    [sha + '\n', tree],
    [sha, 'B'.repeat(40)],
    [sha, 'd'.repeat(40)],
    ['d'.repeat(40), tree],
  ])
    assert.throws(() => v(s, h, a, b));
  badS(edit(s, 0, identity('BEGIN', 'HTTP_RUNTIME')));
  badH(edit(h, 0, identity('BEGIN', 'SCHEMA_PROOF')));
  badS(edit(s, 14, identity('END', 'SCHEMA_PROOF', { tree: 'd'.repeat(40) })));
  badH(
    edit(h, 20, identity('END', 'HTTP_RUNTIME', { testedSha: 'd'.repeat(40) })),
  );
  for (const i of [0, 13, 14]) badS(remove(s, i));
  for (const i of [0, 19, 20]) badH(remove(h, i));
  badS([...s, 'unexpected after END']);
  badH([...h, 'unexpected after END']);
  badS(insert(s, 1, s[0]));
  badH(insert(h, 1, h[0]));
  badH(insert(h, 19, '\u0000'));
  assert.throws(() =>
    verifyM5A03Receipt('x'.repeat(1024 * 1024 + 1), log(h), sha, tree),
  );
});
test('CLI validates bounded regular files, never publishes malformed raw diagnostic or sentinel', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a03-parser-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // only own invented controls
  const schema = join(dir, 'schema-control.log'),
    http = join(dir, 'http-control.log'),
    link = join(dir, 'link.log'),
    huge = join(dir, 'huge.log'),
    invalid = join(dir, 'invalid.log');
  const sentinel = 'PRIVATE_CONTROL_SENTINEL_DO_NOT_ECHO';
  writeFileSync(schema, log(S()));
  writeFileSync(http, log(H()));
  symlinkSync(schema, link);
  writeFileSync(huge, 'x'.repeat(1024 * 1024 + 1));
  writeFileSync(invalid, Buffer.from([0xff, 0xfe]));
  const script = fileURLToPath(
    new URL('./m5-a03-native-receipt.mjs', import.meta.url),
  );
  const call = (a, b) =>
    spawnSync(process.execPath, [script, a, b, sha, tree], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    });
  const good = call(schema, http);
  assert.equal(good.status, 0);
  assert.match(good.stdout, /^A03_NATIVE_RECEIPT_VERIFIED /);
  assert.equal(good.stderr, '');
  for (const a of [link, huge, invalid, join(dir, 'missing.log')]) {
    const r = call(a, http);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      'A03 native receipt verification failed; private diagnostics not published\n',
    );
  }
  writeFileSync(
    schema,
    log(
      edit(
        S(),
        12,
        mark('A03_NATIVE_DOMAIN_PROOF', { ...marginProof, extra: sentinel }),
      ),
    ),
  );
  const bad = call(schema, http);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.equal(
    bad.stderr,
    'A03 native receipt verification failed; private diagnostics not published\n',
  );
  assert(!bad.stderr.includes(sentinel));
});
test('public summary is emitted only after exact verification and successful summary write', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a03-summary-control-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // only own invented controls
  const schema = join(dir, 'schema-control.log'),
    http = join(dir, 'http-control.log'),
    summary = join(dir, 'summary.md');
  writeFileSync(schema, log(S()));
  writeFileSync(http, log(H()));
  const script = fileURLToPath(
    new URL('./m5-a03-native-receipt.mjs', import.meta.url),
  );
  const run = (target) =>
    spawnSync(process.execPath, [script, schema, http, sha, tree], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: target },
    });
  const good = run(summary);
  assert.equal(good.status, 0);
  assert.match(good.stdout, /^A03_NATIVE_RECEIPT_VERIFIED /);
  assert.equal(good.stderr, '');
  const content = readFileSync(summary, 'utf8');
  assert.match(content, /Exact isolated A03 margin control acceptance/);
  assert(content.includes(sha));
  assert(!content.includes(digest));
  const unwritable = run(join(dir, 'missing-parent', 'summary.md'));
  assert.equal(unwritable.status, 1);
  assert.equal(unwritable.stdout, '');
  assert.match(unwritable.stderr, /private diagnostics not published/);
  writeFileSync(http, log(remove(H(), 16)));
  const rejected = run(summary);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.equal(readFileSync(summary, 'utf8'), content);
});
