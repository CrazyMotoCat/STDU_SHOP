import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalEnv, root, run } from './lib.mjs';

const priorContract = 'docs/contracts/R1-011-012-specifications.openapi.json';
const contract =
  'docs/contracts/R1-011-013-specifications-isolated-v1.1.openapi.json';
const generated = '.local/contracts/generated-specification.openapi.json';
const client = 'packages/staff-client/src/specification-schema.d.ts';
const base = '/v1/staff/specifications/inquiries/{inquiryId}';
const routes = [
  [
    'get',
    '/extractions/{runId}/engineering/current',
    'getSpecificationEngineeringCurrent',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/revisions',
    'listSpecificationEngineeringRevisions',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/revisions/{revisionId}',
    'getSpecificationEngineeringRevision',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/revisions/{revisionId}/lines',
    'listSpecificationEngineeringLines',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/compare',
    'compareSpecificationEngineeringRevisions',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/discussions',
    'listSpecificationEngineeringDiscussions',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/events',
    'listSpecificationEngineeringEvents',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/engineering/catalog-targets/{productId}',
    'getSpecificationEngineeringCatalogTarget',
    'specifications.review',
  ],
  [
    'post',
    '/extractions/{runId}/engineering/commands',
    'commandSpecificationEngineering',
    'specifications.review',
  ],
  [
    'post',
    '/extractions/{runId}/engineering/approve',
    'approveSpecificationEngineering',
    'specifications.approve',
  ],

  [
    'post',
    '/documents/{documentId}/extractions',
    'startSpecificationExtraction',
    'specifications.process',
  ],
  [
    'get',
    '/extractions',
    'listSpecificationExtractions',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}',
    'getSpecificationExtraction',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/candidates',
    'listSpecificationCandidates',
    'specifications.read',
  ],
  [
    'post',
    '/extractions/{runId}/cancel',
    'cancelSpecificationExtraction',
    'specifications.process',
  ],
  [
    'post',
    '/extractions/{runId}/match-plans',
    'refreshSpecificationMatchPlan',
    'specifications.review',
  ],
  [
    'get',
    '/extractions/{runId}/match-plans/current',
    'getCurrentSpecificationMatchPlan',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/match-plans/{planId}',
    'getSpecificationMatchPlan',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/match-plans/{planId}/rows',
    'listSpecificationMatchRows',
    'specifications.read',
  ],
  [
    'get',
    '/extractions/{runId}/match-plans/{planId}/rows/{ordinal}/catalog-candidates',
    'listSpecificationExactSkuCandidates',
    'specifications.read',
  ],
  [
    'post',
    '/extractions/{runId}/match-plans/{planId}/decisions',
    'decideSpecificationMatch',
    'specifications.review',
  ],
  [
    'get',
    '/extractions/{runId}/match-plans/{planId}/groups',
    'listSpecificationDuplicateGroups',
    'specifications.read',
  ],
  [
    'post',
    '/extractions/{runId}/match-plans/{planId}/groups/{groupId}/selection',
    'selectSpecificationDuplicateGroup',
    'specifications.review',
  ],
];
export function assertSpecificationContract(document) {
  assert.equal(document.info.version, '1.1.0');
  const prior = JSON.parse(readFileSync(resolve(root, priorContract), 'utf8'));
  for (const [path, operation] of Object.entries(prior.paths))
    assert.deepEqual(
      document.paths[path],
      operation,
      'Earlier 1.0.0 operation changed: ' + path,
    );
  for (const [name, schema] of Object.entries(prior.components.schemas))
    assert.deepEqual(
      document.components.schemas[name],
      schema,
      'Earlier 1.0.0 schema changed: ' + name,
    );
  const actual = Object.entries(document.paths).flatMap(([path, ops]) =>
    Object.keys(ops).map((method) => method + ' ' + path),
  );
  assert.deepEqual(
    actual.sort(),
    routes.map(([method, path]) => method + ' ' + base + path).sort(),
  );
  for (const [method, path, id, permission] of routes) {
    const op = document.paths[base + path][method];
    assert.equal(op.operationId, id);
    assert.equal(op['x-permission'], permission);
    assert.equal(op['x-csrf'], method === 'post' ? 'STAFF_BOUND' : 'NONE');
    assert.match(op['x-audit'], /^specification\./);
    assert.deepEqual(op.security, [{ staffCookie: [] }]);
    const params = op.parameters.filter((p) => p.in === 'path');
    assert.deepEqual(
      params.map((p) => p.name).sort(),
      [...(base + path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort(),
    );
    for (const p of params) {
      assert.equal(p.required, true);
      if (p.name === 'ordinal')
        assert.deepEqual(p.schema, {
          type: 'integer',
          minimum: 1,
          maximum: 2048,
        });
      else if (p.name === 'groupId')
        assert.equal(p.schema.pattern, '^[a-f0-9]{64}$');
      else assert.equal(p.schema.format, 'uuid');
    }
    if (method === 'post') {
      for (const name of ['Origin', 'X-CSRF-Token', 'Idempotency-Key'])
        assert.ok(
          op.parameters.some(
            (p) => p.in === 'header' && p.name === name && p.required,
          ),
        );
      if (id !== 'cancelSpecificationExtraction')
        assert.ok(
          op.parameters.some(
            (p) => p.in === 'header' && p.name === 'If-Match' && p.required,
          ),
        );
    }
    for (const status of ['200', '401', '403', '404', '409', '503'])
      assert.ok(op.responses[status]);
  }
  const schemas = document.components.schemas;
  assert.deepEqual(
    schemas.SpecExtractionHeader.properties.original.properties.format.enum,
    ['CSV'],
  );
  assert.equal(schemas.SpecMatchRow.properties.exactSkuCandidates.maxItems, 12);
  assert.ok(schemas.SpecMatchRow.properties.exactSkuCandidateCount);
  assert.equal(schemas.SpecGroup.properties.quantityDecimal.maxLength, 193);
  assert.ok(schemas.SpecPlan.properties.needsRefresh);
  assert.ok(schemas.SpecPlan.properties.isHead);
  assert.equal(schemas.SpecEngineeringRevise.properties.changes.maxItems, 8);
  assert.equal(
    schemas.SpecTechnicalLine.properties.quantityDecimal.maxLength,
    193,
  );
  assert.ok(schemas.SpecEngineeringHead.properties.needsRefresh);
  assert.ok(schemas.SpecEngineeringHead.properties.approval.nullable);
  assert.ok(
    schemas.SpecEngineeringHead.properties.capabilities.properties.approve,
  );
  for (const schema of ['SpecRun', 'SpecMatchRow', 'SpecPlan', 'SpecGroup']) {
    const keys = Object.keys(schemas[schema].properties);
    for (const forbidden of [
      'grantId',
      'token',
      'storageKey',
      'storage_key',
      'path',
      'fileUrl',
      'price',
      'approved',
      'approval',
    ])
      assert.ok(!keys.includes(forbidden));
    assert.equal(schemas[schema].additionalProperties, false);
  }
}
async function main() {
  loadLocalEnv();
  await run('pnpm', ['--filter', '@stdu/api', 'db:generate']);
  await run('pnpm', [
    '--filter',
    '@stdu/api',
    'exec',
    'node',
    '--import',
    'tsx',
    'scripts/export-specification-openapi.ts',
  ]);
  const expected = JSON.parse(readFileSync(resolve(root, contract), 'utf8'));
  const actual = JSON.parse(readFileSync(resolve(root, generated), 'utf8'));
  assertSpecificationContract(expected);
  assertSpecificationContract(actual);
  assert.deepEqual(
    actual,
    expected,
    'Runtime additive specification API differs from versioned contract.',
  );
  await run('node', ['scripts/validate-openapi.mjs', contract, generated]);
  await run('pnpm', [
    'exec',
    'openapi-typescript',
    contract,
    '--output',
    client,
    '--check',
  ]);
  console.log(
    'PASS isolated specification API: exact 23 guarded operations, path params, DTOs and reproducible client.',
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(
      e instanceof Error ? e.message : 'Specification contract check failed.',
    );
    process.exitCode = 1;
  });
