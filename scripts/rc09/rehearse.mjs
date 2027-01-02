// An opt-in synthetic rehearsal, not an operator backup/restore utility.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeKey, preflight, encrypt, hash } from './bundle.mjs';
import { temp, child, get, put, names, cleanup } from './storage.mjs';
import {
  Cluster,
  root,
  environment,
  version,
  processCleanupCertain,
  stopCommands,
} from './postgres.mjs';
import {
  witness,
  capture,
  applicationRead,
  certifyReference,
} from './fixture.mjs';
import { schemaDifference } from './schema.mjs';
export const denials = [
  'wrong-key',
  'modified-ciphertext',
  'truncated',
  'missing-dump',
  'missing-config',
  'missing-file',
  'mixed-dump',
  'mixed-config',
  'mixed-file',
  'whole-other-point',
  'duplicate-member',
  'unsafe-name',
  'unexpected-member',
  'foreign-database',
  'foreign-volume',
  'nonempty-volume',
  'nonempty-database',
  'nonempty-routine',
  'nonempty-config',
  'linked-vault-file',
];
async function main() {
  assert.equal(process.platform, 'linux');
  assert(process.getuid() !== 0);
  const [, pgBin, , commit] = process.argv.slice(2);
  assert.deepEqual(process.argv.slice(2), [
    '--pg-bin',
    pgBin,
    '--commit',
    commit,
  ]);
  assert(isAbsolute(pgBin));
  assert.match(commit, /^[0-9a-f]{40}$/);
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), commit);
  assert.equal(
    git('status', '--porcelain', '--untracked-files=no'),
    '',
    'run from a clean checkout',
  );
  const tree = git('rev-parse', 'HEAD^{tree}');
  assert.match(tree, /^[a-f0-9]{40}$/);
  const controller = new AbortController(),
    alive = () => controller.signal.throwIfAborted(),
    abort = () => {
      controller.abort(new Error('interrupted'));
      stopCommands();
    };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  let base,
    vault,
    source,
    target,
    report,
    stopped = true;
  const owned = [];
  try {
    base = temp('run');
    vault = temp('store');
    assert.notEqual(base.path, vault.path);
    const dir = (name) => {
      const d = child(base, name);
      owned.push(d);
      return d;
    };
    const home = dir('home'),
      va = dir('source-a'),
      vb = dir('source-b'),
      ca = dir('config-a'),
      cb = dir('config-b'),
      firstDest = dir('destination'),
      firstConfig = dir('destination-config');
    const env = environment(home),
      id = randomUUID(),
      key = await makeKey();
    assert.equal(key.extractable, false);
    await version(pgBin, env);
    source = new Cluster(base, 'source-pg', pgBin, env, owned);
    target = new Cluster(base, 'target-pg', pgBin, env, owned);
    await source.start();
    alive();
    await source.prepareSource(home);
    const a = await certifyReference(
      source,
      'stdu_a',
      await capture(source, 'stdu_a', va, ca, id, { commit, tree }),
      key,
    );
    alive();
    const b = await certifyReference(
      source,
      'stdu_b',
      await capture(source, 'stdu_b', vb, cb, id, { commit, tree }),
      key,
    );
    assert.notEqual(a.receipt, b.receipt);
    put(vault, 'point-a.enc', await encrypt(a.body, key));
    put(vault, 'point-b.enc', await encrypt(b.body, key));
    assert.deepEqual(names(vault), ['point-a.enc', 'point-b.enc']);
    const valid = get(vault, 'point-a.enc');
    alive();
    await target.start();
    await target.prepareTarget();
    assert.notEqual(source.id, target.id);
    let writes = 0,
      appReads = 0,
      destination = firstDest,
      configDest = firstConfig;
    const passed = [];
    const restore = async (load, k = key, db = target, v = destination) => {
      alive();
      const { manifest, members } = await preflight(load(), k, a.receipt);
      assert(db === target && v === destination, 'foreign destination');
      db.socket.check();
      v.check();
      assert.equal(manifest.source.cluster, source.id);
      assert.notEqual(db.id, manifest.source.cluster);
      assert.deepEqual(
        JSON.parse(await db.targetState()).map(String),
        [db.id, 'stdu_target', '0', '0', '0'],
        'DB not empty/isolated',
      );
      assert.equal(
        await db.schema('stdu_target'),
        db.emptySchema,
        'target schema not pristine',
      );
      assert.deepEqual(manifest.git, { commit, tree });
      assert.deepEqual(manifest.schemaReplay, a.body.manifest.schemaReplay);
      assert.equal(manifest.schemaReplay.toc, manifest.witness.ddl.toc);
      assert.equal(manifest.schemaReplay.entries, manifest.witness.ddl.entries);
      assert.deepEqual(names(v), [], 'volume not empty');
      assert.deepEqual(names(configDest), [], 'config not empty');
      alive();
      // Single write boundary after authentication, closed inventory, pairing
      // and pristine destination guards. Never launch the app on partial state.
      writes++;
      await db.restore(members.get('database.dump'));
      for (const row of manifest.witness.files)
        put(v, row.key, members.get('private/' + row.key));
      put(configDest, 'config.json', members.get('config.json'));
      assert.deepEqual(
        names(v),
        manifest.witness.files.map((x) => x.key).sort(),
      );
      assert.deepEqual(names(configDest), ['config.json']);
      const actual = await witness(db, 'stdu_target');
      if (actual.ddl.ddl !== manifest.schemaReplay.ddl)
        throw Error(
          schemaDifference(
            source.schemaTexts.get('stdu_schema_a'),
            db.schemaTexts.get('stdu_target'),
          ),
        );
      for (const field of Object.keys(a.witness))
        assert.deepEqual(
          actual[field],
          field === 'ddl' ? manifest.schemaReplay : a.witness[field],
          'restored witness mismatch: ' + field,
        );
      for (const row of actual.files)
        assert.equal(hash(get(v, row.key)), row.hash);
      assert(get(configDest, 'config.json').equals(members.get('config.json')));
      alive();
      await applicationRead(v, actual.files, configDest, env);
      appReads = actual.files.length;
    };
    const no = async (label, trial, matcher) => {
      const state = await target.targetState(),
        shape = await target.schema('stdu_target'),
        files = names(destination),
        config = names(configDest),
        before = writes;
      await assert.rejects(trial, matcher);
      alive();
      assert.equal(writes, before);
      assert.equal(await target.targetState(), state);
      assert.equal(await target.schema('stdu_target'), shape);
      assert.deepEqual(names(destination), files);
      assert.deepEqual(names(configDest), config);
      passed.push(label);
    };
    await no('wrong-key', async () => restore(() => valid, await makeKey()), {
      name: 'OperationError',
    });
    await no(
      'modified-ciphertext',
      () => {
        const t = Buffer.from(valid);
        t[t.length - 9] ^= 1;
        return restore(() => t);
      },
      { name: 'OperationError' },
    );
    await no('truncated', () => restore(() => valid.subarray(0, -16)), {
      name: 'OperationError',
    });
    const malformed = async (label, edit, matcher) => {
      const copy = structuredClone(a.body);
      edit(copy.entries);
      const raw = await encrypt(copy, key);
      await no(label, () => restore(() => raw), matcher);
    };
    const pos = (arr, kind) =>
      arr.findIndex(([n]) =>
        kind === 'private' ? n.startsWith('private/') : n === kind,
      );
    const types = [
      ['dump', 'database.dump'],
      ['config', 'config.json'],
      ['file', 'private'],
    ];
    for (const [label, kind] of types)
      await malformed(
        'missing-' + label,
        (arr) => arr.splice(pos(arr, kind), 1),
        /incomplete set/,
      );
    for (const [label, kind] of types)
      await malformed(
        'mixed-' + label,
        (arr) => {
          const i = pos(arr, kind);
          arr[i] = [arr[i][0], b.body.entries[pos(b.body.entries, kind)][1]];
        },
        /member mismatch/,
      );
    await no(
      'whole-other-point',
      () => restore(() => get(vault, 'point-b.enc')),
      /not the selected recovery point/,
    );
    await malformed(
      'duplicate-member',
      (arr) => {
        arr[1] = arr[0];
      },
      /invalid member/,
    );
    await malformed(
      'unsafe-name',
      (arr) => {
        arr[0][0] = '../escape';
      },
      /invalid member/,
    );
    await malformed(
      'unexpected-member',
      (arr) => {
        arr[0][0] = 'extra';
      },
      /invalid member/,
    );
    await no(
      'foreign-database',
      () => restore(() => valid, key, source),
      /foreign destination/,
    );
    await no(
      'foreign-volume',
      () => restore(() => valid, key, target, va),
      /foreign destination/,
    );
    put(destination, 'sentinel', Buffer.from('OWNED CONTROL'));
    await no('nonempty-volume', () => restore(() => valid), /volume not empty/);
    assert.equal(get(destination, 'sentinel').toString(), 'OWNED CONTROL');
    destination.check();
    fs.unlinkSync(join(destination.path, 'sentinel'));
    await target.sql(
      'stdu_target',
      'CREATE TABLE public.rc09_control(n int); INSERT INTO public.rc09_control VALUES (9)',
    );
    await no('nonempty-database', () => restore(() => valid), /DB not empty/);
    assert.equal(
      await target.sql('stdu_target', 'SELECT n FROM public.rc09_control'),
      '9',
    );
    await target.sql('stdu_target', 'DROP TABLE public.rc09_control');
    await target.sql(
      'stdu_target',
      'CREATE FUNCTION public.rc09_control() RETURNS int LANGUAGE sql AS $rc09$ SELECT 1 $rc09$',
    );
    await no(
      'nonempty-routine',
      () => restore(() => valid),
      /target schema not pristine/,
    );
    assert.equal(
      await target.sql('stdu_target', 'SELECT public.rc09_control()'),
      '1',
    );
    await target.sql('stdu_target', 'DROP FUNCTION public.rc09_control()');
    put(configDest, 'sentinel', Buffer.from('OWNED CONFIG'));
    await no('nonempty-config', () => restore(() => valid), /config not empty/);
    assert.equal(get(configDest, 'sentinel').toString(), 'OWNED CONFIG');
    configDest.check();
    fs.unlinkSync(join(configDest.path, 'sentinel'));
    vault.check();
    fs.symlinkSync(join(vault.path, 'point-a.enc'), join(vault.path, 'link'));
    await no('linked-vault-file', () => restore(() => get(vault, 'link')), {
      code: 'ELOOP',
    });
    vault.check();
    fs.unlinkSync(join(vault.path, 'link'));
    assert.deepEqual(passed, denials);
    // Force a real DB transaction failure on an otherwise admitted recovery point.
    // Prove no residue, destroy just the owned failed database, use a fresh DB AND volume.
    const faultBefore = await target.targetState(),
      oidQuery = "SELECT oid FROM pg_database WHERE datname='stdu_target'";
    const oldOid = await target.sql('postgres', oidQuery);
    await target.sql(
      'postgres',
      'ALTER DATABASE stdu_target SET default_transaction_read_only=on',
    );
    await assert.rejects(() => restore(() => valid), /read-only transaction/i);
    assert.equal(await target.targetState(), faultBefore);
    assert.deepEqual(names(destination), []);
    assert.deepEqual(names(configDest), []);
    assert.equal(await target.schema('stdu_target'), target.emptySchema);
    assert.equal(writes, 1);
    assert.equal(await target.sql('postgres', oidQuery), oldOid);
    await target.sql(
      'postgres',
      'DROP DATABASE stdu_target; CREATE DATABASE stdu_target TEMPLATE template0',
    );
    assert.notEqual(await target.sql('postgres', oidQuery), oldOid);
    destination = dir('fresh-destination');
    configDest = dir('fresh-config');
    const start = performance.now();
    await restore(() => get(vault, 'point-a.enc'));
    const syntheticRestoreMs = Math.ceil(performance.now() - start);
    assert.equal(writes, 2);
    assert.equal(appReads, 2);
    // This disposable clone challenges the full-DDL/ACL comparator without
    // modifying the successful restore or either source recovery point.
    await target.sql(
      'postgres',
      'CREATE DATABASE stdu_control TEMPLATE stdu_target',
    );
    const control = await target.schemaShape('stdu_control');
    assert.deepEqual(
      control,
      a.body.manifest.schemaReplay,
      'schema of pristine clone must match recovery point',
    );
    await target.sql(
      'stdu_control',
      "CREATE TYPE public.rc09_probe AS ENUM ('hold')",
    );
    assert.notEqual(
      (await target.schemaShape('stdu_control')).ddl,
      control.ddl,
      'missed additional type',
    );
    await target.sql('stdu_control', 'DROP TYPE public.rc09_probe');
    assert.deepEqual(await target.schemaShape('stdu_control'), control);
    await target.sql(
      'stdu_control',
      'REVOKE SELECT ON public.file_version FROM stdu_runtime',
    );
    assert.equal(
      await target.sql(
        'stdu_control',
        "SELECT has_table_privilege('stdu_runtime','public.file_version','SELECT')",
      ),
      'f',
    );
    assert.notEqual(
      (await target.schemaShape('stdu_control')).ddl,
      control.ddl,
      'missed role ACL change',
    );
    await target.sql('postgres', 'DROP DATABASE stdu_control');

    for (const [db, v, cfg, entry] of [
      ['stdu_a', va, ca, a],
      ['stdu_b', vb, cb, b],
    ]) {
      assert.deepEqual(await witness(source, db), entry.witness);
      for (const r of entry.witness.files)
        assert.equal(hash(get(v, r.key)), r.hash);
      assert.equal(
        hash(get(cfg, 'config.json')),
        entry.body.manifest.index['config.json'].hash,
      );
    }
    report = {
      profile: 'RC09_SYNTHETIC_1',
      commit,
      tree,
      denials: passed,
      applicationOriginals: appReads,
      migrations: a.witness.migrations,
      foreignKeys: a.witness.foreignKeys,
      tables: a.witness.tables,
      revisionLinks: 2,
      independentlyReplayedSchema: true,
      nativeDeparseTextChanged:
        a.witness.ddl.ddl !== a.body.manifest.schemaReplay.ddl,
      schemaMutationRefused: true,
      aclMutationRefused: true,
      schemaEntries: a.witness.ddl.entries,
      postAuthRestoreAttempts: writes,
      successfulRestores: 1,
      failedTargetDiscarded: true,
      syntheticRestoreMs,
      distinctPostgresSystems: true,
      separateLocalStore: true,
      realOffsite: false,
      production: false,
    };
  } finally {
    try {
      for (const pg of [target, source]) {
        try {
          await pg?.stop();
        } catch {
          stopped = false;
        }
      }
      stopped = stopped && processCleanupCertain();
      if (vault && stopped) cleanup(vault);
      if (base && stopped) cleanup(base, owned);
      assert(stopped, 'shutdown not confirmed');
    } finally {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    }
  }
  alive();
  console.log(JSON.stringify({ ...report, cleanup: 'CONFIRMED' }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error('RC09_REFUSED:', e.message);
    process.exitCode = 1;
  });
