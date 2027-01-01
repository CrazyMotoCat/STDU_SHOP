// Explicit, narrowly scoped operator tool paths; no ambient service/provider,
// proxy, PostgreSQL, Redis, Node/Python flags, or unknown prefixed variables.
const OS = ['PATH', 'HOME', 'LD_LIBRARY_PATH', 'TMPDIR'];
const BROWSER = ['PLAYWRIGHT_BROWSERS_PATH'];
const TOOLS = ['PRISMA_SCHEMA_ENGINE_BINARY', 'NODE_EXTRA_CA_CERTS'];
const LAB = [
  'M2_FINAL_CHROMIUM',
  'M2_FINAL_PG_BIN',
  'M2_FINAL_REDIS_SERVER',
  'M2_FINAL_AV_LAYERS',
  'M2_FINAL_AV_DB',
  'M2_FINAL_PYTHON_ROOT',
  'M2_FINAL_PYTHON_WHEELS',
];
const select = (source, keys) =>
  Object.fromEntries(
    keys
      .filter((k) => typeof source[k] === 'string')
      .map((k) => [k, source[k]]),
  );
export const labInputs = (source = process.env) =>
  select(source, [...OS, ...BROWSER, ...TOOLS, ...LAB]);
export const browserInputs = (source = process.env) => ({
  ...select(source, OS),
  TZ: 'UTC',
  LANG: 'C.UTF-8',
});

// The pinned Prisma CLI can detach its optional telemetry/update checkpoint
// child. Disable that child only in the isolated lab's migration environment;
// the process supervisor still rejects any remaining unowned completion.
export const labMigrationInputs = (base, ownerUrl, runtimePassword) => ({
  ...select(base, [
    ...OS,
    ...TOOLS,
    'LANG',
    'TZ',
    'NEXT_TELEMETRY_DISABLED',
    'XDG_CONFIG_HOME',
  ]),
  MIGRATION_DATABASE_URL: ownerUrl,
  STDU_RUNTIME_PASSWORD: runtimePassword,
  CHECKPOINT_DISABLE: '1',
});

// The test proxy may fail a specific public read. It must not be a forward
// proxy: accept an origin-form path only, parse once and fix the actual target.
const API = 'http://127.0.0.1:3001';
export function catalogReadTarget(method, raw) {
  if (
    method !== 'GET' ||
    typeof raw !== 'string' ||
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    /[\\#\s]/u.test(raw) ||
    [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return null;
  const u = new URL(raw, API);
  if (
    u.origin !== API ||
    !['/v1/public/', '/v2/public/', '/health/'].some((prefix) =>
      u.pathname.startsWith(prefix),
    )
  )
    return null;
  return {
    url: u,
    hostname: '127.0.0.1',
    port: 3001,
    path: u.pathname + u.search,
  };
}
