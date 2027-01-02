import assert from 'node:assert/strict';
import { readFileSync, appendFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_LOG_BYTES = 1024 * 1024;
const cases = Object.freeze([
  'legacy_history_replay',
  'exact_adopted_composition',
  'explicit_unknown_composition_and_coverage',
  'rbac_and_closed_slots',
  'occ_replay_stale_pointer',
  'restart_immutable_history',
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
const schemaDone = Object.freeze({
  profile: 'a02-c-v1',
  completed: true,
  phase: 'composition-native-proof',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
});
const runtimeProof = Object.freeze({
  scope: 'OWNED_SYNTHETIC_COMPOSITION_ONLY',
  http: 148,
  negativeHttp: 18,
  sqlDenials: 0,
  raceWitnesses: 2,
  cLateFailureWitnesses: 2,
  cPlanExpiryWitnesses: 1,
  cases,
});
const httpDone = Object.freeze({
  profile: 'A02_COMPOSITION_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P',
  completed: true,
  phase: 'a02-c-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const historyA01 = 'A01_PREDECESSOR_HISTORY_WITNESS';
const historyP = 'A02_P_PREDECESSOR_HISTORY_WITNESS';
const a01Denied = 'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED';
const pDenied = 'A01_CHILD_DIAGNOSTIC Error: A02_OWNED_TARGET_UNVERIFIED';
const readyC = 'A02_C_CHILD_READY_RESTRICTED';
const ansiColor = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');
function rows(log) {
  assert(
    typeof log === 'string' && Buffer.byteLength(log, 'utf8') <= MAX_LOG_BYTES,
    'A02-C proof log exceeds bound',
  );
  const lines = log
    .replace(ansiColor, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert(
    !lines.some((line) =>
      /\b[1-9]\d*\s+(?:skipped|failed|cancelled|todo)\b|\b(?:skipped|failed|cancelled|todo)\s+[1-9]\d*\b/i.test(
        line,
      ),
    ),
    'A02-C proof contains failed or skipped work',
  );
  return lines;
}
function strictObject(raw) {
  // Native markers use JSON.stringify. Round-trip equality rejects duplicate
  // property keys, noncanonical JSON and alternate payloads.
  const parsed = JSON.parse(raw);
  assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  assert.equal(
    JSON.stringify(parsed),
    raw,
    'Noncanonical or duplicated A02-C JSON receipt',
  );
  return parsed;
}
function one(lines, label) {
  const hits = lines.flatMap((line, index) =>
    line.startsWith(label) ? [{ line, index }] : [],
  );
  assert.equal(
    hits.length,
    1,
    'Missing or duplicated A02-C proof marker: ' + label,
  );
  const hit = hits[0];
  assert(
    hit.line.startsWith(label + ' '),
    'Malformed A02-C proof marker: ' + label,
  );
  return {
    index: hit.index,
    value: strictObject(hit.line.slice(label.length + 1)),
  };
}
function exactText(lines, label, expected = label) {
  const hits = lines.flatMap((line, index) =>
    line.startsWith(label) ? [{ line, index }] : [],
  );
  assert.equal(
    hits.length,
    1,
    'Missing or duplicated A02-C text marker: ' + label,
  );
  assert.equal(
    hits[0].line,
    expected,
    'Unexpected A02-C text marker: ' + label,
  );
  return hits[0].index;
}
function exactSummary(lines, regex) {
  const hits = lines.flatMap((line, index) =>
    regex.test(line) ? [index] : [],
  );
  assert.equal(hits.length, 1, 'Missing or duplicated native test summary');
  return hits[0];
}
function completion(lines, expected) {
  // Count every standalone JSON-looking object, including reordered or
  // unexpected profile records. The owned runners emit exactly one at end.
  const hits = lines.flatMap((line, index) =>
    line.startsWith('{') ? [{ line, index }] : [],
  );
  assert.equal(hits.length, 1, 'Missing or duplicated A02-C cleanup record');
  assert.deepEqual(strictObject(hits[0].line), expected);
  return hits[0].index;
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
  const begin = one(lines, 'A02_C_NATIVE_IDENTITY_BEGIN');
  const end = one(lines, 'A02_C_NATIVE_IDENTITY_END');
  const expected = { mode, testedSha, tree };
  assert.deepEqual(begin.value, expected);
  assert.deepEqual(end.value, expected);
  assert.equal(begin.index, 0, 'Native proof identity must precede all work');
  assert.equal(
    end.index,
    lines.length - 1,
    'Native proof identity must follow cleanup',
  );
  return { begin: begin.index, end: end.index };
}
function increasing(...indexes) {
  assert(
    indexes.every((i, n) => n === 0 || indexes[n - 1] < i),
    'A02-C proof markers out of order',
  );
}
function exactTextSeries(lines, label, expected) {
  const hits = lines.flatMap((line, index) =>
    line.startsWith(label) ? [{ line, index }] : [],
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    expected,
    'Unexpected native old-profile diagnostic sequence',
  );
  return hits.map((hit) => hit.index);
}
export function verifyM5A02CReceipt(schemaLog, httpLog, testedSha, tree) {
  validateIdentity(testedSha);
  validateIdentity(tree);
  const schema = rows(schemaLog),
    http = rows(httpLog);
  const si = identity(schema, 'SCHEMA_PROOF', testedSha, tree),
    hi = identity(http, 'HTTP_RUNTIME', testedSha, tree);
  const fail =
    /^(?:A02_C_NATIVE_FAILED|A02_PROCUREMENT_NATIVE_FAILED|A02-C native acceptance did not complete|A02 native acceptance did not complete|A01 native acceptance did not complete)/;
  assert(
    !schema.some(
      (line) =>
        fail.test(line) ||
        /^(?:A02_C_RUNTIME_RECEIPT|A02_RUNTIME_RECEIPT|A01_RUNTIME_RECEIPT|A01_PREDECESSOR_HISTORY_WITNESS|A02_P_PREDECESSOR_HISTORY_WITNESS|A01_CHILD_DIAGNOSTIC|A02_CHILD_DIAGNOSTIC|A02_C_CHILD_DIAGNOSTIC|A02_C_CHILD_READY_RESTRICTED|A02_CHILD_READY_RESTRICTED|A01_CHILD_READY_RESTRICTED)/.test(
          line,
        ),
    ),
  );
  assert(
    !http.some(
      (line) =>
        fail.test(line) ||
        /^(?:A01_PREDECESSOR_PROOF|A01_A02_CATALOG_PREIMAGE|A02_PROCUREMENT_NATIVE_PROOF|A02_C_CATALOG_PREIMAGE|A02_C_NATIVE_INSTALL_PROOF|A02_C_NATIVE_DOMAIN_PROOF|A02_RUNTIME_RECEIPT|A01_RUNTIME_RECEIPT|A02_CHILD_DIAGNOSTIC|A02_C_CHILD_DIAGNOSTIC|A02_CHILD_READY_RESTRICTED|A01_CHILD_READY_RESTRICTED)/.test(
          line,
        ),
    ),
  );
  const a01 = one(schema, 'A01_PREDECESSOR_PROOF');
  assert.deepEqual(a01.value, predecessorProof);
  const pPreimage = one(schema, 'A01_A02_CATALOG_PREIMAGE');
  assert.deepEqual(pPreimage.value, preimageProof);
  const p = one(schema, 'A02_PROCUREMENT_NATIVE_PROOF');
  assert.deepEqual(p.value, nativeProof);
  const cPreimage = one(schema, 'A02_C_CATALOG_PREIMAGE');
  assert.deepEqual(cPreimage.value, compositionPreimage);
  const install = one(schema, 'A02_C_NATIVE_INSTALL_PROOF');
  assert.deepEqual(install.value, compositionInstall);
  const c = one(schema, 'A02_C_NATIVE_DOMAIN_PROOF');
  assert.deepEqual(c.value, compositionProof);
  const schemaCleanup = completion(schema, schemaDone);
  increasing(
    si.begin,
    a01.index,
    pPreimage.index,
    p.index,
    cPreimage.index,
    install.index,
    c.index,
    schemaCleanup,
    si.end,
  );
  // Exactly the genuine A01 history, denied old A01 after 03, genuine P
  // history, denied P and A01 after 04, then the restricted C process.
  // The three intentional diagnostics are not arbitrary child failures.
  const a01History = exactText(http, historyA01);
  const pHistory = exactText(http, historyP);
  const denials = exactTextSeries(http, 'A01_CHILD_DIAGNOSTIC', [
    a01Denied,
    pDenied,
    a01Denied,
  ]);
  const cReady = exactText(http, readyC);
  const r = one(http, 'A02_C_RUNTIME_RECEIPT');
  const h = r.value;
  assert.deepEqual(h, runtimeProof);
  const files = exactSummary(http, /^Test Files\s+1 passed \(1\)$/);
  const tests = exactSummary(http, /^Tests\s+6 passed \(6\)$/);
  assert.equal(http.filter((line) => /^Test Files\s/.test(line)).length, 1);
  assert.equal(http.filter((line) => /^Tests\s/.test(line)).length, 1);
  const runtimeCleanup = completion(http, httpDone);
  increasing(
    hi.begin,
    a01History,
    denials[0],
    pHistory,
    denials[1],
    denials[2],
    cReady,
    r.index,
    files,
    tests,
    runtimeCleanup,
    hi.end,
  );
  return {
    profile: 'A02_C_SYNTHETIC_NATIVE_ONLY',
    scope: 'COST_AND_SELLABLE_COVERAGE_ONLY_NOT_FULL_A02',
    testedSha,
    tree,
    predecessorA01: { ...a01.value },
    predecessorAPreimage: { ...pPreimage.value },
    predecessorP: { ...p.value },
    compositionPreimage: { ...cPreimage.value },
    compositionInstall: { ...install.value },
    schema: { ...c.value },
    http: {
      cases: h.cases.length,
      requests: h.http,
      negative: h.negativeHttp,
      sqlDenials: h.sqlDenials,
      nativeRaceWitnesses: h.raceWitnesses,
      lateFailureWitnesses: h.cLateFailureWitnesses,
      planExpiryWitnesses: h.cPlanExpiryWitnesses,
      genuineA01History: true,
      genuineA02PHistory: true,
      oldA01WriterDeniedAfter03: true,
      oldA01WriterDeniedAfter04: true,
      oldA02PWriterDeniedAfter04: true,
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
  const st = lstatSync(path);
  assert(
    st.isFile() && !st.isSymbolicLink() && st.size <= MAX_LOG_BYTES,
    'Unsafe or oversized proof log',
  );
  return readFileSync(path, 'utf8');
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    assert.equal(
      process.argv.length,
      6,
      'Expected two exact native proof logs and git SHA/tree',
    );
    const [schemaPath, httpPath, sha, tree] = process.argv.slice(2);
    const result = verifyM5A02CReceipt(
      readBounded(schemaPath),
      readBounded(httpPath),
      sha,
      tree,
    );
    console.log('A02_C_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(result));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Exact isolated A02-C cost and sellable coverage acceptance\n\n```json\n' +
          JSON.stringify(result, null, 2) +
          '\n```\n',
      );
  } catch {
    // Never echo assertion actual/expected objects, parse fragments, file paths
    // or raw diagnostics from private native logs in a public CI failure.
    console.error(
      'A02-C native receipt verification failed; private diagnostics not published',
    );
    process.exitCode = 1;
  }
}
