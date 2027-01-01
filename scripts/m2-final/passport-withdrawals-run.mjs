// Separate single-lab supplement. Never counts as part of the 18-pass matrix.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoServiceEnv } from './lab-guard.mjs';
import { passportCommands } from './passport-worker.mjs';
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
  cmd = passportCommands(),
  scratch = await mkdtemp(join(tmpdir(), 'stdu-m2-withdrawals-build-'));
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
  await cmd.run(
    exe,
    [
      pr.resolve('next/dist/bin/next', { paths: [web] }),
      'build',
      web,
      '--webpack',
    ],
    { env: build, timeout: 240000, maxBuffer: 256 * 1024 },
  );
  clean();
  const inputs = [
    'PATH',
    'HOME',
    'LD_LIBRARY_PATH',
    'PLAYWRIGHT_BROWSERS_PATH',
    'M2_FINAL_CHROMIUM',
    'M2_FINAL_PG_BIN',
    'M2_FINAL_REDIS_SERVER',
    'M2_FINAL_AV_LAYERS',
    'M2_FINAL_AV_DB',
    'M2_FINAL_PYTHON_ROOT',
    'M2_FINAL_PYTHON_WHEELS',
  ];
  const env = Object.fromEntries(
    inputs
      .filter((k) => process.env[k] !== undefined)
      .map((k) => [k, process.env[k]]),
  );
  // The lab supervises its own process tree and bounded teardown on every phase. The outer CLI must not kill the lab mid-cleanup.
  const lab = join(repo, 'scripts/m2-final/lab.mjs');
  const { spawn } = await import('node:child_process');
  const child = spawn(
    exe,
    ['--import', 'tsx', lab, 'cadence-c', '1', '360', '--passport-withdrawals'],
    { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let out = '';
  child.stdout.on('data', (d) => {
    process.stdout.write(d);
    out = (out + d).slice(-20000);
  });
  await new Promise((ok, bad) => {
    child.once('error', bad);
    child.once('close', (code, signal) =>
      code === 0
        ? ok()
        : bad(Error('Supplemental PASSPORT lab failed: ' + (code ?? signal))),
    );
  });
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
  await writeFile(
    exact,
    JSON.stringify({ sha, tree, ...proof }, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' },
  );
  console.log('M2_PASSPORT_WITHDRAWALS_EXACT:' + sha + ' ' + exact);
} finally {
  await cmd.close();
  await rm(scratch, { recursive: true });
}
