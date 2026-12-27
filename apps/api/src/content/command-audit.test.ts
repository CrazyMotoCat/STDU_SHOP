import { describe, expect, it, vi } from 'vitest';
import type { PrismaDatabase } from '../database/database.module.js';
import type { AuditService } from '../audit/audit.service.js';
import type { StaffRequest } from '../identity/request.js';
import { StaffError } from '../identity/errors.js';
import { ContentWrites } from './write.service.js';
const request = {
  requestId: '21111111-2222-4333-8444-555555555555',
  originalUrl: '/v1/staff/content/pages',
  body: {},
  staff: { id: '31111111-2222-4333-8444-555555555555' },
} as StaffRequest;
describe('authenticated content command denial audit', () => {
  it('logs only a finite code and both NULL entity columns before any target is verified', async () => {
    const writeDenied = vi.fn(async () => {});
    const service = new ContentWrites(
      {} as PrismaDatabase,
      { writeDenied } as unknown as AuditService,
    );
    await expect(
      service.command('createContentPage', request),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(writeDenied).toHaveBeenCalledWith({
      action: 'content.page.created',
      actorKind: 'STAFF',
      actorUserId: request.staff!.id,
      entityId: null,
      entityType: null,
      outcome: 'DENIED',
      reasonCode: 'VALIDATION_ERROR',
      requestId: request.requestId,
    });
  });
  it('never attempts a content event for a pre-command missing actor', async () => {
    const writeDenied = vi.fn(async () => {});
    const service = new ContentWrites(
      {} as PrismaDatabase,
      { writeDenied } as unknown as AuditService,
    );
    await expect(
      service.command('createContentPage', {
        ...request,
        staff: undefined,
      } as StaffRequest),
    ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(writeDenied).not.toHaveBeenCalled();
  });
  it('surfaces a separate denial-audit infrastructure failure without echoing input', async () => {
    const writeDenied = vi.fn(async () => {
      throw new StaffError('AUDIT_UNAVAILABLE');
    });
    const service = new ContentWrites(
      {} as PrismaDatabase,
      { writeDenied } as unknown as AuditService,
    );
    await expect(
      service.command('createContentPage', request),
    ).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});
