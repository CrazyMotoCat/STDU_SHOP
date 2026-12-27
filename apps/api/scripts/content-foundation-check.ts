import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
import { StaffService } from '../src/staff/staff.service.js';
import type { PrismaDatabase } from '../src/database/database.module.js';
import type { AuditService } from '../src/audit/audit.service.js';
import type { StaffRequest } from '../src/identity/request.js';
import { CONTENT_AUDIT_ACTIONS } from '../src/audit/content-compat.js';
import { CATALOG_DOCUMENT_AUDIT_ACTIONS } from '../src/audit/catalog-document-compat.js';
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_ENTITY_TYPES,
} from '../src/audit/admin-audit-projection.js';

const required = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error('Missing isolated test setting ' + key);
  return value;
};
const runId = required('R1_018_RUNTIME_ID');
const zone = required('R1_018_RUNTIME_ZONE');
const runDir = required('R1_018_LAB_RUN_DIR');
if (
  process.env.R1_018_RUNTIME_TEST !== '1' ||
  process.env.R1_018_FOUNDATION_TEST !== '1' ||
  !/^[a-f0-9]{12,32}$/.test(runId) ||
  !['UTC', 'Asia/Vladivostok'].includes(zone)
)
  throw new Error('Explicit owned foundation fixture opt-in required.');
const expectedRunDir = '/workspace/shared/stdu-r1-018-lab/runs/run-' + runId;
if (runDir !== expectedRunDir || (await realpath(runDir)) !== expectedRunDir)
  throw new Error('Refusing non-owned foundation evidence path');
const dbName = 'stdu_r1_018_test_' + runId;
function safeUrl(key: string, role: string) {
  const raw = required(key);
  const url = new URL(raw);
  assert.equal(url.hostname, '127.0.0.1');
  assert(url.port);
  assert.equal(url.pathname, '/' + dbName);
  assert.equal(url.username, role);
  assert(
    !url.search &&
      !url.hash &&
      ['postgres:', 'postgresql:'].includes(url.protocol),
  );
  return { raw, url };
}
const ownerConfig = safeUrl('MIGRATION_DATABASE_URL', 'lab_owner');
const runtimeConfig = safeUrl('STAFF_DATABASE_URL', 'stdu_runtime');
assert.equal(ownerConfig.url.port, runtimeConfig.url.port);
const owner = new Client({
  connectionString: ownerConfig.raw,
  application_name: 'content-foundation-owner',
});
const runtime = new Client({
  connectionString: runtimeConfig.raw,
  application_name: 'content-foundation-runtime',
});
const fallback = () => '';
const bootstrap = '10000000-0000-4000-8000-000000000001';
const checkpoint = resolve(runDir, 'content-foundation-pre.json');
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

