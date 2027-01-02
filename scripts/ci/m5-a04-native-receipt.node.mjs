import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyM5A04Receipt } from './m5-a04-native-receipt.mjs';
// Invented parser controls only, never actual native or hosted evidence.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40),
  catalogDigest = 'c'.repeat(64);
const cases = Object.freeze([
  'legacy_a01_p_c_l_m_history_and_quote_only_profile',
  'private_draft_successor_approval_projection_cross_action_replay',
  'closed_quote_role_scope_and_stale_or_incomplete_sources',
  'explicit_seller_switch_predecessor_and_immutable_retired_history',
  'quote_occ_one_approval_late_rollback_and_retry',
  'ordinary_quote_expiry_after_wait_and_restart_history_invariant',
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
const marginPreimage = Object.freeze({
  fingerprint:
    '2300cdd1b2520e828fd08367f8ab6a55b399f2e053ece6d0c60d2f38e9b0d0ac',
  objects: 2512,
});
const marginInstall = Object.freeze({
  preimage: marginPreimage,
  rollback: true,
  oldProfilesDenied: true,
  priorRowsByteInvariant: true,
  markerAccess: 'read-only',
});
const marginProof = Object.freeze({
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
});
const quotePreimage = Object.freeze({
  fingerprint:
    '8201a0bd51f6a5172645da7d4bca80ad72c101f6267d9100125a3c48fc554780',
  objects: 3163,
});
const quoteInstall = Object.freeze({
  preimage: quotePreimage,
  rollback: true,
  oldProfilesDenied: true,
  priorRowsByteInvariant: true,
  oldRuntimeMutationFenced: true,
  markerAccess: 'read-only',
});
const installDone = Object.freeze({
  profile: 'a04-private-quote-v1',
  completed: true,
  phase: 'quote-install-only',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
});
const directProof = Object.freeze({
  sqlDenies: 15,
  firstProjection: {
    baseMinor: '3850',
    componentMinor: '312',
    totalMinor: '4162',
    base: '38.50',
    component: '3.12',
    total: '41.62',
  },
  secondProjection: {
    baseMinor: '8200',
    componentMinor: '1300',
    totalMinor: '9500',
    base: '82.00',
    component: '13.00',
    total: '95.00',
  },
  independentSellerSwitch: true,
  previousHistoryInvariant: true,
  oldPermissionsDenied: true,
  sourceLineageDenied: true,
  nextVersionExplicit: true,
  mandatoryAuditAndReceipt: true,
  lateExpiryRollback: true,
  normalizedPrivateChildren: true,
  fullDomainState: 'INCOMPLETE',
  authority: 'SYNTHETIC_TEST_ONLY',
});
const runtimeProof = Object.freeze({
  scope: 'OWNED_SYNTHETIC_PRIVATE_QUOTE_ONLY',
  controlledAuthorityMode:
    'OWNER_FIXTURE_ONLY_NO_INQUIRY_VERSION_OR_STATUS_CHANGE',
  earlierSourceMode: 'IMMUTABLE_PRE_07_P_CUTOFF',
  http: 278,
  negativeHttp: 44,
  sqlDenials: 0,
  raceWitnesses: 7,
  qLateFailureWitnesses: 2,
  qExpiryWitnesses: 1,
  qAuthorizationChangeWitnesses: 3,
  qEarlierSourceExpiryWitnesses: 1,
  cases,
});
const directModeDone = Object.freeze({
  profile: 'A04_PRIVATE_QUOTE_SYNTHETIC_NATIVE_ONLY',
  mode: 'DIRECT_SCHEMA_PROOF_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L_AND_A03',
  completed: true,
  phase: 'a04-direct-schema-proof',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const httpDone = Object.freeze({
  profile: 'A04_PRIVATE_QUOTE_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L_AND_A03',
  completed: true,
  phase: 'a04-private-quote-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const historyA01 = 'A01_PREDECESSOR_HISTORY_WITNESS',
  historyP = 'A02_P_PREDECESSOR_HISTORY_WITNESS',
  historyC = 'A02_C_PREDECESSOR_HISTORY_WITNESS',
  historyL = 'A02_L_PREDECESSOR_HISTORY_WITNESS',
  historyM = 'A03_PREDECESSOR_HISTORY_WITNESS',
  a01Denied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED',
  pDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_OWNED_TARGET_UNVERIFIED',
  cDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_C_OWNED_TARGET_UNVERIFIED',
  lDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_L_OWNED_TARGET_UNVERIFIED',
  mDenied = 'A01_CHILD_DIAGNOSTIC Error: A03_OWNED_TARGET_UNVERIFIED',
  marginReady = 'A03_CHILD_READY_RESTRICTED',
  quoteReady = 'A04_CHILD_READY_RESTRICTED';
const genuineTrace = Object.freeze([
  historyA01,
  a01Denied,
  historyP,
  pDenied,
  a01Denied,
  historyC,
  cDenied,
  pDenied,
  a01Denied,
  historyL,
  lDenied,
  cDenied,
  pDenied,
  a01Denied,
  marginReady,
  historyM,
  mDenied,
  lDenied,
  cDenied,
  pDenied,
  a01Denied,
  quoteReady,
]);

const line = (label, value) => label + ' ' + JSON.stringify(value);
const id = (phase, mode, testedSha = sha, testedTree = tree) =>
  line('A04_NATIVE_IDENTITY_' + phase, { mode, testedSha, tree: testedTree });
function installLines() {
  return [
    id('BEGIN', 'INSTALL_ONLY'),
    line('A01_PREDECESSOR_PROOF', predecessorProof),
    line('A01_A02_CATALOG_PREIMAGE', preimageProof),
    line('A02_PROCUREMENT_NATIVE_PROOF', nativeProof),
    line('A02_C_CATALOG_PREIMAGE', compositionPreimage),
    line('A02_C_NATIVE_INSTALL_PROOF', compositionInstall),
    line('A02_C_NATIVE_DOMAIN_PROOF', compositionProof),
    line('A02_L_CATALOG_PREIMAGE', salesPreimage),
    line('A02_L_NATIVE_INSTALL_PROOF', salesInstall),
    line('A02_L_NATIVE_DOMAIN_PROOF', { ...salesProof, catalogDigest }),
    line('A03_CATALOG_PREIMAGE', marginPreimage),
    line('A03_NATIVE_INSTALL_PROOF', marginInstall),
    line('A03_NATIVE_DOMAIN_PROOF', marginProof),
    line('A04_CATALOG_PREIMAGE', quotePreimage),
    line('A04_NATIVE_INSTALL_PROOF', quoteInstall),
    JSON.stringify(installDone),
    id('END', 'INSTALL_ONLY'),
  ];
}
function historyLines(mode, proof, done, count, label) {
  return [
    id('BEGIN', mode),
    ' RUN v5.0.5 synthetic parser control',
    ...genuineTrace,
    line(label, proof),
    'Test Files  1 passed (1)',
    'Tests  ' + count + ' passed (' + count + ')',
    'Duration  1.00s (invented)',
    JSON.stringify(done),
    id('END', mode),
  ];
}
function paths() {
  return [
    installLines(),
    historyLines(
      'DIRECT_SCHEMA_PROOF',
      directProof,
      directModeDone,
      1,
      'A04_DIRECT_SCHEMA_RECEIPT',
    ),
    historyLines(
      'HTTP_RUNTIME',
      runtimeProof,
      httpDone,
      6,
      'A04_RUNTIME_RECEIPT',
    ),
  ];
}
function encode(rows) {
  return rows.join('\n') + '\n';
}
function verify(pathsRows = paths(), testedSha = sha, testedTree = tree) {
  return verifyM5A04Receipt(...pathsRows.map(encode), testedSha, testedTree);
}
function mutate(index, f) {
  const logs = paths();
  f(logs[index]);
  return () => verify(logs);
}
function byLabel(rows, label, value) {
  const i = rows.findIndex((x) => x.startsWith(label + ' '));
  assert(i >= 0);
  rows[i] = line(label, value);
}
function replaceDone(rows, done) {
  const i = rows.findIndex((x) => x.startsWith('{"profile":'));
  assert(i >= 0);
  rows[i] = JSON.stringify(done);
}

test('all three distinct exact complete synthetic receipts verify, only safe summary', () => {
  const r = verify();
  assert.equal(r.testedSha, sha);
  assert.equal(r.tree, tree);
  assert.equal(r.quotePreimage.objects, 3163);
  assert.equal(r.quoteInstall.application, 'NOT_MOUNTED');
  assert.deepEqual(r.direct.firstProjection, directProof.firstProjection);
  assert.deepEqual(r.direct.secondProjection, directProof.secondProjection);
  assert.equal(r.direct.sqlDenies, 15);
  assert.equal(r.direct.cases, 1);
  assert.equal(r.http.cases, 6);
  assert.equal(r.http.requests, 278);
  assert.equal(r.http.negative, 44);
  assert.equal(r.http.authorizationChangeWitnesses, 3);
  assert.equal(r.http.earlierSourceExpiryWitnesses, 1);
  assert.equal(
    r.http.controlledAuthorityMode,
    'OWNER_FIXTURE_ONLY_NO_INQUIRY_VERSION_OR_STATUS_CHANGE',
  );
  assert.equal(r.directAndHttpEach.oldA03WriterDeniedAfter07, true);
  assert.equal(r.predecessorL.catalogDigestValidated, true);
  assert(!JSON.stringify(r).includes(catalogDigest));
  assert.equal(r.productionAuthority, 'NONE');
  assert(Object.values(r.cleanup).every(Boolean));
});

test('wrong exact identity, wrong mode, reordered or substituted logs refuse', () => {
  assert.throws(() => verify(paths(), 'd'.repeat(40)));
  assert.throws(() => verify(paths(), sha, 'd'.repeat(40)));
  assert.throws(() => verify(paths(), sha + '\n'));
  assert.throws(
    mutate(0, (rows) => {
      rows[0] = id('BEGIN', 'HTTP_RUNTIME');
    }),
  );
  assert.throws(
    mutate(1, (rows) => {
      rows[rows.length - 1] = id('END', 'DIRECT_SCHEMA_PROOF', 'e'.repeat(40));
    }),
  );
  assert.throws(
    mutate(2, (rows) => {
      rows[0] = id('BEGIN', 'HTTP_RUNTIME', sha, 'e'.repeat(40));
    }),
  );
  const [a, b, c] = paths();
  assert.throws(() => verify([a, c, b]));
  assert.throws(() => verify([a, b, b]));
});

test('each predecessor installation receipt and all 07 catalog/rollback/ACL/history values mandatory', () => {
  for (let i = 1; i <= 14; i++)
    assert.throws(mutate(0, (rows) => rows.splice(i, 1)));
  assert.throws(
    mutate(0, (rows) =>
      byLabel(rows, 'A04_CATALOG_PREIMAGE', {
        ...quotePreimage,
        objects: 3162,
      }),
    ),
  );
  for (const key of [
    'rollback',
    'oldProfilesDenied',
    'priorRowsByteInvariant',
    'oldRuntimeMutationFenced',
  ])
    assert.throws(
      mutate(0, (rows) =>
        byLabel(rows, 'A04_NATIVE_INSTALL_PROOF', {
          ...quoteInstall,
          [key]: false,
        }),
      ),
    );
  assert.throws(
    mutate(0, (rows) =>
      byLabel(rows, 'A04_NATIVE_INSTALL_PROOF', {
        ...quoteInstall,
        markerAccess: 'write',
      }),
    ),
  );
  assert.throws(
    mutate(0, (rows) =>
      replaceDone(rows, { ...installDone, application: 'MOUNTED' }),
    ),
  );
  assert.throws(
    mutate(0, (rows) =>
      byLabel(rows, 'A02_L_NATIVE_DOMAIN_PROOF', {
        ...salesProof,
        catalogDigest: 'bad',
      }),
    ),
  );
});

test('direct exact monetary projections, all domain denials, invariant and incomplete boundary required', () => {
  assert.throws(
    mutate(1, (rows) =>
      byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
        ...directProof,
        sqlDenies: 14,
      }),
    ),
  );
  for (const key of ['firstProjection', 'secondProjection'])
    assert.throws(
      mutate(1, (rows) =>
        byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
          ...directProof,
          [key]: { ...directProof[key], total: '0.00' },
        }),
      ),
    );
  for (const key of [
    'independentSellerSwitch',
    'previousHistoryInvariant',
    'oldPermissionsDenied',
    'sourceLineageDenied',
    'nextVersionExplicit',
    'mandatoryAuditAndReceipt',
    'lateExpiryRollback',
    'normalizedPrivateChildren',
  ])
    assert.throws(
      mutate(1, (rows) =>
        byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
          ...directProof,
          [key]: false,
        }),
      ),
    );
  assert.throws(
    mutate(1, (rows) =>
      byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
        ...directProof,
        fullDomainState: 'READY',
      }),
    ),
  );
  assert.throws(
    mutate(1, (rows) =>
      byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
        ...directProof,
        authority: 'PRODUCTION',
      }),
    ),
  );
});

