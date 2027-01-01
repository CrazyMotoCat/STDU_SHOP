import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createApiApp } from '../src/app.factory.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
import {
  DATABASE,
  type PrismaDatabase,
} from '../src/database/database.module.js';
import { SuppliersService } from '../src/suppliers/suppliers.service.js';
import { SupplierIngestionWorker } from '../src/supplier-ingestion/supplier-ingestion.worker.js';

type Json = Record<string, unknown>;
type Result = { status: number; body: Json };
const enabled =
  process.env.R1_008B_TEST_ENABLED === 'true' &&
  process.env.R1_009A_TEST_ENABLED === 'true';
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
];
let owner: PrismaClient;
let database: PrismaDatabase;
let app: Awaited<ReturnType<typeof createApiApp>>;
let worker: SupplierIngestionWorker;
let api = '';
let full: Agent;
let supplierId = '';
let products = 0;
let matches = 0;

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
  const email = `TEST-r1-009a-${label}-${id}@example.invalid`;
  const password = `TEST R1-009A ${randomBytes(24).toString('base64url')}!`;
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

function offerFields(overrides: Json = {}) {
  return {
    brandId: null,
    manufacturerName: 'TEST Instruments',
    originalPartNumber: 'TEST-CTRL-001',
    modification: 'A',
    modificationEvidence: 'SPECIFIED',
    supplierPartNumber: 'TEST-0001',
    sourceBrandText: 'TEST Instruments',
    offerName: 'TEST manually verified offer name',
    purchaseCost: '1000',
    currency: 'RUB',
    sourceVatText: 'TEST previous tax text',
    availabilityText: 'TEST previous availability',
    leadTimeText: 'TEST preserve this delivery window',
    sourceObservedAt: '2025-11-07T00:00:00.000Z',
    expiresAt: '2026-01-01T00:00:00.000Z',
    sourceUrl: 'https://mock.invalid/offers/previous',
    ...overrides,
  };
}

async function createOffer(overrides: Json = {}) {
  const result = await full.write('POST', '/v1/staff/supplier-offers', {
    supplierId,
    ...offerFields(overrides),
  });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return data(result);
}

