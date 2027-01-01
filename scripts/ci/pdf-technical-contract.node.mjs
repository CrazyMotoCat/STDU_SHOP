import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assertPdfTechnicalContract } from '../pdf-technical-contract-check.mjs';
const doc = JSON.parse(
  readFileSync(
    'docs/contracts/R1-011-013-pdf-technical-isolated-v1.1.openapi.json',
    'utf8',
  ),
);
const base =
  '/v1/staff/specifications/inquiries/{inquiryId}/pdf-extractions/{runId}';
test('exact sealed PDF technical API: old candidate contract unchanged; no implicit approval, original or quote', () => {
  assertPdfTechnicalContract(doc);
  for (const mutate of [
    (x) => delete x.paths[base + '/engineering/handoff'],
    (x) =>
      (x.paths[base + '/engineering/approve'].post['x-permission'] =
        'specifications.review'),
    (x) => (x.paths[base + '/engineering/handoff'].post['x-csrf'] = 'NONE'),
    (x) => (x.paths[base + '/engineering/handoff'].get.parameters = []),
    (x) =>
      x.components.schemas.SpecPdfRun.properties.profile.enum.push(
        'CSV-ASCII-1',
      ),
    (x) =>
      (x.components.schemas.SpecPdfTechnicalHandoff.properties.eligibleForQuote.enum =
        [true]),
    (x) =>
      (x.components.schemas.SpecPdfHandoffSource.properties.storageKey = {
        type: 'string',
      }),
    (x) =>
      (x.components.schemas.SpecPdfHandoffSource.properties.rowOriginDigest.pattern =
        '.*'),
    (x) =>
      (x.components.schemas.SpecPdfHandoffLine.properties.originGroupId.enum = [
        'invented',
      ]),
    (x) =>
      (x.components.schemas.SpecPdfTechnicalHandoff.properties.lines.maxItems = 32),
  ]) {
    const x = structuredClone(doc);
    mutate(x);
    assert.throws(() => assertPdfTechnicalContract(x));
  }
});
