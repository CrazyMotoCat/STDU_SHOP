// Actual isolated PDF technical acceptance helpers, called only after genuine
// 09 uploads/scans/extractions and monitor stop. No DB writes, fake receipts,
// source-byte access or quote authority. The future owner orchestrator supplies
// the exact run identities and coordinates corpus changes outside this helper.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const API = 'http://127.0.0.1:3001',
  WEB = 'http://127.0.0.1:3000';
export const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const hash = /^[a-f0-9]{64}$/;
export const engineer = 'm46-engineer@example.invalid',
  catalogAdmin = 'm46-catalog-admin@example.invalid';
export const overlap = 'PDF_OVERLAPPING_STREAMS';
const identities = {
  2: {
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    streams: 2,
    manifestSha:
      '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd',
    originDigest:
      '19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff',
  },
  16: {
    size: 8351,
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    streams: 32,
    manifestSha:
      '607f42c6bf8ab3f0041f4c5178b44141bda58117f82b93ab1a124866302c9302',
    originDigest:
      '5e69b1da2031c3edeee7c74d08739d4a58ea1794a5c8906bac56a3ca5f7c4e18',
  },
};
export function canonical(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean')
    return JSON.stringify(v);
  if (typeof v === 'number') {
    assert.ok(Number.isSafeInteger(v));
    return String(v);
  }
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  assert.ok(v && typeof v === 'object');
  return (
    '{' +
    Object.keys(v)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
      .join(',') +
    '}'
  );
}
export const digest = (v) =>
  createHash('sha256').update(canonical(v)).digest('hex');
