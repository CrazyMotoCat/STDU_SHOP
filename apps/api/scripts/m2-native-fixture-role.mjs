// The Python acceptance harness has just created this private PGDATA and PID.
// No other database, mode, or arbitrary data directory can use this entrypoint.
import { basename, dirname } from 'node:path';
import { check } from './postgres-control.mjs';
import { prepareNativeFixtureRole } from './fixture-role.mjs';
try {
  const data = process.argv[2],
    uri = process.env.MIGRATION_DATABASE_URL;
  check(
    process.argv.length === 3 &&
      basename(data) === 'data' &&
      /^stdu-m2-catalog-owned-[a-zA-Z0-9_-]+$/.test(basename(dirname(data))) &&
      new URL(uri).pathname === '/stdu_r1_006b_test',
  );
  await prepareNativeFixtureRole(data, uri, process.env.STDU_RUNTIME_PASSWORD);
} catch {
  console.error('Owned native M2 fixture role preparation refused.');
  process.exitCode = 1;
}