test('enhanced six-case runtime exact distinct controlled authority and earlier-source witnesses mandatory', () => {
  for (const key of [
    'http',
    'negativeHttp',
    'raceWitnesses',
    'qLateFailureWitnesses',
    'qExpiryWitnesses',
    'qAuthorizationChangeWitnesses',
    'qEarlierSourceExpiryWitnesses',
  ])
    assert.throws(
      mutate(2, (rows) =>
        byLabel(rows, 'A04_RUNTIME_RECEIPT', {
          ...runtimeProof,
          [key]: runtimeProof[key] - 1,
        }),
      ),
    );
  assert.throws(
    mutate(2, (rows) =>
      byLabel(rows, 'A04_RUNTIME_RECEIPT', { ...runtimeProof, sqlDenials: 1 }),
    ),
  );
  assert.throws(
    mutate(2, (rows) =>
      byLabel(rows, 'A04_RUNTIME_RECEIPT', {
        ...runtimeProof,
        controlledAuthorityMode: 'REAL_COMMAND',
      }),
    ),
  );
  assert.throws(
    mutate(2, (rows) =>
      byLabel(rows, 'A04_RUNTIME_RECEIPT', {
        ...runtimeProof,
        earlierSourceMode: 'MUTABLE',
      }),
    ),
  );
  assert.throws(
    mutate(2, (rows) =>
      byLabel(rows, 'A04_RUNTIME_RECEIPT', {
        ...runtimeProof,
        cases: cases.slice(0, 5),
      }),
    ),
  );
  assert.throws(
    mutate(2, (rows) =>
      byLabel(rows, 'A04_RUNTIME_RECEIPT', {
        ...runtimeProof,
        cases: [...cases.slice(0, 5), cases[0]],
      }),
    ),
  );
});

