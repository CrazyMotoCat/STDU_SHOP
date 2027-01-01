import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright';
import { generate as generateCertificate } from 'selfsigned';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { IdentityCrypto } from '../src/identity/crypto.js';
import { createApiApp } from '../src/app.factory.js';
import {
  DATABASE,
  type PrismaDatabase,
} from '../src/database/database.module.js';
import { PrivateFileStorage } from '../src/storage/private-file-storage.js';

type JsonRecord = Record<string, unknown>;
type ApiResult = { status: number; body: JsonRecord; headers: Headers };
type Actor = { id: string; email: string; password: string; agent: StaffAgent };

const apiRoot = resolve(process.cwd(), 'apps/api');
const repoRoot = resolve(apiRoot, '../..');
const webRoot = resolve(repoRoot, 'apps/web');
const require = createRequire(resolve(repoRoot, 'package.json'));
const nextBin = require.resolve('next/dist/bin/next', { paths: [webRoot] });
const adminEmail = process.env.R1_006B_TEST_ADMIN_EMAIL!;
const adminPassword = process.env.R1_006B_TEST_ADMIN_PASSWORD!;
const runtimeDatabaseUrl = process.env.STAFF_DATABASE_URL!;
const ownerDatabaseUrl = process.env.MIGRATION_DATABASE_URL!;

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

function record(value: unknown): JsonRecord {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return value as JsonRecord;
}

function data<T>(result: ApiResult): T {
  return record(result.body.data) as T;
}

type Q004Cell =
  | { type: 'TEXT'; value: string }
  | { type: 'NUMBER'; value: string; style?: number }
  | { type: 'BOOLEAN'; value: '0' | '1' };

function q004Text(value: string): Q004Cell {
  return { type: 'TEXT', value };
}

function q004Number(value: string, style = 1): Q004Cell {
  return { type: 'NUMBER', value, style };
}

function q004Boolean(value: '0' | '1'): Q004Cell {
  return { type: 'BOOLEAN', value };
}

function q004Xml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function q004CellXml(reference: string, cell: Q004Cell) {
  if (cell.type === 'TEXT')
    return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${q004Xml(cell.value)}</t></is></c>`;
  if (cell.type === 'BOOLEAN')
    return `<c r="${reference}" t="b"><v>${cell.value}</v></c>`;
  return `<c r="${reference}" s="${cell.style ?? 1}"><v>${q004Xml(cell.value)}</v></c>`;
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

function q004SkuBooleanXlsx(): Buffer {
  const rows: Q004Cell[][] = [
    [
      q004Text('Name'),
      q004Text('Manufacturer'),
      q004Text('SKU'),
      q004Text('Enabled'),
    ],
    [
      q004Text('Padded text'),
      q004Text('Vendor'),
      q004Text('00123'),
      q004Boolean('1'),
    ],
    [
      q004Text('Exponent text'),
      q004Text('Vendor'),
      q004Text('1e3'),
      q004Boolean('0'),
    ],
    [
      q004Text('Hex text'),
      q004Text('Vendor'),
      q004Text('0x10'),
      q004Text('true'),
    ],
    [
      q004Text('Hyphenated text'),
      q004Text('Vendor'),
      q004Text('A-42'),
      q004Text('false'),
    ],
    [
      q004Text('Padded number'),
      q004Text('Vendor'),
      q004Number('456'),
      q004Boolean('1'),
    ],
    [
      q004Text('Exponent number'),
      q004Text('Vendor'),
      q004Number('1E3'),
      q004Boolean('0'),
    ],
    [
      q004Text('Hex number'),
      q004Text('Vendor'),
      q004Number('0x10'),
      q004Boolean('1'),
    ],
    [
      q004Text('Unsafe number'),
      q004Text('Vendor'),
      q004Number('9007199254740993'),
      q004Boolean('0'),
    ],
    [
      q004Text('Text one'),
      q004Text('Vendor'),
      q004Text('TEXT-1'),
      q004Text('1'),
    ],
    [
      q004Text('Text zero'),
      q004Text('Vendor'),
      q004Text('TEXT-0'),
      q004Text('0'),
    ],
    [
      q004Text('Number one attribute'),
      q004Text('Vendor'),
      q004Text('TEXT-NUMBER-1'),
      q004Number('1'),
    ],
    [
      q004Text('Number zero attribute'),
      q004Text('Vendor'),
      q004Text('TEXT-NUMBER-0'),
      q004Number('0'),
    ],
    [
      q004Text('Unpadded number'),
      q004Text('Vendor'),
      q004Number('2000', 2),
      q004Boolean('1'),
    ],
    [
      q004Text('Exact text'),
      q004Text('Vendor'),
      q004Text('1000'),
      q004Text('false'),
    ],
  ];
  const columns = ['A', 'B', 'C', 'D'];
  const sheetRows = rows
    .map(
      (cells, index) =>
        `<row r="${index + 1}">${cells
          .map((cell, column) =>
            q004CellXml(`${columns[column]}${index + 1}`, cell),
          )
          .join('')}</row>`,
    )
    .join('');
  return workbookWithSheets([sheetRows]);
}

function workbookWithSheets(sheets: string[]): Buffer {
  return q004StoredZip([
    [
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join('') +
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
        '<sheets>' +
        sheets
          .map(
            (_, i) =>
              `<sheet name="${i === 0 ? 'Items' : 'Parts' + i}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
          )
          .join('') +
        '</sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        '</Relationships>',
    ],
    [
      'xl/styles.xml',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="00000"/></numFmts>' +
        '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="1"/></cellXfs></styleSheet>',
    ],
    ...sheets.map((rows, i): [string, string] => [
      `xl/worksheets/sheet${i + 1}.xml`,
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheetData>${rows}</sheetData></worksheet>`,
    ]),
  ]);
}

async function q004Upload(
  contents: Buffer,
  filename: string,
  mimeType: string,
  fields: Record<string, string> = {},
) {
  const form = new FormData();
  form.set(
    'file',
    new Blob([new Uint8Array(contents)], { type: mimeType }),
    filename,
  );
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return admin.agent.write('POST', '/v1/staff/catalog/imports', form, {
    'Idempotency-Key': randomUUID(),
  });
}

async function q004SetMapping(
  runId: string,
  expectedVersion: number,
  columnMappings: JsonRecord[],
  options: { categoryId: string; brandId: string },
) {
  const result = await admin.agent.write(
    'PUT',
    `/v1/staff/catalog/imports/${runId}/mapping`,
    {
      expectedVersion,
      mappingSchemaVersion: 1,
      sheetMappings: [
        {
          sheetIndex: 0,
          headerRowNumber: 1,
          fixedCategoryId: options.categoryId,
          fixedBrandId: options.brandId,
          columnMappings,
          referenceMappings: [],
        },
      ],
    },
  );
  assert.equal(result.status, 200, JSON.stringify(result.body));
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

let db: PrismaClient;
let ownerDb: PrismaClient;
let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
let apiPort = 0;
let webPort = 0;
let proxyPort = 0;
let webOrigin = '';
let proxy: Server | undefined;
let nextProcess: ChildProcess | undefined;
let nextLogs = '';
let browser: Browser | undefined;
let page: Page | undefined;
let admin: Actor;
let categoryId = '';
let brandId = '';
let runId = '';
let rowIds: string[] = [];
const runtimeEnabled = Boolean(
  adminEmail &&
  adminPassword &&
  runtimeDatabaseUrl &&
  ownerDatabaseUrl &&
  process.env.REDIS_URL &&
  process.env.INGESTION_INTERNAL_URL &&
  process.env.FILE_STORAGE_ROOT,
);

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entries: [string, string][]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const filename = Buffer.from(name, 'utf8');
    const contents = Buffer.from(text, 'utf8');
    const checksum = crc32(contents);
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

function malformedLateRowOverflowXlsx(): Buffer {
  return storedZip([
    [
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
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
        '</Relationships>',
    ],
    [
      'xl/worksheets/sheet1.xml',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetData><row r="1"><c r="A1"><v>1</v></c></row>' +
        '<row r="2"><c r="B2"><v>2</v></c></row>' +
        '<row r="2147483648"><c r="A2147483648"><v>3</v></c></row>' +
        '</sheetData></worksheet>',
    ],
  ]);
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

function apiAgent() {
  const agent = new StaffAgent();
  agent.baseUrl = `http://127.0.0.1:${apiPort}`;
  agent.origin = webOrigin;
  return agent;
}

function startNext() {
  nextProcess = spawn(
    process.execPath,
    [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', String(webPort)],
    {
      cwd: webRoot,
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_PUBLIC_API_BASE_URL: '/staff-api',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    },
  );
  nextProcess.stdout?.on('data', (chunk) => {
    nextLogs = `${nextLogs}${chunk}`.slice(-12_000);
  });
  nextProcess.stderr?.on('data', (chunk) => {
    nextLogs = `${nextLogs}${chunk}`.slice(-12_000);
  });
}

function startProxy(key: string, cert: string) {
  proxy = https.createServer({ key, cert }, (request, response) => {
    const isApi = request.url?.startsWith('/staff-api/') ?? false;
    const targetPort = isApi ? apiPort : webPort;
    const targetPath = isApi
      ? request.url!.slice('/staff-api'.length)
      : (request.url ?? '/');
    const upstream = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method: request.method,
        path: targetPath,
        headers: {
          ...request.headers,
          host: `127.0.0.1:${targetPort}`,
          'x-forwarded-host': `127.0.0.1:${proxyPort}`,
          'x-forwarded-proto': 'https',
        },
      },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.headers,
        );
        upstreamResponse.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (!response.headersSent)
        response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('Disposable test proxy could not reach its owned service.');
    });
    request.pipe(upstream);
  });
  proxy.on('upgrade', (request, socket, head) => {
    const upstream = http.request({
      hostname: '127.0.0.1',
      port: webPort,
      method: 'GET',
      path: request.url,
      headers: request.headers,
    });
    upstream.on('upgrade', (_response, upstreamSocket, upstreamHead) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      for (const [name, value] of Object.entries(_response.headers)) {
        const values = Array.isArray(value) ? value.join(', ') : value;
        if (values) socket.write(`${name}: ${values}\r\n`);
      }
      socket.write('\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
    });
    upstream.on('error', () => socket.destroy());
    upstream.end();
  });
}

function httpsGet(url: string): Promise<number> {
  return new Promise((accept, reject) => {
    const request = https.get(
      url,
      { rejectUnauthorized: false, timeout: 2_000 },
      (response) => {
        response.resume();
        accept(response.statusCode ?? 500);
      },
    );
    request.on('timeout', () =>
      request.destroy(new Error('HTTPS test server timeout')),
    );
    request.on('error', reject);
  });
}

async function waitForUi() {
  const deadline = Date.now() + 90_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (nextProcess?.exitCode !== null && nextProcess?.exitCode !== undefined)
      throw new Error(`Owned Next dev server exited early: ${nextLogs}`);
    try {
      if ((await httpsGet(`${webOrigin}/staff/catalog/imports`)) === 200)
        return;
    } catch (error) {
      lastError = error;
    }
    await delay(400);
  }
  throw new Error(
    `Owned Next dev UI did not become ready: ${String(lastError)}\n${nextLogs}`,
  );
}

async function waitForDatabaseBlocker(blockerPid: number, minimumBlocked = 1) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const [activity] = await ownerDb.$queryRaw<{ blockedCount: number }[]>`
      SELECT count(*)::integer AS "blockedCount"
      FROM pg_stat_activity a
      WHERE a.pid <> pg_backend_pid()
        AND a.wait_event_type = 'Lock'
        AND (
          pg_blocking_pids(a.pid) @> ARRAY[${blockerPid}::integer]
          OR EXISTS (
            SELECT 1
            FROM unnest(pg_blocking_pids(a.pid)) AS parent(pid)
            WHERE pg_blocking_pids(parent.pid) @> ARRAY[${blockerPid}::integer]
          )
        )
    `;
    if ((activity?.blockedCount ?? 0) >= minimumBlocked) return;
    await delay(10);
  }
  const waiting = await ownerDb.$queryRaw<
    {
      pid: number;
      waitEventType: string | null;
      waitEvent: string | null;
      blockingPids: number[];
    }[]
  >`
    SELECT a.pid::integer AS pid, a.wait_event_type AS "waitEventType",
      a.wait_event AS "waitEvent", pg_blocking_pids(a.pid)::integer[] AS "blockingPids"
    FROM pg_stat_activity a
    WHERE a.pid <> pg_backend_pid() AND a.wait_event_type = 'Lock'
  `;
  throw new Error(
    `Expected ${minimumBlocked} operation(s) to block behind PostgreSQL backend ${blockerPid}; observed ${JSON.stringify(waiting)}.`,
  );
}

async function stopNext() {
  if (
    !nextProcess ||
    nextProcess.exitCode !== null ||
    nextProcess.signalCode !== null
  )
    return;
  if (process.platform === 'win32') {
    const killer = spawn(
      'taskkill',
      ['/PID', String(nextProcess.pid), '/T', '/F'],
      { stdio: 'ignore', windowsHide: true },
    );
    await new Promise<void>((accept) => killer.once('close', () => accept()));
  } else if (nextProcess.pid) {
    try {
      process.kill(-nextProcess.pid, 'SIGTERM');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  const closed = await Promise.race([
    new Promise<boolean>((accept) =>
      nextProcess!.once('close', () => accept(true)),
    ),
    delay(8_000).then(() => false),
  ]);
  if (!closed) {
    if (process.platform === 'win32' && nextProcess.pid) {
      const killer = spawn(
        'taskkill',
        ['/PID', String(nextProcess.pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true },
      );
      await new Promise<void>((accept) => killer.once('close', () => accept()));
    } else if (nextProcess.pid) {
      process.kill(-nextProcess.pid, 'SIGKILL');
    }
    const forced = await Promise.race([
      new Promise<boolean>((accept) =>
        nextProcess!.once('close', () => accept(true)),
      ),
      delay(5_000).then(() => false),
    ]);
    if (!forced)
      throw new Error(
        `Owned Next dev process tree remained alive after bounded shutdown.\n${nextLogs}`,
      );
  }
}

async function makeReadOnlyActor(): Promise<Actor> {
  const id = randomUUID();
  const roleId = randomUUID();
  const email = `r1-006b-reader-${randomUUID().slice(0, 8)}@example.invalid`;
  const password = `R1-006B read only ${randomBytes(16).toString('hex')}!`;
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await db.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        id: roleId,
        code: `r1-006b-read-${randomUUID().slice(0, 8)}`,
        name: 'Disposable import read-only fixture',
        state: 'ACTIVE',
      },
    });
    const permission = await tx.permission.findUnique({
      where: { code: 'catalog.products.read' },
      select: { id: true },
    });
    assert(permission);
    await tx.rolePermission.create({
      data: { roleId: role.id, permissionId: permission.id },
    });
    await tx.staffUser.create({
      data: {
        id,
        email,
        emailNormalized: email,
        displayName: 'Disposable import reader',
        passwordHash,
        passwordChangeRequired: false,
        state: 'ACTIVE',
      },
    });
    await tx.userRole.create({ data: { staffUserId: id, roleId: role.id } });
  });
  const agent = apiAgent();
  const login = await agent.login(email, password);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { id, email, password, agent };
}

