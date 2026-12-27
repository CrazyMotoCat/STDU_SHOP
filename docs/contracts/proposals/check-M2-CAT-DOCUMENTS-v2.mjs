import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(readFileSync(join(here, name), 'utf8'));
const sha = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');
export const loadCandidate = () => ({
  api: read('M2-CAT-DOCUMENTS-v2.openapi.json'),
  model: read('M2-CAT-DOCUMENTS-v2-data-model.json'),
  policy: read('M2-CAT-DOCUMENTS-v2-admission-profile.json'),
  registry: read('M2-CAT-DOCUMENTS-v2-rbac-audit.json'),
});
const prefix = 'catalog.products.documents.v2.';
const productRead = 'catalog.products.read';
const base = [productRead, `${prefix}read`];
const staff = '/v2/staff/catalog/products/{productId}';
const pub = '/v2/public/catalog/products/{slug}';
const ops = [
  [staff + '/document-files', 'post', [...base, `${prefix}write`], '202'],
  [staff + '/document-files', 'get', base, '200'],
  [staff + '/document-files/{assetId}/content', 'get', base, '200'],
  [staff + '/revisions/{revisionId}/documents', 'get', base, '200'],
  [staff + '/draft-documents', 'put', [...base, `${prefix}write`], '200'],
  [
    staff + '/review-documents',
    'post',
    [...base, 'catalog.products.publish', `${prefix}approve`],
    '200',
  ],
  [
    staff + '/document-files/{assetId}/revoke',
    'post',
    [...base, `${prefix}revoke`],
    '200',
  ],
  [staff + '/document-audit', 'get', [...base, 'audit.read'], '200'],
  [pub + '/documents', 'get', [], '200'],
  [pub + '/documents/{publicDocumentId}/content', 'get', [], '200'],
  [pub + '/documents/{publicDocumentId}/content', 'head', [], '200'],
];
export function verify({ api, model, policy, registry }) {
  assert.equal(api.openapi, '3.1.0');
  assert.equal(api['x-status'], 'PROPOSED');
  for (const x of [model, policy, registry]) assert.equal(x.status, 'PROPOSED');
  assert.equal(
    Object.values(api.paths).reduce((n, p) => n + Object.keys(p).length, 0),
    ops.length,
  );
  assert.equal(
    new Set(ops.map(([p, m]) => api.paths[p]?.[m]?.operationId)).size,
    ops.length,
  );
  for (const [path, method, perms, code] of ops) {
    const o = api.paths[path]?.[method];
    assert.ok(o, `${method} ${path}`);
    assert.deepEqual(o['x-permissions'], perms);
    assert.deepEqual(o.security, perms.length ? [{ staffCookie: [] }] : []);
    const mut = perms.length && ['post', 'put'].includes(method);
    assert.equal(o['x-csrf'], mut ? 'STAFF_BOUND' : 'NONE');
    for (const n of ['OriginHeader', 'CsrfHeader'])
      assert.equal(
        o.parameters.some((x) => x.$ref === `#/components/parameters/${n}`),
        Boolean(mut),
      );
    assert.ok(o.responses[code]);
    assert.ok(o.responses['404']);
    assert.ok(o.responses['503']);
    if (method === 'head') {
      assert.equal(o.responses[code].content, undefined);
      for (const [k, v] of Object.entries(o.responses))
        if (k !== '200') {
          if (v.$ref) assert.ok(v.$ref.includes('HeadError'));
          else assert.equal(v.content, undefined);
        }
    }
    const h = o.responses[code].headers;
    assert.equal(h['Cache-Control'].schema.const, 'no-store');
    assert.equal(h['X-Content-Type-Options'].schema.const, 'nosniff');
    for (const event of o['x-audit'] ?? [])
      assert.ok(
        event === 'catalog.product.reviewed' ||
          Object.hasOwn(registry.events, event),
        event,
      );
  }
  const schemas = api.components.schemas;
  assert.deepEqual(Object.keys(schemas.PublicDocument.properties), [
    'id',
    'kind',
    'displayName',
    'downloadPath',
  ]);
  assert.deepEqual(schemas.PublicDocument.properties.kind.enum, [
    'PASSPORT',
    'SCHEME',
    'CERTIFICATE',
  ]);
  assert.deepEqual(schemas.UploadBody.required, [
    'file',
    'sourceKind',
    'sourceRef',
    'publicationRightsRef',
  ]);
  assert.deepEqual(schemas.UploadBody.properties.sourceKind.enum, [
    'OWNED',
    'AUTHORIZED_THIRD_PARTY',
  ]);
  assert.equal(schemas.UploadReceipt.properties.status.const, 'QUARANTINED');
  assert.deepEqual(schemas.PublishBody.required, [
    'expectedVersion',
    'revisionId',
    'decision',
    'attestations',
  ]);
  assert.equal(schemas.PublishBody.properties.attestations.minItems, 1);
  assert.equal(schemas.PublishBody.properties.attestations.maxItems, 100);
  assert.deepEqual(
    schemas.RightsAttestation.oneOf.map((x) => x.properties.rightsTerm.const),
    ['FINITE', 'PERPETUAL'],
  );
  assert.deepEqual(
    registry.newPermissions,
    ['read', 'write', 'approve', 'revoke'].map((x) => prefix + x),
  );
  assert.equal(Object.keys(registry.events).length, 6);
  assert.ok(
    Object.hasOwn(model.entities, 'CatalogDocumentPublicationAttestation'),
  );
  assert.ok(Object.hasOwn(model.entities, 'CatalogDocumentEligibility'));
  assert.match(model.compatibility['FileObject.purpose'], /DEFAULT 'LEGACY'/);
  assert.equal(api.components.parameters.Slug.schema.maxLength, 160);
  assert.equal(
    policy.input.maxMultipartBodyBytes,
    20 * 1024 * 1024 + 16 * 1024,
  );
  const deniedHead =
    api.paths[staff + '/document-files/{assetId}/content'].get[
      'x-denied-methods'
    ].HEAD;
  assert.equal(deniedHead.status, 405);
  for (const entry of schemas.AuditEntry.oneOf) {
    const q = entry.properties;
    const e = registry.events[q.action.const];
    assert.equal(q.actorKind.const, e.actorKind);
    assert.equal(q.entityType.const, e.entityType);
    assert.equal(q.actorId.type, e.actorKind === 'STAFF' ? 'string' : 'null');
  }
  for (const [code, err] of Object.entries(api.components.responses))
    if (/^Error\d+$/.test(code)) {
      const schema = err.content['application/json'].schema.$ref
        .split('/')
        .at(-1);
      assert.deepEqual(
        schemas[schema].properties.code.enum,
        err['x-error-codes'],
      );
    }
  assert.equal(policy.input.maxBytes, 20 * 1024 * 1024);
  assert.equal(policy.eligibility.maxTtlSeconds, 86400);
  assert.equal(policy.structural.parser.libqpdfVersion, '12.4.4');
  assert.equal(policy.structural.parser.version, '10.19.0');
  assert.match(policy.runtimeGate.realClamdInstream, /NOT PASSED/);
  for (const forbidden of [
    'fileVersionId',
    'storageKey',
    'sourceRef',
    'publicationRightsRef',
    'uploadedBy',
  ])
    assert.ok(!JSON.stringify(schemas.PublicDocument).includes(forbidden));
}
export function verifyPrior() {
  const prior = {
    '../R1-002-staff.openapi.json':
      '1667f77e46c28de2a5f088a688fd10178e07e6895c409a3e0d3a9f93f0798f94',
    '../R1-004-catalog.openapi.json':
      '3ce7148acbb15008f3d8ae23242bcb1c8ffa863d115d3eac6252219c02d51639',
    '../R1-010D-malware-scan-contract.md':
      '38c038a7b978b2dcaec95cef697cd4a763e4eb70b598304510d2ba921d071815',
    'M2-CAT-DOCUMENTS-draft.1.md':
      '322f0389a207d329af9daaac1e49ad4bf52b11cc93cc6136171a6cfb1a11b52e',
  };
  for (const [path, expected] of Object.entries(prior))
    assert.equal(sha(join(here, path)), expected, path);
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  verify(loadCandidate());
  verifyPrior();
  console.log(
    'PASS proposed DOC V2 structural/permission/compatibility checkpoint; runtime NOT_EXECUTED',
  );
}