async function stage(fixtureKey = 'offers-v1', selectedSupplier = supplierId) {
  const created = await full.write('POST', `${BASE}/sources`, {
    supplierId: selectedSupplier,
    adapterVersion: 'fixture-json/1',
    fixtureKey,
    maxRows: 100,
    maxAttempts: 3,
    timeoutMs: 10000,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return runSource(String(data(created).id));
}

async function runSource(sourceId: string) {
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

// Insert a new controlled snapshot and candidate for source values not present
// in the two fixed fixtures. Never rewrite an existing row. The subsequent
// preview, individual decision and APPLY all use the real staff HTTP routes.
async function captureFixtureRow(
  fixture: Awaited<ReturnType<typeof stage>>,
  overrides: Json,
) {
  const originalRun = await owner.ingestionRun.findUniqueOrThrow({
    where: { id: fixture.runId },
  });
  const first = fixture.rows[0]!;
  const original = JSON.parse(
    Buffer.from(originalRun.rawSnapshot!).toString('utf8'),
  )[0] as Json;
  const bytes = Buffer.from(JSON.stringify([{ ...original, ...overrides }]));
  const sourceHash = createHash('sha256').update(bytes).digest('hex');
  const runId = randomUUID();
  const rowId = createHash('sha256')
    .update(runId + ':' + sourceHash + ':fixture-json/1:1')
    .digest('hex');
  const normalized = {
    ...(first.normalized as Json),
    ...overrides,
  } as Record<string, string | null>;
  const warnings = [...(first.warnings as string[])];
  if (normalized.purchase_cost === null && !warnings.includes('PRICE_UNKNOWN'))
    warnings.push('PRICE_UNKNOWN');
  await owner.ingestionRun.create({
    data: {
      id: runId,
      sourceId: fixture.sourceId,
      sourceVersion: originalRun.sourceVersion,
      sourceSnapshot: originalRun.sourceSnapshot as object,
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
          normalized,
          warnings,
          modificationEvidence: 'SPECIFIED',
          reviewState: 'PENDING',
        },
      },
    },
  });
  return { rowId, decision: await decide(rowId) };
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

async function preview(rowId: string, offerId: string, agent = full) {
  const result = await agent.request(
    'GET',
    `${BASE}/rows/${rowId}/preview?offerId=${offerId}`,
  );
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return data(result);
}

function applyInput(offer: Json, decision: Json, expectedRowVersion = 2) {
  return {
    offerId: offer.id,
    expectedRowVersion,
    expectedOfferVersion: offer.version,
    expectedOfferRevisionId: offer.revisionId,
    decisionId: decision.id,
  };
}

describe.skipIf(!enabled)(
  'R1-009A isolated supplier review and intentional manual application',
  () => {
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
      app = await createApiApp();
      await app.listen(0, '127.0.0.1');
      api = `http://127.0.0.1:${app.getHttpServer().address().port}`;
      database = app.get<PrismaDatabase>(DATABASE);
      worker = app.get(SupplierIngestionWorker);
      full = await actor(permissions, 'full');
      const supplier = await full.write('POST', '/v1/staff/suppliers', {
        legalName: 'TEST R1-009A synthetic supplier',
      });
      expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
      supplierId = String(data(supplier).id);
      products = await owner.catalogProduct.count();
      matches = await owner.productMatchProposal.count();
    }, 60000);

    afterAll(async () => {
      vi.restoreAllMocks();
      if (owner) {
        expect(await owner.catalogProduct.count()).toBe(products);
        expect(await owner.productMatchProposal.count()).toBe(matches);
      }
      await app?.close();
      await owner?.$disconnect();
    });

    it('REV-01: authentication, separate write permission and CSRF protect preview and APPLY', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const decision = await decide(row.id);
      const input = applyInput(offer, decision);
      const anonymous = new Agent();
      expect(
        (
          await anonymous.request(
            'GET',
            `${BASE}/rows/${row.id}/preview?offerId=${offer.id}`,
          )
        ).status,
      ).toBe(401);
      expect(
        (await anonymous.write('POST', `${BASE}/rows/${row.id}/apply`, input))
          .status,
      ).toBe(401);
      const reviewer = await actor(
        permissions.filter((code) => code !== 'suppliers.offers.write'),
        'review-only',
      );
      expect(
        (await reviewer.write('POST', `${BASE}/rows/${row.id}/apply`, input))
          .status,
      ).toBe(403);
      expect(
        (
          await full.request(
            'POST',
            `${BASE}/rows/${row.id}/apply`,
            input,
            randomUUID(),
          )
        ).status,
      ).toBe(403);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(1);
    });

    it('REV-02: ACCEPT alone does not write; explicit APPLY appends one immutable revision and provenance', async () => {
      const { rows, runId, sourceId } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const before = await owner.supplierOfferRevision.findUniqueOrThrow({
        where: { id: String(offer.revisionId) },
      });
      const decision = await decide(row.id);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(1);
      const comparison = await preview(row.id, String(offer.id));
      expect(comparison.eligible).toBe(true);
      expect(comparison.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'purchaseCost', state: 'CHANGED' }),
          expect.objectContaining({ field: 'leadTimeText', state: 'MISSING' }),
        ]),
      );
      const applied = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        applyInput(offer, decision),
      );
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      const result = data(applied);
      const current = await owner.supplierOffer.findUniqueOrThrow({
        where: { id: String(offer.id) },
        include: { currentRevision: true },
      });
      expect(current.version).toBe(2);
      expect(current.currentRevisionId).toBe(result.revisionId);
      expect(current.currentRevision.purchaseCost?.toString()).toBe('1250');
      expect(current.currentRevision.currency).toBe('RUB');
      expect(current.currentRevision.leadTimeText).toBe(before.leadTimeText);
      expect(current.currentRevision.expiresAt).toEqual(before.expiresAt);
      expect(current.currentRevision.offerName).toBe(before.offerName);
      expect(current.currentRevision.brandId).toBe(before.brandId);
      expect(current.currentRevision.manufacturerName).toBe(
        before.manufacturerName,
      );
      expect(current.currentRevision.originalPartNumber).toBe(
        before.originalPartNumber,
      );
      expect(current.currentRevision.origin).toBe('MANUAL');
      expect(
        await owner.supplierOfferRevision.findUniqueOrThrow({
          where: { id: before.id },
        }),
      ).toEqual(before);
      const provenance = await owner.ingestionApplication.findUniqueOrThrow({
        where: { rowId: row.id },
      });
      expect(provenance).toMatchObject({
        sourceId,
        runId,
        rowId: row.id,
        decisionId: decision.id,
        actorId: full.userId,
        offerId: offer.id,
        revisionId: result.revisionId,
        baseRevisionId: before.id,
      });
      const history = await full.request(
        'GET',
        `${BASE}/rows/${row.id}/applications`,
      );
      expect(history.status).toBe(200);
      expect(history.body.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: row.id,
            revisionId: result.revisionId,
          }),
        ]),
      );
      const detail = await full.request(
        'GET',
        `/v1/staff/supplier-offers/${offer.id}`,
      );
      expect(data(detail).freshness).toBe('STALE');
      await expect(
        owner.$executeRaw`UPDATE ingestion_application SET actor_id = ${full.userId}::uuid WHERE row_id = ${row.id}`,
      ).rejects.toThrow();
      await expect(
        owner.$executeRaw`DELETE FROM ingestion_application WHERE row_id = ${row.id}`,
      ).rejects.toThrow();
    });

    it('B05: distinct manual runs at the same observed instant do not append another offer revision', async () => {
      const first = await stage();
      const firstRow = first.rows[0]!;
      const normalized = firstRow.normalized as Json;
      expect(normalized.source_observed_at).toBe('2026-11-07T00:00:00Z');
      const sameFacts = {
        purchaseCost: normalized.purchase_cost,
        currency: normalized.currency,
        sourceVatText: normalized.source_vat_text,
        availabilityText: normalized.availability_text,
        sourceUrl: normalized.source_url,
      };
      // Only the observation instant is actually different. The first
      // deliberate APPLY must still append exactly one revision.
      const offer = await createOffer(sameFacts);
      const firstDecision = await decide(firstRow.id);
      const initial = await preview(firstRow.id, String(offer.id));
      expect(initial.eligible).toBe(true);
      expect(
        (initial.fields as Json[])
          .filter(({ state }) => state === 'CHANGED' || state === 'NEW')
          .map(({ field }) => field),
      ).toEqual(['sourceObservedAt']);
      const applied = await full.write(
        'POST',
        `${BASE}/rows/${firstRow.id}/apply`,
        applyInput(offer, firstDecision),
      );
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      const before = await owner.supplierOffer.findUniqueOrThrow({
        where: { id: String(offer.id) },
        include: { currentRevision: true },
      });
      const base = await owner.supplierOfferRevision.findUniqueOrThrow({
        where: { id: String(offer.revisionId) },
      });
      expect(before.version).toBe(2);
      // Inspect the persisted instant in PostgreSQL, not the driver's Date
      // projection, which can shift on a non-UTC host. Preserve all six
      // digits so a sub-millisecond discrepancy also fails this regression.
      const [stored] = await owner.$queryRaw<{ observed: string | null }[]>`
        SELECT to_char(source_observed_at AT TIME ZONE 'UTC',
                       'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed
        FROM supplier_offer_revision WHERE id=${before.currentRevisionId}::uuid
      `;
      expect(stored?.observed).toBe('2026-11-07T00:00:00.000000Z');
      expect(before.currentRevision.expiresAt).toEqual(base.expiresAt);
      expect(before.currentRevision.leadTimeText).toBe(base.leadTimeText);
      const second = await runSource(first.sourceId);
      const secondRow = second.rows[0]!;
      expect(second.runId).not.toBe(first.runId);
      expect(secondRow.id).not.toBe(firstRow.id);
      expect(secondRow.sourceHash).toBe(firstRow.sourceHash);
      expect(secondRow.normalized).toEqual(firstRow.normalized);
      const secondDecision = await decide(secondRow.id);
      const unchanged = await preview(secondRow.id, String(offer.id));
      expect(unchanged.fields).toEqual(
        expect.arrayContaining([
          {
            field: 'sourceObservedAt',
            current: '2026-11-07T00:00:00.000Z',
            proposed: '2026-11-07T00:00:00Z',
            state: 'UNCHANGED',
          },
          expect.objectContaining({ field: 'leadTimeText', state: 'MISSING' }),
        ]),
      );
      expect(unchanged).toMatchObject({
        eligible: false,
        blockedReason: 'NO_CHANGED_FIELDS',
      });
      const revisedAuditCount = await owner.auditEvent.count({
        where: { action: 'supplier_offer.revised', entityId: String(offer.id) },
      });
      const linkHistory = await owner.productMatchProposal.findMany({
        where: { offerId: String(offer.id) },
        orderBy: { id: 'asc' },
      });
      const input = applyInput(
        {
          id: before.id,
          version: before.version,
          revisionId: before.currentRevisionId,
        },
        secondDecision,
      );
      const key = randomUUID();
      const rejected = await full.write(
        'POST',
        `${BASE}/rows/${secondRow.id}/apply`,
        input,
        key,
      );
      expect(rejected.status).toBe(409);
      expect(rejected.body.code).toBe('INVALID_STATE_TRANSITION');
      const replay = await full.write(
        'POST',
        `${BASE}/rows/${secondRow.id}/apply`,
        input,
        key,
      );
      expect(replay).toEqual(rejected);
      expect(
        await owner.supplierOffer.findUniqueOrThrow({
          where: { id: before.id },
          include: { currentRevision: true },
        }),
      ).toEqual(before);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: before.id },
        }),
      ).toBe(2);
      expect(
        await owner.ingestionApplication.count({
          where: { offerId: before.id },
        }),
      ).toBe(1);
      expect(
        await owner.ingestionApplication.count({
          where: { rowId: secondRow.id },
        }),
      ).toBe(0);
      expect(
        await owner.auditEvent.count({
          where: { action: 'supplier_offer.revised', entityId: before.id },
        }),
      ).toBe(revisedAuditCount);
      expect(
        await owner.productMatchProposal.findMany({
          where: { offerId: before.id },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(linkHistory);
      expect(
        await owner.supplierOfferRevision.findUniqueOrThrow({
          where: { id: base.id },
        }),
      ).toEqual(base);

      // An offset spelling of the same instant is also a no-op, whereas a
      // missing stored instant is genuinely NEW and may be applied manually.
      const offsetOffer = await createOffer({
        ...sameFacts,
        sourceObservedAt: '2026-11-07T10:00:00.000000+10:00',
      });
      expect(await preview(secondRow.id, String(offsetOffer.id))).toMatchObject(
        {
          eligible: false,
          blockedReason: 'NO_CHANGED_FIELDS',
          fields: expect.arrayContaining([
            expect.objectContaining({
              field: 'sourceObservedAt',
              state: 'UNCHANGED',
            }),
          ]),
        },
      );
      const undatedOffer = await createOffer({
        ...sameFacts,
        sourceObservedAt: null,
      });
      expect(
        await preview(secondRow.id, String(undatedOffer.id)),
      ).toMatchObject({
        eligible: true,
        blockedReason: null,
        fields: expect.arrayContaining([
          expect.objectContaining({
            field: 'sourceObservedAt',
            current: null,
            state: 'NEW',
          }),
        ]),
      });
    });

    it('B05: native offset, fractional change and missing source instants are exact across immutable revisions', async () => {
      const fixture = await stage();
      const normalized = fixture.rows[0]!.normalized as Json;
      const offer = await createOffer({
        purchaseCost: normalized.purchase_cost,
        currency: normalized.currency,
        sourceVatText: normalized.source_vat_text,
        availabilityText: normalized.availability_text,
        sourceUrl: normalized.source_url,
        sourceObservedAt: '2026-11-07T00:00:00.000Z',
        expiresAt: '2027-01-01T10:00:00.654321+10:00',
      });
      async function exactDates(revisionId: string) {
        const [dates] = await owner.$queryRaw<
          { observed: string | null; expiry: string | null }[]
        >`
          SELECT to_char(source_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed,
                 to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expiry
          FROM supplier_offer_revision WHERE id = ${revisionId}::uuid
        `;
        expect(dates).toBeDefined();
        return dates!;
      }
      const initialDates = await exactDates(String(offer.revisionId));
      expect(initialDates).toEqual({
        observed: '2026-11-07T00:00:00.000000Z',
        expiry: '2027-01-01T00:00:00.654321Z',
      });
      const capture = (
        sourceObservedAt: string | null,
        availability = normalized.availability_text,
      ) =>
        captureFixtureRow(fixture, {
          source_observed_at: sourceObservedAt,
          availability_text: availability,
        });
      for (const [sourceObservedAt, state] of [
        ['2026-11-07T00:00:00.000000Z', 'UNCHANGED'],
        ['2026-11-07T10:00:00.000000+10:00', 'UNCHANGED'],
        [null, 'MISSING'],
      ] as const) {
        const { rowId } = await capture(sourceObservedAt);
        expect(await preview(rowId, String(offer.id))).toMatchObject({
          eligible: false,
          blockedReason: 'NO_CHANGED_FIELDS',
          fields: expect.arrayContaining([
            {
              field: 'sourceObservedAt',
              current: '2026-11-07T00:00:00.000Z',
              proposed: sourceObservedAt,
              state,
            },
          ]),
        });
      }
      // JavaScript accepts and normalizes some invalid calendar spellings;
      // the native comparison must not throw, admit them, or rewrite their
      // stored original evidence. This malformed historical fixture is
      // blocked with the already-existing INVALID_CANDIDATE reason.
      for (const invalidDate of [
        '2026-02-30T00:00:00Z',
        '0001-01-01T00:00:00+10:00',
        '9999-12-31T23:59:59.9999999Z',
      ]) {
        const invalid = await capture(invalidDate);
        const invalidRow = await owner.ingestionRow.findUniqueOrThrow({
          where: { id: invalid.rowId },
        });
        const invalidRun = await owner.ingestionRun.findUniqueOrThrow({
          where: { id: invalidRow.runId },
        });
        expect(await preview(invalid.rowId, String(offer.id))).toMatchObject({
          eligible: false,
          blockedReason: 'INVALID_CANDIDATE',
        });
        const invalidApply = await full.write(
          'POST',
          `${BASE}/rows/${invalid.rowId}/apply`,
          applyInput(offer, invalid.decision),
        );
        expect(invalidApply.status).toBe(409);
        expect(invalidApply.body.code).toBe('INVALID_STATE_TRANSITION');
        expect(
          await owner.ingestionRow.findUniqueOrThrow({
            where: { id: invalid.rowId },
          }),
        ).toEqual(invalidRow);
        expect(
          await owner.ingestionRun.findUniqueOrThrow({
            where: { id: invalidRow.runId },
          }),
        ).toEqual(invalidRun);
        expect(
          await owner.supplierOfferRevision.count({
            where: { offerId: String(offer.id) },
          }),
        ).toBe(1);
        expect(
          await owner.ingestionApplication.count({
            where: { rowId: invalid.rowId },
          }),
        ).toBe(0);
      }
      const micro = await capture('2026-11-07T10:00:00.000001+10:00');
      expect(await preview(micro.rowId, String(offer.id))).toMatchObject({
        eligible: true,
        blockedReason: null,
        fields: expect.arrayContaining([
          {
            field: 'sourceObservedAt',
            current: '2026-11-07T00:00:00.000Z',
            proposed: '2026-11-07T10:00:00.000001+10:00',
            state: 'CHANGED',
          },
        ]),
      });
      const updated = await full.write(
        'POST',
        `${BASE}/rows/${micro.rowId}/apply`,
        applyInput(offer, micro.decision),
      );
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      const revised = data(updated);
      const nativeMicroDates = {
        observed: '2026-11-07T00:00:00.000001Z',
        expiry: '2027-01-01T00:00:00.654321Z',
      };
      expect(await exactDates(String(revised.revisionId))).toEqual(
        nativeMicroDates,
      );
      expect(await exactDates(String(offer.revisionId))).toEqual(initialDates);
      const equal = await capture('2026-11-07T00:00:00.000001Z');
      expect(await preview(equal.rowId, String(offer.id))).toMatchObject({
        eligible: false,
        blockedReason: 'NO_CHANGED_FIELDS',
        fields: expect.arrayContaining([
          {
            field: 'sourceObservedAt',
            current: '2026-11-07T00:00:00.000001Z',
            proposed: '2026-11-07T00:00:00.000001Z',
            state: 'UNCHANGED',
          },
        ]),
      });
      const equalDenied = await full.write(
        'POST',
        `${BASE}/rows/${equal.rowId}/apply`,
        applyInput(
          {
            id: offer.id,
            version: revised.version,
            revisionId: revised.revisionId,
          },
          equal.decision,
        ),
      );
      expect(equalDenied.status).toBe(409);
      expect(equalDenied.body.code).toBe('INVALID_STATE_TRANSITION');
      // Change a different fact with no observed time; both precise existing
      // timestamps must be carried forward, not rounded or erased.
      const missing = await capture(null, 'TEST real availability change');
      expect(await preview(missing.rowId, String(offer.id))).toMatchObject({
        eligible: true,
        blockedReason: null,
        fields: expect.arrayContaining([
          {
            field: 'sourceObservedAt',
            current: '2026-11-07T00:00:00.000001Z',
            proposed: null,
            state: 'MISSING',
          },
          expect.objectContaining({
            field: 'availabilityText',
            state: 'CHANGED',
          }),
        ]),
      });
      const next = await full.write(
        'POST',
        `${BASE}/rows/${missing.rowId}/apply`,
        applyInput(
          {
            id: offer.id,
            version: revised.version,
            revisionId: revised.revisionId,
          },
          missing.decision,
        ),
      );
      expect(next.status, JSON.stringify(next.body)).toBe(200);
      expect(await exactDates(String(data(next).revisionId))).toEqual(
        nativeMicroDates,
      );
      expect(await exactDates(String(revised.revisionId))).toEqual(
        nativeMicroDates,
      );
      expect(await exactDates(String(offer.revisionId))).toEqual(initialDates);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(3);
      expect(
        await owner.ingestionApplication.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(2);
      expect(
        await owner.ingestionApplication.count({
          where: { rowId: equal.rowId },
        }),
      ).toBe(0);
    });

    it('REV-03: rejected and error rows cannot APPLY or create revisions', async () => {
      const { rows } = await stage('mixed-v1');
      const offer = await createOffer();
      const rejected = await decide(rows[0]!.id, 'REJECT');
      const rejectResult = await full.write(
        'POST',
        `${BASE}/rows/${rows[0]!.id}/apply`,
        applyInput(offer, rejected),
      );
      expect(rejectResult.status).toBe(409);
      const invalidAccept = await full.write(
        'POST',
        `${BASE}/rows/${rows[1]!.id}/decision`,
        {
          expectedVersion: 1,
          decision: 'ACCEPT',
          reason: 'TEST error must not be accepted',
        },
      );
      expect(invalidAccept.status).toBe(409);
      const errorResult = await full.write(
        'POST',
        `${BASE}/rows/${rows[1]!.id}/apply`,
        applyInput(offer, { id: randomUUID() }, 1),
      );
      expect(errorResult.status).toBe(409);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(1);
    });

    it('REV-04: concurrent identical APPLY, retry and key misuse create exactly one application', async () => {
      const { rows } = await stage();
      const offer = await createOffer();
      const row = rows[0]!;
      const decision = await decide(row.id);
      const input = applyInput(offer, decision);
      const key = randomUUID();
      const csrf = await full.csrf();
      const responses = await Promise.all([
        full.request('POST', `${BASE}/rows/${row.id}/apply`, input, key, csrf),
        full.request('POST', `${BASE}/rows/${row.id}/apply`, input, key, csrf),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(responses[0]!.body).toEqual(responses[1]!.body);
      const retry = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        input,
        key,
      );
      expect(retry.body).toEqual(responses[0]!.body);
      const reused = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        { ...input, expectedOfferVersion: 2 },
        key,
      );
      expect(reused.status).toBe(409);
      expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(
        await owner.ingestionApplication.count({ where: { rowId: row.id } }),
      ).toBe(1);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(2);
    });

    it('REV-05: two independently accepted rows cannot race over one expected offer revision', async () => {
      const [first, second] = await Promise.all([stage(), stage()]);
      const offer = await createOffer();
      const rowA = first.rows[0]!;
      const rowB = second.rows[0]!;
      const decisionA = await decide(rowA.id);
      const decisionB = await decide(rowB.id);
      const csrf = await full.csrf();
      const responses = await Promise.all([
        full.request(
          'POST',
          `${BASE}/rows/${rowA.id}/apply`,
          applyInput(offer, decisionA),
          randomUUID(),
          csrf,
        ),
        full.request(
          'POST',
          `${BASE}/rows/${rowB.id}/apply`,
          applyInput(offer, decisionB),
          randomUUID(),
          csrf,
        ),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(responses.find((r) => r.status === 409)?.body.code).toBe(
        'VERSION_CONFLICT',
      );
      expect(
        await owner.ingestionApplication.count({
          where: { rowId: { in: [rowA.id, rowB.id] } },
        }),
      ).toBe(1);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(2);
    });

    it('REV-06: changing an offer after preview returns durable VERSION_CONFLICT until explicit refresh', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const decision = await decide(row.id);
      expect((await preview(row.id, String(offer.id))).eligible).toBe(true);
      const changed = await full.write(
        'PATCH',
        `/v1/staff/supplier-offers/${offer.id}`,
        {
          ...offerFields({ purchaseCost: '1100' }),
          expectedVersion: 1,
        },
      );
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      const key = randomUUID();
      const conflict = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        applyInput(offer, decision),
        key,
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('VERSION_CONFLICT');
      const repeat = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        applyInput(offer, decision),
        key,
      );
      expect(repeat.body).toEqual(conflict.body);
      expect(
        await owner.ingestionApplication.count({ where: { rowId: row.id } }),
      ).toBe(0);
      const refreshed = await preview(row.id, String(offer.id));
      expect((refreshed.offer as Json).version).toBe(2);
      const applied = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        applyInput(data(changed), decision),
      );
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(3);
    });

    it('REV-07: cross-supplier, incomplete identity and unrelated decision identifiers are rejected', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const other = await full.write('POST', '/v1/staff/suppliers', {
        legalName: 'TEST other supplier',
      });
      expect(other.status).toBe(201);
      const offer = await createOffer({ supplierId: data(other).id });
      const decision = await decide(row.id);
      expect((await preview(row.id, String(offer.id))).eligible).toBe(false);
      expect(
        (
          await full.write(
            'POST',
            `${BASE}/rows/${row.id}/apply`,
            applyInput(offer, decision),
          )
        ).status,
      ).toBe(409);
      const ownOffer = await createOffer();
      expect(
        (
          await full.write(
            'POST',
            `${BASE}/rows/${row.id}/apply`,
            applyInput(ownOffer, { id: randomUUID() }),
          )
        ).status,
      ).toBe(409);
      const incompleteDecision = await decide(rows[1]!.id);
      expect((await preview(rows[1]!.id, String(ownOffer.id))).eligible).toBe(
        false,
      );
      expect(
        (
          await full.write(
            'POST',
            `${BASE}/rows/${rows[1]!.id}/apply`,
            applyInput(ownOffer, incompleteDecision),
          )
        ).status,
      ).toBe(409);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(ownOffer.id) },
        }),
      ).toBe(1);
    });

    it('REV-08: a lost acknowledgement after real COMMIT replays the original result without a second revision', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const decision = await decide(row.id);
      const input = applyInput(offer, decision);
      const key = randomUUID();
      const original = database.$transaction.bind(database);
      let lost = false;
      const replacement = async (...args: unknown[]) => {
        const result: unknown = await Reflect.apply(original, database, args);
        if (
          !lost &&
          (await owner.ingestionApplication.findUnique({
            where: { rowId: row.id },
          }))
        ) {
          lost = true;
          throw new Error(
            'TEST lost successful application COMMIT acknowledgement',
          );
        }
        return result;
      };
      const spy = vi
        .spyOn(database, '$transaction')
        .mockImplementation(replacement as typeof database.$transaction);
      try {
        const first = await full.write(
          'POST',
          `${BASE}/rows/${row.id}/apply`,
          input,
          key,
        );
        expect(first.status).toBe(500);
        expect(JSON.stringify(first.body)).not.toContain(
          'COMMIT acknowledgement',
        );
      } finally {
        spy.mockRestore();
      }
      expect(lost).toBe(true);
      const replay = await full.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        input,
        key,
      );
      expect(replay.status, JSON.stringify(replay.body)).toBe(200);
      const application = await owner.ingestionApplication.findUniqueOrThrow({
        where: { rowId: row.id },
      });
      expect(data(replay).revisionId).toBe(application.revisionId);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(2);
    });

    it('REV-09: staff freshness uses explicit expiry and existing unknown policy without inventing facts', async () => {
      for (const [expiresAt, expected] of [
        ['2099-01-01T00:00:00.000Z', 'CURRENT'],
        ['2000-01-01T00:00:00.000Z', 'STALE'],
        [null, 'UNKNOWN'],
      ]) {
        const offer = await createOffer({ expiresAt });
        const detail = await full.request(
          'GET',
          `/v1/staff/supplier-offers/${offer.id}`,
        );
        expect(detail.status).toBe(200);
        expect(data(detail).freshness).toBe(expected);
      }
    });

    it.each([
      {
        days: '1',
        proposedCost: null,
        before: 'STALE',
        after: 'STALE',
        retained: true,
        manualCarry: false,
      },
      {
        days: '1',
        proposedCost: null,
        before: 'STALE',
        after: 'STALE',
        retained: true,
        manualCarry: true,
      },
      {
        days: '30',
        proposedCost: '1000',
        before: 'CURRENT',
        after: 'CURRENT',
        retained: true,
        manualCarry: false,
      },
      {
        days: '',
        proposedCost: null,
        before: 'UNKNOWN',
        after: 'UNKNOWN',
        retained: false,
        manualCarry: false,
      },
      {
        days: '1',
        proposedCost: '1200',
        before: 'STALE',
        after: 'CURRENT',
        retained: false,
        manualCarry: false,
      },
    ])(
      'REV-13: legacy APPLY keeps the undated price deadline only for carried money ($days, $proposedCost, $manualCarry)',
      async ({ days, proposedCost, before, after, retained, manualCarry }) => {
        vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', days);
        try {
          const fixture = await stage();
          const item = fixture.rows[0]!.normalized as Record<string, string>;
          // Seed an existing immutable TEST offer, two days old, with a known
          // sub-millisecond instant. Do not edit historical records or clocks.
          const id = randomUUID(),
            revisionId = randomUUID();
          await owner.$transaction(async (tx) => {
            await tx.supplierOffer.create({
              data: {
                id,
                supplierId,
                state: 'ACTIVE',
                currentRevisionId: revisionId,
                createdByStaffUserId: full.userId,
                updatedByStaffUserId: full.userId,
              },
            });
            await tx.$executeRaw`
            INSERT INTO supplier_offer_revision (
              id,offer_id,revision_no,supplier_part_number,source_brand_text,manufacturer_name,
              original_part_number,modification,modification_evidence,purchase_cost,currency,
              availability_text,origin,recorded_by_staff_user_id,recorded_at
            ) VALUES (${revisionId}::uuid,${id}::uuid,1,${item.supplier_part_number},
              ${item.source_brand_text},${item.manufacturer_name},${item.original_part_number},
              ${item.modification},'SPECIFIED',1000,'RUB','TEST old availability','MANUAL',
              ${full.userId}::uuid,date_trunc('second',clock_timestamp()) - interval '48 hours'
                + interval '0.123456 seconds')
          `;
          });
          const status = async () => {
            const result = await full.request(
              'GET',
              `/v1/staff/supplier-offers/${id}`,
            );
            expect(result.status).toBe(200);
            return data(result).freshness;
          };
          expect(await status()).toBe(before);
          let applyBase: { id: string; revisionId: string; version: number } = {
            id,
            revisionId,
            version: 1,
          };
          if (manualCarry) {
            const manual = await full.write(
              'PATCH',
              `/v1/staff/supplier-offers/${id}`,
              {
                expectedVersion: 1,
                brandId: null,
                supplierPartNumber: item.supplier_part_number,
                sourceBrandText: item.source_brand_text,
                manufacturerName: item.manufacturer_name,
                originalPartNumber: item.original_part_number,
                modification: item.modification,
                modificationEvidence: 'SPECIFIED',
                purchaseCost: '1000',
                currency: 'RUB',
                availabilityText: 'TEST manual availability',
                sourceObservedAt: null,
                expiresAt: null,
              },
            );
            expect(manual.status, JSON.stringify(manual.body)).toBe(200);
            expect(await status()).toBe(before);
            applyBase = {
              id,
              revisionId: String(data(manual).revisionId),
              version: 2,
            };
            const intermediate =
              await owner.supplierOfferRevision.findUniqueOrThrow({
                where: { id: applyBase.revisionId },
              });
            expect(intermediate).toMatchObject({
              sourceObservedAt: null,
              expiresAt: null,
              availabilityText: 'TEST manual availability',
            });
          }
          const { rowId, decision } = await captureFixtureRow(fixture, {
            source_observed_at: null,
            purchase_cost: proposedCost,
            currency: proposedCost === null ? null : 'RUB',
            source_vat_text: null,
            source_url: null,
            availability_text: 'TEST new availability',
          });
          const plan = await preview(rowId, id);
          expect(plan.eligible).toBe(true);
          const result = await full.write(
            'POST',
            `${BASE}/rows/${rowId}/apply`,
            applyInput(applyBase, decision),
          );
          expect(result.status, JSON.stringify(result.body)).toBe(200);
          expect(await status()).toBe(after);
          const [proof] = await owner.$queryRaw<
            {
              oldUntouched: boolean;
              expiresAt: string | null;
              deadline: string;
              purchaseCost: string;
              availability: string;
              undated: boolean;
            }[]
          >`
          SELECT old.expires_at IS NULL AND old.availability_text = 'TEST old availability' AS "oldUntouched",
            to_char(cur.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
            to_char((old.recorded_at + make_interval(hours => ${Number(days)}::integer * 24)) AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deadline,
            cur.purchase_cost::text AS "purchaseCost",cur.availability_text AS availability,
            cur.source_observed_at IS NULL AS undated
          FROM supplier_offer_revision old JOIN supplier_offer_revision cur
            ON cur.offer_id=old.offer_id AND cur.revision_no=${manualCarry ? 3 : 2}
          WHERE old.id=${revisionId}::uuid
        `;
          expect(proof).toMatchObject({
            oldUntouched: true,
            expiresAt: retained ? proof!.deadline : null,
            purchaseCost: proposedCost ?? '1000',
            availability: 'TEST new availability',
            undated: true,
          });
          if (retained) expect(proof!.deadline).toMatch(/\.123456Z$/);
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    // R1-007 accepts 64-character canonical decimals. An existing manual
    // price can be outside decimal.js's ordinary display range even when
    // the incoming TEST row contains no money at all.
    it.each(['0.0000001', '1000000000000000000000'])(
      'SRC-06: an availability-only APPLY preserves the exact stored price %s',
      async (cost) => {
        const fixture = await stage();
        const offer = await createOffer({ purchaseCost: cost });
        const { rowId, decision } = await captureFixtureRow(fixture, {
          purchase_cost: null,
          currency: null,
          source_vat_text: null,
          availability_text: 'TEST availability only',
          lead_time_text: null,
          source_observed_at: null,
          source_url: null,
        });
        const head = await preview(rowId, String(offer.id));
        expect(head).toMatchObject({
          eligible: true,
          fields: expect.arrayContaining([
            {
              field: 'purchaseCost',
              current: cost,
              proposed: null,
              state: 'MISSING',
            },
          ]),
        });
        const command = applyInput(offer, decision);
        const key = randomUUID();
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await full.write(
            'POST',
            `${BASE}/rows/${rowId}/apply`,
            command,
            key,
          );
          expect(result.status, JSON.stringify(result.body)).toBe(200);
        }
        const history = await owner.$queryRaw<
          { cost: string; currency: string; availability: string }[]
        >`
          SELECT trim_scale(purchase_cost)::text AS cost, currency, availability_text AS availability
          FROM supplier_offer_revision WHERE offer_id=${String(offer.id)}::uuid ORDER BY revision_no
        `;
        expect(history).toEqual([
          { cost, currency: 'RUB', availability: 'TEST previous availability' },
          { cost, currency: 'RUB', availability: 'TEST availability only' },
        ]);
        expect(
          await owner.ingestionApplication.count({ where: { rowId } }),
        ).toBe(1);
      },
    );

    it('SRC-06: comparing unchanged large canonical cost must not create a duplicate revision', async () => {
      // A 22-digit integer is allowed by BOTH the source and offer profiles.
      const cost = '1000000000000000000000';
      const fixture = await stage();
      const offer = await createOffer({ purchaseCost: cost });
      const { rowId, decision } = await captureFixtureRow(fixture, {
        purchase_cost: cost,
        currency: 'RUB',
        source_vat_text: null,
        availability_text: null,
        lead_time_text: null,
        source_observed_at: null,
        source_url: null,
      });
      const head = await preview(rowId, String(offer.id));
      expect(head).toMatchObject({
        eligible: false,
        blockedReason: 'NO_CHANGED_FIELDS',
        fields: expect.arrayContaining([
          {
            field: 'purchaseCost',
            current: cost,
            proposed: cost,
            state: 'UNCHANGED',
          },
        ]),
      });
      const result = await full.write(
        'POST',
        `${BASE}/rows/${rowId}/apply`,
        applyInput(offer, decision),
      );
      expect(result.status).toBe(409);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(1);
      expect(await owner.ingestionApplication.count({ where: { rowId } })).toBe(
        0,
      );
    });

    it('REV-10: revoking offer write permission denies replay of an already committed application', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const decision = await decide(row.id);
      const operator = await actor(permissions, 'revoked');
      const input = applyInput(offer, decision);
      const key = randomUUID();
      const applied = await operator.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        input,
        key,
      );
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      const role = await owner.userRole.findFirstOrThrow({
        where: { staffUserId: operator.userId },
      });
      const permission = await owner.permission.findUniqueOrThrow({
        where: { code: 'suppliers.offers.write' },
      });
      await owner.rolePermission.deleteMany({
        where: { roleId: role.roleId, permissionId: permission.id },
      });
      const replay = await operator.write(
        'POST',
        `${BASE}/rows/${row.id}/apply`,
        input,
        key,
      );
      expect(replay.status).toBe(403);
      expect(
        await owner.ingestionApplication.count({ where: { rowId: row.id } }),
      ).toBe(1);
      expect(
        await owner.supplierOfferRevision.count({
          where: { offerId: String(offer.id) },
        }),
      ).toBe(2);
    });

    it('REV-12: a concurrent update during preview cannot mix old values with new version tokens', async () => {
      const { rows } = await stage();
      const row = rows[0]!;
      const offer = await createOffer();
      const decision = await decide(row.id);
      const concurrent = await actor(permissions, 'preview-race');
      const suppliers = app.get(SuppliersService);
      const original = suppliers.getSupplierOfferInTransaction.bind(suppliers);
      const hook = vi
        .spyOn(suppliers, 'getSupplierOfferInTransaction')
        .mockImplementationOnce(async (...args) => {
          const changed = await concurrent.write(
            'PATCH',
            '/v1/staff/supplier-offers/' + offer.id,
            {
              ...offerFields({ purchaseCost: '1100' }),
              expectedVersion: 1,
            },
          );
          expect(changed.status, JSON.stringify(changed.body)).toBe(200);
          return original(...args);
        });
      let comparison: Json;
      try {
        comparison = await preview(row.id, String(offer.id));
      } finally {
        hook.mockRestore();
      }
      const savedOffer = comparison!.offer as Json;
      const revision = savedOffer.currentRevision as Json;
      expect(savedOffer.version).toBe(1);
      expect(revision.id).toBe(offer.revisionId);
      expect(revision.purchaseCost).toBe('1000');
      const fields = comparison!.fields as Json[];
      expect(
        fields.find((field) => field.field === 'purchaseCost')?.current,
      ).toBe('1000');
      const result = await full.write(
        'POST',
        BASE + '/rows/' + row.id + '/apply',
        applyInput(offer, decision),
      );
      expect(result.status).toBe(409);
      expect(result.body.code).toBe('VERSION_CONFLICT');
      expect(
        await owner.ingestionApplication.count({ where: { rowId: row.id } }),
      ).toBe(0);
    });

    it('REV-11: one browser-started TEST run reaches individual ACCEPT, APPLY and sibling REJECT', async () => {
      const offer = await createOffer();
      const offerId = String(offer.id);
      const baseRevisionId = String(offer.revisionId);
      const originalRevision =
        await owner.supplierOfferRevision.findUniqueOrThrow({
          where: { id: baseRevisionId },
        });
      const catalog = async () => {
        const response = await new Agent().request(
          'GET',
          '/v1/public/catalog/products',
        );
        expect(response.status).toBe(200);
        expect(Array.isArray(response.body.data)).toBe(true);
        const total = (response.body.meta as Json).total;
        expect(total).toBeTypeOf('number');
        const heads = await owner.catalogProduct.findMany({
          orderBy: { id: 'asc' },
          select: {
            id: true,
            version: true,
            publicationState: true,
            publishedRevisionId: true,
          },
        });
        return { data: response.body.data, total, heads };
      };
      const catalogBefore = await catalog();
      const trace = {
        sourceId: '',
        runId: '',
        rowId: '',
        siblingId: '',
        sourceHash: '',
        decisionId: '',
        revisionId: '',
      };
      const offerCount = await owner.supplierOffer.count();
      const offerRevisionCount = await owner.supplierOfferRevision.count();
      const { reviewUiAcceptance } =
        await import('../../../scripts/r1-009a-ui-acceptance.mjs');
      await reviewUiAcceptance({
        api,
        cookies: [...full.cookies],
        offerId,
        sourceJourney: {
          supplierId,
          saved: async (
            sourceId: string,
            version: number,
            state: 'ENABLED' | 'DISABLED',
            maxRows: number,
          ) => {
            const source = await owner.ingestionSource.findUniqueOrThrow({
              where: { id: sourceId },
            });
            expect(source).toMatchObject({
              supplierId,
              actorId: full.userId,
              fixtureKey: 'offers-v1',
              adapterVersion: 'fixture-json/1',
              version,
              state,
              maxRows,
              maxAttempts: 1,
              timeoutMs: 3000,
            });
            const revisions = await owner.ingestionSourceRevision.findMany({
              where: { sourceId },
              orderBy: { version: 'asc' },
            });
            expect(revisions.map((revision) => revision.version)).toEqual(
              Array.from({ length: version }, (_, index) => index + 1),
            );
            expect(revisions.at(-1)?.snapshot).toMatchObject({
              state,
              maxRows,
              version,
            });
            expect(
              await owner.ingestionRun.count({ where: { sourceId } }),
            ).toBe(0);
          },
          finish: async (sourceId: string, requestedRunId: string) => {
            const queued = await owner.ingestionRun.findUniqueOrThrow({
              where: { id: requestedRunId },
            });
            expect(queued).toMatchObject({
              sourceId,
              sourceVersion: 4,
              actorId: full.userId,
              state: 'QUEUED',
            });
            expect(queued.sourceSnapshot).toMatchObject({
              version: 4,
              state: 'ENABLED',
              maxRows: 42,
              maxAttempts: 1,
              timeoutMs: 3000,
            });
            expect(
              await owner.ingestionRun.count({ where: { sourceId } }),
            ).toBe(1);
            let completed = queued;
            for (let index = 0; index < 40; index++) {
              await worker.tick();
              completed = await owner.ingestionRun.findUniqueOrThrow({
                where: { id: requestedRunId },
              });
              if (['COMPLETE', 'PARTIAL', 'FAILED'].includes(completed.state))
                break;
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            expect(completed).toMatchObject({
              state: 'COMPLETE',
              processed: 2,
              candidateCount: 2,
              errorCount: 0,
            });
            expect(completed.rawSnapshot?.length).toBeGreaterThan(0);
            expect(completed.sourceHash).toMatch(/^[a-f0-9]{64}$/);
            expect(
              (
                await owner.ingestionOutbox.findUniqueOrThrow({
                  where: { runId: requestedRunId },
                })
              ).dispatches,
            ).toBeGreaterThan(0);
            const staged = await owner.ingestionRow.findMany({
              where: { runId: requestedRunId },
              orderBy: { rowNumber: 'asc' },
            });
            expect(staged).toHaveLength(2);
            expect(staged.map((row) => row.reviewState)).toEqual([
              'PENDING',
              'PENDING',
            ]);
            expect(staged.map((row) => row.sourceHash)).toEqual([
              completed.sourceHash,
              completed.sourceHash,
            ]);
            expect(await owner.supplierOffer.count()).toBe(offerCount);
            expect(await owner.supplierOfferRevision.count()).toBe(
              offerRevisionCount,
            );
            expect(await catalog()).toEqual(catalogBefore);
            trace.sourceId = sourceId;
            trace.runId = requestedRunId;
            trace.rowId = staged[0]!.id;
            trace.siblingId = staged[1]!.id;
            trace.sourceHash = staged[0]!.sourceHash;
            return staged.map((row) => row.id);
          },
          accepted: async (rowId) => {
            expect(rowId).toBe(trace.rowId);
            const decision = await owner.ingestionDecision.findUniqueOrThrow({
              where: { rowId },
            });
            expect(decision).toMatchObject({
              decision: 'ACCEPT',
              actorId: full.userId,
            });
            trace.decisionId = decision.id;
            expect(
              await owner.ingestionApplication.count({
                where: { runId: trace.runId },
              }),
            ).toBe(0);
            expect(
              await owner.supplierOfferRevision.count({ where: { offerId } }),
            ).toBe(1);
            expect(await catalog()).toEqual(catalogBefore);
          },
          applied: async (rowId, siblingId) => {
            expect([rowId, siblingId]).toEqual([trace.rowId, trace.siblingId]);
            const receipt = await owner.ingestionApplication.findUniqueOrThrow({
              where: { rowId },
            });
            expect(receipt).toMatchObject({
              sourceId: trace.sourceId,
              runId: trace.runId,
              rowId,
              sourceHash: trace.sourceHash,
              decisionId: trace.decisionId,
              actorId: full.userId,
              offerId,
              baseRevisionId,
              operation: 'UPDATE',
            });
            const result = await owner.supplierOffer.findUniqueOrThrow({
              where: { id: offerId },
              include: { currentRevision: true },
            });
            expect(result.version).toBe(2);
            expect(result.currentRevisionId).toBe(receipt.revisionId);
            expect(result.currentRevision.purchaseCost?.toString()).toBe(
              '1250',
            );
            expect(result.currentRevision.currency).toBe('RUB');
            trace.revisionId = receipt.revisionId;
            const sibling = await owner.ingestionRow.findUniqueOrThrow({
              where: { id: siblingId },
              include: { decisions: true, application: true },
            });
            expect(sibling).toMatchObject({
              runId: trace.runId,
              reviewState: 'PENDING',
              decisions: [],
              application: null,
            });
            expect(await catalog()).toEqual(catalogBefore);
          },
        },
      });
      const rejected = await owner.ingestionRow.findUniqueOrThrow({
        where: { id: trace.siblingId },
        include: { decisions: true, application: true },
      });
      expect(rejected).toMatchObject({
        runId: trace.runId,
        reviewState: 'REJECTED',
        decisions: [
          { rowId: trace.siblingId, decision: 'REJECT', actorId: full.userId },
        ],
        application: null,
      });
      expect(
        await owner.ingestionApplication.count({
          where: { runId: trace.runId },
        }),
      ).toBe(1);
      expect(await owner.supplierOffer.count()).toBe(offerCount);
      expect(await owner.supplierOfferRevision.count()).toBe(
        offerRevisionCount + 1,
      );
      expect(
        await owner.supplierOfferRevision.findUniqueOrThrow({
          where: { id: baseRevisionId },
        }),
      ).toEqual(originalRevision);
      expect(
        await owner.supplierOffer.findUniqueOrThrow({ where: { id: offerId } }),
      ).toMatchObject({
        version: 2,
        currentRevisionId: trace.revisionId,
      });
      expect(await catalog()).toEqual(catalogBefore);
      console.log(
        'PASS M3-E2E-04: same browser-started TEST run → individual ACCEPT → explicit APPLY → separate sibling REJECT; one offer revision, unchanged public catalog',
      );
    }, 120000);
  },
);
