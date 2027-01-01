import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { m23CleanDirectEnv } from '../../scripts/m23-acceptance-stand.mjs';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { IdentityCrypto } from '../../src/identity/crypto.js';

export type Obj = Record<string, unknown>;
export const catalog = '/v1/staff/catalog';
export const digest = (v: string | Buffer) =>
  createHash('sha256').update(v).digest('hex');
export const obj = (v: unknown) => {
  expect(v).toBeTypeOf('object');
  expect(v).not.toBeNull();
  return v as Obj;
};
export const str = (v: unknown) => {
  expect(v).toBeTypeOf('string');
  return v as string;
};

class Session {
  private cookies = new Map<string, string>();
  constructor(private api: string) {}
  sessionCookies() {
    return [...this.cookies.entries()];
  }
  async http(method: string, path: string, input?: unknown, csrf?: string) {
    const headers = new Headers({
      Origin: process.env.R1_009A_WEB_ORIGIN!,
      'X-Forwarded-Proto': 'https',
    });
    if (this.cookies.size)
      headers.set(
        'Cookie',
        [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '),
      );
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
      headers.set('Idempotency-Key', randomUUID());
    }
    let body: BodyInit | undefined;
    if (input instanceof FormData) body = input;
    else if (input !== undefined) {
      body = JSON.stringify(input);
      headers.set('Content-Type', 'application/json');
    }
    const r = await fetch(this.api + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(30_000),
    });
    for (const entry of r.headers.getSetCookie()) {
      const [pair] = entry.split(';');
      const i = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return { status: r.status, body: obj(await r.json()) };
  }
  async get(path: string) {
    const r = await this.http('GET', path);
    expect(r.status, path).toBe(200);
    return obj(r.body.data);
  }
  async write(method: string, path: string, input: unknown, expected: number) {
    const csrf = await this.get('/v1/staff/auth/csrf');
    const r = await this.http(method, path, input, str(csrf.token));
    expect(
      r.status,
      `${method} ${path}: ${JSON.stringify(r.body.error ?? '')}`,
    ).toBe(expected);
    return expected < 400 ? obj(r.body.data) : r.body;
  }
}

// Only bootstrap the synthetic identities/roles. Every business mutation below
// uses the real guarded Nest route; Python produces staging rows via the worker.
export async function actor(
  owner: PrismaClient,
  api: string,
  permissions: string[],
  roleName: string,
) {
  const id = randomUUID();
  const email = `m23-${id}@example.invalid`;
  const password = `TEST ${randomBytes(24).toString('hex')}!`;
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await owner.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        id: randomUUID(),
        code: `m23-${id}`,
        name: `M23 TEST ${roleName}`,
        state: 'ACTIVE',
      },
    });
    const found = await tx.permission.findMany({
      where: { code: { in: permissions } },
    });
    expect(found.map((p) => p.code).sort()).toEqual([...permissions].sort());
    await tx.rolePermission.createMany({
      data: found.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    await tx.staffUser.create({
      data: {
        id,
        email,
        emailNormalized: email,
        displayName: `M23 TEST ${roleName}`,
        passwordHash,
        state: 'ACTIVE',
        passwordChangeRequired: false,
      },
    });
    await tx.userRole.create({ data: { staffUserId: id, roleId: role.id } });
  });
  const session = new Session(api);
  await session.write('POST', '/v1/staff/auth/login', { email, password }, 200);
  return { session, id };
}

export async function importCatalogRows(opts: {
  editor: Session;
  db: PrismaClient;
  root: string;
  format: 'CSV' | 'XLSX';
  rows: string[][];
  tag: string;
  brandId: string;
  categoryId: string;
  productId: string;
}) {
  const {
    editor,
    db,
    root,
    format,
    rows,
    tag,
    brandId,
    categoryId,
    productId,
  } = opts;
  const bytes =
    format === 'CSV'
      ? Buffer.from(rows.map((row) => row.join(',')).join('\n') + '\n')
      : execFileSync(
          resolve(
            'services/ingestion/.venv',
            process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
          ),
          [resolve('apps/api/test/fixtures/m23-catalog-workbook.py')],
          {
            input: JSON.stringify(rows),
            timeout: 10_000,
            env: m23CleanDirectEnv(),
          },
        );
  const file = new FormData();
  const filename = `TEST-${tag}.${format.toLowerCase()}`;
  file.set(
    'file',
    new Blob([new Uint8Array(bytes)], {
      type:
        format === 'CSV'
          ? 'text/csv'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename,
  );
  const run = await editor.write('POST', `${catalog}/imports`, file, 201);
  const id = str(run.id);
  const path = `${catalog}/imports/${id}`;
  const original = await db.catalogImportRun.findUniqueOrThrow({
    where: { id },
    include: { sourceFileObject: true, sourceFileVersion: true },
  });
  expect(original.sourceFormat).toBe(format);
  expect(original.sourceFileObject.visibility).toBe('PRIVATE');
  const fileVersion = original.sourceFileVersion;
  expect(fileVersion.originalFilename).toBe(filename);
  expect(Buffer.from(fileVersion.sha256).toString('hex')).toBe(digest(bytes));
  const originalAtRest = () => readFile(join(root, fileVersion.storageKey));
  expect(await originalAtRest()).toEqual(bytes);
  await editor.write(
    'PUT',
    path + '/mapping',
    {
      expectedVersion: run.version,
      mappingSchemaVersion: 1,
      sheetMappings: [
        {
          sheetIndex: 0,
          headerRowNumber: 1,
          fixedCategoryId: categoryId,
          fixedBrandId: brandId,
          columnMappings: [
            'displayName',
            'manufacturerName',
            'originalPartNumber',
            'modification',
          ].map((target, columnIndex) => ({ target, columnIndex })),
          referenceMappings: [],
        },
      ],
    },
    200,
  );
  await editor.write('POST', path + '/preview', {}, 200);
  const staged = await db.catalogImportRow.findMany({
    where: { importRunId: id },
    orderBy: { sourceRowNumber: 'asc' },
  });
  expect(
    staged.map((r) => [r.sheetIndex, r.sourceRowNumber, r.candidateState]),
  ).toEqual([
    [0, 1, 'HEADER'],
    [0, 2, 'EXACT_MATCH'],
    [0, 3, 'NEW'],
    [0, 4, 'NEW'],
  ]);
  expect(staged[1]!.matchedProductId).toBe(productId);
  expect(staged[1]!.normalizedCandidate).toMatchObject({
    originalPartNumber: 'TEST-CTRL-001',
    modification: 'A',
    displayName: rows[1]![0],
  });
  expect(
    await db.catalogImportDecision.count({
      where: { rowId: { in: staged.map((r) => r.id) } },
    }),
  ).toBe(0);
  return {
    id,
    path,
    staged,
    originalAtRest,
    bytes,
    sourceHash: digest(bytes),
    storageKey: fileVersion.storageKey,
  };
}
