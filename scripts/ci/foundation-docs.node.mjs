import assert from 'node:assert/strict';
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, posix, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const matrix = 'docs/architecture/REQUIREMENTS_TRACEABILITY.md';
const acceptance = 'docs/spec/08_TESTS_AND_ACCEPTANCE.md';
const e2eMatrix = 'docs/plans/R1_E2E_TRACEABILITY.md';
const roadmap = 'docs/plans/R1_COMPLETION_ROADMAP.md';
const e2eId = /^\| (E2E-\d{2}) +\|/gm;
const read = (file) => readFileSync(resolve(root, file), 'utf8');
const parse = (content, pattern) =>
  [...content.matchAll(pattern)].map((match) => match[1]);
const sequence = (count, prefix = '', width = 1) =>
  Array.from(
    { length: count },
    (_, n) => prefix + String(n + 1).padStart(width, '0'),
  );

function checkMatrix(content) {
  const sources = [
    ['01_DECISION_REGISTER.md', /^\| (\d+) +\|/gm, sequence(108)],
    ['09_ROADMAP_BACKLOG.md', /^\| (R1-\d{3}) +\|/gm, sequence(20, 'R1-', 3)],
    ['08_TESTS_AND_ACCEPTANCE.md', e2eId, sequence(20, 'E2E-', 2)],
    ['03_MASTER_TZ_R1.md', /^\*\*([A-Z]+-\d{2})\*\*/gm, null],
  ];
  for (const [file, pattern, expected] of sources) {
    const source = parse(read(`docs/spec/${file}`), pattern);
    if (expected) assert.deepEqual(source, expected, file);

    const rowPattern =
      file === '03_MASTER_TZ_R1.md' ? /^\| ([A-Z]+-\d{2}) +\|/gm : pattern;
    const rows = parse(content, rowPattern).filter((id) =>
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
  for (const row of content.split(/\r?\n/)) {
    if (!/^\| (?:\d+|[A-Z]+-\d+|R1-\d+) +\|/.test(row)) continue;
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.ok(cells.every(Boolean), row);
    assert.ok(statuses.has(cells.at(-1)), row);
  }
}

test('the traceability matrix covers the canonical numbered records exactly once', () => {
  checkMatrix(read(matrix));
});

test('missing and duplicate traceability rows fail independently', () => {
  const content = read(matrix);
  const pattern = /^\| R1-001 [^\r\n]*$/m;
  assert.match(content, pattern);
  for (const replacement of ['', '$&\n$&']) {
    assert.throws(
      () => checkMatrix(content.replace(pattern, replacement)),
      /09_ROADMAP_BACKLOG\.md/,
    );
  }
});

const releaseTables = [
  {
    file: e2eMatrix,
    rowId: /^\| (\d{2}) ·/gm,
    row: /^\| 01 ·[^\r\n]*$/m,
    expected: parse(read(acceptance), e2eId).map((id) =>
      id.slice('E2E-'.length),
    ),
  },
  {
    file: roadmap,
    rowId: /^\| (RC-\d{2}) +\|/gm,
    row: /^\| RC-00 +\|[^\r\n]*$/m,
    expected: ['RC-00', ...sequence(10, 'RC-', 2)],
  },
];

for (const { file, rowId, row, expected } of releaseTables) {
  const content = read(file);
  const checkRows = (document) =>
    assert.deepEqual(parse(document, rowId), expected, file);

  test(`${file} lists the required IDs once in order`, () => {
    checkRows(content);
  });

  test(`${file} rejects missing and duplicate IDs independently`, () => {
    assert.match(content, row);
    assert.throws(
      () => checkRows(content.replace(row, '')),
      assert.AssertionError,
    );
    assert.throws(
      () => checkRows(content.replace(row, '$&\n$&')),
      assert.AssertionError,
    );
  });
}

test('local links in foundation architecture and operations documents resolve', () => {
  const docs = [
    matrix,
    'docs/architecture/R1_RUNTIME.md',
    'docs/operations/R1_CONFIGURATION.md',
    '.agent/archive/R1-010D-stage-b/README.md',
    'docs/plans/M0_M1_FINAL_ACCEPTANCE_REPORT.md',
    'docs/plans/M0_M1_ACCEPTANCE_MATRIX.md',
    roadmap,
    e2eMatrix,
    'docs/operations/R1_LOCAL_OPERATIONS.md',
    'docs/ci/benchmark.md',
    'README.md',
  ];
  for (const file of docs) {
    checkLinks(file, read(file));
  }
});

function checkLinks(file, content) {
  for (const [, target] of content.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^(?:[\w+.-]+:|#)/.test(target)) continue;
    const path = decodeURIComponent(target.split('#', 1)[0]);
    assert.ok(
      existsSync(resolve(root, dirname(file), path)),
      `${file} → ${target}`,
    );
  }
}

test('a missing local document is rejected', () => {
  assert.throws(
    () => checkLinks(matrix, '[fixture](./__missing_foundation_fixture__.md)'),
    /__missing_foundation_fixture__\.md/,
  );
});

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
test('workspace apps and shared packages cannot depend on application packages', () => {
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

// Enforce service ownership for source dependencies as well as package declarations.
// A type-only server import still couples workspaces; it is not an executable cycle.
function forbiddenSourceImports(file, code) {
  const owner = file.split('/').slice(0, 2).join('/');
  const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  const violations = [];
  function record(literal, typeOnly = false) {
    if (!literal || !ts.isStringLiteralLike(literal)) return;
    const spec = literal.text;
    const target = spec.startsWith('.')
      ? posix
          .normalize(posix.join(posix.dirname(file), spec))
          .split('/')
          .slice(0, 2)
          .join('/')
      : dirname(
          manifests.find(
            (pkg) => spec === pkg.name || spec.startsWith(pkg.name + '/'),
          )?.path ?? '',
        )
          .split(sep)
          .join('/');
    if (
      target !== owner &&
      (target.startsWith('apps/') || target === 'services/ingestion')
    ) {
      violations.push(
        (typeOnly || ast.isDeclarationFile ? 'type' : 'value') + ': ' + spec,
      );
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = node.importClause ?? node;
      const named = clause.namedBindings ?? clause.exportClause;
      const types =
        clause.isTypeOnly ||
        (!clause.name &&
          named?.elements?.length > 0 &&
          named.elements.every((item) => item.isTypeOnly));
      record(node.moduleSpecifier, types);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression, node.isTypeOnly);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      record(node.argument.literal, true);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    ) {
      record(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return violations;
}

test('workspace source cannot import another application or the Python service', () => {
  const violations = [];
  for (const { path } of manifests) {
    const pattern = posix.dirname(path) + '/src/**/*.{ts,tsx,mts,cts}';
    for (const found of globSync(pattern, {
      cwd: root,
      exclude: ['**/generated/**'],
    })) {
      const file = found.split(sep).join('/');
      for (const violation of forbiddenSourceImports(file, read(file))) {
        violations.push(file + ' ' + violation);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('source fixtures distinguish value, type and approved workspace edges', () => {
  const file = 'apps/web/src/app/page.tsx';
  assert.deepEqual(
    forbiddenSourceImports(
      file,
      [
        "import '../../../api/src/app.factory';",
        "export type { App } from '@stdu/api/internal';",
        "import { type App } from '@stdu/api';",
        "import { type A, b } from '@stdu/api';",
        "type D = import('@stdu/api').D;",
        "import E = require('@stdu/api');",
        "void import('@stdu/api'); require('@stdu/api');",
        "import '../../../../services/ingestion/src/ingestion/main.py';",
        "import { staff } from '@stdu/staff-client/client';",
        "import { Page } from './page';",
        "// import { fake } from '@stdu/api';",
      ].join('\n'),
    ),
    [
      'value: ../../../api/src/app.factory',
      'type: @stdu/api/internal',
      'type: @stdu/api',
      'value: @stdu/api',
      'type: @stdu/api',
      'value: @stdu/api',
      'value: @stdu/api',
      'value: @stdu/api',
      'value: ../../../../services/ingestion/src/ingestion/main.py',
    ],
  );
  assert.deepEqual(
    forbiddenSourceImports(
      'packages/staff-client/src/client.ts',
      "export * from '../../../apps/web/src/health';",
    ),
    ['value: ../../../apps/web/src/health'],
  );
});
