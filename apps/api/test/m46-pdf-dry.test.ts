import { describe, expect, it } from 'vitest';
import {
  checkDryClaim,
  isDryUuid,
  pdfCandidate,
  pdfCanonical,
  pdfDigest,
  pgInt,
  type DryClaim,
} from '../src/scan-worker/m46-pdf-dry.js';

describe('PDF dry private raw adapter boundary (no scanner or grant)', () => {
  it('canonical ASCII JSON integrity digest, not a signature', () => {
    const body = {
      schema: 'dry',
      authority: 'NONE',
      nested: { z: 2, a: 1 },
      ordered: [3, 1],
    };
    const text = pdfCandidate(body);
    expect(JSON.parse(text).body_sha256).toBe(pdfDigest(pdfCanonical(body)));
    expect(text).toContain('"nested":{"a":1,"z":2}');
    expect(text).toContain('"ordered":[3,1]');
    for (const bad of [
      NaN,
      Infinity,
      1.5,
      -1,
      2 ** 53,
      undefined,
      'é',
      new Date(),
      new Array(65).fill(1),
    ])
      expect(() => pdfCanonical(bad)).toThrow('PDF_DRY_INVALID');
  });
  it('only exact fixture and live finite lease accepted; no caller profile choice', () => {
    const now = Date.now();
    const document = '12345678-1234-4234-9234-123456789abc';
    const claim: DryClaim = {
      job_id: '12345678-1234-4234-9234-123456789abd',
      source_document_id: document,
      expected_sha256: Buffer.from(
        '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
        'hex',
      ),
      expected_size_bytes: '967',
      profile_limit_bytes: '1048576',
      job_version: 2,
      lease_expires_at: new Date(now + 239000),
      source_mime: 'application/pdf',
      inquiry_id: '12345678-1234-4234-9234-123456789abe',
      fixture_id: 'pdf-text-1-two-pages-v1',
      negative_generation: '2',
      corpus_generation: '2',
      health_epoch: '3',
      scanner_instance: '12345678-1234-1234-1234-123456789abc:7:8',
      scanner_fingerprint: Buffer.alloc(32, 1),
      claimed_ms: String(now - 1000),
    };
    expect(checkDryClaim(claim, document).size).toBe(967);
    for (const patch of [
      { source_document_id: claim.inquiry_id },
      { expected_size_bytes: '968' },
      { profile_limit_bytes: '1048577' },
      { fixture_id: 'arbitrary' },
      { expected_sha256: Buffer.alloc(32) },
      { source_mime: 'text/csv' },
      { negative_generation: '0' },
      { lease_expires_at: new Date(now + 100) },
      { scanner_instance: 'unknown' },
    ])
      expect(() => checkDryClaim({ ...claim, ...patch }, document)).toThrow();
    expect(isDryUuid(document.toUpperCase())).toBe(false);
    expect(() => pgInt('9007199254740992')).toThrow();
  });
});
