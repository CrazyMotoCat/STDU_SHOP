import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadContentContract,
  verifyContentContract,
  verifyCandidateHashes,
  verifyProtectedProfile,
} from './check-R1-018.mjs';

const original = await loadContentContract();
test('frozen exact structure and approved/protected source hashes', async () => {
  assert.equal(verifyContentContract(original), true);
  await verifyCandidateHashes(original.manifest);
});
const changed = (title, mutate) =>
  test(title, () => {
    const clone = structuredClone(original);
    mutate(clone);
    assert.throws(() => verifyContentContract(clone));
  });
changed(
  'reject added public route',
  (x) => (x.open.paths['/v1/public/content/export'] = { get: {} }),
);
changed(
  'reject missing staff guard',
  (x) => (x.open.paths['/v1/staff/content/pages'].post.security = []),
);
changed(
  'reject write-only create',
  (x) =>
    (x.open.paths['/v1/staff/content/pages'].post['x-permissions'] = [
      'content.pages.write',
    ]),
);
changed(
  'reject publication without explicit facts confirmation',
  (x) =>
    (x.open.components.schemas.PublishContentPage.properties.confirmFactsAndRights.const = false),
);
changed(
  'reject relaxed staff nested draft properties',
  (x) =>
    (x.open.components.schemas.DraftServicePayload.additionalProperties = true),
);
changed(
  'reject public private source reference',
  (x) =>
    (x.open.components.schemas.PublishedCasePayload.properties.sourceReference =
      { type: 'string' }),
);
changed('reject automatic grants', (x) => (x.rbac.automaticRoleGrants = true));
changed('reject protected set change', (x) =>
  x.oldRbac.fullAdminProtectedPermissions.push('content.pages.publish'),
);
changed(
  'reject missing history audit permission',
  (x) =>
    (x.open.paths['/v1/staff/content/pages/{pageId}'].get[
      'x-conditional-permissions'
    ] = {}),
);
changed(
  'reject BOM in direction',
  (x) =>
    (x.open.components.schemas.PublishedPanelDirectionPayload.properties.bom.maxItems = 1),
);
changed(
  'reject unavailable target slug disclosure',
  (x) =>
    (x.open.components.schemas.UnavailableProductReference.properties.productSlug =
      { type: 'string' }),
);
changed(
  'reject missing overview fields',
  (x) =>
    delete x.open.components.schemas.PublishedServicePayload.properties
      .overviewIntro,
);
changed('reject weak legacy audit projection', (x) =>
  x.audit.legacyAuditProjectionExcludesExactly.pop(),
);
changed(
  'reject permission bootstrap before read-compat floor',
  (x) => (x.rbac.initialization.requiresReadCompatibilityFloor = false),
);
changed(
  'reject missing frozen approval',
  (x) => (x.manifest.freezeApproved = false),
);
test('reject missing protected path in hash manifest', async () => {
  const clone = structuredClone(original.manifest);
  delete clone.protectedBaselineSha256[
    'docs/contracts/R1-002-rbac-matrix.json'
  ];
  await assert.rejects(verifyCandidateHashes(clone));
});
test('reject missing approved source path in hash manifest', async () => {
  const clone = structuredClone(original.manifest);
  delete clone.candidateArtifactSha256[
    'docs/contracts/R1-018-content.openapi.json'
  ];
  await assert.rejects(verifyCandidateHashes(clone));
});

changed(
  'reject missing preview 409 response',
  (x) =>
    delete x.open.paths['/v1/staff/content/pages/{pageId}/preview'].get
      .responses['409'],
);
test('coherent actual hashes for approved main and catalog profiles; reject mixtures', () => {
  const manifest = original.manifest;
  const base = {
    ...manifest.protectedBaselineSha256,
    'docs/contracts/R1-004-M2-CAT-01-amendment.md': null,
  };
  const amended = {
    ...base,
    ...manifest.approvedCatalogProfile.overridesSha256,
    ...manifest.approvedCatalogProfile.additionalArtifactSha256,
  };
  assert.equal(verifyProtectedProfile(manifest, base), 'MAIN-244b7fb');
  assert.equal(
    verifyProtectedProfile(manifest, amended),
    'APPROVED-CATALOG-1.1-ff7fc4af',
  );
  const first = Object.keys(manifest.approvedCatalogProfile.overridesSha256)[0];
  assert.throws(() =>
    verifyProtectedProfile(manifest, { ...amended, [first]: base[first] }),
  );
  assert.throws(() =>
    verifyProtectedProfile(manifest, {
      ...amended,
      'docs/contracts/R1-002-rbac-matrix.json': '0'.repeat(64),
    }),
  );
  assert.throws(() =>
    verifyProtectedProfile(manifest, {
      ...amended,
      'docs/contracts/R1-004-M2-CAT-01-amendment.md': null,
    }),
  );
});

changed(
  'reject wrong owner-approved source SHA',
  (x) => (x.manifest.approval.sourceHead = '0'.repeat(40)),
);
changed(
  'reject wrong approved source tree',
  (x) => (x.manifest.approval.sourceTree = '0'.repeat(40)),
);
changed(
  'reject claimed semantic amendment',
  (x) => (x.manifest.finalization.semanticContractChanged = true),
);
test('reject altered approved source hash map', async () => {
  const clone = structuredClone(original.manifest);
  clone.candidateArtifactSha256['docs/contracts/R1-018-content.openapi.json'] =
    '0'.repeat(64);
  await assert.rejects(verifyCandidateHashes(clone));
});
test('reject missing frozen checksum', async () => {
  const clone = structuredClone(original.manifest);
  delete clone.frozenArtifactSha256[
    'docs/contracts/R1-018-content.openapi.json'
  ];
  await assert.rejects(verifyCandidateHashes(clone));
});
