// Supplemental synthetic G02 terminal paths. Never creates DB evidence or rights directly.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { openLabReader, preparePassport, passportSha256 } from './passport.mjs';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ok = (r, code) => {
  assert.equal(
    r.status,
    code,
    `G02 terminal status: ${r.status} (${r.body?.code ?? 'response'})`,
  );
  return r.body.data;
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
async function snapshot(db, storageRoot, product, passport) {
  const { rows } = await db.query(
    `SELECT p.publication_state AS publication,a.revoked_at IS NOT NULL AS revoked,a.revoked_by::text actor,j.status AS job,
 f.id::text AS original_id,f.storage_key AS key,encode(f.sha256,'hex') AS digest,f.size_bytes::int AS size,f.safety_state AS legacy_verdict,o.purpose,o.visibility,
 a.current_eligibility_id::text AS eligibility_id,e.verdict,e.reason,t.id::text AS attestation_id,t.product_revision_id::text as revision,t.public_document_id::text AS public_id
 FROM catalog_document_asset a JOIN catalog_product p ON p.id=a.product_id JOIN file_object o ON o.id=a.file_object_id JOIN file_version f ON f.file_object_id=o.id AND f.id=a.file_version_id JOIN catalog_document_scan_job j ON j.asset_id=a.id JOIN catalog_document_eligibility e ON e.asset_id=a.id AND e.id=a.current_eligibility_id JOIN catalog_document_publication_attestation t ON t.asset_id=a.id AND t.public_document_id=$3 WHERE p.id=$1 AND a.id=$2`,
    [product.id, passport.assetId, passport.publicId],
  );
  assert.equal(rows.length, 1);
  const { publication, revoked, actor, job, key, ...retained } = rows[0];
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(retained.size, 475);
  assert.equal(retained.digest, passportSha256);
  assert.equal(retained.reason, 'STRUCTURAL_AND_AV_OK');
  assert.equal(retained.verdict, 'ELIGIBLE');
  assert.equal(retained.legacy_verdict, 'UNCHECKED');
  assert.equal(retained.visibility, 'PRIVATE');
  assert.equal(retained.purpose, 'CATALOG_DOCUMENT');
  assert.equal(retained.revision, passport.revisionId);
  assert.equal(retained.public_id, passport.publicId);
  for (const field of ['original_id', 'eligibility_id', 'attestation_id'])
    assert.match(retained[field], uuid);
  // The test owner verifies only these two exact synthetic originals at rest. No private filename/key/bytes enter the report or any HTTP response.
  const dir = join(storageRoot, 'catalog-document-quarantine');
  assert.equal(await realpath(dir), dir);
  const file = await open(
    join(dir, key),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const st = await file.stat();
    assert.ok(st.isFile() && st.uid === process.getuid() && st.size === 475);
    assert.equal(sha(await file.readFile()), passportSha256);
  } finally {
    await file.close();
  }
  return { state: { publication, revoked, actor, job }, retained };
}
export async function provePassportWithdrawals({
  labId,
  databaseUrl,
  apiOrigin,
  runDir,
  storageRoot,
  primary,
  primaryPassport,
  secondary,
  author,
  publisher,
  revoker,
  archiver,
  runScannerOnce,
}) {
  const api = new URL(apiOrigin);
  assert.equal(api.origin, 'http://127.0.0.1:3001');
  assert.equal(api.pathname, '/');
  assert.ok(!api.username && !api.password && !api.search && !api.hash);
  assert.equal(storageRoot, join(runDir, 'files'));
  assert.equal(await realpath(storageRoot), storageRoot);
  for (const actor of [author, publisher, revoker, archiver])
    assert.match(actor.id, uuid);
  assert.equal(
    new Set([author.id, publisher.id, revoker.id, archiver.id]).size,
    4,
  );
  assert.notEqual(primary.id, secondary.id);
  assert.notEqual(primary.slug, secondary.slug);
  assert.equal(primary.sku, primaryPassport.sku);
  assert.equal(primary.slug, primaryPassport.slug);
  assert.equal(primaryPassport.sha256, passportSha256);
  const db = await openLabReader(labId, databaseUrl);
  const guest = (path, method = 'GET') =>
    fetch(api.origin + path, {
      method,
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
  const publicList = (slug) =>
    '/v2/public/catalog/products/' + slug + '/documents';
  const checkIssued = async (p) => {
    const listing = await guest(publicList(p.slug));
    assert.equal(listing.status, 200);
    assert.deepEqual((await listing.json()).data, [
      {
        id: p.publicId,
        kind: 'PASSPORT',
        displayName: p.name,
        downloadPath: p.downloadPath,
      },
    ]);
    for (const method of ['GET', 'HEAD']) {
      const r = await guest(p.downloadPath, method);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/pdf');
      assert.equal(r.headers.get('content-length'), '475');
      const b = Buffer.from(await r.arrayBuffer());
      if (method === 'GET') assert.equal(sha(b), passportSha256);
      else assert.equal(b.length, 0);
    }
  };
  const checkDenied = async (p) => {
    for (const method of ['GET', 'HEAD']) {
      const r = await guest(p.downloadPath, method);
      assert.equal(r.status, 404);
      assert.notEqual(r.headers.get('content-type'), 'application/pdf');
      const b = Buffer.from(await r.arrayBuffer());
      assert.ok(
        method === 'HEAD' ? b.length === 0 : !b.includes(Buffer.from('%PDF-')),
      );
    }
  };
  const audit = async (action, requestId, actorId, entityId) => {
    assert.match(requestId, uuid);
    assert.deepEqual(
      (
        await db.query(
          `SELECT actor_user_id::text actor,entity_id::text entity FROM audit_event WHERE request_id=$1 AND action=$2 AND outcome='SUCCESS'`,
          [requestId, action],
        )
      ).rows,
      [{ actor: actorId, entity: entityId }],
    );
  };
  try {
    const secondaryPassport = await preparePassport({
      labId,
      databaseUrl,
      apiOrigin,
      productId: secondary.id,
      slug: secondary.slug,
      sku: secondary.sku,
      author,
      publisher,
      runScannerOnce,
    });
    assert.notEqual(primaryPassport.assetId, secondaryPassport.assetId);
    assert.notEqual(primaryPassport.publicId, secondaryPassport.publicId);
    await runScannerOnce('idle');
    await checkIssued(primaryPassport);
    await checkIssued(secondaryPassport);
    const one = await snapshot(db, storageRoot, primary, primaryPassport),
      two = await snapshot(db, storageRoot, secondary, secondaryPassport);
    const active = {
      publication: 'PUBLISHED',
      revoked: false,
      actor: null,
      job: 'COMPLETE',
    };
    assert.deepEqual(one.state, active);
    assert.deepEqual(two.state, active);
    assert.notEqual(one.retained.original_id, two.retained.original_id);
    const path =
      '/v2/staff/catalog/products/' +
      primary.id +
      '/document-files/' +
      primaryPassport.assetId +
      '/revoke';
    ok(
      await archiver.json(
        'POST',
        path,
        { reason: 'Synthetic negative role control' },
        true,
      ),
      403,
    );
    await checkIssued(primaryPassport);
    const withdrawn = await revoker.json(
      'POST',
      path,
      { reason: 'Synthetic terminal PASSPORT withdrawal' },
      true,
    );
    const revoked = ok(withdrawn, 200);
    assert.equal(revoked.assetId, primaryPassport.assetId);
    assert.equal(revoked.status, 'REVOKED');
    await audit(
      'catalog.document.revoked',
      withdrawn.body.meta.requestId,
      revoker.id,
      primaryPassport.assetId,
    );
    const firstList = await guest(publicList(primary.slug));
    assert.equal(firstList.status, 200);
    assert.deepEqual((await firstList.json()).data, []);
    const survivingProduct = await guest(
      '/v1/public/catalog/products/' + primary.slug,
    );
    assert.equal(survivingProduct.status, 200);
    assert.equal(
      (await survivingProduct.json()).data.originalPartNumber,
      primary.sku,
    );
    await checkDenied(primaryPassport);
    await checkIssued(secondaryPassport);
    const once = await snapshot(db, storageRoot, primary, primaryPassport);
    assert.deepEqual(once.retained, one.retained);
    assert.deepEqual(once.state, {
      publication: 'PUBLISHED',
      revoked: true,
      actor: revoker.id,
      job: 'STOPPED',
    });
    assert.deepEqual(
      await snapshot(db, storageRoot, secondary, secondaryPassport),
      two,
    );
    const target = '/v1/staff/catalog/products/' + secondary.id;
    const state = ok(await archiver.json('GET', target), 200);
    assert.equal(state.publishedRevisionId, secondaryPassport.revisionId);
    const body = { expectedVersion: state.version };
    ok(await revoker.json('POST', target + '/archive', body, true), 403);
    await checkIssued(secondaryPassport);
    const archived = await archiver.json(
      'POST',
      target + '/archive',
      body,
      true,
    );
    assert.deepEqual(ok(archived, 200), {
      id: secondary.id,
      version: state.version + 1,
    });
    await audit(
      'catalog.product.archived',
      archived.body.meta.requestId,
      archiver.id,
      secondary.id,
    );
    for (const p of [
      publicList(secondary.slug),
      '/v1/public/catalog/products/' + secondary.slug,
    ]) {
      const r = await guest(p);
      assert.equal(r.status, 404);
      await r.arrayBuffer();
    }
    await checkDenied(secondaryPassport);
    await checkDenied(primaryPassport);
    const gone = await snapshot(db, storageRoot, secondary, secondaryPassport);
    assert.deepEqual(gone.retained, two.retained);
    assert.deepEqual(gone.state, { ...active, publication: 'ARCHIVED' });
    assert.deepEqual(
      await snapshot(db, storageRoot, primary, primaryPassport),
      once,
    );
    return {
      labId,
      scope: 'SYNTHETIC_G02_WITHDRAWALS',
      primaryPublicDocument: primaryPassport.publicId,
      secondaryPublicDocument: secondaryPassport.publicId,
      issuedBefore: [
        [200, 200],
        [200, 200],
      ],
      revoke: {
        product: 200,
        listCount: 0,
        oldGet: 404,
        oldHead: 404,
        otherDocumentStillAvailable: true,
        restrictedWrongActor: 403,
        authenticatedRequest: withdrawn.body.meta.requestId,
      },
      archive: {
        product: 404,
        list: 404,
        oldGet: 404,
        oldHead: 404,
        notRevoked: true,
        restrictedWrongActor: 403,
        authenticatedRequest: archived.body.meta.requestId,
      },
      privateOriginals: {
        distinct: 2,
        verifiedBytesEach: 475,
        sha256: passportSha256,
        originalsAndAttestationsPreserved: true,
      },
      signatureEpoch: primaryPassport.signatureEpoch,
      secondarySignatureEpoch: secondaryPassport.signatureEpoch,
    };
  } finally {
    await db.end();
  }
}
