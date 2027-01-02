import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, run } from './postgres.mjs';
import { get, put, names } from './storage.mjs';
import { hash, json, pack, settings, encrypt, preflight } from './bundle.mjs';
const roleQuery =
  "SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls FROM pg_roles WHERE rolname IN ('stdu_runtime','stdu_catalog_document_scanner') ORDER BY 1";
// Hash every public table's sorted multiset of row hashes (duplicates retained),
// not just the illustrated joins. Sequence data and DDL/ACLs are separate.
const allRows = `SELECT format($cmd$SELECT %1$L || ':' || count(*)::text || ':' || encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h), ''),'UTF8')),'hex') FROM (SELECT encode(sha256(convert_to(row_to_json(r)::text,'UTF8')),'hex') AS h FROM %2$I.%3$I r) t$cmd$,c.relname,n.nspname,c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname
\\gexec`;
const sequenceState = `SELECT format($cmd$SELECT %1$L || ':' || last_value::text || ':' || is_called::text FROM %2$I.%3$I$cmd$,c.relname,n.nspname,c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname
\\gexec`;
const inventory = `SELECT coalesce(json_agg(row_to_json(q) ORDER BY q.version),'[]') FROM
(SELECT o.id::text AS object,o.owner_staff_user_id::text AS owner,o.visibility,v.number AS version,
v.id::text AS id,v.storage_key AS key,encode(v.sha256,'hex') AS hash,v.size_bytes::int AS bytes,
v.safety_state AS safety,v.created_by_user_id::text AS creator,l.id::text AS link,l.seller_legal_entity_id::text AS seller,
l.visibility AS link_visibility,s.state AS seller_state,u.state AS owner_state
FROM file_version v JOIN file_object o ON v.file_object_id=o.id
JOIN file_link l ON (l.file_version_id,l.file_object_id)=(v.id,o.id)
JOIN seller_legal_entity s ON s.id=l.seller_legal_entity_id
JOIN staff_user u ON u.id=o.owner_staff_user_id) q`;
export async function witness(pg, db) {
  const files = JSON.parse(await pg.sql(db, inventory));
  const ledger = await pg.sql(
    db,
    "SELECT migration_name||':'||checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name",
  );
  const path = join(root, 'apps/api/prisma/migrations');
  const expected = readdirSync(path, { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((x) => x.name)
    .sort()
    .map((n) => n + ':' + hash(readFileSync(join(path, n, 'migration.sql'))))
    .join('\n');
  assert.equal(ledger, expected, 'migration ledger differs from checkout');
  const fk = await pg.sql(
    db,
    "SELECT c.conrelid::regclass::text||':'||c.conname||':'||c.convalidated FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname='public' ORDER BY 1",
  );
  const rows = await pg.sql(db, allRows),
    seq = await pg.sql(db, sequenceState),
    ddl = await pg.schemaShape(db);
  assert(rows.includes('file_version:2:') && rows.split('\n').length >= 40);
  const memberships = await pg.sql(
    db,
    "SELECT a.rolname,b.rolname,g.rolname,m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m JOIN pg_roles a ON a.oid=m.roleid JOIN pg_roles b ON b.oid=m.member JOIN pg_roles g ON g.oid=m.grantor WHERE a.rolname IN ('stdu_runtime','stdu_catalog_document_scanner') OR b.rolname IN ('stdu_runtime','stdu_catalog_document_scanner') ORDER BY 1,2,3",
  );
  assert.equal(memberships, '', 'unexpected fixture role membership');
  const scanner = await pg.sql(
    db,
    `SET ROLE stdu_catalog_document_scanner; DO $rc09$ BEGIN BEGIN PERFORM 1 FROM public.file_version LIMIT 1; RAISE EXCEPTION 'forbidden scanner read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $rc09$; SELECT current_user;`,
  );
  assert.equal(scanner, 'stdu_catalog_document_scanner');
  const acl = await pg.sql(
    db,
    roleQuery +
      "; SELECT grantee||':'||table_name||':'||privilege_type FROM information_schema.role_table_grants WHERE grantee IN ('stdu_runtime','stdu_catalog_document_scanner') AND table_schema='public' ORDER BY 1",
  );
  const roleRead = await pg.sql(
    db,
    `SET ROLE stdu_runtime;
    DO $$ BEGIN BEGIN DELETE FROM public.file_version WHERE false; RAISE EXCEPTION 'forbidden DELETE allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;
    SELECT current_user||':'||count(*)||':'||has_table_privilege(current_user,'public.file_version','DELETE') FROM public.file_version;`,
  );
  assert.equal(roleRead, 'stdu_runtime:2:false');
  assert(acl.includes('stdu_runtime:file_version:SELECT'));
  assert(!fk.includes(':false') && fk.split('\n').length >= 100);
  return {
    files,
    roleRead,
    scanner,
    ddl,
    allRows: hash(rows),
    tables: rows.split('\n').length,
    sequences: hash(seq),
    memberships: hash(memberships),
    ledger: hash(ledger),
    migrations: ledger.split('\n').length,
    fk: hash(fk),
    foreignKeys: fk.split('\n').length,
    acl: hash(acl),
  };
}
// Interpolation is exclusively of locally generated UUIDs, hex and integers.
// No external text, paths or DB values are ever used to construct seed SQL.
const seed = (s, v) =>
  s.replace(/~([A-Za-z]+)~/g, (_, n) => {
    assert.match(String(v[n]), /^[a-f0-9-]+$/);
    return v[n];
  });
export async function capture(pg, db, volume, configVolume, runId, git) {
  const v = {
    who: randomUUID(),
    seller: randomUUID(),
    object: randomUUID(),
    snap: randomUUID(),
  };
  const sql = [
    seed(
      `BEGIN;
    INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state,blocked_at) VALUES('~who~','invalid@example.invalid','invalid@example.invalid','Synthetic blocked user','$argon2id$DISABLED','BLOCKED',now());
    INSERT INTO seller_legal_entity(id,display_name,kind,state) VALUES('~seller~','Synthetic owner','OOO','DRAFT');
    INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state,version) VALUES('~object~','~who~','Synthetic private object','PRIVATE','ACTIVE',2);`,
      v,
    ),
  ];
  const keys = [];
  for (const n of [1, 2]) {
    const b = Buffer.from('FIXTURE ONLY ' + v.snap + ' revision ' + n + '\n'),
      k = randomBytes(32).toString('hex');
    put(volume, k, b);
    keys.push(k);
    sql.push(
      seed(
        `INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id)
      VALUES('~id~','~object~',~n~,'~k~',decode('~hash~','hex'),~size~,'text/plain','synthetic.txt','UNCHECKED','~who~');
      INSERT INTO file_link(id,file_object_id,file_version_id,seller_legal_entity_id,visibility,created_by_user_id) VALUES('~link~','~object~','~id~','~seller~','PRIVATE','~who~');`,
        {
          ...v,
          n,
          k,
          id: randomUUID(),
          link: randomUUID(),
          hash: hash(b),
          size: b.length,
        },
      ),
    );
  }
  await pg.sql(db, sql.join('\n') + '\nCOMMIT;');
  const w = await witness(pg, db);
  assert.deepEqual(names(volume), keys.sort());
  assert.equal(w.files.length, 2);
  for (const [i, r] of w.files.entries())
    assert(
      r.version === i + 1 &&
        r.object === v.object &&
        r.owner === v.who &&
        r.creator === v.who &&
        r.seller === v.seller &&
        r.visibility === 'PRIVATE' &&
        r.link_visibility === 'PRIVATE' &&
        r.safety === 'UNCHECKED' &&
        r.owner_state === 'BLOCKED' &&
        r.seller_state === 'DRAFT',
    );
  // Quiescent: private socket, sole owner, no application/background writer.
  const snapshot = JSON.parse(
    await pg.sql(
      db,
      seed(
        "SELECT json_build_object('id','~snap~','cut',clock_timestamp(),'pg',pg_current_snapshot()::text,'peers',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()))",
        v,
      ),
    ),
  );
  assert.equal(snapshot.peers, 0);
  const dump = await pg.dump(db);
  assert.equal(dump.subarray(0, 5).toString(), 'PGDMP');
  assert.deepEqual(await witness(pg, db), w);
  const source = { cluster: pg.id, database: db };
  put(
    configVolume,
    'config.json',
    json({
      v: 1,
      profile: 'RC09_SYNTHETIC',
      run: runId,
      source,
      snapshot,
      settings: settings(git, w),
    }),
  );
  const entries = [
    ['database.dump', dump],
    ['config.json', get(configVolume, 'config.json')],
  ];
  for (const r of w.files) {
    const b = get(volume, r.key);
    assert.equal(hash(b), r.hash);
    assert.equal(b.length, r.bytes);
    entries.push(['private/' + r.key, b]);
  }
  return {
    ...pack({ run: runId, git, source, snapshot, witness: w }, entries),
    witness: w,
  };
}
export async function certifyReference(pg, db, point, key) {
  // Authenticate the entire original package before native SQL is rendered or
  // a reference database is created. The final package retains the exact same
  // members; its separate trusted receipt also binds both schema witnesses.
  const verified = await preflight(
    await encrypt(point.body, key),
    key,
    point.receipt,
  );
  assert.deepEqual(verified.manifest.source, { cluster: pg.id, database: db });
  const schemaReplay = await pg.schemaReplayReference(
    db,
    verified.members.get('database.dump'),
    verified.manifest.witness.ddl,
  );
  const manifest = { ...verified.manifest, schemaReplay };
  return {
    body: { manifest, entries: point.body.entries },
    receipt: hash(json(manifest)),
    witness: point.witness,
  };
}
export async function applicationRead(dest, rows, config, env) {
  dest.check();
  const cfg = JSON.parse(get(config, 'config.json'));
  assert.equal(cfg.settings.namespace, 'originals');
  const out = await run(
    process.execPath,
    [
      '--import',
      join(root, 'node_modules/tsx/dist/loader.mjs'),
      join(root, 'scripts/rc09/read-original.ts'),
    ],
    {
      ...env,
      FILE_STORAGE_ROOT: dest.path,
      TSX_TSCONFIG_PATH: join(root, 'apps/api/tsconfig.json'),
      TSX_DISABLE_CACHE: '1',
    },
    { cwd: root, input: json({ settings: cfg.settings, rows }) },
  );
  assert.equal(out.toString().trim(), 'RC09_APPLICATION_ORIGINALS_READ=2');
}
