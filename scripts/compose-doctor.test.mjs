import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doctorExitCode, runComposeDoctor } from './compose-doctor.mjs';
import { run } from './lib.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const services = ['postgres', 'redis', 'api', 'web', 'ingestion'];
const secret = 'DO_NOT_PRINT_PRIVATE_SAMPLE';
const project = 'synthetic-m6';
function fixtures(workdir = root) {
  return services.map((service, i) => ({
    id: String(i + 1).repeat(64),
    service,
    project,
    workdir,
    files: resolve(workdir, 'infra/compose/compose.yaml'),
    oneoff: 'False',
    number: '1',
    state: 'running',
    health: 'healthy',
    extraPrivateField: secret,
  }));
}
function harness(rows = fixtures(), eol = '\n') {
  const target = { project, workdir: root };
  const ports = {
    loadLocalEnv: vi.fn(),
    ordinaryMode: vi.fn(),
    resolveDockerTarget: vi.fn(async () => target),
    assertDockerTarget: vi.fn(),
    pinnedCompose: vi.fn(async () => rows.map((r) => r.id).join(eol)),
    dockerCommand: vi.fn(async () =>
      rows.map((r) => JSON.stringify(r)).join(eol),
    ),
  };
  return ports;
}
const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'stdu-m6-doctor-'));
  temps.push(dir);
  return dir;
};

