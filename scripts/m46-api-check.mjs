// Runs in the restricted application container. HTTP login, guest upload and staff
// assignments use the real Nest routes. The isolated admission and persistence
// services are invoked directly; no new staff original-download route is used.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  csv,
  unsupportedCsv,
  warningCsv,
  readDeniedEmail,
  engineerId,
  engineerEmail,
  otherEmail,
  documentIdPattern,
} from './m46-synthetic.mjs';
const compiled = (name) => import(pathToFileURL(resolve('dist', name)));
const { createApiApp } = await compiled('app.factory.js');
const { DATABASE } = await compiled('database/database.module.js');
const { SpecificationAdmissionService } = await compiled(
  'specification-admission/admission.service.js',
);
const { SpecificationProcessingBroker } = await compiled(
  'specification-admission/processing-broker.js',
);
const { SpecificationPersistenceService } = await compiled(
  'specification-admission/specification-persistence.service.js',
);
const origin = 'http://127.0.0.1:3000',
  base = 'http://127.0.0.1:3001';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const app = await createApiApp();
app.useLogger(['warn', 'error']);
const observed = new Map();
app.use((req, res, next) => {
  if (req.method === 'GET' && req.path === '/v1/staff/auth/me')
    res.once('finish', () => {
      if (res.statusCode === 200 && req.staff)
        observed.set(req.staff.email, { ...req.staff });
    });
  next();
});
let stage = 'start';
const setStage = (value) => {
  stage = value;
  console.log('M46 runtime:', value);
};
const mark = async (name, value = 'ready') =>
  writeFile(resolve(tmpdir(), 'm46-' + name), value, {
    flag: 'wx',
    mode: 0o600,
  });
