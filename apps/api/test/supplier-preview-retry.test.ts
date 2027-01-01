import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../src/generated/prisma/client.js';
import { StaffError } from '../src/identity/errors.js';
import { retrySupplierPreview } from '../src/supplier-ingestion/supplier-preview-retry.js';

function failure(
  code = 'P2010',
  originalCode = '40001',
  kind = 'TransactionWriteConflict',
) {
  return new Prisma.PrismaClientKnownRequestError('TEST raw query failure', {
    code,
    clientVersion: '7.10.1',
    meta: { driverAdapterError: { cause: { kind, originalCode } } },
  });
}

describe('supplier preview read serialization retry', () => {
  it('restarts two aborted snapshots before returning the third actual read', async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(failure())
      .mockRejectedValueOnce(failure())
      .mockResolvedValueOnce('result');
    await expect(retrySupplierPreview(read)).resolves.toBe('result');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('propagates the third failure unchanged and never attempts a fourth', async () => {
    const last = failure();
    const read = vi
      .fn()
      .mockRejectedValueOnce(failure())
      .mockRejectedValueOnce(failure())
      .mockRejectedValueOnce(last);
    await expect(retrySupplierPreview(read)).rejects.toBe(last);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it.each([
    failure('P2010', '40P01'), // deadlock, not serialization
    failure('P2010', '23505'),
    failure('P2034'),
    failure('P2010', '40001', 'Other'),
    new Error('TEST generic P2010/40001'),
    {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
        },
      },
    },
    new StaffError('AUTH_REQUIRED'),
  ])('does not retry unrelated errors (%s)', async (error) => {
    const read = vi.fn().mockRejectedValue(error);
    await expect(retrySupplierPreview(read)).rejects.toBe(error);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('propagates a current authorization denial after a fresh attempt', async () => {
    const denied = new StaffError('AUTH_REQUIRED');
    const read = vi
      .fn()
      .mockRejectedValueOnce(failure())
      .mockRejectedValueOnce(denied);
    await expect(retrySupplierPreview(read)).rejects.toBe(denied);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
