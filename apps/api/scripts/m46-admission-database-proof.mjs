/** Isolated, real PostgreSQL policy/expiry/ACL regressions. Never fabricates a CLEAN
 * or a positive grant. The separate guest-upload + real scanner harness owns the positive. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { proveExtractionPersistenceDenials } from './m46-persistence-database-proof.mjs';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import {
  activeUploadReservations,
  insertIssuedUploadIntent,
} from '../dist/inquiries/upload-intent-clock.js';
const url = new URL(process.env.M46_PROOF_OWNER_URL || '');
if (
  process.env.NODE_ENV !== 'test' ||
  !['127.0.0.1', 'm46-postgres'].includes(url.hostname) ||
  url.pathname !== '/stdu_m46_isolated' ||
  url.search ||
  url.hash
)
  throw new Error('ISOLATED_PROOF_REQUIRED');
const clients = [];
async function connect(connectionString, application_name) {
  const c = new Client({
    connectionString,
    application_name,
    connectionTimeoutMillis: 3000,
    statement_timeout: 9000,
  });
  await c.connect();
  clients.push(c);
  return c;
}
async function one(c, sql, args = []) {
  return (await c.query(sql, args)).rows[0];
}
const owner = await connect(url.href, 'm46-db-proof');
const auditReq = randomUUID(),
  staff = randomUUID(),
  session = randomUUID(),
  role = randomUUID(),
  inquiry = randomUUID(),
  doc = randomUUID(),
  intent = randomUUID(),
  key = randomBytes(32).toString('hex');
// This must stay an unlisted original even when the real positive harness has already
// populated its approved CSV corpus; do not borrow its bytes or verifier receipt.
const bytes = Buffer.from(
    'sku,quantity,unit\nUNLISTED-' + randomUUID() + ',1.125,pcs\n',
  ),
  sha = createHash('sha256').update(bytes).digest();
try {
  assert.equal(
    (await one(owner, 'select current_database() as db')).db,
    'stdu_m46_isolated',
  );
  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::integer AS n FROM m46.fixture_corpus WHERE sha=$1 AND size_bytes=$2',
        [sha, bytes.length],
      )
    ).n,
    0,
  );
  const capabilities = await one(
    owner,
    `SELECT
    NOT has_table_privilege('stdu_runtime','m46.processing_grant','INSERT,UPDATE,DELETE') AS grants_protected,
    NOT has_table_privilege('stdu_runtime','m46.profile_proof','INSERT,UPDATE') AS proofs_protected,
    NOT has_table_privilege('stdu_m46_processor','m46.fixture_corpus','UPDATE') AS corpus_protected,
    NOT has_table_privilege('stdu_scan_worker','m46.fixture_corpus','INSERT,UPDATE') AS worker_no_manifest,
    NOT has_function_privilege('stdu_runtime','m46.step(uuid,bytea,text,uuid)','EXECUTE') AS no_web_open,
    NOT has_function_privilege('stdu_m46_verifier','m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)','EXECUTE') AS no_verifier_ready,
    NOT has_function_privilege('stdu_scan_worker','m46.record_fixture_proof(uuid,integer,text,bytea,bigint)','EXECUTE') AS no_worker_proof,
    NOT has_function_privilege('stdu_m46_processor','m46.issue(uuid,uuid,integer,uuid,uuid,uuid)','EXECUTE') AS no_self_issue,
    NOT has_function_privilege('stdu_runtime','public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)','EXECUTE') AS no_web_scan`,
  );
  assert.ok(Object.values(capabilities).every((x) => x === true));
  const mail = 'isolated-' + staff + '@example.invalid';
  await owner.query(
    "insert into staff_user(id,email,email_normalized,display_name,password_hash,state) values ($1,$2,$2,'Isolated engineer',$3,'ACTIVE')",
    [staff, mail, await argon2.hash(randomBytes(32))],
  );
  await owner.query(
    "insert into role(id,code,name,state) values ($1,$2,'Test engineer','ACTIVE')",
    [role, 'm46-' + role],
  );
  await owner.query(
    'insert into user_role(staff_user_id,role_id) values($1,$2)',
    [staff, role],
  );
  await owner.query(
    "insert into role_permission(role_id,permission_id) select $1,id from permission where code in ('specifications.process','specifications.read','specifications.review','inquiries.documents.read','inquiries.read_assigned')",
    [role],
  );
  await owner.query(
    "insert into staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at) values($1,$2,$3,1,clock_timestamp()+interval '1 hour',clock_timestamp())",
    [session, staff, randomBytes(32)],
  );
  await owner.query(
    "insert into inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code,assigned_engineer_user_id) values($1,$2,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE',$3)",
    [inquiry, randomBytes(16).toString('hex'), staff],
  );
  // Same compiled insertion and count queries used by the real guest HTTP API.
  // Read the stored epoch independently and conditionally transition with the DB clock.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.href }),
  });
  try {
    for (const zone of ['UTC', 'Europe/Warsaw', 'America/New_York']) {
      const fixtureId = randomUUID();
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('TimeZone',${zone},true)`;
        const deadline = await insertIssuedUploadIntent(tx, {
          id: fixtureId,
          inquiryId: inquiry,
          filename: 'clock.csv',
          declaredMime: 'text/csv',
          size: bytes.length,
          expectedSha: zone === 'UTC' ? null : sha,
        });
        const [proof] =
          await tx.$queryRaw`SELECT current_setting('TimeZone') as zone,
          (extract(epoch from expires_at)*1000)::bigint as epoch,
          (expires_at BETWEEN clock_timestamp()+interval '29 minutes 59 seconds' AND clock_timestamp()+interval '30 minutes') as ttl,
          expected_sha256 as hash FROM inquiry_upload_intent WHERE id=${fixtureId}::uuid`;
        assert.equal(proof.zone, zone);
        assert.equal(proof.ttl, true);
        assert.equal(deadline.getTime(), Number(proof.epoch));
        if (zone === 'UTC') assert.equal(proof.hash, null);
        else assert.deepEqual(Buffer.from(proof.hash), sha);
        assert.deepEqual(await activeUploadReservations(tx, inquiry), {
          count: 1,
          bytes: BigInt(bytes.length),
        });
        // Only this disposable owner's synthetic row. Expired tickets cannot reserve quota or start.
        await tx.$executeRaw`UPDATE inquiry_upload_intent SET expires_at=clock_timestamp()-interval '1 second' WHERE id=${fixtureId}::uuid`;
        assert.deepEqual(await activeUploadReservations(tx, inquiry), {
          count: 0,
          bytes: 0n,
        });
        assert.equal(
          await tx.$executeRaw`UPDATE inquiry_upload_intent SET state='RECEIVING',receiving_started_at=clock_timestamp(),
          receiving_deadline_at=clock_timestamp()+interval '1 minute' WHERE id=${fixtureId}::uuid AND expires_at>clock_timestamp()`,
          0,
        );
      });
    }
  } finally {
    await prisma.$disconnect();
  }
  console.log(
    'PASS guest upload SQL deadline/active quota/expiry in UTC, Europe/Warsaw and America/New_York.',
  );
  await owner.query(
    "insert into inquiry_upload_intent(id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expires_at) values($1,$2,'CONSUMED','synthetic.csv','text/csv',$3,clock_timestamp()+interval '5 minutes')",
    [intent, inquiry, bytes.length],
  );
  await owner.query(
    "insert into inquiry_source_document(id,inquiry_id,upload_intent_id,uploader_kind,upload_channel,storage_key,sha256,size_bytes,detected_mime_type,original_filename,uploaded_at) values($1,$2,$3,'ANONYMOUS','PUBLIC_WEB',$4,$5,$6,'text/csv','synthetic.csv',clock_timestamp())",
    [doc, inquiry, intent, key, sha, bytes.length],
  );
  const job = (
    await one(
      owner,
      'select id from inquiry_source_document_scan_job where source_document_id=$1',
      [doc],
    )
  ).id;
  assert.equal(
    (
      await one(owner, 'select m46.issue($1,$2,1,$3,$4,$5) as id', [
        staff,
        session,
        inquiry,
        doc,
        auditReq,
      ])
    ).id,
    null,
  );
  assert.equal(
    (
      await one(owner, 'select m46.issue($1,$2,1,$3,$4,$5) as id', [
        staff,
        session,
        randomUUID(),
        doc,
        randomUUID(),
      ])
    ).id,
    null,
  );
  assert.equal(
    (
      await one(
        owner,
        "select outcome from m46.access_event where request_id=$1 and operation='ISSUE'",
        [auditReq],
      )
    ).outcome,
    'DENIED',
  );
  assert.equal(
    (
      await one(
        owner,
        'select count(*)::int as n from m46.processing_grant where document_id=$1',
        [doc],
      )
    ).n,
    0,
  );
  assert.equal(
    (
      await one(owner, 'select m46.record_fixture_proof($1,2,$2,$3,$4) as ok', [
        job,
        'CSV-ASCII-1',
        sha,
        bytes.length,
      ])
    ).ok,
    false,
  );
  assert.equal(
    (
      await one(
        owner,
        'select m46.note_scanner_readiness(true,$1,$2,clock_timestamp(),$3) as ok',
        ['unknown', '0', randomBytes(32)],
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await one(
        owner,
        'select count(*)::int as n from m46.qualified_source where document_id=$1',
        [doc],
      )
    ).n,
    0,
  );
  // A deliberately *non-qualifying* synthetic grant row for revoke/deny races only.
  const grant = (
    await one(
      owner,
      `insert into m46.processing_grant(inquiry_id,inquiry_version,document_id,job_id,job_version,health_epoch,scan_fingerprint,source_key,sha,size_bytes,mime,actor_id,session_id,auth_version,request_id,issued_at,expires_at,state)
    values ($1,1,$2,$3,2,1,$4,$5,$6,$7,'text/csv',$8,$9,1,$10,clock_timestamp(),clock_timestamp()+interval '2 minutes','ISSUED') returning id`,
      [
        inquiry,
        doc,
        job,
        randomBytes(32),
        key,
        sha,
        bytes.length,
        staff,
        session,
        randomUUID(),
      ],
    )
  ).id;
  const step = await one(owner, "select * from m46.step($1,$2,'CLAIM',$3)", [
    grant,
    randomBytes(32),
    randomUUID(),
  ]);
  assert.equal(step.ok, false);
  assert.equal(step.storage_key, null);
  assert.equal(step.sha, null);
  const holder = await connect(url.href, 'm46-proof-holder'),
    waiter = await connect(url.href, 'm46-proof-waiter');
  const holderPid = (await one(holder, 'select pg_backend_pid() as pid')).pid,
    waiterPid = (await one(waiter, 'select pg_backend_pid() as pid')).pid;
  await owner.query(
    "update staff_session set absolute_expires_at=clock_timestamp()+interval '1800 milliseconds' where id=$1",
    [session],
  );
  await holder.query('BEGIN');
  await holder.query(
    'select id from m46.processing_grant where id=$1 for update',
    [grant],
  );
  const req = randomUUID(),
    pending = one(waiter, 'select m46.revoke($1,$2,1,$3,$4,$5) as ok', [
      staff,
      session,
      inquiry,
      grant,
      req,
    ]);
  void pending.catch(() => {});
  try {
    let blocked = false;
    for (let i = 0; i < 60 && !blocked; i++) {
      blocked = (
        await one(
          owner,
          'select $1::int=any(pg_blocking_pids($2::int)) as blocked',
          [holderPid, waiterPid],
        )
      ).blocked;
      if (!blocked) await sleep(12);
    }
    assert.equal(
      blocked,
      true,
      'PostgreSQL must observe waiter blocked on grant row',
    );
    assert.equal(
      (
        await one(
          owner,
          'select absolute_expires_at>clock_timestamp() as live from staff_session where id=$1',
          [session],
        )
      ).live,
      true,
    );
    await owner.query(
      'select pg_sleep(greatest(0,extract(epoch from(absolute_expires_at-clock_timestamp())))::double precision+0.03) from staff_session where id=$1',
      [session],
    );
  } finally {
    await holder.query('ROLLBACK');
  }
  assert.equal(
    (await pending).ok,
    false,
    'session expired while waiting; no later revoke is authorized',
  );
  assert.equal(
    (
      await one(owner, 'select state from m46.processing_grant where id=$1', [
        grant,
      ])
    ).state,
    'ISSUED',
  );
  assert.equal(
    (
      await one(
        owner,
        'select outcome from m46.access_event where request_id=$1',
        [req],
      )
    ).outcome,
    'DENIED',
  );
  await owner.query(
    "update staff_session set absolute_expires_at=clock_timestamp()+interval '1 hour' where id=$1",
    [session],
  );
  assert.equal(
    (
      await one(owner, 'select m46.revoke($1,$2,1,$3,$4,$5) as ok', [
        staff,
        session,
        inquiry,
        grant,
        randomUUID(),
      ])
    ).ok,
    true,
  );
  assert.equal(
    (
      await one(owner, 'select state from m46.processing_grant where id=$1', [
        grant,
      ])
    ).state,
    'REVOKED',
  );
  assert.equal(
    (
      await one(
        owner,
        'select safety_state from inquiry_source_document where id=$1',
        [doc],
      )
    ).safety_state,
    'QUARANTINED',
  );
  await assert.rejects(
    owner.query(
      "update m46.access_event set outcome='OK' where request_id=$1",
      [auditReq],
    ),
  );
  await proveExtractionPersistenceDenials(owner, {
    staff,
    session,
    inquiry,
    doc,
    grant,
  });
  console.log(
    'PASS M4.6 real PostgreSQL: least privilege, quarantine/absent-proof denial, metadata privacy, immutable audit, observed session-expiry lock race and revocation. No positive scan simulated.',
  );
} finally {
  await Promise.all(clients.map((c) => c.end()));
}
