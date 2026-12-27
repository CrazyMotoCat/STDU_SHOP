import { Pool } from 'pg';
import { createCat03PrivateBroker } from '../src/catalog-document-worker/broker.js';
import { CatalogDocumentStorage } from '../src/catalog-document/storage.js';

// Standalone operator process; never app startup. The deployment must keep
// its loopback listener off every public reverse proxy and network ingress.
async function main() {
  if (process.env.CAT03_PRIVATE_BROKER_ENABLED !== '1')
    throw new Error('CAT03_BROKER_DISABLED');
  const config = (name: string, role: string) => {
    const u = new URL(process.env[name] ?? '');
    if (
      !['postgresql:', 'postgres:'].includes(u.protocol) ||
      decodeURIComponent(u.username) !== role ||
      !u.password ||
      !u.hostname ||
      !u.pathname.slice(1) ||
      u.hash
    )
      throw new Error('CAT03_BROKER_CONFIG');
    return u;
  };
  const scanner = config(
    'CAT03_SCANNER_DATABASE_URL',
    'stdu_catalog_document_scanner',
  );
  const runtime = config('STAFF_DATABASE_URL', 'stdu_runtime');
  if (
    scanner.hostname !== runtime.hostname ||
    scanner.port !== runtime.port ||
    scanner.pathname !== runtime.pathname
  )
    throw new Error('CAT03_BROKER_CONFIG');
  const secret = process.env.CAT03_WORKER_TOKEN ?? '';
  const port = Number(process.env.CAT03_PRIVATE_BROKER_PORT);
  if (
    !/^[a-f0-9]{64}$/.test(secret) ||
    !Number.isSafeInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === 3001 ||
    !process.env.FILE_STORAGE_ROOT
  )
    throw new Error('CAT03_BROKER_CONFIG');
  const scanPool = new Pool({
    connectionString: scanner.href,
    max: 1,
    connectionTimeoutMillis: 3000,
  });
  const apiPool = new Pool({
    connectionString: runtime.href,
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const verify = async (pool: Pool, role: string) => {
    const q = await pool.query<{
      role: string;
      db: string;
      restricted: boolean;
    }>(
      `SELECT current_user::text AS role,current_database()::text AS db,EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls AND current_user=session_user AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid OR roleid=pg_roles.oid)) AS restricted`,
    );
    if (
      q.rows[0]?.role !== role ||
      q.rows[0]?.db !== decodeURIComponent(scanner.pathname.slice(1)) ||
      !q.rows[0]?.restricted
    )
      throw new Error('CAT03_BROKER_IDENTITY');
  };
  try {
    await verify(scanPool, 'stdu_catalog_document_scanner');
    await verify(apiPool, 'stdu_runtime');
    const server = createCat03PrivateBroker(
      scanPool,
      apiPool,
      new CatalogDocumentStorage(),
      Buffer.from(secret, 'hex'),
    );
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
    console.log('CAT03 private broker ready on configured loopback');
    const stop = () => {
      server.close(
        () => void Promise.allSettled([scanPool.end(), apiPool.end()]),
      );
      server.closeAllConnections();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    await Promise.allSettled([scanPool.end(), apiPool.end()]);
    throw error;
  }
}
main().catch(() => {
  console.error('CAT03 private broker initialization failed');
  process.exitCode = 1;
});
