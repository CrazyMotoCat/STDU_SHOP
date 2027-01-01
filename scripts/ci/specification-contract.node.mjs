import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assertSpecificationContract } from '../specification-contract-check.mjs';
const schema = JSON.parse(
  readFileSync(
    new URL(
      '../../docs/contracts/R1-011-013-specifications-isolated-v1.2.openapi.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
test('isolated specification contract exact guarded paths and bounded DTOs', () =>
  assertSpecificationContract(schema));
const start =
  '/v1/staff/specifications/inquiries/{inquiryId}/documents/{documentId}/extractions';
test('rejects generated client missing required path parameter', () => {
  const bad = structuredClone(schema);
  bad.paths[start].post.parameters = bad.paths[start].post.parameters.filter(
    (p) => p.name !== 'documentId',
  );
  assert.throws(() => assertSpecificationContract(bad));
});
test('rejects missing CSRF, unsafe capability or expanded catalogue preview', () => {
  for (const mutate of [
    (b) => (b.paths[start].post['x-csrf'] = 'NONE'),
    (b) => (b.paths['/v1/public/specification-download'] = { get: {} }),
    (b) =>
      (b.components.schemas.SpecMatchRow.properties.exactSkuCandidates.maxItems = 2048),
    (b) =>
      (b.components.schemas.SpecRun.properties.storageKey = { type: 'string' }),
  ]) {
    const bad = structuredClone(schema);
    mutate(bad);
    assert.throws(() => assertSpecificationContract(bad));
  }
});

test('rejects approval permission weakening and historical v1 drift', () => {
  const base =
    '/v1/staff/specifications/inquiries/{inquiryId}/extractions/{runId}/engineering';
  for (const mutate of [
    (b) =>
      (b.paths[base + '/approve'].post['x-permission'] =
        'specifications.review'),
    (b) => b.paths[start].post['x-invariants'].push('unexpected'),
    (b) =>
      (b.components.schemas.SpecEngineeringRevise.properties.changes.maxItems = 128),
  ]) {
    const bad = structuredClone(schema);
    mutate(bad);
    assert.throws(() => assertSpecificationContract(bad));
  }
});

test('technical-only handoff cannot weaken authority, allow quote or forward hidden source fields', () => {
  const path =
    '/v1/staff/specifications/inquiries/{inquiryId}/extractions/{runId}/engineering/handoff';
  for (const mutate of [
    (b) => (b.paths[path].get['x-permission'] = 'specifications.read'),
    (b) => (b.paths[path].post['x-csrf'] = 'NONE'),
    (b) =>
      (b.paths[path].post.parameters = b.paths[path].post.parameters.filter(
        (p) => p.name !== 'If-Match',
      )),
    (b) =>
      (b.components.schemas.SpecTechnicalHandoff.properties.eligibleForQuote.enum =
        [true]),
    (b) =>
      (b.components.schemas.SpecTechnicalHandoff.properties.wholeInquiryCoverage.enum =
        ['ESTABLISHED']),
    (b) =>
      (b.components.schemas.SpecHandoffLine.properties.quantityDecimal.maxLength = 64),
    (b) =>
      (b.components.schemas.SpecHandoffLine.properties.technicalNote = {
        type: 'string',
      }),
    (b) =>
      (b.components.schemas.SpecHandoffSource.properties.originalText = {
        type: 'string',
      }),
    (b) =>
      (b.components.schemas.SpecTechnicalHandoff.properties.actorId = {
        type: 'string',
      }),
  ]) {
    const bad = structuredClone(schema);
    mutate(bad);
    assert.throws(() => assertSpecificationContract(bad));
  }
});
