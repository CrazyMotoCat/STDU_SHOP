// Dedicated actual readiness observer with no access to private source bytes.
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DryDb, dryNeed, requireXlsxDry, stopSignal } from './m46-xlsx-dry.js';
import { observeXlsxScanner } from './m46-xlsx-dry-source.js';

async function revoke(db: DryDb) {
  // A separate short negative write cannot extend the prior positive epoch;
  // heartbeat expiry remains authoritative if DB unavailable.
  const signal = AbortSignal.timeout(3500);
  await db.one(
    'note',
    [false, null, null, null, null, null, null, null],
    performance.now() + 3500,
    signal,
  );
}
export async function runXlsxDryMonitor(db: DryDb, signal: AbortSignal) {
  dryNeed(db.role === 'monitor' && db.run === requireXlsxDry());
  try {
    while (!signal.aborted) {
      try {
        const stop = performance.now() + 3500;
        const cycle = stopSignal(stop, signal);
        const observed = await observeXlsxScanner(cycle);
        cycle.throwIfAborted();
        dryNeed(observed.result === undefined);
        const row = await db.one<{ accepted: boolean }>(
          'note',
          [
            true,
            observed.before.instance,
            observed.end.engine,
            observed.end.dbVersion,
            observed.end.dbDate,
            observed.end.fingerprint,
            observed.before.measuredAt,
            observed.after.measuredAt,
          ],
          stop,
          cycle,
        );
        dryNeed(row.accepted === true);
      } catch {
        await revoke(db).catch(() => {});
      }
      await delay(1000, undefined, { signal }).catch(() => {});
    }
  } finally {
    await revoke(db).catch(() => {});
  }
}
async function main() {
  dryNeed(process.argv.length === 2);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const db = await DryDb.connect('monitor', controller.signal);
    await runXlsxDryMonitor(db, controller.signal);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('XLSX dry monitor refused.\n');
    process.exitCode = 1;
  });
