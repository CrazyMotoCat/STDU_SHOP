import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  proof,
  proofLabel,
  runLabel,
  validContainerIdentity,
  validImageIdentity,
  unconfirmedCreation,
} from '../m1-web-resource-identity.mjs';

const ledger = {
  run: 'run',
  tag: 'tag:run',
  name: 'container-run',
  image: 'sha256:' + 'a'.repeat(64),
  container: 'b'.repeat(64),
};
const labels = { [runLabel]: ledger.run, [proofLabel]: proof };
const image = {
  Id: ledger.image,
  RepoTags: [ledger.tag],
  Config: { Labels: labels },
};
const container = {
  Id: ledger.container,
  Image: ledger.image,
  Name: '/' + ledger.name,
  Config: { Labels: labels },
};

test('only exact recorded IDs, labels, names and exclusive tags authorize cleanup', () => {
  assert.equal(validImageIdentity(image, ledger), true);
  assert.equal(validContainerIdentity(container, ledger), true);
  assert.equal(
    validImageIdentity(image, { ...ledger, image: undefined }),
    false,
  );
  assert.equal(
    validContainerIdentity(container, { ...ledger, container: undefined }),
    false,
  );
  for (const changed of [
    { ...image, Id: 'sha256:' + 'c'.repeat(64) },
    { ...image, RepoTags: [ledger.tag, 'other:tag'] },
    { ...image, Config: { Labels: {} } },
  ])
    assert.equal(validImageIdentity(changed, ledger), false);
  for (const changed of [
    { ...container, Id: 'c'.repeat(64) },
    { ...container, Image: 'sha256:' + 'c'.repeat(64) },
    { ...container, Name: '/other' },
    { ...container, Config: { Labels: {} } },
  ])
    assert.equal(validContainerIdentity(changed, ledger), false);
});

test('unconfirmed creation remains blocked even when no resource is currently visible', () => {
  assert.equal(unconfirmedCreation({ state: 'IMAGE_INTENT' }), true);
  assert.equal(
    unconfirmedCreation({ state: 'CONTAINER_INTENT', image: ledger.image }),
    true,
  );
  assert.equal(
    unconfirmedCreation({ state: 'IMAGE_CONFIRMED', image: ledger.image }),
    false,
  );
  assert.equal(
    unconfirmedCreation({ state: 'CONTAINER_CONFIRMED', ...ledger }),
    false,
  );
});

test('cleanup cannot prune parent layers or confirm a different daemon', () => {
  const script = readFileSync(
    new URL('../m1-web-image-proof.mjs', import.meta.url),
    'utf8',
  );
  assert.match(
    script,
    /command\(\['image', 'rm', '--no-prune', ledger\.image\]\)/,
  );
  assert.match(script, /sameDaemon\(\);\s*checkpoint\('CLEANUP_CONFIRMED'\)/);
});
