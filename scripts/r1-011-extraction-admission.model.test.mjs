import { describe, expect, it, vi } from 'vitest';
import { evaluateProposedExtractionDenial } from '../docs/contracts/proposals/R1-011-extraction-admission-draft.1.mjs';

const now = 1_000;
const otherId = '00000000-0000-4000-8000-000000000009';

// No real file, scanner, approval, user, or private storage exists here. These
// are hypothetical snapshots to isolate each prerequisite from all the others.
function hypotheticalCompleteFixture() {
  const original = {
    inquiryId: '00000000-0000-4000-8000-000000000001',
    documentId: '00000000-0000-4000-8000-000000000002',
    storageKey: 'a'.repeat(64),
    sha256: 'b'.repeat(64),
    sizeBytes: 16,
    detectedMimeType: 'text/csv',
  };
  const actorId = '00000000-0000-4000-8000-000000000003';
  const policy = {
    approvalState: 'APPROVED',
    independentApprovalVerified: true,
    current: true,
    approvalRef: 'hypothetical-approval-not-real',
    version: 'hypothetical-version-not-active',
    purpose: 'EXTRACT_SPECIFICATION',
  };
  return {
    nowMs: now,
    requested: { actorId, original: { ...original } },
    current: { original: { ...original }, safetyState: 'CLEAN' },
    scan: {
      provenance: 'CONFIGURED_REAL_SCANNER',
      operational: true,
      verifiedCurrentEvidence: true,
      verdict: 'CLEAN',
      original: { ...original },
    },
    policy,
    authorization: {
      current: true,
      scopeVerified: true,
      revoked: false,
      verifiedAtMs: now - 1,
      expiresAtMs: now + 1,
      actorId,
      original: { ...original },
      purpose: policy.purpose,
      policyVersion: policy.version,
      approvalRef: policy.approvalRef,
    },
  };
}

function expectDenial(fixture, reason) {
  // There is no storage API on the proposed model. Even accidental discovery
  // of a byte-reader property would fail this guard; no file/stream is opened.
  const openOriginal = vi.fn(() => {
    throw new Error('The model must never access original bytes');
  });
  const byteReaderProbe = vi.fn(() => openOriginal);
  Object.defineProperty(fixture, 'openOriginal', { get: byteReaderProbe });
  expect(evaluateProposedExtractionDenial(fixture)).toEqual({
    decision: 'DENY',
    reason,
  });
  expect(byteReaderProbe).not.toHaveBeenCalled();
  expect(openOriginal).not.toHaveBeenCalled();
}

const exactFields = [
  ['inquiryId', otherId],
  ['documentId', otherId],
  ['storageKey', 'f'.repeat(64)],
  ['sha256', 'e'.repeat(64)],
  ['sizeBytes', 17],
  ['detectedMimeType', 'application/pdf'],
];

