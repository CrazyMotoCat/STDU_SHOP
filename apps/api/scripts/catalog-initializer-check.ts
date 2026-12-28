import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import process from 'node:process';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
import {
  CATALOG_PERMISSION_CODES,
  assertAdminInvariants,
} from '../src/permissions/policy.js';
import {
  assertCat03PermissionRegistration,
  cat03PermissionCodes,
  cat03PermissionRows,
} from './cat03-permission-migration-check.mjs';

const apiRoot = process.cwd();
const repoRoot = resolve(apiRoot, '../..');
const require = createRequire(resolve(repoRoot, 'package.json'));
const tsxCli = require.resolve('tsx/cli');
const cliEntry = resolve(apiRoot, 'scripts/catalog-permissions.ts');
const targetId = randomUUID();
const ineligibleId = randomUUID();
const emailTag = randomUUID().replaceAll('-', '').slice(0, 12);
const dbUrl = process.env.STAFF_DATABASE_URL ?? process.env.DATABASE_URL;
assert(dbUrl, 'The owned initializer harness requires DATABASE_URL.');

function cli(args: string[]) {
  return new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }>((resolveResult, reject) => {
    const child = spawn(process.execPath, [tsxCli, cliEntry, ...args], {
      cwd: apiRoot,
      env: {
        ...process.env,
        APP_ENV: 'development',
        DATABASE_URL: dbUrl,
        STAFF_DATABASE_URL: dbUrl,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 20_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolveResult({ code, signal, stdout, stderr, timedOut });
    });
  });
}

async function expectFailure(args: string[], expectedCode: string) {
  const result = await cli(args);
  assert.equal(result.timedOut, false, 'The initializer process timed out.');
  assert.equal(result.code, 1, result.stderr || result.stdout);
  assert.match(result.stderr, new RegExp(expectedCode));
}

