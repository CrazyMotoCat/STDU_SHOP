import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Independently pin every registered B migration row. These values must not
// come from the migration or the runtime registry under test.
export const cat03PermissionRows = Object.freeze(
  [
    {
      id: 'ca730003-0000-4000-8000-000000000003',
      code: 'catalog.products.documents.v2.approve',
      description: 'Explicitly attest exact rights in V2 publication',
    },
    {
      id: 'ca730003-0000-4000-8000-000000000001',
      code: 'catalog.products.documents.v2.read',
      description:
        'Read scoped typed catalog document metadata and eligible bytes',
    },
    {
      id: 'ca730003-0000-4000-8000-000000000004',
      code: 'catalog.products.documents.v2.revoke',
      description: 'Terminally revoke typed catalog document',
    },
    {
      id: 'ca730003-0000-4000-8000-000000000002',
      code: 'catalog.products.documents.v2.write',
      description: 'Upload and replace typed draft documents',
    },
  ].map(Object.freeze),
);
export const cat03PermissionCodes = Object.freeze(
  cat03PermissionRows.map(({ code }) => code),
);

export function assertCat03ContractCodes(contract) {
  assert.deepEqual(
    [...contract.newPermissions].sort(),
    cat03PermissionCodes,
    'CAT-03 B permission expectations must match the frozen four-code registry.',
  );
}

export function assertCat03PermissionRegistration(rows, database) {
  assert.deepEqual(
    rows.filter(({ code }) => cat03PermissionCodes.includes(code)),
    cat03PermissionRows,
    `${database}: expected exactly the four CAT-03 B permission rows with their approved IDs and descriptions.`,
  );
}

export function assertCat03ProtectedMigrationSnapshot(
  baseline,
  after,
  priorAdditiveCodes,
  database,
) {
  assertCat03PermissionRegistration(after.permission, database);
  const allowedAdditions = new Set([
    ...priorAdditiveCodes,
    ...cat03PermissionCodes,
  ]);
  // Only previously approved exact codes and the four new exact codes may be
  // excluded. A new arbitrary catalog.* or V2 code remains in the comparison.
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

export async function assertCat03PermissionRegistrationInDb(client, database) {
  const { rows } = await client.query(
    `SELECT id::text,code,description FROM permission
     WHERE code=ANY($1::text[]) ORDER BY code`,
    [cat03PermissionCodes],
  );
  assertCat03PermissionRegistration(rows, database);
  const grants = await client.query(
    `SELECT rp.role_id::text,p.code FROM role_permission rp
     JOIN permission p ON rp.permission_id=p.id
     WHERE p.code=ANY($1::text[]) ORDER BY rp.role_id,p.code`,
    [cat03PermissionCodes],
  );
  assert.deepEqual(
    grants.rows,
    [],
    `${database}: CAT-03 B permissions were granted automatically.`,
  );
}

// C is tested only after its exact applied migration ledger. Default readiness
// remains inactive: neither a successful migration nor ordinary app startup
// creates typed assets or a scanner lease. A populated disposable legacy
// fixture can also exercise the actual gate on a canonical typed INSERT.
export async function assertCat03InactiveRuntimeGateInDb(
  client,
  database,
  syntheticOwnerId,
) {
  const { rows } = await client.query(
    `SELECT profile_version,active,engine_version,ready_until,
       signature_set_fingerprint,signature_db_date
     FROM catalog_document_policy_readiness ORDER BY profile_version`,
  );
  assert.deepEqual(
    rows,
    [
      {
        profile_version: 'PDF-PASSIVE-1',
        active: false,
        engine_version: '1.4.7',
        ready_until: null,
        signature_set_fingerprint: null,
        signature_db_date: null,
      },
    ],
    `${database}: CAT-03 C must preserve the exact inactive readiness row.`,
  );
  const countTyped = () =>
    client.query(
      "SELECT count(*)::int AS count FROM file_object WHERE purpose='CATALOG_DOCUMENT'",
    );
  assert.deepEqual(
    (await countTyped()).rows,
    [{ count: 0 }],
    `${database}: CAT-03 C migration/startup must not create typed files.`,
  );
  if (syntheticOwnerId !== undefined) {
    const id = randomUUID();
    await assert.rejects(
      client.query(
        `INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state,purpose)
         VALUES($1,$2,$3,'PRIVATE','ACTIVE','CATALOG_DOCUMENT')`,
        [id, syntheticOwnerId, `document-${id}.pdf`],
      ),
      (error) =>
        error?.code === '23514' && error?.message === 'CAT03_POLICY_INACTIVE',
      `${database}: canonical typed file must fail the exact inactive C runtime gate.`,
    );
    assert.deepEqual((await countTyped()).rows, [{ count: 0 }]);
  }
}
