import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assertPdfExtractionContract } from '../pdf-extraction-contract-check.mjs';
const original = JSON.parse(
  readFileSync(
    'docs/contracts/R1-011-pdf-extraction-isolated-v1.openapi.json',
    'utf8',
  ),
);
const post =
  '/v1/staff/specifications/inquiries/{inquiryId}/documents/{documentId}/pdf-extractions';
test('exact new profile contract cannot weaken scope, provenance, existing CSV gate, or private bounds', () => {
  assertPdfExtractionContract(original);
  for (const mutate of [
    (v) => delete v.paths[post],
    (v) => (v.paths[post].post['x-permission'] = 'inquiries.read_all'),
    (v) => (v.paths[post].post['x-csrf'] = 'NONE'),
    (v) =>
      (v.paths[post].post.parameters = v.paths[post].post.parameters.filter(
        (p) => p.name !== 'documentId',
      )),
    (v) =>
      (v.components.schemas.SpecPdfRun.properties.manifestSha256.pattern =
        '.*'),
    (v) =>
      (v.components.schemas.SpecPdfRun.properties.storageKey = {
        type: 'string',
      }),
    (v) =>
      v.components.schemas.SpecPdfExtractionHeader.properties.status.enum.push(
        'APPROVED',
      ),
    (v) =>
      v.components.schemas.SpecPdfExtractionHeader.properties.original.properties.format.enum.push(
        'CSV',
      ),
    (v) =>
      v.components.schemas.SpecPdfExtractionHeader.properties.warnings.items.enum.push(
        'NONE',
      ),
    (v) =>
      (v.components.schemas.SpecPdfCoordinate.properties.page.maximum = 100),
  ]) {
    const v = structuredClone(original);
    mutate(v);
    assert.throws(() => assertPdfExtractionContract(v));
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(
    pkg.scripts['specification:contract:check'],
    'node scripts/specification-contract-check.mjs && node scripts/pdf-extraction-contract-check.mjs && node scripts/pdf-technical-contract-check.mjs',
  );
});
