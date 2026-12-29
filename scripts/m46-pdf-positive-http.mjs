// Actual guest/authorized staff HTTP over the standalone positive PDF scan API.
// Independent owner resolves the public receipt + intent to exact DB rows.
// No raw capability, credentials, fixture bytes or private storage keys logged.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { imagePdf } from './m46-public-fixture.mjs';
const base = 'http://127.0.0.1:3001',
  origin = 'http://127.0.0.1:3000';
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const cases = {
  'pdf-image-negative-v1': [
    650,
    '6abdf443f62f726c3805d7bd8bf934e4e0045f2eba8068412eac66c3ba1b295b',
  ],
  'pdf-text-1-two-pages-v1': [
    967,
    '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
  ],
  'pdf-text-1-sixteen-pages-v1': [
    8351,
    '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
  ],
};
let stage = 'setup';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function request(method, path, { body, headers = {}, jar } = {}) {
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
        i = pair.indexOf('=');
      if (i > 0) {
        const value = pair.slice(i + 1);
        if (value) jar.set(pair.slice(0, i), value);
        else jar.delete(pair.slice(0, i));
      }
    }
  const json = await r.json().catch(() => null);
  return { status: r.status, json, etag: r.headers.get('etag') };
}
function ok(r, status) {
  if (r.status !== status) {
    const code = /^[A-Z_]{1,64}$/.test(r.json?.code) ? r.json.code : 'NO_CODE';
    throw new Error(
      'PDF_HTTP_' + r.status + '_EXPECTED_' + status + '_' + code,
    );
  }
  return r.json?.data;
}
async function writeStaff(jar, method, path, body, more = {}) {
  const csrf = ok(await request('GET', '/v1/staff/auth/csrf', { jar }), 200);
  return request(method, path, {
    body,
    jar,
    headers: { 'X-CSRF-Token': csrf.token, ...more },
  });
}
async function upload(input) {
  assert.deepEqual(Object.keys(input).sort(), ['fixture_id', 'source_b64']);
  assert.ok(Object.hasOwn(cases, input.fixture_id));
  const [size, sha] = cases[input.fixture_id];
  const bytes = Buffer.from(input.source_b64, 'base64');
  assert.equal(bytes.length, size);
  assert.equal(digest(bytes), sha);
  assert.equal(bytes.toString('base64'), input.source_b64);
  stage = 'guest-create';
  const capability = randomBytes(32).toString('base64url');
  const inquiry = ok(
    await request('POST', '/v1/public/inquiries', {
      headers: { 'Idempotency-Key': randomUUID() },
      body: {
        kind: 'EQUIPMENT',
        contact: {
          contactName: 'Synthetic PDF fixture',
          email: 'm46-pdf-guest@example.invalid',
        },
        equipmentLines: [
          {
            rawTitle: 'Synthetic PDF evidence only',
            quantity: '1',
            unit: 'pcs',
          },
        ],
        uploadCapability: capability,
      },
    }),
    201,
  );
  assert.match(inquiry.publicReference, /^inq-[a-f0-9]{24}$/);
  stage = 'guest-intent';
  const auth = { 'X-Inquiry-Upload-Capability': capability };
  const intent = ok(
    await request('POST', '/v1/public/inquiry-attachments/upload-intents', {
      headers: { ...auth, 'Idempotency-Key': randomUUID() },
      body: {
        filename: input.fixture_id + '.pdf',
        declaredMimeType: 'application/pdf',
        expectedSha256: sha,
        sizeBytes: size,
      },
    }),
    201,
  );
  assert.match(intent.intentId, uuid);
  stage = 'guest-content';
  const receipt = ok(
    await request(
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
  assert.deepEqual(receipt, {
    accepted: true,
    sizeBytes: size,
    securityState: 'QUARANTINED',
  });
  console.log(
    JSON.stringify({
      reference: inquiry.publicReference,
      intentId: intent.intentId,
      sha,
      size,
    }),
  );
}
async function deny(input) {
  assert.deepEqual(
    Object.keys(input).sort(),
    ['documentId', 'inquiryId', 'expectedState', 'assign'].sort(),
  );
  const { inquiryId, documentId, expectedState, assign } = input;
  assert.match(inquiryId, uuid);
  assert.match(documentId, uuid);
  assert.ok(['CLEAN', 'QUARANTINED'].includes(expectedState));
  assert.equal(typeof assign, 'boolean');
  const staff = '/v1/staff/inquiries/' + inquiryId;
  const extraction = '/v1/staff/specifications/inquiries/' + inquiryId;
  const download = staff + '/documents/' + documentId + '/download';
  const jar = new Map();
  stage = 'staff-login';
  const password = process.env.M46_ENGINEER_PASSWORD;
  assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
  ok(
    await writeStaff(jar, 'POST', '/v1/staff/auth/login', {
      email: 'm46-engineer@example.invalid',
      password,
    }),
    200,
  );
  const me = ok(await request('GET', '/v1/staff/auth/me', { jar }), 200);
  assert.equal(me.id, '46000000-0000-4000-8000-000000000022');
  let version = (await request('GET', staff, { jar })).etag;
  assert.match(version, /^"[0-9]+"$/);
  stage = 'staff-assignment';
  if (assign)
    for (const [method, suffix, body] of [
      ['PATCH', 'manager', { staffUserId: me.id }],
      [
        'POST',
        'transition',
        { toStatus: 'TRIAGE', reasonCode: 'TRIAGE_STARTED' },
      ],
      ['PATCH', 'engineer', { staffUserId: me.id }],
    ]) {
      const r = await writeStaff(jar, method, staff + '/' + suffix, body, {
        'Idempotency-Key': randomUUID(),
        'If-Match': version,
      });
      ok(r, 200);
      assert.match(r.etag, /^"[0-9]+"$/);
      assert.notEqual(r.etag, version);
      version = r.etag;
    }
  stage = 'negative-admission';
  const docs = ok(await request('GET', staff + '/documents', { jar }), 200);
  const doc = docs.find((x) => x.id === documentId);
  assert.ok(doc);
  assert.equal(doc.securityState, expectedState);
  assert.equal(doc.detectedMimeType, 'application/pdf');
  const blocked = await writeStaff(
    jar,
    'POST',
    extraction + '/documents/' + documentId + '/extractions',
    {},
    { 'Idempotency-Key': randomUUID(), 'If-Match': version },
  );
  ok(blocked, 404);
  assert.equal(blocked.json.code, 'NOT_FOUND');
  assert.deepEqual(
    ok(
      await request('GET', extraction + '/extractions?limit=20', { jar }),
      200,
    ),
    [],
  );
  ok(await request('GET', download, { jar }), 404);
  ok(await request('GET', download), 401);
  ok(await writeStaff(jar, 'POST', '/v1/staff/auth/logout'), 200);
  console.log(
    'PASS actual assigned engineer PDF scan-only extraction deny and L0',
  );
}
try {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_PDF_POSITIVE, 'sealed-synthetic-v1');
  for (const key of [
    'M46_PDF_DB_DRY',
    'M46_PDF_POSITIVE_CONTRACT_TEST',
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
    'M46_PROCESSOR_DATABASE_URL',
  ])
    assert.equal(process.env[key], undefined);
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_PDF_POS_RAW_DATABASE_URL, undefined);
  assert.equal(process.env.M46_PDF_POS_VERIFIER_DATABASE_URL, undefined);
  assert.equal(process.env.M46_PDF_POS_MONITOR_DATABASE_URL, undefined);
  assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (process.argv[2] === 'upload') await upload(input);
  else if (process.argv[2] === 'upload-negative') {
    assert.deepEqual(input, {});
    await upload({
      fixture_id: 'pdf-image-negative-v1',
      source_b64: imagePdf().toString('base64'),
    });
  } else if (process.argv[2] === 'deny') await deny(input);
  else throw new Error('INVALID_MODE');
} catch (e) {
  const code = /^PDF_HTTP_[A-Z0-9_]+$/.test(e?.message ?? '')
    ? e.message
    : (e?.name ?? 'ERROR');
  console.error('PDF_HTTP_STAGE:' + stage + ':' + code);
  process.exitCode = 1;
}
