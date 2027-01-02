import { createHash, randomUUID } from 'node:crypto';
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
  canonical,
  digest,
  parseCreate,
  parseSuccessor,
} from './m5-development/costing.dto.js';
import { assertM5Profile } from './m5-development/profile.js';
import type { M5DevInstanceReceipt } from './m5-development/install/ownership.js';

const root = resolve(import.meta.dirname, '../../..');
const proposal = resolve(root, 'docs/contracts/proposals');
const read = (name: string) => readFileSync(resolve(proposal, name));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const c = '00000000-0000-4000-8000-000000000003';
const owner: M5DevInstanceReceipt = {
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
};
const proof = {
  key: 'stdu:m5dev:' + owner.runId + ':owner',
  port: 54322,
  nonce: 'b'.repeat(64),
};
const profile: NodeJS.ProcessEnv = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  M5_DEVELOPMENT_ISOLATED: 'a01-v1',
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
describe('M5 A01 frozen isolated contract', () => {
  it('pins exact reviewed source scope, manifest and new test-only routes', () => {
    const manifest = JSON.parse(
      read('R1-014B-M5-A01-isolated-manifest.json').toString(),
    ) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArtifact: {
        path: string;
        encoding: string;
        uncompressedBytes: number;
        archiveSha256: string;
        archiveBytes: number;
      };
      ownerApprovalRecord: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    expect(manifest.ownerApprovedDraftSha256).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    expect(manifest.ownerApprovedDraftArtifact).toEqual({
      path: 'docs/contracts/proposals/R1-014B-015-016-working-data-api-rbac-draft1.md.gz',
      encoding: 'gzip',
      uncompressedBytes: 101023,
      archiveSha256:
        '2d4c79a280646cec9432ac302c284069598fd0877d49e8eff90e58becb0658de',
      archiveBytes: 32986,
    });
    const archive = readFileSync(
      resolve(root, manifest.ownerApprovedDraftArtifact.path),
    );
    expect(archive.length).toBe(
      manifest.ownerApprovedDraftArtifact.archiveBytes,
    );
    expect(sha(archive)).toBe(
      manifest.ownerApprovedDraftArtifact.archiveSha256,
    );
    const approvedDraft = gunzipSync(archive, { maxOutputLength: 101023 });
    expect(approvedDraft.length).toBe(101023);
    expect(sha(approvedDraft)).toBe(manifest.ownerApprovedDraftSha256);
    expect(manifest.ownerApprovalRecord).toBe(
      'docs/contracts/R1-014B-015-016-AC-development-approval.md',
    );
    expect(manifest.ownerApprovalRecordSha256).toBe(
      'cd79b43648bfa98a3ecd7a0ec0ba0f70594fb988e26ef0403d2947ec3e77c801',
    );
    const approval = readFileSync(resolve(root, manifest.ownerApprovalRecord));
    expect(sha(approval)).toBe(manifest.ownerApprovalRecordSha256);
    expect(approval.toString('utf8')).toContain(
      '«Утверждаю A/C для разработки»',
    );
    expect(Object.keys(manifest.contractSha256)).toHaveLength(3);
    for (const [name, hash] of Object.entries(manifest.contractSha256))
      expect(sha(read(name))).toBe(hash);
    const api = JSON.parse(
      read('R1-014B-M5-A01-isolated.openapi.json').toString(),
    ) as {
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
    };
    expect(Object.values(api.paths).flatMap(Object.values)).toHaveLength(6);
    for (const methods of Object.values(api.paths))
      for (const [method, operation] of Object.entries(methods)) {
        expect(operation['x-synthetic-only']).toBe(true);
        expect(operation['x-permission']).toBe(
          method === 'post'
            ? 'pricing.costings.write'
            : 'pricing.costings.read',
        );
        expect(operation['x-csrf']).toBe(
          method === 'post' ? 'STAFF_BOUND' : 'NONE',
        );
      }
    expect(
      REGISTERED_PERMISSION_CODES.some((code) =>
        String(code).startsWith('pricing.'),
      ),
    ).toBe(false);
    expect(FULL_ADMIN_PERMISSIONS).toHaveLength(12);
    expect(CONTROL_ADMIN_PERMISSIONS).toHaveLength(8);
    const appSource =
      readFileSync(resolve(root, 'apps/api/src/app.module.ts'), 'utf8') +
      readFileSync(resolve(root, 'apps/api/src/app.factory.ts'), 'utf8');
    expect(appSource).not.toContain('m5-development');
    const build = JSON.parse(
      readFileSync(resolve(root, 'apps/api/tsconfig.json'), 'utf8'),
    ) as { include: string[] };
    expect(build.include.every((p) => !p.includes('test'))).toBe(true);
  });
  it('requires exact closed decision keys and canonical whole successor ordering', () => {
    const first = {
      kind: 'UNKNOWN',
      occurrenceRef: a,
      reason: 'Synthetic not selected',
    };
    const second = {
      kind: 'REBIND',
      occurrenceRef: b,
      parentChoiceVersionRef: c,
      reason: 'Explicitly retain',
    };
    const p = parseSuccessor({
      parentDraftVersionRef: c,
      procurementDecisions: [first, second],
    });
    expect(digest(p)).toBe(
      digest(
        parseSuccessor({
          parentDraftVersionRef: c,
          procurementDecisions: [second, first],
        }),
      ),
    );
    expect(() =>
      parseSuccessor({
        parentDraftVersionRef: c,
        procurementDecisions: [first, first],
      }),
    ).toThrow('Request validation failed');
    expect(() =>
      parseSuccessor({
        parentDraftVersionRef: c,
        procurementDecisions: [{ ...first, selectedBy: a }],
      }),
    ).toThrow('Request validation failed');
    expect(() =>
      parseSuccessor({
        parentDraftVersionRef: c,
        procurementDecisions: [{ ...first, reason: ' \u0000bad' }],
      }),
    ).toThrow('Request validation failed');
    expect(() =>
      parseCreate({
        inquiryId: a,
        technicalBasisVersionRef: b,
        sellerFinancialProfileVersionRef: c,
        calculationCurrency: 'DST',
        ready: true,
      }),
    ).toThrow('Request validation failed');
    expect(() => strictJson(Buffer.from('{"a":1,"a":2}'))).toThrow();
    expect(canonical({ z: 1, a: 2 })).toBe('{"a":2,"z":1}');
  });
  it('fails profile and ownership routing inputs closed before app construction', () => {
    expect(() => assertM5Profile(owner, proof, profile)).not.toThrow();
    const variants: [
      Partial<NodeJS.ProcessEnv>,
      Partial<M5DevInstanceReceipt>,
      Partial<typeof proof>,
    ][] = [
      [{ APP_ENV: 'production' }, {}, {}],
      [{ NODE_ENV: 'production' }, {}, {}],
      [{ M5_DEVELOPMENT_ISOLATED: 'v2' }, {}, {}],
      [{ M46_ISOLATED_SCAN: 'v1' }, {}, {}],
      [{ PGHOST: 'localhost' }, {}, {}],
      [
        {
          MIGRATION_DATABASE_URL:
            'postgresql://postgres:synthetic@127.0.0.1:54321/stdu_m5_a01_test',
        },
        {},
        {},
      ],
      [
        { STAFF_DATABASE_URL: profile.STAFF_DATABASE_URL + '?schema=public' },
        {},
        {},
      ],
      [
        {
          STAFF_DATABASE_URL:
            'postgresql://postgres:synthetic@127.0.0.1:54321/stdu_m5_a01_test',
        },
        {},
        {},
      ],
      [{ REDIS_URL: 'redis://127.0.0.1:54323/0' }, {}, {}],
      [{}, { runId: randomUUID() }, {}],
      [{}, { port: 54324 }, {}],
      [{}, {}, { nonce: 'wrong' }],
    ];
    for (const [env, receipt, redis] of variants)
      expect(() =>
        assertM5Profile(
          { ...owner, ...receipt },
          { ...proof, ...redis },
          { ...profile, ...env },
        ),
      ).toThrow('M5_A01_ISOLATED_TARGET_REQUIRED');
  });
});
