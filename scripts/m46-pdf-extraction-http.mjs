// Real staff HTTP against the isolated application; owner synchronizes actual
// parser suspension, revocation and PG rollback using private tmpfs markers.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const base = 'http://127.0.0.1:3001',
  origin = 'http://127.0.0.1:3000';
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const profile = 'PDF-TEXT-1';
let stage = 'initial';
function canonical(x) {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (x && typeof x === 'object')
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(x[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(x);
}
const digest = (x) =>
  createHash('sha256').update(canonical(x), 'ascii').digest('hex');
async function request(method, path, { jar, body, headers = {}, signal } = {}) {
  const h = { Origin: origin, Accept: 'application/json', ...headers };
  if (jar?.size) h.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, {
    method,
    headers: h,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (jar)
    for (const cookie of r.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0],
        i = pair.indexOf('=');
      if (i > 0) {
        const val = pair.slice(i + 1);
        if (val) jar.set(pair.slice(0, i), val);
        else jar.delete(pair.slice(0, i));
      }
    }
  return {
    status: r.status,
    json: await r.json().catch(() => null),
    etag: r.headers.get('etag'),
  };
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
async function csrf(jar) {
  return ok(await request('GET', '/v1/staff/auth/csrf', { jar }), 200).token;
}
async function write(jar, method, path, body = {}, headers = {}, signal) {
  return request(method, path, {
    jar,
    body,
    headers: { 'X-CSRF-Token': await csrf(jar), ...headers },
    signal,
  });
}
async function login(email) {
  const jar = new Map();
  ok(
    await write(jar, 'POST', '/v1/staff/auth/login', {
      email,
      password: process.env.M46_ENGINEER_PASSWORD,
    }),
    200,
  );
  ok(await request('GET', '/v1/staff/auth/me', { jar }), 200);
  return jar;
}
const staff = (x) => '/v1/staff/inquiries/' + x.inquiryId;
const specs = (x) => '/v1/staff/specifications/inquiries/' + x.inquiryId;
const path = (x) =>
  specs(x) + '/documents/' + x.documentId + '/pdf-extractions';
const readPath = (x, run) => specs(x) + '/pdf-extractions/' + run;
async function version(x, jar) {
  const reply = await request('GET', staff(x), { jar });
  ok(reply, 200);
  assert.match(reply.etag, /^"[0-9]+"$/);
  return reply.etag;
}
async function mark(name, value = 'ready') {
  assert.match(name, /^[a-z-]+$/);
  const p = '/tmp/m46-' + name;
  await writeFile(p + '.new', value, { flag: 'wx', mode: 0o600 });
  await rename(p + '.new', p);
}
async function until(name) {
  assert.match(name, /^[a-z-]+$/);
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    try {
      return await readFile('/tmp/m46-' + name, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    await delay(100);
  }
  throw new Error('MARKER_TIMEOUT');
}
function expected(x) {
  const candidates = [],
    width = x.pages === 2 ? 1 : 2;
  for (let page = 1; page <= x.pages; page++)
    for (let j = 0; j < width; j++) {
      const sku = 'MX' + (page + 16) + '-' + j,
        qty = page + j + '.125';
      for (const [off, text] of [
        [1, 'SKU | QUANTITY | UNIT'],
        [2, sku + ' | ' + qty + ' | pcs'],
      ]) {
        const line = 2 * j + off,
          header = off === 1;
        candidates.push({
          ordinal: candidates.length + 1,
          coordinate: { row_start: line, row_end: line, sheet: null, page },
          row_kind: header ? 'HEADER' : 'DATA',
          hierarchy: [],
          original_text: text,
          original_cells: text.split('|').map((value, k) => ({
            column: k + 1,
            coordinate: 'P' + page + ':L' + line + ':C' + (k + 1),
            value,
            kind: 'TEXT',
          })),
          parsed_fields: {
            name: null,
            sku: header ? null : sku,
            unit: header ? null : 'pcs',
            quantity_decimal: header ? null : qty,
            notes: null,
          },
          mapping_confidence: header ? 'NOT_DATA' : 'EXPLICIT_COLUMNS',
          warnings: [],
        });
      }
    }
  const header = {
    contract_version: 'R1-011-synthetic-candidates-draft.1',
    parser_version: 'specification-extraction/0.1.0',
    original: { sha256: x.sha, size_bytes: x.size, format: 'PDF' },
    status: width === 1 ? 'CANDIDATES_ONLY' : 'NEEDS_MANUAL_REVIEW',
    warnings: width === 1 ? [] : ['PDF_OVERLAPPING_STREAMS'],
    csv_encoding: null,
    csv_delimiter: null,
    decimal_separator: '.',
    sheet_names: [],
    page_count: x.pages,
  };
  assert.equal(
    digest({ ...header, candidates }),
    x.pages === 2
      ? '5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2'
      : 'e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb',
  );
  return { header, candidates };
}
function checkSummary(x, r, full = true) {
  assert.deepEqual(
    Object.keys(r).sort(),
    [
      'runId',
      'documentId',
      'state',
      'candidateCount',
      'createdAt',
      'result',
      'profile',
      'scanReceiptSha256',
      'manifestSha256',
    ].sort(),
  );
  assert.match(r.runId, uuid);
  assert.equal(r.documentId, x.documentId);
  assert.equal(r.profile, profile);
  assert.equal(r.scanReceiptSha256, x.receiptSha);
  assert.equal(r.manifestSha256, x.manifestSha);
  assert.ok(Number.isFinite(Date.parse(r.createdAt)));
  if (full) {
    const { header, candidates } = expected(x);
    assert.equal(r.state, x.pages === 2 ? 'COMPLETE' : 'NEEDS_MANUAL_REVIEW');
    assert.equal(r.candidateCount, candidates.length);
    assert.deepEqual(r.result, header);
  }
}
async function inspect(x, r, jar) {
  checkSummary(x, r);
  const { candidates } = expected(x);
  const p = readPath(x, r.runId);
  assert.deepEqual(ok(await request('GET', p, { jar }), 200), r);
  let after = 0;
  const actual = [];
  for (let i = 0; i < 11; i++) {
    const reply = await request(
      'GET',
      p + '/candidates?limit=7' + (after ? '&after=' + after : ''),
      { jar },
    );
    const batch = ok(reply, 200);
    assert.ok(Array.isArray(batch) && batch.length > 0 && batch.length <= 7);
    actual.push(...batch);
    const next = reply.json.meta.nextCursor;
    if (next === null) break;
    assert.equal(Number(next), actual.at(-1).ordinal);
    assert.ok(Number(next) > after);
    after = Number(next);
  }
  assert.deepEqual(actual, candidates);
  const list = ok(
    await request('GET', specs(x) + '/pdf-extractions?limit=50', { jar }),
    200,
  );
  assert.ok(list.some((y) => y.runId === r.runId));
  return r;
}
async function noOriginal(x, jar) {
  ok(
    await request(
      'GET',
      staff(x) + '/documents/' + x.documentId + '/download',
      { jar },
    ),
    404,
  );
  ok(
    await request('GET', staff(x) + '/documents/' + x.documentId + '/download'),
    401,
  );
}
async function oldDenied(x, r, jar, v) {
  ok(
    await write(
      jar,
      'POST',
      specs(x) + '/documents/' + x.documentId + '/extractions',
      {},
      { 'Idempotency-Key': randomUUID(), 'If-Match': v },
    ),
    404,
  );
  assert.deepEqual(
    ok(await request('GET', specs(x) + '/extractions?limit=50', { jar }), 200),
    [],
  );
  if (r) {
    const old = specs(x) + '/extractions/' + r.runId;
    ok(await request('GET', old, { jar }), 404);
    ok(await request('GET', old + '/candidates?limit=7', { jar }), 404);
    ok(
      await write(
        jar,
        'POST',
        old + '/match-plans',
        {},
        { 'Idempotency-Key': randomUUID(), 'If-Match': '"0"' },
      ),
      404,
    );
    ok(await request('GET', old + '/engineering/current', { jar }), 404);
  }
  await noOriginal(x, jar);
}
async function parserDeny(sha, size, token) {
  // Valid exact header grammar with either a forged token or unsealed hash;
  // no bytes sent at all. Service must deny at the header boundary.
  const wire = [
    'POST /internal/v1/m46/pdf-extract HTTP/1.1',
    'Host: m46-pdf-parser:8000',
    'Authorization: Bearer ' + token,
    'Content-Type: application/octet-stream',
    'Content-Length: ' + size,
    'X-Source-Sha256: ' + sha,
    'X-Source-Policy: spec-processing-v1',
    'Accept: application/json',
    'Connection: close',
    '',
    '',
  ].join('\r\n');
  const received = await new Promise((resolve, reject) => {
    const s = createConnection({ host: 'm46-pdf-parser', port: 8000 });
    let b = '';
    s.setTimeout(3000, () => s.destroy(new Error('PARSER_TIMEOUT')));
    s.on('connect', () => s.write(wire, 'ascii'));
    s.on('data', (x) => {
      b += x.toString('ascii');
      if (b.length > 1024) s.destroy(new Error('PARSER_OVERFLOW'));
    });
    s.on('end', () => resolve(b));
    s.on('error', reject);
  });
  assert.equal(
    received,
    'HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
  );
}
async function scenario(input) {
  const [a, b] = input.fixtures,
    negative = input.negative;
  for (const x of [a, b, negative]) {
    assert.match(x.documentId, uuid);
    assert.match(x.inquiryId, uuid);
  }
  for (const x of [a, b]) {
    assert.match(x.sha, hex);
    assert.match(x.receiptSha, hex);
    assert.match(x.manifestSha, hex);
    expected(x);
  }
  assert.equal(a.pages, 2);
  assert.equal(b.pages, 16);
  stage = 'parser-auth-boundary';
  await parserDeny(a.sha, a.size, randomBytes(32).toString('base64url'));
  await parserDeny('0'.repeat(64), a.size, process.env.M46_PDF_PARSER_TOKEN);
  stage = 'staff-authorization';
  const jar = await login('m46-engineer@example.invalid'),
    foreign = await login('m46-other@example.invalid'),
    denied = await login('m46-no-spec-read@example.invalid'),
    reader = await login('m46-spec-reader@example.invalid');
  const va = await version(a, jar),
    vb = await version(b, jar),
    vn = await version(negative, jar);
  const start = (x, v, key = randomUUID(), signal) =>
    write(
      jar,
      'POST',
      path(x),
      {},
      { 'Idempotency-Key': key, 'If-Match': v },
      signal,
    );
  const cmd = { 'Idempotency-Key': randomUUID(), 'If-Match': va };
  ok(await request('POST', path(a), { body: {}, headers: cmd }), 401);
  ok(await request('POST', path(a), { jar, body: {}, headers: cmd }), 403);
  ok(await write(denied, 'POST', path(a), {}, cmd), 403);
  ok(await write(reader, 'POST', path(a), {}, cmd), 403);
  ok(await write(foreign, 'POST', path(a), {}, cmd), 404);
  ok(await start(a, '"1"'), 409);
  ok(await start(negative, vn), 404);
  await noOriginal(negative, jar);
  stage = 'concurrent-first-extraction';
  const ka = randomUUID(),
    kb = randomUUID(),
    t = await csrf(jar);
  const race = await Promise.all(
    [0, 1].map(() =>
      request('POST', path(a), {
        jar,
        body: {},
        headers: { 'X-CSRF-Token': t, 'Idempotency-Key': ka, 'If-Match': va },
      }),
    ),
  );
  const wins = race.filter((r) => r.status === 200);
  assert.ok(
    wins.length >= 1 && race.every((r) => [200, 409].includes(r.status)),
  );
  const ra = ok(wins[0], 200);
  assert.ok(wins.every((r) => r.json.data.runId === ra.runId));
  assert.deepEqual(ok(await start(a, va, ka), 200), ra);
  await inspect(a, ra, jar);
  stage = 'second-overlap-extraction';
  const rb = ok(await start(b, vb, kb), 200);
  await inspect(b, rb, jar);
  assert.deepEqual(ok(await start(b, vb, kb), 200), rb);
  assert.ok(ra.runId !== rb.runId);
  const changed = await start(b, vb, ka);
  ok(changed, 409);
  assert.equal(changed.json.code, 'IDEMPOTENCY_KEY_REUSED');
  ok(await request('GET', readPath(a, ra.runId)), 401);
  ok(await request('GET', readPath(a, ra.runId), { jar: denied }), 403);
  ok(await request('GET', readPath(b, ra.runId), { jar }), 404);
  assert.deepEqual(
    ok(await request('GET', readPath(a, ra.runId), { jar: reader }), 200),
    ra,
  );
  await oldDenied(a, ra, jar, va);
  await oldDenied(b, rb, jar, vb);
  await mark(
    'pdf-success',
    JSON.stringify({
      first: ra.runId,
      second: rb.runId,
      firstKey: ka,
      secondKey: kb,
    }),
  );
  await until('pdf-success-checked');
  // Each negative uses a fresh command on an actual previously qualified doc.
  stage = 'parser-outage';
  const outage = randomUUID();
  await mark('pdf-outage-key', outage);
  await until('pdf-outage-ready');
  const fail = await start(b, vb, outage);
  ok(fail, 503);
  assert.equal(fail.json.code, 'DEPENDENCY_UNAVAILABLE');
  await mark('pdf-outage-done');
  await until('pdf-outage-restored');
  stage = 'client-cancel';
  const abortKey = randomUUID(),
    controller = new AbortController();
  await mark('pdf-abort-key', abortKey);
  await until('pdf-abort-ready');
  const pendingAbort = start(b, vb, abortKey, controller.signal);
  void pendingAbort.catch(() => {});
  await until('pdf-abort-dispatched');
  controller.abort();
  await assert.rejects(pendingAbort);
  await mark('pdf-abort-done');
  await until('pdf-abort-restored');
  stage = 'staff-cancel';
  const revoke = randomUUID(),
    cancelKey = randomUUID();
  await mark('pdf-revoke-key', revoke);
  await until('pdf-revoke-ready');
  const pending = start(b, vb, revoke);
  void pending.catch(() => {});
  const run = await until('pdf-revoke-run');
  assert.match(run, uuid);
  const cancel = readPath(b, run) + '/cancel';
  const revoked = ok(
    await write(jar, 'POST', cancel, {}, { 'Idempotency-Key': cancelKey }),
    200,
  );
  checkSummary(b, revoked, false);
  assert.equal(revoked.runId, run);
  assert.equal(revoked.state, 'REVOKED');
  assert.equal(revoked.candidateCount, 0);
  assert.equal(revoked.result, null);
  assert.deepEqual(
    ok(
      await write(jar, 'POST', cancel, {}, { 'Idempotency-Key': cancelKey }),
      200,
    ),
    revoked,
  );
  ok(
    await write(jar, 'POST', cancel, {}, { 'Idempotency-Key': randomUUID() }),
    409,
  );
  const wrongCancel = await write(
    jar,
    'POST',
    readPath(b, rb.runId) + '/cancel',
    {},
    { 'Idempotency-Key': cancelKey },
  );
  ok(wrongCancel, 409);
  assert.equal(wrongCancel.json.code, 'IDEMPOTENCY_KEY_REUSED');
  const ended = await pending;
  ok(ended, 503);
  assert.equal(ended.json.code, 'DEPENDENCY_UNAVAILABLE');
  await mark('pdf-revoke-done');
  await until('pdf-revoke-restored');
  stage = 'atomic-rollback';
  const rollback = randomUUID();
  await mark('pdf-rollback-key', rollback);
  await until('pdf-rollback-ready');
  const rolled = await start(b, vb, rollback);
  ok(rolled, 503);
  assert.equal(rolled.json.code, 'DEPENDENCY_UNAVAILABLE');
  await mark('pdf-rollback-done');
  await until('pdf-rollback-restored');
  stage = 'actual-post-failure-success';
  const recoverKey = randomUUID();
  const recovered = ok(await start(b, vb, recoverKey), 200);
  await inspect(b, recovered, jar);
  for (const key of [outage, abortKey, revoke, rollback])
    ok(await start(b, vb, key), 409);
  await mark(
    'pdf-recovered',
    JSON.stringify({ run: recovered.runId, key: recoverKey }),
  );
  await until('pdf-recovery-checked');
  stage = 'active-corpus-revocation';
  const revokedKey = randomUUID();
  await mark('pdf-corpus-key', revokedKey);
  await until('pdf-corpus-ready');
  const active = start(a, va, revokedKey);
  void active.catch(() => {});
  await until('pdf-corpus-revoked');
  const stale = await active;
  ok(stale, 503);
  assert.equal(stale.json.code, 'DEPENDENCY_UNAVAILABLE');
  await mark('pdf-corpus-done');
  await until('pdf-corpus-restored');
  {
    const staleReplay = await start(a, va, ka);
    ok(staleReplay, 409);
    assert.equal(staleReplay.json.code, 'VERSION_CONFLICT');
  }
  ok(await start(a, va), 404);
  await inspect(a, ra, jar);
  await inspect(b, rb, jar);
  stage = 'actual-health-loss';
  await mark('pdf-health-key');
  await until('pdf-health-lost');
  {
    const staleReplay = await start(b, vb, kb);
    ok(staleReplay, 409);
    assert.equal(staleReplay.json.code, 'VERSION_CONFLICT');
  }
  ok(await start(b, vb), 404);
  await inspect(b, rb, jar);
  await mark('pdf-health-denied');
  await until('pdf-health-restored');
  {
    const staleReplay = await start(b, vb, kb);
    ok(staleReplay, 409);
    assert.equal(staleReplay.json.code, 'VERSION_CONFLICT');
  }
  ok(await start(b, vb), 404);
  await inspect(b, recovered, jar);
  await noOriginal(a, jar);
  await noOriginal(b, jar);
  for (const j of [jar, foreign, denied, reader])
    ok(await write(j, 'POST', '/v1/staff/auth/logout'), 200);
  console.log(
    'PASS actual sealed PDF extraction, exact immutable provenance, ACL, replay, cancellation, rollback and stale admission denial',
  );
}
try {
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_PDF_POSITIVE, 'sealed-synthetic-v1');
  assert.equal(process.env.M46_PDF_EXTRACTION, 'sealed-synthetic-v1');
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_PDF_PARSER_URL, 'http://m46-pdf-parser:8000');
  assert.match(process.env.M46_PDF_PARSER_TOKEN, /^[A-Za-z0-9_-]{43}$/);
  for (const k of [
    'M46_PDF_DB_DRY',
    'M46_PDF_POSITIVE_CONTRACT_TEST',
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
    'M46_PROCESSOR_DATABASE_URL',
    'M46_PDF_POS_RAW_DATABASE_URL',
    'M46_PDF_POS_VERIFIER_DATABASE_URL',
    'M46_PDF_POS_MONITOR_DATABASE_URL',
    'MIGRATION_DATABASE_URL',
  ])
    assert.equal(process.env[k], undefined);
  const input = JSON.parse(await readFile('/dev/stdin', 'utf8'));
  if (process.argv[2] === 'pre-scan') {
    stage = 'pre-scan';
    assert.match(input.documentId, uuid);
    assert.match(input.inquiryId, uuid);
    const jar = await login('m46-engineer@example.invalid'),
      v = await version(input, jar);
    ok(
      await write(
        jar,
        'POST',
        path(input),
        {},
        { 'Idempotency-Key': randomUUID(), 'If-Match': v },
      ),
      404,
    );
    assert.deepEqual(
      ok(
        await request('GET', specs(input) + '/pdf-extractions?limit=50', {
          jar,
        }),
        200,
      ),
      [],
    );
    await noOriginal(input, jar);
    ok(await write(jar, 'POST', '/v1/staff/auth/logout'), 200);
    console.log('PASS actual pre-scan PDF admission denied');
  } else if (process.argv.length === 2) await scenario(input);
  else throw new Error('INVALID_MODE');
} catch (e) {
  const code = /^PDF_HTTP_[A-Z0-9_]+$/.test(e?.message ?? '')
    ? e.message
    : (e?.name ?? 'ERROR');
  console.error('PDF_EXTRACTION_STAGE:' + stage + ':' + code);
  process.exitCode = 1;
}
