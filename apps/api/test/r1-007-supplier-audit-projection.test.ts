import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { supplierAuditActions } from '../src/suppliers/supplier-page-keys.js';

it('A02 supplier projection admits exactly the FROZEN R1-007 action/entity pairs', () => {
  const registry = JSON.parse(
    readFileSync(
      new URL(
        '../../../docs/contracts/R1-007-supplier-audit-registry.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { events: Record<string, { entity: string }> };
  const frozen = Object.entries(registry.events)
    .flatMap(([action, spec]) =>
      spec.entity.split('|').map((entity) => entity + ':' + action),
    )
    .sort();
  const actual = Object.entries(supplierAuditActions)
    .flatMap(([entity, actions]) =>
      actions.map((action) => entity + ':' + action),
    )
    .sort();
  expect(actual).toEqual(frozen);
});
