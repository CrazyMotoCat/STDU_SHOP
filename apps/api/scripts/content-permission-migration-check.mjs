import assert from 'node:assert/strict';

// Independently pin the exact R1-018 migration rows, including IDs and
// descriptions. Do not derive expected rows from the migration under test.
export const contentPermissionRows = Object.freeze(
  [
    {
      id: 'a0180001-0000-4000-8000-000000000003',
      code: 'content.pages.publish',
      description: 'Explicitly publish or withdraw reviewed content',
    },
    {
      id: 'a0180001-0000-4000-8000-000000000001',
      code: 'content.pages.read',
      description: 'Read fixed-template pages and saved draft preview',
    },
    {
      id: 'a0180001-0000-4000-8000-000000000002',
      code: 'content.pages.write',
      description: 'Create and save fixed-template draft revisions',
    },
  ].map(Object.freeze),
);
export const contentPermissionCodes = Object.freeze(
  contentPermissionRows.map(({ code }) => code),
);

export function assertContentPermissionCodes(contract) {
  assert.deepEqual(
    Object.keys(contract.permissions).sort(),
    contentPermissionCodes,
    'R1-018 permission code expectations must match the frozen registry.',
  );
  assert.equal(contract.automaticRoleGrants, false);
}

export function assertContentPermissionRegistration(rows, database) {
  assert.deepEqual(
    rows.filter(({ code }) => contentPermissionCodes.includes(code)),
    contentPermissionRows,
    `${database}: expected exactly the three R1-018 permission rows with their approved IDs and descriptions.`,
  );
}

export function assertProtectedMigrationSnapshot(
  baseline,
  after,
  priorAdditiveCodes,
  database,
) {
  assertContentPermissionRegistration(after.permission, database);
  const allowedAdditions = new Set([
    ...priorAdditiveCodes,
    ...contentPermissionCodes,
  ]);
  // Unknown permission rows remain in the comparison. In particular a new
  // content.* code cannot disappear through a prefix-based filter. Every
  // non-permission table remains untouched in the protected snapshot.
  assert.deepEqual(
    {
      ...after,
      permission: after.permission.filter(
        ({ code }) => !allowedAdditions.has(code),
      ),
    },
    baseline,
    `${database}: R1-002 data changed during catalog migration.`,
  );
}

export async function assertContentPermissionRegistrationInDb(
  client,
  database,
) {
  const { rows } = await client.query(
    `SELECT id::text, code, description FROM permission
     WHERE code = ANY($1::text[]) ORDER BY code`,
    [contentPermissionCodes],
  );
  assertContentPermissionRegistration(rows, database);
  const grants = await client.query(
    `SELECT rp.role_id::text, p.code FROM role_permission rp
     JOIN permission p ON p.id=rp.permission_id
     WHERE p.code=ANY($1::text[]) ORDER BY rp.role_id,p.code`,
    [contentPermissionCodes],
  );
  assert.deepEqual(
    grants.rows,
    [],
    `${database}: R1-018 permissions were granted automatically.`,
  );
}
