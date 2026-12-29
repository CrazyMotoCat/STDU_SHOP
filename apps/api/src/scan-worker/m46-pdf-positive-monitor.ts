// Separate readiness principal: actual fixed private scanner and Go probe only.
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { assertScannerReady, type Snapshot } from './m46-clamd.js';
import { resourceSnapshot, SCAN_ENDPOINT } from './m46-runtime.js';
import { connectPdfPositive, requirePdfPositive } from './m46-pdf-positive.js';

const NOTE =
  'SELECT * FROM m46.pdf_positive_note_health($1::boolean,$2::text,$3::text,$4::text,$5::timestamptz,$6::bytea,$7::bigint,$8::bigint)';

async function negative(pool: Pool) {
  await pool.query(NOTE, [false, null, null, null, null, null, null, null]);
}
export async function runPdfPositiveMonitor(pool: Pool, signal: AbortSignal) {
  requirePdfPositive();
  try {
    while (!signal.aborted) {
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
        const before = await resourceSnapshot(deadline);
        const probes: Snapshot[] = [];
        const attestation = await assertScannerReady(
          SCAN_ENDPOINT,
          async (s) => {
            const value = await resourceSnapshot(s);
            probes.push(value);
            return value;
          },
          deadline,
        );
        const after = await resourceSnapshot(deadline);
        deadline.throwIfAborted();
        if (
          probes.length !== 1 ||
          probes[0]!.instance !== before.instance ||
          probes[0]!.measuredAt < before.measuredAt ||
          probes[0]!.measuredAt > after.measuredAt ||
          before.instance !== after.instance ||
          before.measuredAt >= after.measuredAt
        )
          throw new Error('PDF_POSITIVE_READINESS_REFUSED');
        deadline.throwIfAborted();
        const res = await pool.query<{ accepted: boolean }>(NOTE, [
          true,
          before.instance,
          attestation.engine,
          attestation.dbVersion,
          attestation.dbDate,
          attestation.fingerprint,
          before.measuredAt,
          after.measuredAt,
        ]);
        if (res.rows.length !== 1 || res.rows[0]!.accepted !== true)
          throw new Error('PDF_POSITIVE_READINESS_REFUSED');
      } catch {
        // Negative readiness or short DB TTL; never extend a cached epoch.
        try {
          await negative(pool);
        } catch {
          /* expiry in DB is authoritative */
        }
      }
      await delay(1000, undefined, { signal }).catch(() => {});
    }
  } finally {
    try {
      await negative(pool);
    } catch {
      /* expiry in DB is authoritative */
    }
  }
}

async function main() {
  if (process.argv.length !== 2) throw new Error('PDF_POSITIVE_INVALID');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const pool = await connectPdfPositive('monitor');
  try {
    await runPdfPositiveMonitor(pool, controller.signal);
  } finally {
    await pool.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    process.stderr.write('PDF positive monitor refused.\n');
    process.exitCode = 1;
  });
