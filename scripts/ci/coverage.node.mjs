import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkAddedLines } from './hygiene.mjs';
const read = (path) =>
  readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
const original = read('docs/ci/legacy-ci.yml.txt');
const full = read('.github/workflows/ci-full.yml');
const fast = read('.github/workflows/ci-fast.yml');
const fastBundle = read('scripts/ci/contracts.sh');
const lines = (...v) => v.join('\n') + '\n';
const checkoutPin = lines(
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
);
const policyAndHygiene = lines(
  '      - name: CI policy tests and diff hygiene',
  '        env:',
  '          CI_DIFF_BASE: ${{ needs.plan.outputs.base || github.event.before || github.sha }}',
  '        run: |',
  '          node --test scripts/ci/*.node.mjs',
  '          node scripts/ci/hygiene.mjs',
);
const visCatProof = lines(
  '      - name: VIS-CAT synthetic offline proof',
  '        env:',
  '          CI_DIFF_BASE: ${{ needs.plan.outputs.base || github.event.before || github.sha }}',
  '        run: |',
  '          if git cat-file -e "$CI_DIFF_BASE^{commit}" &&',
  '             git diff --quiet "$CI_DIFF_BASE" HEAD -- experiments/vis-cat-media-proof experiments/vis-cat-02b experiments/vis-cat-02c; then',
  '            exit 0',
  '          fi',
  '          test -f experiments/vis-cat-media-proof/run_offline.py || exit 0',
  '          proof_python="$RUNNER_TEMP/vis-cat-proof/bin/python"',
  '          uv venv "$RUNNER_TEMP/vis-cat-proof" --python 3.14.3',
  '          uv pip install --python "$proof_python" --require-hashes --only-binary :all: -r experiments/vis-cat-02b/requirements.txt',
  '          "$proof_python" -B experiments/vis-cat-media-proof/run_offline.py',
);
const importContract = lines(
  '      - name: Frozen R1-006 catalog import contract consistency',
  '        run: node --test docs/contracts/check-R1-006-contract.test.mjs',
);
const supplierContract = lines(
  '      - name: Frozen R1-007 supplier contract consistency',
  '        run: |',
  '          node docs/contracts/check-R1-007.mjs',
  '          node --test docs/contracts/check-R1-007.test.mjs',
  '          pnpm supplier:contract:check',
);
const cat03Acceptance = lines(
  '      - name: Frozen CAT-03 V2 contract and isolated route inventory',
  '        run: pnpm cat03:check',
);
const catalogTrace = lines(
  '      - name: R1-004B frozen contract trace',
  '        run: node .agent/tasks/R1-004B/verify-contract-lock.mjs',
);
function replaceOnce(source, before, after) {
  assert.equal(
    source.split(before).length,
    2,
    'expected a unique exact anchor',
  );
  return source.replace(before, after);
}
function section(source, start, end) {
  assert.equal(source.split(start).length, 2, 'expected a unique start');
  assert.equal(source.split(end).length, 2, 'expected a unique end');
  const a = source.indexOf(start) + start.length;
  const b = source.indexOf(end);
  assert(a < b, 'expected ordered section boundaries');
  return source.slice(a, b).trimEnd();
}
const ingestionAcceptance = [
  '      - name: R1-008B isolated supplier ingestion recovery and staff HTTP',
  '        run: |',
  '          pnpm ingestion:contract:check',
  '          pnpm test:r1-008b',
  '',
].join('\n');

const reviewAcceptance = [
  '      - name: R1-009A isolated individual supplier review and apply',
  '        run: pnpm test:r1-009a',
  '',
].join('\n');

const createAcceptance = [
  '      - name: R1-009B isolated staff CREATE and migration acceptance',
  '        run: pnpm test:r1-009b:create',
  '',
].join('\n');

