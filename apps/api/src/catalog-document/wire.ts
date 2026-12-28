import { wireJson } from './wire.generated.js';
import { StaffError } from '../identity/errors.js';
type Shape = {
  $ref?: string;
  type?: string;
  format?: string;
  oneOf?: Shape[];
  anyOf?: Shape[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Shape>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Shape;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
};
export const wire = JSON.parse(wireJson) as { schemas: Record<string, Shape> };
export function fits(shape: Shape, v: unknown): boolean {
  if (shape.$ref) {
    const s = wire.schemas[shape.$ref.split('/').at(-1)!];
    return !!s && fits(s, v);
  }
  if (shape.anyOf) return shape.anyOf.some((x) => fits(x, v));
  if (shape.oneOf) return shape.oneOf.filter((x) => fits(x, v)).length === 1;
  if (Object.hasOwn(shape, 'const') && v !== shape.const) return false;
  if (shape.enum && !shape.enum.includes(v)) return false;
  switch (shape.type) {
    case 'null':
      return v === null;
    case 'boolean':
      return typeof v === 'boolean';
    case 'integer':
      return (
        typeof v === 'number' &&
        Number.isSafeInteger(v) &&
        v >= (shape.minimum ?? -Infinity) &&
        v <= (shape.maximum ?? Infinity)
      );
    case 'string':
      return (
        typeof v === 'string' &&
        !/[\uD800-\uDFFF]/u.test(v) &&
        [...v].length >= (shape.minLength ?? 0) &&
        [...v].length <= (shape.maxLength ?? Infinity) &&
        (!shape.pattern || new RegExp(shape.pattern, 'u').test(v)) &&
        (shape.format !== 'uuid' ||
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
            v,
          )) &&
        (shape.format !== 'date-time' || Number.isFinite(Date.parse(v)))
      );
    case 'array':
      return (
        Array.isArray(v) &&
        v.length >= (shape.minItems ?? 0) &&
        v.length <= (shape.maxItems ?? Infinity) &&
        v.every((item) => !!shape.items && fits(shape.items, item))
      );
    case 'object':
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
      return (
        (shape.required ?? []).every((k) => Object.hasOwn(v, k)) &&
        Object.entries(v).every(([k, val]) =>
          shape.properties && Object.hasOwn(shape.properties, k)
            ? fits(shape.properties[k]!, val)
            : shape.additionalProperties !== false,
        )
      );
    default:
      return false;
  }
}
export function outgoing<T>(name: string, v: T): T {
  if (!wire.schemas[name] || !fits(wire.schemas[name]!, v))
    throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return v;
}
