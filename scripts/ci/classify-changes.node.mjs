import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyChanges,
  parseNameStatus,
  planRun,
} from './classify-changes.mjs';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const merge = 'c'.repeat(40);
const modify = (path) => [{ status: 'M', path }];

for (const [path, area] of [
  ['docs/ci/README.md', 'docs'],
  ['.agent/tasks/CI-OPT-01/state.md', 'docs'],
  ['apps/web/src/app/globals.css', 'frontend'],
  ['apps/web/src/components/catalog/catalog-ui.tsx', 'catalog'],
  ['services/ingestion/tests/test_health.py', 'parser'],
])
  test(`known FAST path ${path}`, () => {
    const result = classifyChanges(modify(path));
    assert.equal(result.full, false);
    assert(result.areas.includes(area));
  });

for (const path of [
  '.github/workflows/ci-full.yml',
  '.github/actions/ci-setup/action.yml',
  'scripts/ci/classify-changes.mjs',
  'scripts/ci/merge-gate.mjs',
  'apps/api/src/identity/auth.service.ts',
  'apps/api/prisma/migrations/new.sql',
  'apps/api/src/files/storage.ts',
  'docs/contracts/new.json',
  'packages/staff-client/src/schema.d.ts',
  'infra/compose/a.yaml',
  'pnpm-lock.yaml',
  'package.json',
  'services/ingestion/uv.lock',
  'services/m46-pdf-profile/pdf_text_one/structure.py',
  'services/m46-pdf-profile/hosted/run.py',
  'services/m46-pdf-profile/hosted/README.md',
  'services/m46-pdf-profile/verifier/evidence.py',
  'services/m46-pdf-profile/verifier/test_evidence.py',
  'services/m46-pdf-profile/db_verify/parent.py',
  'services/m46-pdf-profile/db_verify/contract_probe.py',
  'apps/api/prisma/m46-isolated/06-pdf-dry-proof.sql',
  'apps/api/prisma/m46-isolated/08-pdf-positive-admission.sql',
  'apps/api/prisma/m46-isolated/09-pdf-extraction.sql',
  'apps/api/prisma/m46-isolated/10-pdf-technical-workflow.sql',
  'services/m46-pdf-profile/technical_db/contract_probe.py',
  'scripts/m46-pdf-restore-owned-run.py',
  'scripts/m46-pdf-restore-ledger-check.py',
  'scripts/m46-pdf-restore-http.mjs',
  'scripts/m46-pdf-restore-storage.mjs',
  'scripts/m46_pdf_restore.py',
  'scripts/ci/m46-pdf-restore-ledger.node.mjs',
  'infra/compose/compose.m46-pdf-restore-source.yaml',
  'infra/compose/compose.m46-pdf-restore-target.yaml',
  'scripts/m46-pdf-technical-init.mjs',
  'scripts/m46-pdf-technical-owned-run.py',
  'scripts/m46-pdf-technical-ledger-check.py',
  'scripts/pdf-technical-contract-check.mjs',
  'infra/compose/compose.m46-pdf-technical.yaml',
  'infra/compose/compose.m46-pdf-technical-control.yaml',
  'packages/staff-client/src/pdf-technical-schema.d.ts',
  'services/m46-pdf-profile/extract/server.py',
  'services/m46-pdf-profile/extract_db/contract_probe.py',
  'scripts/m46-pdf-extraction-init.mjs',
  'scripts/m46-pdf-extraction-owned-run.py',
  'scripts/m46-pdf-extraction-ledger-check.py',
  'scripts/pdf-extraction-contract-check.mjs',
  'infra/compose/compose.m46-pdf-extraction.yaml',
  'infra/compose/compose.m46-pdf-extraction-control.yaml',
  'packages/staff-client/src/pdf-specification-schema.d.ts',
  'services/m46-pdf-profile/positive_verify/parent.py',
  'services/m46-pdf-profile/positive_verify/contract_probe.py',
  'scripts/m46-pdf-positive-init.mjs',
  'scripts/m46-pdf-positive-owned-run.py',
  'scripts/m46-pdf-positive-ledger-check.py',
  'infra/compose/compose.m46-pdf-positive.yaml',
  'infra/compose/compose.m46-pdf-positive-control.yaml',
  'apps/api/prisma/m46-isolated/11-xlsx-literal-db-dry.sql',
  'services/m46-xlsx-evaluation/db_verify/parent.py',
  'services/m46-xlsx-evaluation/db_verify/contract_probe.py',
  'scripts/m46-xlsx-db-owned-run.py',
  'scripts/m46-xlsx-db-ledger-check.py',
  'scripts/ci/test_m46_xlsx_db_ledger.py',
  'scripts/ci/test_m46_xlsx_db_owned.py',
  'infra/compose/compose.m46-xlsx-db-dry.yaml',
  'infra/compose/compose.m46-xlsx-db-control.yaml',
  'scripts/m46-pdf-db-init.mjs',
  'scripts/m46-pdf-db-owned-run.py',
  'scripts/m46-pdf-db-ledger-check.py',
  'scripts/m46-final-ledger-check.py',
  'scripts/m46-final-init.mjs',
  'scripts/m46-public-final-check.mjs',
  'scripts/m46_restore.py',
  'infra/compose/compose.m46-restore.yaml',
  'infra/compose/compose.m46-pdf-db-dry.yaml',
  'infra/compose/compose.m46-pdf-db-control.yaml',
  'services/ingestion/src/ingestion/catalog_import_parser.py',
  'apps/web/src/app/staff/suppliers/workspace.tsx',
  'apps/web/src/components/shared.tsx',
  'unknown/new.md',
  'AGENTS.md',
])
  test(`critical or unknown path ${path}`, () =>
    assert.equal(classifyChanges(modify(path)).full, true));

