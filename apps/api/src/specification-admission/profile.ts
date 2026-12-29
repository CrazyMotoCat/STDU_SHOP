/** Installation guard, not an authorization decision. No production profile. */
export const M46_DB = 'stdu_m46_isolated';
export const PROCESS_POLICY = 'spec-processing-v1';
export const MAX_SOURCE_BYTES = 262_144;
export function isolatedM46(env = process.env) {
  return (
    env.APP_ENV === 'development' &&
    env.NODE_ENV === 'test' &&
    env.M46_ISOLATED_SCAN === 'v1'
  );
}
/** Separate optional 07 installation; 06 PDF dry/API does not mount handoff. */
export function isolatedTechnicalHandoff(env = process.env) {
  return (
    isolatedM46(env) &&
    env.M46_HANDOFF_ISOLATED === 'v1' &&
    env.M46_PDF_DB_DRY === undefined &&
    env.M46_PDF_DB_CONTRACT_TEST === undefined
  );
}
export function localM46Database(raw: string | undefined, principal: string) {
  let url: URL;
  try {
    url = new URL(raw ?? '');
  } catch {
    throw new Error('M46_ISOLATED_DATABASE_REQUIRED');
  }
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['127.0.0.1', 'm46-postgres'].includes(url.hostname) ||
    url.pathname !== '/' + M46_DB ||
    url.username !== principal ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error('M46_ISOLATED_DATABASE_REQUIRED');
  return url;
}
