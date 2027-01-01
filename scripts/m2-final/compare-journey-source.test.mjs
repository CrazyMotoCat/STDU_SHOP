import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  awaitCompareSource,
  faultCompareScript,
  isCompareDocumentScript,
} from './compare-journey-source.mjs';

const source = new URL('http://127.0.0.1:3000/catalog?q=M2B#products-heading');
const destination = new URL(
  'http://127.0.0.1:3000/catalog/compare?from=%2Fcatalog&q=M2B&item=first&item=second',
);
const items = ['first', 'second'];
const goodRequest = {
  url: 'http://127.0.0.1:3000/_next/static/chunks/webpack.js?v=1',
  referer: destination.href,
  resourceType: 'script',
  mainFrame: true,
};

test('destination fault counts only exact main-frame compare-document scripts', () => {
  assert.equal(isCompareDocumentScript(goodRequest, destination), true);
  for (const change of [
    { referer: source.href },
    { referer: 'http://127.0.0.1:3000/catalog/compare?item=first' },
    { referer: destination.href.replace('q=M2B', 'q=other') },
    {
      referer: destination.href.replace(
        'item=first&item=second',
        'item=second&item=first',
      ),
    },
    { referer: destination.href.replace('127.0.0.1:3000', '127.0.0.1:3002') },
    { referer: undefined },
    { referer: 'invalid' },
    { url: 'http://127.0.0.1:3002/_next/static/chunks/webpack.js' },
    { url: 'http://127.0.0.1:3000/elsewhere.js' },
    { resourceType: 'document' },
    { mainFrame: false },
  ])
    assert.equal(
      isCompareDocumentScript({ ...goodRequest, ...change }, destination),
      false,
    );
  assert.equal(isCompareDocumentScript(goodRequest, undefined), false);
  const removal = new URL(destination);
  removal.searchParams.delete('item');
  removal.searchParams.append('item', 'second');
  assert.equal(
    isCompareDocumentScript(
      { ...goodRequest, referer: removal.href },
      destination,
    ),
    false,
  );
  assert.equal(
    isCompareDocumentScript({ ...goodRequest, referer: removal.href }, removal),
    true,
  );
});

function controlledSource({ href = destination.href, stored = items } = {}) {
  const calls = [];
  let release;
  const hydrated = new Promise((ok) => {
    release = ok;
  });
  const link = {
    async waitFor() {
      calls.push('visible anchor');
    },
    async getAttribute(name) {
      assert.equal(name, 'href');
      calls.push('actual href');
      return href;
    },
  };
  const page = {
    async waitForURL(predicate, options) {
      assert.equal(predicate(source), true);
      assert.deepEqual(options, { waitUntil: 'commit' });
      calls.push('source committed');
    },
    getByRole(role, name) {
      assert.equal(role, 'complementary');
      assert.deepEqual(name, { name: 'Выбранное оборудование' });
      return {
        getByText(text, options) {
          assert.equal(text, 'Выбрано 2 из 4');
          assert.deepEqual(options, { exact: true });
          return {
            async waitFor() {
              calls.push('hydration pending');
              await hydrated;
              calls.push('hydrated');
            },
          };
        },
        getByRole(linkRole, linkName) {
          assert.equal(linkRole, 'link');
          assert.deepEqual(linkName, { name: 'Открыть сравнение' });
          return link;
        },
      };
    },
    async evaluate() {
      calls.push('actual session selection');
      return stored;
    },
  };
  return { page, link, calls, release };
}

test('native source commit is not readiness: exact hydrated selection and anchor gate fault registration', async () => {
  const { page, link, calls, release } = controlledSource();
  const ready = awaitCompareSource(page, source, destination, items).then(
    (value) => {
      calls.push('arm destination fault');
      return value;
    },
  );
  await Promise.resolve();
  assert.deepEqual(calls, ['source committed', 'hydration pending']);
  release();
  assert.equal(await ready, link);
  assert.deepEqual(calls, [
    'source committed',
    'hydration pending',
    'hydrated',
    'visible anchor',
    'actual href',
    'actual session selection',
    'arm destination fault',
  ]);
});

test('source readiness rejects incorrect preserved href and incorrect tab state', async () => {
  for (const options of [
    { href: destination.href.replace('q=M2B', 'q=other') },
    { stored: ['second', 'first'] },
  ]) {
    const { page, calls, release } = controlledSource(options);
    const ready = awaitCompareSource(page, source, destination, items).then(
      () => calls.push('arm destination fault'),
    );
    release();
    await assert.rejects(ready);
    assert.ok(!calls.includes('arm destination fault'));
  }
});

test('failed script witnesses require an acknowledged abort; rejected aborts never count', async () => {
  let acknowledge,
    reject,
    witnesses = 0;
  const pending = new Promise((ok) => {
    acknowledge = ok;
  });
  const call = faultCompareScript(
    {
      abort(reason) {
        assert.equal(reason, 'failed');
        return pending;
      },
    },
    'failed',
    undefined,
    () => witnesses++,
  );
  assert.equal(witnesses, 0);
  acknowledge();
  await call;
  assert.equal(witnesses, 1);
  const rejected = new Promise((_, no) => {
    reject = no;
  });
  const fail = faultCompareScript(
    {
      abort() {
        return rejected;
      },
    },
    'failed',
    undefined,
    () => witnesses++,
  );
  reject(Error('canceled before abort acknowledgement'));
  await assert.rejects(fail);
  assert.equal(witnesses, 1);
});

test('delayed script witnesses enter a real hold before continuing', async () => {
  let release,
    witnesses = 0,
    continues = 0;
  const held = new Promise((ok) => {
    release = ok;
  });
  const call = faultCompareScript(
    {
      async continue() {
        continues++;
      },
    },
    'delayed',
    held,
    () => witnesses++,
  );
  assert.equal(witnesses, 1);
  assert.equal(continues, 0);
  release();
  await call;
  assert.equal(continues, 1);
});
