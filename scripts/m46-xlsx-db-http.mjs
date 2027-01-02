// Actual guest/authorized staff HTTP over the owned API container loopback.
// Independent owner resolves the public receipt + intent to exact DB rows.
// No raw capability, credentials, fixture bytes or private storage keys logged.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readSync } from 'node:fs';
const base = 'http://127.0.0.1:3001',
  origin = 'http://127.0.0.1:3000';
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const cases = {
  'e2e07-store': [
    4073,
    '960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d',
  ],
  'e2e07-deflate': [
    2209,
    '6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258',
  ],
  'av-control': [
    2280,
    'e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f',
  ],
};
const mime =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Closed diagnostic vocabulary. Never print an exception, request, response body,
// credential, URL or unrecognized server code, even when a check fails.
const knownCodes = new Set([
  'VALIDATION_ERROR',
  'AUTH_REQUIRED',
  'INVALID_CREDENTIALS',
  'FORBIDDEN',
  'PASSWORD_CHANGE_REQUIRED',
  'CSRF_INVALID',
  'ORIGIN_FORBIDDEN',
  'NOT_FOUND',
  'FILE_NOT_ACCESSIBLE',
  'VERSION_CONFLICT',
  'INVALID_STATE_TRANSITION',
  'ALREADY_AUTHENTICATED',
  'RATE_LIMITED',
  'UNSUPPORTED_MEDIA_TYPE',
  'FILE_TOO_LARGE',
  'FILE_REJECTED',
  'IDEMPOTENCY_KEY_REUSED',
  'AUDIT_UNAVAILABLE',
  'DEPENDENCY_UNAVAILABLE',
  'INTERNAL_ERROR',
]);
let stage = 'setup',
  lastStatus = 0,
  lastCode = 'NO_CODE';
