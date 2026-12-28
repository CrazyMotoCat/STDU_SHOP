import { runContentPermissionCli } from '../src/cli/content-permissions.js';

try {
  await runContentPermissionCli(process.argv.slice(2));
} catch (error) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : 'INTERNAL_ERROR';
  console.error(`Content permission initialization failed: ${code}`);
  process.exitCode = 1;
}