test('genuine histories and all prior runtime denials are independent and ordered per mode', () => {
  for (const mode of [1, 2]) {
    for (let i = 2; i < 2 + genuineTrace.length; i++)
      assert.throws(mutate(mode, (rows) => rows.splice(i, 1)));
    assert.throws(
      mutate(mode, (rows) => {
        [rows[2], rows[3]] = [rows[3], rows[2]];
      }),
    );
  }
});

test('reject missing/extra/duplicate/altered summaries, markers and wrong-mode cleanup', () => {
  for (const index of [0, 1, 2]) {
    assert.throws(
      mutate(index, (rows) => rows.splice(1, 0, rows[index === 0 ? 1 : 2])),
    );
    assert.throws(mutate(index, (rows) => rows.splice(-1, 0, rows.at(-2))));
    assert.throws(
      mutate(index, (rows) => rows.splice(-1, 0, 'A04_UNKNOWN_RECEIPT {}')),
    );
    assert.throws(
      mutate(index, (rows) => rows.splice(-1, 0, id('BEGIN', 'HTTP_RUNTIME'))),
    );
  }
  assert.throws(
    mutate(0, (rows) =>
      replaceDone(rows, { ...installDone, cleanup: { postgres: false } }),
    ),
  );
  assert.throws(mutate(1, (rows) => replaceDone(rows, httpDone)));
  assert.throws(mutate(2, (rows) => replaceDone(rows, directModeDone)));
  for (const mode of [1, 2]) {
    const done = mode === 1 ? directModeDone : httpDone;
    assert.throws(
      mutate(mode, (rows) =>
        replaceDone(rows, {
          ...done,
          cleanup: { postgres: true, redis: false },
        }),
      ),
    );
    assert.throws(
      mutate(mode, (rows) =>
        replaceDone(rows, { ...done, cleanupFailures: ['not closed'] }),
      ),
    );
    assert.throws(
      mutate(mode, (rows) => replaceDone(rows, { ...done, completed: false })),
    );
    assert.throws(
      mutate(mode, (rows) => {
        const i = rows.findIndex((x) => x.startsWith('Tests  '));
        rows[i] = 'Tests  8 passed (8)';
      }),
    );
    assert.throws(
      mutate(mode, (rows) => {
        const i = rows.findIndex((x) => x.startsWith('Test Files'));
        rows.splice(i, 1);
      }),
    );
  }
});

