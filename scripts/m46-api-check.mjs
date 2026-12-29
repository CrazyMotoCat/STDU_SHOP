// Runs in the restricted application container. HTTP login, guest upload and staff
// assignments, extraction, catalogue matching and group decisions use real Nest
// routes. Direct service calls remain only for the existing .1/.2 fault controls.
import assert from 'node:assert/strict';
import { startBrowserRelay } from './m46-browser-relay.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { prepareSourceStorage } from './m46-restore-storage.mjs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  csv,
  unsupportedCsv,
  warningCsv,
  readDeniedEmail,
  catalogAdminEmail,
  specReaderEmail,
  assignedReaderEmail,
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
let closeBrowserRelay;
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
async function matchAcceptance({
  jar,
  other,
  deniedReader,
  extractionDetail,
  receipt,
  inquiryId,
  result,
}) {
  setStage('real independent catalog publication and exact SKU ambiguity');
  const admin = await login(catalogAdminEmail);
  const reader = await login(specReaderEmail);
  const assignedReader = await login(assignedReaderEmail);
  const catalog = '/v1/staff/catalog';
  const catWrite = async (path, body, method = 'POST', expected = 201) =>
    ok(await writeStaff(admin.jar, method, catalog + path, body), expected);
  const catGet = async (path) =>
    ok(await req('GET', catalog + path, { jar: admin.jar }), 200);
  const category = await catWrite('/categories', {
    slug: 'm46-match-category',
    name: 'Synthetic M46 catalogue',
  });
  const publish = async (productId) => {
    const path = '/products/' + productId;
    const draft = await catGet(path);
    await catWrite(
      path + '/submit',
      { expectedVersion: draft.version },
      'POST',
      200,
    );
    const pending = await catGet(path);
    assert.match(pending.pendingRevisionId, documentIdPattern);
    await catWrite(
      path + '/review',
      {
        expectedVersion: pending.version,
        revisionId: pending.pendingRevisionId,
        decision: 'PUBLISH',
      },
      'POST',
      200,
    );
    const live = await catGet(path);
    assert.match(live.publishedRevisionId, documentIdPattern);
    assert.equal(live.publicationState, 'PUBLISHED');
    return live;
  };
  const products = [];
  for (const suffix of ['a', 'b']) {
    const brand = await catWrite('/brands', {
      slug: 'm46-match-brand-' + suffix,
      name: 'Synthetic brand ' + suffix,
    });
    const product = await catWrite('/products', {
      slug: 'm46-match-product-' + suffix,
      categoryId: category.id,
      brandId: brand.id,
      manufacturerName: 'Synthetic manufacturer ' + suffix,
      originalPartNumber: 'MX17',
      modification: suffix.toUpperCase(),
      displayName: 'Synthetic MX17 ' + suffix,
    });
    products.push(await publish(product.id));
  }
  const [a, b] = products;
  const plans = extractionDetail + '/match-plans';
  const mutate = (path, body, expected, key = randomUUID(), actorJar = jar) =>
    writeStaff(actorJar, 'POST', path, body, {
      'Idempotency-Key': key,
      'If-Match': '"' + expected + '"',
    });
  const readPlan = async () =>
    ok(await req('GET', plans + '/current', { jar }), 200);
  const rows = async (id, actorJar = jar) =>
    ok(
      await req('GET', plans + '/' + id + '/rows?limit=50&afterOrdinal=0', {
        jar: actorJar,
      }),
      200,
    );
  const groups = async (id) =>
    ok(await req('GET', plans + '/' + id + '/groups?limit=50', { jar }), 200);
  const nextPlan = (old, actual) => {
    assert.match(actual.planId, documentIdPattern);
    assert.notEqual(actual.planId, old.planId);
    assert.equal(actual.version, old.version + 1);
    assert.equal(actual.runId, receipt.runId);
    assert.equal(actual.status, 'PROPOSALS_ONLY');
    return actual;
  };
  const denied = async (promise, status) =>
    assert.equal((await promise).status, status);
  const planKey = randomUUID();
  const initial = ok(await mutate(plans, {}, 0, planKey), 200);
  assert.equal(initial.version, 1);
  assert.equal(initial.rowCount, 3);
  assert.equal(initial.unresolvedCount, 2);
  assert.equal(initial.groupCount, 0);
  assert.deepEqual(initial.selectedGroupIds, []);
  const initialHead = await readPlan();
  assert.equal(initialHead.isHead, true);
  assert.equal(initialHead.needsRefresh, false);
  assert.deepEqual(ok(await mutate(plans, {}, 0, planKey), 200), initial);
  await denied(mutate(plans, {}, 0), 409);
  const first = await rows(initial.planId);
  assert.deepEqual(
    first.map((r) => r.status),
    ['NOT_DATA', 'NEEDS_MANUAL_REVIEW', 'NEEDS_MANUAL_REVIEW'],
  );
  for (const r of first.slice(1)) {
    assert.equal(r.catalog, null);
    assert.deepEqual(
      r.exactSkuCandidates.map((c) => [c.productId, c.revisionId]).sort(),
      [
        [a.id, a.publishedRevisionId],
        [b.id, b.publishedRevisionId],
      ].sort(),
    );
  }
  for (const r of first.slice(1)) assert.equal(r.exactSkuCandidateCount, 2);
  const candidatePath =
    plans + '/' + initial.planId + '/rows/2/catalog-candidates?limit=1';
  const candidateA = await req('GET', candidatePath, { jar });
  const firstCatalogPage = ok(candidateA, 200);
  assert.equal(firstCatalogPage.length, 1);
  const nextCandidate = candidateA.json.meta.nextCursor;
  assert.equal(nextCandidate, firstCatalogPage[0].productId);
  const candidateB = await req(
    'GET',
    candidatePath + '&after=' + nextCandidate,
    { jar },
  );
  const secondCatalogPage = ok(candidateB, 200);
  assert.equal(secondCatalogPage.length, 1);
  assert.equal(candidateB.json.meta.nextCursor, null);
  assert.deepEqual(
    firstCatalogPage.concat(secondCatalogPage),
    first[1].exactSkuCandidates,
  );
  assert.deepEqual(
    first.map((r) => r.candidate),
    result.candidates,
  );
  assert.equal((await rows(initial.planId, reader.jar)).length, 3);
  await denied(req('GET', extractionDetail, { jar: assignedReader.jar }), 404);
  await denied(
    req('GET', plans + '/current', { jar: assignedReader.jar }),
    404,
  );
  assert.equal(
    (
      await req(
        'POST',
        extractionDetail.replace(
          '/extractions/' + receipt.runId,
          '/documents/' + receipt.documentId + '/extractions',
        ),
        {
          jar: reader.jar,
          body: {},
          headers: {
            'X-CSRF-Token': ok(
              await req('GET', '/v1/staff/auth/csrf', { jar: reader.jar }),
              200,
            ).token,
            'Idempotency-Key': randomUUID(),
            'If-Match': '"1"',
          },
        },
      )
    ).status,
    403,
  );
  await denied(req('GET', plans + '/current'), 401);
  await denied(req('GET', plans + '/current', { jar: deniedReader.jar }), 403);
  await denied(req('GET', plans + '/current', { jar: admin.jar }), 403);
  await denied(
    req('GET', plans.replace(inquiryId, randomUUID()) + '/current', { jar }),
    404,
  );
  const decision = (
    row,
    product,
    revisionId = product.publishedRevisionId,
  ) => ({
    ordinal: row.ref.ordinal,
    rowDigest: row.ref.candidateDigest,
    kind: 'MANUAL_IDENTIFICATION',
    productId: product.id,
    revisionId,
    modificationEvidence: 'SPECIFIED',
    confirmedUnitLiteral: 'pcs',
    reason: 'Synthetic identity verified',
  });
  const initialDecision = plans + '/' + initial.planId + '/decisions';
  await denied(
    mutate(
      initialDecision,
      decision(first[1], a),
      initial.version,
      randomUUID(),
      reader.jar,
    ),
    403,
  );
  await denied(
    mutate(
      initialDecision,
      decision(first[1], a),
      initial.version,
      randomUUID(),
      other.jar,
    ),
    404,
  );
  await denied(
    req('POST', initialDecision, {
      jar,
      body: decision(first[1], a),
      headers: {
        'Idempotency-Key': randomUUID(),
        'If-Match': '"' + initial.version + '"',
      },
    }),
    403,
  );
  setStage('actual catalog revision change fences stale manual identity');
  await catWrite(
    '/products/' + a.id,
    {
      expectedVersion: a.version,
      baseRevisionId: a.publishedRevisionId,
      displayName: 'Synthetic MX17 revised',
    },
    'PATCH',
    200,
  );
  const currentA = await publish(a.id);
  assert.notEqual(currentA.publishedRevisionId, a.publishedRevisionId);
  const staleHead = await readPlan();
  assert.equal(staleHead.planId, initial.planId);
  assert.equal(staleHead.version, initial.version);
  assert.equal(staleHead.isHead, true);
  assert.equal(staleHead.needsRefresh, true);
  assert.deepEqual(await rows(initial.planId), first);
  await denied(mutate(plans, {}, 0, planKey), 409);
  await denied(
    mutate(initialDecision, decision(first[1], a), initial.version),
    409,
  );
  const refreshed = nextPlan(
    initial,
    ok(await mutate(plans, {}, initial.version), 200),
  );
  const freshHead = await readPlan();
  assert.equal(freshHead.planId, refreshed.planId);
  assert.equal(freshHead.isHead, true);
  assert.equal(freshHead.needsRefresh, false);
  const refreshedRows = await rows(refreshed.planId);
  assert.deepEqual(
    refreshedRows.slice(1).map((r) => r.status),
    ['NEEDS_MANUAL_REVIEW', 'NEEDS_MANUAL_REVIEW'],
  );
  assert.ok(
    refreshedRows[1].exactSkuCandidates.some(
      (c) =>
        c.productId === currentA.id &&
        c.revisionId === currentA.publishedRevisionId,
    ),
  );
  const decide = (plan, row, product, key = randomUUID()) =>
    mutate(
      plans + '/' + plan.planId + '/decisions',
      decision(row, product),
      plan.version,
      key,
    );
  const badIdentity = await mutate(
    plans + '/' + refreshed.planId + '/decisions',
    decision(refreshedRows[1], currentA, b.publishedRevisionId),
    refreshed.version,
  );
  assert.ok([404, 409].includes(badIdentity.status));
  const badDigest = await mutate(
    plans + '/' + refreshed.planId + '/decisions',
    { ...decision(refreshedRows[1], currentA), rowDigest: '0'.repeat(64) },
    refreshed.version,
  );
  assert.ok([404, 409].includes(badDigest.status));
  const firstKey = randomUUID();
  const one = nextPlan(
    refreshed,
    ok(await decide(refreshed, refreshedRows[1], currentA, firstKey), 200),
  );
  assert.equal(one.unresolvedCount, 1);
  assert.equal(one.groupCount, 0);
  assert.deepEqual(
    ok(await decide(refreshed, refreshedRows[1], currentA, firstKey), 200),
    one,
  );
  await denied(decide(refreshed, refreshedRows[2], currentA), 409);
  const oneRows = await rows(one.planId);
  assert.equal(oneRows[1].status, 'EXACT_CONFIRMED');
  assert.equal(oneRows[1].catalog.productId, currentA.id);
  assert.equal(oneRows[1].catalog.revisionId, currentA.publishedRevisionId);
  assert.equal(oneRows[1].manualDecision.actorId, engineerId);
  assert.equal(oneRows[1].manualDecision.kind, 'MANUAL_IDENTIFICATION');
  assert.equal(oneRows[1].manualDecision.productId, currentA.id);
  assert.equal(
    oneRows[1].manualDecision.revisionId,
    currentA.publishedRevisionId,
  );
  assert.equal(oneRows[1].manualDecision.reason, 'Synthetic identity verified');
  assert.equal(oneRows[2].status, 'NEEDS_MANUAL_REVIEW');
  const both = nextPlan(one, ok(await decide(one, oneRows[2], currentA), 200));
  assert.equal(both.unresolvedCount, 0);
  assert.equal(both.groupCount, 1);
  const proposal = (await groups(both.planId))[0];
  assert.equal(proposal.quantityDecimal, '3.375');
  assert.equal(proposal.rawUnit, 'pcs');
  assert.deepEqual(proposal.memberOrdinals, [2, 3]);
  assert.equal(proposal.selected, false);
  setStage(
    'exact decimal group selection and reversible immutable restoration',
  );
  const selection = (plan, selected, key = randomUUID()) =>
    mutate(
      plans + '/' + plan.planId + '/groups/' + proposal.id + '/selection',
      { selected },
      plan.version,
      key,
    );
  const groupPath =
    plans + '/' + both.planId + '/groups/' + proposal.id + '/selection';
  const csrfForDuplicate = ok(
    await req('GET', '/v1/staff/auth/csrf', { jar }),
    200,
  ).token;
  // Deliberately use raw JSON rather than JSON.stringify: duplicate fields
  // must not silently overwrite a legitimate grouping decision.
  await denied(
    req('POST', groupPath, {
      jar,
      body: Buffer.from('{"selected":true,"selected":false}'),
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfForDuplicate,
        'Idempotency-Key': randomUUID(),
        'If-Match': '"' + both.version + '"',
      },
    }),
    400,
  );
  assert.equal((await readPlan()).planId, both.planId);
  const groupKey = randomUUID();
  const selected = nextPlan(
    both,
    ok(await selection(both, true, groupKey), 200),
  );
  assert.deepEqual(selected.selectedGroupIds, [proposal.id]);
  assert.equal((await groups(selected.planId))[0].selected, true);
  assert.deepEqual(ok(await selection(both, true, groupKey), 200), selected);
  await denied(selection(both, false), 409);
  await denied(selection(both, false, groupKey), 409);
  const restored = nextPlan(
    selected,
    ok(await selection(selected, false), 200),
  );
  assert.deepEqual(restored.selectedGroupIds, []);
  const restoredGroup = (await groups(restored.planId))[0];
  assert.equal(restoredGroup.quantityDecimal, '3.375');
  assert.deepEqual(restoredGroup.memberOrdinals, [2, 3]);
  assert.equal(restoredGroup.selected, false);
  assert.deepEqual(
    (await rows(restored.planId)).map((r) => r.candidate),
    result.candidates,
  );
  assert.deepEqual(
    (await rows(initial.planId)).map((r) => r.status),
    ['NOT_DATA', 'NEEDS_MANUAL_REVIEW', 'NEEDS_MANUAL_REVIEW'],
  );
  assert.equal((await groups(selected.planId))[0].selected, true);
  const historical = ok(
    await req('GET', plans + '/' + selected.planId, { jar }),
    200,
  );
  assert.equal(historical.isHead, false);
  assert.deepEqual(historical.selectedGroupIds, [proposal.id]);
  const finalHead = await readPlan();
  assert.equal(finalHead.planId, restored.planId);
  assert.equal(finalHead.version, restored.version);
  assert.deepEqual(finalHead.selectedGroupIds, []);
  assert.equal(finalHead.isHead, true);
  assert.equal(finalHead.needsRefresh, false);
  setStage(
    'manual unresolved command removes only current proposal, never original or historical evidence',
  );
  const beforeUnresolved = await rows(restored.planId);
  const unresolvedKey = randomUUID();
  const unresolvedBody = {
    ordinal: beforeUnresolved[2].ref.ordinal,
    rowDigest: beforeUnresolved[2].ref.candidateDigest,
    kind: 'MARK_UNRESOLVED',
    productId: null,
    revisionId: null,
    modificationEvidence: null,
    confirmedUnitLiteral: null,
    reason: 'Synthetic identity explicitly unconfirmed',
  };
  const undo = () =>
    mutate(
      plans + '/' + restored.planId + '/decisions',
      unresolvedBody,
      restored.version,
      unresolvedKey,
    );
  const unresolved = nextPlan(restored, ok(await undo(), 200));
  assert.equal(unresolved.unresolvedCount, 1);
  assert.equal(unresolved.groupCount, 0);
  assert.deepEqual(unresolved.selectedGroupIds, []);
  assert.deepEqual(ok(await undo(), 200), unresolved);
  const unresolvedRows = await rows(unresolved.planId);
  assert.deepEqual(
    unresolvedRows.map((r) => r.status),
    ['NOT_DATA', 'EXACT_CONFIRMED', 'NEEDS_MANUAL_REVIEW'],
  );
  assert.deepEqual(
    unresolvedRows.map((r) => r.candidate),
    result.candidates,
  );
  assert.equal(unresolvedRows[2].catalog, null);
  assert.equal(unresolvedRows[2].manualDecision.kind, 'MARK_UNRESOLVED');
  assert.equal(unresolvedRows[2].manualDecision.actorId, engineerId);
  assert.equal(unresolvedRows[2].manualDecision.productId, null);
  assert.deepEqual(await groups(unresolved.planId), []);
  assert.equal((await rows(restored.planId))[2].status, 'EXACT_CONFIRMED');
  assert.equal((await groups(selected.planId))[0].selected, true);
  assert.equal((await readPlan()).planId, unresolved.planId);
  ok(await writeStaff(other.jar, 'POST', '/v1/staff/auth/logout'), 200);
  await denied(req('GET', plans + '/current', { jar: other.jar }), 401);
  await mark('matching-complete', receipt.runId);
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
  // The actual storage writer's recursive mkdir never tightens an already
  // existing directory. Create the fresh private namespace at mode 0700,
  // and verify ownership/realpath before accepting any upload.
  await prepareSourceStorage(resolve(process.env.FILE_STORAGE_ROOT));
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
  const spec = '/v1/staff/specifications/inquiries/' + inquiryId;
  const extractionPath = (documentId) =>
    spec + '/documents/' + documentId + '/extractions';
  const extractionCommand = (
    actorJar,
    documentId,
    key = randomUUID(),
    expected = version,
  ) =>
    writeStaff(
      actorJar,
      'POST',
      extractionPath(documentId),
      {},
      { 'Idempotency-Key': key, 'If-Match': expected },
    );
  const unavailableBeforeScan = await extractionCommand(jar, doc);
  assert.equal(unavailableBeforeScan.status, 404);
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
  // The actual HTTP authorization, CSRF and expected inquiry-version checks
  // must happen before the private parser is dispatched.
  const inquiryCheck = await req('GET', '/v1/staff/inquiries/' + inquiryId, {
    jar,
  });
  ok(inquiryCheck, 200);
  assert.ok(inquiryCheck.etag);
  version = inquiryCheck.etag;
  assert.equal(
    (
      await req('POST', extractionPath(doc), {
        body: {},
        headers: { 'Idempotency-Key': randomUUID(), 'If-Match': version },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await req('POST', extractionPath(doc), {
        jar,
        body: {},
        headers: { 'Idempotency-Key': randomUUID(), 'If-Match': version },
      })
    ).status,
    403,
  );
  assert.equal((await extractionCommand(deniedReader.jar, doc)).status, 403);
  assert.equal((await extractionCommand(other.jar, doc)).status, 404);
  assert.equal(
    (await extractionCommand(jar, doc, randomUUID(), '"1"')).status,
    409,
  );
  const csrf = ok(await req('GET', '/v1/staff/auth/csrf', { jar }), 200).token;
  const extractHttp = () =>
    req('POST', extractionPath(doc), {
      jar,
      body: {},
      headers: {
        'X-CSRF-Token': csrf,
        'Idempotency-Key': extractionKey,
        'If-Match': version,
      },
    });
  const concurrent = await Promise.all([extractHttp(), extractHttp()]);
  const replies = concurrent
    .filter((r) => r.status === 200)
    .map((r) => r.json.data);
  assert.ok(replies.length >= 1, 'one genuine HTTP extraction must succeed');
  const receipt = replies[0];
  assert.ok(replies.every((r) => r.runId === receipt.runId));
  assert.ok(
    concurrent.filter((r) => r.status !== 200).every((r) => r.status === 409),
  );
  const replay = ok(await extractionCommand(jar, doc, extractionKey), 200);
  assert.equal(replay.runId, receipt.runId);
  const extractionDetail = spec + '/extractions/' + receipt.runId;
  const summary = ok(await req('GET', extractionDetail, { jar }), 200);
  assert.equal(summary.runId, receipt.runId);
  assert.equal(summary.documentId, doc);
  assert.equal(summary.candidateCount, 3);
  assert.equal(summary.result.original.sha256, digest(csv));
  assert.equal(Object.hasOwn(summary.result, 'candidates'), false);
  const pageA = await req(
    'GET',
    extractionDetail + '/candidates?limit=2&afterOrdinal=0',
    { jar },
  );
  const firstCandidates = ok(pageA, 200);
  assert.deepEqual(
    firstCandidates.map((c) => c.ordinal),
    [1, 2],
  );
  const next = pageA.json.meta.nextCursor;
  assert.equal(Number(next), 2);
  const pageB = await req(
    'GET',
    extractionDetail + '/candidates?limit=2&afterOrdinal=' + next,
    { jar },
  );
  const allCandidates = firstCandidates.concat(ok(pageB, 200));
  assert.deepEqual(
    allCandidates.map((c) => c.ordinal),
    [1, 2, 3],
  );
  assert.equal(
    allCandidates.map((c) => c.original_text).join(''),
    csv.toString('ascii'),
  );
  assert.equal(pageB.json.meta.nextCursor, null);
  const list = ok(
    await req('GET', spec + '/extractions?limit=50', { jar }),
    200,
  );
  assert.ok(list.some((r) => r.runId === receipt.runId));
  assert.equal((await req('GET', extractionDetail)).status, 401);
  assert.equal(
    (await req('GET', extractionDetail, { jar: deniedReader.jar })).status,
    403,
  );
  assert.equal(
    (
      await req('GET', extractionDetail.replace(inquiryId, randomUUID()), {
        jar,
      })
    ).status,
    404,
  );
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
  await waitFor('revoke-run');
  const revokeRun = await readFile(resolve(tmpdir(), 'm46-revoke-run'), 'utf8');
  assert.match(revokeRun, documentIdPattern);
  const cancelPath = spec + '/extractions/' + revokeRun + '/cancel';
  const cancelKey = randomUUID();
  const cancelled = ok(
    await writeStaff(
      jar,
      'POST',
      cancelPath,
      {},
      { 'Idempotency-Key': cancelKey },
    ),
    200,
  );
  assert.equal(cancelled.runId, revokeRun);
  assert.equal(cancelled.state, 'REVOKED');
  assert.equal(cancelled.candidateCount, 0);
  assert.deepEqual(
    ok(
      await writeStaff(
        jar,
        'POST',
        cancelPath,
        {},
        { 'Idempotency-Key': cancelKey },
      ),
      200,
    ),
    cancelled,
  );
  assert.equal(
    (
      await writeStaff(
        jar,
        'POST',
        cancelPath,
        {},
        { 'Idempotency-Key': randomUUID() },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await writeStaff(
        jar,
        'POST',
        spec + '/extractions/' + receipt.runId + '/cancel',
        {},
        { 'Idempotency-Key': cancelKey },
      )
    ).status,
    409,
  );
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
  await matchAcceptance({
    jar,
    other,
    deniedReader,
    extractionDetail,
    receipt,
    inquiryId,
    result,
  });
  await assert.rejects(inspect(receipt.runId, other.principal));
  setStage('real wall-clock expiry without touching the stored grant');
  await delay(Math.max(0, expiresBy - performance.now()));
  await assert.rejects(
    broker.withOriginal(expiring, freshSignal(), consume),
    /NOT_AUTHORIZED/,
  );
  assert.equal(delivered, 1);
  await mark('restore-expired-grant', expiring);
  setStage('real authenticated engineering browser review');
  closeBrowserRelay = await startBrowserRelay('api');
  await mark(
    'browser-fixtures',
    JSON.stringify({
      inquiryId,
      runId: receipt.runId,
      warningRunId: manual.runId,
    }),
  );
  await waitFor('browser-done', 1380000);
  await closeBrowserRelay();
  closeBrowserRelay = undefined;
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
  // Real original engineer session still active before the paired snapshot.
  // This synthetic token is only placed in the private source tmpfs; no logs.
  ok(await req('GET', '/v1/staff/auth/me', { jar }), 200);
  const oldActive = jar.get('stdu_staff_dev');
  assert.match(oldActive ?? '', /^[A-Za-z0-9_-]{43}$/);
  await mark('restore-active-cookie', oldActive);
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
  await closeBrowserRelay?.();
  await app.close();
}
// Source Nest, private stream, DB and Redis clients are closed. Keep only the
// exact owned container and its private tmpfs alive for paired snapshot.
if (!process.exitCode) {
  await mark('restore-quiesced');
  try {
    await waitFor('restore-done', 600000);
  } catch {
    console.error('M46 paired restore coordination failed');
    process.exitCode = 1;
  }
}
