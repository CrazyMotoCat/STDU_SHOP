import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { exactDocumentRegistration } from '../permissions/catalog-document-registry.js';
import { createAuditEvent } from '../audit/audit.service.js';
import { usableCredential } from '../identity/crypto.js';
import { StaffError } from '../identity/errors.js';
import {
  acquireAdminInvariantLock,
  assertAdminInvariants,
  CATALOG_DOCUMENT_PERMISSION_CODES,
  effectivePermissions,
  lockStaffSessionRows,
  lockStaffUserRows,
} from '../permissions/policy.js';

type InitCode =
  | 'OWNER_APPROVAL_REQUIRED'
  | 'INITIAL_GRANT_ALREADY_USED'
  | 'TARGET_NOT_ELIGIBLE'
  | 'LAST_ADMIN_REQUIRED'
  | 'VALIDATION_ERROR'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'AUDIT_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class CatalogDocumentPermissionInitError extends Error {
  constructor(readonly code: InitCode) {
    super(code);
    this.name = 'CatalogDocumentPermissionInitError';
  }
}

const denyCodes = new Set<InitCode>([
  'OWNER_APPROVAL_REQUIRED',
  'INITIAL_GRANT_ALREADY_USED',
  'TARGET_NOT_ELIGIBLE',
  'LAST_ADMIN_REQUIRED',
  'VALIDATION_ERROR',
]);
const permissions = [
  'staff.roles.read',
  'staff.roles.write',
  'staff.roles.permissions.write',
  'staff.roles.assign',
] as const;
const action = 'catalog.document.permissions_initialized';
const opaque = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CatalogDocumentInitializerInput {
  targetUserId: string;
  expectedTargetRef: string;
  expectedEndpoint: string;
  expectedDatabase: string;
  expectedRole: string;
  ownerApprovalReference: string;
  operatorLabel: string;
}

interface ExpectedIdentity {
  address: string;
  port: number;
  database: string;
  role: string;
  tlsRequired: boolean;
}

export function parseCatalogDocumentInitializerArgs(
  args: string[],
): CatalogDocumentInitializerInput {
  const keys = new Map([
    ['--target-user-id', 'targetUserId'],
    ['--expected-target-ref', 'expectedTargetRef'],
    ['--expected-endpoint', 'expectedEndpoint'],
    ['--expected-database', 'expectedDatabase'],
    ['--expected-role', 'expectedRole'],
    ['--owner-approval-ref', 'ownerApprovalReference'],
    ['--operator', 'operatorLabel'],
  ] as const);
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = keys.get(args[i] as Parameters<typeof keys.get>[0]);
    const v = args[i + 1];
    if (!key || values.has(key) || !v || v.startsWith('--'))
      throw new CatalogDocumentPermissionInitError('VALIDATION_ERROR');
    values.set(key, v);
  }
  if (!values.get('ownerApprovalReference'))
    throw new CatalogDocumentPermissionInitError('OWNER_APPROVAL_REQUIRED');
  if (values.size !== keys.size)
    throw new CatalogDocumentPermissionInitError('VALIDATION_ERROR');
  const input = Object.fromEntries(
    values,
  ) as unknown as CatalogDocumentInitializerInput;
  if (
    !uuid.test(input.targetUserId) ||
    !opaque.test(input.expectedTargetRef) ||
    !opaque.test(input.ownerApprovalReference) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(input.operatorLabel) ||
    !/^[A-Za-z0-9_.-]{1,63}$/.test(input.expectedDatabase) ||
    input.expectedRole !== 'stdu_runtime'
  )
    throw new CatalogDocumentPermissionInitError('VALIDATION_ERROR');
  input.targetUserId = input.targetUserId.toLowerCase();
  return input;
}

