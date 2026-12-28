import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { PrismaDatabase } from '../src/database/database.module.js';
import type { StaffRequest } from '../src/identity/request.js';
import { SuppliersService } from '../src/suppliers/suppliers.service.js';
import { ModificationEvidence } from '../src/suppliers/suppliers.dto.js';

const offerId = 'c1800000-0000-4000-8000-000000000001';
const supplierId = 'c1800000-0000-4000-8000-000000000002';
const priorRevisionId = 'c1800000-0000-4000-8000-000000000003';
const actorId = 'c1800000-0000-4000-8000-000000000004';
const request = {
  requestId: 'c1800000-0000-4000-8000-000000000005',
  staff: { id: actorId },
} as StaffRequest;
const input = {
  expectedVersion: 1,
  brandId: null,
  manufacturerName: 'Northwind',
  originalPartNumber: 'SKU',
  modification: null,
  modificationEvidence: ModificationEvidence.CONFIRMED_NONE,
  purchaseCost: '99999999999999999999999.123456789',
  currency: 'RUB',
};

function fixture(nativeChangedFields: string[] | null) {
  const query = vi.fn(async (parts: TemplateStringsArray) =>
    parts.join('?').includes('IS DISTINCT FROM')
      ? nativeChangedFields === null
        ? []
        : [{ changedFieldNames: nativeChangedFields }]
      : [],
  );
  const createAudit = vi.fn(async (args: unknown) => args);
  const createRevision = vi.fn(
    async (parts: TemplateStringsArray, ...values: unknown[]) => {
      expect(parts.join('?')).toContain('INSERT INTO supplier_offer_revision');
      expect(values).toHaveLength(21);
      return 1;
    },
  );
  const updateRoot = vi.fn(async (args: unknown) => args);
  const tx = {
    $queryRaw: query,
    $executeRaw: createRevision,
    supplier: {
      findUnique: vi.fn(async () => ({ id: supplierId, state: 'ACTIVE' })),
    },
    supplierOffer: {
      create: vi.fn(async (args: unknown) => args),
      findUnique: vi
        .fn()
        .mockResolvedValueOnce({ supplierId })
        .mockResolvedValueOnce({
          version: 1,
          state: 'ACTIVE',
          supplierId,
          currentRevisionId: priorRevisionId,
          supplier: { state: 'ACTIVE' },
          currentRevision: { id: priorRevisionId },
        }),
      update: updateRoot,
    },
    supplierOfferRevision: {
      count: vi.fn(async () => 1),
    },
    auditEvent: { create: createAudit },
  } as unknown as Prisma.TransactionClient;
  return { tx, query, createAudit, createRevision, updateRoot };
}

// Native SQL result is deliberately mocked here; real PostgreSQL comparison is
// covered by the dedicated R1-007B runtime test. This test reproduces the old
// service bug and checks the audit/receipt wiring and fail-closed behavior.
describe('B06 supplier offer changed-field audit wiring', () => {
  it.each([{ expected: ['purchaseCost'] }, { expected: [] as string[] }])(
    'stores only the native changed names $expected',
    async ({ expected }) => {
      const { tx, query, createAudit, createRevision } = fixture(expected);
      const service = new SuppliersService({} as PrismaDatabase);
      const result = await service.reviseSupplierOfferInTransaction(
        tx,
        request,
        offerId,
        input,
      );
      expect(result.status).toBe(200);
      const created = result.data.data as {
        id: string;
        version: number;
        revisionId: string;
      };
      expect(created).toEqual({
        id: offerId,
        version: 2,
        revisionId: expect.any(String),
      });
      expect(createAudit).toHaveBeenCalledExactlyOnceWith({
        data: expect.objectContaining({
          action: 'supplier_offer.revised',
          entityType: 'SupplierOffer',
          entityId: offerId,
          actorUserId: actorId,
          outcome: 'SUCCESS',
          changes: {
            supplierId,
            offerId,
            revisionId: created.revisionId,
            actorId,
            version: 2,
            changedFieldNames: expected,
          },
        }),
      });
      expect(createRevision).toHaveBeenCalledOnce();
      expect(query).toHaveBeenCalledWith(
        expect.arrayContaining([expect.stringContaining('IS DISTINCT FROM')]),
        priorRevisionId,
        created.revisionId,
        offerId,
      );
    },
  );
  it('fails closed without success audit if the exact prior/new revision pair is missing', async () => {
    const { tx, createAudit, updateRoot } = fixture(null);
    const service = new SuppliersService({} as PrismaDatabase);
    await expect(
      service.reviseSupplierOfferInTransaction(tx, request, offerId, input),
    ).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(createAudit).not.toHaveBeenCalled();
    expect(updateRoot).not.toHaveBeenCalled();
  });
});

