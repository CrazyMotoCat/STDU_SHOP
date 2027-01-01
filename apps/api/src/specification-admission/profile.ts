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

/** Separate 09 positive PDF extraction. Installation guard only, never byte or
 * processing authority. The database independently verifies every fence. */
export function isolatedPdfExtraction(env = process.env) {
  return (
    isolatedM46(env) &&
    env.M46_PDF_POSITIVE === 'sealed-synthetic-v1' &&
    env.M46_PDF_EXTRACTION === 'sealed-synthetic-v1' &&
    env.M46_PDF_POSITIVE_CONTRACT_TEST === undefined &&
    env.M46_PDF_DB_DRY === undefined &&
    env.M46_PDF_DB_CONTRACT_TEST === undefined &&
    env.M46_HANDOFF_ISOLATED === undefined &&
    env.M46_FINAL_ISOLATED === undefined &&
    [undefined, 'false'].includes(env.SEC_API_02_SYNTHETIC_SCAN_ENABLED) &&
    !Object.keys(env).some(
      (key) => /^PG[A-Z0-9_]+$/.test(key) && env[key] !== undefined,
    )
  );
}

/** Dedicated 10 retained technical surface. No new processing authority. */
export function isolatedPdfTechnical(env = process.env) {
  return (
    isolatedPdfExtraction(env) &&
    env.M46_PDF_TECHNICAL === 'sealed-synthetic-v1' &&
    env.M46_PDF_TECHNICAL_WORKFLOW_CONTROL === undefined &&
    env.M46_PDF_TECHNICAL_PROOF_OWNER_URL === undefined
  );
}
