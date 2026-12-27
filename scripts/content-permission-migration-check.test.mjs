import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  assertContentPermissionCodes,
  assertContentPermissionRegistrationInDb,
  assertProtectedMigrationSnapshot,
  contentPermissionRows,
} from '../apps/api/scripts/content-permission-migration-check.mjs';

const contract = JSON.parse(
  await readFile(
    new URL(
      '../docs/contracts/R1-018-content-rbac-matrix.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const original = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'staff.users.read',
  description: 'Existing permission',
};
const oldAddition = {
  id: '00000000-0000-4000-8000-000000000002',
  code: 'catalog.references.read',
  description: 'Previously accepted permission',
};
const priorCodes = [oldAddition.code];
const baseline = {
  permission: [original],
  role: [{ id: 'legacy-role', name: 'Existing role' }],
  role_permission: [{ role_id: 'legacy-role', permission_id: original.id }],
  user_role: [{ staff_user_id: 'legacy-user', role_id: 'legacy-role' }],
  staff_user: [{ id: 'legacy-user', state: 'ACTIVE' }],
  audit_event: [{ id: 'old-audit', action: 'staff.bootstrap' }],
  file_object: [{ id: 'old-file' }],
  file_version: [{ id: 'old-file-version' }],
};
function fixture() {
  return structuredClone({
    ...baseline,
    permission: [oldAddition, ...contentPermissionRows, original],
  });
}
const assertSnapshot = (after) =>
  assertProtectedMigrationSnapshot(baseline, after, priorCodes, 'synthetic');

describe('R1-018 legacy migration check remains closed', () => {
  it('pins frozen permission codes and accepts exactly the approved additions without altering old rows', () => {
    expect(() => assertContentPermissionCodes(contract)).not.toThrow();
    expect(() => assertSnapshot(fixture())).not.toThrow();
    expect(() =>
      assertContentPermissionCodes({
        ...contract,
        permissions: {
          ...contract.permissions,
          'content.pages.admin': 'unexpected',
        },
      }),
    ).toThrow();
  });
  it.each([
    [
      'extra content permission',
      (after) =>
        after.permission.push({
          id: 'extra',
          code: 'content.pages.admin',
          description: 'unexpected',
        }),
    ],
    [
      'different extra permission',
      (after) =>
        after.permission.push({
          id: 'extra',
          code: 'unrelated.extra',
          description: 'unexpected',
        }),
    ],
    ['missing content permission', (after) => after.permission.splice(1, 1)],
    ['changed content UUID', (after) => (after.permission[1].id = 'other-id')],
    [
      'changed content description',
      (after) => (after.permission[1].description = 'changed description'),
    ],
    [
      'duplicate content row',
      (after) => after.permission.splice(2, 0, { ...after.permission[1] }),
    ],
    ['changed old UUID', (after) => (after.permission.at(-1).id = 'modified')],
    [
      'changed old description',
      (after) => (after.permission.at(-1).description = 'modified'),
    ],
    ['removed legacy grant', (after) => after.role_permission.pop()],
    [
      'automatic content grant',
      (after) =>
        after.role_permission.push({
          role_id: 'legacy-role',
          permission_id: contentPermissionRows[0].id,
        }),
    ],
    ['automatic role', (after) => after.role.push({ id: 'new-role' })],
    [
      'automatic role assignment',
      (after) =>
        after.user_role.push({
          staff_user_id: 'legacy-user',
          role_id: 'new-role',
        }),
    ],
    ['changed old user', (after) => (after.staff_user[0].state = 'BLOCKED')],
    ['changed old audit', (after) => (after.audit_event[0].action = 'other')],
    ['changed old file', (after) => (after.file_object[0].id = 'other')],
  ])('rejects %s', (_name, mutate) => {
    const after = fixture();
    mutate(after);
    expect(() => assertSnapshot(after)).toThrow();
  });
  it('fails the fresh migration check if any new content role_permission is present', async () => {
    const client = {
      query: async (sql) => ({
        rows: sql.includes('FROM role_permission')
          ? [{ role_id: 'legacy-role', code: contentPermissionRows[0].code }]
          : contentPermissionRows,
      }),
    };
    await expect(
      assertContentPermissionRegistrationInDb(client, 'synthetic'),
    ).rejects.toThrow('were granted automatically');
  });
});
