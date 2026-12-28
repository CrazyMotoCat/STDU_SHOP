import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = 'docs/contracts/';
const prefix = dir + 'R1-018-content-';
const perms = [
  'content.pages.read',
  'content.pages.write',
  'content.pages.publish',
];
const actions = [
  'content.page.created',
  'content.draft.saved',
  'content.page.published',
  'content.page.withdrawn',
];
const kinds = ['SERVICE', 'PANEL', 'ARTICLE', 'CASE'];
const old = '244b7fb404fa0434d19be5cd619c6640b6333cfe';
const version = '1.0.0';
const approvedSourceHead = '190d6e6bff75211de5c203f3d5f8c5249ce82d7c';
const approvedSourceTree = '58e54bcb2c2c869fce746da43305ba26e9b79ce1';
const approvedSourceManifestSha256 =
  '6660c2fe10a04ab0da074ef21962e508a313a6bf0f4e81ae2281a5e5dd7dfd03';
const approvedSourceHashMapSha256 =
  'd25260d5e586d69572ed48acf6f6873742c88d820e2a43ae3f6fc05a26bfd923';
const manifestPath = prefix + 'candidate-manifest.json';
const artifacts = [
  prefix + 'audit-registry.json',
  prefix + 'data-model.json',
  prefix + 'domain-contract.md',
  prefix + 'rbac-matrix.json',
  prefix + 'test-matrix.md',
  dir + 'R1-018-content.openapi.json',
  dir + 'check-R1-018.mjs',
  dir + 'check-R1-018.test.mjs',
];
const json = async (path) =>
  JSON.parse(await readFile(resolve(root, path), 'utf8'));
const digest = async (path) =>
  createHash('sha256')
    .update(
      (await readFile(resolve(root, path), 'utf8')).replaceAll('\r\n', '\n'),
    )
    .digest('hex');
const keys = (value) => Object.keys(value).sort();
const equalKeys = (value, names) =>
  assert.deepEqual(keys(value), [...names].sort());
const refName = ({ $ref }) => $ref.split('/').at(-1);

export async function loadContentContract() {
  const [open, model, rbac, audit, manifest, oldRbac] = await Promise.all([
    json(dir + 'R1-018-content.openapi.json'),
    json(prefix + 'data-model.json'),
    json(prefix + 'rbac-matrix.json'),
    json(prefix + 'audit-registry.json'),
    json(manifestPath),
    json(dir + 'R1-002-rbac-matrix.json'),
  ]);
  return { open, model, rbac, audit, manifest, oldRbac };
}