for (const status of ['D', 'T', 'R', 'C'])
  test(`all ${status} changes force FULL`, () => {
    assert.equal(
      classifyChanges([
        { status, path: 'README.md', oldPath: '.github/workflows/ci.yml' },
      ]).full,
      true,
    );
  });

test('rename examines both paths, including safe destination', () => {
  for (const [oldPath, path] of [
    ['README.md', 'apps/api/src/file.ts'],
    ['apps/api/src/file.ts', 'README.md'],
  ])
    assert.equal(classifyChanges([{ status: 'R', oldPath, path }]).full, true);
});

test('unknown status, invalid path, empty or unavailable diff fail closed', () => {
  for (const changes of [
    [],
    null,
    [{ status: 'X', path: 'README.md' }],
    [{ status: 'M', path: '../README.md' }],
    [{ status: 'M' }],
  ])
    assert.equal(classifyChanges(changes).full, true);
  assert.equal(classifyChanges(modify('README.md'), true).full, true);
});

test('NUL parser preserves whitespace, newlines, Unicode and rename sources', () => {
  assert.deepEqual(
    parseNameStatus(
      'M\0docs/a\nb.md\0R100\0old name\0новое имя\0D\0README.md\0',
    ),
    [
      { status: 'M', path: 'docs/a\nb.md' },
      { status: 'R', oldPath: 'old name', path: 'новое имя' },
      { status: 'D', path: 'README.md' },
    ],
  );
});
for (const raw of [
  '',
  'M\0missing terminator',
  'R100\0one\0',
  'X\0README.md\0',
  'M\0\0',
])
  test(`reject malformed diff ${JSON.stringify(raw)}`, () =>
    assert.throws(() => parseNameStatus(raw)));

test('Draft docs uses FAST, Ready and subsequent pushes force FULL independent of labels/title', () => {
  const event = {
    action: 'synchronize',
    pull_request: {
      draft: true,
      head: { sha: head },
      base: { sha: base },
      title: 'skip full',
      labels: [{ name: 'skip-ci' }],
    },
  };
  const args = {
    eventName: 'pull_request',
    event,
    testedSha: merge,
    classification: classifyChanges(modify('README.md')),
  };
  assert.equal(planRun(args).full, false);
  assert.equal(
    planRun({ ...args, event: { ...event, action: 'ready_for_review' } }).full,
    true,
  );
  assert.equal(
    planRun({
      ...args,
      event: {
        ...event,
        pull_request: { ...event.pull_request, draft: false },
      },
    }).full,
    true,
  );
  assert.equal(
    planRun({ ...args, classification: classifyChanges([], true) }).full,
    true,
  );
});

test('main, merge queue and exact manual revision always run FULL', () => {
  for (const eventName of ['push', 'merge_group', 'workflow_dispatch'])
    assert.equal(
      planRun({
        eventName,
        event: { inputs: { expected_sha: head } },
        testedSha: head,
        classification: classifyChanges(modify('README.md')),
      }).full,
      true,
    );
  assert.throws(() =>
    planRun({
      eventName: 'workflow_dispatch',
      event: { inputs: { expected_sha: base } },
      testedSha: head,
      classification: {},
    }),
  );
  assert.throws(() =>
    planRun({
      eventName: 'workflow_dispatch',
      event: { inputs: { expected_sha: 'main' } },
      testedSha: head,
      classification: {},
    }),
  );
});
