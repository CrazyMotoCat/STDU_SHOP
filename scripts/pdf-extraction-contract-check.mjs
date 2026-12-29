import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalEnv, root, run } from './lib.mjs';
const contract =
  'docs/contracts/R1-011-pdf-extraction-isolated-v1.openapi.json';
const generated = '.local/contracts/generated-pdf-extraction.openapi.json';
const client = 'packages/staff-client/src/pdf-specification-schema.d.ts';
const base = '/v1/staff/specifications/inquiries/{inquiryId}';
const routes = [
  [
    'post',
    '/documents/{documentId}/pdf-extractions',
    'startPdfSpecificationExtraction',
    'specifications.process',
  ],
  [
    'get',
    '/pdf-extractions',
    'listPdfSpecificationExtractions',
    'specifications.read',
  ],
  [
    'get',
    '/pdf-extractions/{runId}',
    'getPdfSpecificationExtraction',
    'specifications.read',
  ],
  [
    'get',
    '/pdf-extractions/{runId}/candidates',
    'listPdfSpecificationCandidates',
    'specifications.read',
  ],
  [
    'post',
    '/pdf-extractions/{runId}/cancel',
    'cancelPdfSpecificationExtraction',
    'specifications.process',
  ],
];
const exact = (schema, keys) => {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), [...keys].sort());
  assert.deepEqual([...schema.required].sort(), [...keys].sort());
};
export function assertPdfExtractionContract(doc) {
  assert.equal(doc.info.version, '1.0.0');
  assert.deepEqual(
    Object.entries(doc.paths)
      .flatMap(([path, ops]) =>
        Object.keys(ops).map((method) => method + ' ' + path),
      )
      .sort(),
    routes.map(([method, path]) => method + ' ' + base + path).sort(),
  );
  for (const [method, path, id, permission] of routes) {
    const op = doc.paths[base + path][method];
    assert.equal(op.operationId, id);
    assert.equal(op['x-permission'], permission);
    assert.equal(op['x-csrf'], method === 'post' ? 'STAFF_BOUND' : 'NONE');
    assert.match(op['x-audit'], /^specification\.extraction\./);
    assert.deepEqual(op.security, [{ staffCookie: [] }]);
    const params = op.parameters.filter((p) => p.in === 'path');
    assert.deepEqual(
      params.map((p) => p.name).sort(),
      [...(base + path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort(),
    );
    assert.ok(
      params.every((p) => p.required === true && p.schema.format === 'uuid'),
    );
    if (method === 'post') {
      for (const name of ['Origin', 'X-CSRF-Token', 'Idempotency-Key'])
        assert.ok(
          op.parameters.some(
            (p) => p.in === 'header' && p.name === name && p.required,
          ),
        );
      assert.equal(
        op.parameters.some((p) => p.name === 'If-Match' && p.required),
        id === 'startPdfSpecificationExtraction',
      );
      assert.equal(
        op.parameters.some((p) => p.in === 'query'),
        false,
      );
    }
    if (id.startsWith('list'))
      assert.deepEqual(
        op.parameters
          .filter((p) => p.in === 'query')
          .map((p) => p.name)
          .sort(),
        ['after', 'limit'],
      );
    for (const status of ['200', '400', '401', '403', '404', '409', '503'])
      assert.ok(op.responses[status]);
  }
  const s = doc.components.schemas;
  assert.deepEqual(
    Object.keys(s).sort(),
    [
      'SpecPdfCoordinate',
      'SpecPdfCell',
      'SpecPdfCandidate',
      'SpecPdfExtractionHeader',
      'SpecPdfRun',
      'SpecError',
    ].sort(),
  );
  exact(s.SpecPdfRun, [
    'runId',
    'documentId',
    'profile',
    'scanReceiptSha256',
    'manifestSha256',
    'state',
    'candidateCount',
    'createdAt',
    'result',
  ]);
  const r = s.SpecPdfRun.properties;
  assert.deepEqual(r.profile.enum, ['PDF-TEXT-1']);
  assert.equal(r.scanReceiptSha256.pattern, '^[a-f0-9]{64}$');
  assert.equal(r.manifestSha256.pattern, '^[a-f0-9]{64}$');
  assert.equal(r.candidateCount.maximum, 64);
  assert.deepEqual(r.result.oneOf, [
    { $ref: '#/components/schemas/SpecPdfExtractionHeader' },
    { type: 'string', nullable: true, enum: [null] },
  ]);
  exact(s.SpecPdfExtractionHeader, [
    'contract_version',
    'parser_version',
    'original',
    'status',
    'warnings',
    'csv_encoding',
    'csv_delimiter',
    'decimal_separator',
    'sheet_names',
    'page_count',
  ]);
  const h = s.SpecPdfExtractionHeader.properties;
  assert.deepEqual(h.original.properties.format.enum, ['PDF']);
  assert.deepEqual(h.original.properties.size_bytes.enum, [967, 8351]);
  assert.deepEqual(h.page_count.enum, [2, 16]);
  assert.deepEqual(h.status.enum, ['CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW']);
  assert.deepEqual(h.csv_encoding.enum, [null]);
  assert.deepEqual(h.csv_delimiter.enum, [null]);
  assert.deepEqual(h.decimal_separator.enum, ['.']);
  assert.deepEqual(h.warnings.items.enum, ['PDF_OVERLAPPING_STREAMS']);
  assert.equal(h.sheet_names.maxItems, 0);
  exact(s.SpecPdfCandidate, [
    'ordinal',
    'coordinate',
    'row_kind',
    'hierarchy',
    'original_text',
    'original_cells',
    'parsed_fields',
    'mapping_confidence',
    'warnings',
  ]);
  assert.equal(s.SpecPdfCandidate.properties.ordinal.maximum, 64);
  assert.equal(s.SpecPdfCoordinate.properties.page.maximum, 16);
  assert.equal(s.SpecPdfCoordinate.properties.row_start.maximum, 4);
  assert.equal(s.SpecPdfCandidate.properties.original_cells.maxItems, 3);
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
    'scripts/export-pdf-extraction-openapi.ts',
  ]);
  const expected = JSON.parse(readFileSync(resolve(root, contract), 'utf8'));
  const actual = JSON.parse(readFileSync(resolve(root, generated), 'utf8'));
  assertPdfExtractionContract(expected);
  assertPdfExtractionContract(actual);
  assert.deepEqual(actual, expected, 'Runtime PDF extraction contract drift');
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
    'PASS isolated PDF extraction API: exact 5 guarded operations, strict PDF schemas and reproducible client.',
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(
      e instanceof Error ? e.message : 'PDF extraction contract check failed',
    );
    process.exitCode = 1;
  });