beforeAll(async () => {
  if (!runtimeEnabled) return;
  assert(
    adminEmail && adminPassword && runtimeDatabaseUrl && ownerDatabaseUrl,
    'R1-006B disposable runtime environment is incomplete.',
  );
  apiPort = await reservePort();
  webPort = await reservePort();
  proxyPort = await reservePort();
  webOrigin = `https://127.0.0.1:${proxyPort}`;

  process.env.APP_ENV = 'production';
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(apiPort);
  process.env.COOKIE_PROFILE = 'https';
  process.env.STAFF_ORIGINS = webOrigin;
  process.env.PUBLIC_WEB_ORIGIN = webOrigin;
  process.env.TRUSTED_PROXY_ADDRESS = '127.0.0.1';

  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: runtimeDatabaseUrl }),
  });
  ownerDb = new PrismaClient({
    adapter: new PrismaPg({ connectionString: ownerDatabaseUrl }),
  });
  app = await createApiApp();
  await app.listen(apiPort, '127.0.0.1');

  const category = await db.category.create({
    data: {
      id: randomUUID(),
      slug: `r1006b-${randomUUID().slice(0, 8)}`,
      name: 'Disposable import category',
      state: 'ACTIVE',
    },
  });
  categoryId = category.id;
  const brand = await db.brand.create({
    data: {
      id: randomUUID(),
      slug: `r1006b-brand-${randomUUID().slice(0, 8)}`,
      name: 'Disposable import brand',
      state: 'ACTIVE',
    },
  });
  brandId = brand.id;
  admin = {
    id: '',
    email: adminEmail,
    password: adminPassword,
    agent: apiAgent(),
  };
  const adminLogin = await admin.agent.login(adminEmail, adminPassword);
  assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.body));
  const adminUser = await ownerDb.staffUser.findUnique({
    where: { emailNormalized: adminEmail.toLowerCase() },
    select: { id: true },
  });
  assert(adminUser, 'Disposable owner principal must exist after login.');
  admin.id = adminUser.id;

  const web = await generateCertificate(
    [{ name: 'commonName', value: '127.0.0.1' }],
    {
      algorithm: 'sha256',
      extensions: [
        { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
      ],
    },
  );
  startProxy(web.private, web.cert);
  await new Promise<void>((accept, reject) => {
    proxy!.once('error', reject);
    proxy!.listen(proxyPort, '127.0.0.1', accept);
  });
  startNext();
  await waitForUi();
}, 120_000);

afterAll(async () => {
  if (!runtimeEnabled) return;
  await browser?.close().catch(() => undefined);
  await stopNext();
  if (proxy?.listening)
    await new Promise<void>((accept, reject) =>
      proxy!.close((error) => (error ? reject(error) : accept())),
    );
  await app?.close();
  await db?.$disconnect();
  await ownerDb?.$disconnect();
}, 30_000);

// Separate browser contexts share one test login so the session limit does
// not evict the independent API client that owns the uploads.
let editorState:
  Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
async function openEditor() {
  browser ??= await chromium.launch({ headless: true });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    storageState: editorState,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15000);
  await tab.goto(webOrigin + '/staff/catalog/imports');
  if (!editorState) {
    await tab.getByLabel('Email').fill(adminEmail);
    await tab.getByLabel('Пароль').fill(adminPassword);
    await tab.getByRole('button', { name: 'Войти' }).click();
  }
  await tab.getByRole('heading', { name: 'Ручной импорт' }).waitFor();
  editorState = await context.storageState();
  return tab;
}