describe('R1-011 proposed extraction admission: denial-only reference model', () => {
  it('cannot activate even with every hypothetical prerequisite present', () => {
    expectDenial(
      hypotheticalCompleteFixture(),
      'PROCESSING_PATH_NOT_ACTIVATED',
    );
  });

  it.each([undefined, null, {}, 0])(
    'denies absent/invalid context %#',
    (input) => {
      expect(evaluateProposedExtractionDenial(input)).toEqual({
        decision: 'DENY',
        reason: 'INVALID_CONTEXT',
      });
    },
  );

  it.each([undefined, null, -1, 0.5, Number.NaN])(
    'denies invalid current time %#',
    (nowMs) => {
      const fixture = hypotheticalCompleteFixture();
      fixture.nowMs = nowMs;
      expectDenial(fixture, 'INVALID_CONTEXT');
    },
  );

  it.each(exactFields)(
    'rejects changed source descriptor %s',
    (field, value) => {
      const fixture = hypotheticalCompleteFixture();
      fixture.current.original[field] = value;
      expectDenial(fixture, 'EXACT_ORIGINAL_MISMATCH');
    },
  );

  it.each(exactFields)(
    'rejects scanner proof for a different %s',
    (field, value) => {
      const fixture = hypotheticalCompleteFixture();
      fixture.scan.original[field] = value;
      expectDenial(fixture, 'SCAN_ORIGINAL_MISMATCH');
    },
  );

  it.each(exactFields)(
    'rejects authorization bound to a different %s',
    (field, value) => {
      const fixture = hypotheticalCompleteFixture();
      fixture.authorization.original[field] = value;
      expectDenial(fixture, 'PROCESSING_AUTHORIZATION_INSUFFICIENT');
    },
  );

  it.each([
    ['sizeBytes', 0],
    ['sizeBytes', -1],
    ['sizeBytes', 1.5],
    ['sizeBytes', 50 * 1024 * 1024 + 1],
    ['sha256', 'unverified'],
    ['storageKey', '../untrusted'],
    ['detectedMimeType', 'application/zip'],
  ])('rejects matching but invalid original metadata %s=%s', (field, value) => {
    const fixture = hypotheticalCompleteFixture();
    fixture.requested.original[field] = value;
    fixture.current.original[field] = value;
    expectDenial(fixture, 'EXACT_ORIGINAL_MISMATCH');
  });

  it.each([
    'QUARANTINED',
    'SCAN_ERROR',
    'REJECTED',
    'CLEAN_VERIFIED',
    undefined,
  ])('does not treat %s as current CLEAN', (safetyState) => {
    const fixture = hypotheticalCompleteFixture();
    fixture.current.safetyState = safetyState;
    expectDenial(fixture, 'SOURCE_NOT_CLEAN');
  });

  it.each([
    ['missing', () => undefined],
    [
      'mock CLEAN_VERIFIED',
      (scan) => ({
        ...scan,
        provenance: 'SEC_API_02_MOCK',
        verdict: 'CLEAN_VERIFIED',
      }),
    ],
    [
      'mock claiming CLEAN',
      (scan) => ({ ...scan, provenance: 'SEC_API_02_MOCK' }),
    ],
    ['unknown provenance', (scan) => ({ ...scan, provenance: undefined })],
    ['unavailable', (scan) => ({ ...scan, operational: false })],
    [
      'uncertain/stale',
      (scan) => ({ ...scan, verifiedCurrentEvidence: false }),
    ],
    ['threat', (scan) => ({ ...scan, verdict: 'REJECTED' })],
    ['wrong verdict', (scan) => ({ ...scan, verdict: 'SCAN_ERROR' })],
  ])('denies scanner evidence: %s', (_name, update) => {
    const fixture = hypotheticalCompleteFixture();
    fixture.scan = update(fixture.scan);
    expectDenial(fixture, 'SCANNER_EVIDENCE_INSUFFICIENT');
  });

  it.each([
    ['missing', () => undefined],
    ['draft-only', (policy) => ({ ...policy, approvalState: 'PROPOSED' })],
    [
      'not independently approved',
      (policy) => ({ ...policy, independentApprovalVerified: false }),
    ],
    ['revoked', (policy) => ({ ...policy, approvalState: 'REVOKED' })],
    ['superseded', (policy) => ({ ...policy, current: false })],
    ['no approval ref', (policy) => ({ ...policy, approvalRef: '' })],
    ['missing version', (policy) => ({ ...policy, version: undefined })],
    ['blank version', (policy) => ({ ...policy, version: ' ' })],
    ['other purpose', (policy) => ({ ...policy, purpose: 'DOWNLOAD' })],
  ])('denies processing policy: %s', (_name, update) => {
    const fixture = hypotheticalCompleteFixture();
    fixture.policy = update(fixture.policy);
    expectDenial(fixture, 'PROCESSING_POLICY_UNAPPROVED');
  });

  it.each([
    ['missing', () => undefined],
    ['unverified scope', (auth) => ({ ...auth, scopeVerified: false })],
    ['stale', (auth) => ({ ...auth, current: false })],
    ['revoked', (auth) => ({ ...auth, revoked: true })],
    ['uncertain revocation', (auth) => ({ ...auth, revoked: undefined })],
    ['expired boundary', (auth) => ({ ...auth, expiresAtMs: now })],
    ['future verification', (auth) => ({ ...auth, verifiedAtMs: now + 1 })],
    [
      'missing verification time',
      (auth) => ({ ...auth, verifiedAtMs: undefined }),
    ],
    ['invalid verification time', (auth) => ({ ...auth, verifiedAtMs: -1 })],
    ['missing expiry time', (auth) => ({ ...auth, expiresAtMs: undefined })],
    ['invalid expiry time', (auth) => ({ ...auth, expiresAtMs: Number.NaN })],
    ['other actor', (auth) => ({ ...auth, actorId: otherId })],
    ['document read', (auth) => ({ ...auth, purpose: 'READ_METADATA' })],
    ['upload capability', (auth) => ({ ...auth, purpose: 'UPLOAD' })],
    ['download permission', (auth) => ({ ...auth, purpose: 'DOWNLOAD' })],
    [
      'different policy version',
      (auth) => ({ ...auth, policyVersion: 'older' }),
    ],
    ['different approval', (auth) => ({ ...auth, approvalRef: 'different' })],
  ])('denies processing authorization: %s', (_name, update) => {
    const fixture = hypotheticalCompleteFixture();
    fixture.authorization = update(fixture.authorization);
    expectDenial(fixture, 'PROCESSING_AUTHORIZATION_INSUFFICIENT');
  });
});
