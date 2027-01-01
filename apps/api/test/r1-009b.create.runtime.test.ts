import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { createApiApp } from '../src/app.factory.js';
import { SupplierApplyService } from '../src/supplier-ingestion/supplier-apply.service.js';
import type { StaffRequest } from '../src/identity/request.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
import {
  DATABASE,
  type PrismaDatabase,
} from '../src/database/database.module.js';
import { SupplierIngestionWorker } from '../src/supplier-ingestion/supplier-ingestion.worker.js';

type Json = Record<string, unknown>;
type Result = { status: number; body: Json };
const enabled =
  process.env.R1_008B_TEST_ENABLED === 'true' &&
  process.env.R1_009B_CREATE_TEST_ENABLED === 'true';
const ORIGIN = process.env.R1_009A_WEB_ORIGIN ?? 'http://127.0.0.1:3000';
const BASE = '/v1/staff/ingestion';
const permissions = [
  'ingestion.read',
  'ingestion.sources.write',
  'ingestion.run',
  'ingestion.review',
  'suppliers.read',
  'suppliers.write',
  'suppliers.offers.read',
  'suppliers.offers.write',
  'ingestion.createOffer',
];
let owner: PrismaClient;
let database: PrismaDatabase;
let app: Awaited<ReturnType<typeof createApiApp>>;
let worker: SupplierIngestionWorker;
let api = '';
let full: Agent;
let brandId = '';

async function retainedUndatedPrice(baseId: string, revisionId: string) {
  // Native timestamptz/NUMERIC comparison, never two equally truncated JS Dates.
  const [row] = await owner.$queryRaw<
    {
      exact: boolean;
      sameMoney: boolean;
      recorded: string;
      expiry: string;
    }[]
  >`
    SELECT (b.expires_at = a.recorded_at + interval '720 hours') AS exact,
           ((a.purchase_cost,a.currency) IS NOT DISTINCT FROM (b.purchase_cost,b.currency)) AS "sameMoney",
           to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded,
           to_char(b.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expiry
    FROM supplier_offer_revision a JOIN supplier_offer_revision b ON b.offer_id=a.offer_id
    WHERE a.id=${baseId}::uuid AND b.id=${revisionId}::uuid
  `;
  return row;
}

function data(result: Result): Json {
  expect(result.body.data).toBeTypeOf('object');
  return result.body.data as Json;
}

class Agent {
  cookies = new Map<string, string>();
  userId = '';

  async request(
    method: string,
    path: string,
    body?: unknown,
    key?: string,
    csrf?: string,
  ): Promise<Result> {
    const headers = new Headers({
      Origin: ORIGIN,
      Accept: 'application/json',
      'X-Forwarded-Proto': 'https',
    });
    if (this.cookies.size)
      headers.set(
        'Cookie',
        [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      );
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (key) headers.set('Idempotency-Key', key);
    if (csrf) headers.set('X-CSRF-Token', csrf);
    const response = await fetch(new URL(path, api), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const index = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, index), pair!.slice(index + 1));
    }
    return { status: response.status, body: (await response.json()) as Json };
  }

  async csrf() {
    const result = await this.request('GET', '/v1/staff/auth/csrf');
    expect(result.status).toBe(200);
    return String(data(result).token);
  }

  async write(method: string, path: string, body: unknown, key = randomUUID()) {
    return this.request(method, path, body, key, await this.csrf());
  }
}

async function actor(codes: string[], label: string) {
  const id = randomUUID();
  const email = `TEST-r1-009b-${label}-${id}@example.invalid`;
  const password = `TEST R1-009B ${randomBytes(24).toString('base64url')}!`;
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await owner.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        id: randomUUID(),
        code: `test-review-${id}`,
        name: `TEST ${label}`,
        state: 'ACTIVE',
      },
    });
    const found = await tx.permission.findMany({
      where: { code: { in: codes } },
    });
    expect(found.map((x) => x.code).sort()).toEqual([...codes].sort());
    await tx.rolePermission.createMany({
      data: found.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    await tx.staffUser.create({
      data: {
        id,
        email,
        emailNormalized: email.toLowerCase(),
        displayName: `TEST ${label}`,
        passwordHash,
        state: 'ACTIVE',
        passwordChangeRequired: false,
      },
    });
    await tx.userRole.create({ data: { staffUserId: id, roleId: role.id } });
  });
  const agent = new Agent();
  agent.userId = id;
  const result = await agent.request(
    'POST',
    '/v1/staff/auth/login',
    { email, password },
    undefined,
    await agent.csrf(),
  );
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return agent;
}

