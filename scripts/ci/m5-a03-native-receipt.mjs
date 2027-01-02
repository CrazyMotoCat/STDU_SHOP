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
const schemaDone = Object.freeze({
  profile: 'a03-margin-v1',
  completed: true,
  phase: 'margin-native-proof',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
});
const runtimeProof = Object.freeze({
  scope: 'OWNED_SYNTHETIC_MARGIN_CONTROL_ONLY',
  http: 256,
  negativeHttp: 29,
  sqlDenials: 0,
  raceWitnesses: 2,
  mLateFailureWitnesses: 2,
  mSourceExpiryWitnesses: 1,
  cases,
});
const httpDone = Object.freeze({
  profile: 'A03_MARGIN_CONTROL_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L',
  completed: true,
  phase: 'a03-margin-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const historyA01 = 'A01_PREDECESSOR_HISTORY_WITNESS',
  historyP = 'A02_P_PREDECESSOR_HISTORY_WITNESS',
  historyC = 'A02_C_PREDECESSOR_HISTORY_WITNESS',
  historyL = 'A02_L_PREDECESSOR_HISTORY_WITNESS',
  a01Denied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED',
  pDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_OWNED_TARGET_UNVERIFIED',
  cDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_C_OWNED_TARGET_UNVERIFIED',
  lDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_L_OWNED_TARGET_UNVERIFIED',
  ready = 'A03_CHILD_READY_RESTRICTED';
const ansiColor = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

function rows(log) {
  assert(
    typeof log === 'string' && Buffer.byteLength(log, 'utf8') <= MAX_LOG_BYTES,
    'A03 proof log exceeds bound',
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
        /^(?:A03_NATIVE_FAILED|A03 native acceptance did not complete|A02_[CL]_NATIVE_FAILED|A02_PROCUREMENT_NATIVE_FAILED|A02[- ]?[CL]? native acceptance did not complete|A01 native acceptance did not complete|ERROR:|Error:|fatal:|FAIL\b|Unhandled)/i.test(
          line,
        ),
    ),
    'A03 proof contains failed or skipped work',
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
    'Noncanonical or duplicated A03 JSON receipt',
  );
  return value;
}
function marker(line, label) {
  assert(
    typeof line === 'string' && line.startsWith(label + ' '),
    'Missing/malformed A03 proof marker',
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
  exactMarker(lines[0], 'A03_NATIVE_IDENTITY_BEGIN', expected);
  exactMarker(lines.at(-1), 'A03_NATIVE_IDENTITY_END', expected);
}
export function verifyM5A03Receipt(schemaLog, httpLog, testedSha, tree) {
  validateIdentity(testedSha);
  validateIdentity(tree);
  const schema = rows(schemaLog),
    http = rows(httpLog);
  identity(schema, 'SCHEMA_PROOF', testedSha, tree);
  identity(http, 'HTTP_RUNTIME', testedSha, tree);
  // Direct runner emits exactly these twelve receipts and one cleanup record.
  // Any skipped, duplicate, reordered, wrong-mode or extraneous line denies.
  assert.equal(schema.length, 15, 'Unexpected native schema proof sequence');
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
  // Sealed fixture identifiers are freshly generated every owned run. The
  // catalog digest is therefore intentionally dynamic, unlike the PG catalog
  // preimage. Verify its canonical hash shape and exact remaining payload;
  // do not publish dynamic raw receipt facts in the hosted summary.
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
  assert.deepEqual(strictObject(schema[13]), schemaDone);
  // All marker/JSON records and test summaries are mandatory and ordered.
  const trace = http.filter((line) =>
    /^(?:A0[123]_|\{|Test Files\b|Tests\b)/.test(line),
  );
  assert.equal(trace.length, 21, 'Unexpected native HTTP proof sequence');
  identity(trace, 'HTTP_RUNTIME', testedSha, tree);
  assert.deepEqual(trace.slice(1, 16), [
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
    ready,
  ]);
  const h = exactMarker(trace[16], 'A03_RUNTIME_RECEIPT', runtimeProof);
  assert.match(trace[17], /^Test Files\s+1 passed \(1\)$/);
  assert.match(trace[18], /^Tests\s+6 passed \(6\)$/);
  assert.deepEqual(strictObject(trace[19]), httpDone);
  return {
    profile: 'A03_SYNTHETIC_NATIVE_ONLY',
    scope: 'MARGIN_CONTROL_ONLY_NOT_FULL_M5_NOT_READINESS',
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
    schema: { ...m },
    http: {
      cases: h.cases.length,
      requests: h.http,
      negative: h.negativeHttp,
      sqlDenials: h.sqlDenials,
      nativeRaceWitnesses: h.raceWitnesses,
      lateFailureWitnesses: h.mLateFailureWitnesses,
      commonSourceExpiryWitnesses: h.mSourceExpiryWitnesses,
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
    },
    cleanup: {
      directSchemaPostgres: true,
      httpPostgres: true,
      httpRedis: true,
    },
    DOCKER_RESOURCES: 'NOT_USED',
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
    assert.equal(process.argv.length, 6);
    const [schemaPath, httpPath, sha, tree] = process.argv.slice(2);
    const result = verifyM5A03Receipt(
      readBounded(schemaPath),
      readBounded(httpPath),
      sha,
      tree,
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Exact isolated A03 margin control acceptance\n\n```json\n' +
          JSON.stringify(result, null, 2) +
          '\n```\n',
      );
    console.log('A03_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(result));
  } catch {
    // Do not leak private paths, malformed data, assertions or diagnostics.
    console.error(
      'A03 native receipt verification failed; private diagnostics not published',
    );
    process.exitCode = 1;
  }
}
