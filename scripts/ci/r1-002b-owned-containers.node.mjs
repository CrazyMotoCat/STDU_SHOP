import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  mkdtempSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import {
  absenceMarker,
  withOwnedContainers,
  workerLease,
  isolatedEnvironment,
  verifiedReceipt,
  runBoundedChild,
  linuxSupervisorPython,
} from '../../apps/api/scripts/r1-002b-owned-containers.mjs';

// No Docker executable, socket, real container or real credential is used.
const environment = { APP_ENV: 'development' };
const ids = { pg: 'a'.repeat(64), redis: 'b'.repeat(64) };
const images = {
  pg: 'sha256:' + 'c'.repeat(64),
  redis: 'sha256:' + 'd'.repeat(64),
};
const password = 'fake fixture password';
const missing = (kind, ref) =>
  Object.assign(new Error('synthetic explicit not-found'), {
    absent: { kind, ref },
  });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'stdu-r1-002b-unit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Do not change the user's Docker selection; this test's entire transport is mocked.
  const signals = new EventEmitter();
  const reports = [];
  const calls = [];
  const rows = new Map();
  const sim = {
    daemon: 'test-engine-01',
    endpoint: 'unix:///mock/docker.sock',
    signals,
    rows,
    calls,
    root,
    reports,
    pull: new Set(),
    intercept: (_, next) => next(),
  };
  const roles = (args, role) => args.includes('stdu.role=' + role);
  sim.query = async (args, opts) => {
    assert.ok(Number.isInteger(opts.ms) && opts.ms > 0);
    const rest = args[0] === '--host' ? args.slice(2) : args;
    const [noun, verb] = rest;
    const op = noun === 'info' ? 'info' : noun + ' ' + verb;
    const ref = rest.at(-1);
    const role =
      roles(rest, 'pg') ||
      ref === ids.pg ||
      ref.startsWith('postgres:') ||
      ref.endsWith('-pg')
        ? 'pg'
        : 'redis';
    const req = { op, ref, rest, role, opts };
    calls.push({ op, ref, rest, ms: opts.ms });
    return sim.intercept(req, () => {
      if (op === 'context show') return 'mock';
      if (op === 'context inspect') return sim.endpoint;
      if (op === 'info') return sim.daemon;
      if (op === 'network create') {
        const run = rest
          .find((x) => x.startsWith('stdu.run.id='))
          .slice('stdu.run.id='.length);
        const id = run.replaceAll('-', '').repeat(2);
        sim.net = { id, name: ref, run, task: 'R1-002B', extra: [] };
        return id;
      }
      if (op === 'network inspect') {
        const net = sim.net;
        if (!net || ![net.id, net.name].includes(ref))
          throw missing('network', ref);
        const members = [...rows.entries()]
          .filter(([, r]) => r[12] === net.id && r[7] === 'running')
          .map(([id]) => id)
          .concat(net.extra);
        return [
          net.id,
          net.name,
          'bridge',
          'local',
          net.task,
          net.run,
          'false',
          members.map((id) => id + ',').join(''),
        ].join('|');
      }
      if (op === 'network rm') {
        assert.equal(ref, sim.net.id);
        assert.equal(sim.net.extra.length, 0);
        sim.net = null;
        return ref;
      }
      if (op === 'image inspect') {
        if (sim.pull.has(role)) throw missing('image', ref);
        return (
          images[role] + '|library/' + role + '@sha256:' + 'f'.repeat(64) + ','
        );
      }
      if (op === 'image pull') {
        sim.pull.delete(role);
        return '';
      }
      if (op === 'container create') {
        const get = (k) => rest[rest.indexOf(k) + 1];
        const run = rest
          .find((v) => v.startsWith('stdu.run.id='))
          .split('=')[1];
        const dest = role === 'pg' ? '/var/lib/postgresql' : '/data';
        assert.ok(
          !rest.includes('--rm') &&
            rest.includes('--pull=never') &&
            !rest.includes(password),
        );
        if (role === 'pg') assert.equal(opts.env.POSTGRES_PASSWORD, password);
        assert.equal(get('--network'), sim.net.id);
        rows.set(ids[role], [
          ids[role],
          '/' + get('--name'),
          images[role],
          'R1-002B',
          run,
          role,
          'stdu-r1-002b-runtime-tests',
          'created',
          '',
          'tmpfs:' + dest + ',',
          dest + ',',
          'false',
          sim.net.id,
          sim.net.name + '=' + sim.net.id + ',',
        ]);
        writeFileSync(get('--cidfile'), ids[role]);
        return ids[role];
      }
      if (op === 'container inspect') {
        const row =
          rows.get(ref) || [...rows.values()].find((r) => r[1] === '/' + ref);
        if (!row) throw missing('container', ref);
        return row.join('|');
      }
      if (op === 'container start') {
        rows.get(ref)[7] = 'running';
        return ref;
      }
      if (op === 'container port')
        return rest[2] === ids.pg ? '127.0.0.1:31001' : '127.0.0.1:31002';
      if (op === 'container stop') {
        rows.get(ref)[7] = 'exited';
        return ref;
      }
      if (op === 'container rm') {
        assert.ok(['created', 'exited'].includes(rows.get(ref)[7]));
        rows.delete(ref);
        return ref;
      }
      assert.fail('Unexpected simulated Docker operation: ' + op);
    });
  };
  sim.run = (workload = async (x) => x.quiescent(), extra = {}) =>
    withOwnedContainers({
      root,
      pgPassword: password,
      query: sim.query,
      environment,
      proveFreePort: async (port) => assert.ok([31001, 31002].includes(port)),
      signals,
      report: (m) => reports.push(m),
      workload,
      ...extra,
    });
  sim.latest = () =>
    JSON.parse(
      reports
        .findLast((x) => x.startsWith('R1_002B_RESOURCE_REPORT '))
        .slice('R1_002B_RESOURCE_REPORT '.length),
    );
  sim.actions = () =>
    calls
      .filter((c) => ['container stop', 'container rm'].includes(c.op))
      .map((c) => [c.op, c.ref]);
  return sim;
}
test('exact daemon, image inventory, private ledger, exact ID removal and positive absence (three independent runs)', async (t) => {
  const s = fixture(t);
  const runs = new Set();
  s.pull.add('redis');
  for (let i = 0; i < 3; i++) {
    const l = await s.run(async ({ ports, quiescent }) => {
      assert.deepEqual(ports, [31001, 31002]);
      quiescent();
    });
    assert.equal(l.cleanup, 'CONFIRMED');
    assert.equal(l.target.daemon, 'test-engine-01');
    assert.equal(l.resources.length, 2);
    assert.deepEqual(
      l.resources.map((x) => x.cleanup),
      ['ABSENT', 'ABSENT'],
    );
    assert.ok(l.resources.every((x) => x.intentAt && x.verifiedAbsentAt));
    assert.deepEqual(
      l.images.map((x) => x.id),
      Object.values(images),
    );
    assert.ok(l.images.every((x) => x.retained && x.digests.length));
    assert.deepEqual(l.volumesCreated, []);
    assert.equal(l.network.cleanup, 'ABSENT');
    assert.ok(l.network.id && l.network.verifiedAbsentAt);
    assert.equal(l.storage.cleanup, 'EMPTY_REMOVED');
    assert.equal(l.portEvidence, 'VERIFIED');
    assert.equal(l.images[1].acquisition, i ? 'reused' : 'pulled');
    const stored = readFileSync(
      join(s.root, '.local', 'r1-002b-lab', l.run, 'ledger.json'),
      'utf8',
    );
    assert.deepEqual(JSON.parse(stored), l);
    assert.ok(!stored.includes(password));
    assert.deepEqual(s.actions().slice(-4), [
      ['container stop', ids.redis],
      ['container rm', ids.redis],
      ['container stop', ids.pg],
      ['container rm', ids.pg],
    ]);
    assert.ok(
      s.calls
        .filter((c) => c.op === 'container stop' || c.op === 'container rm')
        .every((c) => c.ms <= (c.op === 'container rm' ? 10000 : 15000)),
    );
    runs.add(l.run);
  }
  assert.equal(runs.size, 3);
  assert.ok(s.rows.size === 0);
});
test('lost create response with private CID: preserve primary failure, remove only confirmed IDs including CREATED', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, role }, next) => {
    if (op === 'container create' && role === 'redis') {
      next();
      throw new Error('lost response');
    }
    return next();
  };
  await assert.rejects(s.run(), /lost response/);
  const l = s.latest();
  assert.equal(l.cleanup, 'CONFIRMED');
  assert.equal(l.resources[1].creation, 'CID_RECOVERED');
  assert.deepEqual(s.actions(), [
    ['container rm', ids.redis],
    ['container stop', ids.pg],
    ['container rm', ids.pg],
  ]);
});
test('lost response without ID: an empty inventory does not imply cleanup; known sibling is cleaned. Restart blocks before a new create', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, role }, next) => {
    if (op === 'container create' && role === 'redis')
      throw new Error('lost response before CID');
    return next();
  };
  await assert.rejects(
    s.run(),
    /lost response before CID.*no daemon-returned ID.*BLOCKED/,
  );
  assert.equal(s.latest().cleanup, 'BLOCKED');
  assert.equal(s.latest().volumesCreated, null);
  assert.deepEqual(s.actions(), [
    ['container stop', ids.pg],
    ['container rm', ids.pg],
  ]);
  const count = s.calls.length;
  await assert.rejects(s.run(), /Unresolved prior/);
  assert.equal(s.calls.length, count);
});
test('private CID and daemon-returned ID conflict: neither identity is destroyed', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, role, rest }, next) => {
    const v = next();
    if (op === 'container create' && role === 'pg')
      writeFileSync(rest[rest.indexOf('--cidfile') + 1], ids.redis);
    return v;
  };
  await assert.rejects(s.run(), /disagree.*BLOCKED/);
  assert.deepEqual(s.actions(), []);
});
test('reused name does not authorize removal of replacement; missing ID is verified on same daemon', async (t) => {
  const s = fixture(t);
  const replacement = 'e'.repeat(64);
  const l = await s.run(async ({ quiescent }) => {
    const row = s.rows.get(ids.redis);
    s.rows.delete(ids.redis);
    const other = [replacement, ...row.slice(1)];
    other[12] = 'other-net';
    s.rows.set(replacement, other);
    quiescent();
  });
  assert.equal(l.cleanup, 'CONFIRMED');
  assert.deepEqual([...s.rows.keys()], [replacement]);
  assert.deepEqual(s.actions(), [
    ['container stop', ids.pg],
    ['container rm', ids.pg],
  ]);
});
for (const [label, index, value] of [
  ['task', 3, 'unowned'],
  ['run', 4, 'another-run'],
  ['ID', 0, 'e'.repeat(64)],
  ['image', 2, images.redis],
  ['bind', 8, 'bind,'],
  ['anonymous volume', 9, 'volume:/data,'],
  ['extra network', 13, 'bridge,foreign,'],
  ['non-disposable state', 7, 'paused'],
]) {
  test(
    'retain on ' + label + ' mismatch; continue independent sibling cleanup',
    async (t) => {
      const s = fixture(t);
      await assert.rejects(
        s.run(async ({ quiescent }) => {
          s.rows.get(ids.pg)[index] = value;
          quiescent();
        }),
        /identity.*BLOCKED/,
      );
      assert.deepEqual(s.actions(), [
        ['container stop', ids.redis],
        ['container rm', ids.redis],
      ]);
      assert.equal(s.latest().resources[0].cleanup, 'UNCONFIRMED');
    },
  );
}
test('target changes: no mutation even when original test failed; errors remain distinct', async (t) => {
  const s = fixture(t);
  await assert.rejects(
    s.run(async ({ quiescent }) => {
      quiescent();
      s.daemon = 'different-daemon';
      throw new Error('original test failed');
    }),
    /original test failed.*Docker target identity changed.*BLOCKED/,
  );
  assert.deepEqual(s.actions(), []);
});
test('explicit not-found from a different/unhealthy daemon is not absence', async (t) => {
  const s = fixture(t);
  let cleaning = false,
    poisoned = false;
  s.intercept = ({ op, ref }, next) => {
    if (poisoned && op === 'info') throw new Error('daemon unavailable');
    if (cleaning && op === 'container inspect' && ref === ids.redis) {
      poisoned = true;
      throw missing('container', ref);
    }
    return next();
  };
  await assert.rejects(
    s.run(async ({ quiescent }) => {
      cleaning = true;
      quiescent();
    }),
    /unavailable.*BLOCKED/,
  );
  assert.deepEqual(s.actions(), []);
});
test('failed stop followed by a confirmed exit may remove, failed stop still running may not', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, ref }, next) => {
    if (op === 'container stop') {
      if (ref === ids.redis) next();
      throw new Error('stop lost');
    }
    return next();
  };
  await assert.rejects(s.run(), /not stopped.*BLOCKED/);
  assert.deepEqual(s.actions(), [
    ['container stop', ids.redis],
    ['container rm', ids.redis],
    ['container stop', ids.pg],
  ]);
  const [pg, redis] = s.latest().resources;
  assert.equal(pg.cleanup, 'UNCONFIRMED');
  assert.equal(redis.cleanup, 'ABSENT');
  assert.equal(redis.stop, 'FAILED');
});
test('failed removal / still present marks failure; new run only reconciles known exact IDs and never removes old resources', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, ref }, next) => {
    if (op === 'container rm' && ref === ids.redis)
      throw new Error('removal denied');
    return next();
  };
  await assert.rejects(s.run(), /still present.*BLOCKED/);
  const actions = s.actions().length;
  await assert.rejects(s.run(), /Prior R1-002B resource retained/);
  assert.equal(s.actions().length, actions);
  const prior = s.latest().run;
  s.rows.delete(ids.redis);
  s.net = null;
  s.intercept = (_, next) => next();
  const next = await s.run();
  assert.notEqual(next.run, prior);
  const l = JSON.parse(
    readFileSync(
      join(s.root, '.local', 'r1-002b-lab', prior, 'ledger.json'),
      'utf8',
    ),
  );
  assert.ok(l.reconciledAt);
  assert.equal(l.cleanup, 'CONFIRMED');
});
for (const what of ['auth', 'malformed', 'wrong-id', 'wrong-kind']) {
  test('post-removal ' + what + ' cannot certify absence', async (t) => {
    const s = fixture(t);
    let removed = false;
    s.intercept = ({ op, ref }, next) => {
      if (op === 'container rm' && ref === ids.redis) {
        const v = next();
        removed = true;
        return v;
      }
      if (op === 'container inspect' && removed && ref === ids.redis) {
        if (what === 'auth') throw new Error('authentication failed');
        if (what === 'malformed') return 'garbled';
        if (what === 'wrong-id') throw missing('container', ids.pg);
        throw missing('image', ids.redis);
      }
      return next();
    };
    await assert.rejects(s.run(), /BLOCKED/);
    assert.equal(s.latest().resources[1].cleanup, 'UNCONFIRMED');
  });
}
for (const signame of ['SIGINT', 'SIGTERM']) {
  test(
    signame + ' cancels new work and cleans exactly once after writer proof',
    async (t) => {
      const s = fixture(t);
      await assert.rejects(
        s.run(async ({ signal, quiescent }) => {
          s.signals.emit(signame);
          s.signals.emit(signame);
          assert.ok(signal.aborted);
          quiescent();
        }),
        new RegExp(signame),
      );
      assert.equal(s.latest().cleanup, 'CONFIRMED');
      assert.equal(s.actions().length, 4);
      assert.equal(s.signals.listenerCount(signame), 0);
    },
  );
}
test('uncertain worker quiescence retains BOTH containers without destructive actions', async (t) => {
  const s = fixture(t);
  await assert.rejects(
    s.run(async () => {
      throw new Error('worker unresolved');
    }),
    /worker unresolved.*quiescent.*BLOCKED/,
  );
  assert.deepEqual(s.actions(), []);
  assert.ok(s.latest().resources.every((r) => r.cleanup === 'UNCONFIRMED'));
});
test('workload deadline causes nonzero result and bounded, verified cleanup', async (t) => {
  const s = fixture(t);
  let expire;
  await assert.rejects(
    s.run(
      async ({ signal, quiescent }) => {
        assert.equal(signal.aborted, false);
        expire();
        assert.equal(signal.aborted, true);
        quiescent();
      },
      {
        armDeadline: (callback, budget) => {
          assert.equal(budget, 720_000);
          expire = callback;
          return () => {};
        },
      },
    ),
    /deadline/,
  );
  assert.equal(s.latest().cleanup, 'CONFIRMED');
});
test('Docker stderr is strictly classified; permission, timeout, empty stdout, mismatched second lines are not absence', () => {
  const text = 'Error response from daemon: No such container: ' + ids.pg;
  assert.deepEqual(absenceMarker({ code: 1, stderr: text, stdout: '' }), {
    kind: 'container',
    ref: ids.pg,
  });
  assert.deepEqual(
    absenceMarker({ code: 1, stderr: 'Error: No such object: ' + ids.redis }),
    { kind: 'object', ref: ids.redis },
  );
  for (const sample of [
    { code: 0, stderr: text },
    { code: 1, killed: true, stderr: text },
    { code: 1, stderr: text + '\npermission denied' },
    { code: 1, stdout: '[]', stderr: '' },
    { code: 1, stderr: 'Cannot connect to daemon' },
    { code: 1, stderr: '' },
  ])
    assert.equal(absenceMarker(sample), null);
  assert.equal(absenceMarker({ code: 1, stderr: text }, true), null);
});
test('worker revalidates exact leases and loopback ports before running migrations', async (t) => {
  const s = fixture(t);
  await s.run(async ({ run, quiescent }) => {
    assert.deepEqual(
      (await workerLease(s.root, run, s.query, environment)).ports,
      [31001, 31002],
    );
    s.intercept = ({ op }, next) =>
      op === 'container port' ? '0.0.0.0:31001' : next();
    await assert.rejects(
      workerLease(s.root, run, s.query, environment),
      /port no longer/,
    );
    quiescent();
  });
  await assert.rejects(
    workerLease(s.root, 'not-a-lease', s.query, environment),
    /Missing.*lease/,
  );
});
test('writer proof requires successful boundary shutdown and owned entry exit; preserves original error', async () => {
  for (const [code, badStop] of [
    [0, false],
    [2, false],
    [2, true],
  ]) {
    let quiescent = false,
      stops = 0;
    const start = () => ({
      entries: [{ exitCode: code, appExitCode: code }],
      failure: Promise.reject(new Error('boundary exited')),
      stop: async () => {
        stops++;
        if (badStop) throw new Error('not quiescent');
      },
    });
    const run = runBoundedChild(
      {},
      new AbortController().signal,
      () => {
        quiescent = true;
      },
      start,
      'linux',
    );
    if (code === 0) await run;
    else
      await assert.rejects(
        run,
        badStop ? /child failed.*not quiescent/ : /child failed/,
      );
    assert.equal(stops, 1);
    assert.equal(quiescent, !badStop);
  }
});
test('pre-existing name is never a disposable resource; local intent did not issue create', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, ref }, next) =>
    op === 'container inspect' && ref.endsWith('-pg')
      ? 'foreign existing'
      : next();
  await assert.rejects(s.run(), /name is not free/);
  assert.deepEqual(s.actions(), []);
  assert.ok(!s.calls.some((x) => x.op === 'container create'));
  assert.equal(s.latest().cleanup, 'CONFIRMED');
  assert.equal(s.latest().network.cleanup, 'ABSENT');
});
test('failed start is still a created container, not a missing or running one', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, ref }, next) => {
    if (op === 'container start' && ref === ids.redis)
      throw new Error('test start failed');
    return next();
  };
  await assert.rejects(s.run(), /start failed/);
  assert.equal(s.latest().cleanup, 'CONFIRMED');
  assert.deepEqual(s.actions(), [
    ['container rm', ids.redis],
    ['container stop', ids.pg],
    ['container rm', ids.pg],
  ]);
});
test('signal during teardown permits only scoped cleanup then exits nonzero', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op }, next) => {
    if (op === 'container stop') s.signals.emit('SIGTERM');
    return next();
  };
  await assert.rejects(s.run(), /SIGTERM/);
  assert.equal(s.latest().workload, 'PASS');
  assert.equal(s.latest().interrupted, true);
  assert.equal(s.latest().cleanup, 'CONFIRMED');
  assert.equal(s.actions().length, 4);
});
test('an active supervisor cannot run twice even though the second caller has the same checkout', async (t) => {
  const s = fixture(t);
  await s.run(async ({ quiescent }) => {
    await assert.rejects(s.run(), /supervisor lock is active or unresolved/);
    quiescent();
  });
  assert.equal(s.actions().length, 4);
});
test('lost response and no CID with a visible matching name: record the candidate as evidence, never remove it', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op, role, rest }, next) => {
    const val = next();
    if (op === 'container create' && role === 'redis') {
      unlinkSync(rest[rest.indexOf('--cidfile') + 1]);
      throw new Error('partial create');
    }
    return val;
  };
  await assert.rejects(
    s.run(),
    /partial create.*no daemon-returned ID.*BLOCKED/,
  );
  const r = s.latest().resources[1];
  assert.equal(r.id, null);
  assert.equal(r.observedCandidateId, ids.redis);
  assert.equal(r.nameObservation, 'MATCHING_INTENT_NOT_AUTHORITY');
  assert.deepEqual(s.actions(), [
    ['container stop', ids.pg],
    ['container rm', ids.pg],
  ]);
});
test('reject nondevelopment and remote endpoints; named pipe profile is local, context overrides DOCKER_HOST', async (t) => {
  const s = fixture(t);
  await assert.rejects(
    s.run(undefined, { environment: { APP_ENV: 'production' } }),
    /non-development/,
  );
  assert.equal(s.calls.length, 0);
  await assert.rejects(
    s.run(undefined, {
      environment: { APP_ENV: 'development', DOCKER_HOST: 'tcp://remote:2376' },
    }),
    /local Docker/,
  );
  assert.ok(!s.calls.some((x) => x.op === 'container create'));
  s.endpoint = 'npipe:////./pipe/dockerDesktopLinuxEngine';
  const l = await s.run(undefined, {
    environment: {
      APP_ENV: 'development',
      DOCKER_CONTEXT: 'mock',
      DOCKER_HOST: 'tcp://remote:2376',
    },
  });
  assert.equal(l.target.endpoint, s.endpoint);
});
test('lost network create records observation without delete by name; future run blocks', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op }, next) => {
    const v = next();
    if (op === 'network create') throw new Error('partial network create');
    return v;
  };
  await assert.rejects(
    s.run(),
    /partial network create.*no daemon-returned ID.*BLOCKED/,
  );
  const n = s.latest().network;
  assert.equal(n.id, null);
  assert.equal(n.observedCandidateId, s.net.id);
  assert.ok(
    !s.calls.some((x) => x.op === 'network rm' || x.op === 'container create'),
  );
});
for (const mismatch of ['foreign endpoint', 'network label']) {
  test(
    'preserve both services and run network when ' + mismatch + ' appears',
    async (t) => {
      const s = fixture(t);
      await assert.rejects(
        s.run(async ({ quiescent }) => {
          if (mismatch === 'network label') s.net.task = 'outside';
          else s.net.extra.push('f'.repeat(64));
          quiescent();
        }),
        /network.*BLOCKED/i,
      );
      assert.deepEqual(s.actions(), []);
      assert.ok(!s.calls.some((x) => x.op === 'network rm'));
    },
  );
}
test('network removal must be verified by exact ID on original daemon', async (t) => {
  const s = fixture(t);
  s.intercept = ({ op }, next) =>
    op === 'network rm' ? 'claimed removed' : next();
  await assert.rejects(s.run(), /Network removal not confirmed.*BLOCKED/);
  assert.equal(s.latest().network.cleanup, 'UNCONFIRMED');
  assert.deepEqual(
    s.latest().resources.map((r) => r.cleanup),
    ['ABSENT', 'ABSENT'],
  );
});
test('failed port release does not terminate any listener or conceal successful exact container/network removal', async (t) => {
  const s = fixture(t);
  await assert.rejects(
    s.run(undefined, {
      proveFreePort: async () => {
        throw new Error('busy');
      },
    }),
    /Loopback port release unverified.*BLOCKED/,
  );
  const l = s.latest();
  assert.equal(l.portEvidence, 'UNCONFIRMED');
  assert.equal(l.network.cleanup, 'ABSENT');
  assert.ok(
    l.resources.every(
      (r) => r.cleanup === 'ABSENT' && r.portReleased === false,
    ),
  );
});
test('synthetic process environment masks inherited credentials, storage, worker flags, proxies and loader settings', () => {
  const inherited = {
    Path: '/synthetic/bin',
    SystemRoot: 'C:/Windows',
    FILE_STORAGE_ROOT: 'outside',
    M46_PDF_POSITIVE: 'unexpected',
    SUPPLIER_INGESTION_TOKEN: 'outside',
    STAFF_DATABASE_URL: 'outside',
    HTTP_PROXY: 'outside',
    NODE_OPTIONS: 'outside',
    CLOUDMERSIVE_TEST_API_KEY: 'outside',
    HOME: '/synthetic/home',
  };
  const redacted = isolatedEnvironment(inherited, {
    APP_ENV: 'development',
    FILE_STORAGE_ROOT: 'private-only',
  });
  for (const key of [
    'M46_PDF_POSITIVE',
    'SUPPLIER_INGESTION_TOKEN',
    'STAFF_DATABASE_URL',
    'HTTP_PROXY',
    'NODE_OPTIONS',
    'CLOUDMERSIVE_TEST_API_KEY',
  ])
    assert.equal({ ...inherited, ...redacted }[key], undefined);
  assert.equal(redacted.Path, inherited.Path);
  assert.equal(redacted.SystemRoot, inherited.SystemRoot);
  assert.equal(redacted.FILE_STORAGE_ROOT, 'private-only');
});
test('worker derives a fresh private file root from the lease; neither an outside sentinel nor an unknown owned file is deleted', async (t) => {
  const s = fixture(t),
    sentinel = join(s.root, 'unrelated-sentinel');
  writeFileSync(sentinel, 'retained');
  await assert.rejects(
    s.run(async ({ run, quiescent }) => {
      const lease = await workerLease(s.root, run, s.query, {
        ...environment,
        FILE_STORAGE_ROOT: s.root,
      });
      assert.equal(
        lease.storage,
        join(s.root, '.local', 'r1-002b-lab', run, 'private-files'),
      );
      writeFileSync(join(lease.storage, 'preserve-evidence'), 'owned-unknown');
      quiescent();
    }),
    /Owned storage retained.*BLOCKED/,
  );
  assert.equal(readFileSync(sentinel, 'utf8'), 'retained');
  const l = s.latest();
  assert.equal(l.storage.cleanup, 'RETAINED');
  assert.equal(
    readFileSync(
      join(
        s.root,
        '.local',
        'r1-002b-lab',
        l.run,
        'private-files',
        'preserve-evidence',
      ),
      'utf8',
    ),
    'owned-unknown',
  );
});
test('outer process-group force / successful status without a positive subreaper receipt is not a quiescence proof', async (t) => {
  const s = fixture(t),
    run = randomUUID(),
    start = () => ({
      entries: [{ exitCode: 0, appExitCode: 0 }],
      failure: Promise.reject(new Error('exited')),
      stop: async () => ({ forced: true }),
    });
  let proof = false;
  await assert.rejects(
    runBoundedChild(
      {},
      new AbortController().signal,
      () => {
        verifiedReceipt(s.root, run);
        proof = true;
      },
      start,
      'linux',
    ),
    /receipt absent/,
  );
  assert.equal(proof, false);
});
const supervisor = fileURLToPath(
  new URL('../../apps/api/scripts/r1_002b_subreaper.py', import.meta.url),
);
for (const [mode, exit] of [
  ['success', 0],
  ['failure', 7],
  ['signal', null],
  ['force', null],
]) {
  test(
    'real Linux subreaper: ' + mode + ' with a detached descendant',
    {
      skip:
        process.platform !== 'linux'
          ? 'Linux-specific kernel proof; Windows uses a Job'
          : false,
      timeout: 15000,
    },
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'stdu-r1-002b-subreaper-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const run = randomUUID(),
        base = join(root, '.local', 'r1-002b-lab'),
        dir = join(base, run),
        ready = join(dir, 'ready');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(base, 'active.lock'), run);
      writeFileSync(
        join(dir, 'ledger.json'),
        JSON.stringify({ run, task: 'R1-002B', workload: 'RUNNING' }),
      );
      // The only processes created are our own short Node fixtures. Even if a
      // supervisor is interrupted during this test, every fixture self-expires.
      const ms = mode === 'force' ? 1800 : 110;
      const child =
        'const fs=require("node:fs");fs.writeFileSync(' +
        JSON.stringify(ready) +
        ',"ready");setTimeout(()=>{},' +
        ms +
        ');';
      const src =
        'const {spawn}=require("node:child_process");' +
        (mode === 'force' ? 'process.on("SIGTERM",()=>{});' : '') +
        'const c=spawn(process.execPath,["-e",' +
        JSON.stringify(child) +
        '],{detached:true,stdio:"ignore"});c.unref();' +
        (exit === null
          ? 'setTimeout(()=>{},3500);'
          : 'process.exitCode=' + exit + ';');
      const controller = new AbortController();
      let receipt;
      const operation = runBoundedChild(
        {
          name: 'R1-002B synthetic Linux ' + mode,
          command: linuxSupervisorPython(supervisor).interpreter,
          args: [
            '-I',
            '-B',
            supervisor,
            root,
            run,
            process.execPath,
            '-e',
            src,
          ],
          quiet: true,
        },
        controller.signal,
        () => {
          receipt = verifiedReceipt(root, run);
        },
      );
      if (exit === null) {
        const deadline = performance.now() + 7000;
        while (!existsSync(ready) && performance.now() < deadline)
          await pause(15);
        assert.ok(
          existsSync(ready),
          'owned synthetic descendant never started',
        );
        controller.abort(new Error('explicit synthetic interruption'));
      }
      if (exit === 0) await operation;
      else
        await assert.rejects(
          operation,
          exit === null ? /synthetic interruption/ : /workload child failed/,
        );
      assert.equal(receipt.quiescent, true);
      assert.equal(receipt.method, 'LINUX_SUBREAPER_ECHILD');
      assert.ok(receipt.adoptedReaped >= 1);
      if (exit !== null) assert.equal(receipt.rootExit, exit);
      if (mode === 'force') {
        assert.equal(receipt.rootExit, -9);
        assert.ok(receipt.signalsSent >= 1);
      }
    },
  );
}
for (const [label, overrides, stopResult, allowed] of [
  ['verified graceful', {}, { forced: false }, true],
  ['verified after escalation', {}, { forced: true }, true],
  ['helper ended before STARTED', { pid: undefined }, { forced: false }, false],
  ['missing active count', { active: undefined }, { forced: false }, false],
  ['active descendants', { active: 1 }, { forced: true }, false],
  ['helper has not closed', { closed: false }, { forced: false }, false],
  ['abnormal helper exit', { exitCode: 1 }, { forced: true }, false],
  ['protocol error', { boundaryError: true }, { forced: false }, false],
  ['missing stop result', {}, undefined, false],
]) {
  test('Windows Job receipt: ' + label, async () => {
    const entry = {
      pid: 123,
      active: 0,
      closed: true,
      exitCode: 0,
      appExitCode: 0,
      ...overrides,
    };
    let proved = false;
    const start = () => ({
      entries: [entry],
      failure: Promise.reject(new Error('worker exit')),
      stop: async () => stopResult,
    });
    const result = runBoundedChild(
      {},
      new AbortController().signal,
      () => {
        proved = true;
      },
      start,
      'win32',
    );
    if (allowed) await result;
    else await assert.rejects(result, /Windows Job empty.*unverified/);
    assert.equal(proved, allowed);
  });
}

