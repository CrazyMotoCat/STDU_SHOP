import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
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
