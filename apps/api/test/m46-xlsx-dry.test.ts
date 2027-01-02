// Networkless, generated-only unit controls. No genuine scanner/DB evidence.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkDryClaim,
  rawCandidate,
  requireXlsxDry,
  stopSignal,
  timeLeft,
  xlsxCanonical,
  xlsxDigest,
  XLSX_FIXTURES,
  XLSX_MIME,
  type DryClaim,
  type Fixture,
} from '../src/scan-worker/m46-xlsx-dry.js';
import {
  classifyXlsxOriginal,
  decodeProbe,
  pinnedScannerAddress,
} from '../src/scan-worker/m46-xlsx-dry-source.js';
import {
  exactXlsxReference,
  matchesExactXlsxSource,
} from '../src/scan-worker/m46-xlsx-dry-seals.js';

const run = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const job = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const doc = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const request = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const intent = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const inquiry = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const instance = '00000000-0000-0000-0000-000000000001:123:456';
const ENV = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  M46_ISOLATED_SCAN: 'v1',
  M46_XLSX_DB_DRY: 'synthetic-observation-only',
  M46_XLSX_RUN_ID: run,
};
afterEach(() => vi.restoreAllMocks());

function claim(fixture: Fixture, now: number): DryClaim {
  const expected = XLSX_FIXTURES[fixture];
  return {
    job_id: job,
    source_document_id: doc,
    expected_sha256: Buffer.from(expected.sha, 'hex'),
    expected_size_bytes: String(expected.size),
    profile_limit_bytes: '1048576',
    job_version: 2,
    lease_expires_at: new Date(now + 240000),
    source_mime: XLSX_MIME,
    inquiry_id: inquiry,
    fixture_id: fixture,
    negative_generation: '3',
    corpus_generation: '2',
    health_epoch: '1',
    scanner_instance: instance,
    scanner_fingerprint: Buffer.alloc(32, 7),
    claimed_ms: String(now),
    installation_run: run,
    mode: 'GENUINE',
    claim_request: request,
    upload_intent_id: intent,
    deadline_ms: String(now + 180000),
  };
}
describe('sealed dry role and claim boundary', () => {
  it('accepts only the designated genuine development profile; refuses ambient routing', () => {
    expect(requireXlsxDry(ENV)).toBe(run);
    for (const bad of [
      { NODE_ENV: 'production' },
      { APP_ENV: 'production' },
      { M46_ISOLATED_SCAN: 'v2' },
      { M46_XLSX_DB_DRY: 'anything' },
      { M46_XLSX_DB_CONTRACT_TEST: 'controlled-db-only' },
      { M46_XLSX_RUN_ID: 'invalid' },
      { M46_PDF_POSITIVE: 'sealed-synthetic-v1' },
      { M46_XLSX_PROOF_OWNER_URL: 'postgresql://example.invalid' },
      { M46_PROCESSOR_DATABASE_URL: 'postgresql://example.invalid' },
      { STAFF_DATABASE_URL: 'postgresql://example.invalid' },
      { REDIS_URL: 'redis://example.invalid' },
      { PGHOST: 'm46-postgres' },
      { PGOPTIONS: '-c statement_timeout=0' },
      { HTTPS_PROXY: 'http://example.invalid' },
      { http_proxy: 'http://example.invalid' },
      { NODE_USE_ENV_PROXY: '1' },
      { SEC_API_02_SYNTHETIC_SCAN_ENABLED: 'true' },
    ])
      expect(() => requireXlsxDry({ ...ENV, ...bad })).toThrow(
        'XLSX_DRY_INVALID',
      );
  });
  it('maps each immutable DB seal to one absolute job deadline, never a renewed duration', () => {
    const now = Date.now() - 4000;
    for (const key of Object.keys(XLSX_FIXTURES) as Fixture[]) {
      const c = claim(key, now);
      const before = performance.now();
      const checked = checkDryClaim(c, doc, run, request);
      expect(checked.deadline).toBe(now + 180000);
      expect(checked.stop - before).toBeLessThan(177000);
      expect(checked.size).toBe(XLSX_FIXTURES[key].size);
    }
    const c = claim('e2e07-store', Date.now() - 180000);
    expect(() => checkDryClaim(c, doc, run, request)).toThrow(
      'XLSX_DRY_INVALID',
    );
    const signal = new AbortController();
    expect(() => timeLeft(performance.now() - 1, signal.signal)).toThrow(
      'XLSX_DRY_DEADLINE',
    );
    signal.abort();
    expect(() => stopSignal(performance.now() + 1000, signal.signal)).toThrow();
  });
  it('rejects changed source identity, mode, run, generations, MIME, lease and deadline', () => {
    const c = claim('e2e07-store', Date.now() - 5);
    for (const bad of [
      { source_document_id: job },
      { inquiry_id: 'no' },
      { upload_intent_id: 'no' },
      { installation_run: job },
      { claim_request: job },
      { mode: 'CONTROLLED' },
      { fixture_id: '__proto__' },
      { expected_sha256: Buffer.alloc(32) },
      { expected_size_bytes: '4074' },
      { profile_limit_bytes: '0' },
      { scanner_fingerprint: Buffer.alloc(31) },
      { scanner_instance: 'unknown' },
      { source_mime: 'application/pdf' },
      { job_version: 0 },
      { job_version: 2.5 },
      { negative_generation: '0' },
      { corpus_generation: '1.0' },
      { health_epoch: '9007199254740992' },
      { lease_expires_at: new Date(c.lease_expires_at.getTime() + 1) },
      { deadline_ms: String(Number(c.deadline_ms) + 1) },
    ])
      expect(() =>
        checkDryClaim({ ...c, ...bad } as DryClaim, doc, run, request),
      ).toThrow();
  });
});

