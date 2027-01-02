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

const masterTZ = 'docs/spec/03_MASTER_TZ_R1.md';
const allowedStatuses = new Set([
  'ACTIVE',
  'IMPLEMENTED',
  'VERIFIED',
  'PARTIALLY_IMPLEMENTED',
  'SUPERSEDED',
  'DEFERRED',
  'REVIEW_REQUIRED',
]);

// The introductory requirements have no numbered IDs in the normative source.
// Their short traceability labels are stable keys; the source anchors recognize
// the requirement, rather than pinning an entire Russian sentence or evidence.
const commonRequirements = [
  ['Русский язык и адаптивность', /Русскоязычный интерфейс.*адаптац/],
  [
    'Серверные права, приватные файлы и служебные поля',
    /Серверные проверки прав.*файлов.*служебные данные/,
  ],
  ['Интерес к КП без обязательств', /реакция на КП.*предварительный интерес/],
  [
    'Воспроизводимость и неизменяемая история утверждений',
    /утверждённых документов воспроизводимы.*историю нельзя менять/,
  ],
  [
    'Обработка ошибок разбора без потери исходной заявки',
    /Ошибки парсинга.*не должны блокировать всю заявку/,
  ],
];
const completionCriteria = [
  [
    '§8.1',
    /семь сквозных возможностей.*без прямого редактирования БД/,
    /Семь возможностей.*без ручных правок БД/,
  ],
  [
    '§8.2',
    /≥\s*2 брендов.*≥\s*3 категорий.*≥\s*2 источников.*импорт подтверждается вручную.*КП с несколькими секциями/,
    /≥\s*2 брендов.*≥\s*3 категорий.*≥\s*2 источников.*поштучный импорт.*многосекционное КП/,
  ],
  ['§8.3', /В тестах подтверждаются запреты/, /Запреты:/],
  [
    '§8.4',
    /испытан restore.*журнал ошибок.*E2E/,
    /Испытанный restore.*журнал ошибок.*E2E/,
  ],
];

function sectionLines(content, heading) {
  const lines = content.split(/\r?\n/);
  const hits = lines.flatMap((line, i) =>
    line.trimEnd() === heading ? [i] : [],
  );
  assert.equal(hits.length, 1, heading);
  const depth = heading.match(/^#+/)[0].length;
  const start = hits[0] + 1;
  const end = lines.findIndex(
    (line, i) =>
      i >= start &&
      /^#{1,6} /.test(line) &&
      line.match(/^#+/)[0].length <= depth,
  );
  return lines.slice(start, end === -1 ? lines.length : end);
}

function checkSourceList(content, heading, requirements) {
  const bullets = [];
  for (const line of sectionLines(content, heading)) {
    // All ordinary Markdown list markers count, including indented entries.
    // Do not swallow an extra list item as a continuation of its predecessor.
    const item = line.match(/^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+(.*)|$)/);
    if (item) bullets.push(item[1] ?? '');
    else if (bullets.length && /^[ \t]+\S/.test(line)) {
      bullets[bullets.length - 1] += ' ' + line.trim();
    }
  }
  assert.equal(bullets.length, requirements.length, heading);
  requirements.forEach(([key, source], i) => {
    assert.match(bullets[i].replace(/\s+/g, ' '), source, heading + ': ' + key);
  });
}

function rowCells(line) {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells.length < 2) return null;
  // Markdown table rows may omit either or both outer pipe delimiters.
  if (cells[0] === '') cells.shift();
  if (cells.at(-1) === '') cells.pop();
  return cells.map((cell) => cell.trim().replace(/\s+/g, ' '));
}

function checkTable(lines, header) {
  const first = header[0];
  const indices = lines.flatMap((line, i) =>
    rowCells(line)?.[0] === first ? [i] : [],
  );
  assert.equal(indices.length, 1, first);
  const start = indices[0];
  assert.deepEqual(rowCells(lines[start]), header, first);
  const separator = rowCells(lines[start + 1] ?? '');
  assert.equal(separator?.length, header.length, first);
  assert.ok(
    separator.every((cell) => /^:?-{3,}:?$/.test(cell)),
    first,
  );
  const rows = [];
  for (const line of lines.slice(start + 2)) {
    const cells = rowCells(line);
    if (!cells) break;
    assert.equal(cells.length, header.length, first + ': ' + line);
    assert.ok(cells.every(Boolean), first + ': ' + line);
    assert.ok(allowedStatuses.has(cells.at(-1)), first + ': ' + line);
    rows.push(cells);
  }
  return rows;
}

function criterionKey(label) {
  return label.match(/^(§8\.\d+) · \S/)?.[1];
}