test('the redundant legacy workflow is retired', () => {
  assert.equal(
    existsSync(new URL('../../.github/workflows/ci.yml', import.meta.url)),
    false,
  );
});
// Extend the frozen legacy job at exact, unique anchors. Do not normalize
// away arbitrary workflow text: every prior command, env, action, step order,
// cleanup and the already-approved additions still have to match literally.
function expectedFullJob() {
  const anchor = '  quality-and-integration:\n';
  assert.equal(original.split(anchor).length, 2);
  let expected = original.slice(original.indexOf(anchor) + anchor.length);
  const depth = '          fetch-depth: 0\n';
  expected = replaceOnce(expected, depth, depth + checkoutPin);
  const toolchain = '      - run: pnpm toolchain:check\n';
  expected = replaceOnce(
    expected,
    toolchain,
    policyAndHygiene + visCatProof + toolchain,
  );
  expected = replaceOnce(
    expected,
    catalogTrace,
    cat03Acceptance + catalogTrace,
  );
  expected = replaceOnce(
    expected,
    supplierContract,
    importContract + supplierContract,
  );
  const inquiry =
    '      - name: R1-010B disposable PostgreSQL, Redis and inquiry HTTP acceptance\n';
  expected = replaceOnce(
    expected,
    inquiry,
    ingestionAcceptance + reviewAcceptance + createAcceptance + inquiry,
  );
  return (
    lines(
      '    name: FULL CI',
      '    needs: plan',
      "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    ) + expected
  ).trimEnd();
}
function assertFullCoverage(workflow) {
  assert.equal(workflow.split('pnpm cat03:check').length, 2);
  assert.equal(
    workflow.split('node --test docs/contracts/check-R1-006-contract.test.mjs')
      .length,
    2,
  );
  assert.equal(
    section(workflow, '\n  full:\n', '\n  merge-gate:'),
    expectedFullJob(),
  );
}
test('FULL retains every original step, env and cleanup in exact order plus the mandatory CAT-03 step', () => {
  assertFullCoverage(full);
});
test('FULL rejects a missing, duplicate, altered, skipped or moved CAT-03 step', () => {
  const mutations = [
    [cat03Acceptance, ''],
    [cat03Acceptance, cat03Acceptance + cat03Acceptance],
    [
      cat03Acceptance,
      cat03Acceptance.replace('pnpm cat03:check', 'pnpm cat03:check || true'),
    ],
    [
      cat03Acceptance,
      cat03Acceptance.replace(
        '        run:',
        '        if: false\n        run:',
      ),
    ],
    [
      cat03Acceptance,
      cat03Acceptance.replace(
        '        run:',
        '        continue-on-error: true\n        run:',
      ),
    ],
    [cat03Acceptance + catalogTrace, catalogTrace + cat03Acceptance],
    [
      '        run: node scripts/ci/classify-changes.mjs\n',
      '        run: node scripts/ci/classify-changes.mjs\n' + cat03Acceptance,
    ],
  ];
  for (const [before, after] of mutations) {
    const changed = replaceOnce(full, before, after);
    assert.throws(() => assertFullCoverage(changed));
  }
});
test('FULL rejects missing, duplicate, altered, skipped or moved R1-006 contract steps', () => {
  const mutations = [
    [importContract, ''],
    [importContract, importContract + importContract],
    [
      importContract,
      importContract.replace('contract.test.mjs', 'contract.test.mjs || true'),
    ],
    [
      importContract,
      importContract.replace('        run:', '        if: false\n        run:'),
    ],
    [
      importContract,
      importContract.replace(
        '        run:',
        '        continue-on-error: true\n        run:',
      ),
    ],
    [importContract + supplierContract, supplierContract + importContract],
    [
      importContract,
      importContract.replace('Frozen R1-006', 'Optional R1-006'),
    ],
    [
      '        run: node scripts/ci/classify-changes.mjs\n',
      '        run: node scripts/ci/classify-changes.mjs\n' + importContract,
    ],
  ];
  for (const [before, after] of mutations) {
    const changed = replaceOnce(full, before, after);
    assert.throws(() => assertFullCoverage(changed));
  }
  const withoutImportContract = replaceOnce(full, importContract, '');
  const misplacedImportContract = replaceOnce(
    withoutImportContract,
    '        run: node scripts/ci/classify-changes.mjs\n',
    '        run: node scripts/ci/classify-changes.mjs\n' + importContract,
  );
  assert.throws(() => assertFullCoverage(misplacedImportContract));
});
test('FULL rejects removing, adding, altering or moving old steps, env, and cleanup', () => {
  const mutations = [
    ['      - run: pnpm db:validate\n', ''],
    [
      '      - run: pnpm db:validate\n',
      '      - run: pnpm db:validate\n      - run: echo unexpected\n',
    ],
    [
      '      - run: pnpm db:validate\n      - run: pnpm lint\n',
      '      - run: pnpm lint\n      - run: pnpm db:validate\n',
    ],
    ['      - run: pnpm lint\n', '      - run: pnpm lint || true\n'],
    [
      "      NEXT_TELEMETRY_DISABLED: '1'\n",
      "      NEXT_TELEMETRY_DISABLED: '0'\n",
    ],
    ['          pnpm install --frozen-lockfile\n', '          pnpm install\n'],
    [
      lines('        if: always()', '        run: pnpm compose:stop'),
      '        run: pnpm compose:stop\n',
    ],
    [
      policyAndHygiene,
      policyAndHygiene.replace(
        'node --test scripts/ci/*.node.mjs',
        'echo skip',
      ),
    ],
    [visCatProof, ''],
    [ingestionAcceptance, ''],
    [reviewAcceptance + createAcceptance, createAcceptance + reviewAcceptance],
  ];
  for (const [before, after] of mutations) {
    const changed = replaceOnce(full, before, after);
    assert.throws(() => assertFullCoverage(changed));
  }
});
test('FULL runs the R1-008B contract and isolated recovery suite', () => {
  assert.equal(full.split(ingestionAcceptance).length, 2);
});
test('FULL runs the isolated R1-009A individual apply suite', () => {
  assert.equal(full.split(reviewAcceptance).length, 2);
});

test('FULL runs the isolated R1-009B CREATE acceptance suite', () => {
  assert.equal(full.split(createAcceptance).length, 2);
});

const m46Trial = lines(
  '    name: M4.6 real isolated document admission',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 30',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Exercise guest upload, real ClamD, private parser and persisted candidates',
  '        run: python3 -B scripts/m46-owned-run.py',
).trimEnd();
const m46Gate = lines(
  '      - name: Require actual M4.6 hosted admission evidence',
  '        env:',
  '          M46_RESULT: ${{ needs.m46-admission.result }}',
  '        run: test "$M46_RESULT" = success',
);
function assertM46Coverage(source) {
  assert.equal(section(source, '\n  m46-admission:\n', '\n  plan:'), m46Trial);
  assert.equal(source.split(m46Gate).length, 2);
  assert(
    source.includes(
      'if: ${{ always() }}\n    needs: [plan, full, m46-admission]',
    ),
  );
}
test('M4.6 requires the actual isolated pipeline on the exact candidate before the FULL gate', () => {
  assertM46Coverage(full);
  for (const [before, after] of [
    ['run: python3 -B scripts/m46-owned-run.py', 'run: echo skipped'],
    [
      'run: python3 -B scripts/m46-owned-run.py',
      'run: python3 -B scripts/m46-owned-run.py || true',
    ],
    ['M46_RESULT: ${{ needs.m46-admission.result }}', 'M46_RESULT: success'],
    ['run: test "$M46_RESULT" = success', 'run: true'],
    ['needs: [plan, full, m46-admission]', 'needs: [plan, full]'],
  ])
    assert.throws(() => assertM46Coverage(replaceOnce(full, before, after)));
});

test('gate always runs, explicit required success and main groups are unique', () => {
  assert(
    full.includes(
      'if: ${{ always() }}\n    needs: [plan, full, m46-admission]',
    ),
  );
  assert(full.includes('run: test "$M46_RESULT" = success'));
  assert(full.includes('github.event.pull_request.number || github.run_id'));
  assert(
    full.includes(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
    ),
  );
  assert(!full.includes('pull_request_target'));
  assert(!full.includes('paths-ignore:'));
  for (const event of [
    'ready_for_review',
    'synchronize',
    'converted_to_draft',
    'edited',
    'workflow_dispatch',
    'merge_group',
  ])
    assert(full.includes(event));
});
test('limited added-line scanner detects signatures without disclosing data', () => {
  checkAddedLines('+const token = process.env.GITHUB_TOKEN;');
  assert.throws(() => checkAddedLines('+-----BEGIN ' + 'PRIVATE KEY-----'));
  assert.throws(() => checkAddedLines('+gh' + 'p_' + 'a'.repeat(36)));
  checkAddedLines('-gh' + 'p_' + 'a'.repeat(36));
});

test('manual FULL cannot emit the PR required merge-gate context', () => {
  assert(
    full.includes(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'Supplemental FULL evidence' || 'FULL merge gate' }}",
    ),
  );
});

