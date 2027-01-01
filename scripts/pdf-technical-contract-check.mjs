import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalEnv, root, run } from './lib.mjs';
import { assertPdfExtractionContract } from './pdf-extraction-contract-check.mjs';
const contract =
  'docs/contracts/R1-011-013-pdf-technical-isolated-v1.1.openapi.json';
const generated = '.local/contracts/generated-pdf-technical.openapi.json';
const client = 'packages/staff-client/src/pdf-technical-schema.d.ts';
const original =
  'docs/contracts/R1-011-pdf-extraction-isolated-v1.openapi.json';
const base =
  '/v1/staff/specifications/inquiries/{inquiryId}/pdf-extractions/{runId}';
const read = 'specifications.read',
  review = 'specifications.review',
  approve = 'specifications.approve';
const routes = [
  ['post', '/match-plans', 'refreshPdfSpecificationMatchPlan', review],
  ['get', '/match-plans/current', 'getCurrentPdfSpecificationMatchPlan', read],
  ['get', '/match-plans/{planId}', 'getPdfSpecificationMatchPlan', read],
  ['get', '/match-plans/{planId}/rows', 'listPdfSpecificationMatchRows', read],
  [
    'get',
    '/match-plans/{planId}/rows/{ordinal}/catalog-candidates',
    'listPdfSpecificationExactSkuCandidates',
    read,
  ],
  [
    'post',
    '/match-plans/{planId}/decisions',
    'decidePdfSpecificationMatch',
    review,
  ],
  [
    'get',
    '/match-plans/{planId}/groups',
    'listPdfSpecificationDuplicateGroups',
    read,
  ],
  [
    'post',
    '/match-plans/{planId}/groups/{groupId}/selection',
    'selectPdfSpecificationDuplicateGroup',
    review,
  ],
  [
    'get',
    '/engineering/current',
    'getPdfSpecificationEngineeringCurrent',
    read,
  ],
  [
    'get',
    '/engineering/revisions',
    'listPdfSpecificationEngineeringRevisions',
    read,
  ],
  [
    'get',
    '/engineering/revisions/{revisionId}',
    'getPdfSpecificationEngineeringRevision',
    read,
  ],
  [
    'get',
    '/engineering/revisions/{revisionId}/lines',
    'listPdfSpecificationEngineeringLines',
    read,
  ],
  [
    'get',
    '/engineering/compare',
    'comparePdfSpecificationEngineeringRevisions',
    read,
  ],
  [
    'get',
    '/engineering/discussions',
    'listPdfSpecificationEngineeringDiscussions',
    read,
  ],
  ['get', '/engineering/events', 'listPdfSpecificationEngineeringEvents', read],
  [
    'get',
    '/engineering/catalog-targets/{productId}',
    'getPdfSpecificationEngineeringCatalogTarget',
    review,
  ],
  [
    'post',
    '/engineering/commands',
    'commandPdfSpecificationEngineering',
    review,
  ],
  [
    'post',
    '/engineering/approve',
    'approvePdfSpecificationEngineering',
    approve,
  ],
  [
    'post',
    '/engineering/handoff',
    'issuePdfSpecificationTechnicalHandoff',
    approve,
  ],
  [
    'get',
    '/engineering/handoff',
    'getPdfSpecificationTechnicalHandoff',
    approve,
  ],
];
const json = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const exact = (schema, names) => {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), [...names].sort());
  assert.deepEqual([...schema.required].sort(), [...names].sort());
};
const operations = (doc) =>
  Object.entries(doc.paths)
    .flatMap(([path, ops]) =>
      Object.keys(ops).map((method) => method + ' ' + path),
    )
    .sort();
