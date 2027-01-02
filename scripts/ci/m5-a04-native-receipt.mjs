import assert from 'node:assert/strict';
import {
  appendFileSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
  constants,
} from 'node:fs';
import { pathToFileURL } from 'node:url';

// Only the fixed synthetic gate vocabulary is public. Read no unbounded
// diagnostics and do not echo private raw logs or dynamic source digests.
const MAX_LOG_BYTES = 1024 * 1024;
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
const ansiColor = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

function rows(log) {
  assert(
    typeof log === 'string' && Buffer.byteLength(log, 'utf8') <= MAX_LOG_BYTES,
    'A04 proof log exceeds bound',
  );
  const clean = log.replace(ansiColor, '');
  assert(
    ![...clean].some((c) => {
      const code = c.charCodeAt(0);
      return code < 32 && !['\n', '\r', '\t'].includes(c);
    }),
    'Unexpected proof control character',
  );
  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert(
    !lines.some(
      (line) =>
        /\b[1-9]\d*\s+(?:skipped|failed|cancelled|todo)\b|\b(?:skipped|failed|cancelled|todo)\s+[1-9]\d*\b/i.test(
          line,
        ) ||
        /^(?:A04_NATIVE_FAILED|A04 native acceptance did not complete|A03_NATIVE_FAILED|A03 native acceptance did not complete|A02_[CL]_NATIVE_FAILED|A02_PROCUREMENT_NATIVE_FAILED|A02[- ]?[CL]? native acceptance did not complete|A01 native acceptance did not complete|ERROR:|Error:|fatal:|FAIL\b|Unhandled)/i.test(
          line,
        ),
    ),
    'A04 proof contains failed or skipped work',
  );
  return lines;
}
function strictObject(raw) {
  const value = JSON.parse(raw);
  assert(value && typeof value === 'object' && !Array.isArray(value));
  // JSON.stringify is the actual native marker format. Re-encoding rejects
  // duplicate keys, alternate representations and noncanonical JSON.
  assert.equal(
    JSON.stringify(value),
    raw,
    'Noncanonical or duplicated A04 JSON receipt',
  );
  return value;
}
function marker(line, label) {
  assert(
    typeof line === 'string' && line.startsWith(label + ' '),
    'Missing/malformed A04 proof marker',
  );
  return strictObject(line.slice(label.length + 1));
}
function exactMarker(line, label, expected) {
  const value = marker(line, label);
  assert.deepEqual(value, expected);
  return value;
}
function validateIdentity(value) {
  assert(
    typeof value === 'string' &&
      value.length === 40 &&
      /^[a-f0-9]{40}$/.test(value),
    'Invalid exact git identity',
  );
}
function identity(lines, mode, testedSha, tree) {
  const expected = { mode, testedSha, tree };
  exactMarker(lines[0], 'A04_NATIVE_IDENTITY_BEGIN', expected);
  exactMarker(lines.at(-1), 'A04_NATIVE_IDENTITY_END', expected);
}
function verifyHistoryMode(
  log,
  mode,
  testedSha,
  tree,
  label,
  expectedProof,
  expectedDone,
  testCount,
) {
  const lines = rows(log);
  identity(lines, mode, testedSha, tree);
  // Native modes include ordinary Vitest timing/heading text. Every known or
  // unknown receipt, error diagnostic, JSON completion, summary and identity
  // line is material: duplicates, missing and cross-mode records deny.
  const trace = lines.filter((line) =>
    /^(?:A[0-9]{2}_|\{|Test Files\b|Tests\b)/.test(line),
  );
  assert.equal(
    trace.length,
    genuineTrace.length + 6,
    'Unexpected A04 genuine history proof sequence',
  );
  identity(trace, mode, testedSha, tree);
  assert.deepEqual(trace.slice(1, 1 + genuineTrace.length), genuineTrace);
  const at = 1 + genuineTrace.length;
  const proof = exactMarker(trace[at], label, expectedProof);
  assert.match(trace[at + 1], /^Test Files\s+1 passed \(1\)$/);
  const countMatch = /^Tests\s+(\d+) passed \((\d+)\)$/.exec(trace[at + 2]);
  assert.deepEqual(countMatch?.slice(1), [
    String(testCount),
    String(testCount),
  ]);
  assert.deepEqual(strictObject(trace[at + 3]), expectedDone);
  return proof;
}
export function verifyM5A04Receipt(
  installLog,
  directLog,
  httpLog,
  testedSha,
  tree,
) {
  validateIdentity(testedSha);
  validateIdentity(tree);
  const schema = rows(installLog);
  identity(schema, 'INSTALL_ONLY', testedSha, tree);
  // Fourteen exact receipts then exactly one cleanup and both identities.
  assert.equal(schema.length, 17, 'Unexpected native install proof sequence');
  const a01 = exactMarker(schema[1], 'A01_PREDECESSOR_PROOF', predecessorProof);
  const pPreimage = exactMarker(
    schema[2],
    'A01_A02_CATALOG_PREIMAGE',
    preimageProof,
  );
  const p = exactMarker(schema[3], 'A02_PROCUREMENT_NATIVE_PROOF', nativeProof);
  const cPreimage = exactMarker(
    schema[4],
    'A02_C_CATALOG_PREIMAGE',
    compositionPreimage,
  );
  const cInstall = exactMarker(
    schema[5],
    'A02_C_NATIVE_INSTALL_PROOF',
    compositionInstall,
  );
  const c = exactMarker(
    schema[6],
    'A02_C_NATIVE_DOMAIN_PROOF',
    compositionProof,
  );
  const lPreimage = exactMarker(
    schema[7],
    'A02_L_CATALOG_PREIMAGE',
    salesPreimage,
  );
  const lInstall = exactMarker(
    schema[8],
    'A02_L_NATIVE_INSTALL_PROOF',
    salesInstall,
  );
  const value = marker(schema[9], 'A02_L_NATIVE_DOMAIN_PROOF');
  const { catalogDigest, ...sales } = value;
  assert(
    typeof catalogDigest === 'string' &&
      catalogDigest.length === 64 &&
      /^[a-f0-9]{64}$/.test(catalogDigest),
  );
  assert.deepEqual(sales, salesProof);
  const mPreimage = exactMarker(
    schema[10],
    'A03_CATALOG_PREIMAGE',
    marginPreimage,
  );
  const mInstall = exactMarker(
    schema[11],
    'A03_NATIVE_INSTALL_PROOF',
    marginInstall,
  );
  const m = exactMarker(schema[12], 'A03_NATIVE_DOMAIN_PROOF', marginProof);
  const qPreimage = exactMarker(
    schema[13],
    'A04_CATALOG_PREIMAGE',
    quotePreimage,
  );
  const qInstall = exactMarker(
    schema[14],
    'A04_NATIVE_INSTALL_PROOF',
    quoteInstall,
  );
  assert.deepEqual(strictObject(schema[15]), installDone);
  const direct = verifyHistoryMode(
    directLog,
    'DIRECT_SCHEMA_PROOF',
    testedSha,
    tree,
    'A04_DIRECT_SCHEMA_RECEIPT',
    directProof,
    directModeDone,
    1,
  );
  const h = verifyHistoryMode(
    httpLog,
    'HTTP_RUNTIME',
    testedSha,
    tree,
    'A04_RUNTIME_RECEIPT',
    runtimeProof,
    httpDone,
    6,
  );
  return {
    profile: 'A04_PRIVATE_QUOTE_SYNTHETIC_NATIVE_ONLY',
    scope: 'PRIVATE_QUOTE_ONLY_NOT_FULL_M5_NOT_READINESS_NOT_PUBLICATION',
    testedSha,
    tree,
    predecessorA01: { ...a01 },
    predecessorAPreimage: { ...pPreimage },
    predecessorP: { ...p },
    compositionPreimage: { ...cPreimage },
    compositionInstall: { ...cInstall },
    predecessorC: { ...c },
    salesPreimage: { ...lPreimage },
    salesInstall: { ...lInstall },
    predecessorL: { ...sales, catalogDigestValidated: true },
    marginPreimage: { ...mPreimage },
    marginInstall: { ...mInstall },
    predecessorM: { ...m },
    quotePreimage: { ...qPreimage },
    quoteInstall: {
      ...qInstall,
      application: 'NOT_MOUNTED',
      redis: 'NOT_USED',
    },
    direct: { cases: 1, ...direct },
    http: {
      cases: h.cases.length,
      requests: h.http,
      negative: h.negativeHttp,
      sqlDenials: h.sqlDenials,
      nativeRaceWitnesses: h.raceWitnesses,
      lateFailureWitnesses: h.qLateFailureWitnesses,
      quoteExpiryWitnesses: h.qExpiryWitnesses,
      authorizationChangeWitnesses: h.qAuthorizationChangeWitnesses,
      earlierSourceExpiryWitnesses: h.qEarlierSourceExpiryWitnesses,
      controlledAuthorityMode: h.controlledAuthorityMode,
      earlierSourceMode: h.earlierSourceMode,
    },
    directAndHttpEach: {
      genuineA01History: true,
      genuineA02PHistory: true,
      genuineA02CHistory: true,
      genuineA02LHistory: true,
      genuineA03History: true,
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
      oldA01WriterDeniedAfter07: true,
      oldA02PWriterDeniedAfter07: true,
      oldA02CWriterDeniedAfter07: true,
      oldA02LWriterDeniedAfter07: true,
      oldA03WriterDeniedAfter07: true,
      marginRestrictedChild: true,
      quoteRestrictedChild: true,
    },
    cleanup: {
      installPostgres: true,
      directPostgres: true,
      directRedis: true,
      httpPostgres: true,
      httpRedis: true,
    },
    DOCKER_RESOURCES: 'NOT_USED',
    productionAuthority: 'NONE',
  };
}
function readBounded(path) {
  assert(typeof path === 'string' && path.length > 0);
  // No symlink follow, no FIFO/device and bounded read even if an unexpected
  // concurrent writer extends its own log after the size check.
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = fstatSync(fd);
    assert(
      st.isFile() && st.size <= MAX_LOG_BYTES,
      'Unsafe or oversized proof log',
    );
    const data = Buffer.alloc(MAX_LOG_BYTES + 1);
    let at = 0,
      n;
    while (
      at < data.length &&
      (n = readSync(fd, data, at, data.length - at, null)) > 0
    )
      at += n;
    assert(at <= MAX_LOG_BYTES, 'Oversized proof log');
    return new TextDecoder('utf-8', { fatal: true }).decode(
      data.subarray(0, at),
    );
  } finally {
    closeSync(fd);
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    assert.equal(process.argv.length, 7);
    const [installPath, directPath, httpPath, sha, tree] =
      process.argv.slice(2);
    const result = verifyM5A04Receipt(
      readBounded(installPath),
      readBounded(directPath),
      readBounded(httpPath),
      sha,
      tree,
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Exact isolated A04 private quote acceptance\n\n```json\n' +
          JSON.stringify(result, null, 2) +
          '\n```\n',
      );
    console.log('A04_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(result));
  } catch {
    // Do not leak private paths, malformed data, assertions or diagnostics.
    console.error(
      'A04 native receipt verification failed; private diagnostics not published',
    );
    process.exitCode = 1;
  }
}