function expectedFastBundle() {
  const block = original.slice(
    original.indexOf('      - name: Frozen R1-002'),
    original.indexOf('      - name: R1-004B isolated schema'),
  );
  const commands = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('        run: ') && !line.endsWith('|'))
      commands.push(line.slice(13));
    else if (line.startsWith('          ')) commands.push(line.slice(10));
  }
  // Keep the original frozen bundle exact; the new isolated specification
  // contract is an additional mandatory step at one explicit position.
  const inquiry = commands.indexOf('pnpm inquiry:contract:check');
  assert.ok(inquiry >= 0);
  commands.splice(inquiry + 1, 0, 'pnpm specification:contract:check');
  return lines(
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    ...commands,
    'pnpm cat03:check',
  ).trimEnd();
}
function assertFastBundle(bundle) {
  assert.equal(bundle.trimEnd(), expectedFastBundle());
}
test('FAST retains every original contract and lock command plus mandatory CAT-03 and isolated specification checks', () => {
  assertFastBundle(fastBundle);
});
test('FAST rejects missing, duplicate, changed, moved or fail-open additive checks, and changes to prior commands', () => {
  const cat03 = 'pnpm cat03:check\n';
  const lock = 'node .agent/tasks/R1-004B/verify-contract-lock.mjs\n';
  const spec = 'pnpm specification:contract:check\n';
  const inquiry = 'pnpm inquiry:contract:check\n';
  const mutations = [
    [spec, ''],
    [spec, spec + spec],
    [spec, 'pnpm specification:contract:check || true\n'],
    [inquiry + spec, spec + inquiry],
    [cat03, ''],
    [cat03, cat03 + cat03],
    [cat03, 'pnpm cat03:check || true\n'],
    [lock + cat03, cat03 + lock],
    ['set -euo pipefail\n', 'set +e\n'],
    [lock, ''],
    ['pnpm contract:check\n', 'pnpm contract:check || true\n'],
    [
      'pnpm contract:check\npnpm contract:test\n',
      'pnpm contract:test\npnpm contract:check\n',
    ],
    ['pnpm contract:test\n', 'pnpm contract:test\necho unexpected\n'],
  ];
  for (const [before, after] of mutations) {
    const changed = replaceOnce(fastBundle, before, after);
    assert.throws(() => assertFastBundle(changed));
  }
});
// Assert the bundle is actually required, not just present in a repository file.
const fastContractsJob = lines(
  '    name: Frozen contracts',
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 10',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          fetch-depth: 0',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: ./.github/actions/ci-setup',
  '      - run: pnpm db:validate',
  '      - run: bash scripts/ci/contracts.sh',
).trimEnd();
const fastRequiredGate = lines(
  '    name: FAST CI',
  '    if: ${{ always() }}',
  '    needs: [javascript, python, contracts]',
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 5',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
  '        with:',
  '          node-version-file: .node-version',
  '      - name: Require every FAST component',
  '        env:',
  '          FAST_RESULTS: \'{"javascript":"${{ needs.javascript.result }}","python":"${{ needs.python.result }}","contracts":"${{ needs.contracts.result }}"}\'',
  '        run: node scripts/ci/merge-gate.mjs --fast',
).trimEnd();
function assertFastWorkflow(workflow) {
  const gateAnchor = '\n  fast-gate:\n';
  assert.equal(
    section(workflow, '\n  contracts:\n', gateAnchor),
    fastContractsJob,
  );
  assert.equal(
    workflow.slice(workflow.indexOf(gateAnchor) + gateAnchor.length).trimEnd(),
    fastRequiredGate,
  );
}
test('FAST contract job has complete history and must run the bundle for its required gate', () => {
  assertFastWorkflow(fast);
});
test('FAST rejects skipping the contracts job, bundle or required gate dependency', () => {
  const mutations = [
    ['      - run: bash scripts/ci/contracts.sh\n', ''],
    [
      '      - run: bash scripts/ci/contracts.sh\n',
      '      - run: bash scripts/ci/contracts.sh || true\n',
    ],
    [
      '    name: Frozen contracts\n',
      '    name: Frozen contracts\n    if: false\n',
    ],
    [
      '    needs: [javascript, python, contracts]\n',
      '    needs: [javascript, python]\n',
    ],
    [
      '    needs: [javascript, python, contracts]\n',
      '    needs: [javascript, python, contracts]\n    continue-on-error: true\n',
    ],
    [
      '        run: node scripts/ci/merge-gate.mjs --fast\n',
      '        run: node scripts/ci/merge-gate.mjs --fast || true\n',
    ],
  ];
  for (const [before, after] of mutations) {
    const changed = replaceOnce(fast, before, after);
    assert.throws(() => assertFastWorkflow(changed));
  }
});

test('FULL is cancellable while failed planning still requests full acceptance', () => {
  const job = full.slice(
    full.indexOf('\n  full:'),
    full.indexOf('\n  merge-gate:'),
  );
  assert(
    job.includes(
      "if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    ),
  );
  assert(!job.includes('if: ${{ always() &&'));
  assert(
    full.includes(
      'if: ${{ always() }}\n    needs: [plan, full, m46-admission]',
    ),
  );
  assert(full.includes('run: test "$M46_RESULT" = success'));
  assert(job.includes('if: always()\n        run: pnpm compose:stop'));
});
