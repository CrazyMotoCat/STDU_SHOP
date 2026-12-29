import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
// Metadata-only; never initialize scanner, database or private parser hooks.
process.env.APP_ENV = 'development';
process.env.NODE_ENV = 'test';
process.env.M46_ISOLATED_SCAN = 'v1';
process.env.M46_PDF_POSITIVE = 'sealed-synthetic-v1';
process.env.M46_PDF_EXTRACTION = 'sealed-synthetic-v1';
process.env.M46_PDF_TECHNICAL = 'sealed-synthetic-v1';
for (const key of [
  'M46_PDF_POSITIVE_CONTRACT_TEST',
  'M46_PDF_DB_DRY',
  'M46_PDF_DB_CONTRACT_TEST',
  'M46_HANDOFF_ISOLATED',
  'M46_FINAL_ISOLATED',
])
  delete process.env[key];
const { createPdfTechnicalRuntimeOpenApi } =
  await import('../src/openapi/export.js');
const document = await createPdfTechnicalRuntimeOpenApi();
const output = resolve(
  process.cwd(),
  '../../.local/contracts/generated-pdf-technical.openapi.json',
);
await mkdir(resolve(output, '..'), { recursive: true });
await writeFile(output, JSON.stringify(document, null, 2) + '\n');
console.log('Generated isolated PDF technical OpenAPI');