export function assertPdfTechnicalContract(doc, prior = json(original)) {
  assertPdfExtractionContract(prior);
  assert.equal(doc.info.version, '1.1.0');
  assert.deepEqual(
    operations(doc),
    [
      ...operations(prior),
      ...routes.map(([method, path]) => method + ' ' + base + path),
    ].sort(),
  );
  for (const [path, ops] of Object.entries(prior.paths))
    assert.deepEqual(doc.paths[path], ops);
  for (const [name, shape] of Object.entries(prior.components.schemas))
    assert.deepEqual(doc.components.schemas[name], shape);
  for (const [method, path, id, permission] of routes) {
    const op = doc.paths[base + path][method];
    assert.equal(op.operationId, id);
    assert.equal(op['x-permission'], permission);
    assert.equal(op['x-csrf'], method === 'post' ? 'STAFF_BOUND' : 'NONE');
    assert.match(
      op['x-audit'],
      /^specification\.(match|group|engineering|handoff)\./,
    );
    assert.deepEqual(op.security, [{ staffCookie: [] }]);
    const params = op.parameters.filter((p) => p.in === 'path');
    assert.deepEqual(
      params.map((p) => p.name).sort(),
      [...(base + path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort(),
    );
    assert.ok(
      params.every(
        (p) =>
          p.required === true &&
          (p.name === 'ordinal'
            ? p.schema.type === 'integer'
            : p.name === 'groupId'
              ? p.schema.pattern === '^[a-f0-9]{64}$'
              : p.schema.format === 'uuid'),
      ),
    );
    if (method === 'post')
      for (const name of [
        'Origin',
        'X-CSRF-Token',
        'Idempotency-Key',
        'If-Match',
      ])
        assert.ok(
          op.parameters.some(
            (p) => p.in === 'header' && p.name === name && p.required,
          ),
        );
    for (const status of ['200', '400', '401', '403', '404', '409', '503'])
      assert.ok(op.responses[status]);
  }
  const s = doc.components.schemas;
  exact(s.SpecPdfPhysicalOrigin, [
    'page',
    'rowStart',
    'rowEnd',
    'streamOrdinal',
    'objectId',
    'rawOffset',
    'rawSize',
    'rawSha256',
    'decodedSize',
    'decodedSha256',
  ]);
  exact(s.SpecPdfHandoffSource, [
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
  exact(s.SpecPdfHandoffLine, [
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
  exact(s.SpecPdfTechnicalHandoff, [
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
  const r = s.SpecPdfTechnicalHandoff.properties,
    source = s.SpecPdfHandoffSource.properties,
    line = s.SpecPdfHandoffLine.properties;
  assert.deepEqual(r.schema.enum, ['R1-013-pdf-technical-handoff-isolated-v1']);
  assert.deepEqual(r.scope.enum, ['SINGLE_EXTRACTION_RUN']);
  assert.deepEqual(r.wholeInquiryCoverage.enum, ['NOT_ESTABLISHED']);
  assert.deepEqual(r.eligibleForQuote.enum, [false]);
  assert.deepEqual(source.format.enum, ['PDF']);
  assert.deepEqual(source.profile.enum, ['PDF-TEXT-1']);
  assert.deepEqual(source.candidateCount.enum, [4]);
  assert.deepEqual(source.sizeBytes.enum, [967]);
  for (const key of ['scanReceiptSha256', 'manifestSha256', 'rowOriginDigest'])
    assert.equal(source[key].pattern, '^[a-f0-9]{64}$');
  assert.deepEqual(line.ordinal.enum, [2, 4]);
  assert.deepEqual(line.originGroupId.enum, [null]);
  assert.equal(r.lines.minItems, 2);
  assert.equal(r.lines.maxItems, 2);
  assert.deepEqual(s.SpecPdfMatchRow.properties.candidate, {
    $ref: '#/components/schemas/SpecPdfCandidate',
  });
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
    'scripts/export-pdf-technical-openapi.ts',
  ]);
  const expected = json(contract),
    actual = json(generated);
  assertPdfTechnicalContract(expected);
  assertPdfTechnicalContract(actual);
  assert.deepEqual(actual, expected, 'Runtime PDF technical contract drift');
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
    'PASS isolated PDF technical API: previous exact 5, new guarded 20, physical provenance and single-run technical receipt only.',
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(
      e instanceof Error ? e.message : 'PDF technical check refused',
    );
    process.exitCode = 1;
  });
