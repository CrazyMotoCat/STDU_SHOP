import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REGISTERED_PERMISSION_CODES,
  FULL_ADMIN_PERMISSIONS,
  CONTROL_ADMIN_PERMISSIONS,
} from '../src/permissions/policy.js';
import { strictJson } from '../src/content/json.js';
import {
  parseCreate as legacyCreate,
  parseSuccessor as legacySuccessor,
  digest as oldDigest,
} from './m5-development/costing.dto.js';
import {
  parseCreate,
  parseSuccessor,
  parseCalculate,
  candidateQuery,
  digest,
} from './m5-development/a02/dto.js';
import { assertA02Profile } from './m5-development/a02/profile.js';
import type { A02Receipt } from './m5-development/a02/install/ownership.js';
const root = resolve(import.meta.dirname, '../../..'),
  proposal = resolve(root, 'docs/contracts/proposals'),
  prefix = 'R1-014B-M5-A02-P-isolated';
const read = (name: string) => readFileSync(resolve(proposal, name));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const a = '00000000-0000-4000-8000-000000000001',
  b = '00000000-0000-4000-8000-000000000002',
  c = '00000000-0000-4000-8000-000000000003',
  d = '00000000-0000-4000-8000-000000000004';
const oldCreate = {
  inquiryId: a,
  technicalBasisVersionRef: b,
  sellerFinancialProfileVersionRef: c,
  calculationCurrency: 'DST',
};
const choice = {
  kind: 'NEW_CHOICE',
  occurrenceRef: a,
  offerRef: b,
  offerRevisionRef: c,
  unitEvidenceRef: a,
  billingEvidenceRef: b,
  amountBasisEvidenceRef: c,
  fxEvidenceRef: d,
  reason: 'Explicit fictional selection',
};
const unknown = { kind: 'UNKNOWN', occurrenceRef: b, reason: 'Not selected' };
const owner: A02Receipt = {
  a01: {
    runId: a,
    systemIdentifier: '1234567890123456789',
    databaseOid: '16384',
    databaseName: 'stdu_m5_a01_test',
    host: '127.0.0.1',
    port: 54321,
    ownerRole: 'postgres',
    runtimeRole: 'stdu_runtime',
    fixtureRole: 'm5dev_fixture',
    postmasterStartedAt: '2027-01-02T00:00:00.000000Z',
    markerNonce: 'a'.repeat(64),
  },
  a02Nonce: 'd'.repeat(64),
};
const redis = {
  key: 'stdu:m5dev:' + owner.a01.runId + ':owner',
  port: 54322,
  nonce: 'b'.repeat(64),
};
const env: NodeJS.ProcessEnv = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  M5_DEVELOPMENT_ISOLATED: 'a02-v1',
  HOST: '127.0.0.1',
  PORT: '3001',
  COOKIE_PROFILE: 'loopback',
  STAFF_ORIGINS: 'http://127.0.0.1:3000',
  STAFF_DATABASE_URL:
    'postgresql://stdu_runtime:0123456789012345678901234567890123456789@127.0.0.1:54321/stdu_m5_a01_test',
  REDIS_URL:
    'redis://default:0123456789012345678901234567890123456789@127.0.0.1:54322/0',
  SESSION_HMAC_KEY: 'a'.repeat(64),
  RATE_LIMIT_KEY: 'b'.repeat(64),
};
describe('A02-P exact isolated contract', () => {
  it('pins owner-approved bytes and exact local contract; no ordinary registry or app export', () => {
    const manifest = JSON.parse(read(prefix + '-manifest.json').toString()) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArchiveSha256: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    expect(manifest.ownerApprovedDraftSha256).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    const archive = read('R1-014B-015-016-working-data-api-rbac-draft1.md.gz');
    expect(sha(archive)).toBe(
      '2d4c79a280646cec9432ac302c284069598fd0877d49e8eff90e58becb0658de',
    );
    expect(sha(archive)).toBe(manifest.ownerApprovedDraftArchiveSha256);
    expect(sha(gunzipSync(archive, { maxOutputLength: 101023 }))).toBe(
      manifest.ownerApprovedDraftSha256,
    );
    expect(manifest.ownerApprovalRecordSha256).toBe(
      'cd79b43648bfa98a3ecd7a0ec0ba0f70594fb988e26ef0403d2947ec3e77c801',
    );
    expect(
      sha(
        readFileSync(
          resolve(
            root,
            'docs/contracts/R1-014B-015-016-AC-development-approval.md',
          ),
        ),
      ),
    ).toBe(manifest.ownerApprovalRecordSha256);
    expect(Object.keys(manifest.contractSha256)).toHaveLength(3);
    for (const [name, hash] of Object.entries(manifest.contractSha256))
      expect(sha(read(name))).toBe(hash);
    const api = JSON.parse(read(prefix + '.openapi.json').toString()) as {
      paths: Record<
        string,
        Record<
          string,
          {
            'x-permission': string;
            'x-csrf': string;
            'x-synthetic-only': boolean;
          }
        >
      >;
      components: {
        schemas: Record<string, { properties?: Record<string, unknown> }>;
      };
    };
    expect(Object.values(api.paths).flatMap(Object.values)).toHaveLength(8);
    for (const [path, methods] of Object.entries(api.paths))
      for (const [method, op] of Object.entries(methods)) {
        expect(op['x-synthetic-only']).toBe(true);
        expect(op['x-permission']).toBe(
          method === 'get'
            ? 'pricing.costings.read'
            : path.endsWith('/calculate')
              ? 'pricing.costings.calculate'
              : 'pricing.costings.write',
        );
        expect(op['x-csrf']).toBe(method === 'post' ? 'STAFF_BOUND' : 'NONE');
      }
    expect(
      Object.keys(
        api.components.schemas.ReducedCalculation!.properties!,
      ).sort(),
    ).toEqual([
      'calculationOrdinal',
      'calculationVersionId',
      'draftVersionId',
      'fullDomainState',
      'id',
      'projection',
      'version',
    ]);
    const walk = (x: unknown) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) {
        x.forEach(walk);
        return;
      }
      for (const [k, v] of Object.entries(x)) {
        if (
          k === '$ref' &&
          typeof v === 'string' &&
          v.startsWith('#/components/schemas/')
        )
          expect(
            Object.hasOwn(api.components.schemas, v.split('/').at(-1)!),
          ).toBe(true);
        else walk(v);
      }
    };
    walk(api);
    expect(
      REGISTERED_PERMISSION_CODES.some((code) =>
        String(code).startsWith('pricing.'),
      ),
    ).toBe(false);
    expect(FULL_ADMIN_PERMISSIONS).toHaveLength(12);
    expect(CONTROL_ADMIN_PERMISSIONS).toHaveLength(8);
    const prod =
      readFileSync(resolve(root, 'apps/api/src/app.module.ts'), 'utf8') +
      readFileSync(resolve(root, 'apps/api/src/app.factory.ts'), 'utf8');
    expect(prod).not.toContain('m5-development');
    const build = JSON.parse(
      readFileSync(resolve(root, 'apps/api/tsconfig.json'), 'utf8'),
    ) as { include: string[] };
    expect(build.include.every((p) => !p.includes('test'))).toBe(true);
  });
  it('exact legacy bodies retain their original canonical digest only; typed source decisions closed and order normalized', () => {
    const create = parseCreate(oldCreate);
    expect(create.legacy).toBe(true);
    expect(digest(create.body)).toBe(oldDigest(legacyCreate(oldCreate)));
    const oldSucc = {
      parentDraftVersionRef: c,
      procurementDecisions: [unknown],
    };
    const parsed = parseSuccessor(oldSucc);
    expect(parsed.legacy).toBe(true);
    expect(digest(parsed.body)).toBe(oldDigest(legacySuccessor(oldSucc)));
    expect(
      parseCreate({ ...oldCreate, costBasisPolicyVersionRef: d }).legacy,
    ).toBe(false);
    const newSucc = {
      parentDraftVersionRef: c,
      costBasisPolicyVersionRef: d,
      procurementDecisions: [choice, unknown],
    };
    const p = parseSuccessor(newSucc);
    expect(p.legacy).toBe(false);
    expect(digest(p.body)).toBe(
      digest(
        parseSuccessor({ ...newSucc, procurementDecisions: [unknown, choice] })
          .body,
      ),
    );
    for (const bad of [
      { ...choice, price: '1' },
      { ...choice, sourceSnapshot: {} },
      { ...choice, fxConfirmation: {} },
      { ...choice, selectedBy: a },
      { ...choice, receiptId: a },
      { ...choice, reason: ' bad' },
      { ...choice, fxEvidenceRef: 'invalid' },
    ])
      expect(() =>
        parseSuccessor({ ...newSucc, procurementDecisions: [bad, unknown] }),
      ).toThrow('Request validation failed');
    expect(() =>
      parseSuccessor({ ...newSucc, procurementDecisions: [choice, choice] }),
    ).toThrow('Request validation failed');
    expect(() =>
      parseCreate({
        ...oldCreate,
        costBasisPolicyVersionRef: d,
        eligibleForQuote: true,
      }),
    ).toThrow('Request validation failed');
    expect(parseCalculate({ draftVersionRef: a })).toEqual({
      draftVersionRef: a,
    });
    expect(() =>
      parseCalculate({ draftVersionRef: a, targetCost: '1' }),
    ).toThrow('Request validation failed');
    expect(() => candidateQuery({ occurrenceRef: a })).toThrow(
      'Request validation failed',
    );
    expect(() =>
      strictJson(Buffer.from('{"draftVersionRef":"a","draftVersionRef":"b"}')),
    ).toThrow();
  });
  it('isolated app startup refuses ordinary/legacy/structure profiles, owner DSN and unsafe network routing', () => {
    expect(() => assertA02Profile(owner, redis, env)).not.toThrow();
    expect(() =>
      assertA02Profile({ ...owner, a02Nonce: 'bad' }, redis, env),
    ).toThrow('M5_A02_ISOLATED_TARGET_REQUIRED');
    expect(() =>
      assertA02Profile(
        { ...owner, a02Nonce: owner.a01.markerNonce },
        redis,
        env,
      ),
    ).toThrow('M5_A02_ISOLATED_TARGET_REQUIRED');
    expect(() =>
      assertA02Profile(owner, redis, { ...env, M5_A02_RECEIPT_FILE: 'unsafe' }),
    ).toThrow('M5_A02_ISOLATED_TARGET_REQUIRED');
    for (const e of [
      { APP_ENV: 'production' },
      { NODE_ENV: 'production' },
      { M5_DEVELOPMENT_ISOLATED: 'a01-v1' },
      { M5_DEVELOPMENT_ISOLATED: 'a02-structure-v1' },
      { M46_ISOLATED_SCAN: 'v1' },
      { PGHOST: 'localhost' },
      { MIGRATION_DATABASE_URL: 'postgresql://fake' },
      { STAFF_DATABASE_URL: env.STAFF_DATABASE_URL + '?schema=public' },
      {
        STAFF_DATABASE_URL:
          'postgresql://postgres:0123456789012345678901234567890123456789@127.0.0.1:54321/stdu_m5_a01_test',
      },
      { REDIS_URL: 'redis://127.0.0.1:54322/0' },
      { HOST: '0.0.0.0' },
      { INQUIRY_PUBLIC_ENABLED: 'true' },
    ])
      expect(() => assertA02Profile(owner, redis, { ...env, ...e })).toThrow(
        'M5_A02_ISOLATED_TARGET_REQUIRED',
      );
  });
});
