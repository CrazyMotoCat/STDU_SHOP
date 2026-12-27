import { strictJson } from './json.js';
import { fitsNamed, invalid, isObject, uuid } from './shapes.js';
import { validSlug, type Kind } from './domain.js';
type Pub = { v: 1; s: 'pub'; k: Kind; o: number; g: string };
type Staff = { v: 1; s: 'staff'; k: Kind | null; g: string };
type Rev = { v: 1; s: 'rev'; p: string; n: number };
type Audit = { v: 1; s: 'audit'; p: string; t: string; i: string };
export type Cursor = Pub | Staff | Rev | Audit;
type Scope =
  | { s: 'pub'; k: Kind }
  | { s: 'staff'; k: Kind | null }
  | { s: 'rev' | 'audit'; p: string };
export const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
export function decodeCursor<T extends Cursor['s']>(
  encoded: string | undefined,
  scope: Scope & { s: T },
): Extract<Cursor, { s: T }> | null;
export function decodeCursor(
  encoded: string | undefined,
  scope: Scope,
): Cursor | null {
  if (encoded === undefined) return null;
  if (
    !fitsNamed('Cursor', encoded) ||
    !encoded ||
    !/^[A-Za-z0-9_-]+$/.test(encoded)
  )
    invalid();
  let obj: unknown;
  try {
    obj = strictJson(Buffer.from(encoded, 'base64url'));
  } catch {
    invalid();
  }
  if (!isObject(obj) || obj.v !== 1 || obj.s !== scope.s) invalid();
  const o = obj;
  let c: Cursor;
  switch (scope.s) {
    case 'pub':
      if (
        o.k !== scope.k ||
        !validSlug(o.g, scope.k) ||
        !fitsNamed('SortOrder', o.o)
      )
        invalid();
      c = { v: 1, s: 'pub', k: scope.k, o: o.o as number, g: o.g };
      break;
    case 'staff':
      if (o.k !== scope.k || !validSlug(o.g, scope.k ?? undefined)) invalid();
      c = { v: 1, s: 'staff', k: scope.k, g: o.g };
      break;
    case 'rev':
      if (o.p !== scope.p || !uuid(o.p) || !fitsNamed('Version', o.n))
        invalid();
      c = { v: 1, s: 'rev', p: scope.p, n: o.n as number };
      break;
    case 'audit':
      if (
        o.p !== scope.p ||
        !uuid(o.p) ||
        !uuid(o.i) ||
        o.i !== o.i.toLowerCase() ||
        typeof o.t !== 'string' ||
        !/^(?:0|-?[1-9][0-9]{0,17})$/.test(o.t) ||
        BigInt(o.t) < -210866803200000000n
      )
        invalid();
      c = { v: 1, s: 'audit', p: scope.p, t: o.t, i: o.i };
      break;
    default:
      return invalid();
  }
  if (encodeCursor(c) !== encoded) invalid();
  return c;
}
export function slicePage<T>(
  rows: T[],
  size: number,
  position: (row: T) => Cursor,
) {
  const items = rows.slice(0, size);
  return {
    items,
    nextCursor:
      rows.length > size
        ? encodeCursor(position(items[items.length - 1]!))
        : null,
  };
}