function checkUnnumbered(content, source) {
  checkSourceList(
    source,
    '### Обязательные сквозные нефункциональные требования',
    commonRequirements,
  );
  checkSourceList(
    source,
    '## 8. Бизнес-критерии завершения R1',
    completionCriteria,
  );
  const scope = sectionLines(
    content,
    '## E2E и обязательные сквозные требования',
  );
  const common = checkTable(scope, [
    'Сквозное требование ТЗ',
    'Реализация, проверка и остаток',
    'Статус',
  ]);
  const criteria = checkTable(
    sectionLines(scope.join('\n'), '### Четыре условия завершения R1 из §8 ТЗ'),
    [
      'Критерий ТЗ',
      'Решения, задача и проверка',
      'Фактический результат и остаток',
      'Статус',
    ],
  );
  const commonKeys = commonRequirements.map(([key]) => key);
  const criteriaKeys = completionCriteria.map(([key]) => key);
  assert.deepEqual(
    common.map(([key]) => key).sort(),
    [...commonKeys].sort(),
    'Сквозное требование ТЗ',
  );
  assert.deepEqual(
    criteria.map(([label]) => criterionKey(label)),
    criteriaKeys,
    'Критерий ТЗ §8',
  );
  completionCriteria.forEach(([key, , labelPattern], i) => {
    assert.match(criteria[i][0], labelPattern, key);
  });
  // Moving a row into unrelated prose or another table must not substitute for
  // its evidence row; a second copy elsewhere must not escape duplicate checks.
  const labels = content
    .split(/\r?\n/)
    .map((line) => rowCells(line)?.[0])
    .filter(Boolean);
  for (const key of commonKeys) {
    assert.equal(labels.filter((label) => label === key).length, 1, key);
  }
  for (const key of criteriaKeys) {
    assert.equal(
      labels.filter((label) => criterionKey(label) === key).length,
      1,
      key,
    );
  }
}

function checkMatrix(content, source = read(masterTZ)) {
  const sources = [
    ['01_DECISION_REGISTER.md', /^\| (\d+) +\|/gm, sequence(108)],
    ['09_ROADMAP_BACKLOG.md', /^\| (R1-\d{3}) +\|/gm, sequence(20, 'R1-', 3)],
    ['08_TESTS_AND_ACCEPTANCE.md', e2eId, sequence(20, 'E2E-', 2)],
    ['03_MASTER_TZ_R1.md', /^\*\*([A-Z]+-\d{2})\*\*/gm, null],
  ];
  for (const [file, pattern, expected] of sources) {
    const sourceIds = parse(
      file === '03_MASTER_TZ_R1.md' ? source : read(`docs/spec/${file}`),
      pattern,
    );
    if (expected) assert.deepEqual(sourceIds, expected, file);

    const rowPattern =
      file === '03_MASTER_TZ_R1.md' ? /^\| ([A-Z]+-\d{2}) +\|/gm : pattern;
    const rows = parse(content, rowPattern).filter((id) =>
      file === '03_MASTER_TZ_R1.md' ? !id.startsWith('E2E-') : true,
    );
    assert.equal(new Set(sourceIds).size, sourceIds.length, file);
    assert.deepEqual(rows.sort(), sourceIds.sort(), file);
  }
  for (const row of content.split(/\r?\n/)) {
    if (!/^\| (?:\d+|[A-Z]+-\d+|R1-\d+) +\|/.test(row)) continue;
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.ok(cells.every(Boolean), row);
    assert.ok(allowedStatuses.has(cells.at(-1)), row);
  }
  checkUnnumbered(content, source);
}

