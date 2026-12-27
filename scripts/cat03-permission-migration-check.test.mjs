import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  assertCat03ContractCodes,
  assertCat03InactiveRuntimeGateInDb,
  assertCat03PermissionRegistrationInDb,
  assertCat03ProtectedMigrationSnapshot,
  cat03PermissionRows,
} from '../apps/api/scripts/cat03-permission-migration-check.mjs';

const contract = JSON.parse(
  await readFile(
    new URL(
      '../docs/contracts/proposals/M2-CAT-DOCUMENTS-v2-rbac-audit.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const original = {
  id: 'old-id',
  code: 'staff.users.read',
  description: 'Existing permission',
};
const earlierAddition = {
  id: 'prior-id',
  code: 'catalog.products.documents.write',
  description: 'Previous approved V1 code',
};
const priorCodes = [earlierAddition.code];
const before = {
  permission: [original],
  role: [{ id: 'old-role', name: 'Existing role' }],
  role_permission: [{ role_id: 'old-role', permission_id: original.id }],
  user_role: [{ staff_user_id: 'old-user', role_id: 'old-role' }],
  staff_user: [{ id: 'old-user', state: 'ACTIVE' }],
  audit_event: [{ id: 'old-audit', action: 'staff.bootstrap' }],
  file_object: [{ id: 'old-file' }],
  file_version: [{ id: 'old-file-version' }],
};
function fixture() {
  return structuredClone({
    ...before,
    permission: [earlierAddition, ...cat03PermissionRows, original],
  });
}
const check = (after) =>
  assertCat03ProtectedMigrationSnapshot(before, after, priorCodes, 'synthetic');

describe('CAT-03 B legacy migration checks remain fail-closed', () => {
  it('pins exactly the frozen four and accepts only prior approved additions plus B', () => {
    expect(() => assertCat03ContractCodes(contract)).not.toThrow();
    expect(() => check(fixture())).not.toThrow();
    expect(() =>
      assertCat03ContractCodes({
        ...contract,
        newPermissions: [
          ...contract.newPermissions,
          'catalog.products.documents.v2.extra',
        ],
      }),
    ).toThrow();
    expect(() =>
      assertCat03ContractCodes({
        ...contract,
        newPermissions: contract.newPermissions.slice(1),
      }),
    ).toThrow();
    expect(() =>
      assertCat03ContractCodes({
        ...contract,
        newPermissions: [
          ...contract.newPermissions,
          contract.newPermissions[0],
        ],
      }),
    ).toThrow();
  });
  it.each([
    [
      'unexpected V2 code',
      (a) =>
        a.permission.push({
          id: 'extra',
          code: 'catalog.products.documents.v2.extra',
          description: 'unexpected',
        }),
    ],
    [
      'unexpected V1-like code',
      (a) =>
        a.permission.push({
          id: 'extra',
          code: 'catalog.products.extra',
          description: 'unexpected',
        }),
    ],
    [
      'unexpected unrelated code',
      (a) =>
        a.permission.push({
          id: 'extra',
          code: 'unrelated.extra',
          description: 'unexpected',
        }),
    ],
    ['missing B permission', (a) => a.permission.splice(1, 1)],
    ['wrong B ID', (a) => (a.permission[1].id = 'other-id')],
    [
      'wrong B description',
      (a) => (a.permission[1].description = 'other description'),
    ],
    [
      'duplicate B row',
      (a) => a.permission.splice(2, 0, { ...a.permission[1] }),
    ],
    ['changed old ID', (a) => (a.permission.at(-1).id = 'modified')],
    [
      'changed old description',
      (a) => (a.permission.at(-1).description = 'modified'),
    ],
    ['removed old grant', (a) => a.role_permission.pop()],
    [
      'automatic B grant',
      (a) =>
        a.role_permission.push({
          role_id: 'old-role',
          permission_id: cat03PermissionRows[0].id,
        }),
    ],
    ['automatic role', (a) => a.role.push({ id: 'new-role' })],
    ['changed old role', (a) => (a.role[0].name = 'changed')],
    [
      'automatic role assignment',
      (a) =>
        a.user_role.push({ staff_user_id: 'old-user', role_id: 'new-role' }),
    ],
    ['removed old assignment', (a) => a.user_role.pop()],
    ['changed old user', (a) => (a.staff_user[0].state = 'BLOCKED')],
    ['changed old audit', (a) => (a.audit_event[0].action = 'other')],
    ['changed old file', (a) => (a.file_object[0].id = 'other')],
  ])('rejects %s', (_label, mutate) => {
    const after = fixture();
    mutate(after);
    expect(() => check(after)).toThrow();
  });
  it('fresh DB helper accepts exact approved rows and no grants', async () => {
    const client = {
      query: async (sql) => ({
        rows: sql.includes('FROM role_permission') ? [] : cat03PermissionRows,
      }),
    };
    await expect(
      assertCat03PermissionRegistrationInDb(client, 'synthetic'),
    ).resolves.toBeUndefined();
  });
  it('fresh DB helper rejects automatic grants and incorrect IDs', async () => {
    const grant = {
      query: async (sql) => ({
        rows: sql.includes('FROM role_permission')
          ? [{ role_id: 'old-role', code: cat03PermissionRows[0].code }]
          : cat03PermissionRows,
      }),
    };
    await expect(
      assertCat03PermissionRegistrationInDb(grant, 'synthetic'),
    ).rejects.toThrow('were granted automatically');
    const wrong = {
      query: async () => ({
        rows: [
          { ...cat03PermissionRows[0], id: 'wrong' },
          ...cat03PermissionRows.slice(1),
        ],
      }),
    };
    await expect(
      assertCat03PermissionRegistrationInDb(wrong, 'synthetic'),
    ).rejects.toThrow('expected exactly the four');
  });
});

describe('CAT-03 C keeps the explicit runtime gate inactive by default', () => {
  const inactive = {
    profile_version: 'PDF-PASSIVE-1',
    active: false,
    engine_version: '1.4.7',
    ready_until: null,
    signature_set_fingerprint: null,
    signature_db_date: null,
  };
  function client({
    readiness = [inactive],
    typedCount = 0,
    insertError = Object.assign(new Error('CAT03_POLICY_INACTIVE'), {
      code: '23514',
    }),
  } = {}) {
    return {
      async query(sql) {
        if (sql.includes('catalog_document_policy_readiness'))
          return { rows: readiness };
        if (sql.includes('count(*)')) return { rows: [{ count: typedCount }] };
        if (insertError) throw insertError;
        return { rows: [] };
      },
    };
  }
  it('accepts inactive C without typed rows and exact inactive gate error on canonical INSERT', async () => {
    await expect(
      assertCat03InactiveRuntimeGateInDb(client(), 'synthetic'),
    ).resolves.toBeUndefined();
    await expect(
      assertCat03InactiveRuntimeGateInDb(
        client(),
        'synthetic',
        'synthetic-owner',
      ),
    ).resolves.toBeUndefined();
  });
  it.each([
    ['missing', []],
    ['active', [{ ...inactive, active: true }]],
    ['ready lease', [{ ...inactive, ready_until: new Date() }]],
    [
      'signature fingerprint',
      [{ ...inactive, signature_set_fingerprint: Buffer.alloc(32) }],
    ],
    ['signature date', [{ ...inactive, signature_db_date: new Date() }]],
    ['duplicate', [inactive, inactive]],
  ])('rejects %s readiness rows', async (_label, readiness) => {
    await expect(
      assertCat03InactiveRuntimeGateInDb(client({ readiness }), 'synthetic'),
    ).rejects.toThrow('inactive readiness row');
  });
  it('rejects typed rows and fail-open or wrong gate errors', async () => {
    await expect(
      assertCat03InactiveRuntimeGateInDb(
        client({ typedCount: 1 }),
        'synthetic',
      ),
    ).rejects.toThrow('must not create typed files');
    await expect(
      assertCat03InactiveRuntimeGateInDb(
        client({ insertError: null }),
        'synthetic',
        'synthetic-owner',
      ),
    ).rejects.toThrow();
    await expect(
      assertCat03InactiveRuntimeGateInDb(
        client({
          insertError: Object.assign(new Error('WRONG_REASON'), {
            code: '23514',
          }),
        }),
        'synthetic',
        'synthetic-owner',
      ),
    ).rejects.toThrow();
  });
});
