import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { denials } from './rehearse.mjs';
const [log, commit, tree] = process.argv.slice(2);
assert.deepEqual(process.argv.slice(2), [log, commit, tree]);
const x = JSON.parse(readFileSync(log, 'utf8').trim());
assert.match(commit, /^[a-f0-9]{40}$/);
assert.match(tree, /^[a-f0-9]{40}$/);
assert.equal(x.profile, 'RC09_SYNTHETIC_1');
assert.equal(x.commit, commit);
assert.equal(x.tree, tree);
assert.deepEqual(x.denials, denials);
assert.equal(new Set(x.denials).size, 20);
assert.equal(x.applicationOriginals, 2);
assert.equal(x.revisionLinks, 2);
assert(x.schemaEntries > 100);
assert.equal(x.independentlyReplayedSchema, true);
assert.equal(typeof x.nativeDeparseTextChanged, 'boolean');
assert.equal(x.schemaMutationRefused, true);
assert.equal(x.aclMutationRefused, true);
assert(
  x.migrations >= 15 &&
    x.tables >= 40 &&
    x.foreignKeys >= 100 &&
    Number.isSafeInteger(x.syntheticRestoreMs) &&
    x.syntheticRestoreMs > 0,
);
assert.equal(x.postAuthRestoreAttempts, 2);
assert.equal(x.successfulRestores, 1);
assert.equal(x.failedTargetDiscarded, true);
assert.equal(x.distinctPostgresSystems, true);
assert.equal(x.separateLocalStore, true);
assert.equal(x.realOffsite, false);
assert.equal(x.production, false);
assert.equal(x.cleanup, 'CONFIRMED');
console.log('RC09_SYNTHETIC_RESTORE_CONFIRMED');
