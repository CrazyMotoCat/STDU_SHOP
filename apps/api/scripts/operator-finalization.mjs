// Finalization outranks apparent success. Once resource state is uncertain,
// further failures must not downgrade the marker used by the local operation
// lock and smoke scope to retain their resources for deliberate reconciliation.
export const cleanupError = () =>
  Object.assign(new Error('Local database cleanup not confirmed.'), {
    code: 'M1_DB_CLEANUP_UNCONFIRMED',
  });

export async function completeGuarded(work, cleanup, signal) {
  let failure, value;
  try {
    value = await work();
  } catch (error) {
    failure = error;
  }
  try {
    await cleanup();
  } catch {
    throw cleanupError();
  }
  if (failure) throw failure;
  signal?.throwIfAborted();
  return value;
}