describe('shared immutable offer timestamp write binding', () => {
  it.each([
    {
      source: '2026-12-28T01:00:00.123456+10:00',
      expires: '2026-12-29T15:00:00.654321Z',
      boundSource: '2026-12-28T01:00:00.123456+10:00',
      boundExpires: '2026-12-29T15:00:00.654321Z',
    },
    {
      source: '2026-12-27',
      expires: null,
      boundSource: new Date('2026-12-27').toISOString(),
      boundExpires: null,
    },
    {
      source: '2026-12-28T01:00:00.123456+20:00',
      expires: null,
      boundSource: new Date('2026-12-28T01:00:00.123456+20:00').toISOString(),
      boundExpires: null,
    },
    {
      source: null,
      expires: '2026-12-28T01:00:00.123457+1000',
      boundSource: null,
      boundExpires: '2026-12-28T01:00:00.123457+10:00',
    },
  ])(
    'binds exact explicit values, legacy instants and nulls: $source/$expires',
    async ({ source, expires, boundSource, boundExpires }) => {
      const { tx, createRevision } = fixture(['sourceObservedAt']);
      const service = new SuppliersService({} as PrismaDatabase);
      await service.reviseSupplierOfferInTransaction(tx, request, offerId, {
        ...input,
        sourceObservedAt: source,
        expiresAt: expires,
      });
      const values = createRevision.mock.calls[0]!.slice(1);
      expect(values[16]).toBe(boundSource);
      expect(values[17]).toBe(boundExpires);
      expect(values[11]).toBe(input.purchaseCost);
    },
  );
  it.each([
    '0001-01-01T00:00:00.000001+00:01',
    '9999-12-31T23:59:59.999999-00:01',
    '9999-12-31T23:59:59.9999995Z',
    '9999-12-31T22:59:59.9999999-01:00',
  ])(
    'fails closed outside the representable native UTC year range: %s',
    async (value) => {
      const { tx, createRevision, createAudit } = fixture([]);
      const service = new SuppliersService({} as PrismaDatabase);
      await expect(
        service.reviseSupplierOfferInTransaction(tx, request, offerId, {
          ...input,
          sourceObservedAt: value,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(createRevision).not.toHaveBeenCalled();
      expect(createAudit).not.toHaveBeenCalled();
    },
  );
  it.each(['0001-01-01T00:00:00.000001Z', '9999-12-31T23:59:59.999999Z'])(
    'retains the representable native boundary %s',
    async (value) => {
      const { tx, createRevision } = fixture(['sourceObservedAt']);
      await new SuppliersService(
        {} as PrismaDatabase,
      ).reviseSupplierOfferInTransaction(tx, request, offerId, {
        ...input,
        sourceObservedAt: value,
        expiresAt: null,
      });
      expect(createRevision.mock.calls[0]!.slice(1)[16]).toBe(value);
    },
  );
  it('uses the same exact timestamp binding on creation', async () => {
    const { tx, createRevision } = fixture([]);
    const service = new SuppliersService({} as PrismaDatabase);
    const createInput = {
      supplierId,
      brandId: null,
      manufacturerName: 'Northwind',
      originalPartNumber: 'SKU',
      modification: null,
      modificationEvidence: ModificationEvidence.CONFIRMED_NONE,
      sourceObservedAt: '2026-12-27T15:00:00.123456Z',
      expiresAt: null,
    };
    const result = await service.createSupplierOfferInTransaction(
      tx,
      request,
      actorId,
      createInput,
    );
    expect(result.status).toBe(201);
    const values = createRevision.mock.calls[0]!.slice(1);
    expect(values[16]).toBe(createInput.sourceObservedAt);
    expect(values[17]).toBeNull();
  });
});
