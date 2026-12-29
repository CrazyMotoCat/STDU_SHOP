import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
// Static module metadata/permission registry must see the explicit test flags
// before Nest import. The exporter never connects to a DB or processes bytes.
process.env.APP_ENV = 'development';
process.env.NODE_ENV = 'test';
process.env.M46_ISOLATED_SCAN = 'v1';
process.env.M46_HANDOFF_ISOLATED = 'v1';
const { createSpecificationRuntimeOpenApi } =
  await import('../src/openapi/export.js');
const document = await createSpecificationRuntimeOpenApi();
const output = resolve(
  process.cwd(),
  '../../.local/contracts/generated-specification.openapi.json',
);
await mkdir(resolve(output, '..'), { recursive: true });
await writeFile(output, JSON.stringify(document, null, 2) + '\n');
console.log('Generated isolated specification OpenAPI');