function enter(next) {
  stage = next;
  lastStatus = 0;
  lastCode = 'NO_CODE';
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function request(method, path, { body, headers = {}, jar } = {}) {
  lastStatus = 0;
  lastCode = 'NO_CODE';
  const h = { Origin: origin, Accept: 'application/json', ...headers };
  if (jar?.size) h.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
  if (body !== undefined && !Buffer.isBuffer(body))
    h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, {
    method,
    headers: h,
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
    ...(body === undefined
      ? {}
      : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }),
  });
  lastStatus = r.status;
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
  const chunks = [];
  let length = 0;
  if (r.body) {
    for await (const chunk of r.body) {
      length += chunk.byteLength;
      assert.ok(length <= 64 * 1024);
      chunks.push(Buffer.from(chunk));
    }
  }
  const bytes = Buffer.concat(chunks, length);
  const contentType = r.headers.get('content-type') ?? '';
  let json = null;
  if (contentType.startsWith('application/json')) {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (knownCodes.has(json?.code)) lastCode = json.code;
  }
  return {
    status: r.status,
    json,
    etag: r.headers.get('etag'),
    disposition: r.headers.get('content-disposition'),
    length,
    contentType,
  };
}
function ok(r, status) {
  if (r.status !== status) throw new Error('HTTP_STATUS_MISMATCH');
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
  enter('guest-create');
  const capability = randomBytes(32).toString('base64url');
  const inquiry = ok(
    await request('POST', '/v1/public/inquiries', {
      headers: { 'Idempotency-Key': randomUUID() },
      body: {
        kind: 'EQUIPMENT',
        contact: {
          contactName: 'Synthetic XLSX fixture',
          email: 'm46-xlsx-guest@example.invalid',
        },
        equipmentLines: [
          {
            rawTitle: 'Synthetic XLSX evidence only',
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
  enter('guest-intent');
  const auth = { 'X-Inquiry-Upload-Capability': capability };
  const intent = ok(
    await request('POST', '/v1/public/inquiry-attachments/upload-intents', {
      headers: { ...auth, 'Idempotency-Key': randomUUID() },
      body: {
        filename: input.fixture_id + '.xlsx',
        declaredMimeType: mime,
        expectedSha256: sha,
        sizeBytes: size,
      },
    }),
    201,
  );
  assert.match(intent.intentId, uuid);
  enter('guest-content');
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
// Match the exact public-safe StaffError messages from identity/errors.ts.
const denyMessages = {
  FILE_NOT_ACCESSIBLE: 'The file metadata is not accessible.',
  AUTH_REQUIRED: 'Authentication is required.',
  NOT_FOUND: 'The requested resource was not found.',
};
function assertDenied(denied, status, code) {
  ok(denied, status);
  // The closed JSON error shape is not a private source stream or byte body.
  assert.ok(denied.contentType.startsWith('application/json'));
  assert.ok(denied.length <= 2048);
  assert.equal(denied.disposition, null);
  assert.equal(denied.json?.code, code);
  assert.deepEqual(Object.keys(denied.json).sort(), [
    'code',
    'message',
    'requestId',
  ]);
  assert.equal(denied.json.message, denyMessages[code]);
  assert.match(denied.json.requestId, uuid);
  assert.equal(denied.json?.data, undefined);
}
async function deny(input) {
  assert.deepEqual(Object.keys(input).sort(), ['documentId', 'inquiryId']);
  for (const value of Object.values(input)) assert.match(value, uuid);
  const { inquiryId, documentId } = input;
  const staff = '/v1/staff/inquiries/' + inquiryId;
  const extraction = '/v1/staff/specifications/inquiries/' + inquiryId;
  const download = staff + '/documents/' + documentId + '/download';
  const jar = new Map();
  enter('staff-login');
  const password = process.env.M46_ENGINEER_PASSWORD;
  assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
  ok(
    await writeStaff(jar, 'POST', '/v1/staff/auth/login', {
      email: 'm46-engineer@example.invalid',
      password,
    }),
    200,
  );
  enter('staff-identity');
  const me = ok(await request('GET', '/v1/staff/auth/me', { jar }), 200);
  assert.equal(me.id, '46000000-0000-4000-8000-000000000022');
  enter('staff-detail');
  const detail = await request('GET', staff, { jar });
  ok(detail, 200);
  let version = detail.etag;
  assert.match(version, /^"[0-9]+"$/);
  for (const [method, suffix, body] of [
    ['PATCH', 'manager', { staffUserId: me.id }],
    [
      'POST',
      'transition',
      { toStatus: 'TRIAGE', reasonCode: 'TRIAGE_STARTED' },
    ],
    ['PATCH', 'engineer', { staffUserId: me.id }],
  ]) {
    enter('staff-' + suffix);
    const r = await writeStaff(jar, method, staff + '/' + suffix, body, {
      'Idempotency-Key': randomUUID(),
      'If-Match': version,
    });
    ok(r, 200);
    assert.match(r.etag, /^"[0-9]+"$/);
    assert.notEqual(r.etag, version);
    version = r.etag;
  }
  enter('staff-documents');
  const docs = ok(await request('GET', staff + '/documents', { jar }), 200);
  const doc = docs.find((x) => x.id === documentId);
  assert.ok(doc);
  assert.equal(doc.securityState, 'SCAN_ERROR');
  assert.equal(doc.detectedMimeType, mime);
  enter('staff-extract');
  const blocked = await writeStaff(
    jar,
    'POST',
    extraction + '/documents/' + documentId + '/extractions',
    {},
    { 'Idempotency-Key': randomUUID(), 'If-Match': version },
  );
  assertDenied(blocked, 404, 'NOT_FOUND');
  enter('staff-extractions');
  assert.deepEqual(
    ok(
      await request('GET', extraction + '/extractions?limit=20', { jar }),
      200,
    ),
    [],
  );
  enter('staff-download');
  const staffDenied = await request('GET', download, { jar });
  // The actual assigned engineer reaches downloadDocument, which refuses
  // release with FILE_NOT_ACCESSIBLE (404), while a guest is unauthenticated.
  assertDenied(staffDenied, 404, 'FILE_NOT_ACCESSIBLE');
  enter('guest-download');
  const guestDenied = await request('GET', download);
  assertDenied(guestDenied, 401, 'AUTH_REQUIRED');
  enter('staff-logout');
  ok(await writeStaff(jar, 'POST', '/v1/staff/auth/logout'), 200);
  console.log(
    JSON.stringify({
      staffDenied: staffDenied.status,
      guestDenied: guestDenied.status,
      extractionDenied: blocked.status,
    }),
  );
}
try {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_XLSX_RAW_DATABASE_URL, undefined);
  assert.equal(process.env.M46_XLSX_DB_VERIFIER_DATABASE_URL, undefined);
  assert.equal(process.env.M46_XLSX_MONITOR_DATABASE_URL, undefined);
  assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
  const raw = Buffer.alloc(8193);
  let length = 0;
  while (length < raw.length) {
    const n = readSync(0, raw, length, raw.length - length, null);
    if (!n) break;
    length += n;
  }
  assert.ok(length > 0 && length <= 8192);
  const inputText = new TextDecoder('utf-8', { fatal: true }).decode(
    raw.subarray(0, length),
  );
  assert.equal(process.argv.length, 3);
  const input = JSON.parse(inputText);
  if (process.argv[2] === 'upload') await upload(input);
  else if (process.argv[2] === 'deny') await deny(input);
  else throw new Error('INVALID_MODE');
} catch (e) {
  const cause =
    e?.message === 'HTTP_STATUS_MISMATCH'
      ? 'STATUS_MISMATCH'
      : e?.code === 'ERR_ASSERTION'
        ? 'ASSERTION'
        : e?.name === 'TimeoutError' || e?.name === 'AbortError'
          ? 'TIMEOUT'
          : e?.name === 'SyntaxError'
            ? 'MALFORMED'
            : e?.name === 'TypeError'
              ? 'TYPE_ERROR'
              : 'ERROR';
  const status =
    Number.isInteger(lastStatus) && lastStatus >= 100 && lastStatus <= 599
      ? lastStatus
      : 0;
  console.log(`XLSX_HTTP_STAGE:${stage}:${cause}:${status}:${lastCode}`);
  process.exitCode = 1;
}
