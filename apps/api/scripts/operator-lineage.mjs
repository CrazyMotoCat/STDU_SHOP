import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { check } from './postgres-control.mjs';

const migrations = new URL('../prisma/migrations/', import.meta.url);

async function inventory() {
  const entries = (await readdir(migrations, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory(),
  );
  const names = entries.map(({ name }) => name).sort();
  check(
    names.length > 0 &&
      names.every((name) => /^[0-9]{14}_[a-z0-9_]+$/.test(name)),
  );
  return Promise.all(
    names.map(async (name) => {
      const bytes = await readFile(
        new URL(name + '/migration.sql', migrations),
        'utf8',
      );
      // Match Prisma's supported LF/CRLF representations without accepting edited SQL.
      return {
        name,
        sums: [
          bytes,
          bytes.replace(/\r\n/g, '\n'),
          bytes.replace(/\r?\n/g, '\r\n'),
        ].map((sql) => createHash('sha256').update(sql).digest('hex')),
      };
    }),
  );
}

export async function verifyLineage(client, mode) {
  const {
    rows: [state],
  } = await client.query(`SELECT
    (SELECT pg_catalog.json_build_object('kind', c.relkind, 'owner', pg_catalog.pg_get_userbyid(c.relowner))
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE c.relname='_prisma_migrations' AND n.nspname='public') AS ledger,
    NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('information_schema','public') AND nspname !~ '^pg_') AS known_schemas,
    NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend WHERE refclassid='pg_catalog.pg_namespace'::pg_catalog.regclass
      AND refobjid='public'::pg_catalog.regnamespace) AS empty,
    NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres',pg_catalog.current_database())) AS dedicated,
    current_user AS owner`);
  check(state.dedicated && state.known_schemas);
  if (!state.ledger) {
    check(state.empty);
    return 0;
  }
  check(
    mode !== 'role' &&
      state.ledger.kind === 'r' &&
      state.ledger.owner === state.owner,
  );
  const known = await inventory();
  const { rows } = await client.query(
    `SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS done
    FROM public._prisma_migrations ORDER BY migration_name COLLATE "C" LIMIT $1`,
    [known.length + 1],
  );
  check(
    rows.length > 0 &&
      rows.length <= known.length &&
      rows.every(
        (r, i) =>
          r.done &&
          r.migration_name === known[i].name &&
          known[i].sums.includes(r.checksum),
      ),
  );
  return rows.length;
}
