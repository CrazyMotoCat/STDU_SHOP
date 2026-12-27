import { resolve } from 'node:path';
import { root, run } from './lib.mjs';
// Deliberate offline invocation only. Never load .env.local or echo raw proof.
await run(
  process.execPath,
  [
    '--import',
    'tsx',
    'scripts/catalog-document-permissions.ts',
    ...process.argv.slice(2),
  ],
  { cwd: resolve(root, 'apps/api') },
);