async function main() {
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: dbUrl }),
  });
  try {
    const adminRole = await db.role.findUnique({
      where: { code: 'bootstrap-admin' },
      select: { id: true },
    });
    assert(adminRole, 'The isolated migration must create bootstrap-admin.');
    const passwordHash = await new IdentityCrypto().hashPassword(
      'R1-004B isolated initializer fixture password',
      `admin-${emailTag}@example.invalid`,
    );
    await db.staffUser.createMany({
      data: [
        {
          id: targetId,
          email: `admin-${emailTag}@example.invalid`,
          emailNormalized: `admin-${emailTag}@example.invalid`,
          displayName: 'Isolated catalog initializer admin',
          passwordHash,
          passwordChangeRequired: false,
          state: 'ACTIVE',
        },
        {
          id: ineligibleId,
          email: `forced-${emailTag}@example.invalid`,
          emailNormalized: `forced-${emailTag}@example.invalid`,
          displayName: 'Isolated forced change user',
          passwordHash,
          passwordChangeRequired: true,
          state: 'ACTIVE',
        },
      ],
    });
    await db.userRole.createMany({
      data: [
        { staffUserId: targetId, roleId: adminRole.id },
        { staffUserId: ineligibleId, roleId: adminRole.id },
      ],
    });

    const targetArgs = [
      '--target-user-id',
      targetId,
      '--operator',
      'r1-004b-test',
    ];
    await expectFailure(targetArgs, 'OWNER_APPROVAL_REQUIRED');
    await expectFailure(
      [
        '--target-user-id',
        ineligibleId,
        '--owner-approval-ref',
        'R1-004B-TEST',
        '--operator',
        'r1-004b-test',
      ],
      'TARGET_NOT_ELIGIBLE',
    );
    await expectFailure(
      [
        '--target-user-id',
        targetId,
        '--owner-approval-ref',
        'contains spaces',
        '--operator',
        'r1-004b-test',
      ],
      'VALIDATION_ERROR',
    );

    // This harness runs only on the owned fresh migration database. Recognize
    // exact applied A/B ledger entries, not a prefix or the presence of rows.
    const phases = await db.$queryRaw<{ a: boolean; b: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM _prisma_migrations WHERE migration_name='20261227160000_cat03_compat_floor' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS a,
             EXISTS(SELECT 1 FROM _prisma_migrations WHERE migration_name='20261227161000_cat03_document_domain' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS b
    `;
    const phase = phases[0];
    assert(
      phase?.a,
      'CAT-03 acceptance requires the exact applied Stage A migration.',
    );
    const v2Rows = () =>
      db.permission.findMany({
        where: { code: { in: [...cat03PermissionCodes] } },
        select: { id: true, code: true, description: true },
        orderBy: { code: 'asc' },
      });
    const v2Grants = () =>
      db.rolePermission.findMany({
        where: { permission: { code: { in: [...cat03PermissionCodes] } } },
        select: { roleId: true, permissionId: true },
        orderBy: [{ roleId: 'asc' }, { permissionId: 'asc' }],
      });
    if (phase.b) {
      assertCat03PermissionRegistration(
        await v2Rows(),
        'CAT-03 B initializer fixture',
      );
    } else {
      assert.deepEqual(
        await v2Rows(),
        [],
        'Stage A must not register V2 permissions.',
      );
    }
    assert.deepEqual(
      await v2Grants(),
      [],
      'Migration must not grant V2 permissions.',
    );

    const initArgs = [
      '--target-user-id',
      targetId,
      '--owner-approval-ref',
      'R1-004B-TEST',
      '--operator',
      'r1-004b-test',
    ];
    const futurePermissionId = randomUUID();
    await db.permission.create({
      data: {
        id: futurePermissionId,
        code: 'catalog.future.write',
        description: 'Test only.',
      },
    });
    await expectFailure(
      [
        ...targetArgs.slice(0, 2),
        '--owner-approval-ref',
        'R1-004B-TEST',
        ...targetArgs.slice(2),
      ],
      'DEPENDENCY_UNAVAILABLE',
    );
    await db.permission.delete({ where: { id: futurePermissionId } });

    const unknownV2Id = randomUUID();
    await db.permission.create({
      data: {
        id: unknownV2Id,
        code: 'catalog.products.documents.v2.future',
        description: 'Synthetic unexpected permission.',
      },
    });
    try {
      await expectFailure(initArgs, 'DEPENDENCY_UNAVAILABLE');
    } finally {
      await db.permission.delete({ where: { id: unknownV2Id } });
    }

    // Exact approved partition may be absent only at A; a partial set is
    // never accepted. B also rejects incorrect physical registration pins.
    const v2Pin = cat03PermissionRows[0];
    assert(v2Pin);
    if (phase.b) {
      const row = await db.permission.findUniqueOrThrow({
        where: { id: v2Pin.id },
      });
      await db.permission.delete({ where: { id: row.id } });
      try {
        await expectFailure(initArgs, 'DEPENDENCY_UNAVAILABLE');
      } finally {
        await db.permission.create({ data: row });
      }
      const wrongId = randomUUID();
      await db.permission.update({
        where: { id: row.id },
        data: { id: wrongId },
      });
      try {
        await expectFailure(initArgs, 'DEPENDENCY_UNAVAILABLE');
      } finally {
        await db.permission.update({
          where: { id: wrongId },
          data: { id: row.id },
        });
      }
      await db.permission.update({
        where: { id: row.id },
        data: { description: 'Synthetic invalid description.' },
      });
      try {
        await expectFailure(initArgs, 'DEPENDENCY_UNAVAILABLE');
      } finally {
        await db.permission.update({
          where: { id: row.id },
          data: { description: row.description },
        });
      }
      assertCat03PermissionRegistration(
        await v2Rows(),
        'Restored CAT-03 B fixture',
      );
    } else {
      await db.permission.create({ data: { ...v2Pin } });
      try {
        await expectFailure(initArgs, 'DEPENDENCY_UNAVAILABLE');
      } finally {
        await db.permission.delete({ where: { id: v2Pin.id } });
      }
      assert.deepEqual(await v2Rows(), []);
    }
    assert.deepEqual(
      await v2Grants(),
      [],
      'Failed registry checks must not grant V2 permissions.',
    );
    assert.equal(
      await db.role.count({
        where: { code: { startsWith: 'catalog-bootstrap-' } },
      }),
      0,
      'Failed registry checks must not create V1 roles.',
    );

    // A separate synthetic V2 role must not block V1 initialization or be
    // inherited by the V1 target. Direct owner writes are fixture-only,
    // never execution of the approved V2 initializer against real data.
    const v2Role = phase.b
      ? await db.role.create({
          data: {
            id: randomUUID(),
            code: `cat03-test-v2-${emailTag}`,
            name: 'Isolated V2 grant fixture',
            state: 'ACTIVE',
          },
        })
      : null;
    if (v2Role) {
      await db.rolePermission.createMany({
        data: cat03PermissionRows.map(({ id }) => ({
          roleId: v2Role.id,
          permissionId: id,
        })),
      });
      await db.userRole.create({
        data: { roleId: v2Role.id, staffUserId: ineligibleId },
      });
    }
    const v2GrantsBefore = await v2Grants();
    assert.equal(v2GrantsBefore.length, phase.b ? 4 : 0);
    const v2AssignmentsBefore = v2Role
      ? await db.userRole.findMany({ where: { roleId: v2Role.id } })
      : [];
    if (v2Role) assert.equal(v2AssignmentsBefore.length, 1);

    await db.$executeRawUnsafe(`CREATE FUNCTION fail_catalog_initializer_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'catalog.permissions.initialized' AND NEW.outcome = 'SUCCESS' THEN
          RAISE EXCEPTION 'controlled catalog initializer audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER fail_catalog_initializer_audit
      BEFORE INSERT ON audit_event FOR EACH ROW
      EXECUTE FUNCTION fail_catalog_initializer_audit()`);
    await expectFailure(
      [
        ...targetArgs.slice(0, 2),
        '--owner-approval-ref',
        'R1-004B-TEST',
        ...targetArgs.slice(2),
      ],
      'INTERNAL_ERROR',
    );
    await db.$executeRawUnsafe(
      `DROP TRIGGER fail_catalog_initializer_audit ON audit_event`,
    );
    await db.$executeRawUnsafe(
      `DROP FUNCTION fail_catalog_initializer_audit()`,
    );
    assert.equal(
      await db.role.count({
        where: { code: { startsWith: 'catalog-bootstrap-' } },
      }),
      0,
      'Role creation must roll back when success audit fails.',
    );
    assert.equal(
      await db.userRole.count({
        where: {
          staffUserId: targetId,
          role: { code: { startsWith: 'catalog-bootstrap-' } },
        },
      }),
      0,
      'User assignment must roll back when success audit fails.',
    );

    const concurrent = await Promise.all([cli(initArgs), cli(initArgs)]);
    assert(concurrent.every((result) => !result.timedOut));
    assert.deepEqual(
      concurrent.map((result) => result.code).sort(),
      [0, 1],
      concurrent.map((result) => result.stderr || result.stdout).join('\n'),
    );
    const successful = concurrent.find((result) => result.code === 0)!;
    const rejected = concurrent.find((result) => result.code === 1)!;
    assert.match(rejected.stderr, /INITIAL_GRANT_ALREADY_USED/);
    const roleId = /roleId=([0-9a-f-]{36})/.exec(successful.stdout)?.[1];
    assert(roleId, 'Successful command must identify the created role.');

    const role = await db.role.findUnique({
      where: { id: roleId },
      include: {
        permissions: { include: { permission: true } },
        assignments: true,
      },
    });
    assert(role);
    assert.equal(role.code.startsWith('catalog-bootstrap-'), true);
    assert.deepEqual(
      role.permissions.map(({ permission }) => permission.code).sort(),
      [...CATALOG_PERMISSION_CODES].sort(),
    );
    assert.deepEqual(
      role.assignments.map(({ staffUserId }) => staffUserId),
      [targetId],
    );
    assert.equal(
      await db.rolePermission.count({
        where: {
          role: { code: 'bootstrap-admin' },
          permission: { code: { startsWith: 'catalog.' } },
        },
      }),
      0,
      'The pre-existing bootstrap role must remain unchanged.',
    );

    const rows = await db.$queryRaw<{ code: string }[]>`
      SELECT DISTINCT p.code FROM user_role ur
      JOIN role r ON r.id=ur.role_id AND r.state='ACTIVE'
      JOIN role_permission rp ON rp.role_id=r.id
      JOIN permission p ON p.id=rp.permission_id
      WHERE ur.staff_user_id=${targetId}::uuid ORDER BY p.code
    `;
    const targetPermissions = rows.map(({ code }) => code);
    for (const code of CATALOG_PERMISSION_CODES)
      assert(targetPermissions.includes(code));
    assert(
      !targetPermissions.some((code) => cat03PermissionCodes.includes(code)),
    );
    assert.deepEqual(
      await v2Grants(),
      v2GrantsBefore,
      'V1 initialization must preserve and never add or inherit V2 grants.',
    );
    if (v2Role) {
      assert.deepEqual(
        await db.userRole.findMany({ where: { roleId: v2Role.id } }),
        v2AssignmentsBefore,
      );
      assert.deepEqual(
        await db.role.findUnique({ where: { id: v2Role.id } }),
        v2Role,
      );
      assertCat03PermissionRegistration(
        await v2Rows(),
        'Final CAT-03 B fixture',
      );
    }
    console.log(
      `PASS CAT-03 ${phase.b ? 'B exact four: unknown/partial/wrong pins rejected; separate V2 grants preserved' : 'A no V2 registration: unknown/partial rejected'}; V1 grants exactly 12 only.`,
    );
    await assertAdminInvariants(db as never);

    const outcomes = await db.auditEvent.findMany({
      where: { action: 'catalog.permissions.initialized' },
      orderBy: { occurredAt: 'asc' },
      select: {
        outcome: true,
        reasonCode: true,
        entityType: true,
        changes: true,
      },
    });
    assert.equal(
      outcomes.filter(({ outcome }) => outcome === 'SUCCESS').length,
      1,
      'Exactly one concurrent initializer may commit a success.',
    );
    assert(
      outcomes.some(
        ({ reasonCode }) => reasonCode === 'OWNER_APPROVAL_REQUIRED',
      ),
    );
    assert(
      outcomes.some(({ reasonCode }) => reasonCode === 'TARGET_NOT_ELIGIBLE'),
    );
    assert(
      outcomes.some(({ reasonCode }) => reasonCode === 'VALIDATION_ERROR'),
    );
    assert(
      outcomes.some(
        ({ reasonCode }) => reasonCode === 'DEPENDENCY_UNAVAILABLE',
      ),
    );
    assert(outcomes.some(({ reasonCode }) => reasonCode === 'INTERNAL_ERROR'));
    assert(
      outcomes.some(
        ({ reasonCode }) => reasonCode === 'INITIAL_GRANT_ALREADY_USED',
      ),
    );
    const success = outcomes.find(({ outcome }) => outcome === 'SUCCESS');
    assert.equal(success?.entityType, 'Role');
    assert.equal(
      (success?.changes as { approvalReference?: string }).approvalReference,
      'R1-004B-TEST',
    );
    console.log(
      'PASS isolated catalog permission initializer: validation, eligibility, fail-closed registry, audit rollback, exact role grant, preserved admin role, and concurrent one-time execution.',
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.stack : 'Initializer harness failed.',
  );
  process.exitCode = 1;
});