describe('local M6 Compose snapshot', () => {
  it.each(['\n', '\r\n'])(
    'observes five exact healthy services, with bounded read-only commands (%j)',
    async (eol) => {
      const ports = harness(fixtures().reverse(), eol);
      const result = await runComposeDoctor(ports);
      expect(result.status).toBe('HEALTHY');
      expect(result.services.map((r) => r.service)).toEqual(services);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(ports.ordinaryMode).toHaveBeenCalledOnce();
      expect(ports.assertDockerTarget).toHaveBeenCalledTimes(2);
      expect(ports.pinnedCompose).toHaveBeenCalledTimes(2);
      for (const [, args, options] of ports.pinnedCompose.mock.calls) {
        expect(args).toEqual(['ps', '--all', '--quiet', '--no-trunc']);
        expect(options.captureLimitBytes).toBe(32768);
        expect(options.signal).toBe(
          ports.resolveDockerTarget.mock.calls[0][1].signal,
        );
      }
      const [, args, options] = ports.dockerCommand.mock.calls[0];
      expect(args.slice(0, 4)).toEqual([
        'inspect',
        '--type',
        'container',
        '--format',
      ]);
      expect(args[4]).not.toMatch(
        /\.Env|\.Log|json \.(?:Config|State)(?:[ }])/,
      );
      expect(args.slice(5)).toEqual(fixtures().map((r) => r.id));
      expect(options.capture).toBe(true);
      expect(doctorExitCode(result.status)).toBe(0);
    },
  );
  it('handles an empty or infra-only project as incomplete', async () => {
    const empty = harness([]),
      a = await runComposeDoctor(empty);
    expect(a.status).toBe('INCOMPLETE');
    expect(a.services).toHaveLength(5);
    expect(empty.dockerCommand).not.toHaveBeenCalled();
    const rows = fixtures().slice(0, 2);
    for (const r of rows)
      r.files += ',' + resolve(root, 'infra/compose/compose.host.yaml');
    const b = await runComposeDoctor(harness(rows));
    expect(b.status).toBe('INCOMPLETE');
    expect(b.services.find((s) => s.service === 'web')).toMatchObject({
      state: 'absent',
    });
    expect(doctorExitCode(b.status)).toBe(1);
  });
  it.each([
    ['running', 'starting', 'STARTING'],
    ['created', null, 'STARTING'],
    ['running', 'unhealthy', 'DEGRADED'],
    ['exited', null, 'DEGRADED'],
    ['paused', 'healthy', 'DEGRADED'],
    ['restarting', null, 'DEGRADED'],
    ['dead', 'healthy', 'DEGRADED'],
    ['running', null, 'UNKNOWN'],
    [secret, 'healthy', 'UNKNOWN'],
    ['running', secret, 'UNKNOWN'],
  ])(
    'classifies %s/%s as %s without printing unrecognized values',
    async (state, health, expected) => {
      const rows = fixtures();
      Object.assign(rows[2], { state, health });
      const result = await runComposeDoctor(harness(rows));
      expect(result.status).toBe(expected);
      expect(doctorExitCode(expected)).toBe(expected === 'UNKNOWN' ? 2 : 1);
      expect(JSON.stringify(result)).not.toContain(secret);
    },
  );
  it.each([
    'project',
    'workdir',
    'files',
    'oneoff',
    'number',
    'service',
    'duplicate-id',
    'duplicate-service',
    'unexpected-id',
    'missing-inspect',
    'garbage',
    'overflow',
    'oversize-ids',
    'foreign-count',
    'changed-ids',
    'daemon-error',
    'target-changed',
    'initial-config',
  ])(
    'never turns incomplete or ambiguous evidence into success: %s',
    async (which) => {
      const rows = fixtures(),
        ports = harness(rows);
      if (
        ['project', 'workdir', 'files', 'oneoff', 'number', 'service'].includes(
          which,
        )
      )
        rows[0][which] = secret;
      if (which === 'duplicate-id') rows[0].id = rows[1].id;
      if (which === 'duplicate-service') rows[0].service = rows[1].service;
      if (which === 'unexpected-id')
        ports.dockerCommand.mockResolvedValue(
          rows
            .map((r, i) =>
              JSON.stringify({ ...r, id: i ? r.id : 'f'.repeat(64) }),
            )
            .join('\n'),
        );
      if (which === 'missing-inspect')
        ports.dockerCommand.mockResolvedValue(
          rows
            .slice(1)
            .map((r) => JSON.stringify(r))
            .join('\n'),
        );
      if (which === 'garbage')
        ports.dockerCommand.mockResolvedValue('{malformed ' + secret);
      if (which === 'overflow')
        ports.dockerCommand.mockResolvedValue('x'.repeat(32 * 1024 + 1));
      if (which === 'oversize-ids')
        ports.pinnedCompose.mockResolvedValue('x'.repeat(32 * 1024 + 1));
      if (which === 'foreign-count')
        ports.pinnedCompose.mockResolvedValue(
          [...rows.map((r) => r.id), '6'.repeat(64)].join('\n'),
        );
      if (which === 'changed-ids')
        ports.pinnedCompose
          .mockResolvedValueOnce(rows.map((r) => r.id).join('\n'))
          .mockResolvedValue('');
      if (which === 'daemon-error')
        ports.resolveDockerTarget.mockRejectedValue(new Error(secret));
      if (which === 'target-changed')
        ports.assertDockerTarget
          .mockImplementationOnce(() => {})
          .mockRejectedValue(new Error(secret));
      if (which === 'initial-config')
        ports.loadLocalEnv.mockImplementation(() => {
          throw Error(secret);
        });
      const result = await runComposeDoctor(ports);
      expect(result).toEqual({ status: 'UNKNOWN', services: [] });
      expect(JSON.stringify(result)).not.toContain(secret);
    },
  );
  it('enforces stream byte limits inside a real child process, including stderr, without reporting the bytes', async () => {
    const options = { capture: true, captureLimitBytes: 64 };
    expect(
      await run(
        process.execPath,
        ['-e', 'process.stdout.write("ok")'],
        options,
      ),
    ).toBe('ok');
    for (const pipe of ['stdout', 'stderr']) {
      const outcome = run(
        process.execPath,
        ['-e', `process.${pipe}.write("${secret}".repeat(64))`],
        options,
      );
      await expect(outcome).rejects.toThrow(/^Bounded command unavailable\.$/);
    }
    const hung = run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      ...options,
      signal: AbortSignal.timeout(100),
    });
    await expect(hung).rejects.toThrow(/^Bounded command unavailable\.$/);
  });
  it('reaps its exact stubborn child on abort, not just its promise', async () => {
    const marker = join(tmp(), 'ready');
    const cancel = new AbortController();
    const outcome = run(
      process.execPath,
      [
        '-e',
        `
      process.on('SIGTERM',()=>{});
      require('node:fs').writeFileSync(process.argv[1],String(process.pid));
      setTimeout(()=>{},2800);`,
        marker,
      ],
      { capture: true, captureLimitBytes: 256, signal: cancel.signal },
    ).then(
      () => 'unexpected success',
      (e) => e.message,
    );
    try {
      const limit = Date.now() + 5000;
      while (!existsSync(marker) && Date.now() < limit) await delay(15);
      expect(existsSync(marker)).toBe(true);
      const pid = Number(readFileSync(marker, 'utf8'));
      cancel.abort();
      expect(await outcome).toBe('Bounded command unavailable.');
      expect(() => process.kill(pid, 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' }),
      );
    } finally {
      cancel.abort();
      await outcome;
    }
  });
});

