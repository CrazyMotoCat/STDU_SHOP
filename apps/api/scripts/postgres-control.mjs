import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const id = /^[a-f0-9]{64}$/;
export function check(value) {
  if (!value)
    throw new Error(
      'Local database target unverified. No operation authorized.',
    );
}

const identifier = /^[a-z_][a-z0-9_]{0,62}$/;
export function validIdentityInput(database, user) {
  check(
    typeof database === 'string' &&
      typeof user === 'string' &&
      identifier.test(database) &&
      identifier.test(user),
  );
  check(!['template0', 'template1'].includes(database));
}

// Fully qualified even before validating the login's configured search_path.
export const identitySQL = `SELECT pg_catalog.json_build_object(
  'systemId', (SELECT system_identifier::pg_catalog.text FROM pg_catalog.pg_control_system()),
  'database', d.datname, 'databaseOid', d.oid::pg_catalog.text,
  'owner', pg_catalog.pg_get_userbyid(d.datdba),
  'user', current_user, 'sessionUser', session_user,
  'publicOid', n.oid::pg_catalog.text, 'publicOwner', pg_catalog.pg_get_userbyid(n.nspowner),
  'schemas', pg_catalog.current_schemas(false),
  'started', pg_catalog.date_part('epoch', pg_catalog.pg_postmaster_start_time())::pg_catalog.text,
  'primary', NOT pg_catalog.pg_is_in_recovery(),
  'major', pg_catalog.current_setting('server_version_num')::pg_catalog.int4 / 10000
) AS identity FROM pg_catalog.pg_database d CROSS JOIN pg_catalog.pg_namespace n
WHERE d.datname = pg_catalog.current_database() AND n.nspname = 'public'`;

export function validateIdentity(facts, database, user) {
  validIdentityInput(database, user);
  check(
    facts &&
      /^[1-9][0-9]{9,24}$/.test(facts.systemId) &&
      /^[1-9][0-9]*$/.test(facts.databaseOid) &&
      /^[1-9][0-9]*$/.test(facts.publicOid) &&
      facts.database === database &&
      facts.user === user &&
      facts.sessionUser === user &&
      facts.owner === user &&
      facts.publicOwner === 'pg_database_owner' &&
      facts.primary === true &&
      facts.major === 18 &&
      JSON.stringify(facts.schemas) === '["public"]' &&
      /^[1-9][0-9]*(?:\.[0-9]+)?$/.test(facts.started),
  );
  return facts;
}

const stableKeys = [
  'systemId',
  'databaseOid',
  'database',
  'owner',
  'user',
  'publicOid',
  'publicOwner',
];
export const stableIdentity = (facts) =>
  Object.fromEntries(stableKeys.map((key) => [key, facts[key]]));
export function sameIdentity(expected, actual, sameBoot = false) {
  check(
    stableKeys.every((key) => expected?.[key] === actual[key]) &&
      (!sameBoot || expected.started === actual.started),
  );
}

// Explicit Docker endpoint. Never pass application secrets, PG* options or a
// higher priority DOCKER_CONTEXT/DOCKER_HOST/TLS override to the child CLI.
export function localCommandEnvironment() {
  const keep = new Set([
    'path',
    'home',
    'userprofile',
    'systemroot',
    'temp',
    'tmp',
    'tmpdir',
    'localappdata',
    'appdata',
    'lang',
    'lc_all',
  ]);
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) => keep.has(k.toLowerCase())),
  );
}

export async function assertLocalDaemon(target) {
  check(
    /^(unix|npipe):\/\//.test(target.endpoint) &&
      typeof target.daemon === 'string' &&
      target.daemon.length > 0,
  );
  const identity = await exec(
    'docker',
    ['--host', target.endpoint, 'info', '--format', '{{.ID}}'],
    {
      timeout: 8000,
      maxBuffer: 2048,
      windowsHide: true,
      env: localCommandEnvironment(),
    },
  );
  check(identity.stdout.trim() === target.daemon);
}

// Only the already verified local daemon, immutable full container ID and the
// image's explicit Unix socket. No DSN, local PG* overrides or passwords in argv.
export async function inspectPostgresOrigin({
  target,
  containerId,
  database,
  user,
}) {
  validIdentityInput(database, user);
  check(id.test(containerId) && /^(unix|npipe):\/\//.test(target.endpoint));
  const result = await exec(
    'docker',
    [
      '--host',
      target.endpoint,
      'exec',
      containerId,
      'env',
      'PGOPTIONS=-c default_transaction_read_only=on',
      'psql',
      '-XAtw',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      '/var/run/postgresql',
      '-p',
      '5432',
      '-U',
      user,
      '-d',
      database,
      '-c',
      identitySQL,
    ],
    {
      timeout: 10000,
      maxBuffer: 32768,
      windowsHide: true,
      env: localCommandEnvironment(),
    },
  ).catch(() => {
    throw new Error('Local PostgreSQL origin could not be verified.');
  });
  return validateIdentity(JSON.parse(result.stdout), database, user);
}
