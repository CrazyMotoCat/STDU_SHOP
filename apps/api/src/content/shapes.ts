import { wireJson } from './wire.generated.js';
import { StaffError } from '../identity/errors.js';
export type JsonRecord = Record<string, unknown>;
export type Shape = {
  $ref?: string;
  type?: string;
  format?: string;
  const?: unknown;
  enum?: unknown[];
  not?: Shape;
  oneOf?: Shape[];
  properties?: Record<string, Shape>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Shape;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
};
export type ParameterDef = {
  name: string;
  in: 'query' | 'path' | 'header';
  required: boolean;
  schema: Shape;
};
export const wire = JSON.parse(wireJson) as {
  schemas: Record<string, Shape>;
  parameters: Record<string, ParameterDef>;
};
export const isObject = (v: unknown): v is JsonRecord =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === null ||
    Object.getPrototypeOf(v) === Object.prototype);
const re = new Map<string, RegExp>();
const plainPattern = wire.schemas['SectionItem']!.properties!['title']!.pattern;
const wellFormed = (v: string) => !/[\uD800-\uDFFF]/u.test(v);
export const nonblank = (v: string) => /[^\p{White_Space}\uFEFF]/u.test(v);
const markup =
  /(?:https?|ftp|file|data|javascript|mailto|tel):|\/\/|!\[|\]\s*(?:\(|\[)|^[\t ]*\[[^\]\r\n]+\]:/imu;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuid = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 36 && uuidPattern.test(v);
function ref(s: string) {
  const n = s.slice('#/components/schemas/'.length);
  if (!s.startsWith('#/components/schemas/') || !Object.hasOwn(wire.schemas, n))
    throw Error('Unsupported R1-018 schema reference');
  return wire.schemas[n]!;
}
export function fits(shape: Shape, val: unknown): boolean {
  if (shape.$ref) return fits(ref(shape.$ref), val);
  if (shape.oneOf) return shape.oneOf.filter((x) => fits(x, val)).length === 1;
  if (shape.not && fits(shape.not, val)) return false;
  if (Object.hasOwn(shape, 'const') && val !== shape.const) return false;
  if (shape.enum && !shape.enum.includes(val)) return false;
  if (!shape.type) return true;
  switch (shape.type) {
    case 'null':
      return val === null;
    case 'boolean':
      return typeof val === 'boolean';
    case 'integer':
      return (
        typeof val === 'number' &&
        Number.isSafeInteger(val) &&
        val >= (shape.minimum ?? -Infinity) &&
        val <= (shape.maximum ?? Infinity)
      );
    case 'string': {
      if (typeof val !== 'string' || !wellFormed(val)) return false;
      const len = [...val].length;
      if (len < (shape.minLength ?? 0) || len > (shape.maxLength ?? Infinity))
        return false;
      if (shape.pattern) {
        let pattern = re.get(shape.pattern);
        if (!pattern) {
          pattern = new RegExp(shape.pattern, 'u');
          re.set(shape.pattern, pattern);
        }
        if (!pattern.test(val)) return false;
        if (
          shape.pattern === plainPattern &&
          (markup.test(val) || ((shape.minLength ?? 0) > 0 && !nonblank(val)))
        )
          return false;
      }
      if (shape.format === 'uuid') return uuid(val);
      if (shape.format === 'date-time')
        return (
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(val) &&
          Number.isFinite(Date.parse(val))
        );
      return true;
    }
    case 'array':
      return (
        Array.isArray(val) &&
        val.length >= (shape.minItems ?? 0) &&
        val.length <= (shape.maxItems ?? Infinity) &&
        (!shape.uniqueItems || new Set(val).size === val.length) &&
        val.every((x) => !!shape.items && fits(shape.items, x))
      );
    case 'object': {
      if (!isObject(val)) return false;
      const props = shape.properties ?? {};
      return (
        (shape.required ?? []).every((k) => Object.hasOwn(val, k)) &&
        Object.keys(val).every((k) =>
          Object.hasOwn(props, k)
            ? fits(props[k]!, val[k])
            : shape.additionalProperties !== false,
        )
      );
    }
    default:
      throw Error('Unsupported R1-018 wire type');
  }
}
export function fitsNamed(name: string, v: unknown) {
  if (!Object.hasOwn(wire.schemas, name))
    throw Error('Unknown R1-018 wire schema');
  return fits(wire.schemas[name]!, v);
}
export function invalid(): never {
  throw new StaffError('VALIDATION_ERROR');
}
export function storedInvalid(): never {
  throw new StaffError('DEPENDENCY_UNAVAILABLE');
}
export function assure(
  name: string,
  value: unknown,
  fail: () => never = invalid,
) {
  if (!fitsNamed(name, value)) fail();
}
export function outgoing<T>(name: string, value: T): T {
  assure(name, value, storedInvalid);
  return value;
}