describe('operator entrypoint', () => {
  it('runs the actual package entrypoint, target checks and classified exits against an explicitly synthetic Docker double', () => {
    const dir = tmp();
    const files = [
      'scripts/ops.mjs',
      'scripts/compose-doctor.mjs',
      'scripts/docker-target.mjs',
      'scripts/lib.mjs',
      'scripts/host-apps.mjs',
      'scripts/process-lifecycle.mjs',
      'package.json',
      'toolchain.json',
    ];
    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join(root, file), join(dir, file));
    }
    const keys = [
      'POSTGRES_USER',
      'POSTGRES_DB',
      'POSTGRES_PASSWORD',
      'REDIS_PASSWORD',
      'DATABASE_URL',
      'MIGRATION_DATABASE_URL',
      'STAFF_DATABASE_URL',
      'STAFF_COMPOSE_DATABASE_URL',
      'REDIS_URL',
      'STDU_RUNTIME_PASSWORD',
      'SESSION_HMAC_KEY',
      'RATE_LIMIT_KEY',
      'STAFF_ORIGINS',
      'COOKIE_PROFILE',
      'API_INTERNAL_URL',
    ];
    writeFileSync(
      join(dir, '.env.local'),
      [
        'APP_ENV=development',
        'STDU_COMPOSE_PROJECT=' + project,
        ...keys.map((k) => k + '=' + secret),
      ].join('\n'),
    );
    const preload = join(dir, 'synthetic-cli.mjs');
    writeFileSync(
      preload,
      `import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {resolve} from 'node:path';
const keys=['postgres','redis','api','web','ingestion'];
const rows=keys.map((service,i)=>({id:String(i+1).repeat(64),service,project:'synthetic-m6',workdir:process.cwd(),
  files:resolve('infra/compose/compose.yaml'),oneoff:'False',number:'1',state:'running',health:'healthy'}));
const mode=process.env.M6_TEST_RESULT;
if(mode==='EXITED') rows[1].state='exited';
if(mode==='MISSING') rows.pop();
cp.execFile=(command,args,opt,cb)=>{
  if(command!=='docker'||opt.maxBuffer!==32768) throw Error('not bounded');
  const endpoint=process.platform==='win32'?'npipe:////./pipe/fixture':'unix:///tmp/fixture.sock';
  let out;
  if(args.join(' ')==='context show') out='fixture';
  else if(args[0]==='context'&&args[1]==='inspect') out=mode==='REMOTE'?'tcp://invalid:9999':mode==='FOREIGN_PIPE'?'npipe:////other-host/pipe/fixture':endpoint;
  else if(args[0]==='--host'&&args[1]===endpoint) {
    if(args[2]==='info') out='fixed-daemon';
    else if(args[2]==='compose'&&JSON.stringify(args.slice(-4))===JSON.stringify(['ps','--all','--quiet','--no-trunc'])) out=rows.map(r=>r.id).join('\\r\\n');
    else if(args[2]==='inspect'&&args[3]==='--type'&&args[4]==='container'&&args[5]==='--format') out=rows.map(r=>JSON.stringify(r)).join('\\r\\n');
  }
  queueMicrotask(()=>cb(out===undefined||mode==='UNAVAILABLE'?Error('DO_NOT_PRINT_PRIVATE_SAMPLE'):null,out||'', 'DO_NOT_PRINT_PRIVATE_SAMPLE'));
};
syncBuiltinESMExports();`,
    );
    const args = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '-e',
          "console.log(JSON.stringify(require('./package.json').scripts['compose:doctor'].split(' ').slice(1)))",
        ],
        { cwd: dir, encoding: 'utf8' },
      ),
    );
    for (const [mode, code, status] of [
      ['READY', 0, 'HEALTHY'],
      ['EXITED', 1, 'DEGRADED'],
      ['MISSING', 1, 'INCOMPLETE'],
      ['REMOTE', 2, 'UNKNOWN'],
      ['FOREIGN_PIPE', 2, 'UNKNOWN'],
      ['UNAVAILABLE', 2, 'UNKNOWN'],
      ['OVERRIDE', 2, 'UNKNOWN'],
    ]) {
      const env = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot ?? '',
        M6_TEST_RESULT: mode,
      };
      if (mode === 'OVERRIDE') env.COMPOSE_FILE = 'foreign.yaml';
      const proc = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(preload).href, ...args],
        {
          cwd: dir,
          env,
          encoding: 'utf8',
          timeout: 5000,
        },
      );
      expect(proc.error).toBeUndefined();
      expect(proc.status).toBe(code);
      expect(proc.stderr).toBe('');
      expect(JSON.parse(proc.stdout).status).toBe(status);
      expect(proc.stdout).not.toContain(secret);
    }
  });
});
