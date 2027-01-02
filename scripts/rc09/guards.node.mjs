import { orderToc } from './schema.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import {
  run,
  Cluster,
  environment,
  processCleanupCertain,
} from './postgres.mjs';
import {
  makeKey,
  pack,
  encrypt,
  preflight,
  hash,
  json,
  settings,
} from './bundle.mjs';
import { temp, child, get, put, names, cleanup, LIMIT } from './storage.mjs';
function sample(marker) {
  const payloads = [
    Buffer.from(marker + ' revision one'),
    Buffer.from(marker + ' revision two'),
  ];
  const files = payloads.map((b, i) => ({
    key: hash(marker + i),
    bytes: b.length,
    hash: hash(b),
  }));
  const facts = {
    run: 'test',
    git: {
      commit: hash('commit').slice(0, 40),
      tree: hash('tree').slice(0, 40),
    },
    source: marker,
    snapshot: marker + '-cut',
    witness: { files, ledger: hash('ledger') },
  };
  const config = json({
    v: 1,
    profile: 'RC09_SYNTHETIC',
    run: facts.run,
    source: facts.source,
    snapshot: facts.snapshot,
    settings: settings(facts.git, facts.witness),
  });
  return pack(facts, [
    ['database.dump', Buffer.from(marker + ' dump')],
    ['config.json', config],
    ...payloads.map((b, i) => ['private/' + files[i].key, b]),
  ]);
}
test('non-exportable ephemeral key; same plaintext can round-trip without deterministic ciphertext', async () => {
  const k = await makeKey(),
    a = sample('a');
  assert.equal(k.extractable, false);
  const x = await encrypt(a.body, k),
    y = await encrypt(a.body, k);
  assert(!x.equals(y));
  assert(!x.includes(Buffer.from('revision one')));
  const { members } = await preflight(y, k, a.receipt);
  assert.equal(members.size, 4);
  assert.equal(members.get('database.dump').toString(), 'a dump');
});
test('wrong key, truncation, changed ciphertext/header, complete other recovery point', async () => {
  const k = await makeKey(),
    a = sample('a'),
    b = sample('b'),
    x = await encrypt(a.body, k);
  await assert.rejects(preflight(x, await makeKey(), a.receipt), {
    name: 'OperationError',
  });
  await assert.rejects(preflight(x.subarray(0, -1), k, a.receipt), {
    name: 'OperationError',
  });
  const header = Buffer.from(x);
  header[0] ^= 1;
  await assert.rejects(preflight(header, k, a.receipt), /format/);
  const bad = Buffer.from(x);
  bad[bad.length - 2] ^= 1;
  await assert.rejects(preflight(bad, k, a.receipt), {
    name: 'OperationError',
  });
  await assert.rejects(
    preflight(await encrypt(b.body, k), k, a.receipt),
    /not the selected recovery point/,
  );
});
test('authenticated but incomplete/mixed/extra/duplicate/path-bearing entries never reach a writer', async () => {
  const k = await makeKey(),
    a = sample('a'),
    b = sample('b');
  let calls = 0;
  const reject = async (edit) => {
    const x = structuredClone(a.body);
    edit(x.entries);
    const raw = await encrypt(x, k);
    await assert.rejects(async () => {
      await preflight(raw, k, a.receipt);
      calls++;
    });
  };
  for (let i = 0; i < 4; i++) {
    await reject((r) => r.splice(i, 1));
    await reject((r) => {
      r[i][1] = b.body.entries[i][1];
    });
  }
  for (const name of [
    '../outside',
    '/absolute',
    'private/../outside',
    'private\\bad',
    'extra',
    '__proto__',
  ])
    await reject((r) => {
      r[0][0] = name;
    });
  await reject((r) => r.push(r[0]));
  await reject((r) => {
    r[1] = r[0];
  });
  assert.equal(calls, 0);
});
test('versioned config cannot detach from DB facts even in a sealed fixture', async () => {
  const a = sample('a'),
    k = await makeKey(),
    x = structuredClone(a.body);
  const r = x.entries.find(([n]) => n === 'config.json');
  const cfg = JSON.parse(Buffer.from(r[1], 'base64'));
  cfg.snapshot = 'other';
  const b = json(cfg);
  r[1] = b.toString('base64');
  x.manifest.index['config.json'] = { length: b.length, hash: hash(b) };
  await assert.rejects(
    preflight(await encrypt(x, k), k, hash(json(x.manifest))),
  );
});
test('private reads reject hardlinks/symlinks, permissive modes, oversized/special files and names', () => {
  const a = temp('unit'),
    sub = child(a, 'private'),
    p = (n) => join(sub.path, n);
  try {
    put(sub, 'original', Buffer.from('control'));
    assert.throws(() => put(sub, 'original', Buffer.from('x')), {
      code: 'EEXIST',
    });
    fs.symlinkSync(p('original'), p('sym'));
    assert.throws(() => get(sub, 'sym'), { code: 'ELOOP' });
    fs.linkSync(p('original'), p('hard'));
    assert.throws(() => get(sub, 'hard'), /unsafe private file/);
    fs.unlinkSync(p('hard'));
    fs.chmodSync(p('original'), 0o644);
    assert.throws(() => get(sub, 'original'), /unsafe private file/);
    fs.chmodSync(p('original'), 0o600);
    put(sub, 'large', Buffer.from('x'));
    fs.truncateSync(p('large'), LIMIT + 1);
    assert.throws(() => get(sub, 'large'), /unsafe private file/);
    fs.mkdirSync(p('not-file'));
    assert.throws(() => get(sub, 'not-file'), /unsafe private file/);
    for (const n of ['../other', '/tmp/other', 'a/../b', 'thing\\file'])
      assert.throws(() => get(sub, n));
    assert.equal(get(sub, 'original').toString(), 'control');
  } finally {
    cleanup(a, [sub]);
  }
});
test('cleanup refuses substituted owned directory and leaves the foreign sentinel alone', () => {
  const a = temp('unit'),
    foreign = temp('other'),
    d = child(a, 'held');
  try {
    put(foreign, 'sentinel', Buffer.from('foreign'));
    fs.renameSync(d.path, join(a.path, 'saved'));
    fs.symlinkSync(foreign.path, d.path);
    assert.throws(() => cleanup(a, [d]), /unsafe directory/);
    assert.throws(() => names(d), /unsafe directory/);
    assert.equal(get(foreign, 'sentinel').toString(), 'foreign');
    fs.unlinkSync(d.path);
    fs.renameSync(join(a.path, 'saved'), d.path);
  } finally {
    cleanup(a, [d]);
    cleanup(foreign);
  }
});