describe('R1-006B disposable PostgreSQL + HTTP + Staff UI', () => {
  it.skipIf(!runtimeEnabled)(
    'E2E-03 uploads privately, maps a fixed category/brand, previews, creates DRAFT, and records conflict atomically',
    async () => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      page = await context.newPage();
      const browserDiagnostics: string[] = [];
      page.on('pageerror', (error) =>
        browserDiagnostics.push(`pageerror: ${error.message}`),
      );
      page.on('console', (message) => {
        if (message.type() === 'error')
          browserDiagnostics.push(`console: ${message.text()}`);
      });
      page.on('response', (response) => {
        if (response.url().includes('/staff-api/'))
          browserDiagnostics.push(
            `api ${response.status()} ${new URL(response.url()).pathname}`,
          );
      });
      let decisionRequest:
        | { url: string; headers: Record<string, string>; body: JsonRecord }
        | undefined;
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          request.url().includes('/rows/') &&
          request.url().endsWith('/decision')
        ) {
          try {
            decisionRequest = {
              url: request.url(),
              headers: request.headers(),
              body: request.postDataJSON() as JsonRecord,
            };
          } catch {
            /* malformed request will be observed by the UI response */
          }
        }
      });
      await page.goto(`${webOrigin}/staff/catalog/imports`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForResponse(
        (response) => response.url().endsWith('/v1/staff/auth/me'),
        { timeout: 10_000 },
      );
      await page.getByLabel('Email').fill(adminEmail);
      await page.getByLabel('Пароль').fill(adminPassword);
      await page.getByRole('button', { name: 'Войти' }).click();
      try {
        await page
          .getByRole('heading', { name: 'Ручной импорт' })
          .waitFor({ timeout: 10_000 });
      } catch {
        throw new Error(
          `Staff UI login did not complete. URL: ${page.url()}; button: ${await page.getByRole('button').first().textContent()}; alert: ${(await page.getByRole('alert').allTextContents()).join(' | ') || 'none'}; browser: ${browserDiagnostics.join(' || ')}`,
        );
      }
      await page.locator('[data-testid="import-file"]').setInputFiles({
        name: 'parts.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'Название;Производитель;Артикул\nРеле RX;Вендор А;RX-001\nКонтактор CX;Вендор Б;CX-002\nАвтомат AX;Вендор В;AX-003\n',
          'utf8',
        ),
      });
      const uploadResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith('/v1/staff/catalog/imports'),
        { timeout: 30_000 },
      );
      await page.getByRole('button', { name: 'Загрузить приватно' }).click();
      const uploadResult = await uploadResponse;
      const uploadAlert = await page.getByRole('alert').allTextContents();
      if (
        uploadResult.status() !== 201 ||
        uploadAlert.some((text) => text.trim())
      )
        throw new Error(
          `Staff upload failed with HTTP ${uploadResult.status()}: ${await uploadResult.text()}; alert: ${uploadAlert.join(' | ')}; browser: ${browserDiagnostics.join(' || ')}`,
        );
      await page.getByText(/Источник сохранён приватно/).waitFor();
      await page.getByText('SOURCE_READY').first().waitFor();
      const sourceHash = await page.locator('code').first().textContent();
      assert.match(sourceHash ?? '', /^[a-f0-9]{64}$/);
      const selectedRun = await db.catalogImportRun.findFirst({
        orderBy: { createdAt: 'desc' },
        include: { sourceFileObject: true, sourceFileVersion: true },
      });
      assert(selectedRun);
      runId = selectedRun.id;
      assert.equal(selectedRun.sourceFileObject.visibility, 'PRIVATE');
      assert.equal(selectedRun.sourceFileVersion.safetyState, 'UNCHECKED');
      assert.equal(selectedRun.sourceFileVersion.storageKey.length, 64);
      assert.equal(
        JSON.stringify({
          ...selectedRun,
          sourceFileVersion: undefined,
        }).includes(selectedRun.sourceFileVersion.storageKey),
        false,
      );

      await page.getByLabel('Фиксированная категория').selectOption(categoryId);
      await page.getByLabel('Фиксированный бренд').selectOption(brandId);
      await page.getByLabel('Назначение колонки 1').selectOption('displayName');
      await page
        .getByLabel('Назначение колонки 2')
        .selectOption('manufacturerName');
      await page
        .getByLabel('Назначение колонки 3')
        .selectOption('originalPartNumber');
      await page.getByRole('button', { name: 'Сохранить mapping' }).click();
      await page.getByText('Mapping сохранён с контролем версии.').waitFor();
      const revisionTargetSlug = `revision-fixture-${randomUUID().slice(0, 8)}`;
      const revisionTargetCreate = await admin.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: revisionTargetSlug,
          brandId,
          manufacturerName: 'Вендор В',
          originalPartNumber: 'AX-003',
          categoryId,
          displayName: 'Эталонный автомат AX',
          attributes: [],
        },
      );
      assert.equal(
        revisionTargetCreate.status,
        201,
        JSON.stringify(revisionTargetCreate.body),
      );
      const previewResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/v1\/staff\/catalog\/imports\/[^/]+\/preview$/.test(
            new URL(response.url()).pathname,
          ),
        { timeout: 30_000 },
      );
      await page.getByRole('button', { name: 'Проверить строки' }).click();
      const previewResult = await previewResponse;
      if (previewResult.status() !== 200)
        throw new Error(
          `Staff preview failed with HTTP ${previewResult.status()}: ${await previewResult.text()}; browser: ${browserDiagnostics.join(' || ')}`,
        );
      const previewedRows = await db.catalogImportRow.findMany({
        where: { importRunId: runId },
        orderBy: [{ sheetIndex: 'asc' }, { sourceRowNumber: 'asc' }],
        select: { sourceRowNumber: true, candidateState: true },
      });
      assert.deepEqual(
        previewedRows.map(({ candidateState }) => candidateState),
        ['HEADER', 'NEW', 'NEW', 'EXACT_MATCH'],
        `Preview returned 200 but persisted: ${JSON.stringify(previewedRows)}`,
      );
      await page.getByText('NEW').first().waitFor({ timeout: 10_000 });
      const persistedRows = await db.catalogImportRow.findMany({
        where: { importRunId: runId },
        orderBy: [{ sheetIndex: 'asc' }, { sourceRowNumber: 'asc' }],
      });
      assert.equal(persistedRows.length, 4);
      rowIds = persistedRows.map(({ id }) => id);
      assert.equal(persistedRows[0]?.candidateState, 'HEADER');
      assert.equal(persistedRows[1]?.candidateState, 'NEW');
      assert.equal(
        (persistedRows[1]?.normalizedCandidate as JsonRecord).categoryId,
        categoryId,
      );
      assert.equal(
        (persistedRows[1]?.normalizedCandidate as JsonRecord).brandId,
        brandId,
      );
      assert.equal(
        persistedRows[3]?.matchedProductId,
        String(data<{ id: string }>(revisionTargetCreate).id),
      );

      await page
        .getByTestId('import-row')
        .nth(1)
        .getByRole('button', { name: 'Создать DRAFT' })
        .click();
      await page.getByText('APPLIED').first().waitFor({ timeout: 20_000 });
      const createdDecision = await db.catalogImportDecision.findFirst({
        where: { rowId: rowIds[1] },
      });
      assert(createdDecision?.targetProductId);
      const importedProduct = await db.catalogProduct.findUnique({
        where: { id: createdDecision.targetProductId },
      });
      assert(importedProduct);
      assert.equal(importedProduct.publicationState, 'DRAFT');
      assert(importedProduct.currentDraftRevisionId);
      assert.equal(importedProduct.publishedRevisionId, null);
      assert.match(importedProduct.slug, /^rele-rx-[a-f0-9]{32}$/);
      // Exercise an actual successful public list with a visible positive
      // control; an invalid query/empty error body cannot prove DRAFT privacy.
      const publishedSlug = `import-public-control-${randomUUID().slice(0, 8)}`;
      const control = await admin.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: publishedSlug,
          brandId,
          manufacturerName: 'Synthetic public control',
          originalPartNumber: publishedSlug,
          categoryId,
          displayName: 'Published import control',
          attributes: [],
        },
      );
      assert.equal(control.status, 201, JSON.stringify(control.body));
      const controlProduct = data<{ id: string; version: number }>(control);
      const controlPath = '/v1/staff/catalog/products/' + controlProduct.id;
      const submitted = await admin.agent.write(
        'POST',
        controlPath + '/submit',
        {
          expectedVersion: controlProduct.version,
        },
      );
      assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
      const pendingResponse = await admin.agent.request('GET', controlPath);
      assert.equal(pendingResponse.status, 200);
      const pending = data<{ version: number; pendingRevisionId: string }>(
        pendingResponse,
      );
      const published = await admin.agent.write(
        'POST',
        controlPath + '/review',
        {
          expectedVersion: pending.version,
          revisionId: pending.pendingRevisionId,
          decision: 'PUBLISH',
        },
      );
      assert.equal(published.status, 200, JSON.stringify(published.body));
      const scope = await db.category.findUniqueOrThrow({
        where: { id: categoryId },
      });
      const publicRoot = `http://127.0.0.1:${apiPort}/v1/public/catalog/products`;
      const publicList = await fetch(
        publicRoot +
          '?' +
          new URLSearchParams({
            pageSize: '100',
            categorySlug: scope.slug,
          }),
      );
      assert.equal(publicList.status, 200);
      const publicProducts = (await publicList.json()) as {
        data: { slug: string }[];
        meta: { page: number; total: number; totalPages: number };
      };
      assert.equal(publicProducts.meta.page, 1);
      assert.equal(publicProducts.meta.totalPages, 1);
      assert.equal(publicProducts.meta.total, publicProducts.data.length);
      assert(
        publicProducts.data.some((product) => product.slug === publishedSlug),
        'Published positive control must appear in this category.',
      );
      assert(
        !publicProducts.data.some(
          (product) => product.slug === importedProduct.slug,
        ),
        'Unapproved imported DRAFT must not appear in public catalog.',
      );
      assert.equal((await fetch(publicRoot + '/' + publishedSlug)).status, 200);
      assert.equal(
        (await fetch(publicRoot + '/' + importedProduct.slug)).status,
        404,
      );

      const reader = await makeReadOnlyActor();
      const privateRows = await reader.agent.request(
        'GET',
        `/v1/staff/catalog/imports/${runId}/rows`,
      );
      assert.equal(
        privateRows.status,
        404,
        "catalog.products.read alone must not expose another staff member's source rows.",
      );
      assert(!JSON.stringify(privateRows.body).includes('Контактор CX'));

      const conflictRow = persistedRows[2]!;
      const conflictProduct = await admin.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: `conflict-fixture-${randomUUID().slice(0, 8)}`,
          brandId,
          manufacturerName: 'Вендор Б',
          originalPartNumber: 'CX-002',
          categoryId,
          displayName: 'Предсуществующий товар',
          attributes: [],
        },
      );
      assert.equal(
        conflictProduct.status,
        201,
        JSON.stringify(conflictProduct.body),
      );
      const conflictProductId = data<{ id: string }>(conflictProduct).id;
      await page
        .getByTestId('import-row')
        .nth(2)
        .getByRole('button', { name: 'Создать DRAFT' })
        .click();
      await page
        .getByRole('alert')
        .filter({ hasText: 'IDENTITY_CONFLICT' })
        .waitFor({ timeout: 20_000 });
      assert(
        decisionRequest,
        'UI must send an idempotency key on row decisions.',
      );
      const idempotencyKey = decisionRequest.headers['idempotency-key'];
      assert.match(idempotencyKey ?? '', /^[0-9a-f-]{36}$/i);
      const apiReplay = await admin.agent.request(
        'POST',
        `/v1/staff/catalog/imports/${runId}/rows/${conflictRow.id}/decision`,
        decisionRequest.body,
        {
          'X-CSRF-Token': await admin.agent.csrf(),
          'Idempotency-Key': idempotencyKey!,
        },
      );
      assert.equal(apiReplay.status, 409);
      assert.equal(apiReplay.body.code, 'IDENTITY_CONFLICT');
      const conflictState = await db.catalogImportRow.findUnique({
        where: { id: conflictRow.id },
      });
      assert.equal(conflictState?.candidateState, 'CONFLICT');
      const conflicts = await db.catalogImportDecision.findMany({
        where: { rowId: conflictRow.id },
      });
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0]?.outcome, 'CONFLICT');
      assert.equal(conflicts[0]?.conflictCode, 'IDENTITY_CONFLICT');
      assert.equal(conflicts[0]?.targetProductId, null);
      const conflictAudit = await db.auditEvent.findUnique({
        where: { id: conflicts[0]!.auditEventId },
      });
      assert.equal(conflictAudit?.outcome, 'DENIED');
      assert.equal(conflictAudit?.reasonCode, 'IDENTITY_CONFLICT');
      assert.equal(conflictAudit?.actorUserId, admin.id);
      const mismatchedActorAuditId = randomUUID();
      const conflictRun = await db.catalogImportRun.findUnique({
        where: { id: runId },
      });
      assert(conflictRun && conflictState);
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.auditEvent.create({
            data: {
              id: mismatchedActorAuditId,
              actorKind: 'STAFF',
              actorUserId: admin.id,
              action: 'catalog.import.row.decided',
              entityType: 'CatalogImportRow',
              entityId: conflictRow.id,
              outcome: 'DENIED',
              reasonCode: 'IDENTITY_CONFLICT',
              requestId: randomUUID(),
              changes: {
                runId,
                sheetIndex: conflictRow.sheetIndex,
                sourceRowNumber: conflictRow.sourceRowNumber,
                action: 'ACCEPT_CREATE',
                outcome: 'CONFLICT',
                targetProductId: null,
                resultRevisionId: null,
                expectedRowVersion: conflictState.version,
              },
            },
          });
          await tx.catalogImportDecision.create({
            data: {
              id: randomUUID(),
              rowId: conflictRow.id,
              actorStaffUserId: reader.id,
              idempotencyKey: randomUUID(),
              requestHash: randomBytes(32),
              expectedRowVersion: conflictState.version,
              mappingVersion: conflictRun.mappingVersion,
              action: 'ACCEPT_CREATE',
              outcome: 'CONFLICT',
              conflictCode: 'IDENTITY_CONFLICT',
              auditEventId: mismatchedActorAuditId,
              reasonCode: null,
            },
          });
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes('IMPORT_CONFLICT_AUDIT_MISMATCH'),
      );
      assert.equal(
        await db.auditEvent.count({ where: { id: mismatchedActorAuditId } }),
        0,
        'A rejected actor mismatch must roll its audit row back too.',
      );
      const mismatchedReasonAuditId = randomUUID();
      const createdProductDecision = await db.catalogImportDecision.findFirst({
        where: { rowId: persistedRows[1]!.id, outcome: 'APPLIED' },
      });
      assert(createdProductDecision?.targetProductId);
      assert(createdProductDecision.resultRevisionId);
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.auditEvent.create({
            data: {
              id: mismatchedReasonAuditId,
              actorKind: 'STAFF',
              actorUserId: admin.id,
              action: 'catalog.import.row.decided',
              entityType: 'CatalogImportRow',
              entityId: persistedRows[1]!.id,
              outcome: 'SUCCESS',
              reasonCode: 'HELD',
              requestId: randomUUID(),
              changes: {
                runId,
                sheetIndex: persistedRows[1]!.sheetIndex,
                sourceRowNumber: persistedRows[1]!.sourceRowNumber,
                action: 'ACCEPT_CREATE',
                outcome: 'APPLIED',
                targetProductId: createdProductDecision.targetProductId,
                resultRevisionId: createdProductDecision.resultRevisionId,
                expectedRowVersion: persistedRows[1]!.version,
              },
            },
          });
          await tx.catalogImportDecision.create({
            data: {
              id: randomUUID(),
              rowId: persistedRows[1]!.id,
              actorStaffUserId: admin.id,
              idempotencyKey: randomUUID(),
              requestHash: randomBytes(32),
              expectedRowVersion: persistedRows[1]!.version,
              mappingVersion: conflictRun!.mappingVersion,
              action: 'ACCEPT_CREATE',
              outcome: 'APPLIED',
              targetProductId: createdProductDecision.targetProductId,
              resultRevisionId: createdProductDecision.resultRevisionId,
              auditEventId: mismatchedReasonAuditId,
              reasonCode: null,
            },
          });
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes('IMPORT_SUCCESS_AUDIT_MISMATCH'),
      );
      assert.equal(
        await db.auditEvent.count({ where: { id: mismatchedReasonAuditId } }),
        0,
        'A mismatched success reason must roll back its audit row too.',
      );
      assert.equal(
        await db.catalogProduct.count({
          where: {
            brandId,
            manufacturerName: 'Вендор Б',
            originalPartNumber: 'CX-002',
          },
        }),
        1,
      );

      const failureRow = persistedRows[3]!;
      await ownerDb.$executeRawUnsafe(
        `CREATE FUNCTION r1_006b_fail_decision_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='catalog.import.row.decided' AND NEW.outcome='SUCCESS' AND NEW.changes->>'action'='HOLD' THEN RAISE EXCEPTION 'injected disposable test audit failure'; END IF; RETURN NEW; END $$`,
      );
      await ownerDb.$executeRawUnsafe(
        `CREATE TRIGGER r1_006b_fail_decision_audit BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION r1_006b_fail_decision_audit()`,
      );
      try {
        const failure = await admin.agent.write(
          'POST',
          `/v1/staff/catalog/imports/${runId}/rows/${failureRow.id}/decision`,
          {
            expectedRowVersion: failureRow.version,
            action: 'HOLD',
            reasonCode: 'OTHER',
          },
          { 'Idempotency-Key': randomUUID() },
        );
        assert.equal(failure.status, 503, JSON.stringify(failure.body));
        assert.equal(failure.body.code, 'AUDIT_UNAVAILABLE');
      } finally {
        await ownerDb.$executeRawUnsafe(
          `DROP TRIGGER IF EXISTS r1_006b_fail_decision_audit ON audit_event`,
        );
        await ownerDb.$executeRawUnsafe(
          `DROP FUNCTION IF EXISTS r1_006b_fail_decision_audit()`,
        );
      }
      const unchangedRow = await db.catalogImportRow.findUnique({
        where: { id: failureRow.id },
      });
      assert.equal(unchangedRow?.candidateState, 'EXACT_MATCH');
      assert.equal(unchangedRow?.version, failureRow.version);
      assert.equal(
        await db.catalogImportDecision.count({
          where: { rowId: failureRow.id },
        }),
        0,
      );
      assert.equal(
        await db.auditEvent.count({
          where: {
            entityId: failureRow.id,
            action: 'catalog.import.row.decided',
            outcome: 'SUCCESS',
          },
        }),
        0,
      );

      const revisionRow = persistedRows[3]!;
      const revisionProductId = revisionRow.matchedProductId;
      assert(revisionProductId);
      const revisionRootBefore = await db.catalogProduct.findUnique({
        where: { id: revisionProductId },
      });
      assert(revisionRootBefore?.currentDraftRevisionId);
      const revisionCountBefore = await db.catalogProductRevision.count({
        where: { productId: revisionProductId },
      });
      await page
        .getByTestId('import-row')
        .nth(3)
        .getByRole('button', { name: 'Создать DRAFT-редакцию' })
        .click();
      await page
        .getByTestId('import-row')
        .nth(3)
        .getByText('APPLIED')
        .waitFor({ timeout: 20_000 });
      assert.equal(decisionRequest?.body.action, 'ACCEPT_REVISION');
      const revisionDecision = await db.catalogImportDecision.findFirst({
        where: { rowId: revisionRow.id, action: 'ACCEPT_REVISION' },
      });
      assert(revisionDecision?.resultRevisionId);
      assert.equal(revisionDecision.targetProductId, revisionProductId);
      const importedRevision = await db.catalogProductRevision.findUnique({
        where: { id: revisionDecision.resultRevisionId },
      });
      assert.equal(importedRevision?.state, 'DRAFT');
      const revisionAudit = await db.auditEvent.findFirst({
        where: {
          action: 'catalog.product.revision.created',
          entityId: revisionProductId,
          outcome: 'SUCCESS',
        },
        orderBy: { occurredAt: 'desc' },
      });
      assert(revisionAudit);
      assert.deepEqual((revisionAudit.changes as JsonRecord).changedFields, [
        'displayName',
      ]);
      const revisionRootAfter = await db.catalogProduct.findUnique({
        where: { id: revisionProductId },
      });
      assert.equal(revisionRootAfter?.version, revisionRootBefore.version + 1);
      assert.equal(revisionRootAfter?.pendingRevisionId, null);
      assert.equal(revisionRootAfter?.publishedRevisionId, null);
      assert.equal(
        await db.catalogProductRevision.count({
          where: { productId: revisionProductId },
        }),
        revisionCountBefore + 1,
      );

      const completedWithIssues = await db.catalogImportRun.findUnique({
        where: { id: runId },
      });
      assert.equal(completedWithIssues?.state, 'COMPLETED_WITH_ISSUES');
      const terminalVersions = await db.catalogImportRow.findMany({
        where: { id: { in: [persistedRows[1]!.id, revisionRow.id] } },
        select: { id: true, candidateState: true, version: true },
      });
      const repreview = await admin.agent.write(
        'POST',
        `/v1/staff/catalog/imports/${runId}/preview`,
        {},
      );
      assert.equal(repreview.status, 200, JSON.stringify(repreview.body));
      const reopenedRows = await db.catalogImportRow.findMany({
        where: { id: { in: rowIds } },
        orderBy: [{ sheetIndex: 'asc' }, { sourceRowNumber: 'asc' }],
      });
      const reopenedConflict = reopenedRows.find(
        ({ id }) => id === conflictRow.id,
      );
      assert.equal(reopenedConflict?.candidateState, 'EXACT_MATCH');
      assert.equal(reopenedConflict?.matchedProductId, conflictProductId);
      for (const terminal of terminalVersions) {
        const unchanged = reopenedRows.find(({ id }) => id === terminal.id);
        assert.equal(unchanged?.candidateState, 'APPLIED');
        assert.equal(unchanged?.version, terminal.version);
      }

      const targetId = reopenedConflict?.matchedProductId;
      assert(targetId && reopenedConflict.expectedProductVersion);
      assert(reopenedConflict.expectedCurrentRevisionId);
      const targetBeforeRace = await db.catalogProduct.findUnique({
        where: { id: targetId },
      });
      assert(targetBeforeRace?.currentDraftRevisionId);
      const targetRevisionCountBefore = await db.catalogProductRevision.count({
        where: { productId: targetId },
      });
      let resolveRelease!: () => void;
      const releaseLock = new Promise<void>((resolveLock) => {
        resolveRelease = resolveLock;
      });
      let signalLock!: () => void;
      const lockAcquired = new Promise<void>((resolveLock) => {
        signalLock = resolveLock;
      });
      let blockerPid = 0;
      const blocker = ownerDb.$transaction(
        async (tx) => {
          const [backend] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid()::integer AS pid
        `;
          assert(backend);
          blockerPid = backend.pid;
          await tx.$queryRaw`
          SELECT id FROM public.catalog_product
          WHERE id=${targetId}::uuid FOR UPDATE
        `;
          signalLock();
          await releaseLock;
        },
        { timeout: 45_000 },
      );
      await lockAcquired;
      const patchAgent = apiAgent();
      const patchLogin = await patchAgent.login(adminEmail, adminPassword);
      assert.equal(patchLogin.status, 200, JSON.stringify(patchLogin.body));
      const patchCsrf = await patchAgent.csrf();
      const importCsrf = await admin.agent.csrf();
      const patchRace = patchAgent
        .request(
          'PATCH',
          `/v1/staff/catalog/products/${targetId}`,
          {
            expectedVersion: targetBeforeRace.version,
            baseRevisionId: targetBeforeRace.currentDraftRevisionId,
            displayName: 'Конкурентное изменение CX',
          },
          { 'X-CSRF-Token': patchCsrf },
        )
        .then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
      let importRace:
        Promise<{ result: ApiResult } | { error: unknown }> | undefined;
      let blockerObservationError: unknown;
      try {
        await waitForDatabaseBlocker(blockerPid);
        const raceIdempotencyKey = randomUUID();
        importRace = admin.agent
          .request(
            'POST',
            `/v1/staff/catalog/imports/${runId}/rows/${conflictRow.id}/decision`,
            {
              expectedRowVersion: reopenedConflict.version,
              expectedProductVersion: reopenedConflict.expectedProductVersion,
              expectedCurrentRevisionId:
                reopenedConflict.expectedCurrentRevisionId,
              action: 'ACCEPT_REVISION',
            },
            {
              'X-CSRF-Token': importCsrf,
              'Idempotency-Key': raceIdempotencyKey,
            },
          )
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        await waitForDatabaseBlocker(blockerPid, 2);
      } catch (error) {
        blockerObservationError = error;
      } finally {
        resolveRelease();
      }
      await blocker;
      assert(importRace);
      const [patchSettled, importSettled] = await Promise.all([
        patchRace,
        importRace,
      ]);
      if (!('result' in patchSettled))
        throw new Error(
          `Concurrent catalog patch failed: ${String(patchSettled.error)}`,
        );
      if (!('result' in importSettled))
        throw new Error(
          `Concurrent import decision failed: ${String(importSettled.error)}`,
        );
      const patchResult = patchSettled.result;
      const importResult = importSettled.result;
      if (blockerObservationError)
        throw new Error(
          `${String(blockerObservationError)}; patch HTTP ${patchResult.status} ${JSON.stringify(patchResult.body)}; import HTTP ${importResult.status} ${JSON.stringify(importResult.body)}`,
        );
      const patchWon = patchResult.status === 200;
      const importWon = importResult.status === 200;
      assert.notEqual(patchWon, importWon);
      if (patchWon) {
        assert.equal(
          importResult.status,
          409,
          JSON.stringify(importResult.body),
        );
        assert.equal(importResult.body.code, 'IMPORT_ROW_CONFLICT');
      } else {
        assert.equal(patchResult.status, 409, JSON.stringify(patchResult.body));
        assert.equal(patchResult.body.code, 'VERSION_CONFLICT');
      }
      const finalProduct = await db.catalogProduct.findUnique({
        where: { id: targetId },
        include: {
          currentDraftRevision: true,
        },
      });
      assert.equal(finalProduct?.version, targetBeforeRace.version + 1);
      assert.equal(
        await db.catalogProductRevision.count({
          where: { productId: targetId },
        }),
        targetRevisionCountBefore + 1,
      );
      assert.equal(
        finalProduct?.currentDraftRevision?.displayName,
        patchWon ? 'Конкурентное изменение CX' : 'Контактор CX',
      );
      const racedRow = await db.catalogImportRow.findUnique({
        where: { id: conflictRow.id },
      });
      assert.equal(racedRow?.candidateState, patchWon ? 'CONFLICT' : 'APPLIED');
      const racingDecision = await db.catalogImportDecision.findFirst({
        where: {
          rowId: conflictRow.id,
          action: 'ACCEPT_REVISION',
        },
        orderBy: { createdAt: 'desc' },
      });
      assert.equal(racingDecision?.outcome, patchWon ? 'CONFLICT' : 'APPLIED');
      assert(racingDecision);
      const racingAudit = await db.auditEvent.findUnique({
        where: { id: racingDecision.auditEventId },
      });
      assert.equal(racingAudit?.outcome, patchWon ? 'DENIED' : 'SUCCESS');
      assert.equal(
        racingAudit?.reasonCode,
        patchWon ? 'IMPORT_ROW_CONFLICT' : 'APPLIED',
      );
      assert.equal(
        await db.auditEvent.count({
          where: {
            action: 'catalog.product.revision.created',
            entityId: targetId,
            outcome: 'SUCCESS',
          },
        }),
        1,
      );
    },
    120_000,
  );

  it.skipIf(!runtimeEnabled)(
    'rejects a late XLSX row overflow before persisting source or staged rows',
    async () => {
      const idempotencyKey = randomUUID();
      const filename = `late-invalid-${randomUUID()}.xlsx`;
      const form = new FormData();
      const invalidXlsx = malformedLateRowOverflowXlsx();
      form.set(
        'file',
        new Blob([new Uint8Array(invalidXlsx)], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        filename,
      );
      const result = await admin.agent.write(
        'POST',
        '/v1/staff/catalog/imports',
        form,
        { 'Idempotency-Key': idempotencyKey },
      );
      assert.equal(result.status, 400, JSON.stringify(result.body));
      assert.equal(result.body.code, 'FILE_REJECTED');
      assert.equal(
        await db.catalogImportRun.count({
          where: {
            uploaderStaffUserId: admin.id,
            uploadIdempotencyKey: idempotencyKey,
          },
        }),
        0,
      );
      assert.equal(
        await db.fileObject.count({
          where: { ownerStaffUserId: admin.id, displayName: filename },
        }),
        0,
      );
      assert.equal(
        await db.catalogImportRow.count({
          where: {
            importRun: {
              uploaderStaffUserId: admin.id,
              uploadIdempotencyKey: idempotencyKey,
            },
          },
        }),
        0,
      );
    },
    30_000,
  );

  it.skipIf(!runtimeEnabled)(
    'replays a private upload idempotently and does not return file storage metadata',
    async () => {
      const agent = admin.agent;
      const key = randomUUID();
      const upload = async () => {
        const form = new FormData();
        form.set(
          'file',
          new Blob(['Name;Part\nPrivate row;P-901\n'], { type: 'text/csv' }),
          'retry.csv',
        );
        form.set('csvEncoding', 'UTF-8');
        form.set('csvDelimiter', ';');
        return agent.write('POST', '/v1/staff/catalog/imports', form, {
          'Idempotency-Key': key,
        });
      };
      const first = await upload();
      const replay = await upload();
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(replay.status, 201, JSON.stringify(replay.body));
      assert.equal(
        data<{ id: string }>(first).id,
        data<{ id: string }>(replay).id,
      );
      const imported = await db.catalogImportRun.findUnique({
        where: { id: data<{ id: string }>(first).id },
        include: { sourceFileVersion: true },
      });
      assert(imported);
      assert.equal(imported.sourceFileVersion.safetyState, 'UNCHECKED');
      assert(
        !JSON.stringify(first.body).includes(
          imported.sourceFileVersion.storageKey,
        ),
      );
      assert(
        !JSON.stringify(first.body).includes(imported.sourceFileVersion.id),
      );
      assert.equal(
        await db.catalogImportRow.count({
          where: { importRunId: imported.id },
        }),
        2,
      );
    },
    30_000,
  );

  // A01 fault injection is limited to the exact existing disposable runtime
  // harness, with verified local endpoints and its persistent sentinel.
  async function a01Disposable() {
    const own = new URL(ownerDatabaseUrl),
      runtime = new URL(runtimeDatabaseUrl);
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
    const redis = new URL(process.env.REDIS_URL!);
    assert.equal(redis.hostname, '127.0.0.1');
    assert(Number(redis.port) > 1024 && Number(redis.port) !== 6379);
    const parser = new URL(process.env.INGESTION_INTERNAL_URL!);
    assert.equal(parser.hostname, '127.0.0.1');
    const marker = await ownerDb.$queryRaw<
      { value: string; database: string; role: string }[]
    >`
      SELECT value,current_database()::text AS database,current_user::text AS role FROM r1_006b_runtime_sentinel.marker WHERE key='preserved'
    `;
    assert.deepEqual(marker, [
      {
        value: 'no volume or migration cleanup',
        database: own.pathname.slice(1),
        role: 'postgres',
      },
    ]);
    const root = resolve(process.env.FILE_STORAGE_ROOT!);
    assert(basename(root).startsWith('stdu-r1-006b-private-files-'));
    const meta = await lstat(root);
    assert(meta.isDirectory() && !meta.isSymbolicLink());
    assert.equal(resolve(await realpath(root)), root);
    return root;
  }
  const a01Csv = Buffer.from('Name;Part\nSynthetic A01;A01-CSV\n', 'utf8');
  const a01Mime =
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const a01Hash = (bytes: Buffer) =>
    createHash('sha256').update(bytes).digest();
  function a01Form(bytes: Buffer, format: 'CSV' | 'XLSX') {
    const form = new FormData();
    form.set(
      'file',
      new Blob([new Uint8Array(bytes)], {
        type: format === 'CSV' ? 'text/csv' : a01Mime,
      }),
      format === 'CSV' ? 'a01-source.csv' : 'a01-source.xlsx',
    );
    if (format === 'CSV') {
      form.set('csvEncoding', 'UTF-8');
      form.set('csvDelimiter', ';');
    }
    return form;
  }
  async function a01Upload(
    actor: Actor,
    key: string,
    bytes: Buffer,
    format: 'CSV' | 'XLSX',
  ) {
    return actor.agent.write(
      'POST',
      '/v1/staff/catalog/imports',
      a01Form(bytes, format),
      { 'Idempotency-Key': key },
    );
  }
  function a01Find(actor: Actor, key: string) {
    return ownerDb.catalogImportRun.findUnique({
      where: {
        uploaderStaffUserId_uploadIdempotencyKey: {
          uploaderStaffUserId: actor.id,
          uploadIdempotencyKey: key,
        },
      },
      include: { sourceFileObject: true, sourceFileVersion: true },
    });
  }
  async function a01Check(
    actor: Actor,
    key: string,
    bytes: Buffer,
    response?: ApiResult,
  ) {
    const run = await a01Find(actor, key);
    assert(run, 'Actual committed run must exist');
    const version = run.sourceFileVersion;
    assert.equal(run.sourceFileObject.ownerStaffUserId, actor.id);
    assert.equal(run.sourceFileObject.visibility, 'PRIVATE');
    assert.equal(version.fileObjectId, run.sourceFileObjectId);
    assert.equal(version.id, run.sourceFileVersionId);
    assert.equal(version.sizeBytes, BigInt(bytes.length));
    assert.deepEqual(Buffer.from(version.sha256), a01Hash(bytes));
    assert.match(version.storageKey, /^[a-f0-9]{64}$/);
    const stored = await readFile(
      join(resolve(process.env.FILE_STORAGE_ROOT!), version.storageKey),
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    console.log(
      'A01 actual committed run: HTTP=' +
        String(response?.status ?? 'n/a') +
        ' originalPresent=' +
        String(stored !== null) +
        ' exactBytes=' +
        String(stored?.equals(bytes) ?? false),
    );
    assert(
      stored?.equals(bytes),
      'The actual committed original must remain byte-identical',
    );
    const audits = await ownerDb.auditEvent.findMany({
      where: {
        action: 'catalog.import.created',
        entityType: 'CatalogImportRun',
        entityId: run.id,
        outcome: 'SUCCESS',
      },
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.actorUserId, actor.id);
    assert.deepEqual(Buffer.from(audits[0]!.sourceHash!), a01Hash(bytes));
    assert.equal(
      await ownerDb.fileVersion.count({
        where: { fileObjectId: run.sourceFileObjectId },
      }),
      1,
    );
    assert.equal(
      await ownerDb.catalogImportRun.count({
        where: { uploaderStaffUserId: actor.id, uploadIdempotencyKey: key },
      }),
      1,
    );
    assert(
      (await ownerDb.catalogImportRow.count({
        where: { importRunId: run.id },
      })) > 0,
    );
    if (response) {
      assert(!JSON.stringify(response.body).includes(version.storageKey));
      assert(!JSON.stringify(response.body).includes(version.id));
      if (response.status === 201)
        assert.equal(data<{ id: string }>(response).id, run.id);
    }
    return run;
  }
  async function a01LostCommit(
    actor: Actor,
    key: string,
    bytes: Buffer,
    format: 'CSV' | 'XLSX',
    mode: 'readback' | 'unavailable' | 'revoked',
  ) {
    const database = app!.get<PrismaDatabase>(DATABASE);
    const original = database.$transaction.bind(database);
    let lost = false,
      blocked = false;
    const replacement = async (...args: unknown[]) => {
      if (lost && mode === 'unavailable' && !blocked) {
        blocked = true;
        throw new Error('TEST authoritative recovery readback unavailable');
      }
      const result: unknown = await Reflect.apply(original, database, args);
      // Independent connection observes a real durable PostgreSQL commit.
      if (!lost && (await a01Find(actor, key))) {
        if (mode === 'revoked') {
          // A JS Date bound by the driver can be interpreted in the session
          // time zone. Use the same DB clock as session creation and prove the
          // synthetic revocation really persisted before injecting a lost ACK.
          const count = await ownerDb.$executeRaw`
            UPDATE staff_session SET revoked_at=clock_timestamp(),revocation_reason='LOGOUT'
            WHERE staff_user_id=${actor.id}::uuid AND revoked_at IS NULL
          `;
          assert.equal(
            count,
            1,
            'Expected exactly one synthetic session to be revoked',
          );
        }
        lost = true;
        throw new Error('TEST lost successful import COMMIT acknowledgement');
      }
      return result;
    };
    const spy = vi
      .spyOn(database, '$transaction')
      .mockImplementation(replacement as typeof database.$transaction);
    let response: ApiResult;
    try {
      response = await a01Upload(actor, key, bytes, format);
    } finally {
      spy.mockRestore();
    }
    assert(
      lost,
      'Actual PostgreSQL commit acknowledgement must have been lost',
    );
    if (mode === 'unavailable')
      assert(blocked, 'Authoritative recovery transaction must have failed');
    assert(!JSON.stringify(response.body).includes('COMMIT acknowledgement'));
    assert(
      !JSON.stringify(response.body).includes('recovery readback unavailable'),
    );
    return response;
  }
  async function a01Writer(): Promise<Actor> {
    const id = randomUUID(),
      roleId = randomUUID();
    const email = `a01-writer-${randomUUID().slice(0, 8)}@example.invalid`,
      password = `A01 synthetic writer ${randomBytes(18).toString('hex')}!`;
    const passwordHash = await new IdentityCrypto().hashPassword(
      password,
      email,
    );
    await ownerDb.$transaction(async (tx) => {
      await tx.role.create({
        data: {
          id: roleId,
          code: 'a01-' + roleId.slice(0, 8),
          name: 'Synthetic A01 writer',
          state: 'ACTIVE',
        },
      });
      const perms = await tx.permission.findMany({
        where: {
          code: { in: ['catalog.products.read', 'catalog.products.write'] },
        },
        select: { id: true },
      });
      assert.equal(perms.length, 2);
      await tx.rolePermission.createMany({
        data: perms.map((p) => ({ roleId, permissionId: p.id })),
      });
      await tx.staffUser.create({
        data: {
          id,
          email,
          emailNormalized: email,
          displayName: 'Synthetic A01 writer',
          passwordHash,
          passwordChangeRequired: false,
          state: 'ACTIVE',
        },
      });
      await tx.userRole.create({ data: { staffUserId: id, roleId } });
    });
    const agent = apiAgent();
    assert.equal((await agent.login(email, password)).status, 200);
    return { id, email, password, agent };
  }
  for (const [format, bytes] of [
    ['CSV', a01Csv],
    ['XLSX', q004SkuBooleanXlsx()],
  ] as const) {
    it.skipIf(!runtimeEnabled)(
      `A01 ${format}: actual lost COMMIT acknowledgement preserves the exact original and replays one run`,
      async () => {
        await a01Disposable();
        const key = randomUUID();
        const first = await a01LostCommit(
          admin,
          key,
          bytes,
          format,
          'readback',
        );
        const run = await a01Check(admin, key, bytes, first);
        assert.equal(first.status, 201, JSON.stringify(first.body));
        const replay = await a01Upload(admin, key, bytes, format);
        assert.equal(replay.status, 201, JSON.stringify(replay.body));
        assert.equal(data<{ id: string }>(replay).id, run.id);
        await a01Check(admin, key, bytes, replay);
      },
      60_000,
    );
  }
  it.skipIf(!runtimeEnabled)(
    'A01 actual committed upload with unavailable authoritative readback retains bytes and fails closed before replay',
    async () => {
      await a01Disposable();
      const key = randomUUID();
      const first = await a01LostCommit(
        admin,
        key,
        a01Csv,
        'CSV',
        'unavailable',
      );
      assert.equal(first.status, 503, JSON.stringify(first.body));
      assert.equal(first.body.code, 'DEPENDENCY_UNAVAILABLE');
      const run = await a01Check(admin, key, a01Csv, first);
      const replay = await a01Upload(admin, key, a01Csv, 'CSV');
      assert.equal(replay.status, 201, JSON.stringify(replay.body));
      assert.equal(data<{ id: string }>(replay).id, run.id);
      await a01Check(admin, key, a01Csv, replay);
      // Missing/corrupt reads do not delete, recreate or falsely confirm a run.
      // Each Nest module may own a distinct storage provider instance. Intercept
      // the actual method on all instances, only for this exact synthetic key.
      const realOpen = PrivateFileStorage.prototype.open;
      for (const mode of ['unavailable', 'mismatch']) {
        let interceptedReads = 0;
        const spy = vi
          .spyOn(PrivateFileStorage.prototype, 'open')
          .mockImplementation(async function (
            this: PrivateFileStorage,
            storageKey,
          ) {
            if (storageKey !== run.sourceFileVersion.storageKey)
              return realOpen.call(this, storageKey);
            interceptedReads++;
            if (mode === 'unavailable')
              throw new Error('TEST storage unavailable');
            return Readable.from([Buffer.alloc(a01Csv.length, 0x41)]);
          });
        try {
          const failure = await a01Upload(admin, key, a01Csv, 'CSV');
          assert.equal(
            interceptedReads,
            1,
            'Actual import storage read must be intercepted',
          );
          assert.equal(failure.status, 503, JSON.stringify(failure.body));
          assert.equal(failure.body.code, 'DEPENDENCY_UNAVAILABLE');
        } finally {
          spy.mockRestore();
        }
        await a01Check(admin, key, a01Csv);
      }
    },
    60_000,
  );
  it.skipIf(!runtimeEnabled)(
    'A01 actual required audit failure rolls back the transaction and compensates only the owned original',
    async () => {
      const root = await a01Disposable();
      const key = randomUUID(),
        bytes = Buffer.from(
          'Name;Part\nSynthetic audit failure;A01-ROLLBACK\n',
        );
      const storage = app!.get(PrivateFileStorage);
      const control = Buffer.from('Synthetic unrelated private control');
      const foreign = await storage.write(Readable.from([control]));
      const before = (await readdir(root)).sort();
      const fileCount = await ownerDb.fileVersion.count(),
        objectCount = await ownerDb.fileObject.count();
      const digest = a01Hash(bytes).toString('hex');
      assert.match(digest, /^[a-f0-9]{64}$/);
      // Fault trigger in the uniquely owned disposable PG only. It rejects
      // this synthetic upload's SUCCESS audit within the actual transaction.
      await ownerDb.$executeRawUnsafe(
        `CREATE FUNCTION r1_006b_runtime_sentinel.a01_fail_upload() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='catalog.import.created' AND NEW.outcome='SUCCESS' AND NEW.source_hash=decode('${digest}','hex') THEN RAISE EXCEPTION 'synthetic A01 audit failure'; END IF; RETURN NEW; END $$`,
      );
      try {
        await ownerDb.$executeRawUnsafe(
          'CREATE TRIGGER r1_006b_a01_fail_upload BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION r1_006b_runtime_sentinel.a01_fail_upload()',
        );
        const failed = await a01Upload(admin, key, bytes, 'CSV');
        assert.equal(failed.status, 503, JSON.stringify(failed.body));
        assert.equal(failed.body.code, 'AUDIT_UNAVAILABLE');
        assert.equal(await a01Find(admin, key), null);
        assert.equal(await ownerDb.fileVersion.count(), fileCount);
        assert.equal(await ownerDb.fileObject.count(), objectCount);
        assert.equal(
          await ownerDb.auditEvent.count({
            where: {
              action: 'catalog.import.created',
              outcome: 'SUCCESS',
              sourceHash: Uint8Array.from(a01Hash(bytes)),
            },
          }),
          0,
        );
        assert.deepEqual((await readdir(root)).sort(), before);
        assert.deepEqual(await readFile(join(root, foreign.key)), control);
        console.log(
          'A01 actual rolled-back audit: zero committed original records, exact owned compensation, unrelated control intact',
        );
      } finally {
        await ownerDb.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS r1_006b_a01_fail_upload ON audit_event',
        );
        await ownerDb.$executeRawUnsafe(
          'DROP FUNCTION r1_006b_runtime_sentinel.a01_fail_upload()',
        );
      }
    },
    60_000,
  );
  it.skipIf(!runtimeEnabled)(
    'A01 concurrent same-key uploads and different-body conflict keep one original',
    async () => {
      await a01Disposable();
      const key = randomUUID(),
        csrf = await admin.agent.csrf();
      const upload = () =>
        admin.agent.request(
          'POST',
          '/v1/staff/catalog/imports',
          a01Form(a01Csv, 'CSV'),
          { 'Idempotency-Key': key, 'X-CSRF-Token': csrf },
        );
      const outcomes = await Promise.all([upload(), upload()]);
      for (const result of outcomes)
        assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal(
        data<{ id: string }>(outcomes[0]!).id,
        data<{ id: string }>(outcomes[1]!).id,
      );
      const run = await a01Check(admin, key, a01Csv, outcomes[0]);
      const conflict = await a01Upload(
        admin,
        key,
        Buffer.from('Name;Part\nDifferent;A01-DIFFERENT\n'),
        'CSV',
      );
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
      assert.equal(conflict.body.code, 'IDEMPOTENCY_KEY_REUSED');
      assert.equal((await a01Check(admin, key, a01Csv)).id, run.id);
    },
    60_000,
  );
  it.skipIf(!runtimeEnabled)(
    'A01 revoked upload actor fails closed after actual commit; unrelated actors cannot replay its original',
    async () => {
      await a01Disposable();
      const writer = await a01Writer(),
        key = randomUUID();
      const first = await a01LostCommit(writer, key, a01Csv, 'CSV', 'revoked');
      assert.equal(first.status, 401, JSON.stringify(first.body));
      const run = await a01Check(writer, key, a01Csv, first);
      const reader = await makeReadOnlyActor();
      assert.equal((await a01Upload(reader, key, a01Csv, 'CSV')).status, 403);
      assert.equal(await a01Find(reader, key), null);
      assert.equal(
        (
          await reader.agent.request(
            'GET',
            `/v1/staff/catalog/imports/${run.id}`,
          )
        ).status,
        404,
      );
      const guest = apiAgent();
      assert.equal(
        (
          await guest.request(
            'POST',
            '/v1/staff/catalog/imports',
            a01Form(a01Csv, 'CSV'),
            { 'Idempotency-Key': key },
          )
        ).status,
        401,
      );
      assert.equal(
        (await writer.agent.login(writer.email, writer.password)).status,
        200,
      );
      const replay = await a01Upload(writer, key, a01Csv, 'CSV');
      assert.equal(replay.status, 201, JSON.stringify(replay.body));
      assert.equal(data<{ id: string }>(replay).id, run.id);
      await a01Check(writer, key, a01Csv, replay);
    },
    60_000,
  );

  it.skipIf(!runtimeEnabled)(
    'keeps source visibility private when run creation races an owner-level visibility update',
    async () => {
      const fileObjectId = randomUUID();
      const fileVersionId = randomUUID();
      const importRunId = randomUUID();
      const idempotencyKey = randomUUID();
      await ownerDb.fileObject.create({
        data: {
          id: fileObjectId,
          ownerStaffUserId: admin.id,
          displayName: 'visibility-race.csv',
          visibility: 'PRIVATE',
          state: 'ACTIVE',
          version: 1,
        },
      });
      await ownerDb.fileVersion.create({
        data: {
          id: fileVersionId,
          fileObjectId,
          number: 1,
          storageKey: randomBytes(32).toString('hex'),
          sha256: randomBytes(32),
          sizeBytes: 1n,
          mimeType: 'text/csv',
          originalFilename: 'visibility-race.csv',
          safetyState: 'UNCHECKED',
          createdByUserId: admin.id,
        },
      });

      let resolveRelease!: () => void;
      const releaseRun = new Promise<void>((resolveWait) => {
        resolveRelease = resolveWait;
      });
      let signalRun!: () => void;
      const runCreated = new Promise<void>((resolveWait) => {
        signalRun = resolveWait;
      });
      let runPid = 0;
      const createRun = db.$transaction(async (tx) => {
        const [backend] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid()::integer AS pid
        `;
        assert(backend);
        runPid = backend.pid;
        await tx.catalogImportRun.create({
          data: {
            id: importRunId,
            uploaderStaffUserId: admin.id,
            sourceFileObjectId: fileObjectId,
            sourceFileVersionId: fileVersionId,
            sourceFormat: 'CSV',
            sourceEncoding: 'UTF-8',
            sourceDelimiter: ';',
            state: 'SOURCE_READY',
            parserVersion: 'visibility-race',
            uploadIdempotencyKey: idempotencyKey,
            uploadRequestHash: randomBytes(32),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        signalRun();
        await releaseRun;
      });
      await runCreated;

      let signalUpdate!: () => void;
      const updateStarted = new Promise<void>((resolveWait) => {
        signalUpdate = resolveWait;
      });
      let updatePid = 0;
      const makePublicResult = ownerDb
        .$transaction(async (tx) => {
          const [backend] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid()::integer AS pid
          `;
          assert(backend);
          updatePid = backend.pid;
          signalUpdate();
          await tx.fileObject.update({
            where: { id: fileObjectId },
            data: { visibility: 'PUBLIC' },
          });
        })
        .then(
          () => ({ status: 'fulfilled' as const }),
          (error: unknown) => ({ status: 'rejected' as const, error }),
        );
      await updateStarted;
      let blockerObservationError: unknown;
      try {
        await waitForDatabaseBlocker(runPid);
      } catch (error) {
        blockerObservationError = error;
      } finally {
        resolveRelease();
      }
      await createRun;
      const publicUpdateResult = await makePublicResult;
      if (publicUpdateResult.status !== 'rejected') {
        assert.fail('The PUBLIC visibility update unexpectedly succeeded.');
      }
      assert(
        publicUpdateResult.error instanceof Error &&
          publicUpdateResult.error.message.includes(
            'IMPORT_SOURCE_FILE_MUST_REMAIN_PRIVATE',
          ),
        `The PUBLIC update failed for an unexpected reason: ${String(publicUpdateResult.error)}`,
      );
      assert(updatePid > 0);
      assert.equal(
        (
          await ownerDb.fileObject.findUnique({
            where: { id: fileObjectId },
            select: { visibility: true },
          })
        )?.visibility,
        'PRIVATE',
      );
      const createdRun = await db.catalogImportRun.findUnique({
        where: { id: importRunId },
        select: { state: true },
      });
      assert.equal(createdRun?.state, 'SOURCE_READY');
      if (blockerObservationError) {
        throw blockerObservationError;
      }
    },
    30_000,
  );

  it.skipIf(!runtimeEnabled)(
    'uses the real public file row when a runtime session shadows file_object in pg_temp',
    async () => {
      const fileObjectId = randomUUID();
      const fileVersionId = randomUUID();
      const importRunId = randomUUID();
      const idempotencyKey = randomUUID();
      await ownerDb.fileObject.create({
        data: {
          id: fileObjectId,
          ownerStaffUserId: admin.id,
          displayName: 'shadow-check.csv',
          visibility: 'INTERNAL',
          state: 'ACTIVE',
          version: 1,
        },
      });
      await ownerDb.fileVersion.create({
        data: {
          id: fileVersionId,
          fileObjectId,
          number: 1,
          storageKey: randomBytes(32).toString('hex'),
          sha256: randomBytes(32),
          sizeBytes: 1n,
          mimeType: 'text/csv',
          originalFilename: 'shadow-check.csv',
          safetyState: 'UNCHECKED',
          createdByUserId: admin.id,
        },
      });

      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.$executeRaw`
            CREATE TEMP TABLE file_object AS
            SELECT id, owner_staff_user_id, 'PRIVATE'::text AS visibility
            FROM public.file_object WHERE id=${fileObjectId}::uuid
          `;
          await tx.catalogImportRun.create({
            data: {
              id: importRunId,
              uploaderStaffUserId: admin.id,
              sourceFileObjectId: fileObjectId,
              sourceFileVersionId: fileVersionId,
              sourceFormat: 'CSV',
              sourceEncoding: 'UTF-8',
              sourceDelimiter: ';',
              state: 'SOURCE_READY',
              parserVersion: 'shadow-test',
              uploadIdempotencyKey: idempotencyKey,
              uploadRequestHash: randomBytes(32),
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          });
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(
            'IMPORT_SOURCE_FILE_MUST_BE_PRIVATE_AND_OWNED',
          ),
      );
      assert.equal(
        await ownerDb.catalogImportRun.findUnique({
          where: { id: importRunId },
        }),
        null,
      );
    },
    30_000,
  );

  it.skipIf(!runtimeEnabled)(
    'Q0-04 keeps quoted CSV delimiters, explicit overrides, and exact preview identity',
    async () => {
      const target = await admin.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: `q004-csv-${randomUUID().replaceAll('-', '')}`,
          brandId,
          manufacturerName: 'Vendor',
          originalPartNumber: 'CSV-1',
          categoryId,
          displayName: 'Existing CSV identity',
          attributes: [],
        },
      );
      assert.equal(target.status, 201, JSON.stringify(target.body));
      const targetId = data<{ id: string }>(target).id;
      const revisionsBeforePreview = await db.catalogProductRevision.count();
      const decisionsBeforePreview = await db.catalogImportDecision.count();
      const runsBeforeAmbiguous = await db.catalogImportRun.count();
      const filesBeforeAmbiguous = await db.fileObject.count();
      const ambiguous = await q004Upload(
        Buffer.from('Name,SKU;Price\nRelay,001;100\n', 'utf8'),
        `q004-ambiguous-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(ambiguous.body.code, 'ENCODING_REQUIRED');
      assert.equal(await db.catalogImportRun.count(), runsBeforeAmbiguous);
      assert.equal(await db.fileObject.count(), filesBeforeAmbiguous);

      const punctuation = await q004Upload(
        Buffer.from(
          'Name;SKU;Description\nRelay;RX-1;pressure, 230V, indoor, assembly, IP65, terminal, panel\n',
          'utf8',
        ),
        `q004-punctuation-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(punctuation.status, 201, JSON.stringify(punctuation.body));
      const punctuationRun = data<{ id: string; sourceDelimiter: string }>(
        punctuation,
      );
      assert.equal(punctuationRun.sourceDelimiter, ';');
      const punctuationRows = await db.catalogImportRow.findMany({
        where: { importRunId: punctuationRun.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      assert.deepEqual(
        (punctuationRows[1]?.sourceCells as JsonRecord[]).map(
          (cell) => cell.rawValue,
        ),
        [
          'Relay',
          'RX-1',
          'pressure, 230V, indoor, assembly, IP65, terminal, panel',
        ],
      );

      const sampleBoundary = await q004Upload(
        Buffer.from(
          'Name;SKU\n' +
            Array.from(
              { length: 24 },
              (_, index) => `Relay ${index};SKU-${index}\n`,
            ).join('') +
            Array.from(
              { length: 30 },
              (_, index) => `Late ${index},SKU-${index}\n`,
            ).join(''),
          'utf8',
        ),
        `q004-sample-boundary-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(
        sampleBoundary.status,
        201,
        JSON.stringify(sampleBoundary.body),
      );
      const sampleBoundaryRun = data<{
        id: string;
        sourceDelimiter: string;
      }>(sampleBoundary);
      assert.equal(sampleBoundaryRun.sourceDelimiter, ';');
      const sampleBoundaryRecord = await db.catalogImportRun.findUnique({
        where: { id: sampleBoundaryRun.id },
      });
      assert.deepEqual(sampleBoundaryRecord?.sourceParseIssues, []);
      const sampleBoundaryRows = await db.catalogImportRow.findMany({
        where: { importRunId: sampleBoundaryRun.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      assert.equal(sampleBoundaryRows.length, 55);
      assert.deepEqual(
        (sampleBoundaryRows[0]?.sourceCells as JsonRecord[]).map(
          (cell) => cell.rawValue,
        ),
        ['Name', 'SKU'],
      );
      assert.deepEqual(
        (sampleBoundaryRows.at(-1)?.sourceCells as JsonRecord[]).map(
          (cell) => cell.rawValue,
        ),
        ['Late 29,SKU-29'],
      );

      const unicodeWhitespace = await q004Upload(
        Buffer.from(
          'Name;SKU;Description\n' +
            'Relay;RX-1;actual product\n' +
            '"\u2003";"\u2003";"\u2003"\n' +
            '"\u0085";"\u0085";"\u0085"\n' +
            '"\u00a0";"\u00a0";"\u00a0"\n',
          'utf8',
        ),
        `q004-unicode-whitespace-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(
        unicodeWhitespace.status,
        201,
        JSON.stringify(unicodeWhitespace.body),
      );
      const unicodeWhitespaceRun = data<{
        id: string;
        sourceDelimiter: string;
      }>(unicodeWhitespace);
      assert.equal(unicodeWhitespaceRun.sourceDelimiter, ';');
      const unicodeWhitespaceRunRecord = await db.catalogImportRun.findUnique({
        where: { id: unicodeWhitespaceRun.id },
      });
      assert.deepEqual(unicodeWhitespaceRunRecord?.sourceParseIssues, []);
      const unicodeWhitespaceRows = await db.catalogImportRow.findMany({
        where: { importRunId: unicodeWhitespaceRun.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      assert.deepEqual(
        (unicodeWhitespaceRows[1]?.sourceCells as JsonRecord[]).map(
          (cell) => cell.rawValue,
        ),
        ['Relay', 'RX-1', 'actual product'],
      );

      const mixedDialectWhitespace = await q004Upload(
        Buffer.from(
          'Name;SKU;Description\n' +
            'Relay;RX-1;actual product\n' +
            '"\u0085","\u0085","\u0085"\n'.repeat(3),
          'utf8',
        ),
        `q004-mixed-dialect-whitespace-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(
        mixedDialectWhitespace.status,
        201,
        JSON.stringify(mixedDialectWhitespace.body),
      );
      const mixedDialectRun = data<{
        id: string;
        sourceDelimiter: string;
      }>(mixedDialectWhitespace);
      assert.equal(mixedDialectRun.sourceDelimiter, ';');
      const mixedDialectRunRecord = await db.catalogImportRun.findUnique({
        where: { id: mixedDialectRun.id },
      });
      assert.deepEqual(mixedDialectRunRecord?.sourceParseIssues, [
        {
          code: 'MALFORMED_CSV',
          message: 'CSV logical record 3 could not be parsed.',
        },
      ]);

      const description =
        `${Array.from({ length: 10 }, () => 'comma').join(', ')}; semicolon; ` +
        'escaped "quote"\r\ncontinued';
      const csv = Buffer.from(
        `\uFEFFName;Manufacturer;SKU;Description\r\nQuoted;Vendor;CSV-1;"${description.replaceAll('"', '""')}"\r\n`,
        'utf8',
      );
      const uploaded = await q004Upload(
        csv,
        `q004-quoted-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      const run = data<{
        id: string;
        version: number;
        sourceDelimiter: string;
      }>(uploaded);
      assert.equal(run.sourceDelimiter, ';');
      await q004SetMapping(
        run.id,
        run.version,
        [
          { columnIndex: 0, target: 'displayName' },
          { columnIndex: 1, target: 'manufacturerName' },
          { columnIndex: 2, target: 'originalPartNumber' },
        ],
        { categoryId, brandId },
      );
      const revisionAuditEventsBeforePreview = await db.auditEvent.count({
        where: {
          action: 'catalog.product.revision.created',
          outcome: 'SUCCESS',
        },
      });
      const preview = await admin.agent.write(
        'POST',
        `/v1/staff/catalog/imports/${run.id}/preview`,
        {},
      );
      assert.equal(preview.status, 200, JSON.stringify(preview.body));
      assert.equal(
        await db.auditEvent.count({
          where: {
            action: 'catalog.product.revision.created',
            outcome: 'SUCCESS',
          },
        }),
        revisionAuditEventsBeforePreview,
      );
      const previewRows = await db.catalogImportRow.findMany({
        where: { importRunId: run.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      assert.equal(previewRows.length, 2);
      assert.equal(previewRows[1]?.candidateState, 'EXACT_MATCH');
      assert.equal(previewRows[1]?.matchedProductId, targetId);
      assert.equal(
        (previewRows[1]?.normalizedCandidate as JsonRecord).originalPartNumber,
        'CSV-1',
      );
      const sourceCells = previewRows[1]?.sourceCells as JsonRecord[];
      assert.deepEqual(
        sourceCells.map((cell) => cell.rawValue),
        ['Quoted', 'Vendor', 'CSV-1', description],
      );

      const explicit = await q004Upload(
        Buffer.from('Name;SKU,Price\nRelay;RX-2,100\n', 'utf8'),
        `q004-explicit-${randomUUID()}.csv`,
        'text/csv',
        { csvDelimiter: ';' },
      );
      assert.equal(explicit.status, 201, JSON.stringify(explicit.body));
      const explicitRun = data<{ id: string; sourceDelimiter: string }>(
        explicit,
      );
      assert.equal(explicitRun.sourceDelimiter, ';');
      const explicitSourceRows = await db.catalogImportRow.findMany({
        where: { importRunId: explicitRun.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      assert.deepEqual(
        (explicitSourceRows[1]?.sourceCells as JsonRecord[]).map(
          (cell) => cell.rawValue,
        ),
        ['Relay', 'RX-2,100'],
      );
      assert.equal(
        await db.catalogProductRevision.count(),
        revisionsBeforePreview,
      );
      assert.equal(
        await db.catalogImportDecision.count(),
        decisionsBeforePreview,
      );
    },
    120_000,
  );

  it.skipIf(!runtimeEnabled)(
    'Q0-04 maps typed XLSX booleans and preserves or rejects SKU identity safely',
    async () => {
      const booleanDefinition = await db.attributeDefinition.create({
        data: {
          id: randomUUID(),
          categoryId,
          code: `q004_enabled_${randomUUID().slice(0, 8)}`,
          label: 'Q0-04 enabled fixture',
          valueType: 'BOOLEAN',
          state: 'ACTIVE',
        },
      });
      const existingProducts = new Map<string, string>();
      for (const partNumber of ['00123', '00456', '1000', '2000']) {
        const created = await admin.agent.write(
          'POST',
          '/v1/staff/catalog/products',
          {
            slug: `q004-${randomUUID().replaceAll('-', '')}`,
            brandId,
            manufacturerName: 'Vendor',
            originalPartNumber: partNumber,
            categoryId,
            displayName: `Existing ${partNumber}`,
            attributes: [],
          },
        );
        assert.equal(created.status, 201, JSON.stringify(created.body));
        existingProducts.set(partNumber, data<{ id: string }>(created).id);
      }
      const revisionsBeforePreview = await db.catalogProductRevision.count();
      const decisionsBeforePreview = await db.catalogImportDecision.count();
      const uploaded = await q004Upload(
        q004SkuBooleanXlsx(),
        `q004-sku-boolean-${randomUUID()}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      const run = data<{ id: string; version: number }>(uploaded);
      await q004SetMapping(
        run.id,
        run.version,
        [
          { columnIndex: 0, target: 'displayName' },
          { columnIndex: 1, target: 'manufacturerName' },
          { columnIndex: 2, target: 'originalPartNumber' },
          {
            columnIndex: 3,
            target: 'attribute',
            attributeDefinitionId: booleanDefinition.id,
            categoryId,
          },
        ],
        { categoryId, brandId },
      );
      const revisionAuditEventsBeforePreview = await db.auditEvent.count({
        where: {
          action: 'catalog.product.revision.created',
          outcome: 'SUCCESS',
        },
      });
      const preview = await admin.agent.write(
        'POST',
        `/v1/staff/catalog/imports/${run.id}/preview`,
        {},
      );
      assert.equal(preview.status, 200, JSON.stringify(preview.body));
      assert.equal(
        await db.auditEvent.count({
          where: {
            action: 'catalog.product.revision.created',
            outcome: 'SUCCESS',
          },
        }),
        revisionAuditEventsBeforePreview,
      );
      const rows = await db.catalogImportRow.findMany({
        where: { importRunId: run.id },
        orderBy: { sourceRowNumber: 'asc' },
      });
      const bySourceRow = new Map(
        rows.map((row) => [row.sourceRowNumber, row]),
      );
      const candidate = (sourceRow: number) =>
        bySourceRow.get(sourceRow)?.normalizedCandidate as JsonRecord;
      const sourceCell = (sourceRow: number, column: number) =>
        (bySourceRow.get(sourceRow)?.sourceCells as JsonRecord[])[column] ?? {};
      const booleanValue = (sourceRow: number) => {
        const attributes = candidate(sourceRow).attributes as JsonRecord[];
        return attributes?.find(
          (attribute) =>
            attribute.attributeDefinitionId === booleanDefinition.id,
        )?.valueBoolean;
      };

      assert.deepEqual(sourceCell(2, 3), {
        columnIndex: 3,
        cellType: 'BOOLEAN',
        rawValue: '1',
        numberFormat: 'General',
      });
      assert.deepEqual(sourceCell(3, 3), {
        columnIndex: 3,
        cellType: 'BOOLEAN',
        rawValue: '0',
        numberFormat: 'General',
      });
      assert.equal(candidate(2).originalPartNumber, '00123');
      assert.equal(bySourceRow.get(2)?.candidateState, 'EXACT_MATCH');
      assert.equal(
        bySourceRow.get(2)?.matchedProductId,
        existingProducts.get('00123'),
      );
      assert.equal(booleanValue(2), true);
      assert.equal(candidate(3).originalPartNumber, '1e3');
      assert.equal(bySourceRow.get(3)?.candidateState, 'NEW');
      assert.equal(booleanValue(3), false);
      assert.equal(candidate(4).originalPartNumber, '0x10');
      assert.equal(booleanValue(4), true);
      assert.equal(candidate(5).originalPartNumber, 'A-42');
      assert.equal(booleanValue(5), false);
      assert.equal(candidate(6).originalPartNumber, '00456');
      assert.equal(bySourceRow.get(6)?.candidateState, 'EXACT_MATCH');
      assert.equal(
        bySourceRow.get(6)?.matchedProductId,
        existingProducts.get('00456'),
      );
      assert.equal(booleanValue(6), true);
      for (const sourceRow of [7, 8, 9]) {
        assert.equal(bySourceRow.get(sourceRow)?.candidateState, 'INVALID');
        assert(
          (bySourceRow.get(sourceRow)?.validationIssues as JsonRecord[]).some(
            (issue) => issue.code === 'NUMERIC_IDENTITY_REJECTED',
          ),
        );
      }
      for (const sourceRow of [10, 11]) {
        assert.equal(bySourceRow.get(sourceRow)?.candidateState, 'INVALID');
        assert(
          (bySourceRow.get(sourceRow)?.validationIssues as JsonRecord[]).some(
            (issue) =>
              issue.field === `attribute:${booleanDefinition.id}` &&
              issue.code === 'INVALID_BOOLEAN',
          ),
        );
      }
      for (const sourceRow of [12, 13]) {
        assert.equal(bySourceRow.get(sourceRow)?.candidateState, 'INVALID');
        assert(
          (bySourceRow.get(sourceRow)?.validationIssues as JsonRecord[]).some(
            (issue) =>
              issue.field === `attribute:${booleanDefinition.id}` &&
              issue.code === 'INVALID_BOOLEAN',
          ),
        );
      }
      assert.deepEqual(sourceCell(12, 3), {
        columnIndex: 3,
        cellType: 'NUMBER',
        rawValue: '1',
        numberFormat: '00000',
      });
      assert.equal(candidate(14).originalPartNumber, '2000');
      assert.equal(bySourceRow.get(14)?.candidateState, 'EXACT_MATCH');
      assert.equal(
        bySourceRow.get(14)?.matchedProductId,
        existingProducts.get('2000'),
      );
      assert(
        (bySourceRow.get(6)?.warnings as JsonRecord[]).some(
          (warning) => warning.code === 'LEADING_ZEROES_RESTORED',
        ),
      );
      assert(
        !(bySourceRow.get(14)?.warnings as JsonRecord[]).some(
          (warning) => warning.code === 'LEADING_ZEROES_RESTORED',
        ),
      );
      assert.equal(candidate(15).originalPartNumber, '1000');
      assert.equal(bySourceRow.get(15)?.candidateState, 'EXACT_MATCH');
      assert.equal(
        await db.catalogProductRevision.count(),
        revisionsBeforePreview,
      );
      assert.equal(
        await db.catalogImportDecision.count(),
        decisionsBeforePreview,
      );
    },
    120_000,
  );
  it.skipIf(!runtimeEnabled)(
    'M2-ADMIN-01: preserves both XLSX sheets and the original version after a competing mapping',
    async () => {
      const row = (n: number) =>
        `<row r="${n}">${q004CellXml('A' + n, q004Text(n === 1 ? 'Name' : 'Item ' + n))}</row>`;
      const name = `pages-${randomUUID()}.xlsx`;
      const uploaded = await q004Upload(
        workbookWithSheets([
          Array.from({ length: 100 }, (_, i) => row(i + 1)).join(''),
          row(1) + row(2),
        ]),
        name,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      assert.equal(uploaded.status, 201);
      const run = data<{ id: string; version: number }>(uploaded);
      const path = '/v1/staff/catalog/imports/' + run.id + '/mapping';
      const tab = await openEditor();
      try {
        await tab.getByRole('button', { name: new RegExp(name) }).click();
        const columns = tab.getByLabel('Назначение колонки 1', { exact: true });
        await columns.first().selectOption('displayName');
        const save = tab.getByRole('button', { name: 'Сохранить mapping' });
        assert(await save.isDisabled());
        await tab.getByText('Загрузить следующие строки').click();
        await columns.nth(1).selectOption('displayName');
        const competing = await admin.agent.write('PUT', path, {
          expectedVersion: run.version,
          mappingSchemaVersion: 1,
          sheetMappings: [0, 1].map((sheetIndex) => ({
            sheetIndex,
            headerRowNumber: 1,
            fixedCategoryId: categoryId,
            columnMappings: [{ columnIndex: 0, target: 'displayName' }],
            referenceMappings: [],
          })),
        });
        assert.equal(competing.status, 200, JSON.stringify(competing.body));
        await tab
          .getByRole('button', { name: 'Перечитать', exact: true })
          .click();
        await tab.getByText(/Конфликт версий/).waitFor();
        const response = tab.waitForResponse(
          (r) => r.url().endsWith(path) && r.request().method() === 'PUT',
        );
        await save.click();
        const conflict = await response;
        assert.equal(conflict.status(), 409);
        const sent = conflict.request().postDataJSON() as {
          expectedVersion: number;
          sheetMappings: { sheetIndex: number; headerRowNumber: number }[];
        };
        assert.equal(sent.expectedVersion, run.version);
        assert.deepEqual(
          sent.sheetMappings.map((s) => [s.sheetIndex, s.headerRowNumber]),
          [
            [0, 1],
            [1, 1],
          ],
        );
        await tab.getByText(/HTTP 409/).waitFor();
        assert.equal(await columns.first().inputValue(), 'displayName');
        assert.equal(await columns.nth(1).inputValue(), 'displayName');
        const stored = await db.catalogImportRun.findUniqueOrThrow({
          where: { id: run.id },
        });
        assert.equal(
          stored.version,
          data<{ version: number }>(competing).version,
        );
        assert.equal(stored.mappingVersion, 1);
      } finally {
        await tab.context().close();
      }
    },
  );

  it.skipIf(!runtimeEnabled)(
    'M2-EDITOR-01: correct, publish, revise, copy and archive through the staff UI',
    async () => {
      const tab = await openEditor();
      try {
        await tab
          .getByRole('link', { name: 'Справочники', exact: true })
          .click();
        const click = (name: string) =>
          tab.getByRole('button', { name, exact: true }).click();
        const field = (name: string) =>
          tab.locator('form [name="' + name + '"]');
        const slug = 'relay-' + randomUUID().slice(0, 8);
        async function reference(
          kind: string,
          label: string,
          code: string,
          setup?: () => Promise<void>,
        ) {
          await click('Новая запись');
          await tab.getByLabel('Название', { exact: true }).fill(label);
          await tab.getByLabel(/^(URL-идентификатор|Код$)/).fill(code);
          await setup?.();
          const response = tab.waitForResponse(
            (r) =>
              r.request().method() === 'POST' &&
              r.url().endsWith('/staff/catalog/' + kind),
          );
          await click('Создать');
          const result = await response;
          assert.equal(result.status(), 201, kind);
          await tab.getByText('Запись сохранена.').waitFor();
          await tab
            .getByRole('button', { name: 'Архивировать', exact: true })
            .waitFor();
          return ((await result.json()) as { data: { id: string } }).data.id;
        }
        await click('Бренды');
        const brand = await reference('brands', 'M2 Электро', slug + '-brand');
        await click('Категории');
        const parent = await reference(
          'categories',
          'Автоматика M2',
          slug + '-parent',
        );
        const category = await reference(
          'categories',
          'Реле M2',
          slug + '-category',
          async () => {
            await tab.getByLabel('Родительская категория').selectOption(parent);
          },
        );
        await click('Характеристики');
        await tab
          .getByRole('combobox', { name: 'Категория' })
          .selectOption(category);
        const voltage = await reference(
          'attributes',
          'Питание',
          'supply_voltage',
          async () => {
            await tab
              .getByRole('combobox', { name: 'Тип значения' })
              .selectOption('INTEGER');
            await tab.getByLabel('Код единицы').fill('v');
            await tab.getByLabel('Обозначение единицы').fill('В');
          },
        );
        await tab.getByRole('link', { name: 'Товары', exact: true }).click();
        const publicProduct = () =>
          admin.agent.request('GET', '/v1/public/catalog/products/' + slug);
        await click('Новый товар');
        await field('slug').fill(slug);
        await field('categoryId').selectOption(category);
        await field('brandId').selectOption(brand);
        const volts = tab.getByLabel('Питание, В');
        await volts.fill('24');
        await field('displayName').fill('Реле M2');
        await field('manufacturerName').fill('M2');
        await field('originalPartNumber').fill(slug);
        await field('modification').fill('24 В');
        await field('summary').fill('Первая версия');
        await click('Создать черновик');
        await click('Отправить на проверку');
        await tab.getByLabel('Причина возврата').fill('Уточнить описание');
        await click('Вернуть на исправление');
        await tab.getByText(/Замечание проверяющего/).waitFor();
        assert(await field('originalPartNumber').isDisabled());
        await field('description').fill('Реле контроля напряжения');
        await click('Сохранить изменения');
        await click('Отправить на проверку');
        await click('Опубликовать редакцию 2');
        await tab.getByText('Редактировать опубликованный товар').click();
        await field('summary').fill('Новая версия');
        await click('Сохранить изменения');
        await click('Отправить на проверку');
        await tab
          .getByRole('button', { name: 'Опубликовать редакцию 3' })
          .waitFor();
        assert.equal(
          data<{ summary: string }>(await publicProduct()).summary,
          'Первая версия',
        );
        await click('Опубликовать редакцию 3');
        await tab.getByText('Редактировать опубликованный товар').waitFor();
        assert.equal(
          data<{ summary: string }>(await publicProduct()).summary,
          'Новая версия',
        );
        await click('Создать на основе');
        for (const key of ['slug', 'originalPartNumber', 'modification'])
          assert.equal(await field(key).inputValue(), '');
        await field('slug').fill(slug + '-48');
        await field('originalPartNumber').fill(slug + '-48');
        await field('modification').fill('48 В');
        assert.equal(await volts.inputValue(), '24');
        await volts.fill('48');
        await click('Создать черновик');
        await tab
          .getByRole('button', { name: 'Отправить на проверку' })
          .waitFor();
        const copy = await db.catalogProduct.findUniqueOrThrow({
          where: { slug: slug + '-48' },
        });
        assert.equal(copy.publishedRevisionId, null);
        assert(copy.currentDraftRevisionId);
        const draft = await db.catalogProductRevision.findUniqueOrThrow({
          where: { id: copy.currentDraftRevisionId },
          include: { attributeValues: true },
        });
        assert.equal(draft.brandId, brand);
        assert.equal(draft.categoryId, category);
        assert.equal(draft.attributeValues.length, 1);
        assert.equal(draft.attributeValues[0]?.attributeDefinitionId, voltage);
        assert.equal(draft.attributeValues[0]?.unitLabelSnapshot, 'В');
        assert.equal(draft.attributeValues[0]?.numericValue?.toString(), '48');
        assert.equal(draft.createdByUserId, admin.id);
        assert.equal(draft.sourceRevisionId, null);
        assert.equal(draft.modificationSnapshot, '48 В');
        await tab.getByText(slug, { exact: true }).first().click();
        await tab.getByRole('link', { name: 'Публичная карточка' }).waitFor();
        tab.once('dialog', (dialog) => void dialog.accept());
        await click('Архивировать');
        await tab.getByText('Товар архивирован.').waitFor();
        assert.equal((await publicProduct()).status, 404);
      } finally {
        await tab.context().close();
      }
    },
  );
  it.skipIf(!runtimeEnabled)(
    'M2-ADMIN-01: an invalid CSV or XLSX row retains its decision history without creating a product',
    async () => {
      const tab = await openEditor();
      const reader = await makeReadOnlyActor();
      const revisionCount = await db.catalogProductRevision.count();
      try {
        for (const ext of ['csv', 'xlsx']) {
          const name = 'issues-' + randomUUID() + '.' + ext;
          const uploaded =
            ext === 'csv'
              ? await q004Upload(
                  Buffer.from('Name;SKU\n;PART-1\n'),
                  name,
                  'text/csv',
                  { csvEncoding: 'UTF-8', csvDelimiter: ';' },
                )
              : await q004Upload(
                  workbookWithSheets([
                    '<row r="1">' +
                      q004CellXml('A1', q004Text('Name')) +
                      q004CellXml('B1', q004Text('SKU')) +
                      '</row>' +
                      '<row r="2">' +
                      q004CellXml('B2', q004Text('PART-1')) +
                      '</row>',
                  ]),
                  name,
                  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                );
          assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
          const run = data<{ id: string; version: number }>(uploaded);
          await q004SetMapping(
            run.id,
            run.version,
            [
              { columnIndex: 0, target: 'displayName' },
              { columnIndex: 1, target: 'originalPartNumber' },
            ],
            { categoryId, brandId },
          );
          const path = '/v1/staff/catalog/imports/' + run.id;
          const preview = await admin.agent.write(
            'POST',
            path + '/preview',
            {},
          );
          assert.equal(preview.status, 200, JSON.stringify(preview.body));
          await tab.reload();
          await tab.getByRole('button', { name: new RegExp(name) }).click();
          const invalid = tab
            .getByTestId('import-row')
            .filter({ hasText: 'REQUIRED' });
          await invalid.getByText('INVALID', { exact: true }).waitFor();
          assert.equal(await invalid.getByText('Создать DRAFT').count(), 0);
          const decision = tab.waitForResponse(
            (r) =>
              r.request().method() === 'POST' && r.url().endsWith('/decision'),
          );
          await invalid.getByRole('button', { name: 'Отложить' }).click();
          assert.equal((await decision).status(), 200, ext + ' HOLD');
          const held = tab
            .getByTestId('import-row')
            .filter({ hasText: 'HELD' });
          await held.getByText('История решений').click();
          await held.getByText(/HOLD → HELD/).waitFor();
          const rejection = tab.waitForResponse(
            (r) =>
              r.request().method() === 'POST' && r.url().endsWith('/decision'),
          );
          await held.getByRole('button', { name: 'Отклонить строку' }).click();
          assert.equal((await rejection).status(), 200, ext + ' REJECT');
          const rejected = tab
            .getByTestId('import-row')
            .filter({ hasText: 'REJECTED' });
          await rejected.getByText('История решений').click();
          await rejected.getByText(/REJECT → REJECTED/).waitFor();
          await rejected.getByText(/HOLD → HELD/).waitFor();
          const row = await db.catalogImportRow.findFirstOrThrow({
            where: { importRunId: run.id, sourceRowNumber: 2 },
          });
          const decisions = await db.catalogImportDecision.findMany({
            where: { rowId: row.id },
            orderBy: { expectedRowVersion: 'asc' },
          });
          assert.deepEqual(
            decisions.map((d) => d.outcome),
            ['HELD', 'REJECTED'],
          );
          for (const d of decisions) {
            assert.equal(d.targetProductId, null);
            assert.equal(d.resultRevisionId, null);
            const event = await db.auditEvent.findUniqueOrThrow({
              where: { id: d.auditEventId },
            });
            assert.equal(event.actorUserId, admin.id);
            assert.equal(event.entityId, row.id);
            assert.equal(event.outcome, 'SUCCESS');
            assert.equal(event.reasonCode, d.outcome);
            const changes = record(event.changes);
            assert.equal(changes.action, d.action);
            assert.equal(changes.targetProductId, undefined);
            assert.equal(changes.resultRevisionId, undefined);
          }
          const history = path + '/rows/' + row.id + '/history';
          assert.equal((await apiAgent().request('GET', history)).status, 401);
          assert.equal(
            (await reader.agent.request('GET', history)).status,
            404,
          );
          assert.equal(
            (await reader.agent.write('POST', path + '/preview', {})).status,
            403,
          );
          assert.equal(await db.catalogProductRevision.count(), revisionCount);
        }
      } finally {
        await tab.context().close();
      }
    },
  );
  it.skipIf(!runtimeEnabled)(
    'M2-POLISH-TAB actual browser submits literal U+0009 and retains exact original',
    async () => {
      const tab = await openEditor();
      const contents = Buffer.from(
        'Name\tSKU,Note\nRelay\tRX-17,inside\n',
        'utf8',
      );
      const name = `manual-tab-${randomUUID()}.csv`;
      try {
        await tab.getByTestId('import-file').setInputFiles({
          name,
          mimeType: 'text/csv',
          buffer: contents,
        });
        const delimiter = tab.getByLabel('Разделитель');
        const before = await db.catalogImportRun.count();
        const filesBefore = await db.fileObject.count();
        const ambiguous = tab.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().endsWith('/v1/staff/catalog/imports'),
        );
        await tab.getByRole('button', { name: 'Загрузить приватно' }).click();
        const refused = await ambiguous;
        assert.equal(refused.status(), 400, await refused.text());
        assert.equal(
          ((await refused.json()) as { code: string }).code,
          'ENCODING_REQUIRED',
        );
        await tab
          .getByRole('alert')
          .filter({ hasText: 'ENCODING_REQUIRED' })
          .waitFor();
        assert.equal(await db.catalogImportRun.count(), before);
        assert.equal(await db.fileObject.count(), filesBefore);
        const firstKey = refused.request().headers()['idempotency-key'];
        assert.match(firstKey ?? '', /^[a-f0-9-]{36}$/i);
        await delimiter.selectOption({ label: 'Табуляция' });
        assert.deepEqual([...Buffer.from(await delimiter.inputValue())], [9]);
        const response = tab.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().endsWith('/v1/staff/catalog/imports'),
        );
        await tab.getByRole('button', { name: 'Загрузить приватно' }).click();
        const uploaded = await response;
        assert.equal(uploaded.status(), 201, await uploaded.text());
        const retryKey = uploaded.request().headers()['idempotency-key'];
        assert.match(retryKey ?? '', /^[a-f0-9-]{36}$/i);
        assert.notEqual(retryKey, firstKey);
        const id = ((await uploaded.json()) as { data: { id: string } }).data
          .id;
        await tab
          .getByText(
            'Источник сохранён приватно; его статус безопасности остался UNCHECKED.',
          )
          .waitFor();
        const stored = await db.catalogImportRun.findUniqueOrThrow({
          where: { id },
          include: { sourceFileObject: true, sourceFileVersion: true },
        });
        assert.equal(stored.sourceDelimiter, '\t');
        assert.equal(stored.sourceFileVersion.safetyState, 'UNCHECKED');
        assert.equal(await db.catalogImportRun.count(), before + 1);
        assert.equal(stored.sourceFileObject.visibility, 'PRIVATE');
        assert.equal(stored.sourceFileObject.ownerStaffUserId, admin.id);
        assert.equal(
          stored.sourceFileVersion.sizeBytes,
          BigInt(contents.length),
        );
        assert.deepEqual(
          Buffer.from(stored.sourceFileVersion.sha256),
          createHash('sha256').update(contents).digest(),
        );
        assert.deepEqual(
          await readFile(
            join(
              resolve(process.env.FILE_STORAGE_ROOT!),
              stored.sourceFileVersion.storageKey,
            ),
          ),
          contents,
        );
        const rows = await db.catalogImportRow.findMany({
          where: { importRunId: id },
          orderBy: { sourceRowNumber: 'asc' },
        });
        assert.deepEqual(
          rows.map((row) => [
            row.sourceRowNumber,
            (row.sourceCells as JsonRecord[]).map((cell) => cell.rawValue),
          ]),
          [
            [1, ['Name', 'SKU,Note']],
            [2, ['Relay', 'RX-17,inside']],
          ],
        );
        assert.equal(
          await db.catalogImportDecision.count({
            where: { row: { importRunId: id } },
          }),
          0,
        );
      } finally {
        await tab.context().close();
      }
    },
    60_000,
  );

  it.skipIf(!runtimeEnabled)(
    'M2-POLISH-SHEETS service sheet stays source-only, preserves XML original and row lineage, and cannot be decided',
    async () => {
      const content = workbookWithSheets([
        '<row r="1">' +
          q004CellXml('A1', q004Text('Name')) +
          q004CellXml('B1', q004Text('Vendor')) +
          q004CellXml('C1', q004Text('SKU')) +
          '</row>' +
          '<row r="2">' +
          q004CellXml('A2', q004Text('Synthetic relay')) +
          q004CellXml('B2', q004Text('Synthetic M2')) +
          q004CellXml('C2', q004Text(randomUUID())) +
          '</row>',
        '<row r="1">' +
          q004CellXml('A1', q004Text('Service notes')) +
          '</row>' +
          '<row r="3">' +
          q004CellXml('A3', q004Text('Not catalog material')) +
          '</row>',
      ]);
      const name = `service-sheet-${randomUUID()}.xlsx`;
      const uploaded = await q004Upload(
        content,
        name,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      const id = data<{ id: string }>(uploaded).id;
      const path = '/v1/staff/catalog/imports/' + id;
      const readRows = () =>
        db.catalogImportRow.findMany({
          where: { importRunId: id },
          orderBy: [{ sheetIndex: 'asc' }, { sourceRowNumber: 'asc' }],
        });
      const lineage = (rows: Awaited<ReturnType<typeof readRows>>) =>
        rows.map(
          ({ id, sheetIndex, sheetName, sourceRowNumber, sourceCells }) => ({
            id,
            sheetIndex,
            sheetName,
            sourceRowNumber,
            sourceCells,
          }),
        );
      const originalRows = await readRows();
      const productsBefore = await db.catalogProduct.count();
      const tab = await openEditor();
      try {
        await tab.getByRole('button', { name: new RegExp(name) }).click();
        const first = tab.getByLabel('Назначение листа 1');
        const second = tab.getByLabel('Назначение листа 2');
        const save = tab.getByRole('button', { name: 'Сохранить mapping' });
        // Excluded local fields, including invalid JSON, are never posted.
        await tab.getByLabel('Reference mappings sheet 2').fill('not JSON');
        await second.selectOption('source-only');
        await first.selectOption('source-only');
        await tab
          .getByText('Включите хотя бы один лист для импорта.')
          .waitFor();
        assert(await save.isDisabled());
        await first.selectOption('include');
        await tab
          .getByLabel('Фиксированная категория')
          .selectOption(categoryId);
        await tab.getByLabel('Фиксированный бренд').selectOption(brandId);
        await tab
          .getByLabel('Назначение колонки 1')
          .selectOption('displayName');
        await tab
          .getByLabel('Назначение колонки 2')
          .selectOption('manufacturerName');
        await tab
          .getByLabel('Назначение колонки 3')
          .selectOption('originalPartNumber');
        const response = tab.waitForResponse(
          (r) =>
            r.request().method() === 'PUT' &&
            r.url().endsWith(path + '/mapping'),
        );
        await save.click();
        const mapped = await response;
        assert.equal(mapped.status(), 200, await mapped.text());
        const posted = mapped.request().postDataJSON() as {
          sheetMappings: { sheetIndex: number }[];
        };
        assert.deepEqual(
          posted.sheetMappings.map((sheet) => sheet.sheetIndex),
          [0],
        );
        await tab.getByText('Mapping сохранён с контролем версии.').waitFor();
        const readRun = () =>
          db.catalogImportRun.findUniqueOrThrow({
            where: { id },
            include: { sourceFileObject: true, sourceFileVersion: true },
          });
        const stored = await readRun();
        assert.deepEqual(
          (
            stored.mapping as { sheetMappings: { sheetIndex: number }[] }
          ).sheetMappings.map((sheet) => sheet.sheetIndex),
          [0],
        );
        assert.equal(stored.sourceFileObject.visibility, 'PRIVATE');
        assert.deepEqual(
          Buffer.from(stored.sourceFileVersion.sha256),
          createHash('sha256').update(content).digest(),
        );
        assert.deepEqual(
          await readFile(
            join(
              resolve(process.env.FILE_STORAGE_ROOT!),
              stored.sourceFileVersion.storageKey,
            ),
          ),
          content,
        );
        assert.deepEqual(lineage(await readRows()), lineage(originalRows));
        const preview = tab.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().endsWith(path + '/preview'),
        );
        await tab.getByRole('button', { name: 'Проверить строки' }).click();
        const previewed = await preview;
        assert.equal(previewed.status(), 200, await previewed.text());
        const rows = await readRows();
        assert.deepEqual(
          rows.map((row) => row.candidateState),
          ['HEADER', 'NEW', 'IGNORED', 'IGNORED'],
        );
        assert.deepEqual(lineage(rows), lineage(originalRows));
        const ignored = tab
          .getByTestId('import-row')
          .filter({ hasText: 'IGNORED' });
        await ignored.first().waitFor();
        assert.equal(await ignored.count(), 2);
        assert.equal(
          await ignored
            .getByRole('button', { name: /Создать|Отложить|Отклонить/ })
            .count(),
          0,
        );
        const service = rows.find((row) => row.sheetIndex === 1)!;
        const denied = await admin.agent.write(
          'POST',
          path + '/rows/' + service.id + '/decision',
          {
            expectedRowVersion: service.version,
            action: 'HOLD',
            reasonCode: 'OTHER',
          },
          { 'Idempotency-Key': randomUUID() },
        );
        assert.equal(denied.status, 409, JSON.stringify(denied.body));
        assert.equal(
          await db.catalogImportDecision.count({
            where: { row: { importRunId: id } },
          }),
          0,
        );
        assert.equal(await db.catalogProduct.count(), productsBefore);
        await tab.reload();
        await tab.getByRole('button', { name: new RegExp(name) }).click();
        await second.waitFor();
        assert.equal(await second.inputValue(), 'source-only');
        assert.equal(
          await tab.getByLabel('Reference mappings sheet 2').count(),
          0,
        );
        assert.deepEqual(lineage(await readRows()), lineage(originalRows));
      } finally {
        await tab.context().close();
      }
    },
    90_000,
  );

  it.skipIf(!runtimeEnabled)(
    'M2-POLISH-SCOPE real committed mapping response cannot revive an old private workspace after actor switch',
    async () => {
      const name = `scope-mapping-${randomUUID()}.csv`;
      const uploaded = await q004Upload(
        Buffer.from('Name,SKU\nScope,SCOPE\n'),
        name,
        'text/csv',
      );
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      const id = data<{ id: string }>(uploaded).id;
      const path = '/v1/staff/catalog/imports/' + id;
      const tab = await openEditor();
      const reader = await makeReadOnlyActor();
      const readerContext = await browser!.newContext({
        ignoreHTTPSErrors: true,
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markCommitted!: (status: number) => void;
      const committed = new Promise<number>((resolve) => {
        markCommitted = resolve;
      });
      const laterReads: string[] = [];
      const capture = (request: import('playwright').Request) => {
        if (
          request.method() === 'GET' &&
          new URL(request.url()).pathname.includes(path)
        )
          laterReads.push(request.url());
      };
      try {
        await tab.getByRole('button', { name: new RegExp(name) }).click();
        await tab
          .getByLabel('Фиксированная категория')
          .selectOption(categoryId);
        await tab.getByLabel('Фиксированный бренд').selectOption(brandId);
        await tab
          .getByLabel('Назначение колонки 1')
          .selectOption('displayName');
        await tab
          .getByLabel('Назначение колонки 2')
          .selectOption('originalPartNumber');
        const hold = async (route: import('playwright').Route) => {
          const actual = await route.fetch();
          markCommitted(actual.status());
          await gate;
          await route.fulfill({ response: actual });
        };
        await tab.route('**' + path + '/mapping', hold);
        await tab.getByRole('button', { name: 'Сохранить mapping' }).click();
        assert.equal(await committed, 200);
        assert.equal(
          (await ownerDb.catalogImportRun.findUniqueOrThrow({ where: { id } }))
            .mappingVersion,
          1,
        );
        assert(
          await tab
            .getByRole('button', { name: 'Обновить', exact: true })
            .isDisabled(),
        );
        assert(
          await tab
            .getByRole('button', { name: 'Перечитать', exact: true })
            .isDisabled(),
        );
        assert(
          await tab
            .getByRole('button', { name: 'Сохранить mapping' })
            .isDisabled(),
        );
        const readerTab = await readerContext.newPage();
        await readerTab.goto(webOrigin + '/staff/catalog/imports');
        await readerTab.getByLabel('Email').fill(reader.email);
        await readerTab.getByLabel('Пароль').fill(reader.password);
        await readerTab.getByRole('button', { name: 'Войти' }).click();
        await readerTab
          .getByRole('heading', { name: 'Ручной импорт' })
          .waitFor();
        await tab.context().clearCookies();
        await tab
          .context()
          .addCookies((await readerContext.storageState()).cookies);
        tab.on('request', capture);
        release();
        await tab
          .getByText(
            'Сессия или доступ к импорту изменились. Операция могла быть записана.',
            { exact: false },
          )
          .waitFor();
        assert.equal(await tab.getByRole('heading', { name }).count(), 0);
        assert.equal(await tab.getByTestId('import-run').count(), 0);
        assert.equal(await tab.getByTestId('import-row').count(), 0);
        await tab.reload();
        await tab.getByText('Только просмотр.', { exact: false }).waitFor();
        await tab.getByText('Пока нет импортов.').waitFor();
        assert.equal(await tab.getByRole('heading', { name }).count(), 0);
        assert.deepEqual(laterReads, []);
        assert.equal(
          (await ownerDb.catalogImportRun.findUniqueOrThrow({ where: { id } }))
            .mappingVersion,
          1,
        );
      } finally {
        release();
        tab.off('request', capture);
        await readerContext.close();
        await tab.context().close();
      }
    },
    90_000,
  );

  it.skipIf(!runtimeEnabled)(
    'M2-POLISH-REFERENCES late genuine staff references cannot populate a changed actor workspace',
    async () => {
      const tab = await openEditor();
      const reader = await makeReadOnlyActor();
      const readerContext = await browser!.newContext({
        ignoreHTTPSErrors: true,
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markResponse!: (status: number) => void;
      const heldResponse = new Promise<number>((resolve) => {
        markResponse = resolve;
      });
      try {
        await tab.getByText('Все доступные импорты загружены.').waitFor();
        await tab.route('**/v1/staff/catalog/categories?*', async (route) => {
          const response = await route.fetch();
          markResponse(response.status());
          await gate;
          await route.fulfill({ response });
        });
        await tab.reload();
        assert.equal(await heldResponse, 200);
        // Journal read has already completed and is displayed, so only the
        // still-pending independent references read should invalidate it.
        await tab.getByText('Все доступные импорты загружены.').waitFor();
        assert((await tab.getByTestId('import-run').count()) > 0);
        const other = await readerContext.newPage();
        await other.goto(webOrigin + '/staff/catalog/imports');
        await other.getByLabel('Email').fill(reader.email);
        await other.getByLabel('Пароль').fill(reader.password);
        await other.getByRole('button', { name: 'Войти' }).click();
        await other.getByRole('heading', { name: 'Ручной импорт' }).waitFor();
        await tab.context().clearCookies();
        await tab
          .context()
          .addCookies((await readerContext.storageState()).cookies);
        release();
        await tab
          .getByText('Сессия или доступ к импорту изменились. Войдите снова.', {
            exact: false,
          })
          .waitFor();
        assert.equal(await tab.getByTestId('import-run').count(), 0);
        assert.equal(await tab.getByTestId('import-row').count(), 0);
        assert.equal(
          await tab.getByLabel('Фиксированная категория').count(),
          0,
        );
        await tab.reload();
        await tab.getByText('Только просмотр.', { exact: false }).waitFor();
        await tab.getByText('Пока нет импортов.').waitFor();
      } finally {
        release();
        await readerContext.close();
        await tab.context().close();
      }
    },
    90_000,
  );

  it.skipIf(!runtimeEnabled)(
    'M2-POLISH-HISTORY actual owner journal reaches 101+ tied runs and rejects a late page after same-actor session rotation',
    async () => {
      // Only a private disposable DB is used. Seed old journal entries via
      // owner DB with a genuine synthetic source; use real API upload/details
      // for the target record and real browser/HTTP for every page.
      const seed = await q004Upload(
        Buffer.from('Name,SKU\nSeed,SEED\n'),
        `journal-seed-${randomUUID()}.csv`,
        'text/csv',
      );
      assert.equal(seed.status, 201, JSON.stringify(seed.body));
      const base = await ownerDb.catalogImportRun.findUniqueOrThrow({
        where: { id: data<{ id: string }>(seed).id },
      });
      const tied = new Date('2020-01-01T00:00:00.000Z');
      await ownerDb.catalogImportRun.createMany({
        data: Array.from({ length: 101 }, () => ({
          id: randomUUID(),
          uploaderStaffUserId: base.uploaderStaffUserId,
          sourceFileObjectId: base.sourceFileObjectId,
          sourceFileVersionId: base.sourceFileVersionId,
          sourceFormat: base.sourceFormat,
          sourceEncoding: base.sourceEncoding,
          sourceDelimiter: base.sourceDelimiter,
          parserVersion: base.parserVersion,
          state: 'SOURCE_READY',
          uploadIdempotencyKey: randomUUID(),
          uploadRequestHash: randomBytes(32),
          createdAt: tied,
          updatedAt: tied,
        })),
      });
      const name = `journal-late-${randomUUID()}.csv`;
      const late = await q004Upload(
        Buffer.from('Name,SKU\nLate,LATE\n'),
        name,
        'text/csv',
      );
      assert.equal(late.status, 201, JSON.stringify(late.body));
      const id = data<{ id: string }>(late).id;
      const expected = await ownerDb.catalogImportRun.findMany({
        where: { uploaderStaffUserId: admin.id },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      assert(expected.length > 101);
      const tab = await openEditor();
      const requests: string[] = [];
      type JournalPage = {
        data: { id: string }[];
        meta: { nextCursor: string | null };
      };
      const isList = (response: import('playwright').Response) =>
        response.request().method() === 'GET' &&
        /\/v1\/staff\/catalog\/imports$/.test(new URL(response.url()).pathname);
      const consumePage = async (response: import('playwright').Response) => {
        assert.equal(response.status(), 200);
        const page = (await response.json()) as JournalPage;
        requests.push(...page.data.map((run) => run.id));
        await tab.waitForFunction(
          (count) =>
            document.querySelectorAll('[data-testid="import-run"]').length ===
            count,
          requests.length,
        );
        return page.meta.nextCursor;
      };
      try {
        const more = tab.getByRole('button', { name: 'Загрузить ещё импорты' });
        const target = tab.getByRole('button', { name: new RegExp(name) });
        const list = tab.getByTestId('import-run');
        await more.waitFor();
        const initial = tab.waitForResponse(isList);
        await tab.reload();
        let cursor = await consumePage(await initial);
        assert(cursor);
        await more.waitFor();
        assert.equal(await list.count(), 100);
        assert.equal(await target.count(), 0);
        // Wait for the actual outgoing continuation to be aborted, not a
        // generic Next route-announcer alert that may precede the request.
        let signalAborted!: () => void;
        const aborted = new Promise<void>((resolve) => {
          signalAborted = resolve;
        });
        const abortNext = async (route: import('playwright').Route) => {
          if (
            new URL(route.request().url()).searchParams.get('cursor') === cursor
          ) {
            await route.abort();
            signalAborted();
          } else await route.continue();
        };
        const listRoute = '**/v1/staff/catalog/imports?*';
        await tab.route(listRoute, abortNext);
        await more.click();
        await aborted;
        await tab.getByTestId('import-runs-error').waitFor();
        await tab.waitForFunction(() =>
          [...document.querySelectorAll('button')].some(
            (button) =>
              button.textContent?.trim() === 'Загрузить ещё импорты' &&
              !button.disabled,
          ),
        );
        assert.equal(await list.count(), 100);
        await tab.unroute(listRoute, abortNext);
        for (let count = 1; cursor; count++) {
          assert(
            count < Math.ceil(expected.length / 100),
            'Server repeated or overran the journal',
          );
          const expectedCursor = cursor;
          const response = tab.waitForResponse(
            (r) =>
              isList(r) &&
              new URL(r.url()).searchParams.get('cursor') === expectedCursor,
          );
          await more.click();
          cursor = await consumePage(await response);
        }
        await tab.getByText('Все доступные импорты загружены.').waitFor();
        assert.equal(await list.count(), expected.length);
        assert.deepEqual(
          requests,
          expected.map((run) => run.id),
        );
        assert.equal(new Set(requests).size, expected.length);
        const details = tab.waitForResponse(
          (r) =>
            r.request().method() === 'GET' &&
            new URL(r.url()).pathname.endsWith('/imports/' + id),
        );
        await target.click();
        assert.equal((await details).status(), 200);
        await tab.getByRole('heading', { name }).waitFor();
        // A failed explicit first-page refresh keeps the proven same-scope
        // journal and selected dirty mapping; retry then replaces the prefix.
        await tab
          .getByLabel('Назначение колонки 1')
          .selectOption('displayName');
        const refreshButton = tab.getByRole('button', {
          name: 'Обновить',
          exact: true,
        });
        let signalRefreshAbort!: () => void;
        const refreshAborted = new Promise<void>((resolve) => {
          signalRefreshAbort = resolve;
        });
        const abortFirst = async (route: import('playwright').Route) => {
          if (!new URL(route.request().url()).searchParams.has('cursor')) {
            await route.abort();
            signalRefreshAbort();
          } else await route.continue();
        };
        await tab.route(listRoute, abortFirst);
        await refreshButton.click();
        await refreshAborted;
        await tab.getByTestId('import-runs-error').waitFor();
        assert.equal(await list.count(), expected.length);
        assert.equal(
          await tab.getByLabel('Назначение колонки 1').inputValue(),
          'displayName',
        );
        await tab.unroute(listRoute, abortFirst);
        const firstAgain = tab.waitForResponse(
          (r) => isList(r) && !new URL(r.url()).searchParams.has('cursor'),
        );
        await refreshButton.click();
        assert.equal((await firstAgain).status(), 200);
        await tab.waitForFunction(
          () =>
            document.querySelectorAll('[data-testid="import-run"]').length ===
            100,
        );
        await more.waitFor();
        assert.equal(await list.count(), 100);
        assert.equal(
          await tab.getByLabel('Назначение колонки 1').inputValue(),
          'displayName',
        );
        // With a real continuation already read by the old session, rotate
        // only its authenticated session (same actor) before UI commit.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let markResponse!: (status: number) => void;
        const received = new Promise<number>((resolve) => {
          markResponse = resolve;
        });
        const held = async (route: import('playwright').Route) => {
          if (!new URL(route.request().url()).searchParams.has('cursor'))
            return route.continue();
          const response = await route.fetch();
          markResponse(response.status());
          await gate;
          await route.fulfill({ response });
        };
        const freshContext = await browser!.newContext({
          ignoreHTTPSErrors: true,
        });
        try {
          await tab.route(listRoute, held);
          await more.click();
          assert.equal(await received, 200);
          assert(
            await tab
              .getByRole('button', { name: 'Сохранить mapping' })
              .isDisabled(),
          );
          assert(
            await tab
              .getByRole('button', { name: 'Проверить строки' })
              .isDisabled(),
          );
          const fresh = await freshContext.newPage();
          await fresh.goto(webOrigin + '/staff/catalog/imports');
          await fresh.getByLabel('Email').fill(admin.email);
          await fresh.getByLabel('Пароль').fill(admin.password);
          await fresh.getByRole('button', { name: 'Войти' }).click();
          await fresh.getByRole('heading', { name: 'Ручной импорт' }).waitFor();
          const oldCookies = await tab.context().cookies();
          const rotated = (await freshContext.storageState()).cookies;
          assert(
            oldCookies.some((old) =>
              rotated.some(
                (next) => next.name === old.name && next.value !== old.value,
              ),
            ),
          );
          await tab.context().clearCookies();
          await tab.context().addCookies(rotated);
          release();
          await tab
            .getByText(
              'Сессия или доступ к импорту изменились. Войдите снова.',
              { exact: false },
            )
            .waitFor();
          assert.equal(await list.count(), 0);
          assert.equal(await target.count(), 0);
          assert.equal(await tab.getByLabel('Назначение колонки 1').count(), 0);
          assert.equal(await tab.getByRole('heading', { name }).count(), 0);
        } finally {
          release();
          await freshContext.close();
        }
      } finally {
        await tab.context().close();
      }
    },
    120_000,
  );
});
