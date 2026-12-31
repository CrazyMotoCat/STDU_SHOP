// M3 SRC-07: disposable fixture setup before the separately authenticated reader starts.
// This fixed program runs only in the attested private Nest container. No URL/file input.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reader = 'm3-file-reader@example.invalid';
const writer = 'm3-file-writer@example.invalid';
const engineer = 'm46-engineer@example.invalid';
const catalog = 'm46-catalog-admin@example.invalid';
const csv = Buffer.from(
  'sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n',
  'ascii',
);
const sha = 'c1ca850f50bcf3f016a450d743ebe2b6817f4eac7175364231b8cb35f17acbb1';
const shape = (x, keys) =>
  assert.deepEqual(Object.keys(x).sort(), [...keys].sort());
const id = (v) => {
  assert.match(v, uuid);
  return v;
};
const path = '/v1/staff/specifications/inquiries/';
const iq = '/v1/staff/inquiries/';
let stage = 'profile';
function client() {
  const cookies = new Map();
  return async function send(method, route, wanted, body, extra = {}) {
    assert.match(route, /^\/v1\//);
    const headers = {
      Origin: 'http://127.0.0.1:3000',
      Accept: 'application/json',
      ...extra,
    };
    if (cookies.size)
      headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const binary = Buffer.isBuffer(body);
    if (body !== undefined)
      headers['Content-Type'] = binary
        ? 'application/octet-stream'
        : 'application/json';
    const r = await fetch('http://127.0.0.1:3001' + route, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      ...(body === undefined
        ? {}
        : { body: binary ? body : JSON.stringify(body) }),
    });
    for (const field of r.headers.getSetCookie()) {
      const pair = field.split(';', 1)[0],
        i = pair.indexOf('=');
      if (i > 0) {
        const k = pair.slice(0, i),
          v = pair.slice(i + 1);
        if (v) cookies.set(k, v);
        else cookies.delete(k);
      }
    }
    const b = await r.json();
    if (r.status !== wanted)
      throw new Error(
        'HTTP_' +
          r.status +
          '_' +
          (/^[A-Z_]{1,48}$/.test(b?.code) ? b.code : 'STATUS'),
      );
    assert.ok(Object.hasOwn(b, 'data'));
    return b.data;
  };
}
async function write(c, method, route, body, status = 200, version) {
  const csrf = await c('GET', '/v1/staff/auth/csrf', 200);
  return c(method, route, status, body, {
    'X-CSRF-Token': csrf.token,
    'Idempotency-Key': randomUUID(),
    ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
  });
}
async function sign(email, password) {
  const c = client();
  await write(c, 'POST', '/v1/staff/auth/login', { email, password });
  const principal = await c('GET', '/v1/staff/auth/me', 200);
  id(principal.id);
  return [c, principal.id];
}
async function signed(email, password, action) {
  const [c, actor] = await sign(email, password);
  try {
    return await action(c, actor);
  } finally {
    await write(c, 'POST', '/v1/staff/auth/logout');
  }
}
async function run(input) {
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.HOST, '127.0.0.1');
  assert.equal(
    new URL(process.env.STAFF_DATABASE_URL).pathname,
    '/stdu_m46_isolated',
  );
  assert.equal(
    new URL(process.env.STAFF_DATABASE_URL).hostname,
    'm46-postgres',
  );
  const m = input.mode,
    pass = process.env.M46_ENGINEER_PASSWORD;
  stage = m;
  if (m === 'password-fixture') {
    shape(input, ['mode', 'reader', 'writer']);
    const { IdentityCrypto } = await import('/app/dist/identity/crypto.js');
    const crypto = new IdentityCrypto();
    const hashes = {};
    for (const [k, email] of [
      ['reader', reader],
      ['writer', writer],
    ]) {
      assert.match(input[k], /^[A-Za-z0-9_-]{40,64}$/);
      const generated = await crypto.hashPassword(input[k], email);
      assert.equal(crypto.isUsableHash(generated), true);
      // Verify the ordinary synthetic password via the application itself.
      // Keep errors and log output free of hashes/credentials.
      assert.equal(await crypto.verify(generated, input[k]), true);
      hashes[k] = generated;
    }
    return hashes;
  }
  if (m === 'upload-csv') {
    shape(input, ['mode']);
    assert.equal(csv.length, 47);
    assert.equal(createHash('sha256').update(csv).digest('hex'), sha);
    await (
      await import('/app/m46-restore-storage.mjs')
    ).prepareSourceStorage('/data/files');
    const guest = client(),
      cap = randomBytes(32).toString('base64url'),
      idem = () => ({ 'Idempotency-Key': randomUUID() }),
      auth = () => ({ ...idem(), 'X-Inquiry-Upload-Capability': cap });
    const inquiry = await guest(
      'POST',
      '/v1/public/inquiries',
      201,
      {
        kind: 'EQUIPMENT',
        contact: {
          contactName: 'Synthetic fixture',
          email: 'm3-file-guest@example.invalid',
        },
        equipmentLines: [
          { rawTitle: 'Synthetic fixture', quantity: '1', unit: 'pcs' },
        ],
        uploadCapability: cap,
      },
      idem(),
    );
    assert.match(inquiry.publicReference, /^inq-[a-f0-9]{24}$/);
    const intent = await guest(
      'POST',
      '/v1/public/inquiry-attachments/upload-intents',
      201,
      {
        filename: 'm3-file.csv',
        declaredMimeType: 'text/csv',
        expectedSha256: sha,
        sizeBytes: csv.length,
      },
      auth(),
    );
    id(intent.intentId);
    const receipt = await guest(
      'PUT',
      '/v1/public/inquiry-attachments/upload-intents/' +
        intent.intentId +
        '/content',
      201,
      csv,
      auth(),
    );
    assert.deepEqual(receipt, {
      accepted: true,
      sizeBytes: 47,
      securityState: 'QUARANTINED',
    });
    return { reference: inquiry.publicReference, intentId: intent.intentId };
  }
  if (m === 'assign') {
    shape(input, ['mode', 'inquiryId']);
    const root = iq + id(input.inquiryId);
    return signed(engineer, pass, async (c, actor) => {
      for (const [method, suffix, body] of [
        ['PATCH', 'manager', { staffUserId: actor }],
        [
          'POST',
          'transition',
          { toStatus: 'TRIAGE', reasonCode: 'TRIAGE_STARTED' },
        ],
        ['PATCH', 'engineer', { staffUserId: actor }],
      ]) {
        const x = await c('GET', root, 200);
        assert.ok(Number.isInteger(x.version));
        await write(c, method, root + '/' + suffix, body, 200, x.version);
      }
      return { assigned: true };
    });
  }
  if (m === 'extract-csv') {
    shape(input, ['mode', 'inquiryId', 'documentId']);
    return signed(engineer, pass, async (c) => {
      const x = await c('GET', iq + id(input.inquiryId), 200);
      const r = await write(
        c,
        'POST',
        path +
          input.inquiryId +
          '/documents/' +
          id(input.documentId) +
          '/extractions',
        {},
        200,
        x.version,
      );
      assert.equal(r.documentId, input.documentId);
      assert.equal(r.state, 'COMPLETE');
      assert.equal(r.candidateCount, 3);
      assert.equal(r.result.original.sha256, sha);
      assert.equal(r.result.original.size_bytes, csv.length);
      assert.equal(r.result.original.format, 'CSV');
      return { runId: id(r.runId) };
    });
  }
  if (m === 'plan') {
    shape(input, ['mode', 'format', 'inquiryId', 'runId']);
    assert.ok(['csv', 'pdf'].includes(input.format));
    const pdf = input.format === 'pdf',
      root =
        path +
        id(input.inquiryId) +
        '/' +
        (pdf ? 'pdf-extractions' : 'extractions') +
        '/' +
        id(input.runId) +
        '/match-plans';
    return signed(engineer, pass, async (c) => {
      const created = await write(c, 'POST', root, {}, 200, 0),
        head = await c('GET', root + '/current', 200);
      assert.equal(head.planId, id(created.planId));
      assert.equal(head.version, 1);
      assert.equal(head.runId, input.runId);
      assert.equal(head.isHead, true);
      assert.equal(head.needsRefresh, false);
      const ordinal = pdf ? 4 : 3;
      const rows = await c(
        'GET',
        root +
          '/' +
          head.planId +
          '/rows?afterOrdinal=' +
          (ordinal - 1) +
          '&limit=1',
        200,
      );
      assert.equal(rows.length, 1);
      const row = rows[0];
      assert.equal(row.ref.ordinal, ordinal);
      assert.equal(row.candidate.row_kind, 'DATA');
      assert.equal(row.candidate.parsed_fields.sku, pdf ? 'MX18-0' : 'MX17');
      assert.equal(row.status, 'NEEDS_MANUAL_REVIEW');
      assert.equal(row.catalog, null);
      assert.equal(row.exactSkuCandidateCount, 0);
      assert.deepEqual(row.exactSkuCandidates, []);
      assert.equal(row.rowConfirmationRef, null);
      assert.equal(row.manualDecision, null);
      assert.equal(
        row.candidate.parsed_fields.quantity_decimal,
        pdf ? '2.125' : '2.25',
      );
      assert.equal(row.candidate.parsed_fields.unit, 'pcs');
      return { planId: head.planId };
    });
  }
  if (m === 'offers') {
    shape(input, ['mode', 'format', 'writer']);
    assert.ok(['csv', 'pdf'].includes(input.format));
    const brand = await signed(catalog, pass, (c) =>
      write(
        c,
        'POST',
        '/v1/staff/catalog/brands',
        { slug: 'm3-file-brand', name: 'M3 File Test' },
        201,
      ),
    );
    id(brand.id);
    return signed(writer, input.writer, async (c) => {
      const offers = [];
      for (const [currency, price, expires] of [
        ['CNY', '14.25', '2099-12-01'],
        ['RUB', '980', '2022-01-02'],
      ]) {
        const supplier = await write(
          c,
          'POST',
          '/v1/staff/suppliers',
          { legalName: 'M3 File Test ' + currency },
          201,
        );
        const out = await write(
          c,
          'POST',
          '/v1/staff/supplier-offers',
          {
            supplierId: id(supplier.id),
            brandId: brand.id,
            manufacturerName: 'M3 File Test',
            originalPartNumber: input.format === 'csv' ? 'MX17' : 'MX18-0',
            modification: null,
            modificationEvidence: 'CONFIRMED_NONE',
            purchaseCost: price,
            currency,
            expiresAt: expires + 'T00:00:00Z',
            sourceObservedAt: '2021-01-02T03:04:05.123456Z',
            ...(currency === 'CNY' ? { leadTimeText: '5 дней' } : {}),
          },
          201,
        );
        offers.push({
          id: id(out.id),
          revisionId: id(out.revisionId),
          currency,
        });
      }
      return { offers };
    });
  }
  throw new Error('BAD_MODE');
}
try {
  const result = await run(JSON.parse(readFileSync(0, 'utf8')));
  console.log(JSON.stringify(result));
} catch (e) {
  console.error(
    'M3_FILE_FIXTURE_FAILURE:' +
      (/^[a-z-]+$/.test(stage) ? stage : 'input') +
      ':' +
      (/^HTTP_\d+_[A-Z_]+$/.test(e?.message)
        ? e.message
        : e?.name === 'AssertionError'
          ? 'ASSERT'
          : 'ERROR'),
  );
  process.exitCode = 1;
}
