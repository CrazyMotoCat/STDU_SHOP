// Separate single-lab supplement. Never counts as part of the 18-pass matrix.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoServiceEnv } from './lab-guard.mjs';
import {
  interruptGuard,
  runOwned,
  publishAfterCleanup,
} from './owned-process.mjs';
import { labInputs } from './lab-inputs.mjs';
import { publishReceipt } from './receipt-publish.mjs';
const repo = fileURLToPath(new URL('../..', import.meta.url)),
  web = join(repo, 'apps/web');
process.chdir(repo);
await assertNoServiceEnv(repo);
const git = (...args) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: 5000,
  }).trim();
const sha = git('rev-parse', 'HEAD'),
  tree = git('rev-parse', 'HEAD^{tree}');
const clean = () => {
  assert.equal(git('rev-parse', 'HEAD'), sha);
  assert.equal(
    git('status', '--porcelain', '--untracked-files=normal'),
    '',
    'Use a clean independent worktree for terminal evidence',
  );
};
clean();
const exe = process.execPath,
  pr = createRequire(join(repo, 'package.json')),
  scratch = await mkdtemp(join(tmpdir(), 'stdu-m2-withdrawals-build-'));
const guard = interruptGuard();
let scratchCleaned = false;
try {
  const build = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TZ: 'UTC',
    LANG: 'C.UTF-8',
    NEXT_TELEMETRY_DISABLED: '1',
    XDG_CONFIG_HOME: scratch,
    API_INTERNAL_URL: 'http://127.0.0.1:1',
    NEXT_PUBLIC_API_BASE_URL: 'http://127.0.0.1:3001',
    APP_ENV: 'development',
  };
  await runOwned(
    exe,
    [
      pr.resolve('next/dist/bin/next', { paths: [web] }),
      'build',
      web,
      '--webpack',
    ],
    { env: build, cwd: web, stdio: ['ignore', 'pipe', 'inherit'] },
    guard,
  );
  clean();
  const lab = join(repo, 'scripts/m2-final/lab.mjs');
  const out = await runOwned(
    exe,
    ['--import', 'tsx', lab, 'cadence-c', '1', '360', '--passport-withdrawals'],
    { cwd: repo, env: labInputs(), stdio: ['ignore', 'pipe', 'inherit'] },
    guard,
    { graceMs: 150000, timeoutMs: 480000 },
  );
  guard.check();
  clean();
  const id = out.match(/^M2 cleanup confirmed: ([a-f0-9]{16})$/m)?.[1];
  assert.ok(id);
  const dir = resolve(repo, '.local/m2-final'),
    file = join(dir, id + '-passport-withdrawals.json');
  assert.ok(out.split('\n').includes('M2_PASSPORT_WITHDRAWALS_PASS ' + file));
  const proof = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(proof.labId, id);
  assert.equal(proof.cleanup, true);
  const exact = join(dir, id + '-passport-withdrawals-exact.json');
  await publishAfterCleanup(
    guard,
    async () => {
      await rm(scratch, { recursive: true });
      scratchCleaned = true;
    },
    () =>
      publishReceipt(
        guard,
        exact,
        JSON.stringify({ sha, tree, ...proof }, null, 2) + '\n',
        () => console.log('M2_PASSPORT_WITHDRAWALS_EXACT:' + sha + ' ' + exact),
      ),
  );
} finally {
  try {
    if (!scratchCleaned && !guard.uncertain())
      await rm(scratch, { recursive: true });
  } finally {
    guard.close();
  }
}
