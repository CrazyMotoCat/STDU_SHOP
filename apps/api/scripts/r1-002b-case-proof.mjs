import { createHash } from 'node:crypto';

// Exact inventory, not merely a total: replacing one required scenario with
// another passing test must fail the acceptance gate.
export const r1002bCases = [
  'reconnects the shared Redis client without consuming a replay sentinel (trial 1)',
  'reconnects the shared Redis client without consuming a replay sentinel (trial 2)',
  'reconnects the shared Redis client without consuming a replay sentinel (trial 3)',
  'T-15/T-16/T-17: R1-002 API remains compatible with additive catalog and supplier schemas and preserves migration fixtures',
  'T-16: runtime role defaults to REPEATABLE READ and can be explicitly constrained to READ COMMITTED',
  'T-01: every frozen staff-cookie operation rejects anonymous and invalid-cookie requests before side effects',
  'T-22: concurrent explicit bootstrap creates one usable full admin and records one conflict',
  'T-02: an active zero-permission employee is denied every permissioned operation but keeps credential self-service',
  'T-03: each of the 12 permission codes enables only its declared operation and mutations return acknowledgements',
  'T-04: ACTIVE role bundles form a sorted union and ARCHIVED roles grant no permission',
  'T-11: self edits, grant ceiling, role permission editing, and role assignment remain separate permissions',
  'T-28: stale versions fail before no-op handling, while true no-ops preserve audit and sessions',
  'T-31: unknown fields, malformed identifiers, cursors, bounds, and versions return stable validation errors without value echo',
  'T-02/T-03/T-04/T-13/T-14: real login is generic, cookies hold only raw token, DB stores SHA-256 and errors redact secrets',
  'T-05/T-11/T-28/T-31/T-32: create, assign, force password change, rotate session, enforce permission and CAS rules',
  'T-09/T-10: CSRF binding/origin/media checks and real Redis rate limits fail closed',
  'T-05/T-08: block revokes sessions, generic login errors match, and unblock never revives an old token',
  'T-06: logout, admin session revocation, and role removal invalidate previously issued tokens',
  'T-07: database session deadlines use strict boundaries, activity moves only idle time, and revoked rows stay revoked',
  'T-12/T-35/T-36: access-admin cannot remove the final full-admin permission or block the sole full-admin',
  'T-18/T-21/T-29/T-30: seller state, audit privacy, file version/link integrity, SQL constraints and append-only history hold',
  'T-23: recovery rejects unsafe state and preserves both invariants in the explicit last-admin branch',
  'T-24/T-40: success or denial audit failure returns 503 and rolls back business/session state',
  'T-19: file metadata default-deny applies permission before object lookup and hides foreign/private objects',
  'T-25: real browser uses the loopback credential cookie jar across web/API ports with exact-origin CORS',
  'T-25: real browser uses HTTPS host-only cookies through a same-origin proxy without CORS',
  'T-26/T-27: concurrent login respects the five-session cap and stale credential snapshots cannot create a session',
  'T-38: two full admins preserve redundancy while one may be blocked and later restored',
  'T-37: successive role edits evaluate one employee union across multiple roles without mixing employees',
  'T-39: observed PostgreSQL advisory-lock wait serializes two concurrent attempts to remove both full admins',
  'A02 general audit is a closed administrative projection before pagination, independent of domain grants',
  'A10 administrative audit uses native UTC microsecond and UUID keysets, including historic cursor anchors',
  'Role-audit 14-code compatibility: actual staged populated fourteen-to-fifteen Prisma migration preserves all prior state',
  'Role-audit 14-code compatibility: ordinary explicit synthetic role add/remove co-commits audit without broadening the grant ceiling',
];

export const r1002bCaseDigest =
  '633a56da6fbce750bde59b4b043d8e7827e62ffc8e43d2775f7240a4346e5cde';

export function verifyR1002bCases(report) {
  if (
    report?.success !== true ||
    report.numTotalTests !== r1002bCases.length ||
    report.numPassedTests !== r1002bCases.length ||
    report.numFailedTests !== 0 ||
    report.numPendingTests !== 0 ||
    report.numTodoTests !== 0 ||
    !Array.isArray(report.testResults) ||
    report.testResults.length !== 1
  )
    throw new Error(
      'Expected exactly one complete successful R1-002B result file.',
    );
  const result = report.testResults[0];
  const cases = result.assertionResults;
  if (
    result.status !== 'passed' ||
    !result.name
      ?.replaceAll('\\', '/')
      .endsWith('/apps/api/test/r1-002b.runtime.test.ts') ||
    !Array.isArray(cases) ||
    cases.length !== r1002bCases.length ||
    cases.some((c) => c.status !== 'passed' || typeof c.title !== 'string')
  )
    throw new Error('Incomplete or skipped R1-002B scenarios.');
  const actual = cases.map((c) => c.title).sort();
  const expected = [...r1002bCases].sort();
  if (
    new Set(actual).size !== actual.length ||
    actual.some((name, i) => name !== expected[i])
  )
    throw new Error('R1-002B scenario inventory does not match.');
  const digest = createHash('sha256')
    .update(actual.join('\n') + '\n')
    .digest('hex');
  if (digest !== r1002bCaseDigest)
    throw new Error('R1-002B scenario digest changed.');
  return `R1_002B_CASES_VERIFIED ${actual.length}/${expected.length} sha256=${digest}`;
}
