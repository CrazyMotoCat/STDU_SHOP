/** Independent read-side allowlist for immutable stored safe quote projections.
 * No private source read, no recalculation or reconstruction from cost inputs.
 * A matching digest does not authorize an unknown field or hidden line. */
import { StaffError } from '../../../src/identity/errors.js';
import { canonical, digest } from './dto.js';
import { assertCandidateResponseBudget } from '../a02/c/fixture-authority.js';
import type { A04QuoteProjection } from './quote-projection.js';
import type { A02SalesMoney } from '../a02/sales-pricing.js';
const reject = (): never => {
  throw new StaffError('DEPENDENCY_UNAVAILABLE');
};
function object(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(v))
  )
    return reject();
  const x = v as Record<string, unknown>;
  if (
    Reflect.ownKeys(x).length !== keys.length ||
    keys.some(
      (k) =>
        !Object.hasOwn(x, k) ||
        !Object.getOwnPropertyDescriptor(x, k)?.enumerable ||
        !('value' in (Object.getOwnPropertyDescriptor(x, k) ?? {})),
    )
  )
    return reject();
  return x;
}
function arr(v: unknown, min: number, max: number): unknown[] {
  if (
    !Array.isArray(v) ||
    v.length < min ||
    v.length > max ||
    Object.getPrototypeOf(v) !== Array.prototype ||
    Reflect.ownKeys(v).length !== v.length + 1
  )
    return reject();
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, String(i));
    if (!d || !d.enumerable || !('value' in d)) return reject();
  }
  return v;
}
function uuid(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length !== 36 ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)
  )
    return reject();
  return v;
}
function label(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.trim() !== v ||
    !/^TEST_ONLY [A-Za-z][A-Za-z -]{0,119}$/.test(v)
  )
    return reject();
  return v;
}
function stamp(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length !== 27 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v) ||
    v.startsWith('0000-')
  )
    return reject();
  const millis = v.slice(0, 23) + 'Z',
    d = new Date(millis);
  if (!Number.isFinite(d.getTime()) || d.toISOString() !== millis)
    return reject();
  return v;
}
function number(v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    return reject();
  return v;
}
function quantity(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length < 1 ||
    v.length > 64 ||
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(v) ||
    !/[1-9]/.test(v)
  )
    return reject();
  return v;
}
function minor(v: unknown): string {
  if (
    typeof v !== 'string' ||
    v.length > 4096 ||
    !/^(?:0|[1-9][0-9]*)$/.test(v)
  )
    return reject();
  return v;
}
function display(m: string, scale: number): string {
  if (!scale) return m;
  const padded = m.padStart(scale + 1, '0');
  return padded.slice(0, -scale) + '.' + padded.slice(-scale);
}
function money(v: unknown, scale: number): A02SalesMoney {
  const x = object(v, [
    'baseMinor',
    'componentMinor',
    'totalMinor',
    'base',
    'component',
    'total',
  ]);
  const baseMinor = minor(x.baseMinor),
    componentMinor = minor(x.componentMinor),
    totalMinor = minor(x.totalMinor);
  if (BigInt(baseMinor) + BigInt(componentMinor) !== BigInt(totalMinor))
    return reject();
  const base = display(baseMinor, scale),
    component = display(componentMinor, scale),
    total = display(totalMinor, scale);
  if (x.base !== base || x.component !== component || x.total !== total)
    return reject();
  return { baseMinor, componentMinor, totalMinor, base, component, total };
}
function sumMatches(values: readonly A02SalesMoney[], expected: A02SalesMoney) {
  for (const k of ['baseMinor', 'componentMinor', 'totalMinor'] as const) {
    if (
      values.reduce((acc, m) => acc + BigInt(m[k]), 0n) !== BigInt(expected[k])
    )
      return reject();
  }
}
export function checkedProjection(
  raw: unknown,
  digestValue: string,
  revisionNo?: number | null,
): A04QuoteProjection {
  // First enforce closed bounded shapes, then exact digest and semantic sums.
  // Every returned field is constructed from the allowlist, not spread from
  // private JSON; the historical bytes are not rebuilt from source records.
  const x = object(raw, [
    'kind',
    'quoteRef',
    'revisionNo',
    'seller',
    'expiresAt',
    'currency',
    'scale',
    'presentation',
    'publicTerms',
    'parts',
    'sections',
    'totals',
  ]);
  if (
    x.kind !== 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1' ||
    x.currency !== 'DST'
  )
    return reject();
  const p = x.presentation;
  if (p !== 'LINE' && p !== 'SUMMARY' && p !== 'MIXED') return reject();
  const revision =
    x.revisionNo === null ? null : number(x.revisionNo, 1, 2147483647);
  if (revisionNo !== undefined && revision !== revisionNo) return reject();
  const scale = number(x.scale, 0, 64),
    quoteRef = uuid(x.quoteRef),
    refs = new Set([quoteRef]);
  const fresh = (v: unknown) => {
    const r = uuid(v);
    if (refs.has(r)) return reject();
    refs.add(r);
    return r;
  };
  const seller = object(x.seller, [
    'name',
    'legalLabel',
    'bankLabel',
    'componentLabel',
  ]);
  const sections = arr(x.sections, 1, 32).map(
    (value): A04QuoteProjection['sections'][number] => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return reject();
      const mode = (value as Record<string, unknown>).mode;
      if (mode === 'SUMMARY') {
        const s = object(value, ['ref', 'title', 'money', 'mode']);
        return {
          ref: fresh(s.ref),
          title: label(s.title),
          money: money(s.money, scale),
          mode: 'SUMMARY',
        };
      }
      if (mode !== 'DETAIL') return reject();
      const s = object(value, ['ref', 'title', 'money', 'mode', 'lines']);
      const ref = fresh(s.ref),
        title = label(s.title),
        amount = money(s.money, scale);
      const lines = arr(s.lines, 1, 32).map((v) => {
        const l = object(v, ['ref', 'title', 'quantity', 'unit', 'money']);
        return {
          ref: fresh(l.ref),
          title: label(l.title),
          quantity: quantity(l.quantity),
          unit: label(l.unit),
          money: money(l.money, scale),
        };
      });
      sumMatches(
        lines.map((l) => l.money),
        amount,
      );
      return { ref, title, money: amount, mode: 'DETAIL', lines };
    },
  );
  const details = sections.filter((s) => s.mode === 'DETAIL');
  if (
    (p === 'LINE' && details.length !== sections.length) ||
    (p === 'SUMMARY' && details.length !== 0) ||
    (p === 'MIXED' &&
      (details.length === 0 || details.length === sections.length)) ||
    details.reduce((n, s) => n + s.lines.length, 0) > 32
  )
    return reject();
  const byRef = new Map(sections.map((s) => [s.ref, s.money])),
    used = new Set<string>();
  const parts = arr(x.parts, 1, 32).map((v) => {
    const part = object(v, ['ref', 'sectionRefs', 'money']),
      id = fresh(part.ref),
      amount = money(part.money, scale);
    const sectionRefs = arr(part.sectionRefs, 1, 32).map((z) => {
      const ref = uuid(z);
      if (used.has(ref) || !byRef.has(ref)) return reject();
      used.add(ref);
      return ref;
    });
    sumMatches(
      sectionRefs.map((ref) => byRef.get(ref)!),
      amount,
    );
    return { ref: id, sectionRefs, money: amount };
  });
  const totals = money(x.totals, scale);
  if (used.size !== sections.length) return reject();
  sumMatches(
    parts.map((part) => part.money),
    totals,
  );
  sumMatches(
    sections.map((s) => s.money),
    totals,
  );
  const out: A04QuoteProjection = {
    kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1',
    quoteRef,
    revisionNo: revision,
    seller: {
      name: label(seller.name),
      legalLabel: label(seller.legalLabel),
      bankLabel: label(seller.bankLabel),
      componentLabel: label(seller.componentLabel),
    },
    expiresAt: stamp(x.expiresAt),
    currency: 'DST',
    scale,
    presentation: p,
    publicTerms: label(x.publicTerms),
    parts,
    sections,
    totals,
  };
  assertCandidateResponseBudget(out);
  if (
    typeof digestValue !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digestValue) ||
    digest(out) !== digestValue ||
    canonical(raw) !== canonical(out)
  )
    return reject();
  return out;
}
