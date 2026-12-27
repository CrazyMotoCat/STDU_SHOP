import assert from 'node:assert/strict';
import { compareOpenApi, readJson } from './openapi-contract.mjs';
import {
  loadContentContract,
  verifyContentContract,
  verifyCandidateHashes,
} from '../docs/contracts/check-R1-018.mjs';
import { CONTENT_AUDIT_ACTIONS } from '../apps/api/src/audit/content-compat.ts';

// Run after pnpm contract:check. Frozen bytes/approval stay locked by the
// existing verifier; compare the actual generated legacy OpenAPI and approved
// additive enum, not a rewritten old contract or a reblessed hash.
const content = await loadContentContract();
verifyContentContract(content);
const profile = await verifyCandidateHashes(content.manifest);
const frozen = await readJson('docs/contracts/R1-002-staff.openapi.json');
const generated = await readJson(
  '.local/contracts/generated-staff.openapi.json',
);
const priorFiles = [
  'docs/contracts/R1-007-supplier-rbac-matrix.json',
  'docs/contracts/R1-010-inquiry-rbac-matrix.json',
  'docs/contracts/R1-008B-rbac.json',
  'docs/contracts/R1-009B-create-rbac.json',
];
const previous = (
  await Promise.all(
    priorFiles.map(async (path) =>
      Object.keys((await readJson(path)).permissions),
    ),
  )
).flat();
const newPermissions = Object.keys(content.rbac.permissions);
// Both approved isolated stacks extend the same old staff permission enum.
// This integration profile is exact; it cannot absorb arbitrary new codes.
const cat03Permissions = (
  await readJson('docs/contracts/proposals/M2-CAT-DOCUMENTS-v2-rbac-audit.json')
).newPermissions;
assert.deepEqual(
  cat03Permissions,
  ['read', 'write', 'approve', 'revoke'].map(
    (suffix) => `catalog.products.documents.v2.${suffix}`,
  ),
);
assert.deepEqual(
  generated.components.schemas.PermissionCode.enum.filter((code) =>
    code.startsWith('catalog.products.documents.v2.'),
  ),
  cat03Permissions,
);
assert.deepEqual(newPermissions, [
  'content.pages.read',
  'content.pages.write',
  'content.pages.publish',
]);
assert.deepEqual(
  CONTENT_AUDIT_ACTIONS,
  content.audit.legacyAuditProjectionExcludesExactly,
);
assert.deepEqual(
  generated.components.schemas.PermissionCode.enum.filter((code) =>
    code.startsWith('content.'),
  ),
  newPermissions,
);
assert.deepEqual(
  compareOpenApi(frozen, generated, {
    allowedPermissionCodeAdditions: [
      ...previous,
      ...newPermissions,
      ...cat03Permissions,
    ],
  }),
  { equal: true, differences: [] },
);
assert(
  !Object.keys(generated.paths).some(
    (path) =>
      path.startsWith('/v1/staff/content') ||
      path.startsWith('/v1/public/content'),
  ),
);
assert.equal(
  compareOpenApi(frozen, generated, {
    allowedPermissionCodeAdditions: previous,
  }).equal,
  false,
);
for (const missing of [newPermissions, cat03Permissions]) {
  const allowed = [...previous, ...newPermissions, ...cat03Permissions].filter(
    (code) => !missing.includes(code),
  );
  assert.equal(
    compareOpenApi(frozen, generated, {
      allowedPermissionCodeAdditions: allowed,
    }).equal,
    false,
  );
}
const changed = structuredClone(generated);
changed.components.schemas.PermissionCode.enum.push('content.pages.delete');
assert.equal(
  compareOpenApi(frozen, changed, {
    allowedPermissionCodeAdditions: [
      ...previous,
      ...newPermissions,
      ...cat03Permissions,
    ],
  }).equal,
  false,
);
console.log(
  `PASS R1-018 reader/enum compatibility: ${profile}; exact old semantic projection + three content and four CAT-03 approved enum values; five exact content excluded actions. Run contract:check for generated staff client reproducibility and isolated PostgreSQL mixed-reader proof separately.`,
);
