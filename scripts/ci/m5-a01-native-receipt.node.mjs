import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyM5A01Receipt } from './m5-a01-native-receipt.mjs';

// Invented parser controls only, not a hosted run or actual acceptance proof.
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const schema = {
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
const http = {
  scope: 'OWNED_SYNTHETIC_ONLY',
  http: 215,
  negativeHttp: 60,
  sqlDenials: 7,
  raceWitnesses: 5,
  cases: [
    'COOKIE_CSRF_SCOPE_STRICT_CREATE_TWO_UNKNOWN_PRIVATE_READ',
    'MULTI_OCCURRENCE_EXPLICIT_REBIND_NEW_CHOICE_ORIGINAL_IMMUTABLE_REASSIGN',
    'CLOSED_SUCCESSOR_NEGATIVES_STALE_AND_EXPLICIT_UNKNOWN',
    'NATIVE_OCC_AND_CANONICAL_IDEMPOTENCY_REPLAY_REAUTH',
    'POST_GUARD_REAL_REVOKE_REASSIGN_AND_SOURCE_EXPIRY_AFTER_LOCK',
    'ATOMIC_LATE_FAILURE_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
  ],
};
const done = (mode, phase, extra = {}) =>
  JSON.stringify({
    profile: 'A01_SYNTHETIC_NATIVE_ONLY',
    mode,
    completed: true,
    phase,
    cleanup: { postgres: true, redis: true },
    cleanupFailures: [],
    DOCKER_RESOURCES: 'NOT_USED',
    ...extra,
  });
const slog = (
  value = schema,
  completion = done('SCHEMA_PROOF', 'a01-native-schema-proof'),
) => 'A01_SCHEMA_PROOF ' + JSON.stringify(value) + '\n' + completion + '\n';
const hlog = (
  value = http,
  completion = done('HTTP_RUNTIME', 'real-runtime'),
) =>
  'A01_CHILD_READY_RESTRICTED\nA01_RUNTIME_RECEIPT ' +
  JSON.stringify(value) +
  '\n     Tests  6 passed (6)\n' +
  completion +
  '\n';
test('exact A01 receipt includes only sanitized counts and git identity', () => {
  const result = verifyM5A01Receipt(slog(), hlog(), sha, tree);
  assert.equal(result.testedSha, sha);
  assert.equal(result.tree, tree);
  assert.deepEqual(result.http, {
    cases: 6,
    requests: 215,
    negative: 60,
    sqlDenials: 7,
    nativeRaceWitnesses: 5,
  });
  assert.deepEqual(result.cleanup, { postgres: true, redis: true });
});
test('rejects missing, duplicate, failed or mismatched runtime proofs', () => {
  const bad = [
    [slog(), hlog().replace('A01_CHILD_READY_RESTRICTED\n', '')],
    [slog(), hlog().replace('6 passed (6)', '5 passed (6)')],
    [slog(), hlog() + '1 skipped\n'],
    [slog(), hlog() + '1 failed\n'],
    [slog(), hlog({ ...http, cases: [...http.cases.slice(0, 5), 'INVENTED'] })],
    [slog(), hlog({ ...http, raceWitnesses: 4 })],
    [slog(), hlog({ ...http, rawSecret: 'forbidden' })],
    [
      slog(),
      hlog(
        http,
        done('HTTP_RUNTIME', 'real-runtime', {
          cleanup: { postgres: true, redis: false },
        }),
      ),
    ],
    [slog(), hlog() + done('HTTP_RUNTIME', 'real-runtime') + '\n'],
    [slog(), hlog(http, done('HTTP_RUNTIME', 'wrong-phase'))],
    [
      slog(),
      hlog(http, done('HTTP_RUNTIME', 'real-runtime', { completed: false })),
    ],
  ];
  for (const [s, h] of bad)
    assert.throws(() => verifyM5A01Receipt(s, h, sha, tree));
});
test('rejects missing predecessor parity, incomplete atomicity and invalid commit identity', () => {
  for (const bad of [
    { ...schema, predecessorPermissionProbeValues: 231 },
    { ...schema, nativeBindings: 5 },
    { ...schema, wrongTargetAndNoDdl: false },
    { ...schema, immutableAndRollback: false },
    { ...schema, leak: 'private' },
  ])
    assert.throws(() => verifyM5A01Receipt(slog(bad), hlog(), sha, tree));
  assert.throws(() => verifyM5A01Receipt(slog() + slog(), hlog(), sha, tree));
  assert.throws(() => verifyM5A01Receipt(slog(), hlog(), 'wrong', tree));
  assert.throws(() => verifyM5A01Receipt(slog(), hlog(), sha, 'wrong'));
});
