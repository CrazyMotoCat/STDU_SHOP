import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  createRoleAuditChildAfterProof,
  type RoleAuditParentIdentity,
  type RoleAuditParentProof,
  repairedRoleAuditCodes,
  roleAuditCompatMigration,
  roleAuditPriorMigrations,
} from './legacy-role-audit-compat.helpers.js';

const path = (name: string) =>
  new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url);
const registeredRows = (sql: string) =>
  [
    ...sql.matchAll(
      /\(\s*'([0-9a-f-]{36})'(?:::uuid)?\s*,\s*'((?:suppliers|inquiries)\.[^']+)'\s*,\s*'([^']+)'\s*\)/g,
    ),
  ].map(([, id, code, description]) => ({ id, code, description }));

describe('Legacy role audit compatibility repair, frozen supplier/inquiry permission values only', () => {
  it('pins exactly the approved existing five plus nine permission IDs, codes and descriptions', async () => {
    const [supplier, inquiry, repair, supplierRbac, inquiryRbac] =
      await Promise.all([
        readFile(path('20261025120000_supplier_domain'), 'utf8'),
        readFile(path('20261026140000_inquiry_domain'), 'utf8'),
        readFile(path(roleAuditCompatMigration), 'utf8'),
        readFile(
          new URL(
            '../../../docs/contracts/R1-007-supplier-rbac-matrix.json',
            import.meta.url,
          ),
          'utf8',
        ).then(JSON.parse),
        readFile(
          new URL(
            '../../../docs/contracts/R1-010-inquiry-rbac-matrix.json',
            import.meta.url,
          ),
          'utf8',
        ).then(JSON.parse),
      ]);
    expect(supplierRbac.status).toBe('FROZEN');
    expect(inquiryRbac.status).toBe('FROZEN');
    expect(supplierRbac.automaticRoleGrants).toBe(false);
    expect(inquiryRbac.automaticRoleGrants).toBe(false);
    expect(supplierRbac.defaultDeny).toBe(true);
    expect(inquiryRbac.defaultDeny).toBe(true);
    expect(registeredRows(supplier)).toHaveLength(5);
    expect(registeredRows(inquiry)).toHaveLength(9);
    const historical = [
      ...registeredRows(supplier),
      ...registeredRows(inquiry),
    ];
    const expected = [
      ...Object.keys(supplierRbac.permissions),
      ...Object.keys(inquiryRbac.permissions),
    ];
    expect(repairedRoleAuditCodes).toEqual(expected);
    expect(historical.map((row) => row.code)).toEqual(expected);
    expect(registeredRows(repair)).toEqual(historical);
    expect(new Set(historical.map((row) => row.id)).size).toBe(14);
    expect(new Set(expected).size).toBe(14);
    expect(roleAuditPriorMigrations).toHaveLength(14);
    expect(roleAuditCompatMigration > roleAuditPriorMigrations.at(-1)!).toBe(
      true,
    );
    // Historical rows are read-only checks, never migration DML or grants.
    const executable = repair.replace(/^\s*--.*$/gm, '');
    expect(executable).not.toMatch(
      /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|GRANT|REVOKE)\b/im,
    );
    expect(executable.match(/\bEXECUTE extended_definition;/g)).toHaveLength(1);
    expect(executable).toContain(
      "'public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure",
    );
    expect(executable).toContain(
      "'public.audit_event_valid(text,text,text,jsonb)'::regprocedure",
    );
    expect(executable).toContain(
      "'''files.metadata.read'',''catalog.references.read'''",
    );
    expect(executable.trim().startsWith('BEGIN;')).toBe(true);
    expect(executable.trim().endsWith('COMMIT;')).toBe(true);
  });
});

