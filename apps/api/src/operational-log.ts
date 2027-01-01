import { randomUUID } from 'node:crypto';
import { ERROR_CODES, type ErrorCode } from './identity/errors.js';

type ReadinessCode = 'READINESS_UP' | 'READINESS_DOWN';
const allowed = new Set<string>([
  ...ERROR_CODES,
  'IDEMPOTENCY_CONFLICT',
  'READINESS_UP',
  'READINESS_DOWN',
]);
const uuid4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Only pass the requestId minted by installRequestBoundary, never an input header.
// The length check also rejects a final newline despite JS RegExp '$' semantics.
export function serverRequestId(value: unknown): string {
  return typeof value === 'string' && value.length === 36 && uuid4.test(value)
    ? value
    : randomUUID();
}

export function operationalLog(
  code: ErrorCode | 'IDEMPOTENCY_CONFLICT' | ReadinessCode,
  requestId: unknown,
): void {
  // Intentionally construct a new, closed record: no spreading request/error objects.
  try {
    console.error(
      JSON.stringify({
        code: allowed.has(code) ? code : 'INTERNAL_ERROR',
        requestId: serverRequestId(requestId),
      }),
    );
  } catch {
    // Diagnostic output must never change the HTTP result or replay an operation.
  }
}