test('Linux supervisor uses system Python, never application venv; receipt required before Docker', () => {
  let called = 0;
  const result = linuxSupervisorPython(
    '/synthetic/helper.py',
    (cmd, args, opts) => {
      called++;
      assert.equal(cmd, '/usr/bin/python3');
      assert.deepEqual(args, ['-I', '-B', '/synthetic/helper.py', '--check']);
      assert.equal(opts.timeout, 5000);
      return 'R1_002B_SUBREAPER_READY 3.12.3\n';
    },
  );
  assert.equal(called, 1);
  assert.equal(result.interpreter, '/usr/bin/python3');
  assert.equal(result.version, 'R1_002B_SUBREAPER_READY 3.12.3');
});
for (const [label, sample, category] of [
  [
    'pidfd APIs missing',
    'Kernel child proof unavailable',
    'pidfd/waitid capability unavailable',
  ],
  ['prctl rejected', 'Linux child subreaper unavailable', 'prctl unavailable'],
  [
    'unexpected stderr',
    'arbitrary diagnostic should remain private',
    'interpreter missing, timed out or capability receipt invalid',
  ],
]) {
  test('Linux supervisor fails closed: ' + label, () => {
    assert.throws(
      () =>
        linuxSupervisorPython('/synthetic/helper.py', () => {
          throw Object.assign(new Error('private command detail'), {
            stderr: sample,
          });
        }),
      (error) =>
        error.message.includes(category) &&
        error.message.includes('no Docker resources created') &&
        !error.message.includes('private command detail'),
    );
  });
}
test('Linux supervisor does not accept a generic zero exit without its exact capability receipt', () => {
  assert.throws(
    () => linuxSupervisorPython('/synthetic/helper.py', () => ''),
    /capability receipt invalid.*no Docker resources created/,
  );
});
