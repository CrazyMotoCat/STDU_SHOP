import { Prisma } from '../generated/prisma/client.js';

// A concurrent session guard may refresh last_seen_at while an authorized
// preview's REPEATABLE READ transaction waits for the actor row lock. PostgreSQL
// then aborts that snapshot. Retry only its verified serialization error and
// only for side-effect-free reads; each caller must open a new transaction and
// perform the full current-actor and permission checks again.
function isPreviewSerializationFailure(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2010'
  )
    return false;
  const adapter = error.meta?.driverAdapterError as
    { cause?: { kind?: unknown; originalCode?: unknown } } | undefined;
  return (
    adapter?.cause?.kind === 'TransactionWriteConflict' &&
    adapter.cause.originalCode === '40001'
  );
}

export async function retrySupplierPreview<T>(
  read: () => Promise<T>,
): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === maxAttempts || !isPreviewSerializationFailure(error))
        throw error;
    }
  }
}
