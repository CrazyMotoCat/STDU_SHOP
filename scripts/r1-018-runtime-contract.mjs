// Static inspection of mounted Nest route metadata and executable contracts. Does not connect to a DB.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const r = spawnSync(
  process.execPath,
  ['--import', 'tsx', 'src/content/verify.ts', ...process.argv.slice(2)],
  {
    cwd: fileURLToPath(new URL('../apps/api/', import.meta.url)),
    stdio: 'inherit',
  },
);
if (r.error) throw r.error;
process.exitCode = r.status ?? 1;
