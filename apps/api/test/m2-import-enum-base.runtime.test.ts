import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createApiApp } from '../src/app.factory.js';

type JsonRecord = Record<string, unknown>;
type ApiResult = { status: number; body: JsonRecord; headers: Headers };
function data<T>(response: ApiResult): T {
  assert(response.body.data && typeof response.body.data === 'object');
  return response.body.data as T;
}
function status(response: ApiResult, expected: number) {
  assert.equal(response.status, expected, JSON.stringify(response.body));
  return response;
}

function q004Crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function q004StoredZip(entries: [string, string][]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const filename = Buffer.from(name, 'utf8');
    const contents = Buffer.from(text, 'utf8');
    const checksum = q004Crc32(contents);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(contents.length, 18);
    local.writeUInt32LE(contents.length, 22);
    local.writeUInt16LE(filename.length, 26);
    localParts.push(local, filename, contents);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(contents.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, filename);
    offset += local.length + filename.length + contents.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

class StaffAgent {
  readonly cookies = new Map<string, string>();
  baseUrl = '';
  origin = '';

  remember(response: Response) {
    for (const cookie of response.headers.getSetCookie?.() ?? []) {
      const pair = cookie.split(';', 1)[0] ?? '';
      const split = pair.indexOf('=');
      if (split < 1) continue;
      const name = pair.slice(0, split);
      const value = pair.slice(split + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<ApiResult> {
    const headers = new Headers({ Origin: this.origin, ...extraHeaders });
    if (this.cookies.size)
      headers.set(
        'Cookie',
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      );
    let requestBody: BodyInit | undefined;
    if (body instanceof FormData) requestBody = body;
    else if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      requestBody = JSON.stringify(body);
    }
    const response = await fetch(new URL(path, this.baseUrl), {
      method,
      headers,
      ...(requestBody === undefined ? {} : { body: requestBody }),
      signal: AbortSignal.timeout(45_000),
    });
    this.remember(response);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      parsed = {};
    }
    return {
      status: response.status,
      body:
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as JsonRecord)
          : {},
      headers: response.headers,
    };
  }

  async csrf() {
    const response = await this.request('GET', '/v1/staff/auth/csrf');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return String(data<{ token: string }>(response).token);
  }

  async write(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return this.request(method, path, body, {
      'X-CSRF-Token': await this.csrf(),
      ...headers,
    });
  }

  async login(email: string, password: string) {
    return this.request(
      'POST',
      '/v1/staff/auth/login',
      { email, password },
      { 'X-CSRF-Token': await this.csrf() },
    );
  }
}

async function reservePort() {
  const server = createServer();
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((accept, reject) =>
    server.close((error) => (error ? reject(error) : accept())),
  );
  return port;
}

function xlsxRows(rows: string[][]) {
  const sheetRows = rows
    .map(
      (cells, row) =>
        `<row r="${row + 1}">${cells.map((cell, column) => `<c r="${String.fromCharCode(65 + column)}${row + 1}" t="inlineStr"><is><t xml:space="preserve">${cell.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</t></is></c>`).join('')}</row>`,
    )
    .join('');
  return q004StoredZip([
    [
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>',
    ],
    [
      '_rels/.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    ],
    [
      'xl/workbook.xml',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>',
    ],
    [
      'xl/styles.xml',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="00000"/></numFmts>' +
        '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="1"/></cellXfs></styleSheet>',
    ],
    [
      'xl/worksheets/sheet1.xml',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<sheetData>${sheetRows}</sheetData></worksheet>`,
    ],
  ]);
}

const adminEmail = process.env.R1_006B_TEST_ADMIN_EMAIL;
const adminPassword = process.env.R1_006B_TEST_ADMIN_PASSWORD;
const runtimeDatabaseUrl = process.env.STAFF_DATABASE_URL;
const ownerDatabaseUrl = process.env.MIGRATION_DATABASE_URL;
const enabled = Boolean(
  adminEmail &&
  adminPassword &&
  runtimeDatabaseUrl &&
  ownerDatabaseUrl &&
  process.env.REDIS_URL &&
  process.env.INGESTION_INTERNAL_URL &&
  process.env.FILE_STORAGE_ROOT,
);
let db: PrismaClient;
let owner: PrismaClient;
let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
let agent: StaffAgent;
let apiPort: number;
let categoryId: string;
let brandId: string;
let enumId: string;
let extraId: string;
let adminId: string;
const unique = () => randomUUID().replaceAll('-', '');

beforeAll(async () => {
  if (!enabled) return;
  // Refuse to seed outside the existing disposable R1-006B laboratory.
  const own = new URL(ownerDatabaseUrl!),
    runtime = new URL(runtimeDatabaseUrl!);
  for (const [url, role] of [
    [own, 'postgres'],
    [runtime, 'stdu_runtime'],
  ] as const) {
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.username, role);
    assert(Number(url.port) > 1024 && Number(url.port) !== 5432);
    assert.match(url.pathname, /^\/stdu_r1_006b_test(?:_[0-9a-f]{16})?$/);
  }
  assert.equal(own.port, runtime.port);
  assert.equal(own.pathname, runtime.pathname);
  for (const url of [
    process.env.REDIS_URL!,
    process.env.INGESTION_INTERNAL_URL!,
  ])
    assert.equal(new URL(url).hostname, '127.0.0.1');
  const storage = resolve(process.env.FILE_STORAGE_ROOT!);
  assert(basename(storage).startsWith('stdu-r1-006b-private-files-'));
  assert((await lstat(storage)).isDirectory());
  assert.equal(await realpath(storage), storage);
  owner = new PrismaClient({
    adapter: new PrismaPg({ connectionString: ownerDatabaseUrl! }),
  });
  const sentinel = await owner.$queryRaw<
    { value: string; database: string; role: string }[]
  >`SELECT value,current_database()::text AS database,current_user::text AS role FROM r1_006b_runtime_sentinel.marker WHERE key='preserved'`;
  assert.deepEqual(sentinel, [
    {
      value: 'no volume or migration cleanup',
      database: own.pathname.slice(1),
      role: 'postgres',
    },
  ]);
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: runtimeDatabaseUrl! }),
  });
  apiPort = await reservePort();
  const origin = `https://127.0.0.1:${await reservePort()}`;
  Object.assign(process.env, {
    APP_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(apiPort),
    COOKIE_PROFILE: 'https',
    STAFF_ORIGINS: origin,
    PUBLIC_WEB_ORIGIN: origin,
    TRUSTED_PROXY_ADDRESS: '127.0.0.1',
  });
  app = await createApiApp();
  await app.listen(apiPort, '127.0.0.1');
  agent = new StaffAgent();
  agent.baseUrl = `http://127.0.0.1:${apiPort}`;
  agent.origin = origin;
  status(await agent.login(adminEmail!, adminPassword!), 200);
  const user = await owner.staffUser.findUnique({
    where: { emailNormalized: adminEmail!.toLowerCase() },
  });
  assert(user);
  adminId = user.id;
  categoryId = (
    await db.category.create({
      data: {
        id: randomUUID(),
        slug: `m2-enum-base-${unique()}`,
        name: 'Synthetic enum/base category',
        state: 'ACTIVE',
      },
    })
  ).id;
  brandId = (
    await db.brand.create({
      data: {
        id: randomUUID(),
        slug: `m2-enum-base-${unique()}`,
        name: 'Synthetic enum/base brand',
        state: 'ACTIVE',
      },
    })
  ).id;
  enumId = (
    await db.attributeDefinition.create({
      data: {
        id: randomUUID(),
        categoryId,
        code: `enum_${unique()}`,
        label: 'Mode',
        valueType: 'ENUM',
        enumOptions: [
          { code: 'known', label: 'Known mode' },
          { code: 'other', label: 'Other mode' },
        ],
        state: 'ACTIVE',
      },
    })
  ).id;
  extraId = (
    await db.attributeDefinition.create({
      data: {
        id: randomUUID(),
        categoryId,
        code: `extra_${unique()}`,
        label: 'Unmapped attribute',
        valueType: 'TEXT',
        state: 'ACTIVE',
      },
    })
  ).id;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
  await owner?.$disconnect();
}, 30_000);

async function previewImport(
  format: 'CSV' | 'XLSX',
  rows: string[][],
  includeEnum = true,
) {
  const cells = [['Name', 'Manufacturer', 'SKU', 'Mode'], ...rows];
  const form = new FormData();
  const bytes =
    format === 'CSV'
      ? Buffer.from(cells.map((row) => row.join(';')).join('\n') + '\n', 'utf8')
      : xlsxRows(cells);
  form.set(
    'file',
    new Blob([new Uint8Array(bytes)], {
      type:
        format === 'CSV'
          ? 'text/csv'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `m2-enum-base-${unique()}.${format.toLowerCase()}`,
  );
  if (format === 'CSV') {
    form.set('csvEncoding', 'UTF-8');
    form.set('csvDelimiter', ';');
  }
  const uploaded = status(
    await agent.write('POST', '/v1/staff/catalog/imports', form, {
      'Idempotency-Key': randomUUID(),
    }),
    201,
  );
  const run = data<{ id: string; version: number }>(uploaded);
  const columnMappings: JsonRecord[] = [
    { columnIndex: 0, target: 'displayName' },
    { columnIndex: 1, target: 'manufacturerName' },
    { columnIndex: 2, target: 'originalPartNumber' },
  ];
  if (includeEnum)
    columnMappings.push({
      columnIndex: 3,
      target: 'attribute',
      attributeDefinitionId: enumId,
      categoryId,
    });
  status(
    await agent.write('PUT', `/v1/staff/catalog/imports/${run.id}/mapping`, {
      expectedVersion: run.version,
      mappingSchemaVersion: 1,
      sheetMappings: [
        {
          sheetIndex: 0,
          headerRowNumber: 1,
          fixedCategoryId: categoryId,
          fixedBrandId: brandId,
          columnMappings,
          referenceMappings: [],
        },
      ],
    }),
    200,
  );
  await repreView(run.id);
  return { runId: run.id, rows: await importRows(run.id) };
}
async function repreView(runId: string) {
  status(
    await agent.write('POST', `/v1/staff/catalog/imports/${runId}/preview`, {}),
    200,
  );
}
async function importRows(runId: string) {
  return db.catalogImportRow.findMany({
    where: { importRunId: runId, sourceRowNumber: { gt: 1 } },
    orderBy: { sourceRowNumber: 'asc' },
  });
}
type ImportRow = Awaited<ReturnType<typeof importRows>>[number];
function acceptBody(
  row: ImportRow,
  action: 'ACCEPT_CREATE' | 'ACCEPT_REVISION',
) {
  return {
    expectedRowVersion: row.version,
    action,
    ...(action === 'ACCEPT_REVISION'
      ? {
          expectedProductVersion: row.expectedProductVersion,
          expectedCurrentRevisionId: row.expectedCurrentRevisionId,
        }
      : {}),
  };
}
async function decide(
  row: ImportRow,
  action: 'ACCEPT_CREATE' | 'ACCEPT_REVISION',
  key = randomUUID(),
) {
  return agent.write(
    'POST',
    `/v1/staff/catalog/imports/${row.importRunId}/rows/${row.id}/decision`,
    acceptBody(row, action),
    { 'Idempotency-Key': key },
  );
}
async function applied(
  row: ImportRow,
  act: 'ACCEPT_CREATE' | 'ACCEPT_REVISION',
) {
  const key = randomUUID();
  const first = status(await decide(row, act, key), 200);
  const replay = status(await decide(row, act, key), 200);
  const decision = await db.catalogImportDecision.findMany({
    where: { rowId: row.id },
  });
  assert.equal(decision.length, 1);
  const result = decision[0]!;
  assert.equal(result.outcome, 'APPLIED');
  assert.equal(result.action, act);
  assert.equal(result.actorStaffUserId, adminId);
  assert(result.targetProductId && result.resultRevisionId);
  const audit = await db.auditEvent.findUnique({
    where: { id: result.auditEventId },
  });
  assert.equal(audit?.action, 'catalog.import.row.decided');
  assert.equal(audit?.outcome, 'SUCCESS');
  assert.equal(audit?.entityId, row.id);
  assert.deepEqual(data(first), data(replay));
  const revision = await db.catalogProductRevision.findUnique({
    where: { id: result.resultRevisionId },
    include: { attributeValues: true },
  });
  assert(revision);
  assert.equal(revision.state, 'DRAFT');
  const root = await db.catalogProduct.findUnique({
    where: { id: result.targetProductId },
  });
  assert(root);
  assert.equal(root.currentDraftRevisionId, revision.id);
  assert.equal(
    (await db.catalogImportRow.findUnique({ where: { id: row.id } }))
      ?.candidateState,
    'APPLIED',
  );
  return { root, revision };
}
async function product(
  part: string,
  displayName: string,
  attrs: JsonRecord[] = [],
) {
  const created = status(
    await agent.write('POST', '/v1/staff/catalog/products', {
      slug: `m2-enum-base-${unique()}`,
      brandId,
      categoryId,
      manufacturerName: 'Synthetic Vendor',
      originalPartNumber: part,
      displayName,
      attributes: attrs,
    }),
    201,
  );
  const root = await db.catalogProduct.findUnique({
    where: { id: data<{ id: string }>(created).id },
  });
  assert(root);
  return root;
}
async function current(productId: string) {
  const root = await db.catalogProduct.findUnique({ where: { id: productId } });
  assert(root);
  return root;
}
type Product = Awaited<ReturnType<typeof current>>;
async function review(
  root: Product,
  decision: 'PUBLISH' | 'RETURN_FOR_CHANGES' | 'REJECT',
) {
  status(
    await agent.write('POST', `/v1/staff/catalog/products/${root.id}/submit`, {
      expectedVersion: root.version,
    }),
    200,
  );
  const pending = await current(root.id);
  assert(pending.pendingRevisionId);
  status(
    await agent.write('POST', `/v1/staff/catalog/products/${root.id}/review`, {
      expectedVersion: pending.version,
      revisionId: pending.pendingRevisionId,
      decision,
      ...(decision === 'PUBLISH' ? {} : { reason: 'Synthetic review fixture' }),
    }),
    200,
  );
  return current(root.id);
}
async function publicDetail(slug: string) {
  const anonymous = new StaffAgent();
  anonymous.baseUrl = agent.baseUrl;
  anonymous.origin = agent.origin;
  return anonymous.request('GET', `/v1/public/catalog/products/${slug}`);
}

describe('M2 import A05: actual enum adapter through CSV/XLSX', () => {
  for (const format of ['CSV', 'XLSX'] as const) {
    it.skipIf(!enabled)(
      `A05 ${format}: preview code remains string; create/revision retain exact code+label, unknown rejected`,
      async () => {
        const createPart = `NEW-${unique()}`;
        const revisePart = `REV-${unique()}`;
        const old = await product(revisePart, 'Published before import', [
          {
            attributeDefinitionId: enumId,
            valueType: 'ENUM',
            value: { code: 'other' },
          },
          {
            attributeDefinitionId: extraId,
            valueType: 'TEXT',
            value: 'Preserve unmapped',
          },
        ]);
        const published = await review(old, 'PUBLISH');
        assert(published.publishedRevisionId);
        const publicBefore = status(await publicDetail(published.slug), 200);
        const { rows } = await previewImport(format, [
          ['Imported new', 'Synthetic Vendor', createPart, 'known'],
          ['Imported revision', 'Synthetic Vendor', revisePart, 'known'],
          ['Unknown enum', 'Synthetic Vendor', `BAD-${unique()}`, 'unlisted'],
        ]);
        assert.equal(rows.length, 3);
        const [createRow, reviseRow, badRow] = rows;
        assert(createRow && reviseRow && badRow);
        assert.equal(createRow.candidateState, 'NEW');
        assert.equal(reviseRow.candidateState, 'EXACT_MATCH');
        assert.equal(
          reviseRow.expectedCurrentRevisionId,
          published.publishedRevisionId,
        );
        assert.equal(badRow.candidateState, 'INVALID');
        for (const row of [createRow, reviseRow]) {
          const normalized = row.normalizedCandidate as JsonRecord;
          const attrs = normalized.attributes as JsonRecord[];
          assert.equal(attrs.length, 1);
          assert.equal(attrs[0]?.valueType, 'ENUM');
          assert.equal(attrs[0]?.valueEnumCode, 'known');
          assert(!('value' in attrs[0]!));
        }
        const revisionsBefore = await db.catalogProductRevision.count();
        const rejected = await decide(badRow, 'ACCEPT_CREATE');
        status(rejected, 409);
        assert.equal(await db.catalogProductRevision.count(), revisionsBefore);
        assert.equal(
          await db.catalogImportDecision.count({ where: { rowId: badRow.id } }),
          0,
        );
        const created = await applied(createRow, 'ACCEPT_CREATE');
        const revised = await applied(reviseRow, 'ACCEPT_REVISION');
        assert.equal(created.root.publishedRevisionId, null);
        status(await publicDetail(created.root.slug), 404);
        assert.equal(revised.root.id, published.id);
        assert.equal(
          revised.root.publishedRevisionId,
          published.publishedRevisionId,
        );
        assert.equal(
          revised.revision.sourceRevisionId,
          published.publishedRevisionId,
        );
        for (const { revision } of [created, revised]) {
          const attribute = revision.attributeValues.find(
            (a) => a.attributeDefinitionId === enumId,
          );
          assert(attribute);
          assert.equal(attribute.enumCodeValue, 'known');
          assert.equal(attribute.enumLabelSnapshot, 'Known mode');
        }
        assert.equal(
          revised.revision.attributeValues.find(
            (a) => a.attributeDefinitionId === extraId,
          )?.textValue,
          'Preserve unmapped',
        );
        assert.deepEqual(
          data(status(await publicDetail(published.slug), 200)),
          data(publicBefore),
        );
      },
      120_000,
    );
  }
});