export function keys(v, want) {
  assert.ok(v && typeof v === 'object' && !Array.isArray(v));
  assert.deepEqual(Object.keys(v).sort(), [...want].sort());
}
export function expectedCandidates(pages) {
  assert.ok([2, 16].includes(pages));
  const rows = [],
    width = pages === 2 ? 1 : 2;
  for (let page = 1; page <= pages; page++)
    for (let stream = 0; stream < width; stream++) {
      const sku = `MX${page + 16}-${stream}`,
        qty = `${page + stream}.125`;
      for (const [offset, text] of [
        [1, 'SKU | QUANTITY | UNIT'],
        [2, `${sku} | ${qty} | pcs`],
      ]) {
        const line = stream * 2 + offset,
          header = offset === 1;
        rows.push({
          ordinal: rows.length + 1,
          coordinate: { row_start: line, row_end: line, sheet: null, page },
          row_kind: header ? 'HEADER' : 'DATA',
          hierarchy: [],
          original_text: text,
          original_cells: text.split('|').map((value, k) => ({
            column: k + 1,
            coordinate: `P${page}:L${line}:C${k + 1}`,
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
  return rows;
}
function fixtureDescriptor(x, pages, hasRun) {
  keys(x, [
    'inquiryId',
    'documentId',
    'fixture',
    'receiptSha',
    'manifestSha',
    ...(hasRun ? ['runId'] : []),
  ]);
  for (const k of ['inquiryId', 'documentId', ...(hasRun ? ['runId'] : [])])
    assert.match(x[k], uuid);
  assert.match(x.receiptSha, hash);
  assert.match(x.manifestSha, hash);
  const f = x.fixture,
    e = identities[pages];
  assert.ok(e);
  keys(f, ['pages', 'size', 'sha', 'manifest']);
  assert.equal(f.pages, pages);
  assert.equal(f.size, e.size);
  assert.equal(f.sha, e.sha);
  assert.equal(f.manifest.length, e.streams);
  for (const [i, m] of f.manifest.entries()) {
    keys(m, [
      'ordinal',
      'object_id',
      'page',
      'raw_offset',
      'raw_size',
      'raw_sha',
      'decoded_size',
      'decoded_sha',
    ]);
    assert.equal(m.ordinal, i + 1);
    assert.equal(m.page, Math.floor(i / (pages === 2 ? 1 : 2)) + 1);
    for (const k of [
      'ordinal',
      'object_id',
      'page',
      'raw_offset',
      'raw_size',
      'decoded_size',
    ])
      assert.ok(Number.isSafeInteger(m[k]) && m[k] > 0);
    assert.ok(m.raw_offset + m.raw_size <= f.size);
    assert.match(m.raw_sha, hash);
    assert.match(m.decoded_sha, hash);
  }
  // Verify actual signed manifest identity against the previous independently
  // generated and checked fixture metadata; never infer a receipt from it.
  const manifest = {
    profile: 'PDF-TEXT-1',
    original_sha256: f.sha,
    original_size: f.size,
    pages: f.pages,
    original_reply: 'NO_DETECTION',
    streams: f.manifest.map((m) => ({
      object_id: m.object_id,
      page: m.page,
      raw_offset: m.raw_offset,
      raw_size: m.raw_size,
      raw_sha256: m.raw_sha,
      decoded_size: m.decoded_size,
      decoded_sha256: m.decoded_sha,
      scanner_reply: 'NO_DETECTION',
    })),
  };
  assert.equal(digest(manifest), e.manifestSha);
  assert.equal(x.manifestSha, e.manifestSha);
  assert.equal(originDigest(x), e.originDigest);
  return x;
}
export function fixtureRun(x, pages) {
  return fixtureDescriptor(x, pages, true);
}
export function physicalOrigin(run, ordinal) {
  const c = expectedCandidates(run.fixture.pages)[ordinal - 1];
  assert.ok(c && c.ordinal === ordinal);
  const m = run.fixture.manifest[Math.floor((ordinal - 1) / 2)];
  assert.equal(m.page, c.coordinate.page);
  return {
    page: m.page,
    rowStart: c.coordinate.row_start,
    rowEnd: c.coordinate.row_end,
    streamOrdinal: m.ordinal,
    objectId: m.object_id,
    rawOffset: m.raw_offset,
    rawSize: m.raw_size,
    rawSha256: m.raw_sha,
    decodedSize: m.decoded_size,
    decodedSha256: m.decoded_sha,
  };
}
export const originDigest = (run) =>
  digest(
    expectedCandidates(run.fixture.pages).map((c) => ({
      ordinal: c.ordinal,
      ...physicalOrigin(run, c.ordinal),
    })),
  );
export const iq = (x) => '/v1/staff/inquiries/' + x.inquiryId;
export const spec = (x) => '/v1/staff/specifications/inquiries/' + x.inquiryId;
export const ex = (x) => spec(x) + '/pdf-extractions/' + x.runId;
export const plans = (x) => ex(x) + '/match-plans';
export const eng = (x) => ex(x) + '/engineering';
export const handoff = (x) => eng(x) + '/handoff';
export const common = (h, kind) => ({
  kind,
  planId: h.planId,
  revisionDigest: h.revisionDigest,
});
export function status(r, want, code) {
  if (Array.isArray(want) ? !want.includes(r.status) : r.status !== want) {
    const safe = /^[A-Z_]{1,64}$/.test(r.json?.code) ? r.json.code : 'NO_CODE';
    throw new Error(`PDF_TECH_HTTP_${r.status}_EXPECTED_${want}_${safe}`);
  }
  if (code) assert.equal(r.json?.code, code);
  if (r.status === 200 || r.status === 201) {
    assert.ok(Object.hasOwn(r.json, 'data'));
    return r.json.data;
  }
  return null;
}
export function fetchClient(jar = new Map()) {
  return async (method, path, { body, headers = {} } = {}) => {
    assert.ok(path.startsWith('/v1/') && !path.includes('://'));
    const h = { Origin: WEB, Accept: 'application/json', ...headers };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(API + path, {
      method,
      headers: h,
      signal: AbortSignal.timeout(15000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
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
  };
}
export async function read(client, path, want = 200, code) {
  return status(await client('GET', path), want, code);
}
export async function mutate(
  client,
  path,
  body,
  { version, key = randomUUID(), method = 'POST', want = 200, code } = {},
) {
  const csrf = await read(client, '/v1/staff/auth/csrf');
  return status(
    await client(method, path, {
      body,
      headers: {
        'X-CSRF-Token': csrf.token,
        'Idempotency-Key': key,
        ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
      },
    }),
    want,
    code,
  );
}
export async function login(email) {
  const client = fetchClient();
  const password = process.env.M46_ENGINEER_PASSWORD;
  assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
  await mutate(client, '/v1/staff/auth/login', { email, password });
  const principal = await read(client, '/v1/staff/auth/me');
  assert.match(principal.id, uuid);
  return { client, principal };
}
export async function logout(client) {
  await mutate(client, '/v1/staff/auth/logout');
}
export async function pageRows(
  client,
  path,
  limit = 20,
  offsetParam = 'afterOrdinal',
  max = 64,
) {
  assert.ok(Number.isSafeInteger(limit) && limit > 0 && limit <= 50);
  let after = 0;
  const rows = [];
  for (let i = 0; i < Math.ceil(max / limit) + 1; i++) {
    const r = await client(
        'GET',
        path + `?limit=${limit}&${offsetParam}=${after}`,
      ),
      data = status(r, 200);
    assert.ok(Array.isArray(data) && data.length <= limit);
    rows.push(...data);
    const cursor = r.json.meta.nextCursor;
    if (cursor === null) return rows;
    assert.equal(data.length, limit);
    assert.ok(Number.isSafeInteger(cursor) && cursor > after && cursor <= max);
    assert.equal(
      cursor,
      data.at(-1)?.ref?.ordinal ??
        data.at(-1)?.row?.ordinal ??
        data.at(-1)?.ordinal,
    );
    after = cursor;
  }
  throw new Error('PDF_PAGINATION_BOUND');
}
export async function extractionRead(client, run) {
  const actual = await read(client, ex(run)),
    expected = expectedCandidates(run.fixture.pages);
  assert.equal(actual.runId, run.runId);
  assert.equal(actual.documentId, run.documentId);
  assert.equal(actual.profile, 'PDF-TEXT-1');
  assert.equal(actual.scanReceiptSha256, run.receiptSha);
  assert.equal(actual.manifestSha256, run.manifestSha);
  assert.equal(actual.candidateCount, expected.length);
  assert.equal(actual.result.page_count, run.fixture.pages);
  assert.deepEqual(actual.result.original, {
    sha256: run.fixture.sha,
    size_bytes: run.fixture.size,
    format: 'PDF',
  });
  assert.equal(
    actual.state,
    run.fixture.pages === 2 ? 'COMPLETE' : 'NEEDS_MANUAL_REVIEW',
  );
  assert.deepEqual(
    actual.result.warnings,
    run.fixture.pages === 2 ? [] : [overlap],
  );
  assert.deepEqual(
    await pageRows(client, ex(run) + '/candidates', 20, 'after'),
    expected,
  );
  return actual;
}
export async function noFreshProcessing(client, run) {
  const detail = await read(client, iq(run));
  await mutate(
    client,
    spec(run) + '/documents/' + run.documentId + '/pdf-extractions',
    {},
    { version: detail.version, want: 404, code: 'NOT_FOUND' },
  );
  await read(
    client,
    iq(run) + '/documents/' + run.documentId + '/download',
    404,
  );
  await mutate(
    client,
    spec(run) + '/documents/' + run.documentId + '/extractions',
    {},
    { version: detail.version, want: 404 },
  );
  const old = spec(run) + '/extractions/' + run.runId;
  await read(client, old, 404);
  await read(client, old + '/match-plans/current', 404);
  await read(client, old + '/engineering/current', 404);
  await read(client, old + '/engineering/handoff', 404);
}
const cat = '/v1/staff/catalog';
async function publish(admin, id) {
  const path = cat + '/products/' + id,
    draft = await read(admin, path);
  await mutate(admin, path + '/submit', { expectedVersion: draft.version });
  const pending = await read(admin, path);
  assert.match(pending.pendingRevisionId, uuid);
  await mutate(admin, path + '/review', {
    expectedVersion: pending.version,
    revisionId: pending.pendingRevisionId,
    decision: 'PUBLISH',
  });
  const live = await read(admin, path);
  assert.equal(live.publicationState, 'PUBLISHED');
  assert.match(live.publishedRevisionId, uuid);
  return live;
}
export async function catalogProducts(admin) {
  const category = await mutate(
    admin,
    cat + '/categories',
    {
      slug: 'm46-pdf-technical-category',
      name: 'Synthetic sealed PDF catalogue',
    },
    { want: 201 },
  );
  const brand = await mutate(
    admin,
    cat + '/brands',
    { slug: 'm46-pdf-technical-brand', name: 'Synthetic sealed PDF brand' },
    { want: 201 },
  );
  assert.match(category.id, uuid);
  assert.match(brand.id, uuid);
  const products = [];
  for (const c of expectedCandidates(16).filter((r) => r.row_kind === 'DATA')) {
    const sku = c.parsed_fields.sku,
      product = await mutate(
        admin,
        cat + '/products',
        {
          slug: 'm46-pdf-' + sku.toLowerCase(),
          categoryId: category.id,
          brandId: brand.id,
          manufacturerName: 'Synthetic sealed PDF manufacturer',
          originalPartNumber: sku,
          modification: null,
          displayName: 'Synthetic ' + sku,
        },
        { want: 201 },
      );
    assert.match(product.id, uuid);
    const live = await publish(admin, product.id);
    products.push({
      sku,
      id: live.id,
      revisionId: live.publishedRevisionId,
      version: live.version,
    });
  }
  assert.equal(new Set(products.map((p) => p.sku)).size, 32);
  assert.equal(new Set(products.map((p) => p.id)).size, 32);
  return products;
}
export async function planRows(client, run, plan) {
  return pageRows(
    client,
    plans(run) + '/' + plan.planId + '/rows',
    20,
    'afterOrdinal',
  );
}
function planCheck(run, p, unresolved, version) {
  assert.equal(p.runId, run.runId);
  assert.match(p.planId, uuid);
  assert.equal(p.status, 'PROPOSALS_ONLY');
  assert.equal(p.rowCount, expectedCandidates(run.fixture.pages).length);
  assert.equal(p.unresolvedCount, unresolved);
  assert.equal(p.version, version);
  assert.equal(p.groupCount, 0);
  assert.deepEqual(p.selectedGroupIds, []);
  assert.equal(p.isHead, true);
  assert.equal(p.needsRefresh, false);
}
export function matchIdentity(row, c, products) {
  assert.deepEqual(row.candidate, c);
  assert.equal(row.ref.ordinal, c.ordinal);
  assert.equal(row.ref.candidateDigest, digest(c));
  const product = products.find((x) => x.sku === c.parsed_fields.sku);
  assert.ok(product);
  assert.equal(row.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(row.catalog, null);
  assert.equal(row.exactSkuCandidateCount, 1);
  assert.equal(row.exactSkuCandidates.length, 1);
  const identity = row.exactSkuCandidates[0];
  assert.equal(identity.productId, product.id);
  assert.equal(identity.revisionId, product.revisionId);
  assert.equal(identity.identity.modification, null);
  assert.equal(identity.identity.originalPartNumber, product.sku);
  return product;
}
export function manualBody(row, c, product) {
  assert.equal(c.original_cells[2].value, ' pcs');
  return {
    ordinal: c.ordinal,
    rowDigest: row.ref.candidateDigest,
    kind: 'MANUAL_IDENTIFICATION',
    productId: product.id,
    revisionId: product.revisionId,
    modificationEvidence: 'CONFIRMED_NONE',
    confirmedUnitLiteral: ' pcs',
    reason: `Synthetic responsible engineer verified exact ${product.sku} identity and raw unit`,
  };
}
export async function resolvePlan(client, run, products) {
  const expected = expectedCandidates(run.fixture.pages),
    data = expected.filter((r) => r.row_kind === 'DATA');
  let p = await mutate(client, plans(run), {}, { version: 0 });
  planCheck(run, p, data.length, 1);
  const initial = await planRows(client, run, p);
  assert.deepEqual(
    initial.map((r) => r.candidate),
    expected,
  );
  assert.deepEqual(
    initial.map((r) => r.status),
    expected.map((c) =>
      c.row_kind === 'HEADER' ? 'NOT_DATA' : 'NEEDS_MANUAL_REVIEW',
    ),
  );
  for (const [i, c] of data.entries()) {
    const single = await read(
      client,
      plans(run) +
        '/' +
        p.planId +
        '/rows?limit=1&afterOrdinal=' +
        (c.ordinal - 1),
    );
    assert.equal(single.length, 1);
    const row = single[0],
      product = matchIdentity(row, c, products),
      old = p;
    const path = plans(run) + '/' + old.planId + '/decisions',
      body = manualBody(row, c, product),
      key = randomUUID();
    if (i === 0) {
      await mutate(
        client,
        path,
        { ...body, confirmedUnitLiteral: 'pcs' },
        { version: old.version, want: [404, 409] },
      );
      const wrong = products.find((x) => x.id !== product.id);
      assert.ok(wrong);
      await mutate(
        client,
        path,
        { ...body, productId: wrong.id, revisionId: wrong.revisionId },
        { version: old.version, want: [404, 409] },
      );
      assert.deepEqual(await read(client, plans(run) + '/current'), old);
    }
    p = await mutate(client, path, body, { version: old.version, key });
    assert.notEqual(p.planId, old.planId);
    planCheck(run, p, data.length - i - 1, old.version + 1);
    if (i === 0)
      assert.deepEqual(
        await mutate(client, path, body, { version: old.version, key }),
        p,
      );
  }
  const final = await planRows(client, run, p);
  assert.deepEqual(
    final.map((r) => r.candidate),
    expected,
  );
  for (const c of data) {
    const r = final[c.ordinal - 1],
      product = products.find((x) => x.sku === c.parsed_fields.sku);
    assert.equal(r.status, 'EXACT_CONFIRMED');
    assert.equal(r.catalog.productId, product.id);
    assert.equal(r.catalog.revisionId, product.revisionId);
    assert.equal(r.confirmedUnitLiteral, ' pcs');
    assert.equal(r.manualDecision.kind, 'MANUAL_IDENTIFICATION');
    assert.equal(r.unitCellCoordinate, c.original_cells[2].coordinate);
  }
  assert.deepEqual(
    await read(client, plans(run) + '/' + p.planId + '/groups?limit=50'),
    [],
  );
  await mutate(
    client,
    plans(run) + '/' + p.planId + '/groups/' + '0'.repeat(64) + '/selection',
    { selected: true },
    { version: p.version, want: [404, 409] },
  );
  assert.deepEqual(await read(client, plans(run) + '/current'), p);
  return p;
}
export async function current(client, run) {
  return read(client, eng(run) + '/current');
}
export async function technicalLines(client, run, revision) {
  return pageRows(
    client,
    eng(run) + '/revisions/' + revision + '/lines',
    20,
    'afterOrdinal',
  );
}
export async function reviewLifecycle(client, run, plan) {
  const initial = await current(client, run);
  assert.equal(initial.status, 'NONE');
  assert.equal(initial.version, 0);
  const draft = await mutate(
    client,
    eng(run) + '/commands',
    {
      kind: 'CREATE',
      planId: plan.planId,
      revisionDigest: null,
      reason: 'Synthetic responsible engineer reviewed exact source',
    },
    { version: initial.version },
  );
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.unresolvedCount, 0);
  assert.equal(draft.approval, null);
  assert.deepEqual(
    draft.blockingWarningCodes,
    run.fixture.pages === 16 ? [overlap] : [],
  );
  const reviewed = await mutate(
    client,
    eng(run) + '/commands',
    {
      ...common(draft, 'SUBMIT'),
      reason: 'Synthetic explicit technical review submission',
    },
    { version: draft.version },
  );
  assert.equal(reviewed.status, 'IN_REVIEW');
  assert.equal(reviewed.unresolvedCount, 0);
  assert.equal(reviewed.approval, null);
  assert.deepEqual(reviewed.blockingWarningCodes, draft.blockingWarningCodes);
  assert.equal(reviewed.blockingDiscussionCount, 0);
  return reviewed;
}
export function checkLines(run, lines, products) {
  const expected = expectedCandidates(run.fixture.pages).filter(
    (c) => c.row_kind === 'DATA',
  );
  assert.deepEqual(
    lines.map((l) => l.row.ordinal),
    expected.map((c) => c.ordinal),
  );
  for (const [i, l] of lines.entries()) {
    const c = expected[i],
      p = products.find((x) => x.sku === c.parsed_fields.sku);
    assert.ok(p);
    assert.equal(l.row.candidateDigest, digest(c));
    assert.equal(l.originGroupId, null);
    assert.equal(l.catalog.productId, p.id);
    assert.equal(l.catalog.revisionId, p.revisionId);
    assert.equal(l.quantityDecimal, c.parsed_fields.quantity_decimal);
    assert.equal(l.unitLiteral, ' pcs');
    assert.deepEqual(l.unresolved, []);
  }
}
export async function handoffInput(client, run, h) {
  const detail = await read(client, iq(run));
  assert.ok(
    detail.equipmentLines.length > 0 &&
      Number.isInteger(detail.version) &&
      detail.version > 0,
  );
  return {
    detail,
    body: {
      revisionId: h.revisionId,
      revisionDigest: h.revisionDigest,
      planId: h.planId,
      eventHeadDigest: h.eventHeadDigest,
      inquiryVersion: detail.version,
    },
  };
}
export function approvalSnapshot(h) {
  return {
    revisionId: h.revisionId,
    revisionNumber: h.revisionNumber,
    revisionDigest: h.revisionDigest,
    approval: h.approval,
    authoredBy: h.authoredBy,
    authoredAt: h.authoredAt,
    reason: h.reason,
    planId: h.planId,
    status: h.status,
  };
}
export function approvedHead(h) {
  assert.equal(h.status, 'APPROVED');
  assert.equal(h.needsRefresh, false);
  assert.equal(h.unresolvedCount, 0);
  assert.equal(h.blockingDiscussionCount, 0);
  assert.deepEqual(h.blockingWarningCodes, []);
  assert.ok(h.approval);
  assert.match(h.approval.actorId, uuid);
  assert.equal(h.approval.revisionDigest, h.revisionDigest);
  for (const k of ['revisionDigest', 'eventHeadDigest'])
    assert.match(h[k], hash);
}
export async function assertHandoff(
  client,
  run,
  h,
  binding,
  receipt,
  products,
) {
  keys(receipt, [
    'schema',
    'scope',
    'wholeInquiryCoverage',
    'eligibleForQuote',
    'handoffId',
    'inquiryId',
    'inquiryVersion',
    'runId',
    'documentId',
    'source',
    'planId',
    'planDigest',
    'catalogDigest',
    'revisionId',
    'revisionNumber',
    'revisionDigest',
    'approvalEventDigest',
    'eventHeadDigest',
    'eventSequence',
    'issuedAt',
    'lines',
    'handoffDigest',
  ]);
  assert.equal(receipt.schema, 'R1-013-pdf-technical-handoff-isolated-v1');
  assert.equal(receipt.scope, 'SINGLE_EXTRACTION_RUN');
  assert.equal(receipt.wholeInquiryCoverage, 'NOT_ESTABLISHED');
  assert.equal(receipt.eligibleForQuote, false);
  assert.match(receipt.handoffId, uuid);
  assert.equal(receipt.inquiryId, run.inquiryId);
  assert.equal(receipt.runId, run.runId);
  assert.equal(receipt.documentId, run.documentId);
  assert.equal(receipt.inquiryVersion, binding.body.inquiryVersion);
  assert.equal(receipt.planId, h.planId);
  assert.equal(receipt.revisionId, h.revisionId);
  assert.equal(receipt.revisionNumber, h.revisionNumber);
  assert.equal(receipt.revisionDigest, h.revisionDigest);
  assert.equal(receipt.approvalEventDigest, h.eventHeadDigest);
  assert.equal(receipt.eventHeadDigest, h.eventHeadDigest);
  assert.equal(receipt.eventSequence, h.version);
  assert.ok(Number.isFinite(Date.parse(receipt.issuedAt)));
  for (const k of [
    'planDigest',
    'catalogDigest',
    'revisionDigest',
    'approvalEventDigest',
    'eventHeadDigest',
    'handoffDigest',
  ])
    assert.match(receipt[k], hash);
  const { handoffDigest, ...body } = receipt;
  assert.equal(handoffDigest, digest(body));
  keys(receipt.source, [
    'sha256',
    'sizeBytes',
    'format',
    'profile',
    'policy',
    'extractionDigest',
    'candidateCount',
    'scanReceiptSha256',
    'manifestSha256',
    'rowOriginDigest',
  ]);
  assert.equal(receipt.source.sha256, run.fixture.sha);
  assert.equal(receipt.source.sizeBytes, run.fixture.size);
  assert.equal(receipt.source.format, 'PDF');
  assert.equal(receipt.source.profile, 'PDF-TEXT-1');
  assert.equal(receipt.source.policy, 'spec-processing-v1');
  assert.match(receipt.source.extractionDigest, hash);
  assert.equal(receipt.source.scanReceiptSha256, run.receiptSha);
  assert.equal(receipt.source.manifestSha256, run.manifestSha);
  const all = expectedCandidates(run.fixture.pages);
  assert.equal(receipt.source.candidateCount, all.length);
  assert.equal(receipt.source.rowOriginDigest, originDigest(run));
  assert.equal(receipt.source.rowOriginDigest, identities[2].originDigest);
  const lines = await technicalLines(client, run, h.revisionId);
  checkLines(run, lines, products);
  assert.equal(run.fixture.pages, 2);
  assert.deepEqual(
    receipt.lines.map((l) => l.ordinal),
    [2, 4],
  );
  assert.deepEqual(
    lines.map((l) => l.row.ordinal),
    [2, 4],
  );
  for (const [i, l] of receipt.lines.entries()) {
    const prior = lines[i];
    keys(l, [
      'ordinal',
      'rowRefDigest',
      'candidateDigest',
      'originGroupId',
      'productId',
      'productRevisionId',
      'quantityDecimal',
      'unitLiteral',
      'origin',
    ]);
    assert.equal(l.rowRefDigest, digest(prior.row));
    assert.equal(l.candidateDigest, prior.row.candidateDigest);
    assert.equal(l.originGroupId, null);
    assert.equal(l.productId, prior.catalog.productId);
    assert.equal(l.productRevisionId, prior.catalog.revisionId);
    assert.equal(l.quantityDecimal, prior.quantityDecimal);
    assert.equal(l.unitLiteral, ' pcs');
    assert.deepEqual(l.origin, physicalOrigin(run, l.ordinal));
  }
  assert.deepEqual(await read(client, iq(run)), binding.detail);
  assert.deepEqual(await current(client, run), h);
  assert.deepEqual(await read(client, handoff(run)), receipt);
  await read(
    client,
    iq(run) + '/documents/' + run.documentId + '/download',
    404,
  );
  return receipt;
}
export async function assertHandoffMissing(client, run, h) {
  await read(client, handoff(run), 404);
  const binding = await handoffInput(client, run, h);
  await mutate(client, handoff(run), binding.body, {
    version: h.version,
    want: 409,
    code: 'INVALID_STATE_TRANSITION',
  });
  assert.deepEqual(await current(client, run), h);
}
export async function overlapControl(client, run, products) {
  await extractionRead(client, run);
  await noFreshProcessing(client, run);
  const p = await resolvePlan(client, run, products);
  assert.equal(p.unresolvedCount, 0);
  assert.equal(p.rowCount, 64);
  assert.equal(p.groupCount, 0);
  const review = await reviewLifecycle(client, run, p);
  const lines = await technicalLines(client, run, review.revisionId);
  checkLines(run, lines, products);
  assert.equal(lines.length, 32);
  assert.deepEqual(review.blockingWarningCodes, [overlap]);
  assert.equal(review.unresolvedCount, 0);
  assert.equal(review.blockingDiscussionCount, 0);
  const refusal = await mutate(
    client,
    eng(run) + '/approve',
    {
      ...common(review, 'APPROVE'),
      reason: 'Synthetic negative approval must reject distinct page overlap',
    },
    { version: review.version, want: 409, code: 'INVALID_STATE_TRANSITION' },
  );
  assert.equal(refusal, null);
  assert.deepEqual(await current(client, run), review);
  await assertHandoffMissing(client, run, review);
  return {
    runId: run.runId,
    revisionId: review.revisionId,
    revisionDigest: review.revisionDigest,
    eventHeadDigest: review.eventHeadDigest,
    unresolvedCount: 0,
    blockingWarningCodes: review.blockingWarningCodes,
    status: 'IN_REVIEW',
  };
}
export async function approvedControl(client, run, products, actorId, roles) {
  await extractionRead(client, run);
  await noFreshProcessing(client, run);
  const p = await resolvePlan(client, run, products),
    review = await reviewLifecycle(client, run, p);
  const approvalBody = {
    ...common(review, 'APPROVE'),
    reason: 'Synthetic explicit responsible engineer technical approval',
  };
  if (roles) {
    const path = eng(run) + '/approve',
      headers = {
        'Idempotency-Key': randomUUID(),
        'If-Match': `"${review.version}"`,
      };
    status(
      await fetchClient()('POST', path, { body: approvalBody, headers }),
      401,
    );
    status(await client('POST', path, { body: approvalBody, headers }), 403);
    await mutate(roles.foreign, path, approvalBody, {
      version: review.version,
      want: 404,
    });
    await mutate(roles.reader, path, approvalBody, {
      version: review.version,
      want: 403,
    });
    assert.deepEqual(await current(client, run), review);
  }
  const h = await mutate(client, eng(run) + '/approve', approvalBody, {
    version: review.version,
  });
  approvedHead(h);
  assert.equal(h.approval.actorId, actorId);
  const binding = await handoffInput(client, run, h);
  await read(client, handoff(run), 404);
  if (roles) {
    await read(roles.foreign, handoff(run), 404);
    await read(roles.reader, handoff(run), 403);
    await mutate(roles.foreign, handoff(run), binding.body, {
      version: h.version,
      want: 404,
    });
    await mutate(roles.reader, handoff(run), binding.body, {
      version: h.version,
      want: 403,
    });
    status(
      await client('POST', handoff(run), {
        body: binding.body,
        headers: {
          'Idempotency-Key': randomUUID(),
          'If-Match': `"${h.version}"`,
        },
      }),
      403,
    );
  }
  const key = randomUUID(),
    receipt = await mutate(client, handoff(run), binding.body, {
      version: h.version,
      key,
    });
  await assertHandoff(client, run, h, binding, receipt, products);
  assert.deepEqual(
    await mutate(client, handoff(run), binding.body, {
      version: h.version,
      key,
    }),
    receipt,
  );
  await mutate(client, handoff(run), binding.body, {
    version: h.version,
    want: 409,
  });
  return { h, binding, key, receipt };
}
export async function assertStale(
  client,
  run,
  proof,
  { missingScope = false, sourceRevoked = false } = {},
) {
  await read(client, handoff(run), 404);
  await mutate(client, handoff(run), proof.binding.body, {
    version: proof.h.version,
    key: proof.key,
    want: missingScope ? 404 : 409,
    ...(missingScope ? {} : { code: 'VERSION_CONFLICT' }),
  });
  if (!missingScope) {
    const now = await current(client, run);
    assert.equal(now.needsRefresh, true);
    assert.equal(now.version, proof.h.version);
    assert.equal(now.eventHeadDigest, proof.h.eventHeadDigest);
    assert.deepEqual(approvalSnapshot(now), approvalSnapshot(proof.h));
    const historical = await read(
      client,
      eng(run) + '/revisions/' + proof.h.revisionId,
    );
    assert.deepEqual(approvalSnapshot(historical), approvalSnapshot(proof.h));
    const input = await handoffInput(client, run, now);
    await mutate(client, handoff(run), input.body, {
      version: now.version,
      want: 409,
      code: sourceRevoked ? 'INVALID_STATE_TRANSITION' : 'VERSION_CONFLICT',
    });
  }
}
function proofMarker(kind, run, proof) {
  return {
    kind,
    runId: run.runId,
    revisionId: proof.h.revisionId,
    revisionDigest: proof.h.revisionDigest,
    eventDigest: proof.h.eventHeadDigest,
    handoffId: proof.receipt.handoffId,
    handoffDigest: proof.receipt.handoffDigest,
    requestId: proof.key,
  };
}
export async function assignmentControl(
  client,
  other,
  run,
  products,
  actorId,
  roles,
) {
  const proof = await approvedControl(client, run, products, actorId, roles);
  const before = await read(client, iq(run));
  assert.equal(before.version, proof.binding.body.inquiryVersion);
  assert.equal(before.assignedEngineerUserId, actorId);
  assert.notEqual(other.id, actorId);
  await mutate(
    client,
    iq(run) + '/engineer',
    { staffUserId: other.id },
    { method: 'PATCH', version: before.version },
  );
  const changed = await read(client, iq(run));
  assert.ok(changed.version > before.version);
  assert.equal(changed.assignedEngineerUserId, other.id);
  await assertStale(client, run, proof, { missingScope: true });
  await mutate(
    client,
    iq(run) + '/engineer',
    { staffUserId: actorId },
    { method: 'PATCH', version: changed.version },
  );
  const restored = await read(client, iq(run));
  assert.ok(restored.version > changed.version);
  assert.equal(restored.assignedEngineerUserId, actorId);
  await assertStale(client, run, proof);
  return proofMarker('assignment', run, proof);
}
export async function catalogControl(client, admin, run, products, actorId) {
  const proof = await approvedControl(client, run, products, actorId);
  const first = products.find((x) => x.sku === 'MX17-0');
  assert.ok(first);
  await mutate(
    admin,
    cat + '/products/' + first.id,
    {
      expectedVersion: first.version,
      baseRevisionId: first.revisionId,
      displayName: 'Synthetic MX17-0 reviewed catalogue revision',
    },
    { method: 'PATCH' },
  );
  const live = await publish(admin, first.id);
  assert.notEqual(live.publishedRevisionId, first.revisionId);
  const updated = products.map((p) =>
    p.id === first.id
      ? {
          sku: p.sku,
          id: p.id,
          revisionId: live.publishedRevisionId,
          version: live.version,
        }
      : p,
  );
  assert.deepEqual(await read(client, iq(run)), proof.binding.detail);
  await assertStale(client, run, proof);
  return { proof: proofMarker('catalog', run, proof), products: updated };
}
let phase = 'initial';
export async function extractBeforeStop(input) {
  fixtureDescriptor(input, input.fixture.pages, false);
  const { client } = await login(engineer);
  try {
    const detail = await read(client, iq(input)),
      key = randomUUID();
    const actual = await mutate(
      client,
      spec(input) + '/documents/' + input.documentId + '/pdf-extractions',
      {},
      { version: detail.version, key },
    );
    const run = { ...input, runId: actual.runId };
    fixtureRun(run, input.fixture.pages);
    assert.deepEqual(await extractionRead(client, run), actual);
    return { run, key };
  } finally {
    await logout(client);
  }
}
export async function preparePdfTechnical(input) {
  keys(input, ['browserRun', 'overlapRun', 'controls']);
  keys(input.controls, ['assignment', 'catalog']);
  const runs = [
    fixtureRun(input.browserRun, 2),
    fixtureRun(input.overlapRun, 16),
    fixtureRun(input.controls.assignment, 2),
    fixtureRun(input.controls.catalog, 2),
  ];
  for (const k of ['runId', 'inquiryId', 'documentId'])
    assert.equal(new Set(runs.map((r) => r[k])).size, 4);
  const sessions = [];
  try {
    const admin = await login(catalogAdmin);
    sessions.push(admin.client);
    const staff = await login(engineer);
    sessions.push(staff.client);
    const other = await login('m46-other@example.invalid');
    sessions.push(other.client);
    const reader = await login('m46-spec-reader@example.invalid');
    sessions.push(reader.client);
    for (const run of runs) {
      await extractionRead(staff.client, run);
      await noFreshProcessing(staff.client, run);
    }
    phase = 'catalog-publication';
    const products = await catalogProducts(admin.client);
    phase = 'overlap-full-resolution';
    const overlapProof = await overlapControl(
      staff.client,
      input.overlapRun,
      products,
    );
    phase = 'assignment-drift';
    const assignment = await assignmentControl(
      staff.client,
      other.principal,
      input.controls.assignment,
      products,
      staff.principal.id,
      { foreign: other.client, reader: reader.client },
    );
    phase = 'catalogue-drift';
    const catalog = await catalogControl(
      staff.client,
      admin.client,
      input.controls.catalog,
      products,
      staff.principal.id,
    );
    // Browser run intentionally starts with the newly current published revision.
    return {
      products: catalog.products,
      overlapProof,
      controls: { assignment, catalog: catalog.proof },
    };
  } finally {
    for (const session of sessions) await logout(session).catch(() => {});
  }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    assert.equal(process.env.APP_ENV, 'development');
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
    assert.equal(process.env.M46_PDF_POSITIVE, 'sealed-synthetic-v1');
    assert.equal(process.env.M46_PDF_EXTRACTION, 'sealed-synthetic-v1');
    assert.equal(process.env.M46_PDF_TECHNICAL, 'sealed-synthetic-v1');
    for (const k of [
      'M46_PDF_DB_DRY',
      'M46_PDF_POSITIVE_CONTRACT_TEST',
      'M46_HANDOFF_ISOLATED',
      'M46_FINAL_ISOLATED',
    ])
      assert.equal(process.env[k], undefined);
    const input = JSON.parse(readFileSync(0, 'utf8'));
    let result;
    if (process.argv[2] === 'extract-before-stop') {
      phase = 'pre-stop-extraction';
      result = await extractBeforeStop(input);
    } else if (process.argv.length === 2)
      result = await preparePdfTechnical(input);
    else throw new Error('INVALID_MODE');
    console.log(JSON.stringify(result));
  } catch (e) {
    const code = /^PDF_TECH_HTTP_[A-Z0-9_]+$/.test(e?.message ?? '')
      ? e.message
      : (e?.name ?? 'ERROR');
    console.error('PDF_TECH_HTTP_FAILURE:' + phase + ':' + code);
    process.exitCode = 1;
  }
}
