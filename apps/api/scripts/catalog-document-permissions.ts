import { runCatalogDocumentPermissionCli } from '../src/cli/catalog-document-permissions.js';
try {
  await runCatalogDocumentPermissionCli(process.argv.slice(2));
} catch (error) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : 'INTERNAL_ERROR';
  console.error(`CAT-03 permission initialization failed: ${code}`);
  process.exitCode = 1;
}
