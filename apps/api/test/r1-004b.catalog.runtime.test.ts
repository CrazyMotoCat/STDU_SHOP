import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { Client } from 'pg';
import { seedM2ScaleCatalog } from './fixtures/m2-scale-catalog.js';
import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/app.factory.js';
import { IdentityCrypto } from '../src/identity/crypto.js';

type JsonRecord = Record<string, unknown>;
type ApiResult = {
  status: number;
  body: JsonRecord;
  headers: Headers;
};
type Product = {
  id: string;
  version: number;
  publicationState?: string;
  currentDraftRevisionId?: string | null;
  pendingRevisionId?: string | null;
  publishedRevisionId?: string | null;
  editorRevision?: JsonRecord | null;
  revisionHistory?: JsonRecord[];
};
type Category = { id: string; version: number; slug?: string };
type Brand = { id: string; version: number; slug?: string };
type Attribute = { id: string; version: number; code?: string };
type Actor = { id: string; email: string; password: string; agent: StaffAgent };

const origin = 'http://127.0.0.1:3000';
const runtimeEnabled = Boolean(
  process.env.MIGRATION_DATABASE_URL &&
  process.env.STAFF_DATABASE_URL &&
  process.env.REDIS_URL,
);
// The supplemental browser route is a separate, explicitly enabled native
// profile. Standard catalog acceptance keeps its historical no-skip cases.
const relationBrowserRequested =
  process.env.M2_RELATIONS_BROWSER_TEST === '1' ||
  process.env.M2_RELATIONS_BROWSER_ORIGIN !== undefined;
if (
  relationBrowserRequested &&
  (!runtimeEnabled ||
    process.env.M2_RELATIONS_BROWSER_TEST !== '1' ||
    process.env.M2_RELATIONS_BROWSER_ORIGIN !== 'http://127.0.0.1:3000')
)
  throw new Error(
    'M2-RELATIONS requires the explicit disposable browser profile and exact loopback origin.',
  );
const testPermissions = [
  'catalog.references.read',
  'catalog.products.read',
  'catalog.products.write',
  'catalog.products.submit',
  'catalog.products.publish',
  'catalog.products.archive',
  'catalog.categories.write',
  'catalog.brands.write',
  'catalog.attributes.write',
  'catalog.products.relations.write',
  'catalog.products.media.write',
  'catalog.products.documents.write',
  'files.metadata.read',
];
type RequestBarrier = {
  path: string;
  arrivals: number;
  wait: Promise<void>;
  resolveWait: () => void;
  resolveArrived: () => void;
  rejectArrived: (error: Error) => void;
  arrived: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
};
let requestBarrier: RequestBarrier | undefined;
// Opt-in diagnostics of anonymous reads received by the actual Nest instance.
// Never retain query values, headers, identifiers, private paths or credentials.
let scaleReadCounters: Record<string, number> | undefined;
let scaleReadKeys: Set<string> | undefined;

class RuntimeRequestGateInterceptor implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context
      .switchToHttp()
      .getRequest<{ method: string; path: string; originalUrl: string }>();
    if (scaleReadCounters && request.method === 'GET') {
      const match =
        /^\/v1\/public\/catalog\/(products|brands|categories)(?:\/(.+))?$/.exec(
          request.path,
        );
      if (match) {
        const key = match[1] + (match[2] ? '/detail' : '/list');
        scaleReadCounters[key] = (scaleReadCounters[key] ?? 0) + 1;
        // Count an exact repeat separately from a second page/parent/query.
        // Store only opaque keys in this opt-in, per-navigation observer.
        const url = new URL(request.originalUrl, 'http://127.0.0.1');
        url.searchParams.sort();
        const digest = createHash('sha256')
          .update(url.pathname + '?' + url.searchParams.toString())
          .digest('hex');
        if (scaleReadKeys?.has(digest))
          scaleReadCounters[key + '/repeat'] =
            (scaleReadCounters[key + '/repeat'] ?? 0) + 1;
        scaleReadKeys?.add(digest);
      }
    }
    const gate = requestBarrier;
    if (gate && request.method === 'PATCH' && request.path === gate.path) {
      gate.arrivals += 1;
      if (gate.arrivals === 2) {
        clearTimeout(gate.timer);
        requestBarrier = undefined;
        gate.resolveArrived();
        gate.resolveWait();
      }
      await gate.wait;
    }
    return next.handle();
  }
}

class StaffAgent {
  readonly cookies = new Map<string, string>();
  baseUrl = '';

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
    options: { csrf?: string; origin?: string | null } = {},
  ): Promise<ApiResult> {
    const headers = new Headers();
    if (options.origin !== null)
      headers.set('Origin', options.origin ?? origin);
    if (this.cookies.size)
      headers.set(
        'Cookie',
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      );
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.csrf) headers.set('X-CSRF-Token', options.csrf);
    const response = await fetch(new URL(path, this.baseUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
    const result = await this.request('GET', '/v1/staff/auth/csrf');
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const data = result.body.data as JsonRecord | undefined;
    expect(data?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return data?.token as string;
  }

  async write(method: string, path: string, body?: unknown) {
    return this.request(method, path, body, { csrf: await this.csrf() });
  }

  async login(email: string, password: string) {
    return this.request(
      'POST',
      '/v1/staff/auth/login',
      { email, password },
      { csrf: await this.csrf() },
    );
  }
}

let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
let db: PrismaClient | undefined;
let ownerPg: Client | undefined;
let apiUrl = '';
let fullActor: Actor;
let noCatalogActor: Actor;
let readOnlyActor: Actor;

function requiredUrl(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for catalog runtime tests.`);
  return value;
}

function record(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object.');
  return value as JsonRecord;
}

function data(result: ApiResult) {
  return record(result.body.data);
}

function randomSlug(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}`.toLowerCase();
}

async function makeActor(permissions: string[], label: string): Promise<Actor> {
  const actorId = randomUUID();
  const roleId = randomUUID();
  const email = `${label}-${randomUUID().slice(0, 8)}@example.invalid`;
  const password = `Catalog runtime ${randomBytes(6).toString('hex')} long!`;
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await db!.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        id: roleId,
        code: `catalog-${label}-${randomUUID().slice(0, 8)}`,
        name: `Catalog runtime ${label}`,
        state: 'ACTIVE',
      },
    });
    const registered = await tx.permission.findMany({
      where: { code: { in: permissions } },
      select: { id: true, code: true },
    });
    if (registered.length !== new Set(permissions).size)
      throw new Error(
        'A runtime fixture permission is missing from the registry.',
      );
    await tx.rolePermission.createMany({
      data: registered.map(({ id }) => ({ roleId: role.id, permissionId: id })),
    });
    await tx.staffUser.create({
      data: {
        id: actorId,
        email,
        emailNormalized: email.toLowerCase(),
        displayName: `Catalog runtime ${label}`,
        passwordHash,
        passwordChangeRequired: false,
        state: 'ACTIVE',
      },
    });
    await tx.userRole.create({
      data: { staffUserId: actorId, roleId: role.id },
    });
  });
  const agent = new StaffAgent();
  agent.baseUrl = apiUrl;
  const login = await agent.login(email, password);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id: actorId, email, password, agent };
}

