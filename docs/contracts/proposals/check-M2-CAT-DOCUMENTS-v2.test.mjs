import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadCandidate,
  verify,
  verifyPrior,
} from './check-M2-CAT-DOCUMENTS-v2.mjs';

test('current proposal and pinned original public contracts pass', () => {
  verify(loadCandidate());
  verifyPrior();
});
const staff = '/v2/staff/catalog/products/{productId}';
const pub = '/v2/public/catalog/products/{slug}';
for (const [name, mutate] of [
  [
    'dropping approval permission',
    (c) => c.api.paths[staff + '/review-documents'].post['x-permissions'].pop(),
  ],
  [
    'anonymous staff route',
    (c) => {
      c.api.paths[staff + '/document-files'].get.security = [];
    },
  ],
  [
    'missing Origin',
    (c) =>
      c.api.paths[staff + '/draft-documents'].put.parameters.pop() &&
      c.api.paths[staff + '/draft-documents'].put.parameters.pop(),
  ],
  [
    'public storage reference',
    (c) => {
      c.api.components.schemas.PublicDocument.properties.storageKey = {
        type: 'string',
      };
    },
  ],
  [
    'HEAD with PDF bytes',
    (c) => {
      c.api.paths[pub + '/documents/{publicDocumentId}/content'].head.responses[
        '200'
      ].content = { 'application/pdf': {} };
    },
  ],
  [
    'empty publish attestation allowed',
    (c) => {
      c.api.components.schemas.PublishBody.properties.attestations.minItems = 0;
    },
  ],
  [
    'V1 passport enum substituted',
    (c) => {
      c.api.components.schemas.PublicDocument.properties.kind.enum = [
        'OTHER',
        'SCHEME',
        'CERTIFICATE',
      ];
    },
  ],
  [
    'upload limit widened',
    (c) => {
      c.policy.input.maxBytes = 50 * 1024 * 1024;
    },
  ],
  [
    'runtime gate falsely passed',
    (c) => {
      c.policy.runtimeGate.realClamdInstream = 'PASS';
    },
  ],
  [
    'permissions wildcard',
    (c) => {
      c.registry.newPermissions = ['catalog.products.documents.*'];
    },
  ],
  [
    'publishing proposed as frozen',
    (c) => {
      c.api['x-status'] = 'FROZEN';
    },
  ],
  [
    'missing audit coverage',
    (c) => {
      delete c.registry.events['catalog.document.revoked'];
    },
  ],
])
  test(`reject ${name}`, () => {
    const c = loadCandidate();
    mutate(c);
    assert.throws(() => verify(c));
  });
