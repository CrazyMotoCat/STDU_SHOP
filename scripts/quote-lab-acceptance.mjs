import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '--test',
    'apps/api/test/quote-lab-runtime.ts',
    'apps/api/test/quote-lab-notification-runtime.ts',
    'apps/api/test/quote-lab-recovery-runtime.ts',
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.check.json' },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
