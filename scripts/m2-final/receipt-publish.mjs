import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { linkSync, lstatSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

function sameFile(path, identity) {
  const actual = lstatSync(path, { bigint: true });
  assert.ok(
    actual.isFile() &&
      actual.dev === identity.dev &&
      actual.ino === identity.ino,
    'Receipt path ownership changed',
  );
}
function removeOwned(path, identity) {
  try {
    sameFile(path, identity);
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Asynchronous preparation uses a private, exclusively created staging file.
// Publication and its announcement are one synchronous commit step after the
// last interrupt check. linkSync has no-overwrite semantics; never delete an
// existing result on collision. Any error after our successful exclusive link
// can roll back only the same owned inode. Staging is not a positive receipt.
export async function publishReceipt(
  guard,
  target,
  body,
  announce,
  stageWrite = (file, value) => file.writeFile(value),
) {
  guard.check();
  const pending = join(
    dirname(target),
    '.' + basename(target) + '.pending-' + randomBytes(16).toString('hex'),
  );
  let identity,
    linked = false,
    committed = false,
    pendingRemoved = false;
  try {
    const file = await open(pending, 'wx', 0o600);
    try {
      identity = await file.stat({ bigint: true });
      await stageWrite(file, body);
      await file.sync();
    } finally {
      await file.close();
    }
    guard.check();
    sameFile(pending, identity);
    linkSync(pending, target);
    linked = true;
    sameFile(target, identity);
    removeOwned(pending, identity);
    pendingRemoved = true;
    announce();
    committed = true;
  } finally {
    // Do not remove unverified paths or the pre-existing final file.
    if (identity) {
      try {
        if (linked && !committed) removeOwned(target, identity);
      } finally {
        if (!pendingRemoved) removeOwned(pending, identity);
      }
    }
  }
}