describe('fixed sealed raw facts', () => {
  it('has only three bytewise immutable synthetic references, bound to independent seal digests', () => {
    const seals = Object.keys(XLSX_FIXTURES) as Fixture[];
    expect(seals).toEqual(['e2e07-store', 'e2e07-deflate', 'av-control']);
    for (const fixture of seals) {
      const actual = exactXlsxReference(fixture);
      expect(xlsxDigest(actual)).toBe(XLSX_FIXTURES[fixture].sha);
      expect(actual.length).toBe(XLSX_FIXTURES[fixture].size);
      expect(matchesExactXlsxSource(fixture, actual)).toBe(true);
      actual[actual.length - 1] = actual[actual.length - 1]! ^ 1;
      expect(matchesExactXlsxSource(fixture, actual)).toBe(false);
      expect(matchesExactXlsxSource(fixture, exactXlsxReference(fixture))).toBe(
        true,
      );
      for (const other of seals.filter((s) => s !== fixture))
        expect(matchesExactXlsxSource(fixture, exactXlsxReference(other))).toBe(
          false,
        );
    }
    expect(() => exactXlsxReference('arbitrary' as Fixture)).toThrow();
  });
  it('preserves only reviewed literal control signatures, no generic DETECTION or partial observations', () => {
    expect(classifyXlsxOriginal('stream: OK', false)).toEqual({
      reply: 'NO_DETECTION',
      signature: null,
    });
    expect(classifyXlsxOriginal('stream: OK', true)).toEqual({
      reply: 'NO_DETECTION',
      signature: null,
    });
    for (const signature of ['Eicar-Test-Signature', 'Win.Test.EICAR_HDB-1']) {
      const reply = 'stream: ' + signature + ' FOUND';
      expect(classifyXlsxOriginal(reply, true)).toEqual({
        reply: 'DETECTION',
        signature,
      });
      expect(() => classifyXlsxOriginal(reply, false)).toThrow();
    }
    for (const text of [
      'stream: Heuristics.Limits.Exceeded FOUND',
      'stream: unreviewed FOUND',
      'stream: OK\n',
      'stream: OK\0',
      'stream: Win.Test.EICAR_HDB-1 FOUND extra',
      'ERROR',
    ])
      expect(() => classifyXlsxOriginal(text, true)).toThrow();
  });
  it('admits only exactly one privately resolved IPv4 matching host-owned identity', () => {
    expect(pinnedScannerAddress(['172.30.46.10'], [], '172.30.46.10')).toBe(
      '172.30.46.10',
    );
    for (const a of [
      [],
      ['172.30.46.10', '172.30.46.10'],
      ['127.0.0.1'],
      ['8.8.8.8'],
      ['172.32.0.1'],
      ['172.30.46.11'],
      ['::1'],
    ])
      expect(() => pinnedScannerAddress(a, [], '172.30.46.10')).toThrow();
    expect(() =>
      pinnedScannerAddress(['172.30.46.10'], ['fd00::1'], '172.30.46.10'),
    ).toThrow();
    expect(() =>
      pinnedScannerAddress(['172.30.46.10'], [], undefined),
    ).toThrow();
    expect(() => pinnedScannerAddress(['10.1.2.3'], [], '10.1.2.3')).toThrow();
  });
  it('requires closed exact ready resource metrics, monotonic probe, no duplicates or lexical floats', () => {
    const now = Date.now();
    const probe = {
      instance,
      measuredAt: now - 2,
      ready: true,
      oom: 0,
      oomKill: 0,
      scratchAvailableBytes: 384 * 1024 * 1024,
    };
    const bytes = Buffer.from(JSON.stringify(probe) + '\n');
    expect(decodeProbe(bytes, now - 5, now)).toEqual({
      instance,
      measuredAt: now - 2,
    });
    for (const bad of [
      { measuredAt: now + 1 },
      { measuredAt: now - 5001 },
      { ready: false },
      { oom: 1 },
      { oomKill: 1 },
      { scratchAvailableBytes: 384 * 1024 * 1024 - 1 },
      { scratchAvailableBytes: 512 * 1024 * 1024 + 1 },
      { instance: 'bad' },
      { extra: 1 },
    ])
      expect(() =>
        decodeProbe(
          Buffer.from(JSON.stringify({ ...probe, ...bad })),
          now - 10000,
          now,
        ),
      ).toThrow();
    expect(() => decodeProbe(bytes, now - 1, now)).toThrow();
    for (const text of [
      JSON.stringify(probe).replace('"oom":0', '"oom":0.0'),
      JSON.stringify(probe).replace('"oom":0', '"oom":0,"oom":0'),
      JSON.stringify(probe) + '{}',
    ])
      expect(() => decodeProbe(Buffer.from(text), now - 5, now)).toThrow();
  });
  it('canonical ASCIInt-only payload with stable body digest and closed cap', () => {
    expect(xlsxCanonical({ z: [1, true, null], a: 'x' })).toBe(
      '{"a":"x","z":[1,true,null]}',
    );
    const body = { raw_reply: 'NO_DETECTION', raw_signature: null };
    const encoded = rawCandidate(body);
    expect(JSON.parse(encoded)).toEqual({
      ...body,
      body_sha256: xlsxDigest(xlsxCanonical(body)),
    });
    for (const b of [
      1.5,
      -1,
      -0,
      NaN,
      Infinity,
      'é',
      undefined,
      [],
      new Date(),
    ]) {
      if (Array.isArray(b)) continue;
      expect(() => xlsxCanonical(b)).toThrow();
    }
    expect(() => rawCandidate({ large: 'x'.repeat(8192) })).toThrow();
    expect(() => rawCandidate({ body_sha256: 'x' })).toThrow();
  });
});
