import { test, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNoServiceEnv } from './lab-guard.mjs';

test('matrix preflight permits the example but refuses all config variants, including dangling links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stdu-m2-guard-'));
  try {
    await mkdir(join(root, 'apps/api'), { recursive: true });
    await mkdir(join(root, 'apps/web'));
    await writeFile(join(root, '.env.example'), 'example');
    await assertNoServiceEnv(root);
    for (const [rel, name] of [
      ['', '.env.local'],
      ['apps/api', '.env.test'],
      ['apps/web', '.env.production.local'],
    ]) {
      const path = join(root, rel, name);
      await symlink(join(root, 'never-open-this-file'), path);
      await expect(assertNoServiceEnv(root)).rejects.toThrow(
        /Refuse workspace credentials/,
      );
      await rm(path);
    }
  } finally {
    await rm(root, { recursive: true });
  }
});