async function makeCategory(
  agent: StaffAgent,
  options: { parentId?: string | null; sortOrder?: number; slug?: string } = {},
): Promise<Category> {
  const slug = options.slug ?? randomSlug('cat');
  const response = await agent.write('POST', '/v1/staff/catalog/categories', {
    slug,
    name: `Category ${slug}`,
    ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
    ...(options.sortOrder === undefined
      ? {}
      : { sortOrder: options.sortOrder }),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { ...(data(response) as unknown as Category), slug };
}

async function makeBrand(agent: StaffAgent): Promise<Brand> {
  const slug = randomSlug('brand');
  const response = await agent.write('POST', '/v1/staff/catalog/brands', {
    slug,
    name: `Brand ${slug}`,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { ...(data(response) as unknown as Brand), slug };
}

async function makeAttribute(
  agent: StaffAgent,
  categoryId: string,
  code: string,
  valueType: 'TEXT' | 'DECIMAL' | 'INTEGER' | 'BOOLEAN' | 'ENUM',
  searchable = valueType === 'TEXT' || valueType === 'ENUM',
): Promise<Attribute> {
  const unit = valueType === 'DECIMAL' || valueType === 'INTEGER';
  const response = await agent.write('POST', '/v1/staff/catalog/attributes', {
    categoryId,
    code,
    label: `Attribute ${code}`,
    valueType,
    unitCode: unit ? 'unit' : null,
    unitLabel: unit ? 'unit' : null,
    enumOptions:
      valueType === 'ENUM'
        ? [
            { code: 'known', label: 'Known' },
            { code: 'other', label: 'Other' },
          ]
        : null,
    filterable: true,
    searchable,
    comparable: true,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { ...(data(response) as unknown as Attribute), code };
}

async function makeProduct(
  agent: StaffAgent,
  categoryId: string,
  options: {
    slug?: string;
    brandId?: string | null;
    manufacturerName?: string | null;
    originalPartNumber?: string | null;
    modification?: string | null;
    attributes?: JsonRecord[];
    displayName?: string;
  } = {},
): Promise<Product> {
  const slug = options.slug ?? randomSlug('product');
  const response = await agent.write('POST', '/v1/staff/catalog/products', {
    slug,
    categoryId,
    displayName: options.displayName ?? `Product ${slug}`,
    ...(options.brandId === undefined ? {} : { brandId: options.brandId }),
    ...(options.manufacturerName === undefined
      ? {}
      : { manufacturerName: options.manufacturerName }),
    ...(options.originalPartNumber === undefined
      ? {}
      : { originalPartNumber: options.originalPartNumber }),
    ...(options.modification === undefined
      ? {}
      : { modification: options.modification }),
    ...(options.attributes === undefined
      ? {}
      : { attributes: options.attributes }),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return data(response) as unknown as Product;
}

async function getProduct(
  agent: StaffAgent,
  productId: string,
): Promise<Product> {
  const response = await agent.request(
    'GET',
    `/v1/staff/catalog/products/${productId}`,
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return data(response) as unknown as Product;
}

async function submitProduct(agent: StaffAgent, product: Product) {
  return agent.write(
    'POST',
    `/v1/staff/catalog/products/${product.id}/submit`,
    { expectedVersion: product.version },
  );
}

async function reviewPendingProduct(
  agent: StaffAgent,
  product: Product,
  decision: 'PUBLISH' | 'RETURN_FOR_CHANGES' | 'REJECT',
  reason?: string,
) {
  const current = await getProduct(agent, product.id);
  const revisionId = current.pendingRevisionId;
  if (typeof revisionId !== 'string')
    throw new Error('The product has no pending revision to review.');
  return agent.write(
    'POST',
    `/v1/staff/catalog/products/${product.id}/review`,
    {
      expectedVersion: current.version,
      revisionId,
      decision,
      ...(reason === undefined ? {} : { reason }),
    },
  );
}

async function publishProduct(agent: StaffAgent, product: Product) {
  const current = await getProduct(agent, product.id);
  const submitted = await submitProduct(agent, current);
  if (submitted.status !== 200) {
    const persisted = await db!.catalogProduct.findUnique({
      where: { id: product.id },
      select: {
        version: true,
        publicationState: true,
        currentDraftRevisionId: true,
        pendingRevisionId: true,
      },
    });
    throw new Error(
      `Submit failed for ${product.id}: apiVersion=${current.version}, persisted=${JSON.stringify(persisted)}, response=${JSON.stringify(submitted.body)}`,
    );
  }
  const review = await reviewPendingProduct(agent, product, 'PUBLISH');
  expect(review.status, JSON.stringify(review.body)).toBe(200);
  return getProduct(agent, product.id);
}

// Only for the disposable runtime DB. Exercise the same database publication
// transitions (triggers remain enabled) while avoiding hundreds of staff HTTP
// round-trips for the pagination fixture. Never use against retained data.
async function publishFixtureDrafts(ids: string[], actorId: string) {
  await ownerPg!.query('BEGIN');
  try {
    await ownerPg!.query(
      `UPDATE catalog_product_revision r
       SET state='PENDING_REVIEW',submitted_by_user_id=$2,submitted_at=transaction_timestamp()
       FROM catalog_product p WHERE p.id=ANY($1::uuid[]) AND p.current_draft_revision_id=r.id`,
      [ids, actorId],
    );
    await ownerPg!.query(
      `UPDATE catalog_product SET pending_revision_id=current_draft_revision_id,
       current_draft_revision_id=NULL,publication_state='PENDING_REVIEW',version=version+1
       WHERE id=ANY($1::uuid[])`,
      [ids],
    );
    await ownerPg!.query(
      `UPDATE catalog_product_revision r
       SET state='PUBLISHED',decided_by_user_id=$2,decided_at=transaction_timestamp(),
           decision='PUBLISH',published_at=transaction_timestamp()
       FROM catalog_product p WHERE p.id=ANY($1::uuid[]) AND p.pending_revision_id=r.id`,
      [ids, actorId],
    );
    await ownerPg!.query(
      `UPDATE catalog_product SET published_revision_id=pending_revision_id,
       pending_revision_id=NULL,publication_state='PUBLISHED',version=version+1
       WHERE id=ANY($1::uuid[])`,
      [ids],
    );
    await ownerPg!.query('COMMIT');
  } catch (error) {
    await ownerPg!.query('ROLLBACK');
    throw error;
  }
}

async function makeBulkBrandDrafts(
  categoryId: string,
  firstBrandId: string,
  lastBrandId: string,
  prefix: string,
  actorId: string,
) {
  await ownerPg!.query('BEGIN');
  try {
    const inserted = await ownerPg!.query<{ id: string }>(
      `INSERT INTO catalog_product(id,brand_id,slug,publication_state)
       SELECT gen_random_uuid(),CASE WHEN n<=100 THEN $1::uuid ELSE $2::uuid END,
         $3 || '-' || lpad(n::text,3,'0'),'DRAFT'
       FROM generate_series(1,101) n RETURNING id::text`,
      [firstBrandId, lastBrandId, prefix],
    );
    const ids = inserted.rows.map((row) => row.id);
    await ownerPg!.query(
      `INSERT INTO catalog_product_revision
         (id,product_id,revision_no,brand_id,category_id,state,display_name,
          brand_name_snapshot,brand_slug_snapshot,category_name_snapshot,
          category_slug_snapshot,created_by_user_id)
       SELECT gen_random_uuid(),p.id,1,p.brand_id,c.id,'DRAFT',p.slug,
         b.name,b.slug,c.name,c.slug,$3::uuid
       FROM catalog_product p JOIN brand b ON b.id=p.brand_id
       CROSS JOIN category c WHERE p.id=ANY($1::uuid[]) AND c.id=$2::uuid`,
      [ids, categoryId, actorId],
    );
    await ownerPg!.query(
      `UPDATE catalog_product p SET current_draft_revision_id=r.id,version=p.version+1
       FROM catalog_product_revision r WHERE p.id=ANY($1::uuid[]) AND r.product_id=p.id`,
      [ids],
    );
    await ownerPg!.query('COMMIT');
    await publishFixtureDrafts(ids, actorId);
  } catch (error) {
    await ownerPg!.query('ROLLBACK');
    throw error;
  }
}

async function createFileVersion(
  ownerId: string,
  visibility: 'PRIVATE' | 'INTERNAL' = 'PRIVATE',
) {
  const fileObjectId = randomUUID();
  const fileVersionId = randomUUID();
  await db!.fileObject.create({
    data: {
      id: fileObjectId,
      ownerStaffUserId: ownerId,
      displayName: `runtime-file-${fileObjectId.slice(0, 8)}`,
      visibility,
      state: 'ACTIVE',
    },
  });
  await db!.fileVersion.create({
    data: {
      id: fileVersionId,
      fileObjectId,
      number: 1,
      storageKey: randomBytes(32).toString('hex'),
      sha256: randomBytes(32),
      sizeBytes: 12n,
      mimeType: 'application/pdf',
      originalFilename: 'test.pdf',
      safetyState: 'SAFE',
      createdByUserId: ownerId,
    },
  });
  return { fileObjectId, fileVersionId };
}

async function listenPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Unable to allocate an API test port.');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function waitUntilBlocked(
  observer: Client,
  blockerPid: number,
  queryPart: string,
) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      `SELECT pid FROM pg_stat_activity
       WHERE wait_event_type='Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]
         AND query ILIKE $2 LIMIT 1`,
      [blockerPid, `%${queryPart}%`],
    );
    if (result.rowCount) return Number(result.rows[0].pid);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const activity = await observer.query(
    `SELECT pid,wait_event_type,wait_event,pg_blocking_pids(pid) AS blockers,
       left(query,240) AS query
     FROM pg_stat_activity
     WHERE datname=current_database() AND pid<>pg_backend_pid()
       AND state='active'
     ORDER BY pid`,
  );
  throw new Error(
    `Did not observe a PostgreSQL lock wait for ${queryPart}; active statements: ${JSON.stringify(activity.rows)}`,
  );
}

function installRequestBarrier(path: string) {
  let resolveWait!: () => void;
  let resolveArrived!: () => void;
  let rejectArrived!: (error: Error) => void;
  const wait = new Promise<void>((resolve) => {
    resolveWait = resolve;
  });
  const arrived = new Promise<void>((resolve, reject) => {
    resolveArrived = resolve;
    rejectArrived = reject;
  });
  const timer = setTimeout(() => {
    if (requestBarrier?.path !== path) return;
    requestBarrier = undefined;
    resolveWait();
    rejectArrived(new Error(`Two HTTP writers did not reach ${path}.`));
  }, 8_000);
  requestBarrier = {
    path,
    arrivals: 0,
    wait,
    resolveWait,
    resolveArrived,
    rejectArrived,
    arrived,
    timer,
  };
  return { arrived };
}

async function assertReferenceUsageRace(input: {
  table: 'category' | 'brand' | 'attribute_definition';
  referenceId: string;
  create: () => Promise<ApiResult>;
  archive: () => Promise<ApiResult>;
}) {
  const blocker = new Client({
    connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
    application_name: `r1-004b-${input.table}-race-blocker`,
  });
  const observer = new Client({
    connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
    application_name: `r1-004b-${input.table}-race-observer`,
  });
  await Promise.all([blocker.connect(), observer.connect()]);
  let transactionOpen = false;
  try {
    await blocker.query('BEGIN');
    transactionOpen = true;
    await blocker.query(
      `SELECT id FROM ${input.table} WHERE id=$1::uuid FOR UPDATE`,
      [input.referenceId],
    );
    const blockerPid = Number(
      (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
    );
    const create = input.create();
    const createPid = await waitUntilBlocked(observer, blockerPid, 'FOR SHARE');
    const archive = input.archive();
    await waitUntilBlocked(observer, createPid, 'FOR UPDATE');
    await blocker.query('COMMIT');
    transactionOpen = false;
    const [created, archived] = await Promise.all([create, archive]);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (input.table === 'attribute_definition') {
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      const productId = String(record(created.body.data).id);
      const root = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: productId },
        select: { currentDraftRevisionId: true },
      });
      expect(root.currentDraftRevisionId).toBeTruthy();
      const snapshot = await db!.productAttributeValue.findFirstOrThrow({
        where: {
          productRevisionId: root.currentDraftRevisionId!,
          attributeDefinitionId: input.referenceId,
        },
      });
      expect(snapshot.labelSnapshot).toBe('Attribute race_attribute');
      expect(
        (
          await db!.attributeDefinition.findUniqueOrThrow({
            where: { id: input.referenceId },
          })
        ).state,
      ).toBe('ARCHIVED');
      return;
    }
    let diagnostic = '';
    if (archived.status !== 409 && input.table === 'category') {
      const productId = String(record(created.body.data).id);
      const database = await ownerPg!.query(
        'SELECT current_database() AS name',
      );
      const root = await ownerPg!.query(
        `SELECT id::text,slug,publication_state,current_draft_revision_id::text,
           pending_revision_id::text,published_revision_id::text
         FROM catalog_product WHERE id=$1::uuid`,
        [productId],
      );
      const revisions = await ownerPg!.query(
        `SELECT id::text,state,category_id::text FROM catalog_product_revision
         WHERE product_id=$1::uuid ORDER BY revision_no`,
        [productId],
      );
      diagnostic = JSON.stringify({
        database: database.rows,
        root: root.rows,
        revisions: revisions.rows,
      });
    }
    expect(
      archived.status,
      JSON.stringify({
        created: created.body,
        archived: archived.body,
        products: diagnostic,
      }),
    ).toBe(409);
    expect(archived.body.code).toBe('REFERENCE_IN_USE');
  } finally {
    if (transactionOpen) await blocker.query('ROLLBACK').catch(() => undefined);
    await Promise.allSettled([blocker.end(), observer.end()]);
  }
}

async function raceProductOperationsAgainstTargetLock(
  targetProductId: string,
  first: () => Promise<ApiResult>,
  second: () => Promise<ApiResult>,
) {
  const blocker = new Client({
    connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
    application_name: 'r1-004b-product-root-race-blocker',
  });
  const observer = new Client({
    connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
    application_name: 'r1-004b-product-root-race-observer',
  });
  await Promise.all([blocker.connect(), observer.connect()]);
  let transactionOpen = false;
  let firstRequest: Promise<ApiResult> | undefined;
  let secondRequest: Promise<ApiResult> | undefined;
  try {
    await blocker.query('BEGIN');
    transactionOpen = true;
    await blocker.query(
      'SELECT id FROM catalog_product WHERE id=$1::uuid FOR UPDATE',
      [targetProductId],
    );
    const blockerPid = Number(
      (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
    );
    firstRequest = first();
    const firstPid = await waitUntilBlocked(observer, blockerPid, 'FOR UPDATE');
    secondRequest = second();
    await waitUntilBlocked(observer, firstPid, 'FOR UPDATE');
    await blocker.query('COMMIT');
    transactionOpen = false;
    return await Promise.all([firstRequest, secondRequest]);
  } finally {
    if (transactionOpen) await blocker.query('ROLLBACK').catch(() => undefined);
    await Promise.allSettled(
      [firstRequest, secondRequest].filter(
        (request): request is Promise<ApiResult> => request !== undefined,
      ),
    );
    await Promise.allSettled([blocker.end(), observer.end()]);
  }
}

describe.skipIf(!runtimeEnabled)(
  'R1-004B real PostgreSQL + HTTP catalog acceptance',
  () => {
    beforeAll(async () => {
      db = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        }),
      });
      await db.$connect();
      ownerPg = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-catalog-runtime-owner',
      });
      await ownerPg.connect();
      app = await createApiApp();
      app.useGlobalInterceptors(new RuntimeRequestGateInterceptor());
      app.useLogger(false);
      await app.listen(await listenPort(), '127.0.0.1');
      const address = app.getHttpServer().address();
      if (!address || typeof address === 'string')
        throw new Error('Catalog API test listener did not bind a TCP port.');
      apiUrl = `http://127.0.0.1:${address.port}`;
      fullActor = await makeActor(testPermissions, 'full');
      noCatalogActor = await makeActor(['staff.users.read'], 'denied');
      readOnlyActor = await makeActor(
        ['catalog.products.read', 'catalog.references.read'],
        'reader',
      );
    }, 60_000);

    afterAll(async () => {
      await app?.close();
      await db?.$disconnect();
      await ownerPg?.end();
    });

    it('CATB-02/03/05/07/09: reference CRUD, current-pointer archive checks, typed definitions and immutable attribute semantics', async () => {
      const brand = await makeBrand(fullActor.agent);
      const root = await makeCategory(fullActor.agent);
      const child = await makeCategory(fullActor.agent, { parentId: root.id });
      const rootBeforeBlockedArchive = await db!.category.findUniqueOrThrow({
        where: { id: root.id },
        select: { state: true, version: true },
      });
      const rootArchiveSuccessAudits = await db!.auditEvent.count({
        where: {
          action: 'catalog.reference.changed',
          outcome: 'SUCCESS',
          entityType: 'Category',
          entityId: root.id,
        },
      });
      const blockChild = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/categories/${root.id}/archive`,
        { expectedVersion: root.version },
      );
      expect(blockChild.status).toBe(409);
      expect(blockChild.body.code).toBe('REFERENCE_IN_USE');
      expect(
        await db!.category.findUniqueOrThrow({
          where: { id: root.id },
          select: { state: true, version: true },
        }),
      ).toEqual(rootBeforeBlockedArchive);
      expect(
        await db!.auditEvent.count({
          where: {
            action: 'catalog.reference.changed',
            outcome: 'SUCCESS',
            entityType: 'Category',
            entityId: root.id,
          },
        }),
      ).toBe(rootArchiveSuccessAudits);

      const patchCategory = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/categories/${child.id}`,
        {
          expectedVersion: child.version,
          name: 'Renamed category',
          sortOrder: 8,
        },
      );
      expect(patchCategory.status).toBe(200);
      const childRead = await fullActor.agent.request(
        'GET',
        `/v1/staff/catalog/categories/${child.id}`,
      );
      expect(data(childRead).name).toBe('Renamed category');
      const childArchive = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/categories/${child.id}/archive`,
        { expectedVersion: 2 },
      );
      expect(childArchive.status).toBe(200);
      const rootArchive = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/categories/${root.id}/archive`,
        { expectedVersion: root.version },
      );
      expect(rootArchive.status).toBe(200);

      const brandPatch = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/brands/${brand.id}`,
        { expectedVersion: brand.version, name: 'Updated brand name' },
      );
      expect(brandPatch.status).toBe(200);
      const brandArchive = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/brands/${brand.id}/archive`,
        { expectedVersion: 2 },
      );
      expect(brandArchive.status).toBe(200);

      const category = await makeCategory(fullActor.agent);
      const definitions: Attribute[] = [];
      for (const [index, type] of (
        ['TEXT', 'DECIMAL', 'INTEGER', 'BOOLEAN', 'ENUM'] as const
      ).entries())
        definitions.push(
          await makeAttribute(
            fullActor.agent,
            category.id,
            `type_${type.toLowerCase()}_${index}`,
            type,
          ),
        );
      expect(definitions).toHaveLength(5);

      const textDefinition = definitions[0]!;
      const product = await makeProduct(fullActor.agent, category.id, {
        attributes: [
          {
            attributeDefinitionId: textDefinition.id,
            valueType: 'TEXT',
            value: 'snapshot value',
          },
        ],
      });
      const labelChange = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/attributes/${textDefinition.id}`,
        { expectedVersion: textDefinition.version, label: 'New label' },
      );
      expect(labelChange.status).toBe(200);
      const detail = await getProduct(fullActor.agent, product.id);
      const editor = record(detail.editorRevision);
      const values = editor.attributes as JsonRecord[];
      expect(values[0]?.label).toBe(`Attribute ${textDefinition.code}`);
      const renamedLabelPublished = await publishProduct(
        fullActor.agent,
        product,
      );
      expect(renamedLabelPublished.publishedRevisionId).toBeTruthy();
      const publishedValue = await db!.productAttributeValue.findFirstOrThrow({
        where: {
          productRevisionId: renamedLabelPublished.publishedRevisionId!,
        },
      });
      expect(publishedValue.labelSnapshot).toBe(
        `Attribute ${textDefinition.code}`,
      );
      const afterRenameDraft = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${product.id}`,
        {
          expectedVersion: renamedLabelPublished.version,
          baseRevisionId: renamedLabelPublished.publishedRevisionId!,
          summary: 'New draft after attribute label rename',
        },
      );
      expect(
        afterRenameDraft.status,
        JSON.stringify(afterRenameDraft.body),
      ).toBe(200);
      const renamedDraft = await getProduct(fullActor.agent, product.id);
      expect(renamedDraft.currentDraftRevisionId).toBeTruthy();
      const nextSnapshot = await db!.productAttributeValue.findFirstOrThrow({
        where: {
          productRevisionId: renamedDraft.currentDraftRevisionId!,
        },
      });
      expect(nextSnapshot.labelSnapshot).toBe('New label');
      const archivedAttribute = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/attributes/${textDefinition.id}/archive`,
        { expectedVersion: data(labelChange).version },
      );
      expect(archivedAttribute.status).toBe(200);
      const rejectedArchivedAttribute = await fullActor.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: randomSlug('archived-attribute'),
          categoryId: category.id,
          displayName: 'Archived attribute must not be selectable',
          attributes: [
            {
              attributeDefinitionId: textDefinition.id,
              valueType: 'TEXT',
              value: 'not allowed',
            },
          ],
        },
      );
      expect(rejectedArchivedAttribute.status).toBe(400);
    });

    it('CATB-03: category archive checks current draft, pending and published pointers, then preserves history-only use', async () => {
      const assertArchiveBlockedWithoutMutation = async (
        category: Category,
      ) => {
        const before = await db!.category.findUniqueOrThrow({
          where: { id: category.id },
          select: { state: true, version: true },
        });
        const successAuditsBefore = await db!.auditEvent.count({
          where: {
            action: 'catalog.reference.changed',
            outcome: 'SUCCESS',
            entityType: 'Category',
            entityId: category.id,
          },
        });
        const response = await fullActor.agent.write(
          'POST',
          `/v1/staff/catalog/categories/${category.id}/archive`,
          { expectedVersion: category.version },
        );
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('REFERENCE_IN_USE');
        expect(
          await db!.category.findUniqueOrThrow({
            where: { id: category.id },
            select: { state: true, version: true },
          }),
        ).toEqual(before);
        expect(
          await db!.auditEvent.count({
            where: {
              action: 'catalog.reference.changed',
              outcome: 'SUCCESS',
              entityType: 'Category',
              entityId: category.id,
            },
          }),
        ).toBe(successAuditsBefore);
      };
      const draftCategory = await makeCategory(fullActor.agent);
      await makeProduct(fullActor.agent, draftCategory.id);
      await assertArchiveBlockedWithoutMutation(draftCategory);

      const pendingCategory = await makeCategory(fullActor.agent);
      const pendingProduct = await makeProduct(
        fullActor.agent,
        pendingCategory.id,
      );
      const pendingSubmit = await submitProduct(
        fullActor.agent,
        pendingProduct,
      );
      expect(pendingSubmit.status).toBe(200);
      const pendingState = await getProduct(fullActor.agent, pendingProduct.id);
      expect(pendingState.pendingRevisionId).toBeTruthy();
      await assertArchiveBlockedWithoutMutation(pendingCategory);

      const publishedCategory = await makeCategory(fullActor.agent);
      const publishedProduct = await makeProduct(
        fullActor.agent,
        publishedCategory.id,
      );
      const publishedState = await publishProduct(
        fullActor.agent,
        publishedProduct,
      );
      expect(publishedState.publishedRevisionId).toBeTruthy();
      await assertArchiveBlockedWithoutMutation(publishedCategory);

      const historicalCategory = await makeCategory(fullActor.agent);
      const currentCategory = await makeCategory(fullActor.agent);
      const supersededProduct = await makeProduct(
        fullActor.agent,
        historicalCategory.id,
      );
      const supersededBase = await getProduct(
        fullActor.agent,
        supersededProduct.id,
      );
      const moveSuperseded = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${supersededProduct.id}`,
        {
          expectedVersion: supersededBase.version,
          baseRevisionId: supersededBase.currentDraftRevisionId,
          categoryId: currentCategory.id,
        },
      );
      expect(moveSuperseded.status).toBe(200);
      await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, supersededProduct.id),
      );

      const returnedProduct = await makeProduct(
        fullActor.agent,
        historicalCategory.id,
      );
      expect(
        (await submitProduct(fullActor.agent, returnedProduct)).status,
      ).toBe(200);
      const returnedPending = await getProduct(
        fullActor.agent,
        returnedProduct.id,
      );
      expect(
        (
          await reviewPendingProduct(
            fullActor.agent,
            returnedPending,
            'RETURN_FOR_CHANGES',
            'Historical category reference test',
          )
        ).status,
      ).toBe(200);
      const afterReturn = await getProduct(fullActor.agent, returnedProduct.id);
      const returnedRevision = afterReturn.revisionHistory!.find(
        (revision) => revision.state === 'RETURNED',
      );
      expect(returnedRevision).toBeTruthy();
      const moveReturned = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${returnedProduct.id}`,
        {
          expectedVersion: afterReturn.version,
          baseRevisionId: returnedRevision!.id,
          categoryId: currentCategory.id,
        },
      );
      expect(moveReturned.status).toBe(200);
      await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, returnedProduct.id),
      );

      const rejectedProduct = await makeProduct(
        fullActor.agent,
        historicalCategory.id,
      );
      expect(
        (await submitProduct(fullActor.agent, rejectedProduct)).status,
      ).toBe(200);
      const rejectedPending = await getProduct(
        fullActor.agent,
        rejectedProduct.id,
      );
      expect(
        (
          await reviewPendingProduct(
            fullActor.agent,
            rejectedPending,
            'REJECT',
            'Historical category reference test',
          )
        ).status,
      ).toBe(200);
      const afterReject = await getProduct(fullActor.agent, rejectedProduct.id);
      const rejectedRevision = afterReject.revisionHistory!.find(
        (revision) => revision.state === 'REJECTED',
      );
      expect(rejectedRevision).toBeTruthy();
      expect(
        (
          await fullActor.agent.write(
            'PATCH',
            `/v1/staff/catalog/products/${rejectedProduct.id}`,
            {
              expectedVersion: afterReject.version,
              baseRevisionId: rejectedRevision!.id,
              categoryId: currentCategory.id,
            },
          )
        ).status,
      ).toBe(200);
      await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, rejectedProduct.id),
      );

      const archivedHistoricalCategory = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/categories/${historicalCategory.id}/archive`,
        { expectedVersion: historicalCategory.version },
      );
      expect(
        archivedHistoricalCategory.status,
        JSON.stringify(archivedHistoricalCategory.body),
      ).toBe(200);
      const historicalRevisions = await db!.catalogProductRevision.findMany({
        where: {
          productId: {
            in: [supersededProduct.id, returnedProduct.id, rejectedProduct.id],
          },
          categoryId: historicalCategory.id,
        },
        select: { state: true },
      });
      expect(historicalRevisions.map(({ state }) => state).sort()).toEqual([
        'REJECTED',
        'RETURNED',
        'SUPERSEDED',
      ]);
    });

    it('CATB-04: concurrent category reparenting serializes and prevents a committed cycle', async () => {
      const left = await makeCategory(fullActor.agent);
      const right = await makeCategory(fullActor.agent);
      const secondWriter = await makeActor(testPermissions, 'tree-race');
      const blocker = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-tree-lock-blocker',
      });
      const observer = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-tree-lock-observer',
      });
      await Promise.all([blocker.connect(), observer.connect()]);
      let open = false;
      try {
        await blocker.query('BEGIN');
        open = true;
        await blocker.query('SELECT pg_advisory_xact_lock(1398031445,3)');
        const blockerPid = Number(
          (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        );
        const first = fullActor.agent.write(
          'PATCH',
          `/v1/staff/catalog/categories/${left.id}`,
          { expectedVersion: left.version, parentId: right.id },
        );
        const second = secondWriter.agent.write(
          'PATCH',
          `/v1/staff/catalog/categories/${right.id}`,
          { expectedVersion: right.version, parentId: left.id },
        );
        await waitUntilBlocked(observer, blockerPid, 'pg_advisory_xact_lock');
        await blocker.query('COMMIT');
        open = false;
        const results = await Promise.all([first, second]);
        expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(results.find(({ status }) => status === 409)?.body.code).toBe(
          'CATEGORY_CYCLE',
        );
        const cycles = await ownerPg!.query(
          `WITH RECURSIVE walk(origin,id,path,cycle) AS (
           SELECT id,id,ARRAY[id],false FROM category WHERE id=ANY($1::uuid[])
           UNION ALL
           SELECT w.origin,c.parent_id,w.path||c.parent_id,c.parent_id=ANY(w.path)
           FROM walk w JOIN category c ON c.id=w.id
           WHERE c.parent_id IS NOT NULL AND NOT w.cycle
         ) SELECT bool_or(cycle) AS cycle FROM walk`,
          [[left.id, right.id]],
        );
        expect(cycles.rows[0]?.cycle).not.toBe(true);
      } finally {
        if (open) await blocker.query('ROLLBACK').catch(() => undefined);
        await Promise.allSettled([blocker.end(), observer.end()]);
      }
    });

    it('CATB-06/08/10/15/19/30/31/36/38: typed validation, identity lifecycle, pointer filters and concurrent OCC', async () => {
      const category = await makeCategory(fullActor.agent);
      const text = await makeAttribute(
        fullActor.agent,
        category.id,
        'material',
        'TEXT',
      );
      const numeric = await makeAttribute(
        fullActor.agent,
        category.id,
        'voltage',
        'DECIMAL',
      );
      const integer = await makeAttribute(
        fullActor.agent,
        category.id,
        'count_value',
        'INTEGER',
      );
      const boolean = await makeAttribute(
        fullActor.agent,
        category.id,
        'enabled_value',
        'BOOLEAN',
      );
      const enumeration = await makeAttribute(
        fullActor.agent,
        category.id,
        'mode_value',
        'ENUM',
      );
      const foreignCategory = await makeCategory(fullActor.agent);
      const foreignText = await makeAttribute(
        fullActor.agent,
        foreignCategory.id,
        'foreign_text',
        'TEXT',
      );
      const inactiveText = await makeAttribute(
        fullActor.agent,
        category.id,
        'inactive_text',
        'TEXT',
      );
      const archivedText = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/attributes/${inactiveText.id}/archive`,
        { expectedVersion: inactiveText.version },
      );
      expect(archivedText.status).toBe(200);
      const typedProduct = await makeProduct(fullActor.agent, category.id, {
        attributes: [
          {
            attributeDefinitionId: text.id,
            valueType: 'TEXT',
            value: 'steel',
          },
          {
            attributeDefinitionId: numeric.id,
            valueType: 'DECIMAL',
            value: '12.5',
          },
          {
            attributeDefinitionId: integer.id,
            valueType: 'INTEGER',
            value: 12,
          },
          {
            attributeDefinitionId: boolean.id,
            valueType: 'BOOLEAN',
            value: true,
          },
          {
            attributeDefinitionId: enumeration.id,
            valueType: 'ENUM',
            value: { code: 'known' },
          },
        ],
      });
      const typedProductState = await getProduct(
        fullActor.agent,
        typedProduct.id,
      );
      expect(typedProductState.currentDraftRevisionId).toBeTruthy();
      expect(
        await db!.productAttributeValue.count({
          where: {
            productRevisionId: typedProductState.currentDraftRevisionId!,
          },
        }),
      ).toBe(5);
      const textBoundary = await makeProduct(fullActor.agent, category.id, {
        attributes: [
          {
            attributeDefinitionId: text.id,
            valueType: 'TEXT',
            value: 'x'.repeat(240),
          },
        ],
      });
      const textBoundaryState = await getProduct(
        fullActor.agent,
        textBoundary.id,
      );
      const textBoundaryRevision =
        await db!.productAttributeValue.findFirstOrThrow({
          where: {
            productRevisionId: textBoundaryState.currentDraftRevisionId!,
            attributeDefinitionId: text.id,
          },
        });
      expect(textBoundaryRevision.textValue).toBe('x'.repeat(240));
      const minimumSafeInteger = await makeProduct(
        fullActor.agent,
        category.id,
        {
          attributes: [
            {
              attributeDefinitionId: integer.id,
              valueType: 'INTEGER',
              value: Number.MIN_SAFE_INTEGER,
            },
          ],
        },
      );
      const maximumSafeInteger = await makeProduct(
        fullActor.agent,
        category.id,
        {
          attributes: [
            {
              attributeDefinitionId: integer.id,
              valueType: 'INTEGER',
              value: Number.MAX_SAFE_INTEGER,
            },
          ],
        },
      );
      for (const safeIntegerProduct of [minimumSafeInteger, maximumSafeInteger])
        expect(
          (await getProduct(fullActor.agent, safeIntegerProduct.id))
            .currentDraftRevisionId,
        ).toBeTruthy();
      for (const canonicalDecimal of [
        '0',
        '-1',
        '123.001',
        `0.${'1'.repeat(62)}`,
      ]) {
        const decimalProduct = await makeProduct(fullActor.agent, category.id, {
          attributes: [
            {
              attributeDefinitionId: numeric.id,
              valueType: 'DECIMAL',
              value: canonicalDecimal,
            },
          ],
        });
        expect(
          (await getProduct(fullActor.agent, decimalProduct.id))
            .currentDraftRevisionId,
        ).toBeTruthy();
      }
      const invalidDecimal = await makeProduct(fullActor.agent, category.id);
      const beforeInvalid = await db!.catalogProduct.count({
        where: { id: invalidDecimal.id },
      });
      const badType = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${invalidDecimal.id}`,
        {
          expectedVersion: invalidDecimal.version,
          baseRevisionId: (await getProduct(fullActor.agent, invalidDecimal.id))
            .currentDraftRevisionId,
          attributes: [
            {
              attributeDefinitionId: numeric.id,
              valueType: 'DECIMAL',
              value: '1e2',
            },
          ],
        },
      );
      expect(badType.status).toBe(400);
      expect(beforeInvalid).toBe(1);

      const invalidTypedValues: {
        definition: Attribute;
        valueType: string;
        value: unknown;
        label: string;
      }[] = [
        {
          definition: text,
          valueType: 'TEXT',
          value: 'x'.repeat(241),
          label: 'oversized text',
        },
        ...['01', '+1', '1.0', '-0', '-0.0', '1e2', '1'.repeat(65)].map(
          (value) => ({
            definition: numeric,
            valueType: 'DECIMAL',
            value,
            label: `noncanonical decimal ${value.slice(0, 12)}`,
          }),
        ),
        {
          definition: integer,
          valueType: 'INTEGER',
          value: 1.5,
          label: 'fractional integer',
        },
        {
          definition: integer,
          valueType: 'INTEGER',
          value: Number.MAX_SAFE_INTEGER + 1,
          label: 'integer above safe range',
        },
        {
          definition: integer,
          valueType: 'INTEGER',
          value: Number.MIN_SAFE_INTEGER - 1,
          label: 'integer below safe range',
        },
        {
          definition: boolean,
          valueType: 'BOOLEAN',
          value: 'true',
          label: 'string boolean',
        },
        {
          definition: enumeration,
          valueType: 'ENUM',
          value: { code: 'unknown' },
          label: 'unknown enum',
        },
        {
          definition: enumeration,
          valueType: 'ENUM',
          value: { code: 'known', label: 'unexpected extra typed value' },
          label: 'enum with an extra typed value',
        },
        {
          definition: text,
          valueType: 'INTEGER',
          value: 12,
          label: 'mismatched valueType',
        },
        {
          definition: foreignText,
          valueType: 'TEXT',
          value: 'foreign category definition',
          label: 'definition from another category',
        },
        {
          definition: inactiveText,
          valueType: 'TEXT',
          value: 'inactive definition',
          label: 'inactive definition',
        },
      ];
      for (const invalid of invalidTypedValues) {
        const slug = randomSlug('invalid-typed-value');
        const response = await fullActor.agent.write(
          'POST',
          '/v1/staff/catalog/products',
          {
            slug,
            categoryId: category.id,
            displayName: `Invalid ${invalid.label}`,
            attributes: [
              {
                attributeDefinitionId: invalid.definition.id,
                valueType: invalid.valueType,
                value: invalid.value,
              },
            ],
          },
        );
        expect(response.status, JSON.stringify(response.body)).toBe(400);
        expect(await db!.catalogProduct.count({ where: { slug } })).toBe(0);
      }

      const identityBrand = await makeBrand(fullActor.agent);
      const identityProduct = await makeProduct(fullActor.agent, category.id, {
        brandId: identityBrand.id,
        slug: randomSlug('sku'),
        manufacturerName: '  Maker  ',
        originalPartNumber: ' Part-A ',
        modification: '  Rev-1  ',
        attributes: [
          {
            attributeDefinitionId: text.id,
            valueType: 'TEXT',
            value: 'steel',
          },
        ],
      });
      const duplicateIdentity = await fullActor.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: randomSlug('sku'),
          categoryId: category.id,
          brandId: identityBrand.id,
          displayName: 'Normalized duplicate',
          manufacturerName: 'Maker',
          originalPartNumber: 'Part-A',
          modification: 'Rev-1',
        },
      );
      expect(duplicateIdentity.status).toBe(409);
      expect(duplicateIdentity.body.code).toBe('IDENTITY_CONFLICT');
      const caseDistinct = await makeProduct(fullActor.agent, category.id, {
        brandId: identityBrand.id,
        manufacturerName: 'maker',
        originalPartNumber: 'Part-A',
        modification: 'Rev-1',
      });
      expect(caseDistinct.id).not.toBe(identityProduct.id);

      const initial = await getProduct(fullActor.agent, identityProduct.id);
      const initialDraft = record(initial.editorRevision);
      const noPendingPatch = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${initial.id}`,
        {
          expectedVersion: initial.version,
          baseRevisionId: initialDraft.id,
          summary: 'Identity remains editable before first submit',
        },
      );
      expect(noPendingPatch.status).toBe(200);
      const changed = await getProduct(fullActor.agent, initial.id);
      const publishedBefore = changed.publishedRevisionId;
      const submit = await submitProduct(fullActor.agent, changed);
      expect(submit.status).toBe(200);
      const pending = await getProduct(fullActor.agent, changed.id);
      expect(pending.pendingRevisionId).toBeTruthy();
      expect(pending.publishedRevisionId).toBe(publishedBefore);
      const blockedPatch = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${changed.id}`,
        {
          expectedVersion: pending.version,
          baseRevisionId: pending.pendingRevisionId,
          displayName: 'Cannot edit while pending',
        },
      );
      expect(blockedPatch.status).toBe(409);

      const staleWrite = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${changed.id}`,
        {
          expectedVersion: changed.version,
          baseRevisionId: initialDraft.id,
          summary: 'stale writer',
        },
      );
      expect(staleWrite.status).toBe(409);
      expect(staleWrite.body.code).toBe('VERSION_CONFLICT');

      const returned = await reviewPendingProduct(
        fullActor.agent,
        pending,
        'RETURN_FOR_CHANGES',
        'Please update the description.',
      );
      expect(returned.status).toBe(200);
      const afterReturn = await getProduct(fullActor.agent, changed.id);
      const returnedRevision = (
        afterReturn.revisionHistory as JsonRecord[]
      ).find((revision) => revision.state === 'RETURNED');
      expect(returnedRevision?.decisionReason).toBe(
        'Please update the description.',
      );
      const retry = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${changed.id}`,
        {
          expectedVersion: afterReturn.version,
          baseRevisionId: returnedRevision?.id,
          summary: 'corrected summary',
        },
      );
      expect(retry.status).toBe(200);
      const retryState = await getProduct(fullActor.agent, changed.id);
      expect(retryState.editorRevision).toBeTruthy();

      const archivedFilter = await fullActor.agent.request(
        'GET',
        `/v1/staff/catalog/products?publicationState=ARCHIVED&categoryId=${category.id}`,
      );
      expect(archivedFilter.status).toBe(400);
      const draftFilter = await fullActor.agent.request(
        'GET',
        `/v1/staff/catalog/products?publicationState=DRAFT&categoryId=${category.id}`,
      );
      expect(draftFilter.status).toBe(200);
      expect(Array.isArray(draftFilter.body.data)).toBe(true);

      const snapshotBeforeSubmit = await getProduct(
        fullActor.agent,
        identityProduct.id,
      );
      const currentIdentityRevision = record(
        snapshotBeforeSubmit.editorRevision,
      );
      const synchronized = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: identityProduct.id },
      });
      expect(synchronized.manufacturerName).toBe('Maker');
      expect(currentIdentityRevision.manufacturerNameSnapshot).toBe('Maker');
      const submitIdentity = await submitProduct(
        fullActor.agent,
        snapshotBeforeSubmit,
      );
      expect(submitIdentity.status).toBe(200);
      const pendingIdentity = await getProduct(
        fullActor.agent,
        identityProduct.id,
      );
      const frozenIdentity = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${identityProduct.id}`,
        {
          expectedVersion: pendingIdentity.version,
          baseRevisionId: pendingIdentity.pendingRevisionId,
          originalPartNumber: 'Part-B',
        },
      );
      expect(frozenIdentity.status).toBe(409);
      expect(frozenIdentity.body.code).toBe('VERSION_CONFLICT');
    });

    it('M2-A07: canonical DECIMAL strings survive staff reads, publication and a name-only revision', async () => {
      const agent = fullActor.agent;
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const category = await makeCategory(agent);
      // PostgreSQL trims stored scale without a float cast, including negative zero.
      const canonical = await ownerPg!.query(
        "SELECT trim_scale('-0.000'::numeric)::text AS zero, trim_scale('123456789012345678901.123456789012345678901000'::numeric)::text AS precise",
      );
      expect(canonical.rows).toEqual([
        { zero: '0', precise: '123456789012345678901.123456789012345678901' },
      ]);
      const values = [
        '0',
        '0.0000001',
        '-0.0000001',
        '1000000000000000000000',
        '-1000000000000000000000',
        '123456789012345678901.123456789012345678901',
        `0.${'1'.repeat(62)}`,
        '-17.625',
      ];
      const attributes: JsonRecord[] = [];
      const expected: JsonRecord = {};
      for (const [index, value] of values.entries()) {
        const code = `decimal_${index}`;
        const definition = await makeAttribute(
          agent,
          category.id,
          code,
          'DECIMAL',
        );
        attributes.push({
          attributeDefinitionId: definition.id,
          valueType: 'DECIMAL',
          value,
        });
        expected[code] = value;
      }
      const slug = randomSlug('decimal-wire');
      const product = await makeProduct(agent, category.id, {
        slug,
        attributes,
      });
      function attributeMap(revision: unknown) {
        return Object.fromEntries(
          (record(revision).attributes as JsonRecord[]).map((attribute) => [
            attribute.attributeCode,
            attribute.value,
          ]),
        );
      }
      async function expectStored(revisionId: string) {
        // Read PostgreSQL numeric text directly, not the same Prisma formatter.
        const stored = await ownerPg!.query(
          'SELECT code_snapshot, numeric_value::text AS value FROM product_attribute_value WHERE product_revision_id=$1::uuid',
          [revisionId],
        );
        expect(
          Object.fromEntries(
            stored.rows.map((row) => [row.code_snapshot, row.value]),
          ),
        ).toEqual(expected);
      }
      let current = await getProduct(agent, product.id);
      const originalId = current.currentDraftRevisionId!;
      expect.soft(attributeMap(current.editorRevision)).toEqual(expected);
      await expectStored(originalId);
      const submitted = await submitProduct(agent, current);
      expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
      current = await getProduct(agent, product.id);
      expect
        .soft(attributeMap(record(current).pendingRevision))
        .toEqual(expected);
      const published = await reviewPendingProduct(agent, current, 'PUBLISH');
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      current = await getProduct(agent, product.id);
      expect
        .soft(attributeMap(record(current).publishedRevision))
        .toEqual(expected);
      const publicPath = `/v1/public/catalog/products/${slug}`;
      const publicOriginal = await guest.request('GET', publicPath);
      expect(publicOriginal.status, JSON.stringify(publicOriginal.body)).toBe(
        200,
      );
      expect(attributeMap(data(publicOriginal))).toEqual(expected);

      const renamed = await agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${product.id}`,
        {
          expectedVersion: current.version,
          baseRevisionId: current.publishedRevisionId,
          displayName: 'Renamed exact decimal sample',
        },
      );
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      const draft = await getProduct(agent, product.id);
      expect(draft.currentDraftRevisionId).not.toBe(originalId);
      expect(record(draft.editorRevision).sourceRevisionId).toBe(originalId);
      expect(attributeMap(draft.editorRevision)).toEqual(expected);
      await expectStored(draft.currentDraftRevisionId!);
      await expectStored(originalId);
      const unchanged = await guest.request('GET', publicPath);
      expect(unchanged.status).toBe(200);
      expect(attributeMap(data(unchanged))).toEqual(expected);
      expect(data(unchanged).displayName).not.toBe(
        'Renamed exact decimal sample',
      );
      const live = await publishProduct(agent, draft);
      expect(attributeMap(record(live).publishedRevision)).toEqual(expected);
      const publicAfter = await guest.request('GET', publicPath);
      expect(publicAfter.status).toBe(200);
      expect(data(publicAfter).displayName).toBe(
        'Renamed exact decimal sample',
      );
      expect(attributeMap(data(publicAfter))).toEqual(expected);
      expect(live.revisionHistory?.map(attributeMap)).toEqual([
        expected,
        expected,
      ]);

      for (const value of ['-0', '-0.0', '+1', '1.0', '1e-7']) {
        const invalid = await agent.write(
          'PATCH',
          `/v1/staff/catalog/products/${product.id}`,
          {
            expectedVersion: live.version,
            baseRevisionId: live.publishedRevisionId,
            attributes: [{ ...attributes[0], value }],
          },
        );
        expect(invalid.status, value).toBe(400);
        expect(invalid.body.code).toBe('VALIDATION_ERROR');
      }
      expect((await getProduct(agent, product.id)).version).toBe(live.version);
    }, 60_000);

    it('M2-A09: all searchable snapshot types use literal canonical q and share product and brand results', async () => {
      const agent = fullActor.agent;
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const category = await makeCategory(agent);
      async function brand(name: string) {
        const slug = randomSlug('value-brand');
        const result = await agent.write('POST', '/v1/staff/catalog/brands', {
          name,
          slug,
        });
        expect(result.status, JSON.stringify(result.body)).toBe(201);
        return { id: data(result).id as string, slug };
      }
      const alpha = await brand('Alpha');
      const beta = await brand('Beta');
      const text = await makeAttribute(
        agent,
        category.id,
        'value_text',
        'TEXT',
        true,
      );
      const integer = await makeAttribute(
        agent,
        category.id,
        'value_integer',
        'INTEGER',
        true,
      );
      const decimal = await makeAttribute(
        agent,
        category.id,
        'value_decimal',
        'DECIMAL',
        true,
      );
      const big = await makeAttribute(
        agent,
        category.id,
        'value_large',
        'DECIMAL',
        true,
      );
      const negative = await makeAttribute(
        agent,
        category.id,
        'value_negative',
        'DECIMAL',
        true,
      );
      const boolean = await makeAttribute(
        agent,
        category.id,
        'value_boolean',
        'BOOLEAN',
        true,
      );
      const hiddenNumber = await makeAttribute(
        agent,
        category.id,
        'value_hidden_number',
        'DECIMAL',
        false,
      );
      const hiddenBoolean = await makeAttribute(
        agent,
        category.id,
        'value_hidden_boolean',
        'BOOLEAN',
        false,
      );
      const enumResult = await agent.write(
        'POST',
        '/v1/staff/catalog/attributes',
        {
          categoryId: category.id,
          code: 'value_enum',
          label: 'Surface',
          valueType: 'ENUM',
          enumOptions: [
            { code: 'opaque_a', label: 'Brass surface' },
            { code: 'opaque_b', label: 'Zinc surface' },
          ],
          comparable: true,
          searchable: true,
          filterable: true,
        },
      );
      expect(enumResult.status, JSON.stringify(enumResult.body)).toBe(201);
      const finish = data(enumResult).id as string;
      type ValueType = 'TEXT' | 'DECIMAL' | 'INTEGER' | 'BOOLEAN' | 'ENUM';
      const attr = (
        attributeDefinitionId: string,
        valueType: ValueType,
        value: unknown,
      ) => ({ attributeDefinitionId, valueType, value });
      const alphaSlug = randomSlug('value-alpha');
      const betaSlug = randomSlug('value-beta');
      const a = await publishProduct(
        agent,
        await makeProduct(agent, category.id, {
          slug: alphaSlug,
          brandId: alpha.id,
          displayName: 'Sample Alpha',
          attributes: [
            attr(text.id, 'TEXT', 'TeXtNeedle%_'),
            attr(integer.id, 'INTEGER', -987654321),
            attr(decimal.id, 'DECIMAL', '0.0000001'),
            attr(big.id, 'DECIMAL', '1000000000000000000000'),
            attr(negative.id, 'DECIMAL', '-17.625'),
            attr(boolean.id, 'BOOLEAN', true),
            attr(finish, 'ENUM', { code: 'opaque_a' }),
            attr(hiddenBoolean.id, 'BOOLEAN', false),
          ],
        }),
      );
      const b = await publishProduct(
        agent,
        await makeProduct(agent, category.id, {
          slug: betaSlug,
          brandId: beta.id,
          displayName: 'Sample Beta',
          attributes: [
            attr(text.id, 'TEXT', 'Ordinary'),
            attr(integer.id, 'INTEGER', 0),
            attr(decimal.id, 'DECIMAL', '0'),
            attr(boolean.id, 'BOOLEAN', false),
            attr(finish, 'ENUM', { code: 'opaque_b' }),
            attr(hiddenNumber.id, 'DECIMAL', '345678901234567890.25'),
            attr(hiddenBoolean.id, 'BOOLEAN', true),
          ],
        }),
      );
      const expectedBrands = new Map([
        [alphaSlug, alpha.slug],
        [betaSlug, beta.slug],
      ]);
      async function check(
        q: string,
        expected: string[],
        filters: string[] = [],
      ) {
        const params = new URLSearchParams({
          categorySlug: category.slug!,
          includeDescendants: 'false',
          q,
          pageSize: '100',
        });
        for (const filter of filters) params.append('filter', filter);
        const products = await guest.request(
          'GET',
          `/v1/public/catalog/products?${params}`,
        );
        const brands = await guest.request(
          'GET',
          `/v1/public/catalog/brands?${params}`,
        );
        expect(products.status, JSON.stringify(products.body)).toBe(200);
        expect(brands.status, JSON.stringify(brands.body)).toBe(200);
        const productRows = products.body.data as JsonRecord[];
        const actualSlugs = productRows.map((row) => row.slug).sort();
        const actualBrandSlugs = (brands.body.data as JsonRecord[])
          .map((row) => row.slug)
          .sort();
        expect
          .soft(
            actualSlugs,
            `q=${JSON.stringify(q)} filters=${filters.join(',')}`,
          )
          .toEqual([...expected].sort());
        expect
          .soft(
            record(products.body.meta).total,
            `q=${JSON.stringify(q)} total`,
          )
          .toBe(expected.length);
        expect
          .soft(actualBrandSlugs, `q=${JSON.stringify(q)} brands`)
          .toEqual(
            [
              ...new Set(expected.map((slug) => expectedBrands.get(slug))),
            ].sort(),
          );
        expect(actualBrandSlugs).toEqual(
          [
            ...new Set(
              productRows
                .filter((row) => row.brand !== null)
                .map((row) => record(row.brand).slug),
            ),
          ].sort(),
        );
        expect(record(brands.body.meta).nextCursor).toBeNull();
      }
      // Exact strings and substrings; no exponent, leading plus, extra
      // fractional zeroes, unit text, machine enum code, or localized aliases.
      const positive: [string, string[]][] = [
        ['textNEEDLE', [alphaSlug]],
        ['%_', [alphaSlug]],
        ['BrAsS', [alphaSlug]],
        ['-987654321', [alphaSlug]],
        ['76543', [alphaSlug]],
        ['0.0000001', [alphaSlug]],
        ['1000000000000000000000', [alphaSlug]],
        ['-17.625', [alphaSlug]],
        ['17.62', [alphaSlug]],
        ['TRu', [alphaSlug]],
        ['ALSE', [betaSlug]],
        ['0', [alphaSlug, betaSlug]],
        ['ZINC surface', [betaSlug]],
        ['', [alphaSlug, betaSlug]],
      ];
      for (const [q, expected] of positive) await check(q, expected);
      for (const q of [
        '1e-7',
        '1e+21',
        '+987654321',
        '0.00000010',
        '-17.6250',
        '10000000000000000000000',
        '345678901234567890.25',
        'opaque_a',
        'unit',
        'истина',
        'да',
        'неправда',
        "%' OR 1=1 --",
      ])
        await check(q, []);
      await check('0.0000001', [alphaSlug], ['value_decimal:eq:0.0000001']);
      await check('0.0000001', [], ['value_decimal:gte:1']);
      await check('76543', [alphaSlug], ['value_integer:lte:-987654321']);
      await check('76543', [], ['value_integer:gte:0']);
      await check('TRUE', [alphaSlug], ['value_boolean:eq:true']);
      await check('FALSE', [betaSlug], ['value_boolean:eq:false']);
      await check(
        'ordinary',
        [betaSlug],
        ['value_hidden_number:eq:345678901234567890.25'],
      );
      await check('%_', [alphaSlug], ['value_text:contains:%_']);
      await check('Brass', [alphaSlug], ['value_enum:eq:opaque_a']);
      const publicA = await guest.request(
        'GET',
        `/v1/public/catalog/products/${alphaSlug}`,
      );
      expect(publicA.status).toBe(200);
      const wire = Object.fromEntries(
        (data(publicA).attributes as JsonRecord[]).map((row) => [
          row.attributeCode,
          row.value,
        ]),
      );
      expect(wire.value_decimal).toBe('0.0000001');
      expect(wire.value_large).toBe('1000000000000000000000');
      expect(wire.value_integer).toBe(-987654321);
      expect(wire.value_boolean).toBe(true);
      // The frozen semanticMutation rule forbids changing filter/search/
      // compare flags once any revision uses a definition. Exercise that
      // database guard in the disposable lab, without changing its API lane.
      for (const [definition, searchable] of [
        [decimal, false],
        [hiddenNumber, true],
      ] as const) {
        await expect(
          ownerPg!.query(
            'UPDATE attribute_definition SET searchable=$1, version=version+1 WHERE id=$2::uuid AND version=$3',
            [searchable, definition.id, definition.version],
          ),
        ).rejects.toMatchObject({ code: '23514', message: 'ATTRIBUTE_IN_USE' });
      }
      const definitions = await ownerPg!.query(
        'SELECT code, searchable, version FROM attribute_definition WHERE id IN ($1::uuid, $2::uuid) ORDER BY code',
        [decimal.id, hiddenNumber.id],
      );
      expect(definitions.rows).toEqual([
        { code: 'value_decimal', searchable: true, version: decimal.version },
        {
          code: 'value_hidden_number',
          searchable: false,
          version: hiddenNumber.version,
        },
      ]);
      await check('0.0000001', [alphaSlug]);
      await check('345678901234567890.25', []);
      const flags = await ownerPg!.query(
        'SELECT code_snapshot,searchable_snapshot FROM product_attribute_value WHERE product_revision_id IN ($1::uuid,$2::uuid) AND code_snapshot IN ($3,$4) ORDER BY code_snapshot,searchable_snapshot',
        [
          a.publishedRevisionId,
          b.publishedRevisionId,
          'value_decimal',
          'value_hidden_number',
        ],
      );
      expect(flags.rows).toEqual([
        { code_snapshot: 'value_decimal', searchable_snapshot: true },
        { code_snapshot: 'value_decimal', searchable_snapshot: true },
        { code_snapshot: 'value_hidden_number', searchable_snapshot: false },
      ]);
    }, 90_000);

    it('M2-A09: unpublished, pending, historical and archived typed values never enter public q', async () => {
      const agent = fullActor.agent;
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const category = await makeCategory(agent);
      const brandSlug = randomSlug('revision-brand');
      const brandResult = await agent.write(
        'POST',
        '/v1/staff/catalog/brands',
        { slug: brandSlug, name: 'Gamma' },
      );
      expect(brandResult.status).toBe(201);
      const brandId = data(brandResult).id as string;
      const power = await makeAttribute(
        agent,
        category.id,
        'search_decimal',
        'DECIMAL',
        true,
      );
      const attrs = (value: string) => [
        { attributeDefinitionId: power.id, valueType: 'DECIMAL', value },
      ];
      const originalSlug = randomSlug('revision-live');
      const a = await publishProduct(
        agent,
        await makeProduct(agent, category.id, {
          slug: originalSlug,
          brandId,
          displayName: 'Sample live',
          attributes: attrs('271828.1828'),
        }),
      );
      async function check(q: string, visible: boolean) {
        const params = new URLSearchParams({
          categorySlug: category.slug!,
          includeDescendants: 'false',
          q,
        });
        const products = await guest.request(
          'GET',
          `/v1/public/catalog/products?${params}`,
        );
        const brands = await guest.request(
          'GET',
          `/v1/public/catalog/brands?${params}`,
        );
        expect(products.status).toBe(200);
        expect(brands.status).toBe(200);
        expect
          .soft(
            (products.body.data as JsonRecord[]).map((row) => row.slug),
            `q=${q} products`,
          )
          .toEqual(visible ? [originalSlug] : []);
        expect
          .soft(
            (brands.body.data as JsonRecord[]).map((row) => row.slug),
            `q=${q} brands`,
          )
          .toEqual(visible ? [brandSlug] : []);
      }
      await check('271828.1828', true);
      await makeProduct(agent, category.id, {
        brandId,
        displayName: 'Sample draft',
        attributes: attrs('111111.123'),
      });
      const pending = await makeProduct(agent, category.id, {
        brandId,
        displayName: 'Sample pending',
        attributes: attrs('222222.123'),
      });
      expect(
        (await submitProduct(agent, await getProduct(agent, pending.id)))
          .status,
      ).toBe(200);
      const archived = await publishProduct(
        agent,
        await makeProduct(agent, category.id, {
          brandId,
          displayName: 'Sample archived',
          attributes: attrs('333333.123'),
        }),
      );
      const archival = await agent.write(
        'POST',
        `/v1/staff/catalog/products/${archived.id}/archive`,
        { expectedVersion: archived.version },
      );
      expect(archival.status, JSON.stringify(archival.body)).toBe(200);
      const draftResult = await agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${a.id}`,
        {
          expectedVersion: a.version,
          baseRevisionId: a.publishedRevisionId,
          attributes: attrs('444444.123'),
        },
      );
      expect(draftResult.status, JSON.stringify(draftResult.body)).toBe(200);
      const draft = await getProduct(agent, a.id);
      const next = await agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${a.id}`,
        {
          expectedVersion: draft.version,
          baseRevisionId: draft.currentDraftRevisionId,
          attributes: attrs('314159.2653'),
        },
      );
      expect(next.status, JSON.stringify(next.body)).toBe(200);
      for (const q of [
        '111111.123',
        '222222.123',
        '333333.123',
        '444444.123',
        '314159.2653',
      ])
        await check(q, false);
      await check('271828.1828', true);
      const current = await getProduct(agent, a.id);
      expect((await submitProduct(agent, current)).status).toBe(200);
      await check('314159.2653', false);
      await check('271828.1828', true);
      const published = await reviewPendingProduct(agent, current, 'PUBLISH');
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      await check('314159.2653', true);
      await check('271828.1828', false);
      for (const q of ['111111.123', '222222.123', '333333.123', '444444.123'])
        await check(q, false);
    }, 90_000);

    it('CATB-30: unchanged product and collection replacements are audited read-like no-ops', async () => {
      const category = await makeCategory(fullActor.agent);
      const product = await makeProduct(fullActor.agent, category.id);
      const before = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: product.id },
      });
      const revisionCount = await db!.catalogProductRevision.count({
        where: { productId: product.id },
      });
      const actions = [
        'catalog.product.revision.created',
        'catalog.product.relations.changed',
        'catalog.product.media.changed',
        'catalog.product.documents.changed',
      ];
      const auditCount = await db!.auditEvent.count({
        where: {
          actorUserId: fullActor.id,
          outcome: 'SUCCESS',
          action: { in: actions },
        },
      });
      const baseRevisionId = before.currentDraftRevisionId!;
      const patch = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${product.id}`,
        { expectedVersion: before.version, baseRevisionId },
      );
      const relations = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/relations`,
        { expectedVersion: before.version, relations: [] },
      );
      const media = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        { expectedVersion: before.version, items: [] },
      );
      const documents = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/documents`,
        { expectedVersion: before.version, items: [] },
      );
      for (const response of [patch, relations, media, documents]) {
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        expect(data(response).version).toBe(before.version);
      }
      const after = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: product.id },
      });
      expect(after.currentDraftRevisionId).toBe(before.currentDraftRevisionId);
      expect(after.version).toBe(before.version);
      expect(
        await db!.catalogProductRevision.count({
          where: { productId: product.id },
        }),
      ).toBe(revisionCount);
      expect(
        await db!.auditEvent.count({
          where: {
            actorUserId: fullActor.id,
            outcome: 'SUCCESS',
            action: { in: actions },
          },
        }),
      ).toBe(auditCount);
      const staleNoop = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${product.id}`,
        { expectedVersion: before.version + 1, baseRevisionId },
      );
      expect(staleNoop.status).toBe(409);
      expect(staleNoop.body.code).toBe('VERSION_CONFLICT');
    });

    it('CATB-38: staff product filters match current pointers and exclude non-current history', async () => {
      const category = await makeCategory(fullActor.agent);
      const otherCategory = await makeCategory(fullActor.agent);
      const draft = await makeProduct(fullActor.agent, category.id);
      const pending = await makeProduct(fullActor.agent, category.id);
      expect((await submitProduct(fullActor.agent, pending)).status).toBe(200);
      const published = await publishProduct(
        fullActor.agent,
        await makeProduct(fullActor.agent, category.id),
      );
      const archived = await makeProduct(fullActor.agent, category.id);
      const archiveResult = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/products/${archived.id}/archive`,
        { expectedVersion: archived.version },
      );
      expect(archiveResult.status).toBe(200);

      const historical = await makeProduct(fullActor.agent, category.id);
      const historicalBefore = await getProduct(fullActor.agent, historical.id);
      const moved = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${historical.id}`,
        {
          expectedVersion: historicalBefore.version,
          baseRevisionId: historicalBefore.currentDraftRevisionId,
          categoryId: otherCategory.id,
        },
      );
      expect(moved.status).toBe(200);
      const historicalCurrent = await getProduct(
        fullActor.agent,
        historical.id,
      );
      expect(historicalCurrent.currentDraftRevisionId).toBeTruthy();

      const list = async (query: string) => {
        const response = await fullActor.agent.request(
          'GET',
          `/v1/staff/catalog/products?${query}`,
        );
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body.data as JsonRecord[];
      };
      const drafts = await list(
        `publicationState=DRAFT&categoryId=${category.id}`,
      );
      const pendings = await list(
        `publicationState=PENDING_REVIEW&categoryId=${category.id}`,
      );
      const publishedRows = await list(
        `publicationState=PUBLISHED&categoryId=${category.id}`,
      );
      const archivedRows = await list('publicationState=ARCHIVED');
      expect(drafts.some(({ id }) => id === draft.id)).toBe(true);
      expect(pendings.some(({ id }) => id === pending.id)).toBe(true);
      expect(publishedRows.some(({ id }) => id === published.id)).toBe(true);
      expect(archivedRows.some(({ id }) => id === archived.id)).toBe(true);
      expect(drafts.some(({ id }) => id === historical.id)).toBe(false);
      const oldCategoryRows = await list(`categoryId=${category.id}`);
      expect(oldCategoryRows.some(({ id }) => id === historical.id)).toBe(
        false,
      );
      const newCategoryRows = await list(
        `publicationState=DRAFT&categoryId=${otherCategory.id}`,
      );
      expect(newCategoryRows.some(({ id }) => id === historical.id)).toBe(true);
      const archivedWithCategory = await fullActor.agent.request(
        'GET',
        `/v1/staff/catalog/products?publicationState=ARCHIVED&categoryId=${category.id}`,
      );
      expect(archivedWithCategory.status).toBe(400);
      expect(archivedWithCategory.body.code).toBe('VALIDATION_ERROR');
    });

    it('CATB-13/14: permission groups and file metadata enforce both RBAC and object ownership', async () => {
      const denied = await noCatalogActor.agent.request(
        'GET',
        '/v1/staff/catalog/categories',
      );
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('FORBIDDEN');
      const category = await makeCategory(fullActor.agent);
      const product = await makeProduct(fullActor.agent, category.id);
      const deniedCases: {
        permission: string;
        method: string;
        path: string;
        body?: unknown;
      }[] = [
        {
          permission: 'catalog.references.read',
          method: 'GET',
          path: '/v1/staff/catalog/categories',
        },
        {
          permission: 'catalog.products.read',
          method: 'GET',
          path: `/v1/staff/catalog/products/${product.id}`,
        },
        {
          permission: 'catalog.products.write',
          method: 'POST',
          path: '/v1/staff/catalog/products',
          body: {
            slug: randomSlug('denied-product'),
            categoryId: category.id,
            displayName: 'Denied product create',
          },
        },
        {
          permission: 'catalog.products.submit',
          method: 'POST',
          path: `/v1/staff/catalog/products/${product.id}/submit`,
          body: { expectedVersion: product.version },
        },
        {
          permission: 'catalog.products.publish',
          method: 'POST',
          path: `/v1/staff/catalog/products/${product.id}/review`,
          body: {
            expectedVersion: product.version,
            revisionId: product.currentDraftRevisionId,
            decision: 'PUBLISH',
          },
        },
        {
          permission: 'catalog.products.archive',
          method: 'POST',
          path: `/v1/staff/catalog/products/${product.id}/archive`,
          body: { expectedVersion: product.version },
        },
        {
          permission: 'catalog.categories.write',
          method: 'POST',
          path: '/v1/staff/catalog/categories',
          body: {
            slug: randomSlug('denied-category'),
            name: 'Denied category',
          },
        },
        {
          permission: 'catalog.brands.write',
          method: 'POST',
          path: '/v1/staff/catalog/brands',
          body: { slug: randomSlug('denied-brand'), name: 'Denied brand' },
        },
        {
          permission: 'catalog.attributes.write',
          method: 'POST',
          path: '/v1/staff/catalog/attributes',
          body: {
            categoryId: category.id,
            code: `denied_${randomUUID().slice(0, 8)}`,
            label: 'Denied attribute',
            valueType: 'TEXT',
            filterable: true,
            searchable: true,
            comparable: true,
          },
        },
        {
          permission: 'catalog.products.relations.write',
          method: 'PUT',
          path: `/v1/staff/catalog/products/${product.id}/relations`,
          body: { expectedVersion: product.version, relations: [] },
        },
        {
          permission: 'catalog.products.media.write',
          method: 'PUT',
          path: `/v1/staff/catalog/products/${product.id}/media`,
          body: { expectedVersion: product.version, items: [] },
        },
        {
          permission: 'catalog.products.documents.write',
          method: 'PUT',
          path: `/v1/staff/catalog/products/${product.id}/documents`,
          body: { expectedVersion: product.version, items: [] },
        },
      ];
      for (const deniedCase of deniedCases) {
        const actor = await makeActor(
          testPermissions.filter(
            (permission) => permission !== deniedCase.permission,
          ),
          `deny-${deniedCase.permission.split('.').at(-1)}`,
        );
        const response =
          deniedCase.method === 'GET'
            ? await actor.agent.request(deniedCase.method, deniedCase.path)
            : await actor.agent.write(
                deniedCase.method,
                deniedCase.path,
                deniedCase.body,
              );
        expect(
          response.status,
          `${deniedCase.permission}: ${JSON.stringify(response.body)}`,
        ).toBe(403);
        expect(response.body.code).toBe('FORBIDDEN');
      }
      const missingFilePermission = await makeActor(
        testPermissions.filter(
          (permission) => permission !== 'files.metadata.read',
        ),
        'deny-file-metadata',
      );
      const deniedMediaMetadata = await missingFilePermission.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(deniedMediaMetadata.status).toBe(403);
      expect(deniedMediaMetadata.body.code).toBe('FORBIDDEN');
      const ownFile = await createFileVersion(fullActor.id);
      const otherFile = await createFileVersion(readOnlyActor.id);
      const unknownFileVersion = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        {
          expectedVersion: product.version,
          items: [
            {
              fileVersionId: randomUUID(),
              altText: 'Unknown file version',
              caption: null,
              sortOrder: 0,
              isPrimary: false,
            },
          ],
        },
      );
      expect(unknownFileVersion.status).toBe(404);
      expect(unknownFileVersion.body.code).toBe('FILE_NOT_ACCESSIBLE');
      const privateForeignFileVersion = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        {
          expectedVersion: product.version,
          items: [
            {
              fileVersionId: otherFile.fileVersionId,
              altText: 'Private file owned by another staff member',
              caption: null,
              sortOrder: 0,
              isPrimary: false,
            },
          ],
        },
      );
      expect(privateForeignFileVersion.status).toBe(404);
      expect(privateForeignFileVersion.body.code).toBe('FILE_NOT_ACCESSIBLE');
      const metadata = {
        expectedVersion: product.version,
        items: [
          {
            fileVersionId: ownFile.fileVersionId,
            altText: 'Front view',
            caption: null,
            sortOrder: 0,
            isPrimary: true,
          },
        ],
      };
      const attached = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        metadata,
      );
      expect(attached.status).toBe(200);
      const current = await getProduct(fullActor.agent, product.id);
      const visible = await fullActor.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(visible.status).toBe(200);
      expect(JSON.stringify(visible.body)).not.toMatch(
        /storageKey|downloadUrl|fileUrl|storage\/|\/files\//i,
      );
      expect((visible.body.data as JsonRecord[])[0]?.fileVersionId).toBe(
        ownFile.fileVersionId,
      );

      const unauthorizedMetadataActor = await makeActor(
        ['catalog.products.read', 'catalog.products.media.write'],
        'no-file-permission',
      );
      const noFileRead = await unauthorizedMetadataActor.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(noFileRead.status).toBe(403);
      const foreign = await unauthorizedMetadataActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        {
          expectedVersion: current.version,
          items: [
            {
              fileVersionId: otherFile.fileVersionId,
              altText: 'Foreign file',
              caption: null,
              sortOrder: 0,
              isPrimary: false,
            },
          ],
        },
      );
      expect(foreign.status).toBe(403);
      const readOnlyForeign = await readOnlyActor.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      const foreignMetadataActor = await makeActor(
        ['catalog.products.read', 'files.metadata.read'],
        'foreign-file-reader',
      );
      const unreadableForeign = await foreignMetadataActor.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(readOnlyForeign.status).toBe(403);
      expect(unreadableForeign.status).toBe(404);
      expect(unreadableForeign.body.code).toBe('FILE_NOT_ACCESSIBLE');

      const internalFile = await createFileVersion(fullActor.id, 'INTERNAL');
      const sellerId = randomUUID();
      await db!.sellerLegalEntity.create({
        data: {
          id: sellerId,
          displayName: `Runtime seller ${sellerId.slice(0, 8)}`,
          kind: 'OOO',
          state: 'DRAFT',
        },
      });
      await db!.fileLink.create({
        data: {
          id: randomUUID(),
          fileObjectId: internalFile.fileObjectId,
          fileVersionId: internalFile.fileVersionId,
          sellerLegalEntityId: sellerId,
          visibility: 'INTERNAL',
          createdByUserId: fullActor.id,
        },
      });
      const internalAttached = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${product.id}/media`,
        {
          expectedVersion: current.version,
          items: [
            {
              fileVersionId: internalFile.fileVersionId,
              altText: 'Linked internal image',
              caption: null,
              sortOrder: 0,
              isPrimary: true,
            },
          ],
        },
      );
      expect(internalAttached.status).toBe(200);
      const withoutSellerRead = await foreignMetadataActor.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(withoutSellerRead.status).toBe(404);
      expect(withoutSellerRead.body.code).toBe('FILE_NOT_ACCESSIBLE');
      const linkedReader = await makeActor(
        ['catalog.products.read', 'files.metadata.read', 'sellers.read'],
        'internal-linked-reader',
      );
      const withSellerRead = await linkedReader.agent.request(
        'GET',
        `/v1/staff/catalog/products/${product.id}/media`,
      );
      expect(withSellerRead.status).toBe(200);
      expect((withSellerRead.body.data as JsonRecord[])[0]?.fileVersionId).toBe(
        internalFile.fileVersionId,
      );
    });

    it('CATB-19: simultaneous draft writers serialize through the product root and leave one complete revision', async () => {
      const category = await makeCategory(fullActor.agent);
      const product = await makeProduct(fullActor.agent, category.id);
      const secondWriter = await makeActor(testPermissions, 'product-race');
      const current = await getProduct(fullActor.agent, product.id);
      const baseRevisionId = record(current.editorRevision).id as string;
      const path = `/v1/staff/catalog/products/${product.id}`;
      const barrier = installRequestBarrier(path);
      const csrf = await fullActor.agent.csrf();
      const secondCsrf = await secondWriter.agent.csrf();
      const writes = Promise.all([
        secondWriter.agent.request(
          'PATCH',
          path,
          {
            expectedVersion: current.version,
            baseRevisionId,
            summary: 'writer one',
          },
          { csrf: secondCsrf },
        ),
        fullActor.agent.request(
          'PATCH',
          path,
          {
            expectedVersion: current.version,
            baseRevisionId,
            description: 'writer two',
          },
          { csrf },
        ),
      ]);
      await barrier.arrived;
      const results = await writes;
      expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(results.find(({ status }) => status === 409)?.body.code).toBe(
        'VERSION_CONFLICT',
      );
      const after = await getProduct(fullActor.agent, product.id);
      expect(after.version).toBe(current.version + 1);
      expect(after.revisionHistory).toHaveLength(2);
    });

    it('CATB-34: relation and publication operations serialize with target archive and republish', async () => {
      const category = await makeCategory(fullActor.agent);

      const archivedTarget = await makeProduct(fullActor.agent, category.id);
      const publishedTarget = await publishProduct(
        fullActor.agent,
        archivedTarget,
      );
      const targetRevisionId = publishedTarget.publishedRevisionId!;
      const relationSource = await makeProduct(fullActor.agent, category.id);
      const relationWriter = await makeActor(
        testPermissions,
        'relation-target-race-writer',
      );
      const targetArchiver = await makeActor(
        testPermissions,
        'relation-target-race-archiver',
      );
      const relationSourceBefore = await getProduct(
        fullActor.agent,
        relationSource.id,
      );
      const [relationResult, archiveResult] =
        await raceProductOperationsAgainstTargetLock(
          archivedTarget.id,
          () =>
            relationWriter.agent.write(
              'PUT',
              `/v1/staff/catalog/products/${relationSource.id}/relations`,
              {
                expectedVersion: relationSourceBefore.version,
                relations: [
                  {
                    targetProductId: archivedTarget.id,
                    targetRevisionId,
                    relationType: 'ACCESSORY',
                    sortOrder: 0,
                  },
                ],
              },
            ),
          () =>
            targetArchiver.agent.write(
              'POST',
              `/v1/staff/catalog/products/${archivedTarget.id}/archive`,
              { expectedVersion: publishedTarget.version },
            ),
        );
      expect(relationResult.status, JSON.stringify(relationResult.body)).toBe(
        200,
      );
      expect(archiveResult.status, JSON.stringify(archiveResult.body)).toBe(
        200,
      );
      const persistedRelation = await db!.productRelation.findFirstOrThrow({
        where: {
          sourceRevision: { productId: relationSource.id },
          targetProductId: archivedTarget.id,
        },
      });
      expect(persistedRelation.targetRevisionId).toBe(targetRevisionId);
      expect(
        (
          await db!.catalogProduct.findUniqueOrThrow({
            where: { id: archivedTarget.id },
          })
        ).publicationState,
      ).toBe('ARCHIVED');
      const staleSubmit = await submitProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, relationSource.id),
      );
      expect(staleSubmit.status).toBe(409);
      expect(staleSubmit.body.code).toBe('REFERENCE_IN_USE');

      const republishedTarget = await makeProduct(fullActor.agent, category.id);
      const targetV1 = await publishProduct(fullActor.agent, republishedTarget);
      const sourceForRepublishRace = await makeProduct(
        fullActor.agent,
        category.id,
      );
      const relationSetup = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${sourceForRepublishRace.id}/relations`,
        {
          expectedVersion: sourceForRepublishRace.version,
          relations: [
            {
              targetProductId: republishedTarget.id,
              targetRevisionId: targetV1.publishedRevisionId,
              relationType: 'ACCESSORY',
              sortOrder: 0,
            },
          ],
        },
      );
      expect(relationSetup.status, JSON.stringify(relationSetup.body)).toBe(
        200,
      );
      const sourceBeforeSubmit = await getProduct(
        fullActor.agent,
        sourceForRepublishRace.id,
      );
      const targetEditor = await makeActor(
        testPermissions,
        'target-republish-race-editor',
      );
      const sourceSubmitter = await makeActor(
        testPermissions,
        'source-republish-race-submitter',
      );
      const [sourceSubmit, targetDraft] =
        await raceProductOperationsAgainstTargetLock(
          republishedTarget.id,
          () => submitProduct(sourceSubmitter.agent, sourceBeforeSubmit),
          () =>
            targetEditor.agent.write(
              'PATCH',
              `/v1/staff/catalog/products/${republishedTarget.id}`,
              {
                expectedVersion: targetV1.version,
                baseRevisionId: targetV1.publishedRevisionId,
                summary:
                  'Concurrent target republish invalidates exact relation.',
              },
            ),
        );
      expect(sourceSubmit.status, JSON.stringify(sourceSubmit.body)).toBe(200);
      expect(targetDraft.status, JSON.stringify(targetDraft.body)).toBe(200);
      const targetV2 = await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, republishedTarget.id),
      );
      expect(targetV2.publishedRevisionId).not.toBe(
        targetV1.publishedRevisionId,
      );
      const rejectedStalePublish = await reviewPendingProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, sourceForRepublishRace.id),
        'PUBLISH',
      );
      expect(rejectedStalePublish.status).toBe(409);
      expect(rejectedStalePublish.body.code).toBe('REFERENCE_IN_USE');
      const sourceAfterRejection = await getProduct(
        fullActor.agent,
        sourceForRepublishRace.id,
      );
      expect(sourceAfterRejection.publishedRevisionId).toBeNull();
      const notPublic = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: sourceForRepublishRace.id } })).slug}`,
      );
      expect(notPublic.status).toBe(404);

      const archiveReviewTarget = await makeProduct(
        fullActor.agent,
        category.id,
      );
      const archiveReviewTargetPublished = await publishProduct(
        fullActor.agent,
        archiveReviewTarget,
      );
      const archiveReviewSource = await makeProduct(
        fullActor.agent,
        category.id,
      );
      const archiveReviewRelation = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${archiveReviewSource.id}/relations`,
        {
          expectedVersion: archiveReviewSource.version,
          relations: [
            {
              targetProductId: archiveReviewTarget.id,
              targetRevisionId:
                archiveReviewTargetPublished.publishedRevisionId,
              relationType: 'ACCESSORY',
              sortOrder: 0,
            },
          ],
        },
      );
      expect(
        archiveReviewRelation.status,
        JSON.stringify(archiveReviewRelation.body),
      ).toBe(200);
      const archiveReviewPending = await submitProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, archiveReviewSource.id),
      );
      expect(archiveReviewPending.status).toBe(200);
      const archiveReviewActor = await makeActor(
        testPermissions,
        'source-publish-target-archive-reviewer',
      );
      const archiveTargetActor = await makeActor(
        testPermissions,
        'target-archive-during-review',
      );
      const [sourcePublishedBeforeArchive, targetArchived] =
        await raceProductOperationsAgainstTargetLock(
          archiveReviewTarget.id,
          async () =>
            reviewPendingProduct(
              archiveReviewActor.agent,
              await getProduct(
                archiveReviewActor.agent,
                archiveReviewSource.id,
              ),
              'PUBLISH',
            ),
          () =>
            archiveTargetActor.agent.write(
              'POST',
              `/v1/staff/catalog/products/${archiveReviewTarget.id}/archive`,
              { expectedVersion: archiveReviewTargetPublished.version },
            ),
        );
      expect(
        sourcePublishedBeforeArchive.status,
        JSON.stringify(sourcePublishedBeforeArchive.body),
      ).toBe(200);
      expect(targetArchived.status, JSON.stringify(targetArchived.body)).toBe(
        200,
      );
      const archiveReviewPublic = await archiveReviewActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: archiveReviewSource.id } })).slug}`,
      );
      expect(archiveReviewPublic.status).toBe(200);
      expect(data(archiveReviewPublic).relations).toEqual([]);

      const raceRepublishTarget = await makeProduct(
        fullActor.agent,
        category.id,
      );
      const raceRepublishTargetV1 = await publishProduct(
        fullActor.agent,
        raceRepublishTarget,
      );
      const targetSecondDraft = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${raceRepublishTarget.id}`,
        {
          expectedVersion: raceRepublishTargetV1.version,
          baseRevisionId: raceRepublishTargetV1.publishedRevisionId,
          summary: 'Target republish race draft.',
        },
      );
      expect(targetSecondDraft.status).toBe(200);
      const targetPendingReview = await submitProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, raceRepublishTarget.id),
      );
      expect(targetPendingReview.status).toBe(200);
      const republishReviewSource = await makeProduct(
        fullActor.agent,
        category.id,
      );
      const republishReviewRelation = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${republishReviewSource.id}/relations`,
        {
          expectedVersion: republishReviewSource.version,
          relations: [
            {
              targetProductId: raceRepublishTarget.id,
              targetRevisionId: raceRepublishTargetV1.publishedRevisionId,
              relationType: 'ACCESSORY',
              sortOrder: 0,
            },
          ],
        },
      );
      expect(
        republishReviewRelation.status,
        JSON.stringify(republishReviewRelation.body),
      ).toBe(200);
      const sourcePendingReview = await submitProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, republishReviewSource.id),
      );
      expect(sourcePendingReview.status).toBe(200);
      const sourceReviewActor = await makeActor(
        testPermissions,
        'source-publish-target-republish-reviewer',
      );
      const targetReviewActor = await makeActor(
        testPermissions,
        'target-republish-during-review',
      );
      const [sourcePublishedBeforeRepublish, targetRepublished] =
        await raceProductOperationsAgainstTargetLock(
          raceRepublishTarget.id,
          async () =>
            reviewPendingProduct(
              sourceReviewActor.agent,
              await getProduct(
                sourceReviewActor.agent,
                republishReviewSource.id,
              ),
              'PUBLISH',
            ),
          async () =>
            reviewPendingProduct(
              targetReviewActor.agent,
              await getProduct(targetReviewActor.agent, raceRepublishTarget.id),
              'PUBLISH',
            ),
        );
      expect(
        sourcePublishedBeforeRepublish.status,
        JSON.stringify(sourcePublishedBeforeRepublish.body),
      ).toBe(200);
      expect(
        targetRepublished.status,
        JSON.stringify(targetRepublished.body),
      ).toBe(200);
      expect(targetRepublished.body.data).toBeTruthy();
      const finalTarget = await getProduct(
        fullActor.agent,
        raceRepublishTarget.id,
      );
      expect(finalTarget.publishedRevisionId).not.toBe(
        raceRepublishTargetV1.publishedRevisionId,
      );
      const republishReviewPublic = await sourceReviewActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: republishReviewSource.id } })).slug}`,
      );
      expect(republishReviewPublic.status).toBe(200);
      expect(data(republishReviewPublic).relations).toEqual([]);
    });

    it('CATB-32/33: reference creation wins its observed row lock before archive and the archive rechecks usage', async () => {
      const parent = await makeCategory(fullActor.agent);
      const archiveActor = await makeActor(testPermissions, 'parent-archive');
      const blocker = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-parent-race-blocker',
      });
      const observer = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-parent-race-observer',
      });
      await Promise.all([blocker.connect(), observer.connect()]);
      let transactionOpen = false;
      let childCreate: Promise<ApiResult> | undefined;
      let archive: Promise<ApiResult> | undefined;
      try {
        await blocker.query('BEGIN');
        transactionOpen = true;
        await blocker.query(
          'SELECT id FROM category WHERE id=$1::uuid FOR UPDATE',
          [parent.id],
        );
        const blockerPid = Number(
          (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        );
        childCreate = fullActor.agent.write(
          'POST',
          '/v1/staff/catalog/categories',
          {
            slug: randomSlug('child'),
            name: 'Concurrent child',
            parentId: parent.id,
          },
        );
        const childPid = await waitUntilBlocked(
          observer,
          blockerPid,
          'FOR UPDATE',
        );
        archive = archiveActor.agent.write(
          'POST',
          `/v1/staff/catalog/categories/${parent.id}/archive`,
          { expectedVersion: parent.version },
        );
        await waitUntilBlocked(observer, childPid, 'pg_advisory_xact_lock');
        await blocker.query('COMMIT');
        transactionOpen = false;
        const [created, archived] = await Promise.all([childCreate, archive]);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        expect(archived.status).toBe(409);
        expect(archived.body.code).toBe('REFERENCE_IN_USE');
        const activeChildren = await db!.category.count({
          where: { parentId: parent.id, state: 'ACTIVE' },
        });
        expect(activeChildren).toBe(1);
      } finally {
        if (transactionOpen)
          await blocker.query('ROLLBACK').catch(() => undefined);
        await Promise.allSettled(
          [childCreate, archive].filter(
            (request): request is Promise<ApiResult> => request !== undefined,
          ),
        );
        await Promise.allSettled([blocker.end(), observer.end()]);
      }

      const reparentTarget = await makeCategory(fullActor.agent);
      const formerParent = await makeCategory(fullActor.agent);
      const childToReparent = await makeCategory(fullActor.agent, {
        parentId: formerParent.id,
      });
      const reparentActor = await makeActor(
        testPermissions,
        'reparent-archive-race-writer',
      );
      const reparentArchiveActor = await makeActor(
        testPermissions,
        'reparent-archive-race-archiver',
      );
      const reparentBlocker = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-reparent-archive-blocker',
      });
      const reparentObserver = new Client({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
        application_name: 'r1-004b-category-reparent-archive-observer',
      });
      await Promise.all([
        reparentBlocker.connect(),
        reparentObserver.connect(),
      ]);
      let reparentTransactionOpen = false;
      let reparentRequest: Promise<ApiResult> | undefined;
      let reparentArchive: Promise<ApiResult> | undefined;
      try {
        await reparentBlocker.query('BEGIN');
        reparentTransactionOpen = true;
        await reparentBlocker.query(
          'SELECT pg_advisory_xact_lock(1398031445,3)',
        );
        const treeLockBlockerPid = Number(
          (await reparentBlocker.query('SELECT pg_backend_pid() AS pid'))
            .rows[0].pid,
        );
        reparentRequest = reparentActor.agent.write(
          'PATCH',
          `/v1/staff/catalog/categories/${childToReparent.id}`,
          {
            expectedVersion: childToReparent.version,
            parentId: reparentTarget.id,
          },
        );
        const reparentPid = await waitUntilBlocked(
          reparentObserver,
          treeLockBlockerPid,
          'pg_advisory_xact_lock',
        );
        reparentArchive = reparentArchiveActor.agent.write(
          'POST',
          `/v1/staff/catalog/categories/${reparentTarget.id}/archive`,
          { expectedVersion: reparentTarget.version },
        );
        await waitUntilBlocked(
          reparentObserver,
          reparentPid,
          'pg_advisory_xact_lock',
        );
        await reparentBlocker.query('COMMIT');
        reparentTransactionOpen = false;
        const [reparented, archived] = await Promise.all([
          reparentRequest,
          reparentArchive,
        ]);
        expect(reparented.status, JSON.stringify(reparented.body)).toBe(200);
        expect(archived.status).toBe(409);
        expect(archived.body.code).toBe('REFERENCE_IN_USE');
        expect(
          (
            await db!.category.findUniqueOrThrow({
              where: { id: reparentTarget.id },
            })
          ).state,
        ).toBe('ACTIVE');
        expect(
          (
            await db!.category.findUniqueOrThrow({
              where: { id: childToReparent.id },
            })
          ).parentId,
        ).toBe(reparentTarget.id);
      } finally {
        if (reparentTransactionOpen)
          await reparentBlocker.query('ROLLBACK').catch(() => undefined);
        await Promise.allSettled(
          [reparentRequest, reparentArchive].filter(
            (request): request is Promise<ApiResult> => request !== undefined,
          ),
        );
        await Promise.allSettled([
          reparentBlocker.end(),
          reparentObserver.end(),
        ]);
      }

      const category = await makeCategory(fullActor.agent);
      const brand = await makeBrand(fullActor.agent);
      const referenceArchiveActor = await makeActor(
        testPermissions,
        'reference-archive',
      );
      const attribute = await makeAttribute(
        fullActor.agent,
        category.id,
        'race_attribute',
        'TEXT',
      );
      await assertReferenceUsageRace({
        table: 'category',
        referenceId: category.id,
        create: () =>
          fullActor.agent.write('POST', '/v1/staff/catalog/products', {
            slug: randomSlug('race-category-product'),
            categoryId: category.id,
            displayName: 'Category usage race',
          }),
        archive: () =>
          referenceArchiveActor.agent.write(
            'POST',
            `/v1/staff/catalog/categories/${category.id}/archive`,
            { expectedVersion: category.version },
          ),
      });
      await assertReferenceUsageRace({
        table: 'brand',
        referenceId: brand.id,
        create: () =>
          fullActor.agent.write('POST', '/v1/staff/catalog/products', {
            slug: randomSlug('race-brand-product'),
            categoryId: category.id,
            brandId: brand.id,
            displayName: 'Brand usage race',
          }),
        archive: () =>
          referenceArchiveActor.agent.write(
            'POST',
            `/v1/staff/catalog/brands/${brand.id}/archive`,
            { expectedVersion: brand.version },
          ),
      });
      await assertReferenceUsageRace({
        table: 'attribute_definition',
        referenceId: attribute.id,
        create: () =>
          fullActor.agent.write('POST', '/v1/staff/catalog/products', {
            slug: randomSlug('race-attribute-product'),
            categoryId: category.id,
            displayName: 'Attribute usage race',
            attributes: [
              {
                attributeDefinitionId: attribute.id,
                valueType: 'TEXT',
                value: 'concurrent',
              },
            ],
          }),
        archive: () =>
          referenceArchiveActor.agent.write(
            'POST',
            `/v1/staff/catalog/attributes/${attribute.id}/archive`,
            { expectedVersion: attribute.version },
          ),
      });
    });

    it('CATB-16/17/18/20/21/30/31/36: publication gates, self-review, audit rollback, immutable history, and terminal archive', async () => {
      const category = await makeCategory(fullActor.agent);
      const product = await makeProduct(fullActor.agent, category.id, {
        manufacturerName: 'Original maker',
        originalPartNumber: 'PART-001',
        modification: 'A',
      });
      const pendingOnly = await makeActor(
        ['catalog.products.submit', 'catalog.products.read'],
        'submit-only',
      );
      const submit = await submitProduct(pendingOnly.agent, product);
      expect(submit.status).toBe(200);
      const pending = await getProduct(fullActor.agent, product.id);
      expect(pending.publishedRevisionId).toBeNull();
      const unpublished = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: product.id } })).slug}`,
      );
      expect(unpublished.status).toBe(404);
      const deniedReview = await pendingOnly.agent.write(
        'POST',
        `/v1/staff/catalog/products/${product.id}/review`,
        {
          expectedVersion: pending.version,
          revisionId: pending.pendingRevisionId,
          decision: 'PUBLISH',
        },
      );
      expect(deniedReview.status).toBe(403);

      const firstPublish = await reviewPendingProduct(
        fullActor.agent,
        pending,
        'PUBLISH',
      );
      expect(firstPublish.status).toBe(200);
      const published = await getProduct(fullActor.agent, product.id);
      expect(published.currentDraftRevisionId).toBeNull();
      expect(published.publishedRevisionId).toBe(pending.pendingRevisionId);
      const publicBefore = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: product.id } })).slug}`,
      );
      expect(publicBefore.status).toBe(200);

      const baseRevisionId = published.publishedRevisionId!;
      const secondDraft = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${product.id}`,
        {
          expectedVersion: published.version,
          baseRevisionId,
          summary: 'A new immutable revision',
        },
      );
      expect(secondDraft.status).toBe(200);
      const afterDraft = await getProduct(fullActor.agent, product.id);
      expect(afterDraft.publishedRevisionId).toBe(baseRevisionId);
      const publicStillFirst = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: product.id } })).slug}`,
      );
      expect(data(publicStillFirst).summary).toBe(data(publicBefore).summary);
      const secondPublished = await publishProduct(fullActor.agent, afterDraft);
      expect(secondPublished.publishedRevisionId).not.toBe(baseRevisionId);

      const rejectedDraft = await makeProduct(fullActor.agent, category.id);
      const submitted = await submitProduct(fullActor.agent, rejectedDraft);
      expect(submitted.status).toBe(200);
      const pendingReject = await getProduct(fullActor.agent, rejectedDraft.id);
      const rejected = await reviewPendingProduct(
        fullActor.agent,
        pendingReject,
        'REJECT',
        'Rejected in the isolated runtime test.',
      );
      expect(rejected.status).toBe(200);
      const rejectHistory = await getProduct(fullActor.agent, rejectedDraft.id);
      const rejectedRevision = rejectHistory.revisionHistory!.find(
        (revision) => revision.state === 'REJECTED',
      );
      expect(rejectedRevision?.decisionReason).toBe(
        'Rejected in the isolated runtime test.',
      );
      const corrected = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${rejectedDraft.id}`,
        {
          expectedVersion: rejectHistory.version,
          baseRevisionId: rejectedRevision!.id,
          displayName: 'Corrected after rejection',
        },
      );
      expect(corrected.status).toBe(200);
      const correctedProduct = await getProduct(
        fullActor.agent,
        rejectedDraft.id,
      );
      expect(correctedProduct.revisionHistory).toHaveLength(2);

      const auditFailureProduct = await makeProduct(
        fullActor.agent,
        category.id,
      );
      expect(
        (await submitProduct(fullActor.agent, auditFailureProduct)).status,
      ).toBe(200);
      const auditFailureBefore = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: auditFailureProduct.id },
      });
      const auditFailureRevisionBefore =
        await db!.catalogProductRevision.findUniqueOrThrow({
          where: { id: auditFailureBefore.pendingRevisionId! },
        });
      const auditSuccessBefore = await db!.auditEvent.count({
        where: {
          action: 'catalog.product.reviewed',
          outcome: 'SUCCESS',
          entityId: auditFailureBefore.pendingRevisionId!,
        },
      });

      const triggerToken = randomUUID().replaceAll('-', '');
      const functionName = `r1_004b_reject_${triggerToken}`;
      const triggerName = `r1_004b_audit_${triggerToken}`;
      await ownerPg!.query(`
      CREATE FUNCTION public.${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='catalog.product.reviewed' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'test-only catalog audit rejection';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
      await ownerPg!.query(
        `CREATE TRIGGER ${triggerName} BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION public.${functionName}()`,
      );
      try {
        const failedMutation = await reviewPendingProduct(
          fullActor.agent,
          auditFailureProduct,
          'PUBLISH',
        );
        expect(failedMutation.status).toBe(503);
        expect(failedMutation.body.code).toBe('AUDIT_UNAVAILABLE');
        expect(
          await db!.catalogProduct.findUniqueOrThrow({
            where: { id: auditFailureProduct.id },
          }),
        ).toEqual(auditFailureBefore);
        expect(
          await db!.catalogProductRevision.findUniqueOrThrow({
            where: { id: auditFailureBefore.pendingRevisionId! },
          }),
        ).toEqual(auditFailureRevisionBefore);
        expect(
          await db!.auditEvent.count({
            where: {
              action: 'catalog.product.reviewed',
              outcome: 'SUCCESS',
              entityId: auditFailureBefore.pendingRevisionId!,
            },
          }),
        ).toBe(auditSuccessBefore);
        const notPublished = await fullActor.agent.request(
          'GET',
          `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: auditFailureProduct.id } })).slug}`,
        );
        expect(notPublished.status).toBe(404);
      } finally {
        await ownerPg!.query(
          `DROP TRIGGER IF EXISTS ${triggerName} ON audit_event`,
        );
        await ownerPg!.query(
          `DROP FUNCTION IF EXISTS public.${functionName}()`,
        );
      }
      const successfulRetry = await reviewPendingProduct(
        fullActor.agent,
        auditFailureProduct,
        'PUBLISH',
      );
      expect(successfulRetry.status).toBe(200);

      const pendingArchive = await makeProduct(fullActor.agent, category.id);
      const pendingSubmit = await submitProduct(
        fullActor.agent,
        pendingArchive,
      );
      expect(pendingSubmit.status).toBe(200);
      const pendingState = await getProduct(fullActor.agent, pendingArchive.id);
      const archivedPending = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/products/${pendingArchive.id}/archive`,
        { expectedVersion: pendingState.version },
      );
      expect(archivedPending.status).toBe(200);
      const archivedState = await getProduct(
        fullActor.agent,
        pendingArchive.id,
      );
      expect(archivedState.publicationState).toBe('ARCHIVED');
      expect(archivedState.currentDraftRevisionId).toBeNull();
      expect(archivedState.pendingRevisionId).toBeNull();
      expect(archivedState.publishedRevisionId).toBeNull();
      const withdrawn = archivedState.revisionHistory!.find(
        (revision) => revision.state === 'WITHDRAWN',
      );
      expect(withdrawn).toBeTruthy();
      const publicArchived = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: pendingArchive.id } })).slug}`,
      );
      expect(publicArchived.status).toBe(404);
    });

    if (relationBrowserRequested)
      it('M2-RELATIONS: actual editor and separate reviewer browser, native API/PG pins, stale conflict and read-only denial', async () => {
        const { withM2RelationsBrowser } =
          await import('./fixtures/m2-relations-ui.js');
        const category = await makeCategory(fullActor.agent);
        const prefix = randomSlug('relations-ui');
        const sourceSku = prefix + '-source';
        const targetSlug = prefix + '-target';
        const target = await publishProduct(
          fullActor.agent,
          await makeProduct(fullActor.agent, category.id, {
            slug: targetSlug,
            originalPartNumber: targetSlug,
          }),
        );
        const source = await makeProduct(fullActor.agent, category.id, {
          slug: sourceSku,
          originalPartNumber: sourceSku,
        });
        const readerSku = prefix + '-reader';
        const readerDraft = await makeProduct(fullActor.agent, category.id, {
          slug: readerSku,
          originalPartNumber: readerSku,
        });
        const editor = await makeActor(
          [
            'catalog.products.read',
            'catalog.products.relations.write',
            'catalog.products.submit',
          ],
          'relations-ui-editor',
        );
        const reviewer = await makeActor(
          ['catalog.products.read', 'catalog.products.publish'],
          'relations-ui-reviewer',
        );
        expect(editor.id).not.toBe(reviewer.id);
        const originalSource = await getProduct(editor.agent, source.id);
        const initialDraft = originalSource.currentDraftRevisionId!;
        expect(initialDraft).toEqual(expect.any(String));
        const noWrite = await readOnlyActor.agent.write(
          'PUT',
          `/v1/staff/catalog/products/${readerDraft.id}/relations`,
          { expectedVersion: readerDraft.version, relations: [] },
        );
        expect(noWrite.status).toBe(403);
        expect(
          (
            await readOnlyActor.agent.request(
              'GET',
              `/v1/staff/catalog/products/${readerDraft.id}/relations`,
            )
          ).status,
        ).toBe(200);
        async function republish(current: Product, summary: string) {
          const update = await fullActor.agent.write(
            'PATCH',
            `/v1/staff/catalog/products/${current.id}`,
            {
              expectedVersion: current.version,
              baseRevisionId: current.publishedRevisionId,
              summary,
            },
          );
          expect(update.status, JSON.stringify(update.body)).toBe(200);
          return publishProduct(
            fullActor.agent,
            await getProduct(fullActor.agent, current.id),
          );
        }
        const relationAudit = () =>
          db!.auditEvent.count({
            where: {
              action: 'catalog.product.relations.changed',
              actorUserId: editor.id,
              outcome: 'SUCCESS',
            },
          });
        const beforeAudit = await relationAudit();
        const relationPath = `/v1/staff/catalog/products/${source.id}/relations`;
        let currentTarget = target;
        let savedRevision = '';
        await withM2RelationsBrowser(
          apiUrl,
          process.env.M2_RELATIONS_BROWSER_ORIGIN!,
          async (open) => {
            const readerPage = await open(
              readOnlyActor.email,
              readOnlyActor.password,
              readerSku,
            );
            expect(
              await readerPage
                .getByRole('button', { name: 'Сохранить связи в черновике' })
                .count(),
            ).toBe(0);
            expect(
              await readerPage
                .getByText('Аксессуары и совместимое оборудование черновика', {
                  exact: true,
                })
                .count(),
            ).toBe(0);
            await readerPage.close();
            const editorPage = await open(
              editor.email,
              editor.password,
              sourceSku,
            );
            const button = (name: string) =>
              editorPage.getByRole('button', { name, exact: true });
            const choose = async (
              revisionId: string,
              type: 'ACCESSORY' | 'COMPATIBLE_EQUIPMENT',
            ) => {
              await editorPage
                .getByLabel('Опубликованный товар и редакция')
                .selectOption(target.id + ':' + revisionId);
              await editorPage
                .getByLabel('Тип ручной связи')
                .selectOption(type);
              await button('Добавить связь').click();
            };
            await button('Сохранить связи в черновике').waitFor();
            await choose(target.publishedRevisionId!, 'ACCESSORY');
            expect(await button('Отправить на проверку').isEnabled()).toBe(
              false,
            );
            currentTarget = await republish(
              target,
              'Target republished while editor form retains its old exact pin.',
            );
            expect(currentTarget.publishedRevisionId).not.toBe(
              target.publishedRevisionId,
            );
            const staleResponse = editorPage.waitForResponse(
              (r) =>
                new URL(r.url()).pathname === relationPath &&
                r.request().method() === 'PUT',
            );
            await button('Сохранить связи в черновике').click();
            const stale = await staleResponse;
            expect(stale.status()).toBe(409);
            expect((await stale.json()).code).toBe('REFERENCE_IN_USE');
            await editorPage
              .getByText(/Конфликт версий или состояния\. Ваш ввод сохранён/)
              .waitFor();
            expect(
              await editorPage
                .getByText(target.publishedRevisionId!, { exact: true })
                .count(),
            ).toBeGreaterThan(0);
            expect(
              await button('Сохранить связи в черновике').isEnabled(),
            ).toBe(false);
            const afterConflict = await getProduct(editor.agent, source.id);
            expect(afterConflict.version).toBe(originalSource.version);
            expect(afterConflict.currentDraftRevisionId).toBe(initialDraft);
            expect(await relationAudit()).toBe(beforeAudit);
            expect(
              await db!.productRelation.count({
                where: { sourceRevisionId: initialDraft },
              }),
            ).toBe(0);
            await button('Обновить карточку').click();
            const discard = button(
              'Сбросить правки и открыть актуальную редакцию',
            );
            await discard.waitFor();
            editorPage.once('dialog', (dialog) => dialog.accept());
            await discard.click();
            await button('Сохранить связи в черновике').waitFor();
            await choose(
              currentTarget.publishedRevisionId!,
              'COMPATIBLE_EQUIPMENT',
            );
            const writeResponse = editorPage.waitForResponse(
              (r) =>
                new URL(r.url()).pathname === relationPath &&
                r.request().method() === 'PUT',
            );
            await button('Сохранить связи в черновике').click();
            const saved = await writeResponse;
            expect(saved.status()).toBe(200);
            expect((await saved.json()).data).toEqual({
              id: source.id,
              version: originalSource.version + 1,
            });
            await editorPage
              .getByText('Ручные связи сохранены в черновике.', { exact: true })
              .waitFor();
            await button('Сохранить связи в черновике').waitFor();
            const current = await getProduct(editor.agent, source.id);
            savedRevision = current.currentDraftRevisionId!;
            expect(savedRevision).not.toBe(initialDraft);
            expect(current.publishedRevisionId).toBeNull();
            const persisted = await db!.productRelation.findMany({
              where: { sourceRevisionId: savedRevision },
            });
            expect(persisted).toHaveLength(1);
            expect(persisted[0]).toMatchObject({
              targetProductId: target.id,
              targetRevisionId: currentTarget.publishedRevisionId,
              relationType: 'COMPATIBLE_EQUIPMENT',
              sortOrder: 0,
            });
            expect(
              await db!.productRelation.count({
                where: { sourceRevisionId: initialDraft },
              }),
            ).toBe(0);
            expect(
              await db!.catalogProductRevision.findUniqueOrThrow({
                where: { id: savedRevision },
              }),
            ).toMatchObject({ createdByUserId: editor.id, state: 'DRAFT' });
            expect(await relationAudit()).toBe(beforeAudit + 1);
            expect(
              await db!.auditEvent.count({
                where: {
                  action: 'catalog.product.relations.changed',
                  actorUserId: editor.id,
                  outcome: 'SUCCESS',
                  entityId: savedRevision,
                },
              }),
            ).toBe(1);
            const submittedResponse = editorPage.waitForResponse(
              (r) =>
                new URL(r.url()).pathname ===
                  `/v1/staff/catalog/products/${source.id}/submit` &&
                r.request().method() === 'POST',
            );
            await button('Отправить на проверку').click();
            expect((await submittedResponse).status()).toBe(200);
            await editorPage
              .getByText('Редакция отправлена на проверку.', { exact: true })
              .waitFor();
            expect(
              await editorPage
                .getByRole('button', { name: /Опубликовать редакцию/ })
                .count(),
            ).toBe(0);
            const pending = await getProduct(editor.agent, source.id);
            expect(pending.pendingRevisionId).toBe(savedRevision);
            expect(
              (
                await editor.agent.write(
                  'POST',
                  `/v1/staff/catalog/products/${source.id}/review`,
                  {
                    expectedVersion: pending.version,
                    revisionId: savedRevision,
                    decision: 'PUBLISH',
                  },
                )
              ).status,
            ).toBe(403);
            await editorPage.close();
            const reviewerPage = await open(
              reviewer.email,
              reviewer.password,
              sourceSku,
            );
            const publish = reviewerPage.getByRole('button', {
              name: /Опубликовать редакцию/,
            });
            const publishedResponse = reviewerPage.waitForResponse(
              (r) =>
                new URL(r.url()).pathname ===
                  `/v1/staff/catalog/products/${source.id}/review` &&
                r.request().method() === 'POST',
            );
            await publish.click();
            expect((await publishedResponse).status()).toBe(200);
            await reviewerPage
              .getByText('Редакция опубликована.', { exact: true })
              .waitFor();
            expect(
              await db!.catalogProductRevision.findUniqueOrThrow({
                where: { id: savedRevision },
              }),
            ).toMatchObject({
              state: 'PUBLISHED',
              createdByUserId: editor.id,
              decidedByUserId: reviewer.id,
            });
            await reviewerPage.close();
          },
        );
        const guest = new StaffAgent();
        guest.baseUrl = apiUrl;
        const publicSource = await guest.request(
          'GET',
          `/v1/public/catalog/products/${sourceSku}`,
        );
        expect(publicSource.status).toBe(200);
        expect(data(publicSource).relations as JsonRecord[]).toEqual([
          expect.objectContaining({
            relationType: 'COMPATIBLE_EQUIPMENT',
            target: expect.objectContaining({ slug: targetSlug }),
          }),
        ]);
        await republish(
          currentTarget,
          'Second target republish hides rather than retargeting the old published relation.',
        );
        const stalePublic = await guest.request(
          'GET',
          `/v1/public/catalog/products/${sourceSku}`,
        );
        expect(stalePublic.status).toBe(200);
        expect(data(stalePublic).relations).toEqual([]);
        expect(
          await db!.productRelation.findFirstOrThrow({
            where: { sourceRevisionId: savedRevision },
          }),
        ).toMatchObject({
          targetProductId: target.id,
          targetRevisionId: currentTarget.publishedRevisionId,
          relationType: 'COMPATIBLE_EQUIPMENT',
        });
        expect(await relationAudit()).toBe(beforeAudit + 1);
      }, 180_000);

    it('CATB-22/23/24/25/35/37: public projection, manual relations, typed filters and bounded direct-child pagination', async () => {
      const parent = await makeCategory(fullActor.agent, { sortOrder: 10 });
      const firstChild = await makeCategory(fullActor.agent, {
        parentId: parent.id,
        sortOrder: 1,
      });
      await makeCategory(fullActor.agent, {
        parentId: parent.id,
        sortOrder: 2,
      });
      await makeCategory(fullActor.agent, {
        parentId: parent.id,
        sortOrder: 3,
      });
      const invalidOrder = await fullActor.agent.write(
        'POST',
        '/v1/staff/catalog/categories',
        { slug: randomSlug('negative-sort'), name: 'Negative', sortOrder: -1 },
      );
      expect(invalidOrder.status).toBe(400);
      const categoryPage = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/categories?parentSlug=${parent.slug}&pageSize=2`,
      );
      expect(categoryPage.status).toBe(200);
      expect(
        (categoryPage.body.data as JsonRecord[]).map(
          ({ sortOrder }) => sortOrder,
        ),
      ).toEqual([1, 2]);
      expect((categoryPage.body.data as JsonRecord[])[0]).not.toHaveProperty(
        'children',
      );
      const firstMeta = record(categoryPage.body.meta);
      expect(firstMeta.nextCursor).toEqual(expect.any(String));
      const nextPage = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/categories?parentSlug=${parent.slug}&pageSize=2&cursor=${firstMeta.nextCursor}`,
      );
      expect(
        (nextPage.body.data as JsonRecord[]).map(({ sortOrder }) => sortOrder),
      ).toEqual([3]);
      expect(record(nextPage.body.meta).nextCursor).toBeNull();
      const unknownParent = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/categories?parentSlug=${randomSlug('missing')}`,
      );
      expect(unknownParent.status).toBe(404);
      const archivedParent = await makeCategory(fullActor.agent);
      const archivedSlug = archivedParent.slug!;
      const archiveParent = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/categories/${archivedParent.id}/archive`,
        { expectedVersion: archivedParent.version },
      );
      expect(archiveParent.status).toBe(200);
      const archivedParentPage = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/categories?parentSlug=${archivedSlug}`,
      );
      expect(archivedParentPage.status).toBe(404);

      const brand = await makeBrand(fullActor.agent);
      const material = await makeAttribute(
        fullActor.agent,
        firstChild.id,
        'material',
        'TEXT',
      );
      const targetDraft = await makeProduct(fullActor.agent, firstChild.id, {
        brandId: brand.id,
        attributes: [
          {
            attributeDefinitionId: material.id,
            valueType: 'TEXT',
            value: 'carbon steel',
          },
        ],
      });
      const targetPublished = await publishProduct(
        fullActor.agent,
        targetDraft,
      );
      const targetRevisionId = targetPublished.publishedRevisionId!;
      const targetRoot = await db!.catalogProduct.findUniqueOrThrow({
        where: { id: targetDraft.id },
      });
      const sourceDraft = await makeProduct(fullActor.agent, firstChild.id);
      const relationChange = await fullActor.agent.write(
        'PUT',
        `/v1/staff/catalog/products/${sourceDraft.id}/relations`,
        {
          expectedVersion: sourceDraft.version,
          relations: [
            {
              targetProductId: targetDraft.id,
              targetRevisionId,
              relationType: 'ACCESSORY',
              sortOrder: 0,
            },
          ],
        },
      );
      expect(relationChange.status).toBe(200);
      const source = await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, sourceDraft.id),
      );
      const publicSource = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: source.id } })).slug}`,
      );
      const publicData = data(publicSource);
      expect(publicData.priceDisplay).toEqual({
        kind: 'ON_REQUEST',
        label: 'Цена по запросу',
      });
      expect((publicData.relations as JsonRecord[])[0]?.target).toMatchObject({
        slug: targetRoot.slug,
        displayName: `Product ${targetRoot.slug}`,
      });
      expect(JSON.stringify(publicData)).not.toMatch(
        /fileVersionId|storageKey|downloadUrl|audit|staffUserId|cost|margin|supplier/i,
      );

      const incompatibleQueries = [
        `filter=material%3Aeq%3Asteel`,
        `categorySlug=${firstChild.slug}&filter=material%3Aeq%3Asteel`,
        `categorySlug=${firstChild.slug}&includeDescendants=true&filter=material%3Aeq%3Asteel`,
      ];
      for (const query of incompatibleQueries) {
        const rejected = await fullActor.agent.request(
          'GET',
          `/v1/public/catalog/products?${query}`,
        );
        expect(rejected.status).toBe(400);
        expect(rejected.body.code).toBe('VALIDATION_ERROR');
      }
      const filtered = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products?categorySlug=${firstChild.slug}&includeDescendants=false&filter=material%3Acontains%3Asteel`,
      );
      expect(filtered.status).toBe(200);
      expect(
        (filtered.body.data as JsonRecord[]).some(
          ({ slug }) => slug === targetRoot.slug,
        ),
      ).toBe(true);
      const emptyQuery = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products?categorySlug=${parent.slug}&q=`,
      );
      const noTextQuery = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products?categorySlug=${parent.slug}`,
      );
      expect(record(emptyQuery.body.meta).total).toBe(
        record(noTextQuery.body.meta).total,
      );
      const malformedCursor = await fullActor.agent.request(
        'GET',
        '/v1/public/catalog/categories?cursor=not%25base64',
      );
      expect(malformedCursor.status).toBe(400);
      const malformedStaffCursor = await fullActor.agent.request(
        'GET',
        '/v1/staff/catalog/products?cursor=not%25base64',
      );
      expect(malformedStaffCursor.status).toBe(400);

      const republish = await fullActor.agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${targetDraft.id}`,
        {
          expectedVersion: targetPublished.version,
          baseRevisionId: targetRevisionId,
          summary: 'Target revised; the old relation is now stale.',
        },
      );
      expect(republish.status).toBe(200);
      const rePublishedTarget = await publishProduct(
        fullActor.agent,
        await getProduct(fullActor.agent, targetDraft.id),
      );
      expect(rePublishedTarget.publishedRevisionId).not.toBe(targetRevisionId);
      const afterTargetRepublish = await fullActor.agent.request(
        'GET',
        `/v1/public/catalog/products/${(await db!.catalogProduct.findUniqueOrThrow({ where: { id: source.id } })).slug}`,
      );
      expect(data(afterTargetRepublish).relations).toEqual([]);
    });
    it('M2-SCALE: 125 published products, 25 contextual brands and a late brand beyond the first product and brand pages', async () => {
      const prefix =
        'm2-scale-' + randomUUID().replaceAll('-', '').slice(0, 12);
      const category = await makeCategory(fullActor.agent);
      const { products, brands } = await seedM2ScaleCatalog(
        ownerPg!,
        category.id,
        fullActor.id,
        prefix,
      );
      const hidden = [prefix + '-draft', prefix + '-archive'];
      await makeProduct(fullActor.agent, category.id, {
        slug: hidden[0]!,
        displayName: prefix + ' draft',
      });
      const archive = await publishProduct(
        fullActor.agent,
        await makeProduct(fullActor.agent, category.id, {
          slug: hidden[1]!,
          displayName: prefix + ' archive',
        }),
      );
      const archived = await fullActor.agent.write(
        'POST',
        `/v1/staff/catalog/products/${archive.id}/archive`,
        { expectedVersion: archive.version },
      );
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const scope = new URLSearchParams({
        categorySlug: category.slug!,
        includeDescendants: 'false',
        q: prefix,
      });
      const get = async (
        path: string,
        parameters: Record<string, string | string[]>,
      ) => {
        const query = new URLSearchParams(scope);
        for (const [k, v] of Object.entries(parameters)) {
          for (const value of Array.isArray(v) ? v : [v])
            query.append(k, value);
        }
        const response = await guest.request(
          'GET',
          `/v1/public/catalog/${path}?${query}`,
        );
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return {
          rows: response.body.data as JsonRecord[],
          meta: record(response.body.meta),
        };
      };
      const first = await get('products', { pageSize: '100' });
      const second = await get('products', { pageSize: '100', page: '2' });
      expect(first.meta.total).toBe(125);
      expect(second.meta.total).toBe(125);
      expect(first.rows.map((row) => row.slug)).toEqual(products.slice(0, 100));
      expect(second.rows.map((row) => row.slug)).toEqual(products.slice(100));
      expect(
        new Set(first.rows.map((row) => record(row.brand).slug)),
      ).not.toContain(brands[24]);
      expect(
        second.rows.slice(-5).map((row) => record(row.brand).slug),
      ).toEqual(Array(5).fill(brands[24]));
      const facetPage = await get('brands', { pageSize: '24' });
      expect(facetPage.rows.map((row) => row.slug)).toEqual(
        brands.slice(0, 24),
      );
      expect(typeof facetPage.meta.nextCursor).toBe('string');
      const facetEnd = await get('brands', {
        pageSize: '24',
        cursor: String(facetPage.meta.nextCursor),
      });
      expect(facetEnd.rows.map((row) => row.slug)).toEqual(brands.slice(24));
      expect(facetEnd.meta.nextCursor).toBeNull();
      const filtered = await get('products', {
        brandSlug: brands[24]!,
        pageSize: '100',
      });
      expect(filtered.meta.total).toBe(5);
      expect(filtered.rows.map((row) => row.slug)).toEqual(products.slice(120));
      const ranged = await get('products', {
        brandSlug: brands[24]!,
        filter: ['m2_scale_current:gte:15', 'm2_scale_current:lte:16'],
      });
      expect(ranged.rows.map((row) => row.slug)).toEqual(products.slice(123));
      const zero = await get('products', {
        brandSlug: brands[24]!,
        filter: 'm2_scale_current:lte:0',
      });
      expect(zero.rows.map((row) => row.slug)).toEqual([products[120]]); // Missing is not zero.
      for (const slug of hidden) {
        expect(
          (await guest.request('GET', '/v1/public/catalog/products/' + slug))
            .status,
        ).toBe(404);
      }
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(
            new URL('./fixtures/m2-scale-sitemap.mjs', import.meta.url),
          ),
          apiUrl,
          category.slug!,
          prefix,
        ],
        { env: { PATH: process.env.PATH }, timeout: 30_000 },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        included: 125,
        excluded: ['draft', 'archive'],
      });
      expect(guest.cookies.size).toBe(0);
      // Optional independent production-built browser layer; the HTTP/PG proof
      // above always runs in the standard catalog CI, regardless of this flag.
      const evidence = process.env.M2_SCALE_BROWSER_EVIDENCE;
      if (evidence) {
        const { assertM2ScaleDirectoryUi } =
          await import('./fixtures/m2-scale-ui.js');
        scaleReadCounters = {};
        scaleReadKeys = new Set();
        try {
          await assertM2ScaleDirectoryUi(
            apiUrl,
            await listenPort(),
            category.slug!,
            prefix,
            products,
            brands,
            evidence,
            () => {
              const result = { ...scaleReadCounters };
              scaleReadCounters = {};
              scaleReadKeys?.clear();
              return result;
            },
          );
        } finally {
          scaleReadCounters = undefined;
          scaleReadKeys = undefined;
        }
      }
    }, 60_000);

    it('M2-CAT-01 brands: complete contextual anonymous keyset pages, publication and cursor isolation', async () => {
      const agent = fullActor.agent;
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const parent = await makeCategory(agent);
      const child = await makeCategory(agent, { parentId: parent.id });
      const empty = await makeCategory(agent);
      const archivedCategory = await makeCategory(agent);
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/categories/${archivedCategory.id}/archive`,
            { expectedVersion: archivedCategory.version },
          )
        ).status,
      ).toBe(200);
      const first = await makeBrand(agent);
      const late = await makeBrand(agent);
      const descendant = await makeBrand(agent);
      const neverPublished = await makeBrand(agent);
      const pendingBrand = await makeBrand(agent);
      const archivedBrand = await makeBrand(agent);
      const prefix = randomSlug('m2brands');
      await makeBulkBrandDrafts(
        parent.id,
        first.id,
        late.id,
        prefix,
        fullActor.id,
      );
      // The late brand does not appear in the first 100 products.
      const current = new URLSearchParams({
        categorySlug: parent.slug!,
        includeDescendants: 'false',
        q: prefix,
      });
      const result = await guest.request(
        'GET',
        `/v1/public/catalog/products?${current}&pageSize=100`,
      );
      expect(result.status).toBe(200);
      expect(record(result.body.meta).total).toBe(101);
      expect(
        (result.body.data as JsonRecord[]).every(
          (row) => record(row.brand).slug === first.slug,
        ),
      ).toBe(true);
      const next = await guest.request(
        'GET',
        `/v1/public/catalog/products?${current}&pageSize=100&page=2`,
      );
      expect(
        (next.body.data as JsonRecord[]).map((row) => record(row.brand).slug),
      ).toEqual([late.slug]);

      const firstPage = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${current}&pageSize=1`,
      );
      expect(firstPage.status, JSON.stringify(firstPage.body)).toBe(200);
      expect(Object.keys(firstPage.body).sort()).toEqual(['data', 'meta']);
      expect(Object.keys(record(firstPage.body.meta)).sort()).toEqual([
        'nextCursor',
        'pageSize',
        'requestId',
      ]);
      expect(firstPage.headers.get('x-request-id')).toBe(
        record(firstPage.body.meta).requestId,
      );
      const cursor = record(firstPage.body.meta).nextCursor as string;
      expect(cursor).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
      const secondPage = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${current}&pageSize=100&cursor=${cursor}`,
      );
      expect(secondPage.status).toBe(200);
      expect(record(secondPage.body.meta).nextCursor).toBeNull();
      const names = [
        ...(firstPage.body.data as JsonRecord[]),
        ...(secondPage.body.data as JsonRecord[]),
      ];
      expect(names.map((row) => row.slug)).toEqual(
        [first.slug, late.slug].sort(),
      );
      for (const row of names)
        expect(Object.keys(row).sort()).toEqual(['name', 'slug']);
      expect(
        (
          await guest.request(
            'GET',
            `/v1/public/catalog/brands?${current}&pageSize=1`,
          )
        ).body.data,
      ).toEqual(firstPage.body.data);

      // Draft, pending, archived and nullable brand do not add options.
      await makeProduct(agent, parent.id, {
        brandId: neverPublished.id,
        displayName: prefix,
      });
      const pending = await makeProduct(agent, parent.id, {
        brandId: pendingBrand.id,
        displayName: prefix,
      });
      expect((await submitProduct(agent, pending)).status).toBe(200);
      const archivedProduct = await publishProduct(
        agent,
        await makeProduct(agent, parent.id, {
          brandId: archivedBrand.id,
          displayName: prefix,
        }),
      );
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/products/${archivedProduct.id}/archive`,
            { expectedVersion: archivedProduct.version },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/brands/${archivedBrand.id}/archive`,
            { expectedVersion: archivedBrand.version },
          )
        ).status,
      ).toBe(200);
      await publishProduct(
        agent,
        await makeProduct(agent, parent.id, {
          brandId: null,
          displayName: prefix,
        }),
      );
      await publishProduct(
        agent,
        await makeProduct(agent, child.id, {
          brandId: descendant.id,
          displayName: prefix,
        }),
      );
      const exact = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${current}`,
      );
      expect((exact.body.data as JsonRecord[]).map((row) => row.slug)).toEqual(
        [first.slug, late.slug].sort(),
      );
      const descend = new URLSearchParams(current);
      descend.delete('includeDescendants');
      const nested = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${descend}`,
      );
      expect((nested.body.data as JsonRecord[]).map((row) => row.slug)).toEqual(
        [first.slug, late.slug, descendant.slug].sort(),
      );

      const material = await makeAttribute(
        agent,
        parent.id,
        'm2_material',
        'TEXT',
      );
      const rating = await makeAttribute(
        agent,
        parent.id,
        'm2_rating',
        'INTEGER',
      );
      const literal = prefix + '%_';
      const attrs = [
        {
          attributeDefinitionId: material.id,
          valueType: 'TEXT',
          value: 'steel%_',
        },
        { attributeDefinitionId: rating.id, valueType: 'INTEGER', value: 10 },
      ];
      const publicOld = await publishProduct(
        agent,
        await makeProduct(agent, parent.id, {
          brandId: first.id,
          displayName: literal,
          attributes: attrs,
        }),
      );
      await publishProduct(
        agent,
        await makeProduct(agent, parent.id, {
          brandId: late.id,
          displayName: literal,
          attributes: attrs,
        }),
      );
      const changed = await agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${publicOld.id}`,
        {
          expectedVersion: publicOld.version,
          baseRevisionId: publicOld.publishedRevisionId,
          displayName: 'Draft-only text',
          attributes: [
            {
              attributeDefinitionId: material.id,
              valueType: 'TEXT',
              value: 'unpublished',
            },
            {
              attributeDefinitionId: rating.id,
              valueType: 'INTEGER',
              value: 2,
            },
          ],
        },
      );
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(
        (await submitProduct(agent, await getProduct(agent, publicOld.id)))
          .status,
      ).toBe(200);
      const filterQuery = new URLSearchParams({
        categorySlug: parent.slug!,
        includeDescendants: 'false',
        q: literal,
      });
      filterQuery.append('filter', 'm2_material:contains:%_');
      filterQuery.append('filter', 'm2_rating:gte:10');
      const filtered = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${filterQuery}&pageSize=1`,
      );
      expect(filtered.status, JSON.stringify(filtered.body)).toBe(200);
      const filteredCursor = record(filtered.body.meta).nextCursor as string;
      expect(filteredCursor).toEqual(expect.any(String));
      const reordered = new URLSearchParams({
        categorySlug: parent.slug!,
        includeDescendants: 'false',
        q: literal,
      });
      reordered.append('filter', 'm2_rating:gte:10');
      reordered.append('filter', 'm2_material:contains:%_');
      const filteredRest = await guest.request(
        'GET',
        `/v1/public/catalog/brands?${reordered}&cursor=${filteredCursor}`,
      );
      expect(filteredRest.status).toBe(200);
      const matchingProducts = await guest.request(
        'GET',
        `/v1/public/catalog/products?${filterQuery}&pageSize=100`,
      );
      const productBrands = [
        ...new Set(
          (matchingProducts.body.data as JsonRecord[]).map(
            (row) => record(row.brand).slug,
          ),
        ),
      ].sort();
      expect(productBrands).toEqual([first.slug, late.slug].sort());
      expect(
        [
          ...(filtered.body.data as JsonRecord[]),
          ...(filteredRest.body.data as JsonRecord[]),
        ].map((row) => row.slug),
      ).toEqual(productBrands);
      for (const bad of [
        `/v1/public/catalog/brands?${current}&cursor=${filteredCursor}`,
        `/v1/public/catalog/brands?${descend}&cursor=${cursor}`,
        `/v1/public/catalog/brands?categorySlug=${child.slug}&cursor=${cursor}`,
        `/v1/public/catalog/categories/${parent.slug}/filters?cursor=${cursor}`,
        `/v1/public/catalog/brands?${current}&cursor=invalid%25`,
        `/v1/public/catalog/brands?${current}&brandSlug=${late.slug}`,
        `/v1/public/catalog/brands?${current}&page=1`,
        `/v1/public/catalog/brands?${current}&sort=name_asc`,
        `/v1/public/catalog/brands?${current}&pageSize=101`,
        `/v1/public/catalog/brands?categorySlug=${parent.slug}&filter=m2_rating%3Agte%3A1`,
        `/v1/public/catalog/brands?categorySlug=${parent.slug}&includeDescendants=false&filter=m2_rating%3Acontains%3A1`,
      ]) {
        const denied = await guest.request('GET', bad);
        expect(denied.status, bad).toBe(400);
        expect(denied.body.code).toBe('VALIDATION_ERROR');
      }
      for (const categorySlug of [
        archivedCategory.slug,
        randomSlug('missing'),
      ]) {
        const denied = await guest.request(
          'GET',
          `/v1/public/catalog/brands?categorySlug=${categorySlug}`,
        );
        expect(denied.status).toBe(404);
        expect(denied.body.code).toBe('NOT_FOUND');
      }
      const none = await guest.request(
        'GET',
        `/v1/public/catalog/brands?categorySlug=${empty.slug}`,
      );
      expect(none.status).toBe(200);
      expect(none.body.data).toEqual([]);
      expect(record(none.body.meta).nextCursor).toBeNull();
    }, 60_000);

    it('M2-CAT-01 filters: exact category, snapshot labels, published ENUM only, bounded cursors and deterministic ties', async () => {
      const agent = fullActor.agent;
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const parent = await makeCategory(agent);
      const category = await makeCategory(agent, { parentId: parent.id });
      const sibling = await makeCategory(agent, { parentId: parent.id });
      const child = await makeCategory(agent, { parentId: category.id });
      const empty = await makeCategory(agent);
      const archived = await makeCategory(agent);
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/categories/${archived.id}/archive`,
            { expectedVersion: archived.version },
          )
        ).status,
      ).toBe(200);
      const material = await makeAttribute(
        agent,
        category.id,
        'material',
        'TEXT',
      );
      const amps = await makeAttribute(agent, category.id, 'amps', 'DECIMAL');
      const poles = await makeAttribute(agent, category.id, 'poles', 'INTEGER');
      const sealed = await makeAttribute(
        agent,
        category.id,
        'sealed',
        'BOOLEAN',
      );
      const finish = await makeAttribute(agent, category.id, 'finish', 'ENUM');
      const archivedDef = await makeAttribute(
        agent,
        category.id,
        'archived_attr',
        'TEXT',
      );
      const draftOnly = await makeAttribute(
        agent,
        category.id,
        'draft_only',
        'TEXT',
      );
      await makeAttribute(agent, category.id, 'unused_attr', 'TEXT');
      const hidden = await agent.write('POST', '/v1/staff/catalog/attributes', {
        categoryId: category.id,
        code: 'non_filterable',
        label: 'Not filterable',
        valueType: 'TEXT',
        filterable: false,
        comparable: true,
        searchable: false,
      });
      expect(hidden.status, JSON.stringify(hidden.body)).toBe(201);
      const childMaterial = await makeAttribute(
        agent,
        child.id,
        'material',
        'BOOLEAN',
      );
      const siblingMaterial = await makeAttribute(
        agent,
        sibling.id,
        'material',
        'DECIMAL',
      );
      await publishProduct(
        agent,
        await makeProduct(agent, child.id, {
          attributes: [
            {
              attributeDefinitionId: childMaterial.id,
              valueType: 'BOOLEAN',
              value: true,
            },
          ],
        }),
      );
      await publishProduct(
        agent,
        await makeProduct(agent, sibling.id, {
          attributes: [
            {
              attributeDefinitionId: siblingMaterial.id,
              valueType: 'DECIMAL',
              value: '1.5',
            },
          ],
        }),
      );
      const attrs = [
        {
          attributeDefinitionId: material.id,
          valueType: 'TEXT',
          value: 'public steel',
        },
        { attributeDefinitionId: amps.id, valueType: 'DECIMAL', value: '4.5' },
        { attributeDefinitionId: poles.id, valueType: 'INTEGER', value: 2 },
        {
          attributeDefinitionId: sealed.id,
          valueType: 'BOOLEAN',
          value: false,
        },
        {
          attributeDefinitionId: finish.id,
          valueType: 'ENUM',
          value: { code: 'known' },
        },
        {
          attributeDefinitionId: archivedDef.id,
          valueType: 'TEXT',
          value: 'old value',
        },
        {
          attributeDefinitionId: data(hidden).id,
          valueType: 'TEXT',
          value: 'hidden value',
        },
      ];
      const a = await makeProduct(agent, category.id, {
        slug: randomSlug('aa-filter'),
        attributes: attrs,
      });
      const rename = await agent.write(
        'PATCH',
        `/v1/staff/catalog/attributes/${material.id}`,
        {
          expectedVersion: material.version,
          label: 'Renamed material',
        },
      );
      expect(rename.status, JSON.stringify(rename.body)).toBe(200);
      const z = await makeProduct(agent, category.id, {
        slug: randomSlug('zz-filter'),
        attributes: attrs,
      });
      // Both valid DRAFT -> PENDING_REVIEW -> PUBLISHED transitions share one
      // published_at timestamp; canonical product slug is the tie-break.
      await publishFixtureDrafts([a.id, z.id], fullActor.id);
      const aCurrent = await getProduct(agent, a.id),
        zCurrent = await getProduct(agent, z.id);
      const timestamps = await ownerPg!.query(
        'SELECT published_at FROM catalog_product_revision WHERE id=ANY($1::uuid[])',
        [[aCurrent.publishedRevisionId, zCurrent.publishedRevisionId]],
      );
      expect(timestamps.rows[0]?.published_at).toEqual(
        timestamps.rows[1]?.published_at,
      );
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/attributes/${archivedDef.id}/archive`,
            { expectedVersion: archivedDef.version },
          )
        ).status,
      ).toBe(200);
      await makeProduct(agent, category.id, {
        attributes: [
          {
            attributeDefinitionId: draftOnly.id,
            valueType: 'TEXT',
            value: 'draft only',
          },
          {
            attributeDefinitionId: finish.id,
            valueType: 'ENUM',
            value: { code: 'other' },
          },
        ],
      });
      const path = `/v1/public/catalog/categories/${category.slug}/filters`;
      const first = await guest.request('GET', `${path}?pageSize=2`);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(Object.keys(record(first.body.meta)).sort()).toEqual([
        'nextCursor',
        'pageSize',
        'requestId',
      ]);
      const firstCursor = record(first.body.meta).nextCursor as string;
      expect(firstCursor).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
      const rest = await guest.request(
        'GET',
        `${path}?pageSize=10&cursor=${firstCursor}`,
      );
      expect(rest.status, JSON.stringify(rest.body)).toBe(200);
      expect(record(rest.body.meta).nextCursor).toBeNull();
      const filters = [
        ...(first.body.data as JsonRecord[]),
        ...(rest.body.data as JsonRecord[]),
      ];
      expect(filters.map((row) => row.code)).toEqual([
        'amps',
        'finish',
        'material',
        'poles',
        'sealed',
      ]);
      expect(filters[0]).toEqual({
        code: 'amps',
        label: 'Attribute amps',
        valueType: 'DECIMAL',
        unitCode: 'unit',
        unitLabel: 'unit',
        operators: ['eq', 'gte', 'lte'],
      });
      expect(filters[1]).toEqual({
        code: 'finish',
        label: 'Attribute finish',
        valueType: 'ENUM',
        unitCode: null,
        unitLabel: null,
        operators: ['eq'],
        enumOptions: [{ code: 'known', label: 'Known' }],
      });
      expect(filters[2]).toEqual({
        code: 'material',
        label: 'Attribute material',
        valueType: 'TEXT',
        unitCode: null,
        unitLabel: null,
        operators: ['eq', 'contains'],
      });
      expect(filters[3]?.operators).toEqual(['eq', 'gte', 'lte']);
      expect(filters[4]?.operators).toEqual(['eq']);
      for (const row of filters)
        expect(Object.keys(row).sort()).toEqual(
          row.valueType === 'ENUM'
            ? [
                'code',
                'enumOptions',
                'label',
                'operators',
                'unitCode',
                'unitLabel',
                'valueType',
              ]
            : [
                'code',
                'label',
                'operators',
                'unitCode',
                'unitLabel',
                'valueType',
              ],
        );
      const childFilters = await guest.request(
        'GET',
        `/v1/public/catalog/categories/${child.slug}/filters`,
      );
      expect(childFilters.body.data).toMatchObject([
        { code: 'material', valueType: 'BOOLEAN', operators: ['eq'] },
      ]);
      const siblingFilters = await guest.request(
        'GET',
        `/v1/public/catalog/categories/${sibling.slug}/filters`,
      );
      expect(siblingFilters.body.data).toMatchObject([
        {
          code: 'material',
          valueType: 'DECIMAL',
          operators: ['eq', 'gte', 'lte'],
        },
      ]);

      // Pending revision does not replace the current public pointer, and the
      // previous ENUM value drops out only after its last current publication is archived.
      const kept = attrs
        .filter((item) => item.attributeDefinitionId !== archivedDef.id)
        .map((item) =>
          item.attributeDefinitionId === finish.id
            ? { ...item, value: { code: 'other' } }
            : item,
        );
      const patch = await agent.write(
        'PATCH',
        `/v1/staff/catalog/products/${z.id}`,
        {
          expectedVersion: zCurrent.version,
          baseRevisionId: zCurrent.publishedRevisionId,
          attributes: kept,
        },
      );
      expect(patch.status, JSON.stringify(patch.body)).toBe(200);
      expect(
        (await submitProduct(agent, await getProduct(agent, z.id))).status,
      ).toBe(200);
      const whilePending = await guest.request('GET', path);
      expect(whilePending.body.data).toEqual(filters);
      expect((await reviewPendingProduct(agent, z, 'PUBLISH')).status).toBe(
        200,
      );
      const republished = await guest.request('GET', path);
      expect(
        (republished.body.data as JsonRecord[]).find(
          (row) => row.code === 'material',
        )?.label,
      ).toBe('Renamed material');
      expect(
        (republished.body.data as JsonRecord[]).find(
          (row) => row.code === 'finish',
        )?.enumOptions,
      ).toEqual([
        { code: 'known', label: 'Known' },
        { code: 'other', label: 'Other' },
      ]);
      expect(
        (
          await agent.write(
            'POST',
            `/v1/staff/catalog/products/${a.id}/archive`,
            { expectedVersion: aCurrent.version },
          )
        ).status,
      ).toBe(200);
      const final = await guest.request('GET', path);
      expect(
        (final.body.data as JsonRecord[]).find((row) => row.code === 'finish')
          ?.enumOptions,
      ).toEqual([{ code: 'other', label: 'Other' }]);

      for (const bad of [
        `${path}?cursor=%25`,
        `${path}?pageSize=11`,
        `${path}?q=x`,
        `${path}?includeDescendants=true`,
        `${path}?brandSlug=foo`,
        `${path}?filter=material%3Aeq%3Asteel`,
        `/v1/public/catalog/categories/${sibling.slug}/filters?cursor=${firstCursor}`,
        `/v1/public/catalog/brands?cursor=${firstCursor}`,
      ]) {
        const denied = await guest.request('GET', bad);
        expect(denied.status, bad).toBe(400);
        expect(denied.body.code).toBe('VALIDATION_ERROR');
      }
      for (const slug of [archived.slug, randomSlug('missing')]) {
        const denied = await guest.request(
          'GET',
          `/v1/public/catalog/categories/${slug}/filters`,
        );
        expect(denied.status).toBe(404);
        expect(denied.body.code).toBe('NOT_FOUND');
      }
      const none = await guest.request(
        'GET',
        `/v1/public/catalog/categories/${empty.slug}/filters`,
      );
      expect(none.status).toBe(200);
      expect(none.body.data).toEqual([]);
      expect(record(none.body.meta).nextCursor).toBeNull();
    }, 60_000);
    it('M2-CAT-01 ENUM bound: all 200 published options, fail closed for 201 outside-contract DB values', async () => {
      const guest = new StaffAgent();
      guest.baseUrl = apiUrl;
      const category = await makeCategory(fullActor.agent);
      const attrId = randomUUID();
      const prefix = randomSlug('enum-bound');
      const options = Array.from({ length: 201 }, (_, i) => ({
        code: 'option_' + String(i).padStart(3, '0'),
        label: 'Option ' + i,
      }));
      const payload = {
        categoryId: category.id,
        code: 'enum_bound',
        label: 'ENUM bound',
        valueType: 'ENUM',
        enumOptions: options,
        filterable: true,
        searchable: false,
        comparable: true,
      };
      // Normal staff contract refuses more than 200; no new DB schema or gate is needed.
      const bad = await fullActor.agent.write(
        'POST',
        '/v1/staff/catalog/attributes',
        payload,
      );
      expect(bad.status).toBe(400);
      // Deliberately model legacy/out-of-contract data using owner access to
      // the disposable fixture DB. No trigger or constraints are disabled.
      await ownerPg!.query(
        `INSERT INTO attribute_definition(id,category_id,code,label,value_type,enum_options,filterable,searchable,comparable,state)
         VALUES($1,$2,'enum_bound','ENUM bound','ENUM',$3::jsonb,true,false,true,'ACTIVE')`,
        [attrId, category.id, JSON.stringify(options)],
      );
      async function seedRange(lo: number, hi: number) {
        let ids: string[];
        await ownerPg!.query('BEGIN');
        try {
          const inserted = await ownerPg!.query<{ id: string }>(
            `INSERT INTO catalog_product(id,slug,publication_state)
             SELECT gen_random_uuid(),$1||'-'||lpad(n::text,3,'0'),'DRAFT'
             FROM generate_series($2::integer,$3::integer) n RETURNING id::text`,
            [prefix, lo, hi],
          );
          ids = inserted.rows.map((row) => row.id);
          await ownerPg!.query(
            `INSERT INTO catalog_product_revision(id,product_id,revision_no,category_id,state,display_name,
              category_name_snapshot,category_slug_snapshot,created_by_user_id)
             SELECT gen_random_uuid(),p.id,1,c.id,'DRAFT',p.slug,c.name,c.slug,$3::uuid
             FROM catalog_product p CROSS JOIN category c WHERE p.id=ANY($1::uuid[]) AND c.id=$2::uuid`,
            [ids, category.id, fullActor.id],
          );
          await ownerPg!.query(
            `UPDATE catalog_product p SET current_draft_revision_id=r.id,version=p.version+1
             FROM catalog_product_revision r WHERE p.id=ANY($1::uuid[]) AND r.product_id=p.id`,
            [ids],
          );
          await ownerPg!.query(
            `INSERT INTO product_attribute_value(product_revision_id,category_id,attribute_definition_id,value_type,
              code_snapshot,label_snapshot,filterable_snapshot,searchable_snapshot,comparable_snapshot,enum_code_value,enum_label_snapshot)
             SELECT r.id,r.category_id,$2::uuid,'ENUM','enum_bound','ENUM bound',true,false,true,
               'option_'||right(p.slug,3),'Option '||right(p.slug,3)::integer
             FROM catalog_product_revision r JOIN catalog_product p ON p.id=r.product_id WHERE p.id=ANY($1::uuid[])`,
            [ids, attrId],
          );
          await ownerPg!.query('COMMIT');
        } catch (error) {
          await ownerPg!.query('ROLLBACK');
          throw error;
        }
        await publishFixtureDrafts(ids, fullActor.id);
      }
      const path = `/v1/public/catalog/categories/${category.slug}/filters`;
      await seedRange(0, 199);
      const max = await guest.request('GET', path);
      expect(max.status, JSON.stringify(max.body)).toBe(200);
      expect((max.body.data as JsonRecord[])[0]?.enumOptions).toEqual(
        options.slice(0, 200),
      );
      await seedRange(200, 200);
      const tooMany = await guest.request('GET', path);
      expect(tooMany.status).toBe(500);
      expect(tooMany.body.code).toBe('INTERNAL_ERROR');
      expect(tooMany.body).not.toHaveProperty('data');
      expect(JSON.stringify(tooMany.body)).not.toContain('option_200');
    }, 60_000);
  },
);
