import { describe, expect, it, vi } from 'vitest';
import { commandAttempt } from './model';

describe('manual apply command retry identity', () => {
  const path = '/v1/staff/ingestion/rows/TEST/apply';
  const body = { offerId: 'TEST-offer', expectedOfferVersion: 3 };

  it('preserves the command key after an ambiguous network failure', () => {
    const create = vi
      .fn()
      .mockReturnValueOnce('first-key')
      .mockReturnValueOnce('new-key');
    const original = commandAttempt(null, path, body, create);
    const retry = commandAttempt(original, path, { ...body }, create);
    expect(retry.key).toBe(original.key);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('uses a new command after explicit review of a changed version or target', () => {
    const create = vi
      .fn()
      .mockReturnValueOnce('first-key')
      .mockReturnValueOnce('version-key')
      .mockReturnValueOnce('target-key');
    const original = commandAttempt(null, path, body, create);
    const refreshed = commandAttempt(
      original,
      path,
      { ...body, expectedOfferVersion: 4 },
      create,
    );
    expect(refreshed.key).toBe('version-key');
    const target = commandAttempt(
      refreshed,
      path,
      { ...body, offerId: 'another-offer' },
      create,
    );
    expect(target.key).toBe('target-key');
  });
});

import {
  createSourceCommand,
  editSourceLimits,
  toggleSourceCommand,
  supplierOptionLabel,
  sourceReceipt,
  type Source,
} from './model';

describe('manual TEST source controls', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const base = {
    supplierId: id,
    fixtureKey: 'offers-v1',
    maxRows: '50',
    maxAttempts: '1',
    timeoutMs: '3000',
  };
  const form = (overrides: Partial<typeof base> = {}) => {
    const data = new FormData();
    for (const [k, v] of Object.entries({ ...base, ...overrides }))
      data.set(k, v);
    return data;
  };
  const source: Source = {
    id,
    supplierId: id,
    fixtureKey: 'offers-v1',
    adapterVersion: 'fixture-json/1',
    maxRows: 50,
    maxAttempts: 1,
    timeoutMs: 3000,
    state: 'DISABLED',
    version: 3,
  };

  it.each(['offers-v1', 'mixed-v1'])(
    'registers only an explicit %s fixture, never a run',
    (fixtureKey) => {
      expect(createSourceCommand(form({ fixtureKey }))).toEqual({
        method: 'POST',
        path: '/v1/staff/ingestion/sources',
        body: {
          supplierId: id,
          fixtureKey,
          adapterVersion: 'fixture-json/1',
          maxRows: 50,
          maxAttempts: 1,
          timeoutMs: 3000,
        },
      });
    },
  );
  it.each([
    { fixtureKey: 'other' },
    { supplierId: '' },
    { maxRows: '0' },
    { maxRows: '101' },
    { maxRows: '1.1' },
    { maxAttempts: '6' },
    { timeoutMs: '99' },
    { timeoutMs: '10001' },
  ])('declines incomplete or out-of-range settings %o', (input) => {
    expect(createSourceCommand(form(input))).toBeNull();
  });
  it('confirms creation only from a complete, matching source receipt', () => {
    const command = createSourceCommand(form())!;
    const created = { ...source, version: 1, state: 'ENABLED' as const };
    expect(sourceReceipt({ data: created }, command, null)).toEqual(created);
    expect(sourceReceipt({ data: { id } }, command, null)).toBeNull();
    expect(
      sourceReceipt({ data: { ...created, version: 2 } }, command, null),
    ).toBeNull();
    expect(sourceReceipt(null, command, null)).toBeNull();
  });

  it('confirms settings only from the saved version and unchanged source identity', () => {
    const command = editSourceLimits(source, form({ maxRows: '57' }))!;
    const updated = { ...source, maxRows: 57, version: 4 };
    expect(sourceReceipt({ data: updated }, command, source)).toEqual(updated);
    expect(
      sourceReceipt({ data: { ...updated, maxRows: 50 } }, command, source),
    ).toBeNull();
    expect(
      sourceReceipt({ data: { ...updated, version: 3 } }, command, source),
    ).toBeNull();
  });

  it('updates limits only on the captured version without enabling or changing identity', () => {
    expect(editSourceLimits(source, form())).toBeNull();
    expect(editSourceLimits(source, form({ maxRows: '57' }))).toEqual({
      method: 'PATCH',
      path: '/v1/staff/ingestion/sources/' + id,
      body: {
        expectedVersion: 3,
        state: 'DISABLED',
        maxRows: 57,
        maxAttempts: 1,
        timeoutMs: 3000,
      },
    });
  });
  it('toggling state sends no run, replacement identity or limit changes', () => {
    expect(toggleSourceCommand(source)).toEqual({
      method: 'PATCH',
      path: '/v1/staff/ingestion/sources/' + id,
      body: { expectedVersion: 3, state: 'ENABLED' },
    });
    expect(
      toggleSourceCommand({ ...source, state: 'ENABLED', version: 4 }).body,
    ).toEqual({ expectedVersion: 4, state: 'DISABLED' });
  });
});

describe('supplier display labels', () => {
  const a = {
    id: '00000000-0000-4000-8000-000001000033',
    legalName: 'Учебный поставщик',
  };
  const b = {
    id: '00000000-0000-4000-8000-000002000033',
    legalName: 'Учебный поставщик',
  };
  it('uses the name alone for a unique label', () => {
    expect(supplierOptionLabel(a, [a])).toBe(a.legalName);
  });
  it('distinguishes identical labels with the shortest useful suffix', () => {
    expect(supplierOptionLabel(a, [a, b])).toBe('Учебный поставщик · …1000033');
    expect(supplierOptionLabel(b, [a, b])).toBe('Учебный поставщик · …2000033');
  });
});
