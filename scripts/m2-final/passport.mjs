// Test driver only. No write-capable DB client: eligibility, binding and rights come from the real services.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const requireApi = createRequire(
  new URL('../../apps/api/package.json', import.meta.url),
);
const { Client } = requireApi('pg');
export const passportSha256 =
  '25ca442ea9abf316218d3b698478a10c115cb3b3c3e67e079f7dfbdcbe31c408';
// Reviewed 475-byte synthetic PDF-PASSIVE-1 transport fixture from the existing real CAT03 HTTP test.
const pdf = Buffer.from(
  'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgID4+CmVuZG9iagoyIDAgb2JqCjw8IC9UeXBlIC9QYWdlcyAvS2lkcyBbMyAwIFJdIC9Db3VudCAxID4+CmVuZG9iagozIDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgMjAwIDIwMF0gL0NvbnRlbnRzIDQgMCBSIC9SZXNvdXJjZXMgPDwgPj4gID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMzQgPj4Kc3RyZWFtCnEgMSAwIDAgMSAwIDAgY20gMCAwIDEwIDEwIHJlIFMgUQoKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA2NSAwMDAwMCBuIAowMDAwMDAwMTIyIDAwMDAwIG4gCjAwMDAwMDAyMjcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA1IC9Sb290IDEgMCBSICA+PgpzdGFydHhyZWYKMzExCiUlRU9GCg==',
  'base64',
);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ok = (r, expected = 200) => {
  assert.equal(
    r.status,
    expected,
    `Unexpected HTTP ${r.status}: ${r.body?.code ?? 'response'}`,
  );
  return r.body.data;
};
export function labDatabase(raw, labId, role) {
  assert.match(labId, /^[a-f0-9]{16}$/);
  const u = new URL(raw);
  assert.ok(['postgres:', 'postgresql:'].includes(u.protocol));
  assert.equal(u.hostname, '127.0.0.1');
  assert.equal(u.username, role);
  assert.equal(u.pathname, `/stdu_cat03_test_${labId}`);
  assert.ok(
    u.password &&
      Number(u.port) > 1024 &&
      u.port !== '5432' &&
      !u.hash &&
      !u.search,
  );
  return u;
}
export async function openLabReader(labId, databaseUrl) {
  const u = labDatabase(databaseUrl, labId, 'lab_owner');
  const db = new Client({
    connectionString: u.href,
    connectionTimeoutMillis: 4000,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000',
  });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT id,current_database() db,current_user::text role,host(inet_server_addr()) host,inet_server_port() port,current_setting('transaction_read_only') ro FROM cat03_test_guard.lab_identity WHERE current_user=session_user`,
    );
    assert.deepEqual(rows, [
      {
        id: labId,
        db: `stdu_cat03_test_${labId}`,
        role: 'lab_owner',
        host: '127.0.0.1',
        port: Number(u.port),
        ro: 'on',
      },
    ]);
    const state = await db.query(
      "SELECT active FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1'",
    );
    assert.deepEqual(state.rows, [{ active: true }]);
    return db;
  } catch (e) {
    await db.end();
    throw e;
  }
}
// Author and publisher are distinct authenticated staff cookie/CSRF clients bound by the caller to the guarded local API.
// runScannerOnce is supplied by our owned real worker transport, never a manufactured verdict.
export async function preparePassport({
  labId,
  databaseUrl,
  apiOrigin,
  productId,
  slug,
  sku,
  author,
  publisher,
  runScannerOnce,
}) {
  const api = new URL(apiOrigin);
  assert.equal(api.protocol, 'http:');
  assert.equal(api.hostname, '127.0.0.1');
  assert.ok(
    Number(api.port) > 1024 &&
      !api.username &&
      !api.password &&
      !api.search &&
      !api.hash &&
      api.pathname === '/',
  );
  assert.match(productId, uuid);
  assert.match(slug, /^[a-z0-9][a-z0-9-]{0,159}$/);
  assert.ok(typeof sku === 'string' && sku.length > 0);
  assert.match(author.id, uuid);
  assert.match(publisher.id, uuid);
  assert.notEqual(author.id, publisher.id);
  assert.equal(pdf.length, 475);
  assert.equal(createHash('sha256').update(pdf).digest('hex'), passportSha256);
  const db = await openLabReader(labId, databaseUrl);
  const v1 = '/v1/staff/catalog/products/' + productId,
    v2 = '/v2/staff/catalog/products/' + productId,
    pub = '/v2/public/catalog/products/' + slug + '/documents';
  const guest = (path, method = 'GET') =>
    fetch(api.origin + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  try {
    const current = async () => ok(await author.json('GET', v1));
    let source = await current();
    assert.equal(source.id, productId);
    assert.equal(source.slug, slug);
    assert.equal(source.originalPartNumber, sku);
    assert.match(source.publishedRevisionId, uuid);
    assert.equal(source.pendingRevisionId, null);
    const productRow = await db.query(
      "SELECT slug,original_part_number sku,published_revision_id::text revision FROM catalog_product WHERE id=$1 AND publication_state='PUBLISHED'",
      [productId],
    );
    assert.deepEqual(productRow.rows, [
      { slug, sku, revision: source.publishedRevisionId },
    ]);
    const base = await guest(pub);
    assert.equal(base.status, 200);
    assert.deepEqual((await base.json()).data, []);
    await runScannerOnce('idle');
    const form = new FormData();
    form.append(
      'file',
      new Blob([pdf], { type: 'application/pdf' }),
      'synthetic.pdf',
    );
    form.append('sourceKind', 'OWNED');
    form.append('sourceRef', 'TEST.G02');
    form.append('publicationRightsRef', 'TEST.RIGHTS');
    const received = await author.request(
      'POST',
      v2 + '/document-files',
      form,
      {
        'Idempotency-Key': 'm2-g02-' + randomUUID(),
        'X-CSRF-Token': await author.csrf(),
      },
    );
    assert.equal(received.status, 202, 'Real CAT03 multipart upload refused');
    const assetId = (await received.json()).data.assetId;
    assert.match(assetId, uuid);
    await runScannerOnce('claimed');
    const eligible = (
      await db.query(
        `SELECT e.verdict,e.reason,e.profile_version profile,e.parser_version parser,e.qpdf_version qpdf,e.av_version av,encode(e.sha256,'hex') sha,e.size_bytes::int size,(e.valid_until>clock_timestamp() AND e.signature_db_date<=e.checked_at AND e.valid_until<=least(e.checked_at+interval '24 hours',e.signature_db_date+interval '24 hours')) fresh,encode(e.signature_set_fingerprint,'hex') fingerprint,to_char(e.signature_db_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') epoch,j.status,j.attempt_count attempts FROM catalog_document_asset a JOIN catalog_document_eligibility e ON e.id=a.current_eligibility_id AND e.asset_id=a.id JOIN catalog_document_scan_job j ON j.asset_id=a.id AND j.file_version_id=e.file_version_id WHERE a.id=$1 AND a.product_id=$2`,
        [assetId, productId],
      )
    ).rows;
    assert.equal(eligible.length, 1);
    const { fingerprint, epoch, ...core } = eligible[0];
    assert.match(fingerprint, /^[a-f0-9]{64}$/);
    assert.match(epoch, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(core, {
      verdict: 'ELIGIBLE',
      reason: 'STRUCTURAL_AND_AV_OK',
      profile: 'PDF-PASSIVE-1',
      parser: '10.19.0',
      qpdf: '12.4.4',
      av: '1.4.7',
      sha: passportSha256,
      size: 475,
      fresh: true,
      status: 'COMPLETE',
      attempts: 1,
    });
    // The target may already be published; require a normal, explicit V1 write to open a new draft.
    source = await current();
    if (!source.currentDraftRevisionId) {
      ok(
        await author.json(
          'PATCH',
          v1,
          {
            expectedVersion: source.version,
            baseRevisionId: source.publishedRevisionId,
            summary: 'Synthetic PASSPORT acceptance fixture',
          },
          true,
        ),
      );
      source = await current();
    }
    assert.match(source.currentDraftRevisionId, uuid);
    const name = 'Synthetic passport';
    ok(
      await author.json(
        'PUT',
        v2 + '/draft-documents',
        {
          expectedVersion: source.version,
          baseRevisionId: source.currentDraftRevisionId,
          items: [
            { assetId, kind: 'PASSPORT', displayName: name, sortOrder: 0 },
          ],
        },
        true,
      ),
    );
    const draft = await current();
    ok(
      await author.json(
        'POST',
        v1 + '/submit',
        { expectedVersion: draft.version },
        true,
      ),
    );
    const pending = ok(await publisher.json('GET', v1));
    assert.match(pending.pendingRevisionId, uuid);
    const pre = await guest(pub);
    assert.equal(pre.status, 200);
    assert.deepEqual((await pre.json()).data, []);
    const [{ until }] = (
      await db.query(
        `SELECT to_char((clock_timestamp()+interval '1 hour') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') until`,
      )
    ).rows;
    const publish = await publisher.json(
      'POST',
      v2 + '/review-documents',
      {
        expectedVersion: pending.version,
        revisionId: pending.pendingRevisionId,
        decision: 'PUBLISH',
        attestations: [
          {
            assetId,
            confirmRights: true,
            rightsRef: 'TEST.RIGHTS',
            confirmationRef: 'TEST.OWNER',
            rightsTerm: 'FINITE',
            rightsValidUntil: until,
          },
        ],
      },
      true,
    );
    const done = ok(publish);
    const requestId = publish.body.meta.requestId;
    assert.match(requestId, uuid);
    const publicResponse = await guest(pub);
    assert.equal(publicResponse.status, 200);
    const docs = (await publicResponse.json()).data;
    assert.equal(docs.length, 1);
    const doc = docs[0];
    assert.match(doc.id, uuid);
    assert.deepEqual(doc, {
      id: doc.id,
      kind: 'PASSPORT',
      displayName: name,
      downloadPath: pub + '/' + doc.id + '/content',
    });
    const att = (
      await db.query(
        `SELECT public_document_id::text id,product_revision_id::text revision,actor_id::text actor,request_id::text request,product_version version,rights_term term,(rights_valid_until=$3::timestamptz) exact_until FROM catalog_document_publication_attestation WHERE asset_id=$1 AND product_id=$2`,
        [assetId, productId, until],
      )
    ).rows;
    assert.deepEqual(att, [
      {
        id: doc.id,
        revision: pending.pendingRevisionId,
        actor: publisher.id,
        request: requestId,
        version: done.version,
        term: 'FINITE',
        exact_until: true,
      },
    ]);
    for (const method of ['GET', 'HEAD']) {
      const r = await guest(doc.downloadPath, method);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('Content-Type'), 'application/pdf');
      assert.equal(r.headers.get('Content-Length'), '475');
      assert.equal(
        r.headers.get('Content-Disposition'),
        `attachment; filename="document-${doc.id}.pdf"`,
      );
      assert.equal(r.headers.get('Cache-Control'), 'no-store');
      assert.equal(r.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.deepEqual(
        Buffer.from(await r.arrayBuffer()),
        method === 'GET' ? pdf : Buffer.alloc(0),
      );
    }
    return {
      sku,
      slug,
      assetId,
      publicId: doc.id,
      downloadPath: doc.downloadPath,
      sha256: passportSha256,
      sizeBytes: 475,
      name,
      revisionId: pending.pendingRevisionId,
      signatureEpoch: epoch,
      signatureFingerprint: fingerprint,
    };
  } finally {
    await db.end();
  }
}
