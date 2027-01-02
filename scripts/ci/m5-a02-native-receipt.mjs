import assert from 'node:assert/strict';
import { readFileSync, appendFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_LOG_BYTES = 1024 * 1024;
const cases = [
  'GENUINE_A01_UPGRADE_LEGACY_REPLAY_EXPLICIT_NEW_POLICY_HISTORY',
  'EXACT_FRACTION_PARTIAL_POINTER_GENERATION_HISTORY_PRIVATE_PROJECTIONS',
  'AUTH_CSRF_CLOSED_DTO_SEALED_EVIDENCE_AND_STALE_SOURCE_DENIAL',
  'NATIVE_CALC_OCC_EXACT_IDEMPOTENCY_STALE_AND_FRESH_REPLAY_AUTH',
  'REAL_POST_GUARD_REVOKE_REASSIGN_NATIVE_FENCES_SOURCE_AND_FX_EXPIRY',
  'LATE_LINE_SCOPE_COMMAND_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
];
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
const schemaDone = Object.freeze({
  profile: 'a02-v1',
  completed: true,
  phase: 'procurement-profile',
  cleanup: { postgres: true },
  redis: 'NOT_USED',
  docker: 'NOT_USED',
  application: 'NOT_MOUNTED',
});
const httpDone = Object.freeze({
  profile: 'A02_PROCUREMENT_SYNTHETIC_NATIVE_ONLY',
  mode: 'HTTP_RUNTIME_UPGRADE_FROM_A01',
  completed: true,
  phase: 'a02-real-runtime',
  cleanup: { postgres: true, redis: true },
  cleanupFailures: [],
  DOCKER_RESOURCES: 'NOT_USED',
});
const ansiColor = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');
function rows(log) {
  assert(
    typeof log === 'string' && Buffer.byteLength(log, 'utf8') <= MAX_LOG_BYTES,
    'A02-P proof log exceeds bound',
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
    'A02-P proof contains failed or skipped work',
  );
  return lines;
}
function strictObject(raw) {
  // Every native marker is emitted with JSON.stringify: round-trip equality
  // rejects duplicate property keys, noncanonical JSON and alternate payloads.
  const parsed = JSON.parse(raw);
  assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  assert.equal(
    JSON.stringify(parsed),
    raw,
    'Noncanonical or duplicated A02-P JSON receipt',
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
    'Missing or duplicated A02-P proof marker: ' + label,
  );
  const hit = hits[0];
  assert(
    hit.line.startsWith(label + ' '),
    'Malformed A02-P proof marker: ' + label,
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
    'Missing or duplicated A02-P text marker: ' + label,
  );
  assert.equal(
    hits[0].line,
    expected,
    'Unexpected A02-P text marker: ' + label,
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
  // The documented runners emit exactly one standalone JSON object at end.
  // Counting all JSON-looking object lines catches reordered/extra profiles.
  const hits = lines.flatMap((line, index) =>
    line.startsWith('{') ? [{ line, index }] : [],
  );
  assert.equal(hits.length, 1, 'Missing or duplicated A02-P cleanup record');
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
  const begin = one(lines, 'A02_NATIVE_IDENTITY_BEGIN');
  const end = one(lines, 'A02_NATIVE_IDENTITY_END');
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
    'A02-P proof markers out of order',
  );
}
function integerAtLeast(value, min) {
  assert(Number.isSafeInteger(value) && value >= min);
}
export function verifyM5A02Receipt(schemaLog, httpLog, testedSha, tree) {
  validateIdentity(testedSha);
  validateIdentity(tree);
  const schema = rows(schemaLog),
    http = rows(httpLog);
  const sIdentity = identity(schema, 'SCHEMA_PROOF', testedSha, tree),
    hIdentity = identity(http, 'HTTP_RUNTIME', testedSha, tree);
  // Distinct fresh native modes: no other stage markers or hidden failure.
  assert(
    !schema.some((line) =>
      /^(?:A02_RUNTIME_RECEIPT|A02_CHILD_READY_RESTRICTED|A01_PREDECESSOR_HISTORY_WITNESS|A02_PROCUREMENT_NATIVE_FAILED|A02 native acceptance did not complete)/.test(
        line,
      ),
    ),
  );
  assert(
    !http.some((line) =>
      /^(?:A01_PREDECESSOR_PROOF|A01_A02_CATALOG_PREIMAGE|A02_PROCUREMENT_NATIVE_PROOF|A02_PROCUREMENT_NATIVE_FAILED|A02 native acceptance did not complete|A02_CHILD_DIAGNOSTIC)/.test(
        line,
      ),
    ),
  );
  const predecessor = one(schema, 'A01_PREDECESSOR_PROOF');
  assert.deepEqual(predecessor.value, predecessorProof);
  const preimage = one(schema, 'A01_A02_CATALOG_PREIMAGE');
  assert.deepEqual(preimage.value, preimageProof);
  const direct = one(schema, 'A02_PROCUREMENT_NATIVE_PROOF');
  assert.deepEqual(direct.value, nativeProof);
  const directCleanup = completion(schema, schemaDone);
  increasing(
    sIdentity.begin,
    predecessor.index,
    preimage.index,
    direct.index,
    directCleanup,
    sIdentity.end,
  );
  // A genuine old app is created, closed and rejected on the upgraded profile;
  // this one intentional diagnostic is not an allowed arbitrary child failure.
  const oldHistory = exactText(http, 'A01_PREDECESSOR_HISTORY_WITNESS');
  const oldDenied = exactText(
    http,
    'A01_CHILD_DIAGNOSTIC',
    'A01_CHILD_DIAGNOSTIC Error: A01_OWNED_TARGET_UNVERIFIED',
  );
  const ready = exactText(http, 'A02_CHILD_READY_RESTRICTED');
  const runtime = one(http, 'A02_RUNTIME_RECEIPT');
  const h = runtime.value;
  integerAtLeast(h.http, 256);
  integerAtLeast(h.negativeHttp, 55);
  integerAtLeast(h.sqlDenials, 16);
  integerAtLeast(h.raceWitnesses, 6);
  assert(h.negativeHttp <= h.http);
  assert.deepEqual(h, {
    scope: 'OWNED_SYNTHETIC_PROCUREMENT_ONLY',
    http: h.http,
    negativeHttp: h.negativeHttp,
    sqlDenials: h.sqlDenials,
    raceWitnesses: h.raceWitnesses,
    cases,
  });
  const fileSummary = exactSummary(http, /^Test Files\s+1 passed \(1\)$/);
  const testSummary = exactSummary(http, /^Tests\s+6 passed \(6\)$/);
  // Reject a second/conflicting total rather than only finding one good line.
  assert.equal(http.filter((line) => /^Test Files\s/.test(line)).length, 1);
  assert.equal(http.filter((line) => /^Tests\s/.test(line)).length, 1);
  const runtimeCleanup = completion(http, httpDone);
  increasing(
    hIdentity.begin,
    oldHistory,
    oldDenied,
    ready,
    runtime.index,
    fileSummary,
    testSummary,
    runtimeCleanup,
    hIdentity.end,
  );
  return {
    profile: 'A02_P_SYNTHETIC_NATIVE_ONLY',
    scope: 'PROCUREMENT_ONLY_NOT_FULL_A02',
    testedSha,
    tree,
    predecessor: { ...predecessor.value },
    preimage: { ...preimage.value },
    schema: { ...direct.value },
    http: {
      cases: h.cases.length,
      requests: h.http,
      negative: h.negativeHttp,
      sqlDenials: h.sqlDenials,
      nativeRaceWitnesses: h.raceWitnesses,
      genuineA01History: true,
      oldA01WriterDenied: true,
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
    const result = verifyM5A02Receipt(
      readBounded(schemaPath),
      readBounded(httpPath),
      sha,
      tree,
    );
    console.log('A02_P_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(result));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Exact isolated A02-P procurement acceptance\n\n```json\n' +
          JSON.stringify(result, null, 2) +
          '\n```\n',
      );
  } catch {
    // Never echo assertion actual/expected objects, parse fragments, file paths
    // or raw diagnostics from private native logs in a public CI failure.
    console.error(
      'A02-P native receipt verification failed; private diagnostics not published',
    );
    process.exitCode = 1;
  }
}
