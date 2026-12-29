// Fresh restored Nest API, fresh Redis, no scanner/parser or external network.
// All authority checks are real protected HTTP or the actual private broker.
// Input is confined to the synthetic restore process; never print receipts or cookies.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createApiApp } from './dist/app.factory.js';
import { SpecificationProcessingBroker } from './dist/specification-admission/processing-broker.js';
import { SpecificationAdmissionService } from './dist/specification-admission/admission.service.js';
const origin = 'http://127.0.0.1:3000';
const base = 'http://127.0.0.1:3001';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
let stage = 'closed isolated input',
  app;
async function input() {
  let total = 0;
  const parts = [];
  for await (const p of process.stdin) {
    total += p.length;
    assert.ok(total <= 65536);
    parts.push(p);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
async function request(method, path, jar, body, extra = {}) {
  const headers = { Origin: origin, Accept: 'application/json', ...extra };
  if (jar?.size)
    headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + path, {
    method,
    headers,
    signal: AbortSignal.timeout(8000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (jar)
    for (const cookie of r.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0],
        i = pair.indexOf('=');
      const name = pair.slice(0, i),
        value = pair.slice(i + 1);
      if (!value || /max-age=0/i.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
  return { status: r.status, body: await r.json() };
}
function exact(r, code) {
  assert.equal(r.status, code);
  return r.body.data;
}
async function main() {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_HANDOFF_ISOLATED, 'v1');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.FILE_STORAGE_ROOT, '/data/files');
  assert.equal(process.getuid(), 1000);
  assert.match(
    process.env.M46_ENGINEER_PASSWORD ?? '',
    /^[A-Za-z0-9_-]{40,64}$/,
  );
  const proof = await input();
  assert.deepEqual(
    Object.keys(proof).sort(),
    [
      'documentId',
      'expiredGrantId',
      'inquiryId',
      'receiptDigest',
      'revokedCookie',
      'activeCookie',
      'runId',
      'sourceSha',
      'scanJobId',
      'scanJobVersion',
    ].sort(),
  );
  for (const key of [
    'inquiryId',
    'runId',
    'documentId',
    'expiredGrantId',
    'scanJobId',
  ])
    assert.match(proof[key], uuid);
  for (const key of ['receiptDigest', 'sourceSha'])
    assert.match(proof[key], hex);
  assert.match(proof.revokedCookie, /^[a-zA-Z0-9_-]{43}$/);
  assert.match(proof.activeCookie, /^[a-zA-Z0-9_-]{43}$/);
  assert.notEqual(proof.activeCookie, proof.revokedCookie);
  const path =
    '/v1/staff/specifications/inquiries/' +
    proof.inquiryId +
    '/extractions/' +
    proof.runId;
  const handoff = path + '/engineering/handoff';
  const download =
    '/v1/staff/inquiries/' +
    proof.inquiryId +
    '/documents/' +
    proof.documentId +
    '/download';
  app = await createApiApp();
  app.useLogger(false);
  let principal;
  app.use((req, res, next) => {
    if (req.path === '/v1/staff/auth/me')
      res.once('finish', () => {
        if (res.statusCode === 200 && req.staff) principal = req.staff;
      });
    next();
  });
  await app.listen(3001, '127.0.0.1');
  stage = 'revoked session and guest L0';
  exact(
    await request(
      'GET',
      '/v1/staff/auth/me',
      new Map([['stdu_staff_dev', proof.revokedCookie]]),
    ),
    401,
  );
  exact(
    await request(
      'GET',
      '/v1/staff/auth/me',
      new Map([['stdu_staff_dev', proof.activeCookie]]),
    ),
    401,
  );
  exact(
    await request(
      'GET',
      handoff,
      new Map([['stdu_staff_dev', proof.activeCookie]]),
    ),
    401,
  );
  exact(await request('GET', handoff), 401);
  const intake = await request(
    'POST',
    '/v1/public/inquiries',
    undefined,
    {
      kind: 'EQUIPMENT',
      contact: {
        contactName: 'Synthetic restore refusal',
        email: 'm46-restore-denied@example.invalid',
      },
      equipmentLines: [
        { rawTitle: 'Synthetic refusal', quantity: '1', unit: 'pcs' },
      ],
    },
    { 'Idempotency-Key': randomBytes(32).toString('base64url') },
  );
  assert.equal(intake.status, 503);
  assert.equal(intake.body.code, 'DEPENDENCY_UNAVAILABLE');
  assert.notEqual((await request('GET', download)).status, 200);
  stage = 'fresh authorized session and exact current handoff/history';
  const jar = new Map();
  const csrf = exact(await request('GET', '/v1/staff/auth/csrf', jar), 200);
  exact(
    await request(
      'POST',
      '/v1/staff/auth/login',
      jar,
      {
        email: 'm46-engineer@example.invalid',
        password: process.env.M46_ENGINEER_PASSWORD,
      },
      { 'X-CSRF-Token': csrf.token },
    ),
    200,
  );
  exact(await request('GET', '/v1/staff/auth/me', jar), 200);
  assert.ok(principal?.sessionId);
  const restored = exact(await request('GET', handoff, jar), 200);
  assert.equal(restored.handoffDigest, proof.receiptDigest);
  assert.equal(restored.runId, proof.runId);
  assert.equal(restored.documentId, proof.documentId);
  assert.equal(restored.source.sha256, proof.sourceSha);
  assert.equal(restored.scope, 'SINGLE_EXTRACTION_RUN');
  assert.equal(restored.wholeInquiryCoverage, 'NOT_ESTABLISHED');
  assert.equal(restored.eligibleForQuote, false);
  const current = exact(
    await request('GET', path + '/engineering/current', jar),
    200,
  );
  assert.equal(current.status, 'APPROVED');
  assert.equal(current.needsRefresh, false);
  assert.equal(current.revisionId, restored.revisionId);
  assert.equal(current.revisionDigest, restored.revisionDigest);
  assert.equal(current.eventHeadDigest, restored.eventHeadDigest);
  const history = exact(
    await request(
      'GET',
      path +
        '/engineering/revisions/' +
        restored.revisionId +
        '/lines?limit=50&afterOrdinal=0',
      jar,
    ),
    200,
  );
  assert.ok(Array.isArray(history) && history.length >= restored.lines.length);
  const source = exact(await request('GET', path, jar), 200);
  assert.equal(source.result.original.sha256, proof.sourceSha);
  exact(await request('GET', download, jar), 404);
  stage = 'restored old scanner job denies guessed lease and no original bytes';
  assert.ok(Number.isInteger(proof.scanJobVersion) && proof.scanJobVersion > 0);
  const privateProbe = await fetch(
    'http://m46-api-stream:9011/internal/inquiry-scan/jobs/' +
      proof.scanJobId +
      '/content',
    {
      method: 'POST',
      headers: {
        'Content-Length': '0',
        'x-scan-lease-token': randomBytes(32).toString('base64url'),
        'x-scan-job-version': String(proof.scanJobVersion),
      },
      signal: AbortSignal.timeout(8000),
    },
  );
  assert.equal(privateProbe.status, 404);
  assert.equal((await privateProbe.arrayBuffer()).byteLength, 0);
  stage = 'restored old grant is not revived; no fresh scanner admission';
  const broker = app.get(SpecificationProcessingBroker);
  let released = 0;
  await assert.rejects(
    broker.withOriginal(
      proof.expiredGrantId,
      AbortSignal.timeout(5000),
      async () => {
        released++;
        return null;
      },
    ),
    /NOT_AUTHORIZED/,
  );
  assert.equal(released, 0);
  const admission = app.get(SpecificationAdmissionService);
  await assert.rejects(
    admission.issue(proof.inquiryId, proof.documentId, principal, randomUUID()),
    (e) => e?.code === 'NOT_FOUND',
  );
  assert.deepEqual(exact(await request('GET', handoff, jar), 200), restored);
  console.log('M46_RESTORE_HTTP_PASS');
}
try {
  await main();
} catch (e) {
  console.error(
    'M46_RESTORE_HTTP_FAILURE:' +
      stage +
      ':' +
      (e?.name ?? 'Error') +
      ':' +
      [...(e?.stack ?? '').matchAll(/m46-restore-check\.mjs:(\d+):\d+/g)]
        .map((x) => x[1])
        .join(','),
  );
  process.exitCode = 1;
} finally {
  await app?.close();
}