test('reject failure, skips, unsafe bytes, oversized and noncanonical JSON including duplicate keys', () => {
  assert.throws(
    mutate(2, (rows) => rows.splice(-1, 0, 'A05_UNEXPECTED_RECEIPT {}')),
  );
  for (const str of [
    '1 skipped',
    '1 failed',
    '2 cancelled',
    '1 todo',
    'ERROR: ordinary failure',
    'A04_NATIVE_FAILED phase=quote',
    'A04 native acceptance did not complete',
    'A03_NATIVE_FAILED phase=before',
    '\x00',
  ])
    assert.throws(mutate(2, (rows) => rows.splice(1, 0, str)));
  assert.throws(
    mutate(1, (rows) => rows.splice(1, 0, 'X'.repeat(1024 * 1024))),
  );
  assert.throws(
    mutate(0, (rows) => {
      const i = rows.findIndex((x) => x.startsWith('A04_CATALOG_PREIMAGE'));
      rows[i] = rows[i].replace('"objects":3163', '"objects":0,"objects":3163');
    }),
  );
  assert.throws(
    mutate(2, (rows) => {
      const i = rows.findIndex((x) => x.startsWith('A04_RUNTIME_RECEIPT'));
      rows[i] = rows[i].replace('"http":278', '"http":278.0');
    }),
  );
  assert.throws(
    mutate(1, (rows) =>
      byLabel(rows, 'A04_DIRECT_SCHEMA_RECEIPT', {
        ...directProof,
        privateNote: 'SENTINEL_PRIVATE',
      }),
    ),
  );
});

