// Test-only JavaScript helper declarations for strict TypeScript runtime tests.
import type { Client } from 'pg';

export type Cat03PermissionRow = Readonly<{
  id: string;
  code: string;
  description: string;
}>;

export const cat03PermissionRows: readonly Cat03PermissionRow[];
export const cat03PermissionCodes: readonly string[];
export function assertCat03ContractCodes(contract: {
  newPermissions: readonly string[];
}): void;
export function assertCat03PermissionRegistration(
  rows: readonly Cat03PermissionRow[],
  database: string,
): void;
export function assertCat03ProtectedMigrationSnapshot(
  baseline: Readonly<{
    permission: readonly Cat03PermissionRow[];
    [key: string]: unknown;
  }>,
  after: Readonly<{
    permission: readonly Cat03PermissionRow[];
    [key: string]: unknown;
  }>,
  priorAdditiveCodes: readonly string[],
  database: string,
): void;
export function assertCat03PermissionRegistrationInDb(
  client: Pick<Client, 'query'>,
  database: string,
): Promise<void>;

export function assertCat03InactiveRuntimeGateInDb(
  client: Pick<Client, 'query'>,
  database: string,
  syntheticOwnerId?: string,
): Promise<void>;
