import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const lock = JSON.parse(
  await readFile(new URL('./contract-lock.json', import.meta.url), 'utf8'),
);
const args = process.argv.slice(2);
assert(args.every((arg) => arg === '--baseline'), 'Unknown verification option');
assert.equal(lock.contractVersion, '1.0.0');
assert.equal(lock.textNormalization, 'UTF-8 LF (CRLF normalized to LF)');
assert.equal(
  lock.approvedSourceSha,
  '8ae4dd8cfd15e3722d97259818b238924851c963',
);

const approvedAmendment = {
  task: 'M2-CAT-01',
  artifact: 'docs/contracts/R1-004-catalog.openapi.json',
  baselineVersion: '1.0.0',
  effectiveVersion: '1.1.0',
  baselineSha256: '3ce7148acbb15008f3d8ae23242bcb1c8ffa863d115d3eac6252219c02d51639',
  baselineJsonSha256: 'df47b31685fdd2083e390c3ee87f9e935d677f503f27fbd1040b47f2b5744548',
  effectiveSha256: '5b5e919ef70596800e02bca6cbb36cc117c0f40f8bd0e15ef52461486511135e',
  approvedProposalSha: '5fccac92824b8d9ab4f17aaeed49652c5ba21a87',
  approvedAt: '2026-12-27T17:09:00+10:00',
  document: 'docs/contracts/R1-004-M2-CAT-01-amendment.md',
};
assert.deepEqual(lock.additiveOpenApiAmendment, approvedAmendment);
assert.equal(
  lock.protectedArtifacts.catalog[approvedAmendment.artifact],
  approvedAmendment.baselineSha256,
  'The original catalog artifact lock is mandatory.',
);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function verifyAdditiveCatalog(text, originalHash) {
  assert.equal(originalHash, approvedAmendment.baselineSha256, 'Original catalog lock must not be rewritten');
  assert.equal(sha256(text), approvedAmendment.effectiveSha256, 'Exact effective catalog amendment drift');
  const doc = JSON.parse(text);
  assert.equal(doc.info.version, approvedAmendment.effectiveVersion);
  assert.deepEqual(doc['x-additive-amendment'], {
    task: approvedAmendment.task,
    baselineVersion: approvedAmendment.baselineVersion,
    approvedProposalSha: approvedAmendment.approvedProposalSha,
    approvedAt: approvedAmendment.approvedAt,
    document: 'R1-004-M2-CAT-01-amendment.md',
  });
  const suffix = ' Additive M2-CAT-01 1.1.0 approved 2026-12-27 17:09 UTC+10: only public brands and exact-category filters; see R1-004-M2-CAT-01-amendment.md.';
  assert(doc.info.description.endsWith(suffix));
  doc.info.version = approvedAmendment.baselineVersion;
  doc.info.description = doc.info.description.slice(0, -suffix.length);
  delete doc['x-additive-amendment'];
  for (const name of ['/v1/public/catalog/brands', '/v1/public/catalog/categories/{slug}/filters']) {
    assert(Object.hasOwn(doc.paths, name));
    delete doc.paths[name];
  }
  for (const name of ['PublicDirectoryCursor', 'PublicFilterCategorySlug', 'PublicFilterPageSize']) {
    assert(Object.hasOwn(doc.components.parameters, name));
    delete doc.components.parameters[name];
  }
  for (const name of ['PublicCatalogDirectoryCursorPageMeta', 'PublicCatalogCategoryFilter', 'PublicCatalogBrandListResponse', 'PublicCatalogCategoryFilterListResponse']) {
    assert(Object.hasOwn(doc.components.schemas, name));
    delete doc.components.schemas[name];
  }
  assert.equal(sha256(JSON.stringify(doc)), approvedAmendment.baselineJsonSha256, 'Catalog amendment must project to exact original frozen 1.0.0 semantics');
  console.log('PASS exact owner-approved M2-CAT-01 OpenAPI 1.1.0 hash and original 1.0.0 semantic projection.');
}

async function verifyFiles(entries) {
  for (const [relativePath, expectedHash] of Object.entries(entries)) {
    const path = resolve(root, relativePath);
    assert(path.startsWith(`${root}${sep}`), 'Lock path escapes repository');
    const text = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
    if (relativePath === approvedAmendment.artifact) {
      verifyAdditiveCatalog(text, expectedHash);
    } else {
      assert.equal(sha256(text), expectedHash, `Artifact drift: ${relativePath}`);
    }
  }
  return Object.keys(entries).length;
}

let count = 0;
for (const group of Object.values(lock.protectedArtifacts)) {
  count += await verifyFiles(group);
}
assert.equal(count, 19, 'Every original frozen artifact lock must be checked.');
for (const name of ['data-model', 'rbac-matrix', 'audit-registry']) {
  const artifact = JSON.parse(
    await readFile(resolve(root, `docs/contracts/R1-004-catalog-${name}.json`)),
  );
  assert.equal(artifact.status, 'FROZEN');
  assert.equal(artifact.version, lock.contractVersion);
  assert.equal(artifact.approvedSourceSha, lock.approvedSourceSha);
}
console.log(`PASS locked frozen artifacts: ${count}; approved source ${lock.approvedSourceSha}.`);

if (args.includes('--baseline')) {
  const baselineCount = await verifyFiles(lock.databaseBaseline.files);
  console.log(`PASS pre-implementation Prisma baseline: ${baselineCount} files; ${lock.databaseBaseline.modelNames.length} staff models. No database connection or mutation performed.`);
}