test('CLI bounded read verifies exact three logs and only publishes safe summary; malformed private data redacted', () => {
  const temp = mkdtempSync(join(tmpdir(), 'stdu-a04-receipt-control-'));
  try {
    const files = ['install.log', 'direct.log', 'http.log'].map((n) =>
      join(temp, n),
    );
    const summary = join(temp, 'summary.md');
    const [a, b, c] = paths();
    [a, b, c].forEach((xs, i) =>
      writeFileSync(files[i], encode(xs), { mode: 0o600 }),
    );
    const script = fileURLToPath(
      new URL('./m5-a04-native-receipt.mjs', import.meta.url),
    );
    const run = (args = files, summaryPath = summary) =>
      spawnSync(process.execPath, [script, ...args, sha, tree], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', GITHUB_STEP_SUMMARY: summaryPath },
        timeout: 5000,
      });
    const good = run();
    assert.equal(good.status, 0);
    assert.match(good.stdout, /^A04_NATIVE_RECEIPT_VERIFIED /);
    assert(!good.stdout.includes(catalogDigest));
    assert(!readFileSync(summary, 'utf8').includes(catalogDigest));
    const rejectSummary = join(temp, 'rejected-summary.md');
    const sentinel = 'SYNTHETIC_PRIVATE_SENTINEL';
    writeFileSync(
      files[2],
      encode(c).replace('"http":278', '"http":"' + sentinel + '"'),
    );
    const bad = run(files, rejectSummary);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert(!bad.stderr.includes(sentinel));
    assert.equal(
      bad.stderr,
      'A04 native receipt verification failed; private diagnostics not published\n',
    );
    assert(!existsSync(rejectSummary));
    writeFileSync(files[2], Buffer.from([0xc3, 0x28]));
    assert.equal(run(files, rejectSummary).status, 1);
    writeFileSync(files[2], Buffer.alloc(1024 * 1024 + 1, 0x61));
    assert.equal(run(files, rejectSummary).status, 1);
    writeFileSync(files[2], encode(c));
    const link = join(temp, 'symlink.log');
    symlinkSync(files[2], link);
    assert.equal(run([files[0], files[1], link], rejectSummary).status, 1);
    assert(!existsSync(rejectSummary));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