async function waitFor(name, timeout = 90000) {
  const limit = Date.now() + timeout;
  do {
    try {
      await access(resolve(tmpdir(), 'm46-' + name));
      return;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    await delay(200);
  } while (Date.now() < limit);
  throw new Error('test coordination timed out: ' + name);
}
async function req(method, path, { body, headers = {}, jar } = {}) {
  const h = { Origin: origin, Accept: 'application/json', ...headers };
  if (jar?.size) h.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
  if (body !== undefined && !Buffer.isBuffer(body))
    h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, {
    method,
    headers: h,
    signal: AbortSignal.timeout(8000),
    ...(body === undefined
      ? {}
      : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }),
  });
  if (jar)
    for (const cookie of r.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0],
        i = pair.indexOf('='),
        name = pair.slice(0, i),
        val = pair.slice(i + 1);
      if (!val || /max-age=0/i.test(cookie)) jar.delete(name);
      else jar.set(name, val);
    }
  const json = await r.json();
  return { status: r.status, json, etag: r.headers.get('etag') };
}
function ok(r, status) {
  if (r.status !== status) {
    const code = /^[A-Z_]{1,64}$/.test(r.json?.code)
      ? r.json.code
      : 'NO_ERROR_CODE';
    throw new Error(
      'M46_HTTP_' + r.status + '_EXPECTED_' + status + '_' + code,
    );
  }
  return r.json.data;
}
async function writeStaff(jar, method, path, body, more = {}) {
  const token = ok(await req('GET', '/v1/staff/auth/csrf', { jar }), 200).token;
  return req(method, path, {
    body,
    jar,
    headers: { 'X-CSRF-Token': token, ...more },
  });
}
async function login(email) {
  const jar = new Map();
  ok(
    await writeStaff(jar, 'POST', '/v1/staff/auth/login', {
      email,
      password: process.env.M46_ENGINEER_PASSWORD,
    }),
    200,
  );
  ok(await req('GET', '/v1/staff/auth/me', { jar }), 200);
  const principal = observed.get(email);
  assert.ok(
    principal?.sessionId,
    'actual authenticated request must provide a session',
  );
  return { jar, principal };
}
const capability = randomBytes(32).toString('base64url');
async function upload(db, inquiryId, bytes, label) {
  const auth = { 'X-Inquiry-Upload-Capability': capability };
  const intent = ok(
    await req('POST', '/v1/public/inquiry-attachments/upload-intents', {
      headers: { ...auth, 'Idempotency-Key': randomUUID() },
      body: {
        filename: label + '.csv',
        declaredMimeType: 'text/csv',
        expectedSha256: digest(bytes),
        sizeBytes: bytes.length,
      },
    }),
    201,
  );
  const [stamp] =
    await db.$queryRaw`SELECT floor(extract(epoch from expires_at)*1000)::bigint AS expiry_ms,
    floor(extract(epoch from expires_at-clock_timestamp()))::int AS seconds_left
    FROM inquiry_upload_intent WHERE id=${intent.intentId}::uuid`;
  assert.equal(
    Number(stamp.expiry_ms),
    Date.parse(intent.expiresAt),
    'stored expiry and guest receipt must identify the same absolute time',
  );
  assert.ok(
    stamp.seconds_left >= 1750 && stamp.seconds_left <= 1800,
    'thirty-minute upload intent must not expire early or live an extra timezone offset',
  );
  const receipt = ok(
    await req(
      'PUT',
      '/v1/public/inquiry-attachments/upload-intents/' +
        intent.intentId +
        '/content',
      {
        body: bytes,
        headers: {
          ...auth,
          'Idempotency-Key': randomUUID(),
          'Content-Type': 'application/octet-stream',
        },
      },
    ),
    201,
  );
  assert.equal(receipt.securityState, 'QUARANTINED');
  const doc = await db.inquirySourceDocument.findFirstOrThrow({
    where: { inquiryId, uploadIntentId: intent.intentId },
    select: { id: true, safetyState: true },
  });
  assert.equal(doc.safetyState, 'QUARANTINED');
  assert.match(doc.id, documentIdPattern);
  return doc.id;
}
try {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
  assert.equal(process.env.M46_WORKER_DATABASE_URL, undefined);
  assert.equal(process.env.M46_VERIFIER_DATABASE_URL, undefined);
  await mkdir(resolve(process.env.FILE_STORAGE_ROOT, 'inquiry-quarantine'), {
    recursive: true,
  });
  await app.listen(3001, '127.0.0.1');
  const db = app.get(DATABASE),
    grants = app.get(SpecificationAdmissionService),
    broker = app.get(SpecificationProcessingBroker),
    persistence = app.get(SpecificationPersistenceService);
  setStage('real guest HTTP + protected staff assignment');
  const inquiry = ok(
    await req('POST', '/v1/public/inquiries', {
      headers: { 'Idempotency-Key': randomUUID() },
      body: {
        kind: 'EQUIPMENT',
        contact: {
          contactName: 'Synthetic fixture',
          email: 'm46-guest@example.invalid',
        },
        equipmentLines: [
          { rawTitle: 'Synthetic fixture', quantity: '1', unit: 'pcs' },
        ],
        uploadCapability: capability,
      },
    }),
    201,
  );
  const { id: inquiryId } = await db.inquiry.findUniqueOrThrow({
    where: { publicReference: inquiry.publicReference },
    select: { id: true },
  });
  const doc = await upload(db, inquiryId, csv, 'm46-synthetic');
  const { jar, principal } = await login(engineerEmail),
    other = await login(otherEmail),
    deniedReader = await login(readDeniedEmail);
  let version = '"1"';
  for (const [method, suffix, body] of [
    ['PATCH', 'manager', { staffUserId: engineerId }],
    [
      'POST',
      'transition',
      { toStatus: 'TRIAGE', reasonCode: 'TRIAGE_STARTED' },
    ],
    ['PATCH', 'engineer', { staffUserId: engineerId }],
  ]) {
    const r = await writeStaff(
      jar,
      method,
      '/v1/staff/inquiries/' + inquiryId + '/' + suffix,
      body,
      { 'Idempotency-Key': randomUUID(), 'If-Match': version },
    );
    ok(r, 200);
    assert.ok(r.etag && r.etag !== version);
    version = r.etag;
  }
  const issue = (
    id = doc,
    actor = principal,
    iq = inquiryId,
    key = randomUUID(),
  ) => grants.issue(iq, id, actor, key);
  const freshSignal = () => new AbortController().signal;
  await assert.rejects(issue(), (e) => e?.code === 'NOT_FOUND');
  await mark('positive-document', doc);
  setStage('waiting for actual isolated ClamD scan of uploaded original');
  await waitFor('scanned');
  const good = await db.inquirySourceDocument.findUniqueOrThrow({
    where: { id: doc },
    select: { safetyState: true },
  });
  assert.equal(good.safetyState, 'CLEAN');
  const download =
    '/v1/staff/inquiries/' + inquiryId + '/documents/' + doc + '/download';
  const l0 = await req('GET', download, { jar });
  assert.equal(l0.status, 404);
  assert.equal(l0.json.code, 'FILE_NOT_ACCESSIBLE');
  assert.equal((await req('GET', download)).status, 401);
  await assert.rejects(
    issue(doc, other.principal),
    (e) => e?.code === 'NOT_FOUND',
  );
  await assert.rejects(
    issue(doc, principal, randomUUID()),
    (e) => e?.code === 'NOT_FOUND',
  );
  setStage('exact source, idempotency, L0, live permissions and cancellation');
  const expiring = await issue(),
    expiresBy = performance.now() + 121_000;
  const key = randomUUID(),
    gid = await issue(doc, principal, inquiryId, key);
  assert.equal(await issue(doc, principal, inquiryId, key), gid);
  let delivered = 0;
  const consume = async (bytes, source, signal) => {
    signal.throwIfAborted();
    delivered++;
    assert.ok(bytes.equals(csv));
    assert.deepEqual(
      [
        source.inquiryId,
        source.documentId,
        source.sha256,
        source.size,
        source.mime,
      ],
      [inquiryId, doc, digest(csv), csv.length, 'text/csv'],
    );
    return source.sha256;
  };
  assert.equal(
    await broker.withOriginal(gid, freshSignal(), consume),
    digest(csv),
  );
  assert.equal(delivered, 1);
  await assert.rejects(
    broker.withOriginal(gid, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  const { PrivateFileStorage } = await compiled(
    'storage/private-file-storage.js',
  );
  const peer = new SpecificationProcessingBroker(app.get(PrivateFileStorage));
  try {
    const contested = await issue();
    let races = 0;
    const receive = async (bytes) => {
      assert.ok(bytes.equals(csv));
      races++;
      return bytes.length;
    };
    const results = await Promise.allSettled([
      broker.withOriginal(contested, freshSignal(), receive),
      peer.withOriginal(contested, freshSignal(), receive),
    ]);
    assert.equal(races, 1);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.ok(
      results.some(
        (r) =>
          r.status === 'rejected' &&
          r.reason?.message === 'SPECIFICATION_PROCESSING_NOT_AUTHORIZED',
      ),
    );
  } finally {
    await peer.onApplicationShutdown();
  }
  const revoked = await issue();
  await grants.revoke(inquiryId, revoked, principal, randomUUID());
  await assert.rejects(
    broker.withOriginal(revoked, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  assert.equal(delivered, 1);
  const pending = await issue(),
    cancel = new AbortController();
  const started = Promise.withResolvers();
  let persistCalls = 0;
  const run = broker.withOriginal(
    pending,
    cancel.signal,
    async (_bytes, _source, sig) => {
      started.resolve();
      await delay(10000, null, { signal: sig });
    },
    async () => {
      persistCalls++;
    },
  );
  void run.catch(() => {});
  await Promise.race([
    started.promise,
    run.then(() => {
      throw Error('missing dispatch');
    }),
  ]);
  cancel.abort();
  await assert.rejects(run);
  assert.equal(persistCalls, 0);
  await assert.rejects(
    broker.withOriginal(pending, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  setStage('negative file never enters processor');
  const bad = await upload(db, inquiryId, unsupportedCsv, 'm46-negative');
  await mark('negative-document', bad);
  await waitFor('negative-scanned');
  assert.equal(
    (
      await db.inquirySourceDocument.findUniqueOrThrow({
        where: { id: bad },
        select: { safetyState: true },
      })
    ).safetyState,
    'SCAN_ERROR',
  );
  await assert.rejects(issue(bad), (e) => e?.code === 'NOT_FOUND');
  // M4.6.2: no fake parser and no direct test writes to extraction history.
  const extract = (
    documentId,
    requestId,
    actor = principal,
    signal = freshSignal(),
  ) => persistence.extract(inquiryId, documentId, actor, requestId, signal);
  const inspect = (runId, actor = principal, iq = inquiryId) =>
    persistence.inspect(iq, runId, actor);
  const assertResult = (receipt, result, raw, expectedRows, state) => {
    assert.match(receipt.runId, documentIdPattern);
    assert.equal(receipt.state, state);
    assert.equal(result.runId, receipt.runId);
    assert.equal(result.state, state);
    assert.equal(result.candidateCount, expectedRows.length);
    const r = result.result;
    assert.deepEqual(r.original, {
      sha256: digest(raw),
      size_bytes: raw.length,
      format: 'CSV',
    });
    assert.equal(
      r.status,
      state === 'COMPLETE' ? 'CANDIDATES_ONLY' : 'NEEDS_MANUAL_REVIEW',
    );
    assert.equal(r.csv_encoding, 'UTF-8');
    assert.equal(r.csv_delimiter, ',');
    assert.equal(r.decimal_separator, '.');
    assert.deepEqual(r.sheet_names, []);
    assert.equal(r.page_count, null);
    assert.equal(r.candidates.length, expectedRows.length);
    assert.deepEqual(
      r.candidates.map((c) => c.original_text),
      expectedRows.map((c) => c + '\n'),
    );
    assert.deepEqual(
      r.candidates.map((c) => c.coordinate),
      expectedRows.map((_, i) => ({
        row_start: i + 1,
        row_end: i + 1,
        sheet: null,
        page: null,
      })),
    );
    assert.deepEqual(
      r.candidates.map((c) => c.original_cells.map((cell) => cell.value)),
      expectedRows.map((row) => row.split(',')),
    );
    assert.deepEqual(
      r.candidates.map((c) => c.ordinal),
      expectedRows.map((_, i) => i + 1),
    );
    assert.equal(r.candidates[0].row_kind, 'HEADER');
    return r;
  };
  setStage(
    'real private parser, versioned provenance, concurrent request and idempotent read',
  );
  const extractionKey = randomUUID();
  await assert.rejects(extract(doc, randomUUID(), other.principal));
  await assert.rejects(extract(bad, randomUUID()));
  const concurrent = await Promise.allSettled([
    extract(doc, extractionKey),
    extract(doc, extractionKey),
  ]);
  const replies = concurrent
    .filter((r) => r.status === 'fulfilled')
    .map((r) => r.value);
  assert.ok(replies.length >= 1, 'one genuine extraction must succeed');
  const receipt = replies[0];
  assert.ok(replies.every((r) => r.runId === receipt.runId));
  assert.ok(
    concurrent
      .filter((r) => r.status === 'rejected')
      .every((r) => r.reason?.code === 'INVALID_STATE_TRANSITION'),
  );
  const replay = await extract(doc, extractionKey);
  assert.equal(replay.runId, receipt.runId);
  const stored = await inspect(receipt.runId);
  const result = assertResult(
    receipt,
    stored,
    csv,
    ['sku,quantity,unit', 'MX17,1.125,pcs', 'MX17,2.25,pcs'],
    'COMPLETE',
  );
  assert.equal(stored.documentId, doc);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.candidates
      .slice(1)
      .map((c) => [
        c.row_kind,
        c.parsed_fields.sku,
        c.parsed_fields.quantity_decimal,
        c.parsed_fields.unit,
      ]),
    [
      ['DATA', 'MX17', '1.125', 'pcs'],
      ['DATA', 'MX17', '2.25', 'pcs'],
    ],
  );
  assert.equal(
    (await inspect(receipt.runId, other.principal)).runId,
    receipt.runId,
  );
  await assert.rejects(inspect(receipt.runId, deniedReader.principal));
  await assert.rejects(inspect(receipt.runId, principal, randomUUID()));
  ok(await writeStaff(other.jar, 'POST', '/v1/staff/auth/logout'), 200);
  await assert.rejects(inspect(receipt.runId, other.principal));
  await mark('extraction-positive', extractionKey);
  const warningDoc = await upload(db, inquiryId, warningCsv, 'm46-warnings');
  await mark('warning-document', warningDoc);
  await waitFor('warning-scanned');
  await assert.rejects(extract(warningDoc, extractionKey));
  setStage('real parser unavailable: no staged result is committed');
  const outageKey = randomUUID();
  await mark('parser-outage-key', outageKey);
  await waitFor('parser-outage');
  await assert.rejects(extract(warningDoc, outageKey));
  await mark('outage-done');
  await waitFor('parser-restored');
  setStage('dispatch to real suspended parser cancelled before settlement');
  const abortKey = randomUUID(),
    abortExtraction = new AbortController();
  await mark('extraction-abort-key', abortKey);
  await waitFor('parser-paused');
  const activeExtraction = extract(
    warningDoc,
    abortKey,
    principal,
    abortExtraction.signal,
  );
  void activeExtraction.catch(() => {});
  await waitFor('cancel-extraction');
  abortExtraction.abort();
  await assert.rejects(activeExtraction);
  await mark('abort-done');
  await waitFor('parser-resumed');
  setStage('revocation of a dispatched extraction prevents durable settlement');
  const revokeKey = randomUUID();
  await mark('extraction-revoke-key', revokeKey);
  await waitFor('parser-revoke-paused');
  const revocableExtraction = extract(warningDoc, revokeKey);
  void revocableExtraction.catch(() => {});
  await waitFor('revoke-grant');
  const revokeGrant = await readFile(
    resolve(tmpdir(), 'm46-revoke-grant'),
    'utf8',
  );
  assert.match(revokeGrant, documentIdPattern);
  await grants.revoke(inquiryId, revokeGrant, principal, randomUUID());
  await assert.rejects(revocableExtraction);
  await mark('revoke-done');
  await waitFor('parser-revoke-resumed');
  setStage(
    'genuine parser response cannot leave partial PostgreSQL results after lock failure',
  );
  const rollbackKey = randomUUID();
  await mark('rollback-key', rollbackKey);
  await waitFor('candidate-locked');
  await assert.rejects(extract(warningDoc, rollbackKey));
  await mark('rollback-done');
  await waitFor('candidate-lock-released');
  setStage(
    'warning remains explicit; fresh successful extraction after real failures',
  );
  const manualKey = randomUUID();
  const manual = await extract(warningDoc, manualKey);
  assert.equal((await extract(warningDoc, manualKey)).runId, manual.runId);
  const manualStored = await inspect(manual.runId);
  assert.equal(manualStored.documentId, warningDoc);
  const manualResult = assertResult(
    manual,
    manualStored,
    warningCsv,
    ['sku,quantity,unit', 'MX19,not-a-number,pcs'],
    'NEEDS_MANUAL_REVIEW',
  );
  assert.ok(manualResult.warnings.includes('ROW_WARNINGS_PRESENT'));
  assert.ok(
    manualResult.candidates[1].warnings.includes('QUANTITY_NOT_EXACT_DECIMAL'),
  );
  assert.equal(manualResult.candidates[1].parsed_fields.quantity_decimal, null);
  assert.equal(
    manualResult.candidates[1].original_cells[1].value,
    'not-a-number',
  );
  for (const failedKey of [outageKey, abortKey, revokeKey, rollbackKey]) {
    await assert.rejects(
      extract(warningDoc, failedKey),
      (e) => e?.code === 'INVALID_STATE_TRANSITION',
    );
  }
  assert.deepEqual((await inspect(receipt.runId)).result, result);
  const retainedGrant = await issue();
  assert.equal(
    await broker.withOriginal(retainedGrant, freshSignal(), async (bytes) =>
      digest(bytes),
    ),
    digest(csv),
  );
  assert.equal((await req('GET', download, { jar })).status, 404);
  await mark('manual-success', manualKey);
  setStage('real wall-clock expiry without touching the stored grant');
  await delay(Math.max(0, expiresBy - performance.now()));
  await assert.rejects(
    broker.withOriginal(expiring, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  assert.equal(delivered, 1);
  setStage('readiness loss invalidates existing and new processing rights');
  const beforeStop = await issue();
  await mark('await-readiness-loss');
  await waitFor('readiness-lost');
  await assert.rejects(issue(), (e) => e?.code === 'NOT_FOUND');
  await assert.rejects(
    broker.withOriginal(beforeStop, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  assert.equal(delivered, 1);
  console.log(
    'PASS guest upload, real scanner evidence, exact authorized processing, persisted parser candidates, all-state download denial, no replay, wrong actor/inquiry, revoke, abort, unsupported file, stale readiness',
  );
} catch (e) {
  console.error(
    'M46 application check failed at ' +
      stage +
      ': ' +
      (/\bM46_HTTP_[0-9A-Z_]+\b/.exec(e?.message ?? '')?.[0] ??
        e?.code ??
        e?.name ??
        'ERROR') +
      ' at ' +
      ([...(e?.stack ?? '').matchAll(/m46-api-check\.mjs:(\d+):\d+/g)]
        .map((m) => m[1])
        .join(',') || 'unknown'),
  );
  process.exitCode = 1;
} finally {
  await app.close();
}
