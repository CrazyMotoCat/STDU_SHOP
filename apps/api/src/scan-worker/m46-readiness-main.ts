// Separate isolated monitor: has no source mount and never claims jobs or opens
// originals. Failure or shutdown writes a negative heartbeat; abrupt death
// cannot prolong the last known fact (PostgreSQL-controlled short expiry).
import { setTimeout as delay } from 'node:timers/promises';
import { assertScannerReady, type Attestation } from './m46-clamd.js';
import {
  connectIsolated,
  resourceSnapshot,
  SCAN_ENDPOINT,
} from './m46-runtime.js';
async function main() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const pool = await connectIsolated('worker');
  const note = (a: Attestation | null) =>
    pool.query(
      'SELECT m46.note_scanner_readiness($1::boolean,$2::text,$3::text,$4::timestamptz,$5::bytea)',
      [
        a !== null,
        a?.engine ?? null,
        a?.dbVersion ?? null,
        a?.dbDate ?? null,
        a?.fingerprint ?? null,
      ],
    );
  try {
    while (!controller.signal.aborted) {
      let a: Attestation | null = null;
      try {
        a = await assertScannerReady(
          SCAN_ENDPOINT,
          resourceSnapshot,
          AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        );
      } catch {
        /* unavailable is an explicit negative fact */
      }
      if (controller.signal.aborted) break;
      try {
        await note(a);
      } catch {
        /* DB TTL remains authoritative */
      }
      await delay(2000, undefined, { signal: controller.signal }).catch(
        () => {},
      );
    }
  } finally {
    try {
      await note(null);
    } finally {
      await pool.end();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}
main().catch(() => {
  process.stderr.write('M46 isolated scanner readiness unavailable.\n');
  process.exitCode = 1;
});
