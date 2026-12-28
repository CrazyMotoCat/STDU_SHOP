import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, expectTypeOf, it } from 'vitest';
import type { operations, paths } from './inquiry-schema';
import { createPublicInquiryApi } from './request-quote-api';

it('keeps the RFQ client on the frozen public operations and L0 download denial', () => {
  type PublicPaths = Extract<keyof paths, `/v1/public/${string}`>;
  expectTypeOf<PublicPaths>().toEqualTypeOf<
    | '/v1/public/inquiries'
    | '/v1/public/inquiry-attachments/upload-intents'
    | '/v1/public/inquiry-attachments/upload-intents/{intentId}/content'
    | '/v1/public/inquiry-attachments/upload-intents/{intentId}'
  >();
  expectTypeOf<
    keyof operations['downloadStaffInquiryDocument']['responses']
  >().toEqualTypeOf<401 | 403 | 404>();
  expectTypeOf<
    paths['/v1/public/inquiries']['post']['responses'][201]
  >().toEqualTypeOf<operations['createPublicInquiry']['responses'][201]>();
  expectTypeOf<
    paths['/v1/public/inquiry-attachments/upload-intents']['post']['responses'][201]
  >().toEqualTypeOf<
    operations['createInquiryUploadIntent']['responses'][201]
  >();
  expectTypeOf<
    paths['/v1/public/inquiry-attachments/upload-intents/{intentId}/content']['put']['responses'][201]
  >().toEqualTypeOf<
    operations['uploadInquirySourceDocument']['responses'][201]
  >();
  expectTypeOf<
    paths['/v1/public/inquiry-attachments/upload-intents/{intentId}']['delete']['responses'][204]
  >().toEqualTypeOf<
    operations['cancelInquiryUploadIntent']['responses'][204]
  >();
  expect(Object.keys(createPublicInquiryApi()).sort()).toEqual([
    'cancelUploadIntent',
    'createInquiry',
    'createUploadIntent',
    'uploadFile',
  ]);
});

it('checks the tracked shared inquiry declaration against frozen OpenAPI', () => {
  const root = fileURLToPath(new URL('../../../../../', import.meta.url));
  const require = createRequire(import.meta.url);
  const cli = resolve(
    dirname(require.resolve('openapi-typescript/package.json')),
    'bin/cli.js',
  );
  // Check the tracked canonical output directly. Never generate a fresh copy
  // and then check that same copy, which cannot detect declaration drift.
  execFileSync(
    process.execPath,
    [
      cli,
      resolve(root, 'docs/contracts/R1-010-inquiries.openapi.json'),
      '--output',
      resolve(root, 'packages/staff-client/src/inquiry-schema.d.ts'),
      '--check',
    ],
    { cwd: root, timeout: 10_000, stdio: 'pipe' },
  );
});
