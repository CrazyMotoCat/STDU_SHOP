// A fresh PostgreSQL cluster, Redis, protected file store and browser for
// each viewport/repeat. Only a fully successful six-lab run emits FINAL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { assertNoServiceEnv } from './lab-guard.mjs';
import {
  interruptGuard,
  runOwned,
  publishAfterCleanup,
} from './owned-process.mjs';
import { labInputs } from './lab-inputs.mjs';
import { publishReceipt } from './receipt-publish.mjs';
const repo = fileURLToPath(new URL('../..', import.meta.url));
await assertNoServiceEnv(repo);
const require = createRequire(new URL('../../package.json', import.meta.url));
const mode = process.argv[2] ?? 'full';
assert.ok(['full', 'navigation', 'cadence-c'].includes(mode));
const file = resolve(repo, 'scripts/m2-final/lab.mjs');
const out = resolve(repo, '.local/m2-final');
await mkdir(out, { recursive: true });
const git = (...args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const sha = git('rev-parse', 'HEAD'),
  tree = git('rev-parse', 'HEAD^{tree}');
function sameSource() {
  assert.equal(git('rev-parse', 'HEAD'), sha, 'Revision changed during matrix');
  assert.equal(
    git('status', '--porcelain', '--untracked-files=normal'),
    '',
    'Use a clean dedicated worktree throughout acceptance',
  );
}
sameSource();
const runId = randomBytes(8).toString('hex'),
  reports = [],
  labs = new Set();
const scratch = await mkdtemp(join(tmpdir(), 'stdu-m2-matrix-build-'));
const guard = interruptGuard();
let scratchCleaned = false;
try {
  const buildEnv = {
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
  const web = resolve(repo, 'apps/web');
  await runOwned(
    process.execPath,
    [
      require.resolve('next/dist/bin/next', { paths: [web] }),
      'build',
      '--webpack',
    ],
    { env: buildEnv, cwd: web, stdio: ['ignore', 'pipe', 'inherit'] },
    guard,
  );
  for (const repeat of [1, 2])
    for (const width of [360, 768, 1440]) {
      sameSource();
      const log = await runOwned(
        process.execPath,
        ['--import', 'tsx', file, mode, String(repeat), String(width)],
        { env: labInputs(), cwd: repo, stdio: ['ignore', 'pipe', 'inherit'] },
        guard,
        { graceMs: 150000, timeoutMs: 480000 },
      );
      const id = log.match(/^M2 cleanup confirmed: ([a-f0-9]{16})$/m)?.[1];
      assert.ok(id && !labs.has(id));
      labs.add(id);
      const report = JSON.parse(
        '[' +
          (await readFile(join(out, id + '-' + mode + '.jsonl'), 'utf8'))
            .trim()
            .split('\n')
            .join(',') +
          ']',
      );
      const expected =
        mode === 'full'
          ? ['A', 'B', 'C']
          : mode === 'navigation'
            ? ['A', 'B']
            : ['C'];
      assert.deepEqual(
        report.map((r) => r.scenario),
        expected,
      );
      assert.ok(
        report.every((r) => r.ok && r.repeat === repeat && r.width === width),
      );
      assert.ok(
        report
          .filter((r) => r.scenario === 'A')
          .every((r) => r.actualSearchRoundTrip === true),
      );
      reports.push(...report.map((r) => ({ ...r, lab: id, cleaned: true })));
    }
  guard.check();
  sameSource();
  assert.equal(labs.size, 6);
  assert.equal(
    reports.length,
    mode === 'full' ? 18 : mode === 'navigation' ? 12 : 6,
  );
  const target = join(out, 'matrix-' + runId + '-' + mode + '.json');
  await publishAfterCleanup(
    guard,
    async () => {
      await rm(scratch, { recursive: true });
      scratchCleaned = true;
    },
    () =>
      publishReceipt(
        guard,
        target,
        JSON.stringify(
          {
            sha,
            tree,
            finishedAt: new Date().toISOString(),
            node: process.version,
            mode,
            count: reports.length,
            labs: labs.size,
            rows: reports,
          },
          null,
          2,
        ) + '\n',
        () =>
          console.log(
            'M2_FINAL_' +
              mode.toUpperCase().replaceAll('-', '_') +
              '_PASS ' +
              target,
          ),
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
