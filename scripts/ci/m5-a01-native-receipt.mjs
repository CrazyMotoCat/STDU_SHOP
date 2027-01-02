import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const cases = [
  'COOKIE_CSRF_SCOPE_STRICT_CREATE_TWO_UNKNOWN_PRIVATE_READ',
  'MULTI_OCCURRENCE_EXPLICIT_REBIND_NEW_CHOICE_ORIGINAL_IMMUTABLE_REASSIGN',
  'CLOSED_SUCCESSOR_NEGATIVES_STALE_AND_EXPLICIT_UNKNOWN',
  'NATIVE_OCC_AND_CANONICAL_IDEMPOTENCY_REPLAY_REAUTH',
  'POST_GUARD_REAL_REVOKE_REASSIGN_AND_SOURCE_EXPIRY_AFTER_LOCK',
  'ATOMIC_LATE_FAILURE_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
];
const profile = 'A01_SYNTHETIC_NATIVE_ONLY';
const ansiColor = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');
const lines = (log) => log.replace(ansiColor, '').split(/\r?\n/);
function one(rows, prefix) {
  const found = rows.filter((line) => line.startsWith(prefix));
  assert.equal(found.length, 1, 'missing or duplicated A01 proof');
  return JSON.parse(found[0].slice(prefix.length));
}
function verifyCompletion(rows, mode, phase) {
  const found = rows.filter((line) =>
    line.startsWith('{"profile":"A01_SYNTHETIC_NATIVE_ONLY",'),
  );
  assert.equal(found.length, 1, 'missing or duplicated native cleanup proof');
  const result = JSON.parse(found[0]);
  assert.deepEqual(result, {
    profile,
    mode,
    completed: true,
    phase,
    cleanup: { postgres: true, redis: true },
    cleanupFailures: [],
    DOCKER_RESOURCES: 'NOT_USED',
  });
}
function integerAtLeast(value, min) {
  assert(Number.isSafeInteger(value) && value >= min);
}
export function verifyM5A01Receipt(schemaLog, httpLog, testedSha, tree) {
  assert.match(testedSha, /^[a-f0-9]{40}$/);
  assert.match(tree, /^[a-f0-9]{40}$/);
  const schemaLines = lines(schemaLog);
  const httpLines = lines(httpLog);
  verifyCompletion(schemaLines, 'SCHEMA_PROOF', 'a01-native-schema-proof');
  verifyCompletion(httpLines, 'HTTP_RUNTIME', 'real-runtime');
  const schema = one(schemaLines, 'A01_SCHEMA_PROOF ');
  integerAtLeast(schema.predecessorRolePermissionCodes, 58);
  integerAtLeast(schema.predecessorAuditRowCases, 7);
  integerAtLeast(schema.predecessorChecks, 18);
  assert.deepEqual(schema, {
    predecessorRolePermissionCodes: schema.predecessorRolePermissionCodes,
    predecessorPermissionProbeValues: schema.predecessorRolePermissionCodes * 4,
    predecessorAuditRowCases: schema.predecessorAuditRowCases,
    predecessorChecks: schema.predecessorChecks,
    nativeDrafts: 3,
    nativeReceipts: 2,
    nativeBindings: 6,
    exactSuccessAudit: 3,
    wrongTargetAndNoDdl: true,
    immutableAndRollback: true,
  });
  const http = one(httpLines, 'A01_RUNTIME_RECEIPT ');
  integerAtLeast(http.http, 215);
  integerAtLeast(http.negativeHttp, 60);
  integerAtLeast(http.sqlDenials, 7);
  integerAtLeast(http.raceWitnesses, 5);
  assert(http.negativeHttp <= http.http);
  assert.deepEqual(http, {
    scope: 'OWNED_SYNTHETIC_ONLY',
    http: http.http,
    negativeHttp: http.negativeHttp,
    sqlDenials: http.sqlDenials,
    raceWitnesses: http.raceWitnesses,
    cases,
  });
  assert(
    httpLines.some((line) => line.trim() === 'A01_CHILD_READY_RESTRICTED'),
  );
  assert.equal(
    httpLines.filter((line) => /^\s*Tests\s+6 passed \(6\)\s*$/.test(line))
      .length,
    1,
  );
  assert(
    !httpLines.some((line) =>
      /\b[1-9]\d* skipped\b|\b[1-9]\d* failed\b/.test(line),
    ),
  );
  return {
    profile,
    testedSha,
    tree,
    schema: {
      predecessorRolePermissionCodes: schema.predecessorRolePermissionCodes,
      predecessorPermissionProbeValues: schema.predecessorPermissionProbeValues,
      predecessorAuditRowCases: schema.predecessorAuditRowCases,
      predecessorChecks: schema.predecessorChecks,
      nativeDrafts: schema.nativeDrafts,
      nativeReceipts: schema.nativeReceipts,
      nativeBindings: schema.nativeBindings,
      exactSuccessAudit: schema.exactSuccessAudit,
    },
    http: {
      cases: http.cases.length,
      requests: http.http,
      negative: http.negativeHttp,
      sqlDenials: http.sqlDenials,
      nativeRaceWitnesses: http.raceWitnesses,
    },
    cleanup: { postgres: true, redis: true },
    DOCKER_RESOURCES: 'NOT_USED',
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [schemaPath, httpPath, sha, tree] = process.argv.slice(2);
  const result = verifyM5A01Receipt(
    readFileSync(schemaPath, 'utf8'),
    readFileSync(httpPath, 'utf8'),
    sha,
    tree,
  );
  console.log('A01_NATIVE_RECEIPT_VERIFIED ' + JSON.stringify(result));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      '### Exact isolated A01 acceptance\n\n```json\n' +
        JSON.stringify(result, null, 2) +
        '\n```\n',
    );
}
