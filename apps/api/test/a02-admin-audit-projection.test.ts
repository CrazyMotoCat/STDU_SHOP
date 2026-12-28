import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_ENTITY_TYPES,
} from '../src/audit/admin-audit-projection.js';

describe('A02 frozen administrative audit projection', () => {
  it('pins exactly the 21 R1-002 actions and seven entity types + null, never the composed domain registry', async () => {
    const [registry, api] = await Promise.all([
      readFile(
        new URL(
          '../../../docs/contracts/R1-002-audit-registry.json',
          import.meta.url,
        ),
        'utf8',
      ).then(JSON.parse),
      readFile(
        new URL(
          '../../../docs/contracts/R1-002-staff.openapi.json',
          import.meta.url,
        ),
        'utf8',
      ).then(JSON.parse),
    ]);
    expect(ADMIN_AUDIT_ACTIONS).toEqual(Object.keys(registry.actions));
    expect(ADMIN_AUDIT_ACTIONS).toEqual(
      api.components.schemas.AuditEvent.properties.action.enum,
    );
    expect([...ADMIN_AUDIT_ENTITY_TYPES, null]).toEqual(
      api.components.schemas.AuditEvent.properties.entityType.enum,
    );
    expect(new Set(ADMIN_AUDIT_ACTIONS).size).toBe(21);
    expect(new Set(ADMIN_AUDIT_ENTITY_TYPES).size).toBe(7);
  });
});
