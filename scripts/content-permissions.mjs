import { resolve } from 'node:path';
import { root, run } from './lib.mjs';

// Explicit operator environment only: do not discover or load a working
// .env.local automatically. The CLI must verify the exact target identity.
// Direct supported tsx import avoids the CLI's unnecessary IPC listener.
await run(
  process.execPath,
  [
    '--import',
    'tsx',
    'scripts/content-permissions.ts',
    ...process.argv.slice(2),
  ],
  { cwd: resolve(root, 'apps/api') },
);
