import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const contentAcceptance = lines(
  '      - name: Frozen R1-018 content contract, generated routes and legacy compatibility',
  '        run: |',
  '          pnpm content:check',
  '          pnpm content:compat:check',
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
  return source.replace(before, () => after);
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
const r1002bTrials = lines(
  '      - name: R1-002B PostgreSQL and Redis runtime acceptance (three independent trials)',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          runs="$(mktemp -d "$RUNNER_TEMP/r1-002b-trials-XXXXXXXX")"',
  '          for trial in 1 2 3; do',
  '            log="$runs/trial-$trial.log"',
  '            FORCE_COLOR=0 pnpm test:r1-002b | tee "$log"',
  '            if grep -q \'SKIP T-25\' "$log"; then exit 1; fi',
  "            node --input-type=module -e '",
  '              import { readFileSync } from "node:fs";',
  '              import { stripVTControlCharacters } from "node:util";',
  '              // The isolated worker may emit ANSI even under FORCE_COLOR=0.',
  '              const summaries = readFileSync(process.argv[1], "utf8")',
  '                .split(/\\r?\\n/)',
  '                .map((line) => stripVTControlCharacters(line))',
  '                .filter((line) => /^\\s*Tests\\s+/.test(line));',
  '              const proof = summaries.length === 1',
  '                ? /^\\s*Tests\\s+([1-9]\\d*) passed \\(([1-9]\\d*)\\)\\s*$/.exec(summaries[0])',
  '                : null;',
  '              if (!proof || proof[1] !== proof[2])',
  '                throw new Error("Expected one complete positive R1-002B test summary");',
  '            \' "$log"',
  '            test "$(grep -c \'^R1_002B_RUN \' "$log")" = 1',
  '            test "$(grep -c \'^R1_002B_CASES_VERIFIED 34/34 sha256=633a56da6fbce750bde59b4b043d8e7827e62ffc8e43d2775f7240a4346e5cde$\' "$log")" = 1',
  '            test "$(grep -c \'^R1_002B_RESOURCE_REPORT \' "$log")" = 1',
  '            test "$(grep -c \'^DOCKER_CLEANUP: CONFIRMED$\' "$log")" = 1',
  '            for redis_trial in 1 2 3; do',
  '              test "$(grep -c "PASS M1-06 Redis trial $redis_trial/3:" "$log")" = 1',
  '            done',
  '          done',
  '          test "$(awk \'/^R1_002B_RUN / {print $2}\' "$runs"/*.log | sort -u | wc -l)" = 3',
);

const m1DiagnosticsProof = lines(
  '      - name: M1 actual operational diagnostics outage and interruption proof',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          receipt="$(mktemp "$RUNNER_TEMP/m1-diag-XXXXXXXX")"',
  '          guard_receipt="$(mktemp "$RUNNER_TEMP/m1-diag-guard-XXXXXXXX")"',
  '          python3 -B scripts/m1-diagnostics-guards.test.py | tee "$guard_receipt"',
  '          test "$(grep -Fxc \'M1_DIAGNOSTICS_INTERRUPT_NEGATIVE_PASS repeated_signal=1 descendants_absent=1 receipt_absent=1\' "$guard_receipt")" -eq 1',
  '          test "$(grep -c \'^M1_DIAGNOSTICS_INTERRUPT_NEGATIVE_PASS \' "$guard_receipt")" -eq 1',
  '          python3 -B scripts/m1-diagnostics-proof.py | tee "$receipt"',
  '          expected="M1_DIAGNOSTICS_OUTAGE_PASS sha=$GITHUB_SHA tree=$(git rev-parse \'HEAD^{tree}\') next_nest=1 fastapi_nest=1 spoof_rejected=1 secrets_absent=1 cleanup=confirmed"',
  '          test "$(grep -Fxc "$expected" "$receipt")" -eq 1',
  '          test "$(grep -c \'^M1_DIAGNOSTICS_OUTAGE_PASS \' "$receipt")" -eq 1',
);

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
    cat03Acceptance + contentAcceptance + catalogTrace,
  );
  expected = replaceOnce(
    expected,
    supplierContract,
    importContract + supplierContract,
  );
  expected = replaceOnce(
    expected,
    lines(
      '      - name: R1-002B PostgreSQL and Redis runtime acceptance',
      '        run: pnpm test:r1-002b',
    ),
    r1002bTrials,
  );
  const build = '      - run: pnpm build\n';
  expected = replaceOnce(expected, build, build + m1DiagnosticsProof);
  const inquiry =
    '      - name: R1-010B disposable PostgreSQL, Redis and inquiry HTTP acceptance\n';
  expected = replaceOnce(
    expected,
    inquiry,
    ingestionAcceptance + reviewAcceptance + createAcceptance + inquiry,
  );
  expected += lines(
    '      - name: Unified foundation quick command',
    '        run: pnpm foundation:check --quick',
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
  for (const command of ['pnpm content:check', 'pnpm content:compat:check'])
    assert.equal(workflow.split(command).length, 2);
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
test('FULL requires exact M1 real diagnostics and interruption after the build', () => {
  assertFullCoverage(full);
  const proofCommand =
    'python3 -B scripts/m1-diagnostics-proof.py | tee "$receipt"';
  const interrupt = 'python3 -B scripts/m1-diagnostics-guards.test.py';
  for (const [before, after] of [
    [m1DiagnosticsProof, ''],
    [m1DiagnosticsProof, m1DiagnosticsProof + m1DiagnosticsProof],
    [
      m1DiagnosticsProof,
      m1DiagnosticsProof.replace(
        '        shell: bash',
        '        if: false\n        shell: bash',
      ),
    ],
    [
      m1DiagnosticsProof,
      m1DiagnosticsProof.replace(
        '        shell: bash',
        '        continue-on-error: true\n        shell: bash',
      ),
    ],
    [proofCommand, 'echo forged proof'],
    [proofCommand, proofCommand + ' || true'],
    [interrupt, 'echo skip interruption'],
    [
      'M1_DIAGNOSTICS_INTERRUPT_NEGATIVE_PASS repeated_signal=1 descendants_absent=1 receipt_absent=1',
      'M1_DIAGNOSTICS_INTERRUPT_NEGATIVE_PASS forged',
    ],
    [
      m1DiagnosticsProof,
      m1DiagnosticsProof.replace('sha=$GITHUB_SHA', 'sha=main'),
    ],
    [
      m1DiagnosticsProof,
      m1DiagnosticsProof.replace(
        'tree=$(git rev-parse',
        'tree=forged$(git rev-parse',
      ),
    ],
    [m1DiagnosticsProof, m1DiagnosticsProof.replace(' -eq 1', ' -ge 0')],
    [
      '      - run: pnpm build\n' + m1DiagnosticsProof,
      m1DiagnosticsProof + '      - run: pnpm build\n',
    ],
  ])
    assert.throws(() => assertFullCoverage(replaceOnce(full, before, after)));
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
    [cat03Acceptance + contentAcceptance, contentAcceptance + cat03Acceptance],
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
test('FULL rejects missing, duplicate, altered, skipped or moved R1-018 content checks', () => {
  for (const [before, after] of [
    [contentAcceptance, ''],
    [contentAcceptance, contentAcceptance + contentAcceptance],
    ['          pnpm content:check\n', ''],
    ['          pnpm content:compat:check\n', ''],
    [
      '          pnpm content:check\n',
      '          pnpm content:check || true\n',
    ],
    [
      '          pnpm content:compat:check\n',
      '          pnpm content:compat:check || true\n',
    ],
    [
      contentAcceptance,
      contentAcceptance.replace(
        '        run:',
        '        if: false\n        run:',
      ),
    ],
    [
      contentAcceptance,
      contentAcceptance.replace(
        '        run:',
        '        continue-on-error: true\n        run:',
      ),
    ],
    [contentAcceptance + catalogTrace, catalogTrace + contentAcceptance],
  ])
    assert.throws(() => assertFullCoverage(replaceOnce(full, before, after)));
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
    [
      lines(
        '      - name: Locked installs',
        '        run: |',
        '          pnpm install --frozen-lockfile',
      ),
      lines(
        '      - name: Locked installs',
        '        run: |',
        '          pnpm install',
      ),
    ],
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
    [
      lines(
        '      - name: Unified foundation quick command',
        '        run: pnpm foundation:check --quick',
      ),
      '',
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
  '    name: M4.6 real isolated final engineering and recovery',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 60',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Exercise actual public RFQ, engineering, handoff and paired recovery',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-final-XXXXXXXX")"',
  '          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-owned-run.py',
  '          python3 -B scripts/m46-final-ledger-check.py "$task_temp" "$GITHUB_SHA"',
).trimEnd();
const m46Gate = lines(
  '      - name: Require actual M4.6 hosted admission evidence',
  '        env:',
  '          M46_RESULT: ${{ needs.m46-admission.result }}',
  '        run: test "$M46_RESULT" = success',
);
const m2ContentTrial = lines(
  '    name: M2 R1-018 actual isolated content and CAT-03 default-closed acceptance',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 60',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
  '        with:',
  '          node-version-file: .node-version',
  '      - uses: pnpm/action-setup@v4',
  '        with:',
  '          version: 11.25.0',
  '      - name: Pinned native PostgreSQL, Redis, actual content browser, and closed CAT-03',
  '        shell: bash',
  '        run: bash scripts/ci/r1-018-native-hosted.sh',
).trimEnd();
const m2ContentGate = lines(
  '      - name: Require actual R1-018 and CAT-03 closed-current isolated evidence',
  '        env:',
  '          M2_CONTENT_RESULT: ${{ needs.m2-content-isolated.result }}',
  '        run: test "$M2_CONTENT_RESULT" = success',
);
function assertM2ContentCoverage(source) {
  assert.equal(
    section(source, '\n  m2-content-isolated:\n', '\n  m1-windows-boundaries:'),
    m2ContentTrial,
  );
  assert.equal(source.split(m2ContentGate).length, 2);
  assert(source.includes('if: ${{ always() }}\n' + m46Needs));
}
test('FULL requires actual isolated R1-018 and default-closed CAT-03 on the exact candidate', () => {
  assertM2ContentCoverage(full);
  for (const [before, after] of [
    ['run: bash scripts/ci/r1-018-native-hosted.sh', 'run: echo skipped'],
    [
      'run: bash scripts/ci/r1-018-native-hosted.sh',
      'run: bash scripts/ci/r1-018-native-hosted.sh || true',
    ],
    [
      m2ContentTrial,
      m2ContentTrial.replace('ref: ${{ github.sha }}', 'ref: main'),
    ],
    [
      m2ContentTrial,
      m2ContentTrial.replace(
        'persist-credentials: false',
        'persist-credentials: true',
      ),
    ],
    [m2ContentTrial, m2ContentTrial.replace(/if: .+/, 'if: false')],
    [m2ContentGate, ''],
    [
      'M2_CONTENT_RESULT: ${{ needs.m2-content-isolated.result }}',
      'M2_CONTENT_RESULT: success',
    ],
    ['run: test "$M2_CONTENT_RESULT" = success', 'run: true'],
    [m46Needs, m46Needs.replace('        m2-content-isolated,\n', '')],
  ])
    assert.throws(() =>
      assertM2ContentCoverage(replaceOnce(full, before, after)),
    );
});
const nativeM1OperatorProof = lines(
  '# Separately named M1 DB subproof. Reuse ONLY the already pinned PG18.6 build.',
  'node --test apps/api/scripts/operator-database.node.mjs',
  'node apps/api/scripts/verify-operator-target.mjs --pg-bin "$work/pg/bin" --commit "$GITHUB_SHA" | tee "$work/m1-operator.log"',
  'node scripts/ci/m1-operator-native-receipt.mjs "$work/m1-operator.log" "$GITHUB_SHA" "$(git rev-parse \'HEAD^{tree}\')"',
);
const rc09NativeCommands = [
  'node --test scripts/rc09/guards.test.mjs',
  'node scripts/rc09/rehearse.mjs --pg-bin "$work/pg/bin" --commit "$GITHUB_SHA" | tee "$work/rc09-recovery.json"',
  'node scripts/rc09/receipt.mjs "$work/rc09-recovery.json" "$GITHUB_SHA" "$(git rev-parse \'HEAD^{tree}\')"',
];
const rc09NativeProof = lines(
  '# M6 only: reuse the pinned binaries, never a DB/volume/key or backup artifact.',
  ...rc09NativeCommands,
);
function assertNativeM1OperatorCoverage(source) {
  assert.equal(
    section(
      source,
      'pnpm install --frozen-lockfile\n',
      'pnpm --filter @stdu/api db:generate',
    ),
    (nativeM1OperatorProof + rc09NativeProof).trimEnd(),
  );
  for (const command of [
    'node --test apps/api/scripts/operator-database.node.mjs',
    'node apps/api/scripts/verify-operator-target.mjs',
    'node scripts/ci/m1-operator-native-receipt.mjs',
    ...rc09NativeCommands,
    'python3 -B scripts/ci/r1-018-native-receipt.py',
  ])
    assert.equal(source.split(command).length, 2);
  assert(source.includes('set -euo pipefail\n'));
  assert(!/\|\|\s*true|\bset\s+\+e\b|\bexit\s+0\b/.test(source));
}
test('Pinned native runner requires independent M1 DB negative evidence and existing M2 receipt', () => {
  const script = read('scripts/ci/r1-018-native-hosted.sh');
  assertNativeM1OperatorCoverage(script);
  for (const [before, after] of [
    [nativeM1OperatorProof, ''],
    [nativeM1OperatorProof, nativeM1OperatorProof + nativeM1OperatorProof],
    [
      'node --test apps/api/scripts/operator-database.node.mjs',
      'echo skip db tests',
    ],
    ['node apps/api/scripts/verify-operator-target.mjs', 'echo forge'],
    ['node scripts/ci/m1-operator-native-receipt.mjs', 'echo forge receipt'],
    [
      nativeM1OperatorProof,
      nativeM1OperatorProof.replace('$GITHUB_SHA', 'main'),
    ],
    [
      nativeM1OperatorProof,
      nativeM1OperatorProof.replace('| tee', '|| true | tee'),
    ],
    ['set -euo pipefail', 'set +e'],
    ['python3 -B scripts/ci/r1-018-native-receipt.py', 'echo skip m2 receipt'],
    [
      'pnpm install --frozen-lockfile\n' + nativeM1OperatorProof,
      nativeM1OperatorProof + 'pnpm install --frozen-lockfile\n',
    ],
  ])
    assert.throws(() =>
      assertNativeM1OperatorCoverage(replaceOnce(script, before, after)),
    );
});
test('Mandatory native RC-09 guards, genuine PG execution and exact commit/tree receipt cannot be silently removed or weakened', () => {
  const script = read('scripts/ci/r1-018-native-hosted.sh');
  assertNativeM1OperatorCoverage(script);
  for (const command of rc09NativeCommands) {
    for (const replacement of [
      '',
      '# ' + command,
      command + ' || true',
      command + '\n' + command,
    ]) {
      assert.throws(() =>
        assertNativeM1OperatorCoverage(
          replaceOnce(script, command, replacement),
        ),
      );
    }
  }
  for (const [command, replacement] of [
    [rc09NativeProof, ''],
    [
      nativeM1OperatorProof + rc09NativeProof,
      rc09NativeProof + nativeM1OperatorProof,
    ],
    [
      rc09NativeCommands[1],
      rc09NativeCommands[1].replace('| tee', '|| true | tee'),
    ],
    [
      rc09NativeCommands[1],
      rc09NativeCommands[1].replace('$GITHUB_SHA', 'main'),
    ],
    [
      rc09NativeCommands[2],
      rc09NativeCommands[2].replace('HEAD^{tree}', 'main^{tree}'),
    ],
    [rc09NativeCommands[2], 'echo RC09_SYNTHETIC_RESTORE_CONFIRMED'],
  ])
    assert.throws(() =>
      assertNativeM1OperatorCoverage(replaceOnce(script, command, replacement)),
    );
});
const m46Needs = lines(
  '    needs:',
  '      [',
  '        plan,',
  '        full,',
  '        m2-content-isolated,',
  '        m1-windows-boundaries,',
  '        m1-ordinary-lifecycle,',
  '        m3-extracted-csv,',
  '        m3-extracted-pdf,',
  '        m46-admission,',
  '        m46-pdf-dry,',
  '        m46-pdf-db-dry,',
  '        m46-pdf-db-controlled,',
  '        m46-pdf-positive,',
  '        m46-pdf-positive-controlled,',
  '        m46-pdf-extraction,',
  '        m46-pdf-extraction-controlled,',
  '        m46-pdf-technical,',
  '        m46-pdf-technical-controlled,',
  '        m46-pdf-restore,',
  '        m46-xlsx-dry,',
  '        m46-xlsx-literal,',
  '        m46-xlsx-db-dry,',
  '        m46-xlsx-db-controlled,',
  '      ]',
).trimEnd();
function assertM46Coverage(source) {
  assert.equal(section(source, '\n  m46-admission:\n', '\n  plan:'), m46Trial);
  assert.equal(source.split(m46Gate).length, 2);
  assert(source.includes('if: ${{ always() }}\n' + m46Needs));
}
test('M4.6 requires the actual isolated pipeline on the exact candidate before the FULL gate', () => {
  assertM46Coverage(full);
  for (const [before, after] of [
    [
      'RUNNER_TEMP="$task_temp" python3 -B scripts/m46-owned-run.py',
      'echo skipped',
    ],
    [
      'RUNNER_TEMP="$task_temp" python3 -B scripts/m46-owned-run.py',
      'RUNNER_TEMP="$task_temp" python3 -B scripts/m46-owned-run.py || true',
    ],
    [
      'python3 -B scripts/m46-final-ledger-check.py "$task_temp" "$GITHUB_SHA"',
      'echo skipped',
    ],
    [
      'python3 -B scripts/m46-final-ledger-check.py "$task_temp" "$GITHUB_SHA"',
      'python3 -B scripts/m46-final-ledger-check.py "$task_temp" "$GITHUB_SHA" || true',
    ],
    ['M46_RESULT: ${{ needs.m46-admission.result }}', 'M46_RESULT: success'],
    ['run: test "$M46_RESULT" = success', 'run: true'],
    [m46Needs, m46Needs.replace('        m46-admission,\n', '')],
  ])
    assert.throws(() => assertM46Coverage(replaceOnce(full, before, after)));
});

const pdfDryTrial = lines(
  '    name: M4.6 PDF-TEXT-1 real isolated component evidence (no admission)',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 60',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Genuine pinned evaluator tests, scanner observations and verified cleanup',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          # Host Python orchestrates Docker with stdlib only. All profile and adapter tests run in the pinned evaluator.',
  '          python3 -I -B -c \'import sys; sys.exit(0 if sys.version_info >= (3, 12) else "host Python 3.12+ required")\'',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-evidence-XXXXXXXX")"',
  '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-pdf-profile/hosted/run.py',
  '          python3 -I -B - "$task_temp" "$GITHUB_SHA" <<\'PY\'',
  '          import json, pathlib, sys',
  '          root = pathlib.Path(sys.argv[1])',
  '          ledgers = list(root.glob("stdu-m46-pdf-*/ledger.json"))',
  '          if len(ledgers) != 1 or ledgers[0].is_symlink() or ledgers[0].parent.is_symlink() or not ledgers[0].is_file():',
  '              raise SystemExit("Required exact PDF dry ledger missing")',
  '          with ledgers[0].open("rb") as source:',
  '              raw = source.read(131073)',
  '          if len(raw) > 131072:',
  '              raise SystemExit("PDF dry ledger exceeded limit")',
  '          ledger = json.loads(raw)',
  '          if ledger.get("source_commit") != sys.argv[2] or ledger.get("result") != "PASS_REAL_ISOLATED_COMPONENT_ONLY" or ledger.get("cleanup") != "CONFIRMED" or ledger.get("residual") != []:',
  '              raise SystemExit("PDF dry evidence/cleanup mismatch")',
  '          if ledger.get("positive", {}).get("authority") != "NONE" or ledger.get("negative", {}).get("authority") != "NONE" or not ledger.get("resources") or any(r.get("cleanup") != "ABSENT" for r in ledger["resources"]):',
  '              raise SystemExit("PDF dry authority/resource mismatch")',
  '          negative = ledger["negative"]',
  '          if negative.get("python_version") != "3.12.16" or negative.get("pikepdf_version") != "10.19.0" or negative.get("libqpdf_version") != "12.4.4":',
  '              raise SystemExit("Pinned PDF evaluator runtime missing")',
  '          counts = {"functional_tests": 22, "verifier_tests": 10, "host_policy_tests": 9}',
  '          if any(type(negative.get(k)) is not int or negative[k] < n for k, n in counts.items()):',
  '              raise SystemExit("Pinned PDF evaluator test groups missing")',
  '          print("PDF_DRY_EVIDENCE " + json.dumps({k: ledger[k] for k in ("source_commit", "run", "result", "cleanup", "positive", "negative", "resources")}, separators=(",", ":"), sort_keys=True))',
  '          PY',
).trimEnd();
const m3RuntimeGate = lines(
  '      - name: Require both actual M3 retained-file comparisons and verified cleanup',
  '        env:',
  '          M3_CSV_RESULT: ${{ needs.m3-extracted-csv.result }}',
  '          M3_PDF_RESULT: ${{ needs.m3-extracted-pdf.result }}',
  '        run: test "$M3_CSV_RESULT" = success && test "$M3_PDF_RESULT" = success',
).trimEnd();
const fullMergeGate = lines(
  "    name: ${{ github.event_name == 'workflow_dispatch' && 'Supplemental FULL evidence' || 'FULL merge gate' }}",
  '    if: ${{ always() }}',
  m46Needs,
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
  m2ContentGate.trimEnd(),
  '      - name: Require native Windows foundation boundary tests',
  '        env:',
  '          M1_WINDOWS_RESULT: ${{ needs.m1-windows-boundaries.result }}',
  '        run: test "$M1_WINDOWS_RESULT" = success',
  '      - name: Require actual M1 ordinary persistent lifecycle and verified cleanup',
  '        env:',
  '          M1_ORDINARY_RESULT: ${{ needs.m1-ordinary-lifecycle.result }}',
  '        run: test "$M1_ORDINARY_RESULT" = success',
  m3RuntimeGate,
  '      - name: Require actual M4.6 hosted admission evidence',
  '        env:',
  '          M46_RESULT: ${{ needs.m46-admission.result }}',
  '        run: test "$M46_RESULT" = success',
  '      - name: Require actual PDF-TEXT-1 hosted evidence and verified cleanup',
  '        env:',
  '          M46_PDF_DRY_RESULT: ${{ needs.m46-pdf-dry.result }}',
  '        run: test "$M46_PDF_DRY_RESULT" = success',
  '      - name: Require actual DB-bound PDF dry evidence without admission',
  '        env:',
  '          M46_PDF_DB_DRY_RESULT: ${{ needs.m46-pdf-db-dry.result }}',
  '        run: test "$M46_PDF_DB_DRY_RESULT" = success',
  '      - name: Require separate controlled PDF DB contract evidence',
  '        env:',
  '          M46_PDF_DB_CONTROLLED_RESULT: ${{ needs.m46-pdf-db-controlled.result }}',
  '        run: test "$M46_PDF_DB_CONTROLLED_RESULT" = success',
  '      - name: Require actual sealed PDF positive scan-only evidence',
  '        env:',
  '          M46_PDF_POSITIVE_RESULT: ${{ needs.m46-pdf-positive.result }}',
  '        run: test "$M46_PDF_POSITIVE_RESULT" = success',
  '      - name: Require separate controlled PDF positive contract and verifier tests',
  '        env:',
  '          M46_PDF_POSITIVE_CONTROLLED_RESULT: ${{ needs.m46-pdf-positive-controlled.result }}',
  '        run: test "$M46_PDF_POSITIVE_CONTROLLED_RESULT" = success',
  '      - name: Require actual sealed PDF extraction and physical provenance',
  '        env:',
  '          M46_PDF_EXTRACTION_RESULT: ${{ needs.m46-pdf-extraction.result }}',
  '        run: test "$M46_PDF_EXTRACTION_RESULT" = success',
  '      - name: Require separate controlled PDF extraction contract and pinned tests',
  '        env:',
  '          M46_PDF_EXTRACTION_CONTROLLED_RESULT: ${{ needs.m46-pdf-extraction-controlled.result }}',
  '        run: test "$M46_PDF_EXTRACTION_CONTROLLED_RESULT" = success',
  '      - name: Require actual sealed PDF retained technical workflow',
  '        env:',
  '          M46_PDF_TECHNICAL_RESULT: ${{ needs.m46-pdf-technical.result }}',
  '        run: test "$M46_PDF_TECHNICAL_RESULT" = success',
  '      - name: Require separate controlled retained PDF proof',
  '        env:',
  '          M46_PDF_TECHNICAL_CONTROLLED_RESULT: ${{ needs.m46-pdf-technical-controlled.result }}',
  '        run: test "$M46_PDF_TECHNICAL_CONTROLLED_RESULT" = success',
  '      - name: Require actual sealed PDF paired recovery and verified cleanup',
  '        env:',
  '          M46_PDF_RESTORE_RESULT: ${{ needs.m46-pdf-restore.result }}',
  '        run: test "$M46_PDF_RESTORE_RESULT" = success',
  '      - name: Require actual XLSX-TEXT-1 dry evidence without admission',
  '        env:',
  '          M46_XLSX_DRY_RESULT: ${{ needs.m46-xlsx-dry.result }}',
  '        run: test "$M46_XLSX_DRY_RESULT" = success',
  '      - name: Require actual mapped XLSX literal detection without admission',
  '        env:',
  '          M46_XLSX_LITERAL_RESULT: ${{ needs.m46-xlsx-literal.result }}',
  '        run: test "$M46_XLSX_LITERAL_RESULT" = success',
  '      - name: Require actual sealed XLSX literal DB-bound dry evidence without admission',
  '        env:',
  '          M46_XLSX_DB_DRY_RESULT: ${{ needs.m46-xlsx-db-dry.result }}',
  '        run: test "$M46_XLSX_DB_DRY_RESULT" = success',
  '      - name: Require separate controlled sealed XLSX literal DB contract evidence',
  '        env:',
  '          M46_XLSX_DB_CONTROLLED_RESULT: ${{ needs.m46-xlsx-db-controlled.result }}',
  '        run: test "$M46_XLSX_DB_CONTROLLED_RESULT" = success',
  '      - name: Require successful FULL for the exact live revision',
  '        env:',
  '          GITHUB_TOKEN: ${{ github.token }}',
  '          PLAN_JSON: ${{ needs.plan.outputs.json }}',
  '          PLAN_RESULT: ${{ needs.plan.result }}',
  '          FULL_RESULT: ${{ needs.full.result }}',
  '        run: node scripts/ci/merge-gate.mjs',
).trimEnd();
function assertPdfDryCoverage(source) {
  assert.equal(
    section(source, '\n  m46-pdf-dry:\n', '\n  m46-admission:'),
    pdfDryTrial,
  );
  const begin = '\n  merge-gate:\n';
  assert.equal(source.split(begin).length, 2, 'expected one merge gate');
  assert.equal(
    source.slice(source.indexOf(begin) + begin.length).trimEnd(),
    fullMergeGate,
  );
}

function m3RuntimeJob(format) {
  const csv = format === 'csv';
  return lines(
    `    name: M3 SRC-07 retained ${csv ? 'CSV' : 'sealed PDF'} and unlinked supplier comparison`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${csv ? 60 : 75}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    ...(csv
      ? [
          '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
          '        with:',
          '          node-version-file: .node-version',
          '      - name: M3 retained-file witness unit tests (not runtime evidence)',
          '        run: node --test scripts/m3-extracted-browser-proof.node.mjs',
          '      - name: M3 retained-file launcher ledger unit tests (not runtime evidence)',
          '        run: python3 -B scripts/m3-extracted-launcher.test.py',
        ]
      : []),
    `      - name: Real isolated ${csv ? 'CSV' : 'sealed PDF'} row, exact SKU, two offers and verified cleanup`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m3-extracted-${format}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m3-extracted-owned-run.py --format ${format} | tee "$task_temp/runtime.log"`,
    `          test "$(grep -c '^M3_FILE_RUNTIME_PASS:' "$task_temp/runtime.log")" = 1`,
    `          grep -Fxq "M3_FILE_RUNTIME_PASS:${format}:$GITHUB_SHA" "$task_temp/runtime.log"`,
    '          find "$task_temp" -type f -name ledger.json -print0 >"$task_temp/ledger-paths"',
    `          mapfile -d '' -t ledgers <"$task_temp/ledger-paths"`,
    '          test "${#ledgers[@]}" = 1',
    `          python3 -B scripts/m3-extracted-owned-run.py --verify-ledger "\${ledgers[0]}" --format ${format} --commit "$GITHUB_SHA"`,
  ).trimEnd();
}

test('both exact M3 hosted file workflows and their shared witness unit tests are mandatory', () => {
  for (const [format, start, end] of [
    ['csv', '\n  m3-extracted-csv:\n', '\n  m3-extracted-pdf:'],
    ['pdf', '\n  m3-extracted-pdf:\n', '\n  m46-xlsx-dry:'],
  ]) {
    assert.equal(section(full, start, end), m3RuntimeJob(format));
  }
  assertPdfDryCoverage(full);
  const gate =
    'test "$M3_CSV_RESULT" = success && test "$M3_PDF_RESULT" = success';
  for (const csv of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    for (const pdf of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const env = {};
      if (csv !== undefined) env.M3_CSV_RESULT = csv;
      if (pdf !== undefined) env.M3_PDF_RESULT = pdf;
      const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
      assert.equal(result.error, undefined);
      assert.equal(
        result.status,
        csv === 'success' && pdf === 'success' ? 0 : 1,
      );
    }
  }
});

test('PDF dry evidence is mandatory, exact, bounded and separate from admission', () => {
  assertM46Coverage(full);
  assertFullCoverage(full);
  assertPdfDryCoverage(full);
  assert.throws(() =>
    assertPdfDryCoverage(
      replaceOnce(
        full,
        pdfDryTrial,
        pdfDryTrial.replaceAll('set -euo pipefail', 'set +e'),
      ),
    ),
  );
  for (const [before, after] of [
    [
      '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-pdf-profile/hosted/run.py',
      '          true # skipped real dry evidence',
    ],
    [
      '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-pdf-profile/hosted/run.py',
      '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-pdf-profile/hosted/run.py || true',
    ],
    ['persist-credentials: false', 'persist-credentials: true'],
    ['ref: $' + '{{ github.sha }}', 'ref: main'],
    ['timeout-minutes: 60', 'timeout-minutes: 60\n    continue-on-error: true'],
    [
      "if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
      'if: false',
    ],
    ['negative.get("python_version") != "3.12.16"', 'False'],
    ['negative.get("pikepdf_version") != "10.19.0"', 'False'],
    ['negative.get("libqpdf_version") != "12.4.4"', 'False'],
    ['"verifier_tests": 10', '"verifier_tests": 0'],
    ['"host_policy_tests": 9', '"host_policy_tests": 0'],
    ['ledger.get("cleanup") != "CONFIRMED"', 'False'],
    ['ledger.get("source_commit") != sys.argv[2]', 'False'],
    ['ledger.get("residual") != []', 'False'],
  ]) {
    const badJob = replaceOnce(pdfDryTrial, before, after);
    assert.throws(() =>
      assertPdfDryCoverage(replaceOnce(full, pdfDryTrial, badJob)),
    );
  }
  assert.throws(() =>
    assertPdfDryCoverage(replaceOnce(full, pdfDryTrial, '    if: false')),
  );
  for (const [before, after] of [
    [m46Needs, m46Needs.replace('        m46-pdf-dry,\n', '')],
    [
      'M46_PDF_DRY_RESULT: ${{ needs.m46-pdf-dry.result }}',
      'M46_PDF_DRY_RESULT: success',
    ],
    ['run: test "$M46_PDF_DRY_RESULT" = success', 'run: true'],
    [
      'run: test "$M46_PDF_DRY_RESULT" = success',
      'if: false\n        run: test "$M46_PDF_DRY_RESULT" = success',
    ],
    ['timeout-minutes: 5', 'timeout-minutes: 5\n    continue-on-error: true'],
    ['if: ${{ always() }}', 'if: false'],
    [
      'run: node scripts/ci/merge-gate.mjs',
      'run: node scripts/ci/merge-gate.mjs || true',
    ],
  ]) {
    const badGate = replaceOnce(fullMergeGate, before, after);
    assert.throws(() =>
      assertPdfDryCoverage(replaceOnce(full, fullMergeGate, badGate)),
    );
  }
});

const pdfDbTrial = (mode, name, timeout, step) =>
  lines(
    `    name: ${name}`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${timeout}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    `      - name: ${step}`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-db-${mode}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-pdf-db-owned-run.py --${mode}`,
    `          python3 -B scripts/m46-pdf-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
  ).trimEnd();
const pdfDbGenuineTrial = pdfDbTrial(
  'genuine',
  'M4.6 PDF-TEXT-1 real isolated DB-bound dry evidence (no admission)',
  40,
  'Real uploaded sealed PDF, raw and independent decoded observations and negative DB closure',
);
const pdfDbControlledTrial = pdfDbTrial(
  'controlled',
  'M4.6 PDF DB dry controlled contract (separate fresh isolated PostgreSQL)',
  25,
  'Controlled isolated PostgreSQL role, generation, replay, expiry and rollback regressions (no scanner evidence)',
);
function assertPdfDbCoverage(source) {
  assert.equal(
    section(source, '\n  m46-pdf-db-dry:\n', '\n  m46-pdf-db-controlled:'),
    pdfDbGenuineTrial,
  );
  assert.equal(
    section(source, '\n  m46-pdf-db-controlled:\n', '\n  m46-pdf-dry:'),
    pdfDbControlledTrial,
  );
  assertPdfDryCoverage(source);
  assertM46Coverage(source);
}
test('PDF DB dry requires both genuine bounded evidence and separate controlled SQL on the exact candidate', () => {
  assertPdfDbCoverage(full);
  for (const [mode, job] of [
    ['genuine', pdfDbGenuineTrial],
    ['controlled', pdfDbControlledTrial],
  ]) {
    for (const [before, after] of [
      ['set -euo pipefail', 'set +e'],
      ['persist-credentials: false', 'persist-credentials: true'],
      ['ref: $' + '{{ github.sha }}', 'ref: main'],
      [
        'if: $' +
          "{{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
        'if: false',
      ],
      [
        `scripts/m46-pdf-db-owned-run.py --${mode}`,
        `scripts/m46-pdf-db-owned-run.py --${mode} || true`,
      ],
      [`scripts/m46-pdf-db-owned-run.py --${mode}`, 'echo skipped'],
      [
        `scripts/m46-pdf-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        'echo skipped',
      ],
      [
        `scripts/m46-pdf-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        `scripts/m46-pdf-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA" || true`,
      ],
    ]) {
      assert.throws(() =>
        assertPdfDbCoverage(
          replaceOnce(full, job, replaceOnce(job, before, after)),
        ),
      );
    }
  }
  for (const [job, variable] of [
    ['m46-pdf-db-dry', 'M46_PDF_DB_DRY_RESULT'],
    ['m46-pdf-db-controlled', 'M46_PDF_DB_CONTROLLED_RESULT'],
  ]) {
    const needs = m46Needs;
    const binding = variable + ': $' + `{{ needs.${job}.result }}`;
    const gate = `test "$${variable}" = success`;
    for (const [before, after] of [
      [needs, needs.replace(`        ${job},\n`, '')],
      [binding, variable + ': success'],
      ['run: ' + gate, 'run: true'],
      ['run: ' + gate, 'if: false\n        run: ' + gate],
    ]) {
      assert.throws(() =>
        assertPdfDbCoverage(
          replaceOnce(
            full,
            fullMergeGate,
            replaceOnce(fullMergeGate, before, after),
          ),
        ),
      );
    }
    for (const state of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const env = state === undefined ? {} : { [variable]: state };
      const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
      assert.equal(result.error, undefined);
      assert.equal(result.status, state === 'success' ? 0 : 1);
    }
  }
});

const pdfPositiveTrial = (mode, name, timeout, step) =>
  lines(
    `    name: ${name}`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${timeout}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    `      - name: ${step}`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-positive-${mode}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-pdf-positive-owned-run.py --${mode}`,
    `          python3 -B scripts/m46-pdf-positive-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
  ).trimEnd();
const pdfPositiveGenuineTrial = pdfPositiveTrial(
  'genuine',
  'M4.6 sealed PDF-TEXT-1 real isolated positive scan-only evidence',
  45,
  'Real uploaded sealed PDF, independent complete decoded observations and positive scan-only closure',
);
const pdfPositiveControlledTrial = pdfPositiveTrial(
  'controlled',
  'M4.6 sealed PDF positive controlled contract (separate fresh isolated PostgreSQL)',
  30,
  'Controlled PostgreSQL role and rollback regressions and networkless pinned verifier tests',
);
function assertPdfPositiveCoverage(source) {
  assert.equal(
    section(
      source,
      '\n  m46-pdf-positive:\n',
      '\n  m46-pdf-positive-controlled:',
    ),
    pdfPositiveGenuineTrial,
  );
  assert.equal(
    section(
      source,
      '\n  m46-pdf-positive-controlled:\n',
      '\n  m46-pdf-db-dry:',
    ),
    pdfPositiveControlledTrial,
  );
  assertPdfDbCoverage(source);
}
test('PDF positive scan-only requires both genuine bounded evidence and separate controlled SQL on the exact candidate', () => {
  assertPdfPositiveCoverage(full);
  for (const [mode, job] of [
    ['genuine', pdfPositiveGenuineTrial],
    ['controlled', pdfPositiveControlledTrial],
  ]) {
    for (const [before, after] of [
      ['set -euo pipefail', 'set +e'],
      ['persist-credentials: false', 'persist-credentials: true'],
      ['ref: $' + '{{ github.sha }}', 'ref: main'],
      [
        'if: $' +
          "{{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
        'if: false',
      ],
      [
        `scripts/m46-pdf-positive-owned-run.py --${mode}`,
        `scripts/m46-pdf-positive-owned-run.py --${mode} || true`,
      ],
      [`scripts/m46-pdf-positive-owned-run.py --${mode}`, 'echo skipped'],
      [
        `scripts/m46-pdf-positive-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        'echo skipped',
      ],
      [
        `scripts/m46-pdf-positive-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        `scripts/m46-pdf-positive-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA" || true`,
      ],
    ]) {
      assert.throws(() =>
        assertPdfPositiveCoverage(
          replaceOnce(full, job, replaceOnce(job, before, after)),
        ),
      );
    }
  }
  for (const [job, variable] of [
    ['m46-pdf-positive', 'M46_PDF_POSITIVE_RESULT'],
    ['m46-pdf-positive-controlled', 'M46_PDF_POSITIVE_CONTROLLED_RESULT'],
  ]) {
    const needs = m46Needs;
    const binding = variable + ': $' + `{{ needs.${job}.result }}`;
    const gate = `test "$${variable}" = success`;
    for (const [before, after] of [
      [needs, needs.replace(`        ${job},\n`, '')],
      [binding, variable + ': success'],
      ['run: ' + gate, 'run: true'],
      ['run: ' + gate, 'if: false\n        run: ' + gate],
    ]) {
      assert.throws(() =>
        assertPdfPositiveCoverage(
          replaceOnce(
            full,
            fullMergeGate,
            replaceOnce(fullMergeGate, before, after),
          ),
        ),
      );
    }
    for (const state of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const env = state === undefined ? {} : { [variable]: state };
      const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
      assert.equal(result.error, undefined);
      assert.equal(result.status, state === 'success' ? 0 : 1);
    }
  }
});

const pdfExtractionTrial = (mode, name, timeout, step) =>
  lines(
    `    name: ${name}`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${timeout}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    `      - name: ${step}`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-extraction-${mode}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-pdf-extraction-owned-run.py --${mode}`,
    `          python3 -B scripts/m46-pdf-extraction-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
  ).trimEnd();
const pdfExtractionGenuineTrial = pdfExtractionTrial(
  'genuine',
  'M4.6 sealed PDF-TEXT-1 real isolated extraction and physical provenance',
  60,
  'Real sealed PDF through independent scan, current fenced private parser, retained physical rows and rollback',
);
const pdfExtractionControlledTrial = pdfExtractionTrial(
  'controlled',
  'M4.6 sealed PDF extraction controlled contract (separate fresh isolated PostgreSQL)',
  40,
  'Controlled PostgreSQL role and atomic rollback regressions and separate networkless pinned verifier and parser tests',
);
function assertPdfExtractionCoverage(source) {
  assert.equal(
    section(
      source,
      '\n  m46-pdf-extraction:\n',
      '\n  m46-pdf-extraction-controlled:',
    ),
    pdfExtractionGenuineTrial,
  );
  assert.equal(
    section(
      source,
      '\n  m46-pdf-extraction-controlled:\n',
      '\n  m46-pdf-positive:',
    ),
    pdfExtractionControlledTrial,
  );
  assertPdfPositiveCoverage(source);
}
test('PDF extraction requires genuine fenced parser and separate controlled DB on the exact candidate', () => {
  assertPdfExtractionCoverage(full);
  for (const [mode, job] of [
    ['genuine', pdfExtractionGenuineTrial],
    ['controlled', pdfExtractionControlledTrial],
  ]) {
    for (const [before, after] of [
      ['set -euo pipefail', 'set +e'],
      ['persist-credentials: false', 'persist-credentials: true'],
      ['ref: $' + '{{ github.sha }}', 'ref: main'],
      [
        'if: $' +
          "{{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
        'if: false',
      ],
      [
        `scripts/m46-pdf-extraction-owned-run.py --${mode}`,
        `scripts/m46-pdf-extraction-owned-run.py --${mode} || true`,
      ],
      [`scripts/m46-pdf-extraction-owned-run.py --${mode}`, 'echo skipped'],
      [
        `scripts/m46-pdf-extraction-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        'echo skipped',
      ],
      [
        `scripts/m46-pdf-extraction-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        `scripts/m46-pdf-extraction-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA" || true`,
      ],
    ]) {
      assert.throws(() =>
        assertPdfExtractionCoverage(
          replaceOnce(full, job, replaceOnce(job, before, after)),
        ),
      );
    }
  }
  for (const [job, variable] of [
    ['m46-pdf-extraction', 'M46_PDF_EXTRACTION_RESULT'],
    ['m46-pdf-extraction-controlled', 'M46_PDF_EXTRACTION_CONTROLLED_RESULT'],
  ]) {
    const needs = m46Needs;
    const binding = variable + ': $' + `{{ needs.${job}.result }}`;
    const gate = `test "$${variable}" = success`;
    for (const [before, after] of [
      [needs, needs.replace(`        ${job},\n`, '')],
      [binding, variable + ': success'],
      ['run: ' + gate, 'run: true'],
      ['run: ' + gate, 'if: false\n        run: ' + gate],
    ]) {
      assert.throws(() =>
        assertPdfExtractionCoverage(
          replaceOnce(
            full,
            fullMergeGate,
            replaceOnce(fullMergeGate, before, after),
          ),
        ),
      );
    }
    for (const state of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const env = state === undefined ? {} : { [variable]: state };
      const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
      assert.equal(result.error, undefined);
      assert.equal(result.status, state === 'success' ? 0 : 1);
    }
  }
});

const pdfTechnicalTrial = (mode, name, timeout, step) =>
  lines(
    `    name: ${name}`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${timeout}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    `      - name: ${step}`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-technical-${mode}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-pdf-technical-owned-run.py --${mode}`,
    `          python3 -B scripts/m46-pdf-technical-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
  ).trimEnd();
const pdfTechnicalGenuineTrial = pdfTechnicalTrial(
  'genuine',
  'M4.6 sealed PDF-TEXT-1 real retained technical workflow and physical handoff',
  75,
  'Real sealed PDF extraction, retained manual engineering, browser and technical-only handoff',
);
const pdfTechnicalControlledTrial = pdfTechnicalTrial(
  'controlled',
  'M4.6 sealed PDF retained technical controlled contract (separate fresh isolated PostgreSQL)',
  40,
  'Controlled retained proof, disjoint role and immutable source drift regressions',
);
function assertPdfTechnicalCoverage(source) {
  assert.equal(
    section(
      source,
      '\n  m46-pdf-technical:\n',
      '\n  m46-pdf-technical-controlled:',
    ),
    pdfTechnicalGenuineTrial,
  );
  assert.equal(
    section(
      source,
      '\n  m46-pdf-technical-controlled:\n',
      '\n  m46-pdf-extraction:',
    ),
    pdfTechnicalControlledTrial,
  );
  assertPdfExtractionCoverage(source);
}
test('PDF technical requires genuine retained browser workflow and separate controlled DB on the exact candidate', () => {
  assertPdfTechnicalCoverage(full);
  for (const [mode, job] of [
    ['genuine', pdfTechnicalGenuineTrial],
    ['controlled', pdfTechnicalControlledTrial],
  ]) {
    for (const [before, after] of [
      ['set -euo pipefail', 'set +e'],
      ['persist-credentials: false', 'persist-credentials: true'],
      ['ref: $' + '{{ github.sha }}', 'ref: main'],
      [
        'if: $' +
          "{{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
        'if: false',
      ],
      [
        `scripts/m46-pdf-technical-owned-run.py --${mode}`,
        `scripts/m46-pdf-technical-owned-run.py --${mode} || true`,
      ],
      [`scripts/m46-pdf-technical-owned-run.py --${mode}`, 'echo skipped'],
      [
        `scripts/m46-pdf-technical-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        'echo skipped',
      ],
      [
        `scripts/m46-pdf-technical-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
        `scripts/m46-pdf-technical-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA" || true`,
      ],
    ]) {
      assert.throws(() =>
        assertPdfTechnicalCoverage(
          replaceOnce(full, job, replaceOnce(job, before, after)),
        ),
      );
    }
  }
  for (const [job, variable] of [
    ['m46-pdf-technical', 'M46_PDF_TECHNICAL_RESULT'],
    ['m46-pdf-technical-controlled', 'M46_PDF_TECHNICAL_CONTROLLED_RESULT'],
  ]) {
    const needs = m46Needs;
    const binding = variable + ': $' + `{{ needs.${job}.result }}`;
    const gate = `test "$${variable}" = success`;
    for (const [before, after] of [
      [needs, needs.replace(`        ${job},\n`, '')],
      [binding, variable + ': success'],
      ['run: ' + gate, 'run: true'],
      ['run: ' + gate, 'if: false\n        run: ' + gate],
    ]) {
      assert.throws(() =>
        assertPdfTechnicalCoverage(
          replaceOnce(
            full,
            fullMergeGate,
            replaceOnce(fullMergeGate, before, after),
          ),
        ),
      );
    }
    for (const state of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const env = state === undefined ? {} : { [variable]: state };
      const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
      assert.equal(result.error, undefined);
      assert.equal(result.status, state === 'success' ? 0 : 1);
    }
  }
});

const pdfRestoreTrial = lines(
  '    name: M4.6 sealed PDF-TEXT-1 paired private original and database recovery',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 75',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Real sealed PDF technical history and independent paired synthetic recovery',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-pdf-restore-genuine-XXXXXXXX")"',
  '          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-pdf-restore-owned-run.py --genuine',
  '          python3 -B scripts/m46-pdf-restore-ledger-check.py "$task_temp" "$GITHUB_SHA"',
).trimEnd();

function assertPdfRestoreCoverage(source) {
  assert.equal(
    section(source, '\n  m46-pdf-restore:\n', '\n  m46-pdf-technical:'),
    pdfRestoreTrial,
  );
  assertPdfTechnicalCoverage(source);
}
test('PDF paired restore requires actual independent source and target recovery on the exact candidate', () => {
  assertPdfRestoreCoverage(full);
  for (const [before, after] of [
    ['set -euo pipefail', 'set +e'],
    ['persist-credentials: false', 'persist-credentials: true'],
    ['ref: $' + '{{ github.sha }}', 'ref: main'],
    ['timeout-minutes: 75', 'timeout-minutes: 75\n    continue-on-error: true'],
    [
      'if: $' +
        "{{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
      'if: false',
    ],
    [
      'scripts/m46-pdf-restore-owned-run.py --genuine',
      'scripts/m46-pdf-restore-owned-run.py --genuine || true',
    ],
    ['scripts/m46-pdf-restore-owned-run.py --genuine', 'echo skipped'],
    [
      'scripts/m46-pdf-restore-ledger-check.py "$task_temp" "$GITHUB_SHA"',
      'echo skipped',
    ],
    [
      'scripts/m46-pdf-restore-ledger-check.py "$task_temp" "$GITHUB_SHA"',
      'scripts/m46-pdf-restore-ledger-check.py "$task_temp" "$GITHUB_SHA" || true',
    ],
  ]) {
    assert.throws(() =>
      assertPdfRestoreCoverage(
        replaceOnce(
          full,
          pdfRestoreTrial,
          replaceOnce(pdfRestoreTrial, before, after),
        ),
      ),
    );
  }
  const variable = 'M46_PDF_RESTORE_RESULT';
  const binding = variable + ': $' + '{{ needs.m46-pdf-restore.result }}';
  const gate = `test "$${variable}" = success`;
  for (const [before, after] of [
    [m46Needs, m46Needs.replace('        m46-pdf-restore,\n', '')],
    [binding, variable + ': success'],
    ['run: ' + gate, 'run: true'],
    ['run: ' + gate, 'if: false\n        run: ' + gate],
  ]) {
    assert.throws(() =>
      assertPdfRestoreCoverage(
        replaceOnce(
          full,
          fullMergeGate,
          replaceOnce(fullMergeGate, before, after),
        ),
      ),
    );
  }
  for (const state of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    const env = state === undefined ? {} : { [variable]: state };
    const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
});

const xlsxDryTrial = lines(
  '    name: M4.6 XLSX-TEXT-1 standalone dry evidence (no admission)',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 60',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Run both bounded models and verify real original and every decoded XML scan',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-xlsx-dry-XXXXXXXX")"',
  '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-xlsx-evaluation/hosted/run.py',
  '          python3 -I -B scripts/m46-xlsx-dry-ledger-check.py "$task_temp" "$GITHUB_SHA"',
).trimEnd();

function assertXlsxDryCoverage(source) {
  assert.equal(
    section(source, '\n  m46-xlsx-dry:\n', '\n  m46-xlsx-literal:'),
    xlsxDryTrial,
  );
  assertPdfRestoreCoverage(source);
}

test('standalone XLSX dry evidence is mandatory and cannot replace any prior exact gate', () => {
  assertXlsxDryCoverage(full);
  const runner =
    'RUNNER_TEMP="$task_temp" python3 -I -B services/m46-xlsx-evaluation/hosted/run.py';
  const check =
    'python3 -I -B scripts/m46-xlsx-dry-ledger-check.py "$task_temp" "$GITHUB_SHA"';
  for (const [before, after] of [
    [runner, 'echo skipped'],
    [runner, runner + ' || true'],
    [check, 'echo skipped'],
    [check, check.replace('"$GITHUB_SHA"', 'main')],
    [check, check + ' || true'],
    ['set -euo pipefail', 'set +e'],
    ['persist-credentials: false', 'persist-credentials: true'],
    ['ref: $' + '{{ github.sha }}', 'ref: main'],
    ['needs: plan', 'needs: []'],
    ['timeout-minutes: 60', 'timeout-minutes: 60\n    continue-on-error: true'],
  ]) {
    assert.throws(() =>
      assertXlsxDryCoverage(
        replaceOnce(
          full,
          xlsxDryTrial,
          replaceOnce(xlsxDryTrial, before, after),
        ),
      ),
    );
  }
  const variable = 'M46_XLSX_DRY_RESULT';
  const binding = variable + ': $' + '{{ needs.m46-xlsx-dry.result }}';
  const gate = `test "$${variable}" = success`;
  for (const [before, after] of [
    [m46Needs, m46Needs.replace('        m46-xlsx-dry,\n', '')],
    [binding, variable + ': success'],
    ['run: ' + gate, 'run: true'],
    ['run: ' + gate, 'if: false\n        run: ' + gate],
  ]) {
    assert.throws(() =>
      assertXlsxDryCoverage(
        replaceOnce(
          full,
          fullMergeGate,
          replaceOnce(fullMergeGate, before, after),
        ),
      ),
    );
  }
  for (const state of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    const env = state === undefined ? {} : { [variable]: state };
    const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
});

const xlsxLiteralTrial = lines(
  '    name: M4.6 sealed XLSX literal observations (no admission)',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 60',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - name: Require networkless controls and genuine mapped literal detection',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          python3 -I -B scripts/ci/test_m46_xlsx_literal_ledger.py',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-xlsx-literal-XXXXXXXX")"',
  '          RUNNER_TEMP="$task_temp" python3 -I -B services/m46-xlsx-evaluation/hosted/literal_run.py',
  '          python3 -I -B scripts/m46-xlsx-literal-ledger-check.py "$task_temp" "$GITHUB_SHA"',
).trimEnd();

function assertXlsxLiteralCoverage(source) {
  assert.equal(
    section(source, '\n  m46-xlsx-literal:\n', '\n  m46-xlsx-db-dry:'),
    xlsxLiteralTrial,
  );
  assertXlsxDryCoverage(source);
}

test('sealed XLSX literal mapped detection is mandatory in addition to the prior dry gap', () => {
  assertXlsxLiteralCoverage(full);
  const runner =
    'RUNNER_TEMP="$task_temp" python3 -I -B services/m46-xlsx-evaluation/hosted/literal_run.py';
  const check =
    'python3 -I -B scripts/m46-xlsx-literal-ledger-check.py "$task_temp" "$GITHUB_SHA"';
  for (const [before, after] of [
    ['python3 -I -B scripts/ci/test_m46_xlsx_literal_ledger.py', 'true'],
    [runner, 'echo skipped'],
    [runner, runner + ' || true'],
    [check, 'echo skipped'],
    [check, check.replace('"$GITHUB_SHA"', 'main')],
    [check, check + ' || true'],
    ['set -euo pipefail', 'set +e'],
    ['persist-credentials: false', 'persist-credentials: true'],
    ['ref: $' + '{{ github.sha }}', 'ref: main'],
    ['needs: plan', 'needs: []'],
    ['timeout-minutes: 60', 'timeout-minutes: 60\n    continue-on-error: true'],
  ]) {
    assert.throws(() =>
      assertXlsxLiteralCoverage(
        replaceOnce(
          full,
          xlsxLiteralTrial,
          replaceOnce(xlsxLiteralTrial, before, after),
        ),
      ),
    );
  }
  const variable = 'M46_XLSX_LITERAL_RESULT';
  const binding = variable + ': $' + '{{ needs.m46-xlsx-literal.result }}';
  const gate = `test "$${variable}" = success`;
  for (const [before, after] of [
    [m46Needs, m46Needs.replace('        m46-xlsx-literal,\n', '')],
    [binding, variable + ': success'],
    ['run: ' + gate, 'run: true'],
    ['run: ' + gate, 'if: false\n        run: ' + gate],
  ]) {
    assert.throws(() =>
      assertXlsxLiteralCoverage(
        replaceOnce(
          full,
          fullMergeGate,
          replaceOnce(fullMergeGate, before, after),
        ),
      ),
    );
  }
  for (const state of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    const env = state === undefined ? {} : { [variable]: state };
    const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
});

const xlsxDbTrial = (mode, name, minutes, step) =>
  lines(
    `    name: ${name}`,
    '    needs: plan',
    "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
    '    runs-on: ubuntu-24.04',
    `    timeout-minutes: ${minutes}`,
    '    steps:',
    '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
    '        with:',
    '          ref: ${{ github.sha }}',
    '          persist-credentials: false',
    '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
    '        with:',
    '          node-version-file: .node-version',
    `      - name: ${step}`,
    '        shell: bash',
    '        run: |',
    '          set -euo pipefail',
    '          python3 -I -B scripts/ci/test_m46_xlsx_db_ledger.py',
    '          python3 -I -B scripts/ci/test_m46_xlsx_db_owned.py',
    `          task_temp="$(mktemp -d "$RUNNER_TEMP/m46-xlsx-db-${mode}-XXXXXXXX")"`,
    `          RUNNER_TEMP="$task_temp" python3 -B scripts/m46-xlsx-db-owned-run.py --${mode}`,
    `          python3 -I -B scripts/m46-xlsx-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`,
  ).trimEnd();
const xlsxDbGenuineTrial = xlsxDbTrial(
  'genuine',
  'M4.6 sealed XLSX literal real isolated DB-bound dry evidence (no admission)',
  60,
  'Require real sealed source, mapped literal observations and committed negative DB closure',
);
const xlsxDbControlledTrial = xlsxDbTrial(
  'controlled',
  'M4.6 sealed XLSX literal controlled isolated DB-only contract',
  45,
  'Require distinct fresh PostgreSQL controlled negative contract and verified cleanup',
);
function assertXlsxDbCoverage(source) {
  assert.equal(
    section(source, '\n  m46-xlsx-db-dry:\n', '\n  m46-xlsx-db-controlled:'),
    xlsxDbGenuineTrial,
  );
  assert.equal(
    section(source, '\n  m46-xlsx-db-controlled:\n', '\n  m46-pdf-restore:'),
    xlsxDbControlledTrial,
  );
  assertXlsxLiteralCoverage(source);
}

test('both sealed XLSX DB dry jobs require distinct fresh actual execution and exact merge candidate', () => {
  assertXlsxDbCoverage(full);
  for (const [mode, job, other] of [
    ['genuine', xlsxDbGenuineTrial, 'controlled'],
    ['controlled', xlsxDbControlledTrial, 'genuine'],
  ]) {
    const runner = `RUNNER_TEMP="$task_temp" python3 -B scripts/m46-xlsx-db-owned-run.py --${mode}`;
    const checker = `python3 -I -B scripts/m46-xlsx-db-ledger-check.py "$task_temp" ${mode} "$GITHUB_SHA"`;
    for (const [before, after] of [
      ['python3 -I -B scripts/ci/test_m46_xlsx_db_ledger.py', 'true'],
      ['python3 -I -B scripts/ci/test_m46_xlsx_db_owned.py', 'true'],
      [runner, 'echo skipped'],
      [runner, runner + ' || true'],
      [runner, runner.replace('--' + mode, '--' + other)],
      [checker, checker.replace(' ' + mode + ' ', ' ' + other + ' ')],
      [checker, checker.replace('"$GITHUB_SHA"', 'main')],
      [checker, checker + ' || true'],
      [checker, 'echo skipped'],
      ['set -euo pipefail', 'set +e'],
      ['persist-credentials: false', 'persist-credentials: true'],
      [
        'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
        'actions/setup-node@main',
      ],
      ['node-version-file: .node-version', 'node-version: 22'],
      [
        lines(
          '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
          '        with:',
          '          node-version-file: .node-version',
        ).trimEnd(),
        '      - run: echo skip pinned Node',
      ],
      ['ref: $' + '{{ github.sha }}', 'ref: main'],
      ['needs: plan', 'needs: []'],
      [
        'runs-on: ubuntu-24.04',
        'runs-on: ubuntu-24.04\n    continue-on-error: true',
      ],
    ])
      assert.throws(() =>
        assertXlsxDbCoverage(
          replaceOnce(full, job, replaceOnce(job, before, after)),
        ),
      );
  }
  for (const [job, variable] of [
    ['m46-xlsx-db-dry', 'M46_XLSX_DB_DRY_RESULT'],
    ['m46-xlsx-db-controlled', 'M46_XLSX_DB_CONTROLLED_RESULT'],
  ]) {
    const binding = variable + ': $' + `{{ needs.${job}.result }}`;
    const gate = `test "$${variable}" = success`;
    for (const [before, after] of [
      [m46Needs, m46Needs.replace(`        ${job},\n`, '')],
      [binding, variable + ': success'],
      [
        binding,
        binding.replace(
          job,
          job === 'm46-xlsx-db-dry'
            ? 'm46-xlsx-db-controlled'
            : 'm46-xlsx-db-dry',
        ),
      ],
      ['run: ' + gate, 'run: true'],
      ['run: ' + gate, 'if: false\n        run: ' + gate],
    ])
      assert.throws(() =>
        assertXlsxDbCoverage(
          replaceOnce(
            full,
            fullMergeGate,
            replaceOnce(fullMergeGate, before, after),
          ),
        ),
      );
    for (const state of [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'neutral',
      '',
      undefined,
    ]) {
      const result = spawnSync('sh', ['-ec', gate], {
        env: state === undefined ? {} : { [variable]: state },
        encoding: 'utf8',
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, state === 'success' ? 0 : 1);
    }
  }
});

const xlsxDbFastJavaScript = lines(
  '    name: JavaScript static and units',
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 10',
  '    env:',
  "      NEXT_TELEMETRY_DISABLED: '1'",
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          fetch-depth: 0',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: ./.github/actions/ci-setup',
  '      - name: Lint, format, types, units, policy and hygiene',
  '        env:',
  '          CI_DIFF_BASE: ${{ github.event.pull_request.base.sha || github.sha }}',
  '        run: |',
  '          pnpm exec eslint . --max-warnings 0',
  '          pnpm exec prettier --check .',
  '          pnpm -r typecheck',
  '          pnpm exec vitest run',
  '          pnpm exec vitest run apps/api/test/m46-xlsx-dry.test.ts',
  '          node --test scripts/ci/*.node.mjs',
  '          node scripts/ci/hygiene.mjs',
).trimEnd();

function assertXlsxDbFastRuntime(source) {
  assert.equal(
    section(source, '\n  javascript:\n', '\n  python:'),
    xlsxDbFastJavaScript,
  );
  assertFastWorkflow(source);
}

test('the exact required FAST JavaScript job executes targeted XLSX DB dry runtime units', () => {
  assertXlsxDbFastRuntime(fast);
  const target = 'pnpm exec vitest run apps/api/test/m46-xlsx-dry.test.ts';
  for (const [before, after] of [
    [target, 'echo skipped'],
    [target, target + ' || true'],
    [target, target + ' --passWithNoTests'],
    ['          pnpm exec vitest run\n', '          echo skip global units\n'],
    ['persist-credentials: false', 'persist-credentials: true'],
    ['ref: $' + '{{ github.sha }}', 'ref: main'],
    ['runs-on: ubuntu-24.04', 'runs-on: ubuntu-24.04\n    if: false'],
    [
      'runs-on: ubuntu-24.04',
      'runs-on: ubuntu-24.04\n    continue-on-error: true',
    ],
  ])
    assert.throws(() =>
      assertXlsxDbFastRuntime(
        replaceOnce(
          fast,
          xlsxDbFastJavaScript,
          replaceOnce(xlsxDbFastJavaScript, before, after),
        ),
      ),
    );
});

const pdfBaseImage = read('services/m46-pdf-profile/Dockerfile');
const pdfHostedImage = read('services/m46-pdf-profile/hosted/Dockerfile');
const pdfHostedTrial = read('services/m46-pdf-profile/hosted/dry_trial.py');
const pdfHostedRunner = read('services/m46-pdf-profile/hosted/run.py');

function assertPinnedPdfSuites(base, image, trial, runner) {
  assert(
    base.includes(
      'FROM python:3.12.16-slim-bookworm@sha256:139b4d7d7a59d354cc889099e972f4b3e1652b71ee03209024e74c76660d8ac7',
    ),
  );
  assert(base.includes('--only-binary=:all: --require-hashes'));
  assert(image.includes('FROM ${PDF_BASE}'));
  assert(
    image.includes(
      'COPY services/m46-pdf-profile/verifier/ /opt/m46/services/m46-pdf-profile/verifier/',
    ),
  );
  assert(
    image.includes(
      'COPY services/m46-pdf-profile/hosted/run.py services/m46-pdf-profile/hosted/test_runner.py /opt/m46/services/m46-pdf-profile/hosted/',
    ),
  );
  assert(trial.includes('platform.python_version()'));
  assert(trial.includes('"python_version": "3.12.16"'));
  assert(trial.includes('"pikepdf_version": "10.19.0"'));
  assert(trial.includes('"libqpdf_version": "12.4.4"'));
  assert(trial.includes('loadTestsFromName("verifier.test_evidence")'));
  assert(trial.includes('pattern="test_runner.py"'));
  assert(
    trial.includes(
      'result.wasSuccessful()\n            and result.testsRun >= minimum\n            and not result.skipped',
    ),
  );
  assert(trial.includes('tested = pinned_negative_tests()'));
  assert(runner.includes('validate_negative(out)'));
  assert(
    runner.includes(
      '"functional_tests": 22, "verifier_tests": 10, "host_policy_tests": 9',
    ),
  );
}

test('PDF profile and adapter tests remain mandatory inside the digest-pinned networkless evaluator', () => {
  assertPinnedPdfSuites(
    pdfBaseImage,
    pdfHostedImage,
    pdfHostedTrial,
    pdfHostedRunner,
  );
  const variants = [
    [
      pdfBaseImage.replace(
        'sha256:139b4d7d7a59d354cc889099e972f4b3e1652b71ee03209024e74c76660d8ac7',
        'latest',
      ),
      pdfHostedImage,
      pdfHostedTrial,
      pdfHostedRunner,
    ],
    [
      pdfBaseImage,
      pdfHostedImage.replace(
        'COPY services/m46-pdf-profile/verifier/',
        '# omitted verifier',
      ),
      pdfHostedTrial,
      pdfHostedRunner,
    ],
    [
      pdfBaseImage,
      pdfHostedImage,
      pdfHostedTrial.replace(
        'loadTestsFromName("verifier.test_evidence")',
        'loadTestsFromName("other")',
      ),
      pdfHostedRunner,
    ],
    [
      pdfBaseImage,
      pdfHostedImage,
      pdfHostedTrial.replace('tested = pinned_negative_tests()', 'tested = {}'),
      pdfHostedRunner,
    ],
    [
      pdfBaseImage,
      pdfHostedImage,
      pdfHostedTrial,
      pdfHostedRunner.replace('validate_negative(out)', 'pass'),
    ],
  ];
  for (const bad of variants)
    assert.throws(() => assertPinnedPdfSuites(...bad));
});

test('PDF dry merger condition rejects every non-success or missing result', () => {
  // Execute the exact gate shell condition; no fake scanner or acceptance claim.
  const gate = 'test "$M46_PDF_DRY_RESULT" = success';
  assert(fullMergeGate.includes('run: ' + gate));
  for (const state of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    const env = state === undefined ? {} : { M46_PDF_DRY_RESULT: state };
    const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
  // Existing required admission and exact revision checks still execute.
  assert(fullMergeGate.includes(m46Gate.trimEnd()));
  assert(fullMergeGate.includes('run: node scripts/ci/merge-gate.mjs'));
});

test('gate always runs, explicit required success and main groups are unique', () => {
  assert(full.includes('if: ${{ always() }}\n' + m46Needs));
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
    'pnpm content:check',
    'pnpm content:compat:check',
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
  const content = 'pnpm content:check\n';
  const compat = 'pnpm content:compat:check\n';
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
    [content, ''],
    [compat, ''],
    [content, content + content],
    [compat, compat + compat],
    [content, 'pnpm content:check || true\n'],
    [compat, 'pnpm content:compat:check || true\n'],
    [content + compat, compat + content],
    [cat03 + content, content + cat03],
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
  assert(full.includes('if: ${{ always() }}\n' + m46Needs));
  assert(full.includes('run: test "$M46_RESULT" = success'));
  assert(job.includes('if: always()\n        run: pnpm compose:stop'));
});

// The .5 acceptance is part of the same mandatory real CSV/engineering job;
// do not substitute a pure DTO test or either separate PDF dry evidence mode.
function assertHandoffRuntimeCoverage(
  runner,
  browser,
  compose,
  pdfCompose,
  controlCompose,
) {
  assertM46Coverage(full);
  for (const step of [
    'self.browser_rollback(fixture, process)',
    'self.handoff_rollback(fixture, process)',
    'self.engineering_acceptance(fixture, result)',
    'self.handoff_acceptance(fixture, result)',
    'm46-handoff-lock',
    'RowExclusiveLock',
    'SELECT count(*) FROM m46.technical_handoff;',
  ])
    assert(runner.includes(step), step);
  assert.equal(browser.split('await approvedHandoffControl(').length, 4);
  for (const call of [
    'await handoffReceipt(c, first,',
    'await handoffReceipt(c, second,',
    'await currentHandoffDenied(',
    'handoff-rollback-ready',
    'handoff-rollback-done',
    'independent approved handoff stale solely after catalog republish',
    'independent approved handoff stale solely after actual assignment',
    'independent approved handoff stale solely after authorized inquiry status change',
  ])
    assert(browser.includes(call), call);
  assert(compose.includes('command: [node, /repo/scripts/m46-final-init.mjs]'));
  assert(
    compose.includes(
      '/scripts/m46-handoff-init.mjs:/repo/scripts/m46-handoff-init.mjs:ro',
    ),
  );
  assert.equal(compose.split('M46_HANDOFF_ISOLATED: v1').length, 3);
  assert(!pdfCompose.includes('M46_HANDOFF_ISOLATED'));
  assert(!controlCompose.includes('M46_HANDOFF_ISOLATED'));
}
test('required real isolated handoff rollback, scoped current/stale history and receipt readback stay in hosted CSV engineering job', () => {
  const runner = read('scripts/m46-owned-run.py');
  const browser = read('scripts/m46-browser-check.mjs');
  const compose = read('infra/compose/compose.m46-admission.yaml');
  const pdfCompose = read('infra/compose/compose.m46-pdf-db-dry.yaml');
  const controlCompose = read('infra/compose/compose.m46-pdf-db-control.yaml');
  assertHandoffRuntimeCoverage(
    runner,
    browser,
    compose,
    pdfCompose,
    controlCompose,
  );
  for (const step of [
    'self.handoff_rollback(fixture, process)',
    'self.handoff_acceptance(fixture, result)',
  ])
    assert.throws(() =>
      assertHandoffRuntimeCoverage(
        replaceOnce(runner, step, 'pass'),
        browser,
        compose,
        pdfCompose,
        controlCompose,
      ),
    );
  assert.throws(() =>
    assertHandoffRuntimeCoverage(
      runner,
      browser.replace('await approvedHandoffControl(', 'await skipControl('),
      compose,
      pdfCompose,
      controlCompose,
    ),
  );
  assert.throws(() =>
    assertHandoffRuntimeCoverage(
      runner,
      browser,
      replaceOnce(
        compose,
        'command: [node, /repo/scripts/m46-final-init.mjs]',
        'command: [node, /repo/scripts/m46-init.mjs]',
      ),
      pdfCompose,
      controlCompose,
    ),
  );
  assert.throws(() =>
    assertHandoffRuntimeCoverage(
      runner,
      browser,
      compose,
      pdfCompose + '\nM46_HANDOFF_ISOLATED: v1\n',
      controlCompose,
    ),
  );
});

// M4.6.6 extends, never replaces, the required real hosted CSV path.
// Existing independent PDF and prior .1–.5 coverage checks above remain required.
function assertFinalRuntimeCoverage(
  runner,
  api,
  compose,
  init,
  publicRun,
  restore,
  target,
  pdfCompose,
  controlledCompose,
) {
  const ordered = [
    'self.run_browser(fixture)',
    'proof = run_public_acceptance(self)',
    'self.wait_marker("await-readiness-loss"',
    'self.wait_marker("restore-quiesced"',
    'restore_acceptance(self, proof)',
    'self.mark("restore-done")',
    'self.start("m46-db-proof")',
    'self.ledger["result"] = "PASS_M46_ISOLATED_FINAL"',
  ];
  let position = -1;
  for (const step of ordered) {
    const next = runner.indexOf(step, position + 1);
    assert(next > position, step);
    position = next;
  }
  assert(api.includes("await mark('restore-quiesced')"));
  assert(api.includes('await app.close()'));
  assert(compose.includes('command: [node, /repo/scripts/m46-final-init.mjs]'));
  assert(
    compose.includes(
      '/scripts/m46-final-init.mjs:/repo/scripts/m46-final-init.mjs:ro',
    ),
  );
  assert(
    compose.includes(
      '/scripts/m46-handoff-init.mjs:/repo/scripts/m46-handoff-init.mjs:ro',
    ),
  );
  assert.equal(compose.split('M46_FINAL_ISOLATED: v1').length, 2);
  assert(!pdfCompose.includes('M46_FINAL_ISOLATED'));
  assert(!controlledCompose.includes('M46_FINAL_ISOLATED'));
  assert(init.includes("await import('./m46-handoff-init.mjs')"));
  assert(init.includes("'NEGATIVE-SCAN-1'"));
  assert(
    init.includes(
      '6abdf443f62f726c3805d7bd8bf934e4e0045f2eba8068412eac66c3ba1b295b',
    ),
  );
  assert(publicRun.includes('PASS_REAL_PUBLIC_TO_TECHNICAL_ONLY'));
  assert(publicRun.includes('"pdf_scan_state": "SCAN_ERROR"'));
  for (const check of [
    '"pg_dump"',
    '"pg_restore"',
    '"--single-transaction"',
    'PASS_PAIRED_SYNTHETIC_RESTORE',
    'pre_restore_active_sessions_revoked=True',
    'previously_active_cookie_denied=True',
    'restored_public_creation_denied=True',
    'no_live_scan_lease=True',
    'wrong_and_missing_rejected=True',
  ])
    assert(restore.includes(check), check);
  assert(target.includes('m46-api-stream'));
  assert(!target.includes('M46_PARSER_TOKEN'));
  assert(!target.includes('m46-worker:'));
  assert(!target.includes('m46-clamd:'));
  assert(!target.includes('m46-parser:'));
}

test('final mandatory hosted chain preserves earlier acceptance and requires actual new RFQ plus paired independent restore', () => {
  const paths = [
    'scripts/m46-owned-run.py',
    'scripts/m46-api-check.mjs',
    'infra/compose/compose.m46-admission.yaml',
    'scripts/m46-final-init.mjs',
    'scripts/m46_public_final.py',
    'scripts/m46_restore.py',
    'infra/compose/compose.m46-restore.yaml',
    'infra/compose/compose.m46-pdf-db-dry.yaml',
    'infra/compose/compose.m46-pdf-db-control.yaml',
  ];
  const sources = paths.map(read);
  assertFinalRuntimeCoverage(...sources);
  for (const [index, before, after] of [
    [0, 'proof = run_public_acceptance(self)', 'proof = {}'],
    [0, 'restore_acceptance(self, proof)', 'pass'],
    [0, 'self.start("m46-db-proof")', 'pass'],
    [0, 'self.ledger["result"] = "PASS_M46_ISOLATED_FINAL"', 'pass'],
    [1, "await mark('restore-quiesced')", 'void 0'],
    [
      2,
      'command: [node, /repo/scripts/m46-final-init.mjs]',
      'command: [node, /repo/scripts/m46-init.mjs]',
    ],
    [3, "await import('./m46-handoff-init.mjs')", 'void 0'],
    [4, '"pdf_scan_state": "SCAN_ERROR"', '"pdf_scan_state": "CLEAN"'],
    [
      5,
      'previously_active_cookie_denied=True',
      'previously_active_cookie_denied=False',
    ],
    [5, 'wrong_and_missing_rejected=True', 'wrong_and_missing_rejected=False'],
    [6, 'm46-api-stream', 'another-host'],
  ]) {
    const changed = [...sources];
    changed[index] = replaceOnce(changed[index], before, after);
    assert.throws(() => assertFinalRuntimeCoverage(...changed));
  }
  const crossed = [...sources];
  crossed[7] += '\nM46_FINAL_ISOLATED: v1\n';
  assert.throws(() => assertFinalRuntimeCoverage(...crossed));
});

const m1OrdinaryTrial = lines(
  '    name: M1 ordinary persistent Compose lifecycle and verified cleanup',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 120',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
  '        with:',
  '          node-version-file: .node-version',
  '      - uses: pnpm/action-setup@v4',
  '        with:',
  '          version: 11.25.0',
  '      - name: Ordinary lifecycle ownership and failure unit tests (not runtime evidence)',
  '        run: python3 -B scripts/m1-ordinary-lifecycle.test.py',
  '      - name: Locked install',
  '        run: pnpm install --frozen-lockfile',
  '      - name: Three genuine ordinary persistent lifecycle trials and verified cleanup',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test "$RUNNER_ENVIRONMENT" = github-hosted',
  '          test "$RUNNER_OS" = Linux',
  '          task_temp="$(mktemp -d "$RUNNER_TEMP/m1-ordinary-XXXXXXXX")"',
  '          python3 -B scripts/m1-ordinary-lifecycle.py --directory "$task_temp" --commit "$GITHUB_SHA"',
  '          python3 -B scripts/m1-ordinary-lifecycle.py --verify --directory "$task_temp" --commit "$GITHUB_SHA"',
  '      - name: Web image resource identity negative tests',
  '        run: node --test scripts/ci/m1-web-resource-identity.node.mjs scripts/ci/m1-web-real-receipt.node.mjs',
  '      - name: Install Chromium for built HTTPS web image acceptance',
  '        run: pnpm exec playwright install --with-deps chromium',
  '      - name: Built HTTPS web image and verified cleanup',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test "$RUNNER_ENVIRONMENT" = github-hosted',
  '          proof_dir="$(mktemp -d "$RUNNER_TEMP/m1-web-https-proof-XXXXXXXX")"',
  '          log="$proof_dir/web.log"',
  '          node scripts/m1-web-image-proof.mjs --real-receipt "$proof_dir/real-proof.json" | tee "$log"',
  '          test "$(grep -c \'^M1_WEB_HTTPS_PROOF PASS \' "$log")" = 1',
  '          test "$(grep -c \'^M1_WEB_IMAGE_CLEANUP_CONFIRMED$\' "$log")" = 1',
  '          node scripts/m1-web-real-receipt.mjs --verify "$log" "$proof_dir/real-proof.json" "$GITHUB_SHA" "$(git rev-parse HEAD^{tree})"',
).trimEnd();
function assertM1OrdinaryCoverage(source) {
  assert.equal(
    section(source, '\n  m1-ordinary-lifecycle:\n', '\n  m3-extracted-csv:'),
    m1OrdinaryTrial,
  );
  assertPdfDryCoverage(source);
}
test('M1 requires all three ordinary persistent trials and cleanup on a hosted runner', () => {
  assertM1OrdinaryCoverage(full);
  const runtime =
    'python3 -B scripts/m1-ordinary-lifecycle.py --directory "$task_temp" --commit "$GITHUB_SHA"';
  const verifier =
    'python3 -B scripts/m1-ordinary-lifecycle.py --verify --directory "$task_temp" --commit "$GITHUB_SHA"';
  for (const [before, after] of [
    [runtime, 'echo skipped'],
    [runtime, runtime + ' || true'],
    [verifier, 'echo skipped'],
    [verifier, verifier + ' || true'],
    ['test "$RUNNER_ENVIRONMENT" = github-hosted', 'true'],
    ['test "$RUNNER_OS" = Linux', 'true'],
    ['runs-on: ubuntu-24.04', 'runs-on: self-hosted'],
    ['pnpm install --frozen-lockfile', 'pnpm install'],
    ['python3 -B scripts/m1-ordinary-lifecycle.test.py', 'echo skipped'],
    [
      'node --test scripts/ci/m1-web-resource-identity.node.mjs scripts/ci/m1-web-real-receipt.node.mjs',
      'node --test scripts/ci/m1-web-resource-identity.node.mjs',
    ],
    [
      'node scripts/m1-web-image-proof.mjs --real-receipt "$proof_dir/real-proof.json" | tee "$log"',
      'echo skip real proof',
    ],
    [
      'node scripts/m1-web-real-receipt.mjs --verify "$log" "$proof_dir/real-proof.json" "$GITHUB_SHA" "$(git rev-parse HEAD^{tree})"',
      'echo forged proof',
    ],
    [
      'node scripts/m1-web-real-receipt.mjs --verify "$log" "$proof_dir/real-proof.json" "$GITHUB_SHA" "$(git rev-parse HEAD^{tree})"',
      'node scripts/m1-web-real-receipt.mjs --verify "$log" "$proof_dir/real-proof.json" "$GITHUB_SHA" "$(git rev-parse HEAD^{tree})" || true',
    ],
    [
      '      - name: Built HTTPS web image and verified cleanup',
      '      - name: Built HTTPS web image and verified cleanup\n        if: false',
    ],
    [
      '      - name: Built HTTPS web image and verified cleanup',
      '      - name: Built HTTPS web image and verified cleanup\n        continue-on-error: true',
    ],
  ]) {
    assert.throws(() =>
      assertM1OrdinaryCoverage(
        replaceOnce(
          full,
          m1OrdinaryTrial,
          replaceOnce(m1OrdinaryTrial, before, after),
        ),
      ),
    );
  }
  const variable = 'M1_ORDINARY_RESULT';
  const binding = variable + ': $' + '{{ needs.m1-ordinary-lifecycle.result }}';
  const gate = `test "$${variable}" = success`;
  for (const [before, after] of [
    [m46Needs, m46Needs.replace('        m1-ordinary-lifecycle,\n', '')],
    [binding, variable + ': success'],
    ['run: ' + gate, 'run: true'],
    ['run: ' + gate, 'if: false\n        run: ' + gate],
  ]) {
    assert.throws(() =>
      assertM1OrdinaryCoverage(
        replaceOnce(
          full,
          fullMergeGate,
          replaceOnce(fullMergeGate, before, after),
        ),
      ),
    );
  }
  for (const state of [
    'success',
    'failure',
    'cancelled',
    'skipped',
    'neutral',
    '',
    undefined,
  ]) {
    const env = state === undefined ? {} : { [variable]: state };
    const result = spawnSync('sh', ['-ec', gate], { env, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
});

test('FULL requires three distinct R1-002B Redis and cleanup proofs', () => {
  assert.equal(full.split(r1002bTrials).length, 2);
  for (const [before, after] of [
    ['for trial in 1 2 3', 'for trial in 1'],
    ['pnpm test:r1-002b | tee "$log"', 'pnpm test:r1-002b || true'],
    ['stripVTControlCharacters(line)', 'line'],
    ['summaries.length === 1', 'summaries.length >= 1'],
    ['proof[1] !== proof[2]', 'false'],
    ['DOCKER_CLEANUP: CONFIRMED$', 'DOCKER_CLEANUP:'],
    ['for redis_trial in 1 2 3', 'for redis_trial in 1'],
    ['sort -u | wc -l', 'sort | wc -l'],
  ]) {
    assert.throws(() =>
      assert.equal(
        replaceOnce(
          full,
          r1002bTrials,
          r1002bTrials.replace(before, after),
        ).split(r1002bTrials).length,
        2,
      ),
    );
  }
});

test('R1-002B CI parser accepts ANSI reports and fails closed on missing, incomplete or ambiguous summaries', (t) => {
  const parser = section(
    full,
    '            if grep -q \'SKIP T-25\' "$log"; then exit 1; fi\n',
    '            test "$(grep -c \'^R1_002B_RUN \' "$log")" = 1\n',
  );
  const directory = mkdtempSync(join(tmpdir(), 'stdu-r1-002b-summary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'trial.log');
  // The actual colored summary format observed in the hosted CI.
  const colored =
    '\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m34 passed\u001b[39m\u001b[22m\u001b[90m (34)\u001b[39m';
  const plain = '      Tests 34 passed (34)';
  for (const [label, report, passes] of [
    ['colored', colored, true],
    ['plain', plain, true],
    ['colored CRLF', ' Test Files 1 passed (1)\r\n' + colored + '\r\n', true],
    ['missing', ' Test Files 1 passed (1)', false],
    ['skipped', '      Tests 33 passed | 1 skipped (34)', false],
    ['failed', '      Tests 1 failed | 33 passed (34)', false],
    ['incomplete', '      Tests 33 passed (34)', false],
    ['zero', '      Tests 0 passed (0)', false],
    ['unrelated suffix', plain + ' ignored', false],
    ['unrelated prefix', 'message: ' + plain, false],
    ['duplicated', plain + '\n' + colored, false],
    ['mixed reports', plain + '\n      Tests 1 failed (1)', false],
  ]) {
    writeFileSync(log, report + '\n');
    const result = spawnSync(
      'bash',
      ['-euo', 'pipefail', '-c', 'log="$1"\n' + parser, '_', log],
      { encoding: 'utf8' },
    );
    assert.equal(result.error, undefined, label);
    assert.equal(result.status, passes ? 0 : 1, label + ': ' + result.stderr);
  }
});

const m1WindowsTrial = lines(
  '    name: M1 native Windows process, startup and port boundaries (no Docker)',
  '    needs: plan',
  "    if: ${{ !cancelled() && (needs.plan.result != 'success' || needs.plan.outputs.full == 'true') }}",
  '    runs-on: windows-2025',
  '    timeout-minutes: 35',
  '    steps:',
  '      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6',
  '        with:',
  '          ref: ${{ github.sha }}',
  '          persist-credentials: false',
  '      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
  '        with:',
  '          node-version-file: .node-version',
  '      - uses: pnpm/action-setup@v4',
  '        with:',
  '          version: 11.25.0',
  '      - uses: astral-sh/setup-uv@94527f2e458b27549849d47d273a16bec83a01e9 # v7',
  '        with:',
  '          version: 0.13.3',
  "          python-version: '3.14.3'",
  '      - name: Locked native Windows setup',
  '        shell: pwsh',
  '        run: |',
  "          $ErrorActionPreference = 'Stop'",
  '          $PSNativeCommandUseErrorActionPreference = $true',
  '          pnpm env:init',
  '          pnpm install --frozen-lockfile',
  '          uv sync --project services/ingestion --locked',
  '          pnpm toolchain:check',
  '          pnpm --filter "@stdu/api" db:generate',
  '      - name: Native process containment, startup and port regressions',
  '        shell: pwsh',
  '        run: |',
  "          $ErrorActionPreference = 'Stop'",
  '          $PSNativeCommandUseErrorActionPreference = $true',
  '          node --test scripts/ci/r1-002b-owned-containers.node.mjs',
  '          pnpm exec vitest run scripts/process-lifecycle.test.mjs scripts/ops.test.mjs apps/api/test/startup-diagnostics.test.ts apps/api/test/http-boundary-diagnostics.test.ts',
  '          uv run --project services/ingestion --locked python -B -m unittest discover -s scripts -p test_m1_windows_ingestion_proof.py',
  '          uv run --project services/ingestion --locked python -B scripts/m1_windows_ingestion_proof.py',
).trimEnd();

function assertM1WindowsCoverage(source) {
  assert.equal(
    section(
      source,
      '\n  m1-windows-boundaries:\n',
      '\n  m1-ordinary-lifecycle:',
    ),
    m1WindowsTrial,
  );
  assertM1OrdinaryCoverage(source);
}
test('native Windows boundaries are required without claiming Docker coverage', () => {
  assertM1WindowsCoverage(full);
  for (const [before, after] of [
    ['runs-on: windows-2025', 'runs-on: ubuntu-24.04'],
    ['uv sync --project services/ingestion --locked', 'echo skip'],
    ['node --test scripts/ci/r1-002b-owned-containers.node.mjs', 'echo skip'],
    ['scripts/process-lifecycle.test.mjs', 'scripts/ops.test.mjs'],
    ['pnpm install --frozen-lockfile', 'pnpm install'],
  ]) {
    assert.throws(() =>
      assertM1WindowsCoverage(
        replaceOnce(
          full,
          m1WindowsTrial,
          m1WindowsTrial.replace(before, after),
        ),
      ),
    );
  }
  for (const state of ['success', 'failure', 'cancelled', 'skipped', '']) {
    const result = spawnSync(
      'sh',
      ['-ec', 'test "$M1_WINDOWS_RESULT" = success'],
      { env: { M1_WINDOWS_RESULT: state } },
    );
    assert.equal(result.status, state === 'success' ? 0 : 1);
  }
});
