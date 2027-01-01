// Native, loopback-only synthetic lab. No Docker/production/owner acceptance is implied.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { labDatabase, openLabReader } from './passport.mjs';
const repo = fileURLToPath(new URL('../..', import.meta.url));
const plain = { TZ: 'UTC', LANG: 'C', PATH: '/usr/bin:/bin' };
const jail = [
  '--unshare-user',
  '--uid',
  '0',
  '--gid',
  '0',
  '--unshare-pid',
  '--unshare-ipc',
  '--unshare-uts',
  '--die-with-parent',
  '--new-session',
  '--cap-drop',
  'ALL',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--tmpfs',
  '/tmp',
];
const ro = (src, dst) => ['--ro-bind', src, dst];
const loader = '/lib/ld-musl-x86_64.so.1',
  libPath = ['--library-path', '/lib:/usr/lib'];
async function freePort() {
  const s = createServer();
  await new Promise((ok, bad) =>
    s.once('error', bad).listen(0, '127.0.0.1', ok),
  );
  const { port } = s.address();
  await new Promise((ok, bad) => s.close((e) => (e ? bad(e) : ok())));
  return port;
}
async function checkedDir(path, privateDir = false) {
  assert.ok(isAbsolute(path));
  assert.equal(await realpath(path), path);
  const st = await stat(path);
  assert.ok(st.isDirectory());
  if (privateDir) {
    assert.equal(st.uid, process.getuid());
    assert.equal(st.mode & 0o077, 0);
  }
  return path;
}
// A signal or an `error` event is not an exit acknowledgement. Bound both
// phases; leave the owned mount directory intact if shutdown is uncertain.
export function ownPassportProcess(proc, graceMs = 3500) {
  let out = '',
    err = '',
    failedSpawn = false;
  proc.stdout.on('data', (b) => {
    out = (out + b).slice(-4096);
  });
  proc.stderr.on('data', (b) => {
    err = (err + b).slice(-4096);
  });
  proc.on('error', () => {
    if (!proc.pid) failedSpawn = true;
  });
  const exited = new Promise((resolveExit) =>
    proc.once('close', () => resolveExit(true)),
  );
  const waited = () =>
    Promise.race([exited, delay(graceMs, false, { ref: false })]);
  const running = () =>
    !!proc.pid &&
    !failedSpawn &&
    proc.exitCode === null &&
    proc.signalCode === null;
  let cleanup;
  return {
    running,
    text: () => out + '\n' + err,
    close() {
      return (cleanup ??= (async () => {
        if (running()) proc.kill('SIGTERM');
        if (await waited()) return;
        if (running()) proc.kill('SIGKILL');
        if (!(await waited()))
          throw new Error(
            'Unconfirmed termination of owned PASSPORT process (SIGKILL deadline)',
          );
      })());
    },
  };
}
// execFile's timeout sends only SIGTERM. A worker that does not cooperate must
// not keep an asynchronous test or its mounts alive without an explicit error.
export function passportCommands(spawnProcess = spawn, graceMs = 3500) {
  const active = new Set();
  let closing = false,
    uncertain = false;
  async function run(command, args, { env, timeout, maxBuffer }) {
    assert.ok(
      !closing && !uncertain,
      'PASSPORT command supervisor is unavailable',
    );
    assert.ok(
      Number.isSafeInteger(timeout) &&
        timeout > 0 &&
        Number.isSafeInteger(maxBuffer) &&
        maxBuffer > 0,
    );
    const child = spawnProcess(command, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const owned = ownPassportProcess(child, graceMs);
    active.add(owned);
    let timer;
    try {
      return await new Promise((ok, bad) => {
        let n = 0,
          ended = false;
        const out = [],
          err = [];
        const fail = (reason) => {
          if (!ended) {
            ended = true;
            bad(new Error(reason));
          }
        };
        for (const [stream, buf] of [
          [child.stdout, out],
          [child.stderr, err],
        ]) {
          stream.on('data', (bytes) => {
            if (ended) return;
            n += bytes.length;
            if (n > maxBuffer) {
              fail('PASSPORT command output exceeded bound');
              return;
            }
            buf.push(bytes);
          });
        }
        child.once('error', () => fail('PASSPORT command process error'));
        child.once('close', (code, signal) => {
          active.delete(owned);
          if (ended) return;
          if (code !== 0 || signal) {
            fail('PASSPORT command failed');
            return;
          }
          ended = true;
          ok({
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          });
        });
        timer = setTimeout(
          () => fail('PASSPORT command deadline exceeded'),
          timeout,
        );
      });
    } catch (reason) {
      // A late exit must not turn a timed-out/oversized scan into success.
      await rethrowAfterCleanup(reason, async () => {
        try {
          await owned.close();
        } catch (e) {
          uncertain = true;
          throw e;
        }
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async function close() {
    closing = true;
    const failures = (
      await Promise.allSettled([...active].map((child) => child.close()))
    )
      .filter((x) => x.status === 'rejected')
      .map((x) => x.reason);
    if (failures.length || active.size || uncertain)
      throw new AggregateError(
        failures,
        'PASSPORT transient command cleanup not confirmed',
      );
  }
  return { run, close, uncertain: () => uncertain };
}
async function rethrowAfterCleanup(error, close) {
  const cleanup = await Promise.resolve()
    .then(close)
    .then(
      () => null,
      (failure) => ({ failure }),
    );
  if (cleanup)
    throw new AggregateError(
      [error, cleanup.failure],
      'PASSPORT operation failed; cleanup not confirmed',
      { cause: error },
    );
  throw error;
}
async function eventually(f, name, tries = 50) {
  for (let i = 0; i < tries; i++) {
    if (await f()) return;
    await delay(200);
  }
  throw Error('M2 test service not ready: ' + name);
}
// Deliberately separate testing surface for proving the owned scanner; never a DB eligibility claim.
export async function startPassportScanner({ runDir }) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  assert.equal(process.version, 'v24.19.0');
  await checkedDir(runDir, true);
  const python = await checkedDir(process.env.M2_FINAL_PYTHON_ROOT),
    layers = await checkedDir(process.env.M2_FINAL_AV_LAYERS),
    archives = await checkedDir(process.env.M2_FINAL_PYTHON_WHEELS),
    dbs = await checkedDir(process.env.M2_FINAL_AV_DB);
  const tmp = await mkdtemp(join(runDir, 'g02-'));
  const id = await lstat(tmp);
  let daemon, shutdown;
  const commands = passportCommands();
  const exec = commands.run;
  const close = () =>
    (shutdown ??= (async () => {
      const stopped = await Promise.allSettled([
        commands.close(),
        daemon?.close(),
      ]);
      const failures = stopped
        .filter((x) => x.status === 'rejected')
        .map((x) => x.reason);
      if (failures.length)
        throw new AggregateError(
          failures,
          'PASSPORT scanner cleanup not confirmed; owned mounts preserved',
        );
      const now = await lstat(tmp).catch((e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (now) {
        assert.ok(
          now.dev === id.dev && now.ino === id.ino && now.isDirectory(),
        );
        await rm(tmp, { recursive: true });
      }
    })());
  try {
    await exec(
      join(python, 'bin/python3'),
      [
        '-I',
        '-B',
        join(repo, 'scripts/m2-final/passport-tools.py'),
        tmp,
        layers,
        archives,
        dbs,
      ],
      { env: plain, timeout: 60000, maxBuffer: 16384 },
    );
    const port = await freePort();
    const conf = join(tmp, 'clamd.conf'),
      ownLog = join(tmp, 'daemon.log');
    await writeFile(ownLog, '', { mode: 0o600, flag: 'wx' });
    await writeFile(
      conf,
      [
        'Foreground yes',
        'DatabaseDirectory /db',
        'OfficialDatabaseOnly yes',
        'TemporaryDirectory /tmp',
        'TCPAddr 127.0.0.1',
        'TCPSocket ' + port,
        'LogTime no',
        'LogFile /owned-clamd.log',
        'LogVerbose yes',
        'LogClean no',
        'MaxThreads 1',
        'MaxQueue 4',
        'CommandReadTimeout 5',
        'ReadTimeout 180',
        'SendBufTimeout 500',
        'StreamMaxLength 24M',
        'PCREMaxFileSize 24M',
        'MaxFileSize 24M',
        'MaxScanSize 128M',
        'MaxRecursion 10',
        'MaxFiles 10000',
        'MaxScanTime 120000',
        'AlertExceedsMax yes',
        'AlertEncrypted yes',
        'ScanArchive yes',
        'ScanPDF yes',
        'ScanOLE2 yes',
        'ScanXMLDOCS yes',
        'ConcurrentDatabaseReload no',
        'SelfCheck 0',
        '',
      ].join('\n'),
      { mode: 0o600, flag: 'wx' },
    );
    // The pinned ClamD and sigtool see only the exact frozen runtime, three signed databases, test config and scratch.
    const cb = [
      ...jail,
      ...ro(join(tmp, 'clam/lib'), '/lib'),
      ...ro(join(tmp, 'clam/usr'), '/usr'),
      ...ro(join(tmp, 'db'), '/db'),
      ...ro(conf, '/clamd.conf'),
      '--bind',
      ownLog,
      '/owned-clamd.log',
      loader,
      ...libPath,
    ];
    for (const name of await readdir(join(tmp, 'db'))) {
      const { stdout } = await exec(
        '/usr/bin/bwrap',
        [...cb, '/usr/bin/sigtool', '--info', '/db/' + name],
        { env: plain, timeout: 20000, maxBuffer: 4000 },
      );
      assert.match(stdout, /^Verification OK\.$/m);
    }
    daemon = ownPassportProcess(
      spawn(
        '/usr/bin/bwrap',
        [...cb, '/usr/sbin/clamd', '--foreground', '--config-file=/clamd.conf'],
        { env: plain, stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
    const nodeRoot = dirname(dirname(await realpath(process.execPath)));
    const workerMount = [
      ...jail,
      ...['/usr', '/lib', '/lib64', '/bin', '/etc/ld.so.cache'].flatMap((p) =>
        ro(p, p),
      ),
      '--dir',
      '/work',
      ...ro(join(repo, 'services/catalog-document-scanner'), '/work/scanner'),
      ...ro(join(repo, 'scripts/cat03-worker-client.mjs'), '/work/client.mjs'),
      ...ro(join(tmp, 'wheels'), '/work/wheels'),
      ...ro(nodeRoot, '/work/node'),
      ...ro(python, '/work/python'),
      '--chdir',
      '/work',
    ];
    const minimal = {
      TZ: 'UTC',
      PATH: '/work/node/bin:/work/python/bin:/usr/bin:/bin',
      CAT03_CLAMD_PORT: String(port),
      CAT03_SCANNER_PYTHONPATH: '/work/scanner:/work/wheels',
      CAT03_SCANNER_PYTHON: '/work/python/bin/python3',
    };
    const run = async (cmd, env = {}, options = {}) =>
      exec('/usr/bin/bwrap', [...workerMount, ...cmd], {
        env: { ...minimal, ...env },
        timeout: 210000,
        maxBuffer: 16384,
        ...options,
      });
    const probe = `const fs=require('node:fs');const m=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\\n').map(l=>l.split(' '));const ro=['/work/scanner','/work/client.mjs','/work/wheels','/work/node','/work/python'];if(['/workspace','/home/agent','/db',process.argv[1]].some(p=>fs.existsSync(p))||['DATABASE_URL','MIGRATION_DATABASE_URL','STAFF_DATABASE_URL','CAT03_SCANNER_DATABASE_URL','FILE_STORAGE_ROOT','STDU_RUNTIME_PASSWORD'].some(k=>Object.hasOwn(process.env,k))||ro.some(p=>!m.some(x=>x[4]===p&&x[5].split(',').includes('ro'))))process.exit(1);console.log('isolated');`;
    assert.equal(
      (await run(['/work/node/bin/node', '-e', probe, runDir])).stdout.trim(),
      'isolated',
    );
    let evidence;
    await eventually(
      async () => {
        assert.ok(daemon.running(), 'Owned ClamD exited during startup');
        try {
          const { stdout } = await run(
            [
              '/work/python/bin/python3',
              '-m',
              'catalog_document_scanner',
              'readiness',
              '--clamd-port',
              String(port),
            ],
            { PYTHONPATH: '/work/scanner:/work/wheels' },
            { timeout: 20000 },
          );
          evidence = JSON.parse(stdout);
          return /^[a-f0-9]{64}$/.test(evidence.signatureSetFingerprint);
        } catch (e) {
          if (commands.uncertain()) throw e;
          return false;
        }
      },
      'genuine signed ClamD',
      75,
    );
    // A fresh VERSION from some other listener is not proof of our daemon. The
    // owned daemon (and no other process) received this unique log mount.
    const epochLog = await readFile(ownLog, 'utf8');
    assert.ok(
      daemon.running() &&
        epochLog.split('\n').includes(`TCP: Bound to [127.0.0.1]:${port}`),
      'ClamD did not own the test listener',
    );
    return { close, port, evidence, run, running: daemon.running };
  } catch (e) {
    await rethrowAfterCleanup(e, close);
  }
}
export async function startPassportWorker({
  labId,
  databaseUrl,
  runtimeDatabaseUrl,
  scannerDatabaseUrl,
  storageRoot,
  runDir,
  repoRoot,
}) {
  if (repoRoot) assert.equal(await realpath(repoRoot), await realpath(repo));
  const ownUrl = labDatabase(databaseUrl, labId, 'lab_owner'),
    runtime = labDatabase(runtimeDatabaseUrl, labId, 'stdu_runtime'),
    scanner = labDatabase(
      scannerDatabaseUrl,
      labId,
      'stdu_catalog_document_scanner',
    );
  assert.equal(ownUrl.port, runtime.port);
  assert.equal(scanner.port, runtime.port);
  await checkedDir(runDir, true);
  assert.equal(storageRoot, join(runDir, 'files'));
  assert.equal(await realpath(storageRoot), storageRoot);
  const lab = await openLabReader(labId, databaseUrl);
  let rig, broker;
  let cleanup;
  const close = () =>
    (cleanup ??= (async () => {
      const failures = [];
      for (const stop of [
        () => broker?.close(),
        () => rig?.close(),
        () => lab.end(),
      ]) {
        try {
          await stop();
        } catch (e) {
          failures.push(e);
        }
      }
      if (failures.length)
        throw new AggregateError(
          failures,
          'PASSPORT worker cleanup not confirmed',
        );
    })());
  try {
    const state = await lab.query(
      'SELECT count(*)::int count FROM catalog_document_asset',
    );
    assert.deepEqual(state.rows, [{ count: 0 }]);
    rig = await startPassportScanner({ runDir });
    const port = await freePort();
    assert.notEqual(port, rig.port);
    assert.notEqual(port, 3001);
    const token = randomBytes(32).toString('hex');
    const env = {
      ...plain,
      CAT03_PRIVATE_BROKER_ENABLED: '1',
      CAT03_SCANNER_DATABASE_URL: scanner.href,
      STAFF_DATABASE_URL: runtime.href,
      FILE_STORAGE_ROOT: storageRoot,
      CAT03_WORKER_TOKEN: token,
      CAT03_PRIVATE_BROKER_PORT: String(port),
    };
    broker = ownPassportProcess(
      spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          join(repo, 'apps/api/scripts/cat03-private-broker.ts'),
        ],
        { cwd: join(repo, 'apps/api'), env, stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
    await eventually(async () => {
      assert.ok(
        broker.running(),
        'Private broker exited during guarded initialization',
      );
      return broker
        .text()
        .includes('CAT03 private broker ready on configured loopback');
    }, 'private CAT03 broker');
    const runScannerOnce = async (kind = 'idle') => {
      assert.ok(['idle', 'claimed'].includes(kind));
      assert.ok(rig.running() && broker.running());
      const result = await rig.run(
        ['/work/node/bin/node', '/work/client.mjs', '--once'],
        { CAT03_WORKER_TOKEN: token, CAT03_PRIVATE_BROKER_PORT: String(port) },
      );
      assert.equal(
        result.stdout.trim(),
        kind === 'claimed'
          ? 'CAT03 exact lease finalized'
          : 'CAT03 no eligible work claim',
      );
      const ready = await lab.query(
        "SELECT encode(signature_set_fingerprint,'hex') fingerprint,ready_until>clock_timestamp() ready FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' AND active",
      );
      assert.deepEqual(ready.rows, [
        { fingerprint: rig.evidence.signatureSetFingerprint, ready: true },
      ]);
    };
    return { runScannerOnce, close };
  } catch (e) {
    await rethrowAfterCleanup(e, close);
  }
}
