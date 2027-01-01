import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const matrix = 'docs/architecture/REQUIREMENTS_TRACEABILITY.md';
const read = (file) => readFileSync(resolve(root, file), 'utf8');
const parse = (content, pattern) =>
  [...content.matchAll(pattern)].map((match) => match[1]);
const sequence = (count, prefix = '', width = 1) =>
  Array.from(
    { length: count },
    (_, n) => prefix + String(n + 1).padStart(width, '0'),
  );

test('the traceability matrix covers the canonical numbered records exactly once', () => {
  const sources = [
    ['01_DECISION_REGISTER.md', /^\| (\d+) +\|/gm, sequence(108)],
    ['09_ROADMAP_BACKLOG.md', /^\| (R1-\d{3}) +\|/gm, sequence(20, 'R1-', 3)],
    [
      '08_TESTS_AND_ACCEPTANCE.md',
      /^\| (E2E-\d{2}) +\|/gm,
      sequence(20, 'E2E-', 2),
    ],
    ['03_MASTER_TZ_R1.md', /^\*\*([A-Z]+-\d{2})\*\*/gm, null],
  ];
  for (const [file, pattern, expected] of sources) {
    const source = parse(read(`docs/spec/${file}`), pattern);
    if (expected) assert.deepEqual(source, expected, file);

    const rowPattern =
      file === '03_MASTER_TZ_R1.md' ? /^\| ([A-Z]+-\d{2}) +\|/gm : pattern;
    const rows = parse(read(matrix), rowPattern).filter((id) =>
      file === '03_MASTER_TZ_R1.md' ? !id.startsWith('E2E-') : true,
    );
    assert.equal(new Set(source).size, source.length, file);
    assert.deepEqual(rows.sort(), source.sort(), file);
  }
  const statuses = new Set([
    'ACTIVE',
    'IMPLEMENTED',
    'VERIFIED',
    'PARTIALLY_IMPLEMENTED',
    'SUPERSEDED',
    'DEFERRED',
    'REVIEW_REQUIRED',
  ]);
  for (const row of read(matrix).split(/\r?\n/)) {
    if (!/^\| (?:\d+|[A-Z]+-\d+|R1-\d+) +\|/.test(row)) continue;
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.ok(cells.every(Boolean), row);
    assert.ok(statuses.has(cells.at(-1)), row);
  }
});

test('local links in foundation architecture and operations documents resolve', () => {
  const docs = [
    matrix,
    'docs/architecture/R1_RUNTIME.md',
    'docs/operations/R1_CONFIGURATION.md',
    '.agent/archive/R1-010D-stage-b/README.md',
    'docs/plans/M0_M1_FINAL_ACCEPTANCE_REPORT.md',
  ];
  for (const file of docs) {
    const content = read(file);
    for (const [, target] of content.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[\w+.-]+:|#)/.test(target)) continue;
      const path = decodeURIComponent(target.split('#', 1)[0]);
      assert.ok(
        existsSync(resolve(root, dirname(file), path)),
        `${file} → ${target}`,
      );
    }
  }
});

test('workspace apps and shared packages cannot depend on application packages', () => {
  const namespaces = ['apps', 'packages'];
  const manifests = namespaces.flatMap((namespace) =>
    readdirSync(resolve(root, namespace), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${namespace}/${entry.name}/package.json`)
      .filter((path) => existsSync(resolve(root, path)))
      .map((path) => ({ path, ...JSON.parse(read(path)) })),
  );
  const applications = new Set(
    manifests
      .filter((pkg) => pkg.path.startsWith('apps/'))
      .map((pkg) => pkg.name),
  );
  for (const pkg of manifests) {
    for (const field of [
      'dependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      for (const dependency of Object.keys(pkg[field] ?? {})) {
        assert.ok(
          !applications.has(dependency),
          `${pkg.path} ${field}: ${dependency}`,
        );
      }
    }
  }
});
