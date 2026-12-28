// PROPOSED reference-denial model for synthetic acceptance fixtures only.
// This is not a runtime authorization function, scanner adapter, or byte reader.
const PURPOSE = 'EXTRACT_SPECIFICATION';
const MAX_BYTES = 50 * 1024 * 1024;
const MIME_TYPES = new Set([
  'text/csv',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const matches = (value, pattern) =>
  typeof value === 'string' && pattern.test(value);
const nonempty = (value) => typeof value === 'string' && value.trim() !== '';
const time = (value) => Number.isSafeInteger(value) && value >= 0;

function validOriginal(value) {
  return (
    value != null &&
    matches(value.inquiryId, UUID) &&
    matches(value.documentId, UUID) &&
    matches(value.storageKey, DIGEST) &&
    matches(value.sha256, DIGEST) &&
    Number.isSafeInteger(value.sizeBytes) &&
    value.sizeBytes > 0 &&
    value.sizeBytes <= MAX_BYTES &&
    MIME_TYPES.has(value.detectedMimeType)
  );
}

function exactOriginal(a, b) {
  return (
    validOriginal(a) &&
    validOriginal(b) &&
    a.inquiryId === b.inquiryId &&
    a.documentId === b.documentId &&
    a.storageKey === b.storageKey &&
    a.sha256 === b.sha256 &&
    a.sizeBytes === b.sizeBytes &&
    a.detectedMimeType === b.detectedMimeType
  );
}

const deny = (reason) => Object.freeze({ decision: 'DENY', reason });

// Inputs describe hypothetical trusted facts for tests, not data accepted from
// a client or claims that a scanner/acting principal/policy has been verified.
// All exits deny. Passing this draft's diagnostic checks cannot authorize any
// opening of bytes. There is intentionally no storage hook or activation flag.
export function evaluateProposedExtractionDenial(fixture) {
  const { requested, current, scan, authorization, policy, nowMs } =
    fixture ?? {};
  if (!time(nowMs) || !matches(requested?.actorId, UUID))
    return deny('INVALID_CONTEXT');
  if (!exactOriginal(requested.original, current?.original))
    return deny('EXACT_ORIGINAL_MISMATCH');
  if (current.safetyState !== 'CLEAN') return deny('SOURCE_NOT_CLEAN');

  if (
    scan?.provenance !== 'CONFIGURED_REAL_SCANNER' ||
    scan.operational !== true ||
    scan.verifiedCurrentEvidence !== true ||
    scan.verdict !== 'CLEAN'
  )
    return deny('SCANNER_EVIDENCE_INSUFFICIENT');
  if (!exactOriginal(current.original, scan.original))
    return deny('SCAN_ORIGINAL_MISMATCH');

  if (
    policy?.approvalState !== 'APPROVED' ||
    policy.independentApprovalVerified !== true ||
    policy.current !== true ||
    !nonempty(policy.approvalRef) ||
    !nonempty(policy.version) ||
    policy.purpose !== PURPOSE
  )
    return deny('PROCESSING_POLICY_UNAPPROVED');

  if (
    authorization?.scopeVerified !== true ||
    authorization.current !== true ||
    authorization.revoked !== false ||
    !time(authorization.verifiedAtMs) ||
    !time(authorization.expiresAtMs) ||
    authorization.verifiedAtMs > nowMs ||
    nowMs >= authorization.expiresAtMs ||
    authorization.actorId !== requested.actorId ||
    authorization.purpose !== PURPOSE ||
    authorization.policyVersion !== policy.version ||
    authorization.approvalRef !== policy.approvalRef ||
    !exactOriginal(current.original, authorization.original)
  )
    return deny('PROCESSING_AUTHORIZATION_INSUFFICIENT');

  // Even the complete hypothetical fixture cannot open an original. Draft 1
  // neither establishes trusted evidence nor activates processing eligibility.
  return deny('PROCESSING_PATH_NOT_ACTIVATED');
}