export function verifyContentContract({
  open,
  model,
  rbac,
  audit,
  manifest,
  oldRbac,
}) {
  assert.equal(open.info.version, version);
  for (const artifact of [model, rbac, audit, manifest]) {
    assert.equal(artifact.version, version);
    assert.equal(artifact.status, 'FROZEN');
  }
  assert.equal(model.baselineMain, old);
  assert.equal(manifest.baselineMain, old);
  assert.equal(
    manifest.scopeSource,
    'ef1507210e199dc0b92f5b475d8512168365f253',
  );
  assert.equal(manifest.freezeApproved, true);
  assert.equal(manifest.approval.approvedOn, '2026-12-27');
  assert.equal(manifest.approval.sourceHead, approvedSourceHead);
  assert.equal(manifest.approval.sourceTree, approvedSourceTree);
  assert.equal(
    manifest.approval.sourceManifestSha256,
    approvedSourceManifestSha256,
  );
  assert.equal(
    manifest.approval.approvedSourceHashMapSha256,
    approvedSourceHashMapSha256,
  );
  assert.equal(manifest.approval.statement, 'Утвердить и реализовать');
  assert.deepEqual(manifest.approval.decisionIds, [
    'OD-018-01',
    'OD-018-02',
    'OD-018-03',
    'OD-018-04',
    'OD-018-05',
    'OD-018-06',
    'OD-018-07',
  ]);
  assert.equal(manifest.finalization.semanticContractChanged, false);
  assert.equal(manifest.finalization.runtimeImplemented, false);
  assert.equal(manifest.runtimeImplemented, false);
  assert.equal(rbac.defaultDeny, true);
  assert.equal(rbac.automaticRoleGrants, false);
  assert.equal(rbac.changesFrozenProtectedAdminSet, false);
  assert.equal(rbac.roleNameAuthority, false);
  assert.equal(rbac.initialization.liveInvocationAuthorized, false);
  assert.equal(rbac.initialization.requiresReadCompatibilityFloor, true);
  assert.equal(rbac.initialization.authVersionInvalidation, true);
  equalKeys(rbac.permissions, perms);
  assert.deepEqual(rbac.initialization.grantExactly, perms);
  assert.equal(oldRbac.fullAdminProtectedPermissions.length, 12);
  assert.equal(oldRbac.controlAdminRequiredPermissions.length, 8);
  assert.equal(
    [
      ...oldRbac.fullAdminProtectedPermissions,
      ...oldRbac.controlAdminRequiredPermissions,
    ].some((code) => perms.includes(code)),
    false,
  );
  assert.deepEqual(model.rules.kind, kinds);
  const base = '/v1/staff/content/pages';
  const expected = [
    ['/v1/public/content', 'get', 'listPublicContent', [], null, 'none', '200'],
    [
      '/v1/public/content/{slug}',
      'get',
      'getPublicContent',
      [],
      null,
      'none',
      '200',
    ],
    [base, 'get', 'listContentPages', [perms[0]], null, 'none', '200'],
    [
      base,
      'post',
      'createContentPage',
      perms.slice(0, 2),
      'CreateContentPage',
      actions[0],
      '201',
    ],
    [
      base + '/{pageId}',
      'get',
      'getContentPage',
      [perms[0]],
      null,
      'none',
      '200',
    ],
    [
      base + '/{pageId}/draft',
      'put',
      'saveContentDraft',
      perms.slice(0, 2),
      'SaveContentDraft',
      actions[1],
      '200',
    ],
    [
      base + '/{pageId}/preview',
      'get',
      'previewContentDraft',
      [perms[0]],
      null,
      'none',
      '200',
    ],
    [
      base + '/{pageId}/publish',
      'post',
      'publishContentPage',
      [perms[0], perms[2]],
      'PublishContentPage',
      actions[2],
      '200',
    ],
    [
      base + '/{pageId}/withdraw',
      'post',
      'withdrawContentPage',
      [perms[0], perms[2]],
      'WithdrawContentPage',
      actions[3],
      '200',
    ],
  ];
  equalKeys(open.paths, [...new Set(expected.map(([path]) => path))]);
  equalKeys(
    rbac.actionRequirements,
    expected.map(([, , op]) => op),
  );
  for (const path of keys(open.paths))
    equalKeys(
      open.paths[path],
      expected.filter(([p]) => p === path).map(([, method]) => method),
    );
  for (const [path, method, id, p, body, event, status] of expected) {
    const op = open.paths[path][method];
    assert.equal(op.operationId, id);
    assert.deepEqual(op['x-permissions'], p);
    assert.deepEqual(rbac.actionRequirements[id], p);
    assert.deepEqual(op.security, p.length ? [{ staffCookie: [] }] : []);
    assert.equal(op['x-audit'], event);
    assert.equal(op['x-csrf'], body ? 'STAFF_BOUND' : 'NONE');
    assert.equal(op['x-cache-control'], 'no-store');
    assert.equal(op['x-robots-tag'], 'noindex, nofollow');
    assert.equal(op['x-strict-query'], true);
    assert(op.responses[status]);
    for (const err of [
      '400',
      ...(id === 'listPublicContent' ? [] : ['404']),
      '500',
      '503',
      ...(p.length ? ['401', '403'] : []),
      ...(body ? ['409', '413', '415'] : []),
      ...(id === 'previewContentDraft' ? ['409'] : []),
    ])
      assert(op.responses[err], `${id} missing ${err}`);
    const paramRefs = op.parameters.map(refName);
    if (body) {
      assert(op.requestBody.required);
      assert.equal(
        refName(op.requestBody.content['application/json'].schema),
        body,
      );
      assert(paramRefs.includes('Origin') && paramRefs.includes('Csrf'));
      assert.equal(op['x-max-body-bytes'], 131072);
    } else {
      assert.equal(op.requestBody, undefined);
      assert(!paramRefs.includes('Origin') && !paramRefs.includes('Csrf'));
    }
  }
  assert.deepEqual(
    open.paths[base + '/{pageId}'].get['x-conditional-permissions'],
    { 'history=AUDIT': ['audit.read'] },
  );
  assert.deepEqual(rbac.conditionalRequirements, {
    'getContentPage?history=AUDIT': [perms[0], 'audit.read'],
  });
  assert.deepEqual(
    open.paths[base + '/{pageId}/preview'].get.parameters.map(refName),
    ['PageId', 'DraftRevisionId'],
  );
  const S = open.components.schemas;
  equalKeys(S.CreateContentPage.properties, [
    'slug',
    'payload',
    'sourceReference',
  ]);
  equalKeys(S.SaveContentDraft.properties, [
    'expectedVersion',
    'payload',
    'sourceReference',
  ]);
  equalKeys(S.PublishContentPage.properties, [
    'expectedVersion',
    'draftRevisionId',
    'ownerApprovalReference',
    'confirmFactsAndRights',
    'engineeringApprovalReference',
  ]);
  assert.equal(
    S.PublishContentPage.properties.confirmFactsAndRights.const,
    true,
  );
  equalKeys(S.WithdrawContentPage.properties, [
    'expectedVersion',
    'publishedRevisionId',
    'reason',
  ]);
  assert.deepEqual(S.ContentSlug.not.enum, model.rules.reservedSlugs);
  assert.equal(S.ContentSlug.maxLength, 120);
  assert.equal(S.Cursor.maxLength, 256);
  assert.deepEqual(model.rules.reservedTypeMapping, {
    automation: 'PANEL',
    monitoring: 'PANEL',
    distribution: 'PANEL',
    'building-systems': 'PANEL',
    design: 'SERVICE',
    programming: 'SERVICE',
    commissioning: 'SERVICE',
  });
  const common = [
    'kind',
    'title',
    'description',
    'sortOrder',
    'seoTitle',
    'seoDescription',
  ];
  const service = ['inputs', 'items', 'options', 'documents'];
  const templateFields = {
    Service: [...common, ...service, 'overviewIntro', 'overviewBullets'],
    PanelDirection: [...common, ...service, 'panelMode', 'bom'],
    PanelStandard: [...common, ...service, 'panelMode', 'bom'],
    Article: [
      ...common,
      'introduction',
      'explanation',
      'conclusions',
      'recommendations',
    ],
    Case: [...common, 'objectDescription', 'task', 'workPerformed', 'result'],
  };
  for (const type of ['Draft', 'Preview', 'Published']) {
    const names = keys(templateFields).map((name) => type + name + 'Payload');
    assert.deepEqual(
      S[type + 'Payload'].oneOf.map(refName).sort(),
      [...names].sort(),
    );
    for (const [name, fields] of Object.entries(templateFields)) {
      const schema = S[type + name + 'Payload'];
      equalKeys(schema.properties, fields);
      assert.deepEqual([...schema.required].sort(), [...fields].sort());
      assert.equal(schema.additionalProperties, false);
    }
    assert.equal(S[type + 'PanelDirectionPayload'].properties.bom.maxItems, 0);
    assert.equal(S[type + 'PanelStandardPayload'].properties.bom.maxItems, 100);
    assert.equal(
      S[type + 'PanelStandardPayload'].properties.bom.minItems,
      type === 'Published' ? 1 : 0,
    );
  }
  assert.equal(
    S.PublishedServicePayload.properties.overviewBullets.minItems,
    1,
  );
  assert.equal(S.DraftServicePayload.properties.overviewBullets.minItems, 0);
  assert.equal(S.PublicServiceSummary.properties.overviewBullets.maxItems, 12);
  assert.deepEqual(S.BomInputReference.oneOf.map(refName), [
    'PartNumberReference',
    'ProductReference',
  ]);
  assert.deepEqual(S.BomOutputReference.oneOf.map(refName), [
    'PartNumberReference',
    'ProductReference',
    'UnavailableProductReference',
  ]);
  equalKeys(S.UnavailableProductReference.properties, ['kind']);
  assert.equal(S.Quantity.maxLength, 16);
  const qty = new RegExp(S.Quantity.pattern, 'u');
  for (const good of ['1', '0.000001', '999999999.999999', '12.5'])
    assert(qty.test(good));
  for (const bad of [
    '0',
    '-1',
    '1e2',
    '01',
    '1.0',
    '0.0000001',
    '1000000000',
    'NaN',
  ])
    assert(!qty.test(bad));
  function visit(node, seen = new Set(), publicData = false) {
    if (!node || typeof node !== 'object') return;
    if (node.$ref) {
      const name = refName(node);
      assert(S[name], `missing schema ${name}`);
      if (!seen.has(name)) {
        seen.add(name);
        visit(S[name], seen, publicData);
      }
    }
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, 'open object');
      assert(Array.isArray(node.required));
      if (publicData) {
        for (const field of keys(node.properties))
          assert(
            !/(^id$|uuid|version|actor|author|source|approval|audit|file|storage|offer|cost|password|token|private)/i.test(
              field,
            ),
            `private public field ${field}`,
          );
      }
    }
    for (const [key, value] of Object.entries(node))
      if (key !== '$ref') visit(value, seen, publicData);
  }
  for (const schema of Object.values(S)) visit(schema);
  visit(S.PublicContentDetail, new Set(), true);
  visit(S.PublicContentSummary, new Set(), true);
  assert.equal(open.components.parameters.PublicKind.required, true);
  for (const [param, max, def] of [
    ['PageSize', 100, 24],
    ['StaffPageSize', 100, 50],
    ['HistoryPageSize', 50, 20],
  ]) {
    assert.deepEqual(open.components.parameters[param].schema, {
      type: 'integer',
      minimum: 1,
      maximum: max,
      default: def,
    });
  }
  equalKeys(model.tables, [
    'ContentPage',
    'ContentRevision',
    'ContentPublicationDecision',
  ]);
  assert.equal(model.payloadSchemaVersion, 1);
  equalKeys(audit.events, [...actions, 'content.permissions.initialized']);
  assert.deepEqual(audit.legacyAuditProjectionExcludesExactly, [
    ...actions,
    'content.permissions.initialized',
  ]);
  assert.deepEqual(audit.contentAuditReadPermissions, [perms[0], 'audit.read']);
  assert.equal(audit.appendOnly, true);
  for (const action of actions) {
    assert.equal(audit.events[action].actorKind, 'STAFF');
    assert.equal(audit.events[action].entityType, 'ContentPage');
    assert.deepEqual(audit.events[action].nonSuccessChangeKeys, []);
  }
  assert.equal(
    audit.events['content.permissions.initialized'].actorKind,
    'OPERATOR',
  );
  assert.equal(
    audit.events['content.permissions.initialized'].successEntityType,
    'Role',
  );
  assert(
    audit.events[
      'content.permissions.initialized'
    ].successRequiredChangeKeys.includes('approvalReferenceSha256'),
  );
  assert(
    !audit.events[
      'content.permissions.initialized'
    ].successRequiredChangeKeys.includes('approvalReference'),
  );
  const allChanges = new Set(audit.changedFieldsAllowed);
  assert.deepEqual(
    [...allChanges].sort(),
    [...S.ContentAuditChanges.properties.changedFields.items.enum].sort(),
  );
  assert.equal(allChanges.size, audit.changedFieldsAllowed.length);
  return true;
}

