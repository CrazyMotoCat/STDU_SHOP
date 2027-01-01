import { register } from 'tsx/esm/api';
import { fileURLToPath } from 'node:url';

// Use the scoped ESM loader rather than the tsx CLI's IPC socket. The production
// TypeScript build excludes the lab, so its legacy decorator config is explicit.
register({
  tsconfig: fileURLToPath(
    new URL('../apps/api/tsconfig.check.json', import.meta.url),
  ),
});
await import('../apps/api/src/quote-lab/cli.ts');
