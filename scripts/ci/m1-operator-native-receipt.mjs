import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
const cases = [
  'wrong-cluster-role',
  'wrong-cluster-deploy',
  'wrong-db-same-cluster',
  'wrong-owner',
  'wrong-schema',
  'nonempty-unknown-lineage',
  'ownership-changed-in-transaction',
  'positive-role',
  'pinned-transport-switch-before-first-write',
  'positive-deploy-repeat',
  'interruption-during-final-quiescence',
  'missing-remote-cleanup-receipt',
  'checksum-drift',
  'role-on-migrated-db',
  'retained-both',
];
export function verifyOperatorReceipt(log, sha, tree) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(tree, /^[a-f0-9]{40}$/);
  const lines = log.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'M1_OPERATOR_NATIVE_PASS:' + sha + ':' + tree);
  const prefix = 'M1_OPERATOR_NATIVE_RECEIPT ';
  assert.ok(lines[0].startsWith(prefix));
  const result = JSON.parse(lines[0].slice(prefix.length));
  assert.match(
    result.run,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(result, {
    sha,
    tree,
    run: result.run,
    engine: 'PostgreSQL 18.6',
    sameNamesCredentials: true,
    distinctSystems: true,
    proof: 'NATIVE_DB_WITH_SUBSTITUTED_DOCKER_TRANSPORT_BOUNDARY',
    cases,
    cleanup: 'CONFIRMED',
    foreignData: 'UNTOUCHED',
  });
  return result;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = verifyOperatorReceipt(
    await readFile(process.argv[2], 'utf8'),
    process.argv[3],
    process.argv[4],
  );
  console.log('M1_OPERATOR_NATIVE_VERIFIED:' + result.sha + ':' + result.tree);
}