const catalogOverrides = [
  '.agent/tasks/R1-004B/contract-lock.json',
  '.agent/tasks/R1-004B/verify-contract-lock.mjs',
  dir + 'R1-004-catalog.openapi.json',
  dir + 'check-R1-004.mjs',
  dir + 'check-R1-004.test.mjs',
  dir + 'generate-R1-004-openapi.mjs',
];
const amendment = dir + 'R1-004-M2-CAT-01-amendment.md';
export function verifyProtectedProfile(manifest, actual) {
  const prior = manifest.protectedBaselineSha256;
  const approved = manifest.approvedCatalogProfile;
  assert.equal(approved.sourceHead, 'ff7fc4afdb9459d489cbef13752ad1ac53cef391');
  equalKeys(approved.overridesSha256, catalogOverrides);
  equalKeys(approved.additionalArtifactSha256, [amendment]);
  assert.equal(Object.keys(prior).length, 83);
  for (const p of catalogOverrides) {
    assert(Object.hasOwn(prior, p), `missing baseline ${p}`);
    assert.notEqual(
      prior[p],
      approved.overridesSha256[p],
      `not an amendment ${p}`,
    );
  }
  for (const p of [
    dir + 'R1-002-staff.openapi.json',
    dir + 'R1-002-rbac-matrix.json',
    dir + 'R1-007-frozen-manifest.json',
    dir + 'R1-010D-frozen-manifest.json',
  ])
    assert(Object.hasOwn(prior, p), `missing protected path ${p}`);
  const main = Object.entries(prior).every(([p, h]) => actual[p] === h);
  const amended = Object.entries({
    ...prior,
    ...approved.overridesSha256,
    ...approved.additionalArtifactSha256,
  }).every(([p, h]) => actual[p] === h);
  assert.notEqual(
    main,
    amended,
    'must match one coherent approved profile; partial or unknown drift',
  );
  if (main)
    assert.equal(actual[amendment], null, 'unreviewed partial amendment');
  return main ? 'MAIN-244b7fb' : 'APPROVED-CATALOG-1.1-ff7fc4af';
}
export async function verifyCandidateHashes(manifest) {
  equalKeys(manifest.candidateArtifactSha256, artifacts);
  equalKeys(manifest.frozenArtifactSha256, artifacts);
  const approvedSourceEntries = Object.entries(
    manifest.candidateArtifactSha256,
  ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sourceMapHash = createHash('sha256')
    .update(JSON.stringify(Object.fromEntries(approvedSourceEntries)))
    .digest('hex');
  assert.equal(
    sourceMapHash,
    approvedSourceHashMapSha256,
    'approved source hash map drift',
  );
  const prior = manifest.protectedBaselineSha256;
  assert.equal(Object.keys(prior).length, 83);
  const actual = {};
  for (const [p, h] of Object.entries({
    ...prior,
    ...manifest.approvedCatalogProfile.overridesSha256,
    ...manifest.approvedCatalogProfile.additionalArtifactSha256,
    ...manifest.frozenArtifactSha256,
  })) {
    assert.match(h, /^[a-f0-9]{64}$/);
    assert(!p.includes('..') && !p.startsWith('/'));
    try {
      actual[p] = await digest(p);
    } catch (error) {
      if (p !== amendment || error.code !== 'ENOENT') throw error;
      actual[p] = null;
    }
  }
  const profile = verifyProtectedProfile(manifest, actual);
  for (const [p, h] of Object.entries(manifest.frozenArtifactSha256))
    assert.equal(actual[p], h, `frozen SHA-256 mismatch ${p}`);
  return profile;
}
async function main() {
  const contract = await loadContentContract();
  verifyContentContract(contract);
  const profile = await verifyCandidateHashes(contract.manifest);
  console.log(
    'PASS FROZEN R1-018 1.0.0: 9 exact operations, 3 permissions, verified ' +
      profile +
      ', 83 baseline checkpoints, 8 frozen artifacts; exact approved source retained. NOT runtime acceptance.',
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
