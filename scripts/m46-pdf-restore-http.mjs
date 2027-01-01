// Genuine source workflow and fresh restored API checks. No mocked HTTP,
// fabricated approvals, original downloads, or private credentials in logs.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createApiApp } from './dist/app.factory.js';
import {
  approvalSnapshot,
  approvedControl,
  assertHandoff,
  catalogAdmin,
  catalogProducts,
  common,
  current,
  engineer,
  eng,
  extractionRead,
  fetchClient,
  fixtureRun,
  handoff,
  handoffInput,
  iq,
  keys,
  login,
  logout,
  mutate,
  noFreshProcessing,
  overlap,
  overlapControl,
  read,
  spec,
  status,
  technicalLines,
  uuid,
  assignmentControl,
} from './m46-pdf-technical-http.mjs';

const cookieName = 'stdu_staff_dev';
const cookiePattern = /^[A-Za-z0-9_-]{43}$/;
let phase = 'boundary';
function boundary() {
  assert.equal(process.getuid(), 1000);
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  for (const k of [
    'M46_PDF_POSITIVE',
    'M46_PDF_EXTRACTION',
    'M46_PDF_TECHNICAL',
  ])
    assert.equal(process.env[k], 'sealed-synthetic-v1');
  for (const k of [
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
    'M46_PDF_DB_DRY',
    'M46_PDF_POSITIVE_CONTRACT_TEST',
    'M46_PDF_TECHNICAL_WORKFLOW_CONTROL',
  ])
    assert.equal(process.env[k], undefined);
  assert.equal(process.env.FILE_STORAGE_ROOT, '/data/files');
}
async function input() {
  let total = 0;
  const parts = [];
  for await (const p of process.stdin) {
    total += p.length;
    assert.ok(total <= 256 * 1024);
    parts.push(p);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
async function start() {
  const app = await createApiApp();
  app.useLogger(false);
  await app.listen(3001, '127.0.0.1');
  return app;
}
async function sourceServer() {
  assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'true');
  const app = await start();
  try {
    process.stdout.write('PDF_RESTORE_SOURCE_READY\n');
    // Keep PID1 and private tmpfs alive, only this exact child serves HTTP.
    // The host sends one closed command after all actual source requests.
    let command = '';
    for await (const p of process.stdin) {
      command += p.toString('utf8');
      assert.ok(command.length <= 6);
    }
    assert.equal(command, 'close\n');
  } finally {
    await app.close();
  }
  process.stdout.write('PDF_RESTORE_SOURCE_QUIESCED\n');
}
async function cookieLogin() {
  const jar = new Map(),
    client = fetchClient(jar);
  await mutate(client, '/v1/staff/auth/login', {
    email: engineer,
    password: process.env.M46_ENGINEER_PASSWORD,
  });
  const principal = await read(client, '/v1/staff/auth/me');
  assert.match(principal.id, uuid);
  const cookie = jar.get(cookieName);
  assert.match(cookie, cookiePattern);
  return { client, principal, cookie };
}
function priorClient(cookie) {
  assert.match(cookie, cookiePattern);
  return fetchClient(new Map([[cookieName, cookie]]));
}
function proofMarker(run, proof) {
  return {
    runId: run.runId,
    revisionId: proof.h.revisionId,
    revisionDigest: proof.h.revisionDigest,
    eventDigest: proof.h.eventHeadDigest,
    handoffId: proof.receipt.handoffId,
    handoffDigest: proof.receipt.handoffDigest,
    requestId: proof.key,
  };
}
function runsOf(value) {
  keys(value, ['current', 'stale', 'overlap']);
  const runs = [
    fixtureRun(value.current, 2),
    fixtureRun(value.stale, 2),
    fixtureRun(value.overlap, 16),
  ];
  for (const k of ['runId', 'inquiryId', 'documentId'])
    assert.equal(new Set(runs.map((r) => r[k])).size, 3);
  return runs;
}
async function prepare(runs) {
  const [present, stale, large] = runsOf(runs);
  const admin = await login(catalogAdmin);
  const staff = await cookieLogin();
  const foreign = await login('m46-other@example.invalid');
  const reader = await login('m46-spec-reader@example.invalid');
  const roles = { foreign: foreign.client, reader: reader.client };
  try {
    phase = 'catalog';
    const products = await catalogProducts(admin.client);
    phase = 'overlap';
    const overlapProof = await overlapControl(staff.client, large, products);
    phase = 'assignment';
    const staleProof = await assignmentControl(
      staff.client,
      foreign.principal,
      stale,
      products,
      staff.principal.id,
      roles,
    );
    phase = 'approve';
    const currentProof = await approvedControl(
      staff.client,
      present,
      products,
      staff.principal.id,
      roles,
    );
    phase = 'session-controls';
    // Keep exactly this actual approval/receipt session active at snapshot.
    // A second actual same-user session is explicitly revoked.
    const revoked = await cookieLogin();
    assert.notEqual(revoked.cookie, staff.cookie);
    await logout(revoked.client);
    await read(priorClient(revoked.cookie), '/v1/staff/auth/me', 401);
    await read(priorClient(staff.cookie), '/v1/staff/auth/me');
    assert.deepEqual(
      await read(staff.client, handoff(present)),
      currentProof.receipt,
    );
    await read(staff.client, handoff(stale), 404);
    await read(staff.client, handoff(large), 404);
    return {
      currentProof,
      currentMarker: proofMarker(present, currentProof),
      staleProof,
      overlapProof,
      products,
      activeCookie: staff.cookie,
      revokedCookie: revoked.cookie,
    };
  } finally {
    for (const c of [admin.client, foreign.client, reader.client])
      await logout(c);
  }
}
async function target(value) {
  keys(value, ['runs', 'proof', 'staleReceipt', 'expired', 'scanJobs']);
  const [present, stale, large] = runsOf(value.runs);
  const { proof, staleReceipt, expired, scanJobs } = value;
  assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'false');
  for (const k of [
    'M46_PROCESSOR_DATABASE_URL',
    'M46_PDF_PROCESSOR_DATABASE_URL',
    'M46_PDF_PARSER_URL',
    'M46_PDF_PARSER_TOKEN',
    'M46_WORKER_DATABASE_URL',
    'M46_PDF_POS_RAW_DATABASE_URL',
    'M46_PDF_POS_VERIFIER_DATABASE_URL',
    'M46_PDF_POS_MONITOR_DATABASE_URL',
  ])
    assert.equal(process.env[k], undefined);
  assert.match(proof.activeCookie, cookiePattern);
  assert.match(proof.revokedCookie, cookiePattern);
  assert.notEqual(proof.activeCookie, proof.revokedCookie);
  assert.match(expired.runId, uuid);
  const app = await start();
  try {
    phase = 'old-sessions';
    for (const cookie of [proof.activeCookie, proof.revokedCookie]) {
      const c = priorClient(cookie);
      await read(c, '/v1/staff/auth/me', 401);
      await read(c, handoff(present), 401);
    }
    await read(fetchClient(), handoff(present), 401);
    const intake = await fetchClient()('POST', '/v1/public/inquiries', {
      headers: { 'Idempotency-Key': randomBytes(32).toString('base64url') },
      body: {
        kind: 'EQUIPMENT',
        contact: {
          contactName: 'Synthetic restore refusal',
          email: 'm46-pdf-restore@example.invalid',
        },
        equipmentLines: [
          { rawTitle: 'Synthetic refusal', quantity: '1', unit: 'pcs' },
        ],
      },
    });
    status(intake, 503, 'DEPENDENCY_UNAVAILABLE');
    phase = 'current-receipt';
    const staff = await login(engineer);
    const c = staff.client;
    assert.equal(staff.principal.id, proof.currentProof.h.approval.actorId);
    for (const run of [present, stale, large]) {
      await extractionRead(c, run);
      await noFreshProcessing(c, run);
    }
    const before = proof.currentProof;
    const h = await current(c, present);
    assert.deepEqual(h, before.h);
    const received = await read(c, handoff(present));
    assert.deepEqual(received, before.receipt);
    await assertHandoff(
      c,
      present,
      h,
      before.binding,
      received,
      proof.products,
    );
    // Previous session's receipt is readable by a new authorized session,
    // but that session's idempotent writing authority is never revived.
    await mutate(c, handoff(present), before.binding.body, {
      version: h.version,
      key: before.key,
      want: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await mutate(c, handoff(present), before.binding.body, {
      version: h.version,
      want: 409,
      code: 'VERSION_CONFLICT',
    });
    phase = 'stale-and-overlap';
    const staleHead = await current(c, stale);
    assert.equal(staleHead.status, 'APPROVED');
    assert.equal(staleHead.needsRefresh, true);
    assert.equal(staleHead.revisionId, proof.staleProof.revisionId);
    assert.equal(staleHead.revisionDigest, proof.staleProof.revisionDigest);
    assert.equal(staleHead.eventHeadDigest, proof.staleProof.eventDigest);
    assert.equal(staleReceipt.handoffDigest, proof.staleProof.handoffDigest);
    await read(c, handoff(stale), 404);
    const old = {
      revisionId: staleReceipt.revisionId,
      revisionDigest: staleReceipt.revisionDigest,
      planId: staleReceipt.planId,
      eventHeadDigest: staleReceipt.eventHeadDigest,
      inquiryVersion: staleReceipt.inquiryVersion,
    };
    await mutate(c, handoff(stale), old, {
      version: staleHead.version,
      key: proof.staleProof.requestId,
      want: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await mutate(
      c,
      handoff(stale),
      (await handoffInput(c, stale, staleHead)).body,
      { version: staleHead.version, want: 409, code: 'VERSION_CONFLICT' },
    );
    const history = await read(
      c,
      eng(stale) + '/revisions/' + staleHead.revisionId,
    );
    assert.deepEqual(approvalSnapshot(history), approvalSnapshot(staleHead));
    const o = await current(c, large);
    assert.equal(o.status, 'IN_REVIEW');
    assert.equal(o.needsRefresh, true);
    assert.equal(o.revisionId, proof.overlapProof.revisionId);
    assert.equal(o.revisionDigest, proof.overlapProof.revisionDigest);
    assert.equal(o.eventHeadDigest, proof.overlapProof.eventHeadDigest);
    assert.equal(o.unresolvedCount, 0);
    assert.equal(o.approval, null);
    assert.deepEqual(o.blockingWarningCodes, [overlap]);
    assert.equal((await technicalLines(c, large, o.revisionId)).length, 32);
    await read(c, handoff(large), 404);
    await mutate(
      c,
      eng(large) + '/approve',
      {
        ...common(o, 'APPROVE'),
        reason: 'Synthetic restore overlap must remain blocked',
      },
      { version: o.version, want: 409, code: 'VERSION_CONFLICT' },
    );
    await mutate(c, handoff(large), (await handoffInput(c, large, o)).body, {
      version: o.version,
      want: 409,
      code: 'INVALID_STATE_TRANSITION',
    });
    phase = 'expired-and-scoped';
    const expiredRead = await read(
      c,
      spec(present) + '/pdf-extractions/' + expired.runId,
    );
    assert.equal(expiredRead.runId, expired.runId);
    assert.equal(expiredRead.state, 'EXPIRED');
    assert.equal(expiredRead.candidateCount, 0);
    assert.equal(expiredRead.result, null);
    const foreign = await login('m46-other@example.invalid');
    const reader = await login('m46-spec-reader@example.invalid');
    await read(foreign.client, handoff(present), 404);
    await read(reader.client, handoff(present), 403);
    await mutate(
      reader.client,
      eng(present) + '/approve',
      {
        ...common(h, 'APPROVE'),
        reason: 'Synthetic read-only refusal',
      },
      { version: h.version, want: 403 },
    );
    await mutate(foreign.client, handoff(present), before.binding.body, {
      version: h.version,
      want: 404,
    });
    await logout(foreign.client);
    await logout(reader.client);
    for (const run of [present, stale, large]) {
      await read(
        fetchClient(),
        iq(run) + '/documents/' + run.documentId + '/download',
        401,
      );
      await read(
        c,
        iq(run) + '/documents/' + run.documentId + '/download',
        404,
      );
    }
    phase = 'private-streams';
    assert.equal(scanJobs.length, 3);
    for (const job of scanJobs) {
      assert.match(job.id, uuid);
      assert.ok(Number.isInteger(job.version) && job.version > 0);
      for (const [port, prefix] of [
        [9011, 'inquiry-scan'],
        [9012, 'inquiry-pdf-positive-scan'],
      ]) {
        const response = await fetch(
          'http://m46-api-stream:' +
            port +
            '/internal/' +
            prefix +
            '/jobs/' +
            job.id +
            '/content',
          {
            method: 'POST',
            headers: {
              'Content-Length': '0',
              'x-scan-lease-token': randomBytes(32).toString('base64url'),
              'x-scan-job-version': String(job.version),
            },
            signal: AbortSignal.timeout(8000),
          },
        );
        assert.equal(response.status, 404);
        assert.equal((await response.arrayBuffer()).byteLength, 0);
      }
    }
    assert.deepEqual(await read(c, handoff(present)), before.receipt);
    await logout(c);
  } finally {
    await app.close();
  }
}
try {
  boundary();
  const mode = process.argv[2];
  if (mode === 'serve') {
    phase = 'source-server';
    await sourceServer();
  } else if (mode === 'issue-session') {
    phase = 'actual-issue-session';
    assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'true');
    const x = await cookieLogin();
    process.stdout.write(
      JSON.stringify({ actorId: x.principal.id, cookie: x.cookie }),
    );
  } else if (mode === 'prepare') {
    assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'true');
    process.stdout.write(JSON.stringify(await prepare(await input())));
  } else if (mode === 'confirm') {
    phase = 'pre-snapshot-controls';
    assert.equal(process.env.INQUIRY_PUBLIC_ENABLED, 'true');
    const { runs, proof } = await input();
    const [present, stale, large] = runsOf(runs);
    const c = priorClient(proof.activeCookie);
    await read(c, '/v1/staff/auth/me');
    assert.deepEqual(
      await read(c, handoff(present)),
      proof.currentProof.receipt,
    );
    await read(c, handoff(stale), 404);
    await read(c, handoff(large), 404);
    const o = await current(c, large);
    assert.equal(o.needsRefresh, true);
    assert.deepEqual(o.blockingWarningCodes, [overlap]);
    assert.equal(o.approval, null);
    await read(priorClient(proof.revokedCookie), '/v1/staff/auth/me', 401);
    process.stdout.write(JSON.stringify({ confirmed: true }));
  } else {
    assert.equal(mode, 'target');
    await target(await input());
    process.stdout.write('PDF_RESTORE_HTTP_PASS');
  }
} catch (error) {
  // Fixed stage and safe status codes only; no receipt, cookie or raw values.
  const safe = /^PDF_TECH_HTTP_[0-9]+_EXPECTED_[0-9,]+_[A-Z_]+$/.test(
    error?.message ?? '',
  )
    ? error.message
    : /^[A-Za-z0-9_]{1,48}$/.test(error?.name ?? '')
      ? error.name
      : 'FAIL';
  console.error('PDF_RESTORE_HTTP_FAILURE:' + phase + ':' + safe);
  process.exitCode = 1;
}