// Validate independently verified deployment reference and the *direct*
// configured endpoint/DB/role before any DB access. Never print the DSN.
// For remote connections allow only authenticated TLS with hostname
// verification and a single unambiguous resolved server address.
export async function resolveCatalogDocumentInitializerIdentity(
  input: CatalogDocumentInitializerInput,
  env: NodeJS.ProcessEnv,
): Promise<{ connectionString: string; identity: ExpectedIdentity }> {
  if (
    env.STDU_CAT03_TARGET_REF !== input.expectedTargetRef ||
    env.PGOPTIONS ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
  const dsn = env.STAFF_DATABASE_URL ?? env.DATABASE_URL;
  if (!dsn)
    throw new CatalogDocumentPermissionInitError('DEPENDENCY_UNAVAILABLE');
  try {
    const url = new URL(dsn);
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hash ||
      decodeURIComponent(url.username) !== input.expectedRole ||
      decodeURIComponent(url.pathname.slice(1)) !== input.expectedDatabase ||
      !url.hostname ||
      !url.password
    )
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    const host = url.hostname;
    const port = Number(url.port || 5432);
    const endpoint = host + ':' + String(port);
    if (
      endpoint !== input.expectedEndpoint ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    const rawHost = host.replace(/^\[|\]$/g, '');
    // No ambiguous local alias/socket/pooler or connection-string overriding keys.
    const options = [...url.searchParams.entries()];
    if (options.some(([k]) => k !== 'sslmode') || options.length > 1)
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    const loopback = rawHost === '127.0.0.1' || rawHost === '::1';
    if (
      loopback &&
      options.length &&
      url.searchParams.get('sslmode') !== 'disable'
    )
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    if (!loopback && url.searchParams.get('sslmode') !== 'verify-full')
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    if (rawHost.toLowerCase() === 'localhost')
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    const addresses = isIP(rawHost)
      ? [rawHost]
      : (await lookup(rawHost, { all: true, verbatim: true })).map(
          ({ address }) => address,
        );
    const unique = [...new Set(addresses)];
    if (unique.length !== 1)
      throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
    return {
      connectionString: dsn,
      identity: {
        address: unique[0]!,
        port,
        database: input.expectedDatabase,
        role: input.expectedRole,
        tlsRequired: !loopback,
      },
    };
  } catch (error) {
    if (error instanceof CatalogDocumentPermissionInitError) throw error;
    throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
  }
}

async function assertDatabaseIdentity(
  tx: Prisma.TransactionClient,
  expected: ExpectedIdentity,
) {
  const rows = await tx.$queryRaw<
    {
      database: string;
      role: string;
      addressMatches: boolean;
      port: number;
      tls: boolean;
      restricted: boolean;
    }[]
  >`
    SELECT current_database()::text AS database,current_user::text AS role,
      (inet_server_addr()=${expected.address}::inet) AS "addressMatches", inet_server_port() AS port,
      COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false) AS tls,
      EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND NOT rolcreatedb
        AND NOT rolcreaterole AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls
        AND current_user=session_user AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid OR roleid=pg_roles.oid)) AS restricted
  `;
  const got = rows[0];
  if (
    !got ||
    got.database !== expected.database ||
    got.role !== expected.role ||
    got.addressMatches !== true ||
    got.port !== expected.port ||
    got.restricted !== true ||
    (expected.tlsRequired && !got.tls)
  )
    throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
}

async function writeFailure(
  db: PrismaClient,
  expected: ExpectedIdentity,
  input: CatalogDocumentInitializerInput,
  requestId: string,
  code: InitCode,
) {
  try {
    await db.$transaction(async (tx) => {
      await assertDatabaseIdentity(tx, expected);
      await createAuditEvent(tx, {
        actorKind: 'OPERATOR',
        operatorLabel: input.operatorLabel,
        action,
        outcome: denyCodes.has(code) ? 'DENIED' : 'FAILURE',
        reasonCode:
          code === 'INITIAL_GRANT_ALREADY_USED'
            ? 'INVALID_STATE_TRANSITION'
            : code === 'TARGET_NOT_ELIGIBLE' ||
                code === 'LAST_ADMIN_REQUIRED' ||
                code === 'OWNER_APPROVAL_REQUIRED'
              ? 'FORBIDDEN'
              : code,
        requestId,
      });
    });
  } catch {
    throw new CatalogDocumentPermissionInitError('AUDIT_UNAVAILABLE');
  }
}

// Explicit offline operator command, never application startup, grant seed or
// HTTP endpoint. Verification is required on the same connection/transaction
// before any potential business write and on the separate denial transaction.
async function initializeCatalogDocumentPermissions(
  db: PrismaClient,
  input: CatalogDocumentInitializerInput,
  expected: ExpectedIdentity,
) {
  const requestId = randomUUID();
  let identityVerified = false;
  try {
    return await db.$transaction(
      async (tx) => {
        await assertDatabaseIdentity(tx, expected);
        identityVerified = true;
        await acquireAdminInvariantLock(tx);
        await assertAdminInvariants(tx);
        const registry = await tx.permission.findMany({
          where: { code: { startsWith: 'catalog.products.documents.v2.' } },
          select: { id: true, code: true, description: true },
          orderBy: { code: 'asc' },
        });
        const expectedCodes = [...CATALOG_DOCUMENT_PERMISSION_CODES].sort();
        if (
          !exactDocumentRegistration(registry) ||
          registry.length !== expectedCodes.length ||
          registry.some(({ code }, i) => code !== expectedCodes[i])
        )
          throw new CatalogDocumentPermissionInitError(
            'DEPENDENCY_UNAVAILABLE',
          );
        if (
          (await tx.auditEvent.count({
            where: { action, outcome: 'SUCCESS' },
          })) ||
          (await tx.rolePermission.count({
            where: { permissionId: { in: registry.map(({ id }) => id) } },
          }))
        )
          throw new CatalogDocumentPermissionInitError(
            'INITIAL_GRANT_ALREADY_USED',
          );
        await lockStaffUserRows(tx, [input.targetUserId]);
        await lockStaffSessionRows(tx, [input.targetUserId]);
        const target = await tx.staffUser.findUnique({
          where: { id: input.targetUserId },
          select: {
            id: true,
            state: true,
            passwordHash: true,
            passwordChangeRequired: true,
          },
        });
        if (
          !target ||
          target.state !== 'ACTIVE' ||
          target.passwordChangeRequired ||
          !usableCredential(target.passwordHash, target.passwordChangeRequired)
        )
          throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
        const current = await effectivePermissions(tx, target.id);
        if (permissions.some((code) => !current.includes(code)))
          throw new CatalogDocumentPermissionInitError('TARGET_NOT_ELIGIBLE');
        const roleId = randomUUID();
        const roleCode = `cat03-bootstrap-${requestId}`;
        await tx.role.create({
          data: {
            id: roleId,
            code: roleCode,
            name: `Catalog document permissions ${requestId.slice(0, 8)}`,
            state: 'ACTIVE',
          },
        });
        await tx.rolePermission.createMany({
          data: registry.map(({ id }) => ({ roleId, permissionId: id })),
        });
        await tx.userRole.create({ data: { staffUserId: target.id, roleId } });
        // Native timestamptz DB clock, never a JS Date roundtrip. Use one
        // sampled instant across user invalidation and all session revocations.
        const invalidated = await tx.$queryRaw<
          { version: number; revokedCount: number }[]
        >`
          WITH decision AS MATERIALIZED(SELECT clock_timestamp() AS now),
          updated AS (
            UPDATE staff_user u SET version=u.version+1, auth_version=u.auth_version+1, updated_at=decision.now
            FROM decision WHERE u.id=${target.id}::uuid RETURNING u.version
          ),
          revoked AS (
            UPDATE staff_session s SET revoked_at=decision.now, revocation_reason='ROLE_ASSIGNED'
            FROM decision WHERE s.staff_user_id=${target.id}::uuid AND s.revoked_at IS NULL RETURNING s.id
          )
          SELECT updated.version, (SELECT count(*)::integer FROM revoked) AS "revokedCount" FROM updated
        `;
        const updated = invalidated[0];
        if (!updated)
          throw new CatalogDocumentPermissionInitError(
            'DEPENDENCY_UNAVAILABLE',
          );
        await assertAdminInvariants(tx);
        try {
          await createAuditEvent(tx, {
            actorKind: 'OPERATOR',
            operatorLabel: input.operatorLabel,
            action,
            entityType: 'Role',
            entityId: roleId,
            outcome: 'SUCCESS',
            reasonCode: 'OWNER_APPROVED',
            requestId,
            changes: {
              targetUserId: target.id,
              roleId,
              permissions: [...CATALOG_DOCUMENT_PERMISSION_CODES],
              approvalRefSha256: createHash('sha256')
                .update(input.ownerApprovalReference, 'utf8')
                .digest('hex'),
              version: updated.version,
              revokedSessionCount: updated.revokedCount,
            },
          });
          if (updated.revokedCount > 0)
            await createAuditEvent(tx, {
              actorKind: 'OPERATOR',
              operatorLabel: input.operatorLabel,
              action: 'staff.sessions.revoked',
              entityType: 'StaffUser',
              entityId: target.id,
              outcome: 'SUCCESS',
              reasonCode: 'ROLE_ASSIGNED',
              requestId,
              changes: { targetUserId: target.id, count: updated.revokedCount },
            });
        } catch {
          throw new CatalogDocumentPermissionInitError('AUDIT_UNAVAILABLE');
        }
        return { requestId, roleId, roleCode, targetUserId: target.id };
      },
      { isolationLevel: 'ReadCommitted' },
    );
  } catch (error) {
    const code =
      error instanceof CatalogDocumentPermissionInitError
        ? error.code
        : error instanceof StaffError && error.code === 'LAST_ADMIN_REQUIRED'
          ? 'LAST_ADMIN_REQUIRED'
          : 'INTERNAL_ERROR';
    // Never leave any audit or mutation on an unverified/mismatched database.
    if (identityVerified)
      await writeFailure(db, expected, input, requestId, code);
    throw new CatalogDocumentPermissionInitError(code);
  }
}

export async function runCatalogDocumentPermissionCli(args: string[]) {
  const input = parseCatalogDocumentInitializerArgs(args);
  const { connectionString, identity } =
    await resolveCatalogDocumentInitializerIdentity(input, process.env);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const result = await initializeCatalogDocumentPermissions(
      db,
      input,
      identity,
    );
    console.log(
      `Catalog document permissions initialized. targetUserId=${result.targetUserId} roleId=${result.roleId} requestId=${result.requestId}`,
    );
  } finally {
    await db.$disconnect();
  }
}
