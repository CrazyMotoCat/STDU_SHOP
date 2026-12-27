import { StaffError } from '../identity/errors.js';
export const invalid = (): never => {
  throw new StaffError('VALIDATION_ERROR');
};
export const uuid = (v: unknown): string => {
  if (
    typeof v !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  )
    return invalid();
  return v.toLowerCase();
};
export const slug = (v: string) => {
  if (v.length > 160 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)) invalid();
  return v;
};
export const ref = (v: unknown): string => {
  if (
    typeof v !== 'string' ||
    v.length > 240 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)
  )
    return invalid();
  return v;
};
export const integer = (v: unknown, min: number): number => {
  if (
    typeof v !== 'number' ||
    !Number.isSafeInteger(v) ||
    v < min ||
    v > 2147483647
  )
    return invalid();
  return v;
};
export const plain = (v: unknown, max: number): string => {
  if (
    typeof v !== 'string' ||
    v !== v.trim() ||
    /^[\p{White_Space}\uFEFF]|[\p{White_Space}\uFEFF]$/u.test(v) ||
    !/[^\p{White_Space}\uFEFF]/u.test(v) ||
    [...v].length > max ||
    /[\uD800-\uDFFF<>]/u.test(v) ||
    /\p{Cc}/u.test(v) ||
    /(?:https?|ftp|file|javascript|data|mailto|tel):|\/\/|!\[|\]\(/i.test(v)
  )
    return invalid();
  return v;
};
export function exact(
  v: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    v === null ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k))
  )
    return invalid();
  return v as Record<string, unknown>;
}
export function enumOf<T extends string>(v: unknown, choices: readonly T[]): T {
  if (!choices.includes(v as T)) invalid();
  return v as T;
}
export type DraftItem = {
  assetId: string;
  kind: 'PASSPORT' | 'SCHEME' | 'CERTIFICATE';
  displayName: string;
  sortOrder: number;
};
export function draftBody(v: unknown) {
  const b = exact(v, ['expectedVersion', 'baseRevisionId', 'items']);
  if (!Array.isArray(b.items) || b.items.length > 100) invalid();
  const items = (b.items as unknown[]).map((o) => {
    const x = exact(o, ['assetId', 'kind', 'displayName', 'sortOrder']);
    return {
      assetId: uuid(x.assetId),
      kind: enumOf(x.kind, ['PASSPORT', 'SCHEME', 'CERTIFICATE'] as const),
      displayName: plain(x.displayName, 240),
      sortOrder: integer(x.sortOrder, 0),
    };
  });
  if (
    new Set(items.map((x) => x.assetId)).size !== items.length ||
    new Set(items.map((x) => x.sortOrder)).size !== items.length
  )
    invalid();
  return {
    expectedVersion: integer(b.expectedVersion, 1),
    baseRevisionId: uuid(b.baseRevisionId),
    items,
  };
}
function dateTime(v: unknown): string {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(
      v,
    ) ||
    !Number.isFinite(Date.parse(v))
  )
    return invalid();
  const year = Number(v.slice(0, 4)),
    month = Number(v.slice(5, 7)),
    day = Number(v.slice(8, 10));
  if (
    year === 0 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day >
      new Date(
        Date.UTC(year < 100 ? year + 400 : year, month, 0),
      ).getUTCDate() ||
    Number(v.slice(11, 13)) > 23 ||
    Number(v.slice(14, 16)) > 59 ||
    Number(v.slice(17, 19)) > 59
  )
    return invalid();
  const micros = (/\.(\d{1,6})/.exec(v)?.[1] ?? '').padEnd(6, '0').slice(3);
  const utc = new Date(Date.parse(v)).toISOString();
  if (utc.length !== 24 || utc.startsWith('0000-')) return invalid();
  return utc.slice(0, -1) + micros + 'Z';
}
export function publishBody(v: unknown) {
  const b = exact(v, [
    'expectedVersion',
    'revisionId',
    'decision',
    'attestations',
  ]);
  if (
    b.decision !== 'PUBLISH' ||
    !Array.isArray(b.attestations) ||
    !b.attestations.length ||
    b.attestations.length > 100
  )
    invalid();
  const attestations = (b.attestations as unknown[]).map((o) => {
    const a = exact(o, [
      'assetId',
      'confirmRights',
      'rightsRef',
      'confirmationRef',
      'rightsTerm',
      'rightsValidUntil',
    ]);
    if (a.confirmRights !== true) invalid();
    const term = enumOf(a.rightsTerm, ['FINITE', 'PERPETUAL'] as const);
    if (term === 'PERPETUAL' && a.rightsValidUntil !== null) invalid();
    return {
      assetId: uuid(a.assetId),
      confirmRights: true as const,
      rightsRef: ref(a.rightsRef),
      confirmationRef: ref(a.confirmationRef),
      rightsTerm: term,
      rightsValidUntil: term === 'FINITE' ? dateTime(a.rightsValidUntil) : null,
    };
  });
  if (new Set(attestations.map((x) => x.assetId)).size !== attestations.length)
    invalid();
  return {
    expectedVersion: integer(b.expectedVersion, 1),
    revisionId: uuid(b.revisionId),
    decision: 'PUBLISH' as const,
    attestations,
  };
}
export function revokeBody(v: unknown) {
  return plain(exact(v, ['reason']).reason, 1000);
}
export function query(url: string, mode?: 'assets' | 'audit') {
  const i = url.indexOf('?'),
    params = new URLSearchParams(i < 0 ? '' : url.slice(i + 1));
  let cursor: string | undefined,
    limit = mode === 'audit' ? 20 : 24;
  const seen = new Set<string>();
  for (const [k, v] of params) {
    if (!mode || seen.has(k) || !['cursor', 'limit'].includes(k)) invalid();
    seen.add(k);
    if (k === 'cursor') cursor = v;
    else {
      if (
        !/^[1-9][0-9]*$/.test(v) ||
        v.length > 3 ||
        Number(v) > (mode === 'audit' ? 50 : 100)
      )
        invalid();
      limit = Number(v);
    }
  }
  return { limit, cursor };
}
export function idem(v: unknown) {
  if (
    typeof v !== 'string' ||
    v.length < 16 ||
    v.length > 128 ||
    !/^[A-Za-z0-9_-]+$/.test(v)
  )
    return invalid();
  return v;
}