test('unapproved adapter, checkout binding or reader byte ceiling refuses even with a matching test receipt', async () => {
  for (const [field, value] of [
    ['storageReader', 'other'],
    ['maxOriginalBytes', 16384],
    ['checkout', 'other'],
  ]) {
    const a = sample('a'),
      k = await makeKey(),
      body = structuredClone(a.body),
      entry = body.entries.find(([n]) => n === 'config.json');
    const config = JSON.parse(Buffer.from(entry[1], 'base64'));
    config.settings[field] = value;
    const bytes = json(config);
    entry[1] = bytes.toString('base64');
    body.manifest.index['config.json'] = {
      length: bytes.length,
      hash: hash(bytes),
    };
    await assert.rejects(
      preflight(await encrypt(body, k), k, hash(json(body.manifest))),
    );
  }
});

test('shutdown cannot certify an already-dead or unexpectedly signaled PostgreSQL', async () => {
  for (const [code, signal] of [
    [1, null],
    [0, null],
    [null, 'SIGKILL'],
  ]) {
    const fake = {
      ready: true,
      owner: {
        p: { exitCode: code, signalCode: signal },
        stop: async () => ({ code, signal }),
      },
    };
    await assert.rejects(
      Cluster.prototype.stop.call(fake),
      /unconfirmed PostgreSQL lifecycle/,
    );
  }
});
test('owned process timeout reaps its child and grandchild before returning', async () => {
  const home = temp('process');
  const path = join(home.path, 'pid');
  try {
    const childScript =
      "const {spawn}=require('node:child_process');const fs=require('node:fs');const p=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.argv[1],String(p.pid),{mode:0o600});setInterval(()=>{},1000);";
    await assert.rejects(
      run(process.execPath, ['-e', childScript, path], environment(home), {
        timeout: 1200,
      }),
      /owned command deadline/,
    );
    const pid = Number(get(home, 'pid').toString());
    assert(Number.isSafeInteger(pid) && pid > 1);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(processCleanupCertain(), true);
  } finally {
    cleanup(home);
  }
});

test('canonical TOC preserves whole entries; no duplicate, malformed or missing IDs or labels', () => {
  const header = '; PostgreSQL archive';
  const lines = [
    '17; 1259 12902 TABLE public parts rc09_admin',
    '38; 0 0 ACL public TABLE parts rc09_admin',
  ];
  const list = orderToc([header, ...lines, ''].join('\n'));
  assert.equal(list.count, 2);
  assert.equal(list.original, lines.join('\n') + '\n');
  assert.equal(list.ordered, lines.reverse().join('\n') + '\n');
  for (const r of [
    '',
    header,
    lines[0] + '\n' + lines[0],
    'bad entry',
    lines[0] + '\n' + lines[0].replace(/^38;/, '40;'),
  ])
    assert.throws(() => orderToc(r));
});