async function stage(fixtureKey: string, selectedSupplier: string) {
  const created = await full.write('POST', `${BASE}/sources`, {
    supplierId: selectedSupplier,
    adapterVersion: 'fixture-json/1',
    fixtureKey,
    maxRows: 100,
    maxAttempts: 3,
    timeoutMs: 10000,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const sourceId = String(data(created).id);
  const requested = await full.write('POST', `${BASE}/runs`, {
    sourceId,
    expectedSourceVersion: 1,
  });
  expect(requested.status, JSON.stringify(requested.body)).toBe(201);
  const runId = String(data(requested).id);
  for (let index = 0; index < 40; index++) {
    await worker.tick();
    const current = await owner.ingestionRun.findUniqueOrThrow({
      where: { id: runId },
    });
    if (['COMPLETE', 'PARTIAL', 'FAILED'].includes(current.state)) {
      expect(['COMPLETE', 'PARTIAL']).toContain(current.state);
      const rows = await owner.ingestionRow.findMany({
        where: { runId },
        orderBy: { rowNumber: 'asc' },
      });
      return { sourceId, runId, rows };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('TEST ingestion did not finish within its bounded wait.');
}

async function decide(rowId: string, decision = 'ACCEPT') {
  const result = await full.write('POST', `${BASE}/rows/${rowId}/decision`, {
    expectedVersion: 1,
    decision,
    reason: `TEST individual ${decision} after source review`,
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return data(result);
}

async function addSupplier() {
  const response = await full.write('POST', '/v1/staff/suppliers', {
    legalName: 'TEST R1-009B synthetic supplier ' + randomUUID(),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return String(data(response).id);
}

async function startApp() {
  app = await createApiApp();
  await app.listen(0, '127.0.0.1');
  api = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  database = app.get<PrismaDatabase>(DATABASE);
  worker = app.get(SupplierIngestionWorker);
}

function path(rowId: string, operation = 'create') {
  return `${BASE}/rows/${rowId}/${operation}`;
}

async function staged(fixtureKey = 'offers-v1', rowIndex = 0) {
  const selectedSupplier = await addSupplier();
  const result = await stage(fixtureKey, selectedSupplier);
  return { ...result, row: result.rows[rowIndex]!, selectedSupplier };
}

async function accepted(fixtureKey?: string, rowIndex?: number) {
  const fixture = await staged(fixtureKey, rowIndex);
  const decision = await decide(fixture.row.id);
  const previewInput = {
    supplierId: fixture.selectedSupplier,
    brandId,
    decisionId: String(decision.id),
    expectedRowVersion: 2,
  };
  return { ...fixture, previewInput };
}

async function confirmed(
  fixture: Awaited<ReturnType<typeof accepted>>,
  employee = full,
) {
  const response = await employee.write(
    'POST',
    path(fixture.row.id, 'create-preview'),
    fixture.previewInput,
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const preview = data(response);
  expect(preview.eligible, JSON.stringify(preview)).toBe(true);
  expect(preview.previewToken).toBeTypeOf('string');
  return {
    ...fixture.previewInput,
    previewToken: preview.previewToken,
    identityConfirmed: true,
    acknowledgedDuplicateIds: [] as string[],
  };
}

async function counts(selectedSupplier: string) {
  return {
    offers: await owner.supplierOffer.count({
      where: { supplierId: selectedSupplier },
    }),
    revisions: await owner.supplierOfferRevision.count({
      where: { offer: { supplierId: selectedSupplier } },
    }),
    applications: await owner.ingestionApplication.count({
      where: { offer: { supplierId: selectedSupplier } },
    }),
    audit: await owner.auditEvent.count({
      where: {
        action: 'supplier_offer.created',
        changes: { path: ['supplierId'], equals: selectedSupplier },
      },
    }),
  };
}

describe.skipIf(!enabled)('CREATE-01 PostgreSQL staff service', () => {
  let initialProducts: number;
  let initialMatches: number;

  beforeAll(async () => {
    owner = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.MIGRATION_DATABASE_URL!,
      }),
    });
    await owner.$connect();
    const identity = await owner.$queryRaw<{ name: string }[]>`
      SELECT current_database() AS name
    `;
    expect(identity[0]?.name).toBe('stdu_r1_008b_test');
    const permission = await owner.permission.findUniqueOrThrow({
      where: { code: 'ingestion.createOffer' },
    });
    expect(
      await owner.rolePermission.count({
        where: { permissionId: permission.id },
      }),
    ).toBe(0);
    brandId = (
      await owner.brand.create({
        data: {
          id: randomUUID(),
          slug: 'test-instruments',
          name: 'TEST Instruments',
          state: 'ACTIVE',
        },
      })
    ).id;
    initialProducts = await owner.catalogProduct.count();
    initialMatches = await owner.productMatchProposal.count();
    await startApp();
    full = await actor(permissions, 'create');
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    try {
      if (initialProducts !== undefined) {
        expect(await owner.catalogProduct.count()).toBe(initialProducts);
        expect(await owner.productMatchProposal.count()).toBe(initialMatches);
      }
    } finally {
      await app?.close();
      await owner?.$disconnect();
    }
  });

  it('creates an offer after separate Staff ACCEPT and CREATE actions at desktop and mobile widths', async () => {
    const fixture = await staged();
    const identity = {
      supplierId: fixture.selectedSupplier,
      brandId,
      manufacturerName: 'TEST Instruments',
      originalPartNumber: 'TEST-CTRL-001',
      modificationEvidence: 'SPECIFIED',
    };
    const archived = await full.write('POST', '/v1/staff/supplier-offers', {
      ...identity,
      modification: 'A',
    });
    expect(archived.status, JSON.stringify(archived.body)).toBe(201);
    const archive = await full.write(
      'POST',
      `/v1/staff/supplier-offers/${data(archived).id}/archive`,
      { expectedVersion: 1, reasonCode: 'TEST_ARCHIVE' },
    );
    expect(archive.status, JSON.stringify(archive.body)).toBe(200);
    const alternative = await full.write('POST', '/v1/staff/supplier-offers', {
      ...identity,
      modification: 'B',
      supplierPartNumber: 'TEST-OTHER',
    });
    expect(alternative.status, JSON.stringify(alternative.body)).toBe(201);
    const { reviewUiAcceptance } =
      await import('../../../scripts/r1-009a-ui-acceptance.mjs');
    await reviewUiAcceptance({
      api,
      cookies: [...full.cookies],
      runId: fixture.runId,
      rowId: fixture.row.id,
      brandId,
    });
    const application = await owner.ingestionApplication.findUniqueOrThrow({
      where: { rowId: fixture.row.id },
    });
    expect(application.operation).toBe('CREATE');
    expect(application.baseRevisionId).toBeNull();
    const offer = await owner.supplierOffer.findUniqueOrThrow({
      where: { id: application.offerId },
      include: { currentRevision: true },
    });
    expect(offer.currentRevision.id).toBe(application.revisionId);
    expect(offer.currentRevision.revisionNo).toBe(1);
    expect(offer.supplierId).toBe(fixture.selectedSupplier);
  }, 120000);
  it('ACCEPT alone creates nothing; CREATE writes one revision, audit, immutable provenance and receipt', async () => {
    const fixture = await accepted();
    expect(await counts(fixture.selectedSupplier)).toEqual({
      offers: 0,
      revisions: 0,
      applications: 0,
      audit: 0,
    });
    const input = await confirmed(fixture);
    const key = randomUUID();
    const response = await full.write('POST', path(fixture.row.id), input, key);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const application = await owner.ingestionApplication.findUniqueOrThrow({
      where: { rowId: fixture.row.id },
    });
    expect(application).toMatchObject({
      operation: 'CREATE',
      baseRevisionId: null,
      version: 1,
      decisionId: fixture.previewInput.decisionId,
      actorId: full.userId,
      runId: fixture.runId,
      sourceId: fixture.sourceId,
      sourceHash: fixture.row.sourceHash,
      revisionId: data(response).revisionId,
    });
    const offer = await owner.supplierOffer.findUniqueOrThrow({
      where: { id: application.offerId },
      include: { currentRevision: true },
    });
    expect(offer).toMatchObject({
      version: 1,
      supplierId: fixture.selectedSupplier,
      currentMatchProposalId: null,
      currentRevision: {
        revisionNo: 1,
        brandId,
        originalPartNumber: 'TEST-CTRL-001',
        origin: 'MANUAL',
      },
    });
    expect(await full.write('POST', path(fixture.row.id), input, key)).toEqual(
      response,
    );
    expect((await full.write('POST', path(fixture.row.id), input)).status).toBe(
      409,
    );
    expect(
      (
        await full.write(
          'POST',
          path(fixture.row.id),
          {
            ...input,
            acknowledgedDuplicateIds: [randomUUID()],
          },
          key,
        )
      ).body.code,
    ).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await counts(fixture.selectedSupplier)).toEqual({
      offers: 1,
      revisions: 1,
      applications: 1,
      audit: 1,
    });
    await expect(
      owner.$executeRaw`DELETE FROM ingestion_application WHERE row_id=${fixture.row.id}`,
    ).rejects.toThrow();
    await expect(
      owner.$executeRaw`UPDATE ingestion_application SET version=2 WHERE row_id=${fixture.row.id}`,
    ).rejects.toThrow();
  });

  it('CREATE-disabled compatibility build preserves history and consumes the row for legacy routes', async () => {
    const fixture = await accepted();
    const input = await confirmed(fixture);
    const created = await full.write('POST', path(fixture.row.id), input);
    expect(created.status).toBe(201);
    const offerId = String(data(created).offerId);
    const revisionId = String(data(created).revisionId);
    const previous = process.env.SUPPLIER_INGESTION_CREATE_ENABLED;
    process.env.SUPPLIER_INGESTION_CREATE_ENABLED = 'false';
    await app.close();
    await startApp();
    try {
      expect(
        (await full.write('POST', path(fixture.row.id), input)).status,
      ).toBe(403);
      const preview = await full.request(
        'GET',
        path(fixture.row.id, 'preview') + '?offerId=' + offerId,
      );
      expect(preview.status).toBe(200);
      expect(data(preview)).toMatchObject({
        eligible: false,
        blockedReason: 'ALREADY_APPLIED',
        application: null,
      });
      const history = await full.request(
        'GET',
        path(fixture.row.id, 'applications'),
      );
      expect(history.status).toBe(200);
      expect(history.body.data).toEqual([]);
      const apply = await full.write('POST', path(fixture.row.id, 'apply'), {
        offerId,
        expectedRowVersion: 2,
        expectedOfferVersion: 1,
        expectedOfferRevisionId: revisionId,
        decisionId: fixture.previewInput.decisionId,
      });
      expect(apply.status).toBe(409);
      const provenance = await full.request(
        'GET',
        path(fixture.row.id, 'application-provenance'),
      );
      expect(data(provenance)).toMatchObject({
        operation: 'CREATE',
        revisionId,
        baseRevisionId: null,
      });
      expect((await counts(fixture.selectedSupplier)).offers).toBe(1);
    } finally {
      process.env.SUPPLIER_INGESTION_CREATE_ENABLED = previous;
      await app.close();
      await startApp();
    }
  });

  it('requires current permission, Origin/CSRF context, and correct supplier and row version', async () => {
    const fixture = await accepted();
    const input = await confirmed(fixture);
    const reader = await actor(
      permissions.filter((p) => p !== 'ingestion.createOffer'),
      'no-create',
    );
    expect(
      (
        await new Agent().request(
          'POST',
          path(fixture.row.id),
          input,
          randomUUID(),
        )
      ).status,
    ).toBe(401);
    expect(
      (await reader.write('POST', path(fixture.row.id), input)).status,
    ).toBe(403);
    expect(
      (await full.request('POST', path(fixture.row.id), input, randomUUID()))
        .status,
    ).toBe(403);
    expect(
      (
        await full.write('POST', path(fixture.row.id), {
          ...input,
          expectedRowVersion: 1,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await full.write('POST', path(fixture.row.id), {
          ...input,
          supplierId: await addSupplier(),
        })
      ).status,
    ).toBe(409);
    expect((await counts(fixture.selectedSupplier)).offers).toBe(0);
  });

  it('rejected and incomplete identity candidates are ineligible', async () => {
    const rejected = await staged();
    const rejection = await decide(rejected.row.id, 'REJECT');
    const incomplete = await accepted('offers-v1', 1);
    for (const [fixture, previewInput] of [
      [
        rejected,
        {
          supplierId: rejected.selectedSupplier,
          brandId,
          decisionId: rejection.id,
          expectedRowVersion: 2,
        },
      ],
      [incomplete, incomplete.previewInput],
    ] as const) {
      const response = await full.write(
        'POST',
        path(fixture.row.id, 'create-preview'),
        previewInput,
      );
      if (response.status === 200) expect(data(response).eligible).toBe(false);
      else expect(response.status).toBe(409);
      expect((await counts(fixture.selectedSupplier)).offers).toBe(0);
    }
  });

  it('source disable, version change, or supplier archive invalidates a previously issued plan', async () => {
    for (const mode of ['DISABLED', 'VERSION', 'ARCHIVED']) {
      const fixture = await accepted();
      const input = await confirmed(fixture);
      if (mode === 'ARCHIVED') {
        const result = await full.write(
          'POST',
          `/v1/staff/suppliers/${fixture.selectedSupplier}/archive`,
          { expectedVersion: 1, reasonCode: 'DUPLICATE_ENTRY' },
        );
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      } else {
        const result = await full.write(
          'PATCH',
          `${BASE}/sources/${fixture.sourceId}`,
          {
            expectedVersion: 1,
            state: mode === 'DISABLED' ? 'DISABLED' : 'ENABLED',
            maxRows: 50,
          },
        );
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      }
      expect(
        (await full.write('POST', path(fixture.row.id), input)).status,
      ).toBe(409);
      expect((await counts(fixture.selectedSupplier)).offers).toBe(0);
    }
  });

  it('competing CREATE commands on the same row create exactly one offer', async () => {
    const fixture = await accepted();
    const other = await actor(permissions, 'same-row-race');
    const [input, otherInput] = await Promise.all([
      confirmed(fixture),
      confirmed(fixture, other),
    ]);
    const [csrf, otherCsrf] = await Promise.all([full.csrf(), other.csrf()]);
    const results = await Promise.all([
      full.request('POST', path(fixture.row.id), input, randomUUID(), csrf),
      other.request(
        'POST',
        path(fixture.row.id),
        otherInput,
        randomUUID(),
        otherCsrf,
      ),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(await counts(fixture.selectedSupplier)).toEqual({
      offers: 1,
      revisions: 1,
      applications: 1,
      audit: 1,
    });
  });

  it('supplier lock prevents concurrent exact duplicates across distinct staging rows', async () => {
    const first = await accepted();
    const secondRun = await stage('offers-v1', first.selectedSupplier);
    const secondRow = secondRun.rows[0]!;
    const secondDecision = await decide(secondRow.id);
    const second = {
      ...secondRun,
      row: secondRow,
      selectedSupplier: first.selectedSupplier,
      previewInput: {
        ...first.previewInput,
        decisionId: String(secondDecision.id),
      },
    };
    const other = await actor(permissions, 'supplier-race');
    const [bodyA, bodyB] = await Promise.all([
      confirmed(first),
      confirmed(second, other),
    ]);
    const [csrf, otherCsrf] = await Promise.all([full.csrf(), other.csrf()]);
    const results = await Promise.all([
      full.request('POST', path(first.row.id), bodyA, randomUUID(), csrf),
      other.request(
        'POST',
        path(second.row.id),
        bodyB,
        randomUUID(),
        otherCsrf,
      ),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const loser = results[0]!.status === 409 ? first : second;
    const preview = await full.write(
      'POST',
      path(loser.row.id, 'create-preview'),
      loser.previewInput,
    );
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(data(preview).eligible).toBe(false);
    expect(await counts(first.selectedSupplier)).toEqual({
      offers: 1,
      revisions: 1,
      applications: 1,
      audit: 1,
    });
  });

  it('legacy APPLY wins over CREATE when a legacy writer adds an exact active target after preview', async () => {
    const fixture = await accepted();
    const input = await confirmed(fixture);
    const existing = await full.write('POST', '/v1/staff/supplier-offers', {
      supplierId: fixture.selectedSupplier,
      brandId,
      sourceBrandText: 'TEST Instruments',
      manufacturerName: 'TEST Instruments',
      supplierPartNumber: 'TEST-0001',
      originalPartNumber: 'TEST-CTRL-001',
      modification: 'A',
      modificationEvidence: 'SPECIFIED',
      purchaseCost: '100',
      currency: 'RUB',
    });
    expect(existing.status, JSON.stringify(existing.body)).toBe(201);
    const offerId = String(data(existing).id);
    const blockedPreview = await full.write(
      'POST',
      path(fixture.row.id, 'create-preview'),
      fixture.previewInput,
    );
    expect(data(blockedPreview)).toMatchObject({
      eligible: false,
      blockedReason: 'ACTIVE_DUPLICATE',
      previewToken: null,
    });
    const other = await actor(permissions, 'legacy-apply-race');
    const [csrf, otherCsrf] = await Promise.all([full.csrf(), other.csrf()]);
    const results = await Promise.all([
      full.request('POST', path(fixture.row.id), input, randomUUID(), csrf),
      other.request(
        'POST',
        path(fixture.row.id, 'apply'),
        {
          offerId,
          expectedRowVersion: 2,
          expectedOfferVersion: 1,
          expectedOfferRevisionId: data(existing).revisionId,
          decisionId: fixture.previewInput.decisionId,
        },
        randomUUID(),
        otherCsrf,
      ),
    ]);
    expect(results.map((r) => r.status)).toEqual([409, 200]);
    expect(
      await owner.ingestionApplication.count({
        where: { rowId: fixture.row.id },
      }),
    ).toBe(1);
    expect(
      await owner.ingestionApplication.findUnique({
        where: { rowId: fixture.row.id },
      }),
    ).toMatchObject({ operation: 'UPDATE', offerId });
  });

  it('mandatory PostgreSQL audit failure rolls back all CREATE writes', async () => {
    const fixture = await accepted();
    const body = await confirmed(fixture);
    const baseline = await counts(fixture.selectedSupplier);
    const key = randomUUID();
    await owner.$executeRawUnsafe(`CREATE FUNCTION public.create_test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='supplier_offer.created' THEN RAISE EXCEPTION 'TEST CREATE audit unavailable'; END IF; RETURN NEW; END; $$`);
    await owner.$executeRawUnsafe(`CREATE TRIGGER create_test_fail_audit BEFORE INSERT ON public.audit_event
      FOR EACH ROW EXECUTE FUNCTION public.create_test_fail_audit()`);
    try {
      const response = await full.write(
        'POST',
        path(fixture.row.id),
        body,
        key,
      );
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(await counts(fixture.selectedSupplier)).toEqual(baseline);
      expect(
        await owner.ingestionCommand.count({
          where: { actorId: full.userId, key },
        }),
      ).toBe(0);
    } finally {
      await owner.$executeRawUnsafe(
        'DROP TRIGGER create_test_fail_audit ON public.audit_event',
      );
      await owner.$executeRawUnsafe(
        'DROP FUNCTION public.create_test_fail_audit()',
      );
    }
    expect(
      (await full.write('POST', path(fixture.row.id), body, key)).status,
    ).toBe(201);
  });

  it.each([
    { kind: 'preview', revoke: false },
    { kind: 'preview', revoke: true },
    { kind: 'editInspection', revoke: false },
    { kind: 'editPreview', revoke: false },
  ] as const)(
    'retries only the real RR $kind session refresh conflict (revoked=$revoke)',
    async ({ kind, revoke }) => {
      const acceptedFixture =
        kind === 'editInspection' ? null : await accepted();
      const fixture = acceptedFixture ?? (await staged());
      const created = await full.write('POST', '/v1/staff/supplier-offers', {
        supplierId: fixture.selectedSupplier,
        brandId,
        sourceBrandText: 'TEST Instruments',
        manufacturerName: 'TEST Instruments',
        originalPartNumber: 'TEST-CTRL-001',
        supplierPartNumber: 'TEST-0001',
        modification: 'A',
        modificationEvidence: 'SPECIFIED',
        purchaseCost: '100',
        currency: 'RUB',
        availabilityText: 'TEST stock',
      });
      expect(created.status).toBe(201);
      const offer = data(created);
      const offerId = String(offer.id);
      const rowId = fixture.row.id;
      const employee = await actor(
        [...permissions, 'ingestion.applyEdits'],
        'preview-session-overlap',
      );
      const service = app.get(SupplierApplyService);
      const originalPreview = service.preview.bind(service);
      const originalInspection = service.editInspection.bind(service);
      const originalEdit = service.editPreview.bind(service);

      // Observe actual transactions, without replacing an outcome or SQL
      // exception. A fresh authorized read must occur exactly twice.
      const transaction = database.$transaction.bind(database);
      let active = false;
      let attempts = 0;
      const conflicts: Array<{
        code: string;
        kind: unknown;
        sqlState: unknown;
      }> = [];
      const txSpy = vi
        .spyOn(database, '$transaction')
        .mockImplementation((async (...args: unknown[]) => {
          const observed =
            active &&
            (args[1] as { isolationLevel?: string } | undefined)
              ?.isolationLevel === 'RepeatableRead';
          if (observed) attempts++;
          try {
            return await Reflect.apply(transaction, database, args);
          } catch (error) {
            if (
              observed &&
              error instanceof Prisma.PrismaClientKnownRequestError
            ) {
              const adapter = error.meta?.driverAdapterError as
                | { cause?: { kind?: unknown; originalCode?: unknown } }
                | undefined;
              conflicts.push({
                code: error.code,
                kind: adapter?.cause?.kind,
                sqlState: adapter?.cause?.originalCode,
              });
            }
            throw error;
          }
        }) as typeof database.$transaction);

      // Enter after the request's actual StaffSessionGuard. A different RC
      // transaction locks user, then session (guard's order), and refreshes
      // or explicitly revokes only this synthetic employee's session. Query
      // PostgreSQL's actual blocking graph to establish RR has already begun;
      // merely sleeping and hoping for that interleaving is not evidence.
      let overlap = false;
      async function withSessionOverlap<T>(
        request: StaffRequest,
        read: () => Promise<T>,
      ): Promise<T> {
        expect(overlap).toBe(false);
        overlap = true;
        const staff = request.staff!;
        let result: Promise<{ value: T } | { error: unknown }> | undefined;
        active = true;
        try {
          try {
            await owner.$transaction(
              async (tx) => {
                const [holder] = await tx.$queryRaw<
                  { pid: number }[]
                >`SELECT pg_backend_pid() AS pid`;
                await tx.$queryRaw`SELECT id FROM staff_user WHERE id=${staff.id}::uuid FOR UPDATE`;
                await tx.$queryRaw`SELECT id FROM staff_session WHERE id=${staff.sessionId}::uuid FOR UPDATE`;
                result = read().then(
                  (value) => ({ value }),
                  (error) => ({ error }),
                );
                const deadline = Date.now() + 2500;
                let blocked = false;
                while (Date.now() < deadline) {
                  await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
                  const [check] = await tx.$queryRaw<{ blocked: boolean }[]>`
                  SELECT EXISTS (
                    SELECT 1 FROM pg_stat_activity a
                    WHERE a.datname=current_database() AND a.wait_event_type='Lock'
                      AND ${holder!.pid}::integer = ANY(pg_blocking_pids(a.pid))
                      AND a.query LIKE '%staff_user%FOR UPDATE%'
                  ) AS blocked`;
                  if (check?.blocked) {
                    blocked = true;
                    break;
                  }
                  await new Promise((resolve) => setTimeout(resolve, 5));
                }
                expect(blocked, 'RR preview reached actual user row lock').toBe(
                  true,
                );
                const refreshed = revoke
                  ? await tx.$executeRaw`UPDATE staff_session SET revoked_at=clock_timestamp(),revocation_reason='LOGOUT'
                    WHERE id=${staff.sessionId}::uuid AND staff_user_id=${staff.id}::uuid AND revoked_at IS NULL`
                  : await tx.$executeRaw`UPDATE staff_session SET last_seen_at=clock_timestamp()
                    WHERE id=${staff.sessionId}::uuid AND staff_user_id=${staff.id}::uuid AND revoked_at IS NULL`;
                expect(refreshed).toBe(1);
              },
              { isolationLevel: 'ReadCommitted' },
            );
          } catch (error) {
            if (result) await result;
            throw error;
          }
          const outcome = await result!;
          if ('error' in outcome) throw outcome.error;
          return outcome.value;
        } finally {
          active = false;
        }
      }
      const observed =
        kind === 'preview'
          ? vi
              .spyOn(service, 'preview')
              .mockImplementation((request, row, offer) =>
                withSessionOverlap(request, () =>
                  originalPreview(request, row, offer),
                ),
              )
          : kind === 'editInspection'
            ? vi
                .spyOn(service, 'editInspection')
                .mockImplementation((request, row, offer) =>
                  withSessionOverlap(request, () =>
                    originalInspection(request, row, offer),
                  ),
                )
            : vi
                .spyOn(service, 'editPreview')
                .mockImplementation((request, row, input) =>
                  withSessionOverlap(request, () =>
                    originalEdit(request, row, input),
                  ),
                );
      try {
        const before = await owner.supplierOfferRevision.count({
          where: { offerId },
        });
        const response =
          kind === 'preview'
            ? await employee.request(
                'GET',
                path(rowId, 'preview') + '?offerId=' + offerId,
              )
            : kind === 'editInspection'
              ? await employee.request(
                  'GET',
                  path(rowId, 'edit-inspection') + '?offerId=' + offerId,
                )
              : await employee.write('POST', path(rowId, 'edit-preview'), {
                  offerId,
                  expectedRowVersion: 2,
                  expectedOfferVersion: offer.version,
                  expectedOfferRevisionId: offer.revisionId,
                  decisionId: acceptedFixture?.previewInput.decisionId ?? null,
                  edits: {
                    availabilityText: {
                      op: 'CLEAR',
                      reason: 'TEST stock withdrawn',
                    },
                  },
                });
        console.log(
          'PREVIEW_REAL_RR_RETRY ' +
            JSON.stringify({
              kind,
              revoke,
              attempts,
              conflicts,
              status: response.status,
              overlap,
            }),
        );
        expect(overlap).toBe(true);
        expect(conflicts).toEqual([
          {
            code: 'P2010',
            kind: 'TransactionWriteConflict',
            sqlState: '40001',
          },
        ]);
        expect(attempts).toBe(2);
        expect(response.status, JSON.stringify(response.body)).toBe(
          revoke ? 401 : 200,
        );
        if (revoke) expect(response.body.code).toBe('AUTH_REQUIRED');
        else if (kind === 'preview')
          expect(data(response)).toMatchObject({
            row: { id: rowId, reviewState: 'ACCEPTED' },
            offer: { id: offerId },
          });
        else if (kind === 'editInspection')
          expect(data(response)).toMatchObject({
            rowVersion: 1,
            decisionEligible: expect.any(Boolean),
          });
        else
          expect(data(response)).toMatchObject({
            blockedReason: null,
            previewToken: expect.any(String),
          });
        expect(
          await owner.supplierOfferRevision.count({ where: { offerId } }),
        ).toBe(before);
        expect(
          await owner.ingestionApplication.count({ where: { rowId } }),
        ).toBe(0);
      } finally {
        observed.mockRestore();
        txSpy.mockRestore();
      }
    },
  );

  it('pins the exact undated price deadline across a DST boundary when clearing availability', async () => {
    const fixture = await accepted();
    const id = randomUUID(),
      revisionId = randomUUID();
    // Insert a historical synthetic immutable revision with a non-millisecond
    // instant. Do not edit an existing history row or change the shared clock.
    await owner.$transaction(async (tx) => {
      await tx.supplierOffer.create({
        data: {
          id,
          supplierId: fixture.selectedSupplier,
          state: 'ACTIVE',
          currentRevisionId: revisionId,
          createdByStaffUserId: full.userId,
          updatedByStaffUserId: full.userId,
        },
      });
      await tx.$executeRaw`
        INSERT INTO supplier_offer_revision (
          id,offer_id,revision_no,brand_id,supplier_part_number,source_brand_text,manufacturer_name,
          original_part_number,modification,modification_evidence,purchase_cost,currency,
          availability_text,origin,recorded_by_staff_user_id,recorded_at
        ) VALUES (${revisionId}::uuid,${id}::uuid,1,${brandId}::uuid,'TEST-0001','TEST Instruments','TEST Instruments',
          'TEST-CTRL-001','A','SPECIFIED',100,'RUB','TEST stock','MANUAL',${full.userId}::uuid,
          TIMESTAMPTZ '2024-03-15 01:02:03.123456+00')
      `;
    });
    const offer = await owner.supplierOffer.findUniqueOrThrow({
      where: { id },
      include: { currentRevision: true },
    });
    const base = offer.currentRevision;
    expect(base.sourceObservedAt).toBeNull();
    expect(base.expiresAt).toBeNull();
    const editor = await actor(
      [...permissions, 'ingestion.applyEdits'],
      'price-deadline',
    );
    const request = {
      offerId: offer.id,
      expectedRowVersion: fixture.previewInput.expectedRowVersion,
      expectedOfferVersion: offer.version,
      expectedOfferRevisionId: base.id,
      decisionId: fixture.previewInput.decisionId,
      edits: {
        availabilityText: { op: 'CLEAR', reason: 'TEST stock withdrawn' },
      },
    };
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    try {
      const rowId = fixture.row.id;
      const preview = await editor.write(
        'POST',
        path(rowId, 'edit-preview'),
        request,
      );
      expect(data(preview).blockedReason).toBeNull();
      const result = await editor.write('POST', path(rowId, 'apply-edits'), {
        ...request,
        previewToken: data(preview).previewToken,
        confirmed: true,
      });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      const saved = await owner.supplierOfferRevision.findUniqueOrThrow({
        where: { id: String(data(result).revisionId) },
      });
      expect(saved.availabilityText).toBeNull();
      expect(saved.sourceObservedAt).toBeNull();
      expect(saved.purchaseCost?.toString()).toBe('100');
      expect(await retainedUndatedPrice(base.id, saved.id)).toEqual({
        exact: true,
        sameMoney: true,
        recorded: '2024-03-15T01:02:03.123456Z',
        expiry: '2024-04-14T01:02:03.123456Z',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('applies explicit CLEAR once, preserves history and replays after restart', async () => {
    const createdFrom = await accepted();
    const created = await full.write(
      'POST',
      path(createdFrom.row.id),
      await confirmed(createdFrom),
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const before = data(created);
    const fixture = await stage('offers-v1', createdFrom.selectedSupplier);
    const row = fixture.rows[0]!;
    const decision = await decide(row.id);
    const request = {
      offerId: before.offerId,
      expectedRowVersion: 2,
      expectedOfferVersion: 1,
      expectedOfferRevisionId: before.revisionId,
      decisionId: decision.id,
      edits: {
        availabilityText: { op: 'CLEAR', reason: 'TEST explicit withdrawal' },
      },
    };
    const editor = await actor(
      [...permissions, 'ingestion.applyEdits'],
      'clear-editor',
    );
    const previewPath = path(row.id, 'edit-preview');
    const applyPath = path(row.id, 'apply-edits');
    expect((await full.write('POST', previewPath, request)).status).toBe(403);
    expect((await editor.request('POST', previewPath, request)).status).toBe(
      403,
    );
    expect(
      (
        await editor.write('POST', previewPath, {
          ...request,
          edits: { availabilityText: null },
        })
      ).status,
    ).toBe(400);
    const cost = await editor.write('POST', previewPath, {
      ...request,
      edits: { purchaseCost: { op: 'CLEAR', reason: 'TEST cost only' } },
    });
    expect(data(cost).blockedReason).toBe('INCONSISTENT_PRICE_CURRENCY');
    const preview = await editor.write('POST', previewPath, request);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(data(preview).blockedReason).toBeNull();
    const command = {
      ...request,
      previewToken: data(preview).previewToken,
      confirmed: true,
    };
    const key = randomUUID();
    const results = await Promise.all([
      editor.write('POST', applyPath, command, key),
      editor.write('POST', applyPath, command, key),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]?.status).toBe(200);
    expect((await editor.write('POST', applyPath, command)).status).toBe(409);
    await app.close();
    await startApp();
    const replay = await editor.write('POST', applyPath, command, key);
    expect(replay).toEqual(results[0]);
    const revision = await owner.supplierOfferRevision.findUniqueOrThrow({
      where: { id: String(data(replay).revisionId) },
    });
    expect(revision.availabilityText).toBeNull();
    expect(revision.purchaseCost?.toString()).toBe('1250');
    const previous = await owner.supplierOfferRevision.findUniqueOrThrow({
      where: { id: String(before.revisionId) },
    });
    expect(previous.availabilityText).toBeTruthy();
    const applicationId = String(data(replay).id);
    const history = await owner.ingestionApplicationEdits.findUniqueOrThrow({
      where: { applicationId },
    });
    expect(history.edits).toEqual(request.edits);
    await expect(
      owner.ingestionApplicationEdits.delete({ where: { applicationId } }),
    ).rejects.toThrow();
    const legacy = await full.request('GET', path(row.id, 'applications'));
    expect(legacy.status).toBe(200);
    expect(legacy.body.data).toEqual([
      expect.objectContaining({
        id: applicationId,
        baseRevisionId: before.revisionId,
      }),
    ]);
  });

  it('requires verified dated source evidence and explicit paired CLEAR for money', async () => {
    const initial = await accepted();
    const created = await full.write(
      'POST',
      path(initial.row.id),
      await confirmed(initial),
    );
    expect(created.status).toBe(201);
    const original = data(created);
    const editor = await actor(
      [
        ...permissions.filter((code) => code !== 'ingestion.createOffer'),
        'ingestion.applyEdits',
      ],
      'money-clear',
    );
    const sourceRun = await owner.ingestionRun.findUniqueOrThrow({
      where: { id: initial.runId },
    });
    const captured = JSON.parse(
      Buffer.from(sourceRun.rawSnapshot!).toString('utf8'),
    )[0] as Json;
    async function capture(
      observedAt: Date,
      purchaseCost: string | null,
      currency: string | null,
    ) {
      const observation = {
        ...captured,
        source_observed_at: observedAt.toISOString(),
        purchase_cost: purchaseCost,
        currency,
      };
      const bytes = Buffer.from(JSON.stringify([observation]));
      const sourceHash = createHash('sha256').update(bytes).digest('hex');
      const id = randomUUID();
      const rowId = createHash('sha256').update(id).digest('hex');
      await owner.ingestionRun.create({
        data: {
          id,
          sourceId: initial.sourceId,
          sourceVersion: sourceRun.sourceVersion,
          sourceSnapshot: sourceRun.sourceSnapshot as object,
          actorId: full.userId,
          requestId: randomUUID(),
          state: 'COMPLETE',
          processed: 1,
          candidateCount: 1,
          attempts: 1,
          rawSnapshot: bytes,
          sourceHash,
          finishedAt: new Date(),
          rows: {
            create: {
              id: rowId,
              rowNumber: 1,
              sourceHash,
              normalized: observation as Record<string, string | null>,
              warnings: [],
              modificationEvidence: 'SPECIFIED',
              reviewState: 'PENDING',
            },
          },
        },
      });
      return { rowId, sourceHash };
    }
    const moneyEdit = {
      purchaseCost: { op: 'CLEAR', reason: 'TEST supplier withdrew quote' },
      currency: { op: 'CLEAR', reason: 'TEST currency of withdrawn quote' },
    };
    const base = {
      offerId: original.offerId,
      expectedRowVersion: 2,
      expectedOfferVersion: 1,
      expectedOfferRevisionId: original.revisionId,
    };
    const today = new Date(Date.now() - 60000);
    const usd = await capture(today, '25.00', 'USD');
    const usdDecision = await decide(usd.rowId);
    const currencyMismatch = await editor.write(
      'POST',
      path(usd.rowId, 'edit-preview'),
      {
        ...base,
        decisionId: usdDecision.id,
        edits: { purchaseCost: { op: 'SET', value: '25.00' } },
      },
    );
    expect(data(currencyMismatch).blockedReason).toBe('CURRENCY_MISMATCH');
    const stale = await capture(
      new Date(Date.now() - 31 * 86400000),
      null,
      null,
    );
    const staleDecision = await decide(stale.rowId);
    const stalePreview = await editor.write(
      'POST',
      path(stale.rowId, 'edit-preview'),
      {
        ...base,
        decisionId: staleDecision.id,
        edits: moneyEdit,
        evidenceHash: stale.sourceHash,
      },
    );
    expect(data(stalePreview).blockedReason).toBe(
      'PRICE_CLEAR_EVIDENCE_REQUIRED',
    );

    const current = await capture(today, null, null);
    const inspection = await editor.request(
      'GET',
      path(current.rowId, 'edit-inspection') + '?offerId=' + original.offerId,
    );
    expect(data(inspection)).toEqual({ rowVersion: 1, decisionEligible: true });
    const decision = await decide(current.rowId);
    const input = {
      ...base,
      decisionId: decision.id,
      edits: moneyEdit,
      evidenceHash: current.sourceHash,
    };
    const preview = await editor.write(
      'POST',
      path(current.rowId, 'edit-preview'),
      input,
    );
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(
      data(preview).blockedReason,
      JSON.stringify(preview.body),
    ).toBeNull();
    const body = {
      ...input,
      previewToken: data(preview).previewToken,
      confirmed: true,
    };
    const applyPath = path(current.rowId, 'apply-edits');
    const key = randomUUID();
    await owner.$executeRawUnsafe(`CREATE FUNCTION pg_temp_unused_clear_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='supplier_offer.revised' THEN RAISE EXCEPTION 'TEST CLEAR audit unavailable'; END IF; RETURN NEW; END; $$`);
    await owner.$executeRawUnsafe(
      'CREATE TRIGGER clear_test_fail_audit BEFORE INSERT ON public.audit_event FOR EACH ROW EXECUTE FUNCTION pg_temp_unused_clear_test()',
    );
    try {
      expect((await editor.write('POST', applyPath, body, key)).status).toBe(
        500,
      );
      expect(
        await owner.ingestionApplication.findUnique({
          where: { rowId: current.rowId },
        }),
      ).toBeNull();
      expect(
        await owner.ingestionCommand.count({
          where: { actorId: editor.userId, key },
        }),
      ).toBe(0);
      expect(
        (
          await owner.supplierOffer.findUniqueOrThrow({
            where: { id: String(original.offerId) },
          })
        ).currentRevisionId,
      ).toBe(original.revisionId);
    } finally {
      await owner.$executeRawUnsafe(
        'DROP TRIGGER clear_test_fail_audit ON public.audit_event',
      );
      await owner.$executeRawUnsafe(
        'DROP FUNCTION pg_temp_unused_clear_test()',
      );
    }
    const commit = database.$transaction.bind(database);
    const afterCommit = async (...args: unknown[]) => {
      const result: unknown = await Reflect.apply(commit, database, args);
      if (
        await owner.ingestionApplication.findUnique({
          where: { rowId: current.rowId },
        })
      )
        throw new Error('TEST lost response after committed CLEAR');
      return result;
    };
    const spy = vi
      .spyOn(database, '$transaction')
      .mockImplementation(afterCommit as typeof database.$transaction);
    try {
      expect((await editor.write('POST', applyPath, body, key)).status).toBe(
        500,
      );
    } finally {
      spy.mockRestore();
    }
    await app.close();
    await startApp();
    const replay = await editor.write('POST', applyPath, body, key);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    const revision = await owner.supplierOfferRevision.findUniqueOrThrow({
      where: { id: String(data(replay).revisionId) },
    });
    expect(revision.purchaseCost).toBeNull();
    expect(revision.currency).toBeNull();
    const history = await editor.request(
      'GET',
      path(current.rowId, 'edit-history'),
    );
    expect(data(history)).toMatchObject({
      edits: moneyEdit,
      evidence: { priceEvidence: { sourceHash: current.sourceHash } },
    });
    const different = await editor.write(
      'POST',
      applyPath,
      {
        ...body,
        edits: {
          ...moneyEdit,
          currency: { op: 'CLEAR', reason: 'TEST changed payload' },
        },
      },
      key,
    );
    expect(different.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const browserOffer = await full.write('POST', '/v1/staff/supplier-offers', {
      supplierId: initial.selectedSupplier,
      brandId,
      supplierPartNumber: 'TEST-0001',
      sourceBrandText: 'TEST Instruments',
      manufacturerName: 'TEST Instruments',
      originalPartNumber: 'TEST-CTRL-001',
      modificationEvidence: 'SPECIFIED',
      modification: 'A',
      purchaseCost: '321',
      currency: 'RUB',
    });
    expect(browserOffer.status, JSON.stringify(browserOffer.body)).toBe(201);
    const browserRow = await capture(today, null, null);
    const browserRun = await owner.ingestionRow.findUniqueOrThrow({
      where: { id: browserRow.rowId },
    });
    const { reviewUiAcceptance } =
      await import('../../../scripts/r1-009a-ui-acceptance.mjs');
    await reviewUiAcceptance({
      api,
      cookies: [...editor.cookies],
      runId: browserRun.runId,
      rowId: browserRow.rowId,
      offerId: String(data(browserOffer).id),
      clear: true,
    });

    const previousClear = process.env.SUPPLIER_INGESTION_CLEAR_ENABLED;
    process.env.SUPPLIER_INGESTION_CLEAR_ENABLED = 'false';
    await app.close();
    await startApp();
    try {
      expect((await editor.write('POST', applyPath, body, key)).status).toBe(
        404,
      );
      expect(
        (await editor.request('GET', path(current.rowId, 'edit-history')))
          .status,
      ).toBe(200);
    } finally {
      process.env.SUPPLIER_INGESTION_CLEAR_ENABLED = previousClear;
      await app.close();
      await startApp();
    }

    const userRole = await owner.userRole.findFirstOrThrow({
      where: { staffUserId: editor.userId },
    });
    const permission = await owner.permission.findUniqueOrThrow({
      where: { code: 'ingestion.applyEdits' },
    });
    await owner.rolePermission.deleteMany({
      where: { roleId: userRole.roleId, permissionId: permission.id },
    });
    expect((await editor.write('POST', applyPath, body, key)).status).toBe(403);
  }, 60_000);

  it('binds reconciled UPDATE to independently confirmed evidence and current target', async () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '30');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const fixture = await staged('offers-v1');
    const baseline = await owner.ingestionRun.findUniqueOrThrow({
      where: { id: fixture.runId },
    });
    const snapshot = [
      {
        manufacturer_name: 'TEST Instruments',
        original_part_number: 'TEST-CTRL-001',
        supplier_part_number: 'TEST-0001',
        source_vat_text: 'TEST verified new VAT text',
      },
    ];
    const raw = Buffer.from(JSON.stringify(snapshot));
    const sourceHash = createHash('sha256').update(raw).digest('hex');
    const runId = randomUUID();
    const rowId = createHash('sha256').update(runId).digest('hex');
    await owner.ingestionRun.create({
      data: {
        id: runId,
        sourceId: fixture.sourceId,
        sourceVersion: baseline.sourceVersion,
        sourceSnapshot: baseline.sourceSnapshot as object,
        actorId: full.userId,
        requestId: randomUUID(),
        state: 'COMPLETE',
        processed: 1,
        candidateCount: 1,
        attempts: 1,
        rawSnapshot: raw,
        sourceHash,
        finishedAt: new Date(),
        rows: {
          create: {
            id: rowId,
            rowNumber: 1,
            sourceHash,
            normalized: snapshot[0]!,
            warnings: [],
            modificationEvidence: 'UNKNOWN',
            reviewState: 'PENDING',
          },
        },
      },
    });
    const target = await full.write('POST', '/v1/staff/supplier-offers', {
      supplierId: fixture.selectedSupplier,
      brandId,
      supplierPartNumber: 'TEST-0001',
      manufacturerName: 'TEST Instruments',
      originalPartNumber: 'TEST-CTRL-001',
      modificationEvidence: 'SPECIFIED',
      modification: 'A',
      purchaseCost: '0.0000001',
      currency: 'RUB',
      sourceVatText: 'TEST older value',
    });
    expect(target.status, JSON.stringify(target.body)).toBe(201);
    const decision = await decide(rowId);
    const evidenceId = randomUUID();
    const oldEvidenceId = randomUUID();
    const testDigest = createHash('sha256')
      .update('TEST independently verified data')
      .digest('hex');
    for (const [id, date] of [
      [evidenceId, new Date(Date.now() - 60_000)],
      [oldEvidenceId, new Date(Date.now() - 366 * 86400000)],
    ] as const) {
      await owner.$executeRaw`
        INSERT INTO public.ingestion_identity_evidence
          (id,source_id,source_version,kind,reference,artifact_version,artifact_digest,attested_at,brand_id,manufacturer_name,part_number,modification_evidence,modification)
        VALUES (${id}::uuid,${fixture.sourceId}::uuid,1,'MANUFACTURER_DOCUMENT','TEST controlled manufacturer document','TEST 1',
          ${testDigest},${date},${brandId}::uuid,'TEST Instruments','TEST-CTRL-001','SPECIFIED','A')
      `;
    }
    const reviewer = await actor(
      [...permissions, 'ingestion.reconcile.approve'],
      'reconcile-reviewer',
    );
    const executor = await actor(
      [
        ...permissions,
        'ingestion.reconcile.submit',
        'ingestion.reconcile.approve',
        'ingestion.reconcile.execute',
      ],
      'reconcile-executor',
    );
    const endpoint = path(rowId, 'identity-reconciliations');
    const dbOffer = data(target);
    const body = {
      offerId: dbOffer.id,
      expectedOfferVersion: dbOffer.version,
      expectedOfferRevisionId: dbOffer.revisionId,
      expectedRowVersion: 2,
      decisionId: decision.id,
      reason: 'TEST reconcile known part with documented variant',
      evidenceId,
    };
    expect((await full.write('POST', endpoint, body)).status).toBe(403);
    expect(
      (
        await executor.write('POST', endpoint, {
          ...body,
          evidenceId: oldEvidenceId,
        })
      ).status,
    ).toBe(409);
    const revokedEvidence = randomUUID();
    await owner.$executeRaw`
      INSERT INTO public.ingestion_identity_evidence
       (id,source_id,source_version,kind,reference,artifact_version,artifact_digest,attested_at,brand_id,manufacturer_name,part_number,modification_evidence,modification)
      SELECT ${revokedEvidence}::uuid,source_id,source_version,kind,reference,artifact_version,artifact_digest,
       attested_at,brand_id,manufacturer_name,part_number,modification_evidence,modification
      FROM public.ingestion_identity_evidence WHERE id=${evidenceId}::uuid
    `;
    const revoked = await executor.write('POST', endpoint, {
      ...body,
      evidenceId: revokedEvidence,
    });
    expect(revoked.status).toBe(201);
    await owner.$executeRaw`INSERT INTO public.ingestion_identity_evidence_revocation(evidence_id,reference)
      VALUES (${revokedEvidence}::uuid,'TEST issuer withdrawal')`;
    const revokedData = data(revoked);
    expect(
      (
        await reviewer.write(
          'POST',
          endpoint + '/' + revokedData.id + '/confirm',
          {
            digest: revokedData.digest,
            reason: 'TEST revoke',
            acknowledgedDuplicateIds: [],
          },
        )
      ).status,
    ).toBe(409);
    const submitted = await executor.write('POST', endpoint, body);
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    const entry = data(submitted);
    expect((await executor.write('POST', endpoint, body)).status).toBe(409);
    const confirmation = endpoint + '/' + entry.id + '/confirm';
    const application = endpoint + '/' + entry.id + '/apply';
    const confirmedInput = {
      digest: entry.digest,
      reason: 'TEST compare exact reference and target',
      acknowledgedDuplicateIds: [],
    };
    expect(
      (await executor.write('POST', confirmation, confirmedInput)).status,
    ).toBe(403);
    expect(
      (
        await reviewer.write('POST', confirmation, {
          ...confirmedInput,
          digest: 'f'.repeat(64),
        })
      ).status,
    ).toBe(409);
    const approved = await Promise.all([
      reviewer.write('POST', confirmation, confirmedInput),
      reviewer.write('POST', confirmation, confirmedInput),
    ]);
    expect(approved.map((value) => value.status).sort()).toEqual([200, 409]);
    expect(
      (
        await reviewer.write('POST', application, {
          digest: entry.digest,
          confirmed: true,
          acknowledgedDuplicateIds: [],
        })
      ).status,
    ).toBe(403);
    const key = randomUUID();
    const executeInput = {
      digest: entry.digest,
      confirmed: true,
      acknowledgedDuplicateIds: [],
    };
    await owner.$executeRawUnsafe(`CREATE FUNCTION public.update_identity_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='ingestion.identity.executed' THEN RAISE EXCEPTION 'TEST UPDATE identity audit failure'; END IF; RETURN NEW; END; $$`);
    await owner.$executeRawUnsafe(
      'CREATE TRIGGER update_identity_fail_audit BEFORE INSERT ON public.audit_event FOR EACH ROW EXECUTE FUNCTION public.update_identity_fail_audit()',
    );
    try {
      expect(
        (await executor.write('POST', application, executeInput, key)).status,
      ).toBe(500);
      expect(
        await owner.ingestionApplication.findUnique({ where: { rowId } }),
      ).toBeNull();
      expect(
        await owner.ingestionCommand.count({
          where: { actorId: executor.userId, key },
        }),
      ).toBe(0);
    } finally {
      await owner.$executeRawUnsafe(
        'DROP TRIGGER update_identity_fail_audit ON public.audit_event',
      );
      await owner.$executeRawUnsafe(
        'DROP FUNCTION public.update_identity_fail_audit()',
      );
    }

    const transaction = database.$transaction.bind(database);
    const lost = vi.spyOn(database, '$transaction').mockImplementation((async (
      ...args: unknown[]
    ) => {
      const result = await Reflect.apply(transaction, database, args);
      if (await owner.ingestionApplication.findUnique({ where: { rowId } }))
        throw new Error('TEST lost UPDATE identity response after COMMIT');
      return result;
    }) as typeof database.$transaction);
    try {
      expect(
        (await executor.write('POST', application, executeInput, key)).status,
      ).toBe(500);
    } finally {
      lost.mockRestore();
    }
    await app.close();
    await startApp();
    const applied = await executor.write(
      'POST',
      application,
      executeInput,
      key,
    );
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(
      (
        await executor.write(
          'POST',
          application,
          {
            digest: entry.digest,
            confirmed: true,
            acknowledgedDuplicateIds: [],
          },
          key,
        )
      ).body,
    ).toEqual(applied.body);
    expect(
      (
        await executor.write('POST', application, {
          digest: entry.digest,
          confirmed: true,
          acknowledgedDuplicateIds: [],
        })
      ).status,
    ).toBe(409);
    const revised = await owner.supplierOfferRevision.findUniqueOrThrow({
      where: { id: String(data(applied).revisionId) },
    });
    expect(revised).toMatchObject({
      sourceVatText: snapshot[0]!.source_vat_text,
      brandId,
      originalPartNumber: 'TEST-CTRL-001',
      modification: 'A',
    });
    expect(
      await retainedUndatedPrice(String(dbOffer.revisionId), revised.id),
    ).toMatchObject({
      exact: true,
      sameMoney: true,
    });
    const legacy = await full.request('GET', path(rowId, 'applications'));
    expect(legacy.body.data).toEqual([
      expect.objectContaining({
        id: data(applied).id,
        baseRevisionId: dbOffer.revisionId,
      }),
    ]);
    const relatedAudit = await owner.auditEvent.findMany({
      where: {
        changes: { path: ['submissionId'], equals: String(entry.id) },
      },
      select: { action: true },
      orderBy: { occurredAt: 'asc' },
    });
    expect(relatedAudit.map((item) => item.action)).toEqual([
      'ingestion.identity.submitted',
      'ingestion.identity.confirmed',
      'ingestion.identity.executed',
    ]);
    const { reviewUiAcceptance } =
      await import('../../../scripts/r1-009a-ui-acceptance.mjs');
    const browserSnapshot = [
      { ...snapshot[0]!, source_vat_text: 'TEST browser applied evidence' },
    ];
    const browserRaw = Buffer.from(JSON.stringify(browserSnapshot));
    const browserHash = createHash('sha256').update(browserRaw).digest('hex');
    const browserRun = randomUUID();
    const browserRow = createHash('sha256').update(browserRun).digest('hex');
    await owner.ingestionRun.create({
      data: {
        id: browserRun,
        sourceId: fixture.sourceId,
        sourceVersion: baseline.sourceVersion,
        sourceSnapshot: baseline.sourceSnapshot as object,
        actorId: full.userId,
        requestId: randomUUID(),
        state: 'COMPLETE',
        processed: 1,
        candidateCount: 1,
        attempts: 1,
        rawSnapshot: browserRaw,
        sourceHash: browserHash,
        finishedAt: new Date(),
        rows: {
          create: {
            id: browserRow,
            rowNumber: 1,
            sourceHash: browserHash,
            normalized: browserSnapshot[0]!,
            warnings: [],
            modificationEvidence: 'UNKNOWN',
            reviewState: 'PENDING',
          },
        },
      },
    });
    await reviewUiAcceptance({
      api,
      cookies: [...executor.cookies],
      runId: browserRun,
      rowId: browserRow,
      offerId: String(dbOffer.id),
      identityJourney: {
        evidenceId,
        approverCookies: [...reviewer.cookies],
        executorCookies: [...executor.cookies],
      },
    });
    expect(
      await owner.ingestionApplication.findUnique({
        where: { rowId: browserRow },
      }),
    ).toMatchObject({ operation: 'UPDATE', offerId: dbOffer.id });
    await expect(
      owner.$executeRaw`UPDATE public.ingestion_identity_submission SET reason='changed' WHERE id=${String(entry.id)}::uuid`,
    ).rejects.toThrow();
    const role = await owner.userRole.findFirstOrThrow({
      where: { staffUserId: executor.userId },
    });
    const executionPermission = await owner.permission.findFirstOrThrow({
      where: { code: 'ingestion.reconcile.execute' },
    });
    await owner.rolePermission.deleteMany({
      where: { roleId: role.roleId, permissionId: executionPermission.id },
    });
    expect(
      (await executor.write('POST', application, executeInput, key)).status,
    ).toBe(403);
  }, 120_000);

  it('creates a reconciled identity only after separate approval and archived-match acknowledgement', async () => {
    const fixture = await accepted('offers-v1', 1);
    const rowId = fixture.row.id;
    const pathTo = path(rowId, 'identity-reconciliations');
    const evidence = randomUUID();
    const hash = createHash('sha256')
      .update('TEST verified manufacturer document')
      .digest('hex');
    await owner.$executeRaw`
      INSERT INTO public.ingestion_identity_evidence
        (id,source_id,source_version,kind,reference,artifact_version,artifact_digest,attested_at,brand_id,
         manufacturer_name,part_number,modification_evidence,modification)
      VALUES (${evidence}::uuid,${fixture.sourceId}::uuid,1,'MANUFACTURER_DOCUMENT','TEST approved document','TEST 1',
        ${hash},clock_timestamp(),${brandId}::uuid,'TEST Instruments','TEST-IF-002','CONFIRMED_NONE',NULL)
    `;
    const old = await full.write('POST', '/v1/staff/supplier-offers', {
      supplierId: fixture.selectedSupplier,
      brandId,
      supplierPartNumber: 'TEST-0002',
      manufacturerName: 'TEST Instruments',
      originalPartNumber: 'TEST-IF-002',
      modificationEvidence: 'CONFIRMED_NONE',
      modification: null,
    });
    expect(old.status, JSON.stringify(old.body)).toBe(201);
    const oldId = String(data(old).id);
    const requester = await actor(
      [
        ...permissions,
        'ingestion.reconcile.submit',
        'ingestion.reconcile.execute',
      ],
      'reconcile-create-requester',
    );
    const approver = await actor(
      [
        ...permissions,
        'ingestion.reconcile.approve',
        'ingestion.reconcile.execute',
      ],
      'reconcile-create-approver',
    );
    const createInput = {
      expectedRowVersion: 2,
      decisionId: fixture.previewInput.decisionId,
      evidenceId: evidence,
      reason:
        'TEST verified manufacturer evidence and archived offer replacement',
    };
    expect(
      (await requester.write('POST', pathTo + '/create', createInput)).status,
    ).toBe(409);
    const archive = await full.write(
      'POST',
      '/v1/staff/supplier-offers/' + oldId + '/archive',
      {
        expectedVersion: 1,
        reasonCode: 'TEST_ARCHIVE',
      },
    );
    expect(archive.status, JSON.stringify(archive.body)).toBe(200);
    const submitted = await requester.write(
      'POST',
      pathTo + '/create',
      createInput,
    );
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    const entry = data(submitted);
    expect(entry.archivedDuplicateIds).toEqual([oldId]);
    const approval = pathTo + '/' + entry.id + '/confirm-create';
    const execute = pathTo + '/' + entry.id + '/create-offer';
    const command = {
      digest: entry.digest,
      confirmed: true,
      acknowledgedDuplicateIds: [oldId],
    };
    expect((await requester.write('POST', execute, command)).status).toBe(409);
    expect(
      (
        await approver.write('POST', approval, {
          digest: entry.digest,
          reason: 'TEST independently checked archive',
          acknowledgedDuplicateIds: [],
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await approver.write('POST', approval, {
          digest: entry.digest,
          reason: 'TEST independently checked archive',
          acknowledgedDuplicateIds: [oldId],
        })
      ).status,
    ).toBe(200);
    expect(
      await owner.ingestionApplication.findUnique({ where: { rowId } }),
    ).toBeNull();
    expect((await approver.write('POST', execute, command)).status).toBe(403);
    const other = await stage('offers-v1', fixture.selectedSupplier);
    const otherRow = other.rows[1]!;
    const otherDecision = await decide(otherRow.id);
    const otherEvidence = randomUUID();
    await owner.$executeRaw`
      INSERT INTO public.ingestion_identity_evidence
        (id,source_id,source_version,kind,reference,artifact_version,artifact_digest,attested_at,brand_id,
         manufacturer_name,part_number,modification_evidence,modification)
      SELECT ${otherEvidence}::uuid,${other.sourceId}::uuid,source_version,kind,reference,artifact_version,artifact_digest,attested_at,
        brand_id,manufacturer_name,part_number,modification_evidence,modification
      FROM public.ingestion_identity_evidence WHERE id=${evidence}::uuid
    `;
    const otherPath = path(otherRow.id, 'identity-reconciliations');
    const otherSubmission = await requester.write(
      'POST',
      otherPath + '/create',
      {
        ...createInput,
        evidenceId: otherEvidence,
        decisionId: otherDecision.id,
      },
    );
    expect(otherSubmission.status, JSON.stringify(otherSubmission.body)).toBe(
      201,
    );
    const competing = data(otherSubmission);
    expect(
      (
        await approver.write(
          'POST',
          otherPath + '/' + competing.id + '/confirm-create',
          {
            digest: competing.digest,
            reason: 'TEST independent archived duplicate review',
            acknowledgedDuplicateIds: [oldId],
          },
        )
      ).status,
    ).toBe(200);

    const key = randomUUID();
    const otherKey = randomUUID();
    const otherExecute = otherPath + '/' + competing.id + '/create-offer';
    const otherCommand = { ...command, digest: competing.digest };
    const [first, second] = await Promise.all([
      requester.write('POST', execute, command, key),
      requester.write('POST', otherExecute, otherCommand, otherKey),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const firstWon = first.status === 201;
    const done = firstWon ? first : second;
    const winnerRow = firstWon ? rowId : otherRow.id;
    const winnerPath = firstWon ? pathTo : otherPath;
    const loser = firstWon ? second : first;
    expect(loser.body.fields).toEqual([
      { field: 'duplicate', code: 'ACTIVE_DUPLICATE' },
    ]);
    const saved = data(done);
    expect(saved).toMatchObject({
      operation: 'CREATE',
      baseRevisionId: null,
      version: 1,
    });
    await app.close();
    await startApp();
    expect(
      (
        await requester.write(
          'POST',
          firstWon ? execute : otherExecute,
          firstWon ? command : otherCommand,
          firstWon ? key : otherKey,
        )
      ).body,
    ).toEqual(done.body);
    const revision = await owner.supplierOfferRevision.findUniqueOrThrow({
      where: { id: String(saved.revisionId) },
    });
    expect(revision).toMatchObject({
      revisionNo: 1,
      brandId,
      modificationEvidence: 'CONFIRMED_NONE',
      modification: null,
      originalPartNumber: 'TEST-IF-002',
    });
    const history = await requester.request('GET', winnerPath);
    expect(history.status).toBe(200);
    expect(history.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          execution: { application_id: saved.id },
        }),
      ]),
    );
    expect(
      (await requester.request('GET', path(winnerRow, 'applications'))).body
        .data,
    ).toEqual([]);
    const browserFixture = await staged('offers-v1', 1);
    const browserEvidence = randomUUID();
    await owner.$executeRaw`
      INSERT INTO public.ingestion_identity_evidence
       (id,source_id,source_version,kind,reference,artifact_version,artifact_digest,attested_at,brand_id,
        manufacturer_name,part_number,modification_evidence,modification)
      SELECT ${browserEvidence}::uuid,${browserFixture.sourceId}::uuid,source_version,
        kind,reference,artifact_version,artifact_digest,attested_at,brand_id,manufacturer_name,part_number,modification_evidence,modification
      FROM public.ingestion_identity_evidence WHERE id=${evidence}::uuid
    `;
    const { reviewUiAcceptance } =
      await import('../../../scripts/r1-009a-ui-acceptance.mjs');
    await reviewUiAcceptance({
      api,
      cookies: [...requester.cookies],
      runId: browserFixture.runId,
      rowId: browserFixture.row.id,
      offerId: '',
      identityJourney: {
        operation: 'CREATE',
        evidenceId: browserEvidence,
        approverCookies: [...approver.cookies],
        executorCookies: [...requester.cookies],
      },
    });
    expect(
      await owner.ingestionApplication.findUnique({
        where: { rowId: browserFixture.row.id },
      }),
    ).toMatchObject({
      operation: 'CREATE',
      baseRevisionId: null,
      version: 1,
    });
  }, 120_000);

  it('lost reply after an actual COMMIT replays after restart, and revocation then denies replay', async () => {
    const fixture = await accepted();
    const input = await confirmed(fixture);
    const key = randomUUID();
    const transaction = database.$transaction.bind(database);
    let committed = false;
    const failAfterCommit = async (...args: unknown[]) => {
      const result: unknown = await Reflect.apply(transaction, database, args);
      if (
        !committed &&
        (await owner.ingestionApplication.findUnique({
          where: { rowId: fixture.row.id },
        }))
      ) {
        committed = true;
        throw new Error('TEST reply lost after committed CREATE');
      }
      return result;
    };
    const spy = vi
      .spyOn(database, '$transaction')
      .mockImplementation(failAfterCommit as typeof database.$transaction);
    try {
      expect(
        (await full.write('POST', path(fixture.row.id), input, key)).status,
      ).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(committed).toBe(true);
    const stored = await owner.ingestionApplication.findUniqueOrThrow({
      where: { rowId: fixture.row.id },
    });
    await app.close();
    await startApp();
    const replay = await full.write('POST', path(fixture.row.id), input, key);
    expect(replay.status, JSON.stringify(replay.body)).toBe(201);
    expect(data(replay).revisionId).toBe(stored.revisionId);
    const userRole = await owner.userRole.findFirstOrThrow({
      where: { staffUserId: full.userId },
    });
    const permission = await owner.permission.findUniqueOrThrow({
      where: { code: 'ingestion.createOffer' },
    });
    await owner.rolePermission.deleteMany({
      where: { roleId: userRole.roleId, permissionId: permission.id },
    });
    expect(
      (await full.write('POST', path(fixture.row.id), input, key)).status,
    ).toBe(403);
    expect(await counts(fixture.selectedSupplier)).toEqual({
      offers: 1,
      revisions: 1,
      applications: 1,
      audit: 1,
    });
  });
});
