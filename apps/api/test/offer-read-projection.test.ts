import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import {
  nativeOfferUtcText,
  projectOfferRevisions,
  readOfferContext,
  requireOfferProjection,
} from '../src/suppliers/offer-read-projection.js';

const id = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const context = {
  asOf: '2026-12-28T15:00:00.123456Z',
  freshnessDays: 1,
};
const row = {
  id,
  sourceObservedAt: '2026-12-27T15:00:00.123456Z',
  expiresAt: null,
  recordedAt: '2026-12-27T15:00:00.123000Z',
  freshness: 'STALE',
};

function transaction(result: unknown) {
  const query = vi.fn().mockResolvedValue(result);
  return {
    query,
    tx: { $queryRaw: query } as unknown as Prisma.TransactionClient,
  };
}

describe('native UTC offer read projection', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('retains exact fractional precision and validates finite calendar/UTC shape', () => {
    expect(nativeOfferUtcText('2026-12-27T15:00:00.123000Z')).toBe(
      '2026-12-27T15:00:00.123Z',
    );
    expect(nativeOfferUtcText('2026-12-27T15:00:00.123456Z')).toBe(
      '2026-12-27T15:00:00.123456Z',
    );
    expect(nativeOfferUtcText('0001-01-01T00:00:00.000001Z')).toBe(
      '0001-01-01T00:00:00.000001Z',
    );
    expect(nativeOfferUtcText('9999-12-31T23:59:59.999999Z')).toBe(
      '9999-12-31T23:59:59.999999Z',
    );
    expect(nativeOfferUtcText('2024-02-29T00:00:00.000000Z')).toBe(
      '2024-02-29T00:00:00.000Z',
    );
    for (const invalid of [
      null,
      'INVALID',
      'infinity',
      '0000-01-01T00:00:00.000000Z',
      '10000-01-01T00:00:00.000000Z',
      '2025-02-29T00:00:00.000000Z',
      '2026-04-31T00:00:00.000000Z',
      '2026-01-01T24:00:00.000000Z',
      '2026-12-27T15:00:00.123456+10:00',
      '2026-12-27T15:00:00.123Z',
    ]) {
      expect(() => nativeOfferUtcText(invalid)).toThrow();
    }
  });

  it('captures native as-of and configured policy once, without JS wall time', async () => {
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '1');
    const { tx, query } = transaction([{ asOf: context.asOf }]);
    expect(await readOfferContext(tx)).toEqual(context);
    expect(query).toHaveBeenCalledTimes(1);
    vi.stubEnv('SUPPLIER_OFFER_FRESHNESS_DAYS', '');
    const disabled = transaction([{ asOf: '2026-12-28T15:00:00.123000Z' }]);
    expect(await readOfferContext(disabled.tx)).toEqual({
      asOf: '2026-12-28T15:00:00.123Z',
      freshnessDays: null,
    });
    await expect(readOfferContext(transaction([]).tx)).rejects.toThrow();
  });

  it('projects only the selected revision IDs in one bounded query, preserving nulls', async () => {
    const { tx, query } = transaction([
      row,
      { ...row, id: other, sourceObservedAt: null, freshness: 'UNKNOWN' },
    ]);
    const projections = await projectOfferRevisions(tx, [id, other], context);
    expect(query).toHaveBeenCalledTimes(1);
    expect(requireOfferProjection(projections, id)).toEqual({
      ...row,
      recordedAt: '2026-12-27T15:00:00.123Z',
    });
    expect(
      requireOfferProjection(projections, other).sourceObservedAt,
    ).toBeNull();
    expect(requireOfferProjection(projections, other).expiresAt).toBeNull();
    const none = transaction([]);
    expect((await projectOfferRevisions(none.tx, [], context)).size).toBe(0);
    expect(none.query).not.toHaveBeenCalled();
    const history = transaction([{ ...row, freshness: null }]);
    expect(
      requireOfferProjection(
        await projectOfferRevisions(history.tx, [id], null),
        id,
      ).freshness,
    ).toBeNull();
  });

  it('fails closed on absent, duplicate, unexpected, or invalid projection evidence', async () => {
    for (const invalid of [
      [],
      [row, row],
      [{ ...row, id: other }],
      [{ ...row, recordedAt: 'INVALID' }],
      [{ ...row, expiresAt: 'INVALID' }],
      [{ ...row, freshness: 'WRONG' }],
      [{ ...row, freshness: null }],
    ]) {
      await expect(
        projectOfferRevisions(transaction(invalid).tx, [id], context),
      ).rejects.toThrow();
    }
    const duplicate = transaction([row]);
    await expect(
      projectOfferRevisions(duplicate.tx, [id, id], context),
    ).rejects.toThrow();
    expect(duplicate.query).not.toHaveBeenCalled();
    expect(() => requireOfferProjection(new Map(), id)).toThrow();
  });
});