describe('Owned PostgreSQL Docker-mapped transport guard, before CREATE DATABASE', () => {
  const mappedUrl =
    'postgresql://postgres:synthetic-only@127.0.0.1:32770/postgres';
  const mappedIdentity: RoleAuditParentIdentity = {
    database: 'postgres',
    databaseOid: '5',
    databaseOwner: 'postgres',
    ownerOid: '10',
    actor: 'postgres',
    actorOid: '10',
    host: '172.17.0.2',
    port: 5432,
    systemIdentifier: '7900123456789012345',
  };
  const marker = [{ payload: 'must-survive-migration' }];
  const proof = (
    changes: Partial<RoleAuditParentIdentity> = {},
    sentinel = marker,
  ): RoleAuditParentProof => ({
    identity: { ...mappedIdentity, ...changes },
    sentinel: [...sentinel],
  });
  it('accepts a mapped loopback client endpoint only when both native PostgreSQL proofs identify the same marked cluster', async () => {
    const create = vi.fn(async () => {});
    // Hosted Docker has client 127.0.0.1:32770 but native 172.17.0.2:5432.
    // The verified owner connection is the independent cluster reference.
    await createRoleAuditChildAfterProof(mappedUrl, proof(), proof(), create);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('also retains directly bound synthetic loopback PostgreSQL support', async () => {
    const database = 'stdu_role_audit_test_0123456789abcdef';
    const url = `postgresql://postgres:synthetic-only@127.0.0.1:39123/${database}`;
    const direct = proof({
      database,
      databaseOid: '17361',
      host: '127.0.0.1',
      port: 39123,
    });
    const create = vi.fn(async () => {});
    await createRoleAuditChildAfterProof(
      url,
      direct,
      proof(direct.identity),
      create,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
  const negatives: {
    label: string;
    url?: string;
    reference?: RoleAuditParentProof;
    candidate?: RoleAuditParentProof;
  }[] = [
    {
      label:
        'client remote/private address even when that matches native identity',
      url: 'postgresql://postgres:synthetic-only@172.17.0.2:32770/postgres',
    },
    {
      label: 'client DNS instead of exact loopback',
      url: 'postgresql://postgres:synthetic-only@localhost:32770/postgres',
    },
    {
      label: 'default/unowned client port',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1:5432/postgres',
    },
    {
      label: 'missing explicit client port',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1/postgres',
    },
    {
      label: 'wrong client owner',
      url: 'postgresql://stdu_runtime:synthetic-only@127.0.0.1:32770/postgres',
    },
    {
      label: 'unknown client database',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1:32770/production',
    },
    {
      label: 'same private address and port but different cluster identifier',
      candidate: proof({ systemIdentifier: '7900123456789019999' }),
    },
    {
      label: 'same cluster identifier but different native server address',
      candidate: proof({ host: '172.17.0.3' }),
    },
    {
      label: 'same cluster identifier but different native server port',
      candidate: proof({ port: 5433 }),
    },
    { label: 'wrong database name', candidate: proof({ database: 'other' }) },
    {
      label: 'same database name but different database OID',
      candidate: proof({ databaseOid: '16384' }),
    },
    {
      label: 'wrong database owner name',
      candidate: proof({ databaseOwner: 'other' }),
    },
    { label: 'wrong database owner OID', candidate: proof({ ownerOid: '11' }) },
    {
      label: 'different owner and actor OIDs even under same name',
      candidate: proof({ ownerOid: '11', actorOid: '11' }),
    },
    { label: 'wrong actor', candidate: proof({ actor: 'stdu_runtime' }) },
    { label: 'missing owner reference marker', reference: proof({}, []) },
    { label: 'missing admin marker', candidate: proof({}, []) },
    {
      label: 'wrong owner reference marker',
      reference: proof({}, [{ payload: 'different' }]),
    },
    {
      label: 'wrong admin marker',
      candidate: proof({}, [{ payload: 'different' }]),
    },
    {
      label: 'extra admin marker row',
      candidate: proof({}, [...marker, { payload: 'unexpected' }]),
    },
    {
      label: 'both connections missing native IP',
      reference: proof({ host: null }),
      candidate: proof({ host: null }),
    },
    {
      label: 'both connections invalid native address',
      reference: proof({ host: 'not-an-ip' }),
      candidate: proof({ host: 'not-an-ip' }),
    },
    {
      label: 'both connections invalid native port',
      reference: proof({ port: null }),
      candidate: proof({ port: null }),
    },
    {
      label: 'both connections missing cluster identity',
      reference: proof({ systemIdentifier: '' }),
      candidate: proof({ systemIdentifier: '' }),
    },
    {
      label: 'both connections on incorrect database despite client URL',
      reference: proof({ database: 'other' }),
      candidate: proof({ database: 'other' }),
    },
    { label: 'query host override', url: `${mappedUrl}?host=172.17.0.2` },
    { label: 'query port override', url: `${mappedUrl}?port=5432` },
    {
      label: 'query database override',
      url: `${mappedUrl}?database=production`,
    },
    {
      label: 'even benign query options are not part of the verified URL',
      url: `${mappedUrl}?application_name=other`,
    },
    { label: 'URL fragment', url: `${mappedUrl}#other` },
    { label: 'empty URL query', url: `${mappedUrl}?` },
    { label: 'empty URL fragment', url: `${mappedUrl}#` },
    {
      label: 'low privileged client port',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1:80/postgres',
    },
    {
      label: 'boundary non-high client port',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1:1024/postgres',
    },
    {
      label: 'zero client port',
      url: 'postgresql://postgres:synthetic-only@127.0.0.1:0/postgres',
    },
  ];
  it.each(negatives)(
    'rejects $label before CREATE DATABASE',
    async ({ url, reference, candidate }) => {
      const create = vi.fn(async () => {});
      await expect(
        createRoleAuditChildAfterProof(
          url ?? mappedUrl,
          reference ?? proof(),
          candidate ?? proof(),
          create,
        ),
      ).rejects.toThrow();
      expect(create).not.toHaveBeenCalled();
    },
  );
});