test('the traceability matrix covers the canonical numbered and unnumbered records exactly once', () => {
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

function unnumberedRows(content) {
  const keys = commonRequirements.map(([key]) => key);
  const rows = content.split(/\r?\n/).filter((line) => {
    const label = rowCells(line)?.[0];
    return label && (keys.includes(label) || criterionKey(label));
  });
  assert.equal(rows.length, 9);
  return rows;
}

function formatRow(cells) {
  return '| ' + cells.join(' | ') + ' |';
}

test('each of the nine unnumbered records must exist exactly once in its own table', () => {
  const content = read(matrix);
  for (const row of unnumberedRows(content)) {
    const label = rowCells(row)[0];
    for (const mutated of [
      content.replace(row + '\n', ''),
      content.replace(row, row + '\n' + row),
      content + '\n' + row + '\n',
      content.replace(row + '\n', '') + '\n' + row + '\n',
      content.replace(
        row,
        formatRow(['Unknown key', ...rowCells(row).slice(1)]),
      ),
    ]) {
      assert.throws(() => checkMatrix(mutated), assert.AssertionError, label);
    }
  }
});

test('each unnumbered record needs all evidence fields, the exact column count and a known status', () => {
  const content = read(matrix);
  for (const row of unnumberedRows(content)) {
    const cells = rowCells(row);
    const label = cells[0];
    const variants = [
      [...cells.slice(0, -1), 'UNKNOWN_STATUS'],
      [...cells.slice(0, -1), '', cells.at(-1)],
      [cells[0], ...cells.slice(2)],
      [...cells.slice(0, -1), ''],
    ];
    for (let i = 1; i < cells.length - 1; i += 1) {
      variants.push(cells.map((cell, n) => (n === i ? '' : cell)));
    }
    for (const variant of variants) {
      assert.throws(
        () => checkMatrix(content.replace(row, formatRow(variant))),
        assert.AssertionError,
        label,
      );
    }
    // Evidence and a valid traceability status may evolve independently.
    const updated = cells.map((cell, i) =>
      i === 1 ? 'Updated evidence' : cell,
    );
    updated[updated.length - 1] = 'REVIEW_REQUIRED';
    assert.doesNotThrow(() =>
      checkMatrix(content.replace(row, formatRow(updated))),
    );
  }
});

test('canonical requirements and criteria cannot silently disappear or duplicate', () => {
  const content = read(matrix);
  const source = read(masterTZ);
  const normativeLists = [
    ['### Обязательные сквозные нефункциональные требования', 5],
    ['## 8. Бизнес-критерии завершения R1', 4],
  ];
  for (const [heading, expected] of normativeLists) {
    const bullets = sectionLines(source, heading).filter((line) =>
      /^- /.test(line),
    );
    assert.equal(bullets.length, expected, heading);
    for (const bullet of bullets) {
      for (const replacement of ['', bullet + '\n' + bullet + '\n']) {
        assert.throws(
          () =>
            checkMatrix(content, source.replace(bullet + '\n', replacement)),
          assert.AssertionError,
          bullet,
        );
      }
    }
  }
});

test('alternate Markdown list markers and optional outer table pipes cannot hide extra records', () => {
  const content = read(matrix);
  const source = read(masterTZ);
  for (const [heading, expected] of [
    ['### Обязательные сквозные нефункциональные требования', 5],
    ['## 8. Бизнес-критерии завершения R1', 4],
  ]) {
    const bullets = sectionLines(source, heading).filter((line) =>
      /^- /.test(line),
    );
    assert.equal(bullets.length, expected, heading);
    const last = bullets.at(-1);
    for (const marker of ['* ', '+ ', '  - ', '  * ', '1. ']) {
      let mutated = source.replace(
        last,
        last + '\n' + marker + 'Новое требование',
      );
      assert.throws(() => checkMatrix(content, mutated), assert.AssertionError);
      mutated = source.replace(last, last + '\n' + marker + last.slice(2));
      assert.throws(() => checkMatrix(content, mutated), assert.AssertionError);
    }
    assert.doesNotThrow(() =>
      checkMatrix(content, source.replace(last, '* ' + last.slice(2))),
    );
  }
  const rows = unnumberedRows(content);
  for (const row of [rows[4], rows[8]]) {
    const cells = rowCells(row);
    for (const [prefix, suffix] of [
      ['', ''],
      ['| ', ''],
      ['', ' |'],
    ]) {
      for (const extra of [cells, ['Новое требование', ...cells.slice(1)]]) {
        const added = prefix + extra.join(' | ') + suffix;
        assert.throws(
          () => checkMatrix(content.replace(row, row + '\n' + added)),
          assert.AssertionError,
        );
      }
      const ordinary = prefix + cells.join(' | ') + suffix;
      assert.doesNotThrow(() => checkMatrix(content.replace(row, ordinary)));
      assert.throws(
        () => checkMatrix(content + '\n' + ordinary + '\n'),
        assert.AssertionError,
      );
    }
  }
});

test('§8.2 retains the three minimum cardinalities in source and traceability', () => {
  const content = read(matrix);
  const source = read(masterTZ);
  for (const [minimum, weakened] of [
    ['≥2 брендов', '≥1 брендов'],
    ['≥3 категорий', '≥2 категорий'],
    ['≥2 источников', '≥1 источников'],
  ]) {
    assert.ok(content.includes(minimum) && source.includes(minimum), minimum);
    assert.throws(
      () => checkMatrix(content.replace(minimum, weakened)),
      assert.AssertionError,
    );
    assert.throws(
      () => checkMatrix(content, source.replace(minimum, weakened)),
      assert.AssertionError,
    );
    assert.throws(
      () =>
        checkMatrix(
          content.replace(minimum, weakened),
          source.replace(minimum, weakened),
        ),
      assert.AssertionError,
    );
  }
});

test('normal line endings and table formatting do not change the traceability inventory', () => {
  const content = read(matrix);
  const source = read(masterTZ);
  assert.doesNotThrow(() =>
    checkMatrix(
      content.replaceAll('\n', '\r\n'),
      source.replaceAll('\n', '\r\n'),
    ),
  );
  let compact = content;
  for (const row of unnumberedRows(content)) {
    compact = compact.replace(row, formatRow(rowCells(row)));
  }
  assert.doesNotThrow(() => checkMatrix(compact));
  assert.doesNotThrow(() =>
    checkMatrix(
      content,
      source.replace('интерфейс, адаптация', 'интерфейс,\n  адаптация'),
    ),
  );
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