async function identity(client: Client, role: string) {
  const info = (
    await client.query(
      "SELECT current_database() AS database,current_user AS role,host(inet_server_addr()) AS addr,inet_server_port() AS port,current_setting('TimeZone') AS zone",
    )
  ).rows[0];
  assert.deepEqual(info, {
    database: dbName,
    role,
    addr: '127.0.0.1',
    port: Number(ownerConfig.url.port),
    zone,
  });
}
async function ownerMarker() {
  await identity(owner, 'lab_owner');
  assert.deepEqual(
    (await owner.query('SELECT run_id FROM r1_018_test_guard.lab_identity'))
      .rows,
    [{ run_id: runId }],
  );
}
const tables = [
  'staff_user',
  'staff_session',
  'role',
  'user_role',
  'role_permission',
  'permission',
  'brand',
  'category',
  'catalog_product',
  'catalog_product_revision',
  'file_object',
  'file_version',
  'audit_event',
] as const;
async function oldSnapshot() {
  const hashes: Record<string, { count: number; sha256: string }> = {};
  for (const t of tables) {
    // Static finite table list; no caller-supplied SQL identifiers.
    const rows = (
      await owner.query<{ row: string }>(
        `SELECT row_to_json(t)::text AS row FROM ${t} t ${t === 'permission' ? "WHERE code NOT LIKE 'content.%'" : ''} ORDER BY row_to_json(t)::text COLLATE "C"`,
      )
    ).rows;
    hashes[t] = {
      count: rows.length,
      sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    };
  }
  return hashes;
}
async function seedOld() {
  assert.equal(
    (
      await owner.query(
        "SELECT to_regclass('public.content_page') IS NULL AS absent",
      )
    ).rows[0].absent,
    true,
  );
  const target = randomUUID(),
    forced = randomUUID(),
    brand = randomUUID(),
    category = randomUUID(),
    product = randomUUID(),
    revision = randomUUID(),
    file = randomUUID();
  const email = `fixture-${runId}@example.invalid`,
    other = `forced-${runId}@example.invalid`;
  const hash = await new IdentityCrypto().hashPassword(
    'Synthetic R1-018 foundation credential.',
    email,
  );
  const otherHash = await new IdentityCrypto().hashPassword(
    'Synthetic forced fixture credential.',
    other,
  );
  await owner.query('BEGIN');
  try {
    await owner.query(
      "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,password_change_required,state) VALUES($1,$2,$2,'Synthetic target',$3,false,'ACTIVE'),($4,$5,$5,'Synthetic forced',$6,true,'ACTIVE')",
      [target, email, hash, forced, other, otherHash],
    );
    await owner.query(
      'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$3),($2,$3)',
      [target, forced, bootstrap],
    );
    for (let i = 0; i < 2; i++)
      await owner.query(
        "INSERT INTO staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at) VALUES($1,$2,$3,1,clock_timestamp()+interval '1 hour',clock_timestamp())",
        [randomUUID(), target, randomBytes(32)],
      );
    await owner.query(
      "INSERT INTO brand(id,slug,name,state) VALUES($1,$2,'Synthetic old brand','ACTIVE')",
      [brand, 'r1-018-fixture-brand-' + runId],
    );
    await owner.query(
      "INSERT INTO category(id,slug,name,state) VALUES($1,$2,'Synthetic old category','ACTIVE')",
      [category, 'r1-018-fixture-category-' + runId],
    );
    await owner.query(
      "INSERT INTO catalog_product(id,brand_id,original_part_number,slug,publication_state,current_draft_revision_id) VALUES($1,$2,$3,$4,'DRAFT',$5)",
      [
        product,
        brand,
        'TEST-' + runId,
        'r1-018-fixture-product-' + runId,
        revision,
      ],
    );
    await owner.query(
      "INSERT INTO catalog_product_revision(id,product_id,revision_no,brand_id,category_id,state,display_name,brand_name_snapshot,brand_slug_snapshot,category_name_snapshot,category_slug_snapshot,original_part_number_snapshot,created_by_user_id) VALUES($1,$2,1,$3,$4,'DRAFT','Synthetic old product','Synthetic old brand',$5,'Synthetic old category',$6,$7,$8)",
      [
        revision,
        product,
        brand,
        category,
        'r1-018-fixture-brand-' + runId,
        'r1-018-fixture-category-' + runId,
        'TEST-' + runId,
        target,
      ],
    );
    await owner.query(
      "INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state) VALUES($1,$2,'Synthetic private metadata','PRIVATE','ACTIVE')",
      [file, target],
    );
    await owner.query(
      "INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id) VALUES($1,$2,1,$3,$4,0,'application/pdf','synthetic.pdf','UNCHECKED',$5)",
      [
        randomUUID(),
        file,
        randomBytes(32).toString('hex'),
        randomBytes(32),
        target,
      ],
    );
    await owner.query(
      "INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,'catalog.reference.changed','Brand',$3,'SUCCESS',NULL,$4,$5::jsonb)",
      [
        randomUUID(),
        target,
        brand,
        randomUUID(),
        JSON.stringify({ changedFields: ['name'], version: 1 }),
      ],
    );
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  const snapshots = await oldSnapshot();
  await writeFile(
    checkpoint,
    JSON.stringify({ target, forced, snapshots }),
    'utf8',
  );
  console.log(
    'PASS populated synthetic prior staff/session/role/catalog draft/file metadata/audit fixtures recorded before content migration',
  );
}
async function count(sql: string, params: unknown[] = []) {
  return Number((await owner.query(sql, params)).rows[0].n);
}
function cliArgs(target: string, proof: string) {
  return [
    '--target-user-id',
    target,
    '--expected-target-ref',
    required('STDU_CONTENT_TARGET_REF'),
    '--expected-endpoint',
    '127.0.0.1:' + ownerConfig.url.port,
    '--expected-database',
    dbName,
    '--expected-role',
    'stdu_runtime',
    '--owner-approval-ref',
    proof,
    '--operator',
    'r1-018-foundation-test',
  ];
}
async function cli(args: string[], proof: string) {
  return await new Promise<{ code: number; out: string }>((accept, reject) => {
    execFile(
      process.execPath,
      [resolve(repoRoot, 'scripts/content-permissions.mjs'), ...args],
      {
        cwd: repoRoot,
        env: process.env,
        timeout: 30000,
        maxBuffer: 16000,
      },
      (error, stdout, stderr) => {
        const out = stdout + stderr;
        if (
          out.includes(proof) ||
          out.includes(runtimeConfig.raw) ||
          out.includes(ownerConfig.raw)
        )
          return reject(new Error('CLI logged sensitive reference or URL'));
        accept({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          out,
        });
      },
    );
  });
}
async function state(target: string) {
  const u = (
    await owner.query(
      'SELECT version,auth_version,extract(epoch from updated_at)::text AS updated_epoch FROM staff_user WHERE id=$1',
      [target],
    )
  ).rows[0];
  const sessions = (
    await owner.query(
      'SELECT id,revocation_reason,extract(epoch from revoked_at)::text AS revoked_epoch FROM staff_session WHERE staff_user_id=$1 ORDER BY id',
      [target],
    )
  ).rows;
  const granted = await count(
    "SELECT count(*) AS n FROM role_permission rp JOIN permission p ON rp.permission_id=p.id WHERE p.code LIKE 'content.%'",
  );
  const initSuccess = await count(
    "SELECT count(*) AS n FROM audit_event WHERE action='content.permissions.initialized' AND outcome='SUCCESS'",
  );
  return { u, sessions, granted, initSuccess };
}
async function tx(client: Client, fn: () => Promise<void>) {
  await client.query('BEGIN');
  try {
    await fn();
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(fallback);
    throw error;
  }
}
const payload = {
  kind: 'ARTICLE',
  title: 'Synthetic technical article',
  description: 'Synthetic description',
  sortOrder: 1,
  seoTitle: null,
  seoDescription: null,
  introduction: 'Intro',
  explanation: 'Explanation',
  conclusions: 'Conclusions',
  recommendations: [],
};
async function audit(
  client: Client,
  actor: string,
  page: string,
  action: string,
  reason: string,
  changes: unknown,
  request = randomUUID(),
) {
  await client.query(
    "INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'ContentPage',$4,'SUCCESS',$5,$6,$7::jsonb)",
    [
      randomUUID(),
      actor,
      action,
      page,
      reason,
      request,
      JSON.stringify(changes),
    ],
  );
}
async function createPage(
  actor: string,
  page: string,
  rev: string,
  slug: string,
  data = payload,
) {
  await runtime.query(
    "INSERT INTO content_page(id,kind,slug,latest_revision_id,current_draft_revision_id) VALUES($1,'ARTICLE',$2,$3,$3)",
    [page, slug, rev],
  );
  await runtime.query(
    "INSERT INTO content_revision(id,page_id,revision_no,schema_version,payload,sort_order,source_reference,author_staff_user_id) VALUES($1,$2,1,1,$3::jsonb,1,'TEST.SOURCE',$4)",
    [rev, page, JSON.stringify(data), actor],
  );
  const changedFields = [
    ...Object.keys(data).filter((x) => x !== 'kind'),
    'sourceReference',
  ].sort();
  await audit(runtime, actor, page, 'content.page.created', 'DRAFT_CREATED', {
    version: 1,
    revisionId: rev,
    state: 'DRAFT_ONLY',
    changedFields,
  });
}
async function checkPost() {
  const saved = JSON.parse(await readFile(checkpoint, 'utf8')) as {
    target: string;
    forced: string;
    snapshots: Awaited<ReturnType<typeof oldSnapshot>>;
  };
  assert.deepEqual(await oldSnapshot(), saved.snapshots);
  console.log(
    'PASS exact populated pre/post old-row counts and hashes (13 legacy tables; old permission rows only)',
  );
  const { target, forced } = saved;
  assert.equal(await count('SELECT count(*) AS n FROM content_page'), 0);
  assert.equal(
    await count(
      "SELECT count(*) AS n FROM permission WHERE code LIKE 'content.%'",
    ),
    3,
  );
  assert.equal(
    await count(
      "SELECT count(*) AS n FROM role_permission rp JOIN permission p ON p.id=rp.permission_id WHERE p.code LIKE 'content.%'",
    ),
    0,
  );
  await runtime.connect();
  await identity(runtime, 'stdu_runtime');
  const grants = (
    await runtime.query(
      "SELECT (has_table_privilege(current_user,'content_page','SELECT') AND has_table_privilege(current_user,'content_page','INSERT') AND has_table_privilege(current_user,'content_page','UPDATE')) root_write,has_table_privilege(current_user,'content_page','DELETE,TRUNCATE') root_delete,(has_table_privilege(current_user,'content_revision','SELECT') AND has_table_privilege(current_user,'content_revision','INSERT')) revision_append,has_table_privilege(current_user,'content_revision','UPDATE,DELETE,TRUNCATE') revision_write,(has_table_privilege(current_user,'content_publication_decision','SELECT') AND has_table_privilege(current_user,'content_publication_decision','INSERT')) decision_append,has_table_privilege(current_user,'content_publication_decision','UPDATE,DELETE,TRUNCATE') decision_write,has_schema_privilege(current_user,'r1_018_test_guard','USAGE') marker_access",
    )
  ).rows[0];
  assert.deepEqual(grants, {
    root_write: true,
    root_delete: false,
    revision_append: true,
    revision_write: false,
    decision_append: true,
    decision_write: false,
    marker_access: false,
  });
  const proof = 'TEST.OWNER.PROOF-' + runId;
  const before = await state(target);
  const unattachedRole = randomUUID();
  await assert.rejects(
    tx(runtime, async () => {
      await runtime.query(
        "INSERT INTO audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'OPERATOR','synthetic-test','content.permissions.initialized','Role',$2,'SUCCESS','OWNER_APPROVED',$3,$4::jsonb)",
        [
          randomUUID(),
          unattachedRole,
          randomUUID(),
          JSON.stringify({
            targetUserId: target,
            roleId: unattachedRole,
            permissionCodes: [
              'content.pages.read',
              'content.pages.write',
              'content.pages.publish',
            ],
            approvalReferenceSha256: '0'.repeat(64),
            version: 2,
            revokedSessionCount: 0,
          }),
        ],
      );
    }),
  );
  assert.deepEqual(await state(target), before);

  const wrong = await cli(
    cliArgs(target, proof).map((v) =>
      v === '127.0.0.1:' + ownerConfig.url.port ? '127.0.0.1:1' : v,
    ),
    proof,
  );
  assert.notEqual(wrong.code, 0);
  assert(wrong.out.includes('TARGET_NOT_ELIGIBLE'));
  assert.deepEqual(await state(target), before);
  const forcedDenied = await cli(cliArgs(forced, proof), proof);
  assert.notEqual(forcedDenied.code, 0);
  assert(forcedDenied.out.includes('TARGET_NOT_ELIGIBLE'));
  assert.deepEqual(await state(target), before);
  for (const fault of [
    'content.permissions.initialized',
    'staff.sessions.revoked',
  ]) {
    await owner.query(`CREATE FUNCTION public.r1_018_fail_test_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
     IF NEW.action='${fault}' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END IF; RETURN NEW; END; $$`);
    await owner.query(
      'CREATE TRIGGER r1_018_fail_test BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION public.r1_018_fail_test_audit()',
    );
    try {
      const fail = await cli(cliArgs(target, proof), proof);
      assert.notEqual(fail.code, 0);
      assert(fail.out.includes('AUDIT_UNAVAILABLE'));
      assert.deepEqual(await state(target), before);
    } finally {
      await owner.query('DROP TRIGGER r1_018_fail_test ON audit_event');
      await owner.query('DROP FUNCTION public.r1_018_fail_test_audit()');
    }
  }
  const beforeEpoch = Number(
    (await owner.query('SELECT extract(epoch from clock_timestamp()) AS epoch'))
      .rows[0].epoch,
  );
  const race = await Promise.all([
    cli(cliArgs(target, proof), proof),
    cli(cliArgs(target, proof), proof),
  ]);
  assert.equal(race.filter((x) => x.code === 0).length, 1);
  assert(
    race.find((x) => x.code !== 0)?.out.includes('INITIAL_GRANT_ALREADY_USED'),
  );
  const afterEpoch = Number(
    (await owner.query('SELECT extract(epoch from clock_timestamp()) AS epoch'))
      .rows[0].epoch,
  );
  const after = await state(target);
  assert.equal(after.u.version, before.u.version + 1);
  assert.equal(after.u.auth_version, before.u.auth_version + 1);
  assert.equal(after.granted, 3);
  assert.equal(after.initSuccess, 1);
  assert.equal(after.sessions.length, 2);
  for (const s of after.sessions) {
    assert.equal(s.revocation_reason, 'ROLE_ASSIGNED');
    assert.equal(s.revoked_epoch, after.u.updated_epoch);
    assert(
      Number(s.revoked_epoch) >= beforeEpoch &&
        Number(s.revoked_epoch) <= afterEpoch,
    );
  }
  const event = (
    await owner.query(
      "SELECT request_id,changes FROM audit_event WHERE action='content.permissions.initialized' AND outcome='SUCCESS'",
    )
  ).rows[0];
  assert.equal(
    event.changes.approvalReferenceSha256,
    createHash('sha256').update(proof).digest('hex'),
  );
  const newRoleId = event.changes.roleId;
  for (const [table, column] of [
    ['role', 'id'],
    ['role_permission', 'role_id'],
    ['user_role', 'role_id'],
  ] as const) {
    const rows = (
      await owner.query<{ row: string }>(
        `SELECT row_to_json(t)::text AS row FROM ${table} t WHERE ${column}<>$1 ORDER BY row_to_json(t)::text COLLATE "C"`,
        [newRoleId],
      )
    ).rows;
    assert.deepEqual(
      {
        count: rows.length,
        sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
      },
      saved.snapshots[table],
    );
  }
  assert.deepEqual(event.changes.permissionCodes, [
    'content.pages.read',
    'content.pages.write',
    'content.pages.publish',
  ]);
  const revoke = (
    await owner.query(
      "SELECT changes FROM audit_event WHERE action='staff.sessions.revoked' AND request_id=$1 AND outcome='SUCCESS'",
      [event.request_id],
    )
  ).rows;
  assert.deepEqual(revoke, [{ changes: { targetUserId: target, count: 2 } }]);
  console.log(
    'PASS exact CLI target/forced denial, both atomic audit failures, two contenders one SUCCESS, 3 grants, native same-instant epoch auth/version and two session revocations',
  );

  const textTests: [string, boolean, boolean][] = [
    ['abc\u0085\u009f', true, true],
    ['\u0085\uFEFF', true, false],
    ['\u0085\uFEFF', false, true],
    ['abc\x7f', true, false],
    ['http:item', true, false],
    ['[x](fake)', true, false],
    ['[x]: thing', true, false],
  ];
  for (const [text, nonblank, expected] of textTests)
    assert.equal(
      (
        await runtime.query(
          'SELECT public.content_json_text(to_jsonb($1::text),100,$2) AS valid',
          [text, nonblank],
        )
      ).rows[0].valid,
      expected,
    );
  assert.equal(
    (
      await runtime.query(
        "SELECT public.content_audit_event_valid('content.permissions.initialized','SUCCESS','OWNER_APPROVED', jsonb_build_object('targetUserId',$1::text,'roleId',$2::text,'permissionCodes','[\"content.pages.read\",\"content.pages.write\",\"content.pages.publish\"]'::jsonb,'approvalReferenceSha256',repeat('1',64)::numeric,'version',2,'revokedSessionCount',0)) AS valid",
        [target, randomUUID()],
      )
    ).rows[0].valid,
    false,
  );
  const page = randomUUID(),
    rev = randomUUID();
  const invalid = (fn: () => Promise<void>) => assert.rejects(tx(runtime, fn));
  await invalid(() =>
    createPage(target, randomUUID(), randomUUID(), 'catalog'),
  );
  await invalid(() => createPage(target, randomUUID(), randomUUID(), 'design'));
  await invalid(() =>
    createPage(target, randomUUID(), randomUUID(), 'bad-' + runId, {
      ...payload,
      title: 'http:item',
    }),
  );
  await tx(runtime, () =>
    createPage(target, page, rev, 'r1-018-article-' + runId),
  );
  const otherPage = randomUUID(),
    otherRev = randomUUID();
  await tx(runtime, () =>
    createPage(target, otherPage, otherRev, 'r1-018-other-' + runId),
  );
  await invalid(async () => {
    await runtime.query(
      'UPDATE content_page SET current_draft_revision_id=$2,latest_revision_id=$2,version=version+1 WHERE id=$1',
      [page, otherRev],
    );
  });
  await invalid(async () => {
    await runtime.query(
      "INSERT INTO content_publication_decision(id,page_id,revision_id,version,action,actor_staff_user_id,request_id,owner_approval_reference,confirmed_facts_and_rights) VALUES($1,$2,$3,2,'PUBLISH',$4,$5,'TEST.APPROVAL',true)",
      [randomUUID(), page, otherRev, target, randomUUID()],
    );
  });
  await invalid(async () => {
    const r2 = randomUUID(),
      r3 = randomUUID();
    for (const [id, n] of [
      [r2, 2],
      [r3, 3],
    ] as const)
      await runtime.query(
        "INSERT INTO content_revision(id,page_id,revision_no,schema_version,payload,sort_order,source_reference,author_staff_user_id) VALUES($1,$2,$3,1,$4::jsonb,1,'TEST.SOURCE',$5)",
        [id, page, n, JSON.stringify(payload), target],
      );
    await runtime.query(
      'UPDATE content_page SET latest_revision_id=$2,current_draft_revision_id=$2,version=2 WHERE id=$1',
      [page, r3],
    );
    await audit(runtime, target, page, 'content.draft.saved', 'DRAFT_SAVED', {
      expectedVersion: 1,
      version: 2,
      revisionId: r3,
      previousState: 'DRAFT_ONLY',
      state: 'DRAFT_ONLY',
      changedFields: [],
    });
  });
  await invalid(async () => {
    const p = randomUUID(),
      r = randomUUID();
    await runtime.query(
      "INSERT INTO content_page(id,kind,slug,latest_revision_id,current_draft_revision_id) VALUES($1,'ARTICLE',$2,$3,$3)",
      [p, 'r1-018-missing-audit-' + runId, r],
    );
    await runtime.query(
      "INSERT INTO content_revision(id,page_id,revision_no,schema_version,payload,sort_order,source_reference,author_staff_user_id) VALUES($1,$2,1,1,$3::jsonb,1,'TEST.SOURCE',$4)",
      [r, p, JSON.stringify(payload), target],
    );
  });

  await invalid(async () => {
    await runtime.query(
      'UPDATE content_page SET version=version+1 WHERE id=$1',
      [page],
    );
  });
  await invalid(async () => {
    await runtime.query(
      "UPDATE content_page SET slug='changed',version=version+1 WHERE id=$1",
      [page],
    );
  });
  await invalid(async () => {
    await runtime.query(
      "UPDATE content_revision SET payload='{}'::jsonb WHERE id=$1",
      [rev],
    );
  });
  await invalid(async () => {
    await runtime.query('DELETE FROM content_page WHERE id=$1', [page]);
  });
  await invalid(async () => {
    await runtime.query('TRUNCATE content_publication_decision');
  });
  await assert.rejects(
    tx(owner, async () => {
      await owner.query(
        'UPDATE content_revision SET payload=payload WHERE id=$1',
        [rev],
      );
    }),
  );
  const nextRev = randomUUID();
  await invalid(async () => {
    await runtime.query(
      "INSERT INTO content_revision(id,page_id,revision_no,schema_version,payload,sort_order,source_reference,author_staff_user_id) VALUES($1,$2,2,1,$3::jsonb,1,'TEST.SOURCE',$4)",
      [nextRev, page, JSON.stringify(payload), target],
    );
  });
  await invalid(async () => {
    await audit(runtime, target, page, 'content.draft.saved', 'DRAFT_SAVED', {
      expectedVersion: 1,
      version: 2,
      revisionId: rev,
      previousState: 'DRAFT_ONLY',
      state: 'DRAFT_ONLY',
      changedFields: [],
    });
  });
  const req = randomUUID();
  async function publish(request: string, auditRequest: string) {
    await runtime.query(
      "INSERT INTO content_publication_decision(id,page_id,revision_id,version,action,actor_staff_user_id,request_id,owner_approval_reference,confirmed_facts_and_rights) VALUES($1,$2,$3,2,'PUBLISH',$4,$5,'TEST.APPROVAL',true)",
      [randomUUID(), page, rev, target, request],
    );
    await runtime.query(
      'UPDATE content_page SET version=2,current_draft_revision_id=NULL,published_revision_id=$2,published_sort_order=1,updated_at=clock_timestamp() WHERE id=$1',
      [page, rev],
    );
    await audit(
      runtime,
      target,
      page,
      'content.page.published',
      'OWNER_APPROVED',
      {
        expectedVersion: 1,
        version: 2,
        revisionId: rev,
        previousState: 'DRAFT_ONLY',
        state: 'PUBLISHED',
      },
      auditRequest,
    );
  }
  await invalid(() => publish(randomUUID(), randomUUID()));
  await tx(runtime, () => publish(req, req));
  const wd = randomUUID();
  await tx(runtime, async () => {
    await runtime.query(
      "INSERT INTO content_publication_decision(id,page_id,revision_id,version,action,actor_staff_user_id,request_id,withdraw_reason) VALUES($1,$2,$3,3,'WITHDRAW',$4,$5,'OWNER_REQUESTED')",
      [randomUUID(), page, rev, target, wd],
    );
    await runtime.query(
      'UPDATE content_page SET version=3,published_revision_id=NULL,published_sort_order=NULL,current_draft_revision_id=NULL,updated_at=clock_timestamp() WHERE id=$1',
      [page],
    );
    await audit(
      runtime,
      target,
      page,
      'content.page.withdrawn',
      'OWNER_REQUESTED',
      {
        expectedVersion: 2,
        version: 3,
        revisionId: rev,
        previousState: 'PUBLISHED',
        state: 'WITHDRAWN',
      },
      wd,
    );
  });
  await invalid(async () => {
    await runtime.query(
      "INSERT INTO content_publication_decision(id,page_id,revision_id,version,action,actor_staff_user_id,request_id,owner_approval_reference,confirmed_facts_and_rights) VALUES($1,$2,$3,4,'PUBLISH',$4,$5,'TEST.APPROVAL',true)",
      [randomUUID(), page, rev, target, randomUUID()],
    );
  });
  assert.deepEqual(
    (
      await runtime.query(
        'SELECT version,current_draft_revision_id,published_revision_id FROM content_page WHERE id=$1',
        [page],
      )
    ).rows,
    [
      {
        version: 3,
        current_draft_revision_id: null,
        published_revision_id: null,
      },
    ],
  );
  console.log(
    'PASS strict payload/Unicode/digest, direct runtime/owner immutable grants, orphan/stale/fake audit and cross-transaction guards, explicit create/publish/withdraw',
  );

  // Differential of existing old reader behavior (raw baseline query) versus
  // actual compatible StaffService using the same real PostgreSQL and role.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: runtimeConfig.raw }),
  });
  try {
    const request = { requestId: randomUUID() } as StaffRequest;
    const service = new StaffService(
      prisma as PrismaDatabase,
      {} as AuditService,
      {} as IdentityCrypto,
    );
    const old = await prisma.auditEvent.findMany({
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    assert(
      old.some((e) => CONTENT_AUDIT_ACTIONS.some((a) => a === e.action)),
      'unpatched reader would reveal new event',
    );
    // Keep the historical two-domain exclusion floor as a distinct witness;
    // the approved A02 closed R1-002 projection is intentionally stronger.
    const historicalFloor = await prisma.auditEvent.findMany({
      where: {
        action: {
          notIn: [...CONTENT_AUDIT_ACTIONS, ...CATALOG_DOCUMENT_AUDIT_ACTIONS],
        },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    assert(historicalFloor.some((e) => e.action === 'staff.sessions.revoked'));
    assert(
      historicalFloor.some((e) => e.action === 'catalog.reference.changed'),
    );
    const scopedActions = new Set<string>([
      ...CONTENT_AUDIT_ACTIONS,
      ...CATALOG_DOCUMENT_AUDIT_ACTIONS,
    ]);
    assert(historicalFloor.every((e) => !scopedActions.has(e.action)));
    const expected = await prisma.auditEvent.findMany({
      where: {
        action: { in: [...ADMIN_AUDIT_ACTIONS] },
        OR: [
          { entityType: null },
          { entityType: { in: [...ADMIN_AUDIT_ENTITY_TYPES] } },
        ],
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 101,
    });
    const first = await service.listAudit(request, 2);
    assert.deepEqual(
      first.data.map((e) => e.id),
      expected.slice(0, 2).map((e) => e.id),
    );
    assert(first.data.every((e) => !scopedActions.has(e.action)));
    assert(old.some((e) => e.action === 'staff.sessions.revoked'));
    assert(old.some((e) => e.action === 'catalog.reference.changed'));
    const all = await service.listAudit(request, 100);
    assert.deepEqual(
      all.data.map((e) => e.id),
      expected.slice(0, 100).map((e) => e.id),
    );
    assert(all.data.some((e) => e.action === 'staff.sessions.revoked'));
    assert(!all.data.some((e) => e.action === 'catalog.reference.changed'));
    assert(all.data.every((e) => !scopedActions.has(e.action)));
    assert.equal(all.meta.nextCursor !== null, expected.length > 100);
  } finally {
    await prisma.$disconnect();
  }
  console.log(
    'PASS actual old unfiltered audit query differential, historical two-domain exclusion floor retained and stronger frozen R1-002 projection before pagination; old revoke visible, catalog remains in storage but not general audit',
  );
}

try {
  await owner.connect();
  await ownerMarker();
  if (process.argv[2] === '--pre') await seedOld();
  else if (process.argv[2] === '--check') await checkPost();
  else throw new Error('Use --pre or --check in owned lab');
} finally {
  await runtime.end().catch(fallback);
  await owner.end().catch(fallback);
}
