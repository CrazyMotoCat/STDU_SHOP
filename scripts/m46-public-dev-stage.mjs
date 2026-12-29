// Dev-only browser acceptance uses a bounded dedicated private tmpfs rather
// than writable source/image roots. Copy exact allowlisted repository inputs;
// dependencies/packages remain the already-built, read-only image entries.
import assert from 'node:assert/strict';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
const MAX_BYTES = 16 * 1024 * 1024,
  MAX_FILES = 4000,
  MAX_FILE = 2 * 1024 * 1024;
const rootFiles = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
];
const webFiles = [
  'package.json',
  'next.config.ts',
  'tsconfig.json',
  'src',
  'public',
];
export async function stagePublicDev(sourceRoot, scratchRoot) {
  assert.equal(await realpath(sourceRoot), sourceRoot);
  assert.equal(await realpath(scratchRoot), scratchRoot);
  const target = await lstat(scratchRoot);
  assert.ok(target.isDirectory() && !target.isSymbolicLink());
  assert.equal(target.uid, process.getuid());
  assert.equal(target.mode & 0o777, 0o700);
  assert.deepEqual(await readdir(scratchRoot), []);
  const stage = join(scratchRoot, 'repo');
  let count = 0,
    bytes = 0;
  async function copy(source, dest) {
    const stat = await lstat(source);
    assert.ok(!stat.isSymbolicLink());
    if (stat.isDirectory()) {
      await mkdir(dest, { mode: 0o700 });
      const names = await readdir(source);
      assert.ok(names.length <= MAX_FILES);
      for (const name of names) {
        assert.match(name, /^[A-Za-z0-9._\-()[\]@]+$/);
        assert.ok(!name.startsWith('.') && name !== 'node_modules');
        await copy(join(source, name), join(dest, name));
      }
    } else {
      assert.ok(stat.isFile() && stat.nlink >= 1 && stat.size <= MAX_FILE);
      count++;
      bytes += stat.size;
      assert.ok(count <= MAX_FILES && bytes <= MAX_BYTES);
      const data = await readFile(source);
      assert.equal(data.length, stat.size);
      await writeFile(dest, data, { flag: 'wx', mode: 0o600 });
    }
  }
  await mkdir(join(stage, 'apps', 'web'), { recursive: true, mode: 0o700 });
  for (const file of rootFiles)
    await copy(join(sourceRoot, file), join(stage, file));
  for (const file of webFiles)
    await copy(
      join(sourceRoot, 'apps', 'web', file),
      join(stage, 'apps', 'web', file),
    );
  for (const path of ['node_modules', 'packages', 'apps/web/node_modules']) {
    assert.ok(
      (await lstat(await realpath(join(sourceRoot, path)))).isDirectory(),
    );
    await symlink(join(sourceRoot, path), join(stage, path), 'dir');
  }
  assert.ok(count > 0 && bytes > 0);
  return join(stage, 'apps', 'web');
}
