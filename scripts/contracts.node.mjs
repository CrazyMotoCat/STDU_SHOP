import test from 'node:test';
import assert from 'node:assert/strict';
import { compareOpenApi, readJson } from './openapi-contract.mjs';

const contract = await readJson('docs/contracts/R1-002-staff.openapi.json');
const generated = await readJson(
  '.local/contracts/generated-staff.openapi.json',
);
const frozenPermissionCodes = new Set(
  contract.components.schemas.PermissionCode.enum,
);
const supplierPermissionCodes = [
  'suppliers.read',
  'suppliers.write',
  'suppliers.offers.read',
  'suppliers.offers.write',
  'suppliers.matches.decide',
];
const inquiryPermissionCodes = [
  'inquiries.read_assigned',
  'inquiries.read_all',
  'inquiries.contacts.read',
  'inquiries.assign_manager',
  'inquiries.assign_engineer',
  'inquiries.transition',
  'inquiries.comment',
  'inquiries.documents.read',
  'inquiries.documents.download',
];
const docPermissions = (
  await readJson('docs/contracts/proposals/M2-CAT-DOCUMENTS-v2-rbac-audit.json')
).newPermissions;
assert.deepEqual(
  docPermissions,
  ['read', 'write', 'approve', 'revoke'].map(
    (suffix) => `catalog.products.documents.v2.${suffix}`,
  ),
);
const additivePermissionCodes = [
  ...docPermissions,
  ...supplierPermissionCodes,
  ...inquiryPermissionCodes,
  ...Object.keys(
    (await readJson('docs/contracts/R1-008B-rbac.json')).permissions,
  ),
  ...Object.keys(
    (await readJson('docs/contracts/R1-009B-create-rbac.json')).permissions,
  ),
  ...Object.keys(
    (await readJson('docs/contracts/R1-018-content-rbac-matrix.json'))
      .permissions,
  ),
];

function visitPermissionEnums(value, visit) {
  if (!value || typeof value !== 'object') return;
  if (
    Array.isArray(value.enum) &&
    value.enum.some((code) => frozenPermissionCodes.has(code))
  )
    visit(value.enum);
  for (const child of Object.values(value))
    if (child && typeof child === 'object') visitPermissionEnums(child, visit);
}

test('T-20: generated Nest OpenAPI equals the frozen contract', () => {
  assert.deepEqual(
    compareOpenApi(contract, generated, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }),
    {
      equal: true,
      differences: [],
    },
  );
});

test('checker rejects a removed authentication response', () => {
  const changed = structuredClone(generated);
  delete changed.paths['/v1/staff/users'].get.responses['401'];
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('checker rejects a weakened required request field', () => {
  const changed = structuredClone(generated);
  changed.components.schemas.Login.required = ['email'];
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('checker rejects an added permission', () => {
  const changed = structuredClone(generated);
  changed.components.schemas.PermissionCode.enum.push('catalog.write');
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('checker permits only the approved supplier permission additions', () => {
  assert.equal(
    compareOpenApi(contract, generated, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }).equal,
    true,
  );
});

test('checker rejects any permission outside the approved supplier addition', () => {
  const changed = structuredClone(generated);
  visitPermissionEnums(changed, (values) => {
    if (!values.includes('catalog.write')) values.push('catalog.write');
  });
  assert.equal(
    compareOpenApi(contract, changed, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }).equal,
    false,
  );
});

test('checker rejects a runtime Permission enum that omits an approved supplier code', () => {
  const changed = structuredClone(generated);
  visitPermissionEnums(changed, (values) => {
    const index = values.indexOf('suppliers.matches.decide');
    if (index !== -1) values.splice(index, 1);
  });
  assert.equal(
    compareOpenApi(contract, changed, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }).equal,
    false,
  );
});

test('checker rejects a route without its server-side permission', () => {
  const changed = structuredClone(generated);
  delete changed.paths['/v1/staff/users'].get['x-permission'];
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('checker rejects a changed CSRF policy', () => {
  const changed = structuredClone(generated);
  changed.paths['/v1/staff/users'].post['x-csrf'] = 'NONE';
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('checker rejects root-level security invariant drift', () => {
  const changed = structuredClone(generated);
  changed['x-admin-preservation'].fullAdminProtectedPermissions = [];
  assert.equal(compareOpenApi(contract, changed).equal, false);
});

test('R1-018 reader enum adds only exact content permissions', () => {
  const values = generated.components.schemas.PermissionCode.enum;
  const expected = [
    'content.pages.read',
    'content.pages.write',
    'content.pages.publish',
  ];
  assert.deepEqual(
    values.filter((code) => code.startsWith('content.')),
    expected,
  );
  for (const missing of expected) {
    const changed = structuredClone(generated);
    visitPermissionEnums(changed, (entries) => {
      const index = entries.indexOf(missing);
      if (index >= 0) entries.splice(index, 1);
    });
    assert.equal(
      compareOpenApi(contract, changed, {
        allowedPermissionCodeAdditions: additivePermissionCodes,
      }).equal,
      false,
    );
  }
  const changed = structuredClone(generated);
  visitPermissionEnums(changed, (entries) =>
    entries.push('content.pages.delete'),
  );
  assert.equal(
    compareOpenApi(contract, changed, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }).equal,
    false,
  );
});

test('CAT-03 adds exactly the four approved document permissions to each legacy enum', () => {
  const values = generated.components.schemas.PermissionCode.enum;
  assert.deepEqual(
    values.filter((code) => code.startsWith('catalog.products.documents.v2.')),
    docPermissions,
  );
  for (const omitted of docPermissions) {
    const changed = structuredClone(generated);
    visitPermissionEnums(changed, (entries) => {
      const i = entries.indexOf(omitted);
      if (i >= 0) entries.splice(i, 1);
    });
    assert.equal(
      compareOpenApi(contract, changed, {
        allowedPermissionCodeAdditions: additivePermissionCodes,
      }).equal,
      false,
    );
  }
  const changed = structuredClone(generated);
  visitPermissionEnums(changed, (entries) =>
    entries.push('catalog.products.documents.v2.delete'),
  );
  assert.equal(
    compareOpenApi(contract, changed, {
      allowedPermissionCodeAdditions: additivePermissionCodes,
    }).equal,
    false,
  );
});
