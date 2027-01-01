import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Check filenames only; never open a credential file. Unknown variants,
// unreadable directories and symlinks named like config all fail closed.
export async function assertNoServiceEnv(repo) {
  for (const dir of [repo, join(repo, 'apps/api'), join(repo, 'apps/web')]) {
    const names = await readdir(dir);
    assert.ok(
      !names.some(
        (name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example',
      ),
      'Refuse workspace credentials before build or execution: use a clean checkout',
    );
  }
}
