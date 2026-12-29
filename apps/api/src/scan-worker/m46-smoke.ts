// Explicit isolated, synthetic, real-scanner transport smoke. This one-shot
// process has no DB credential, permission, claim, document or storage mount.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { scanM46ExactOriginal } from './m46-clamd.js';
import { resourceSnapshot, SCAN_ENDPOINT } from './m46-runtime.js';
async function main() {
  if (
    process.env.M46_ISOLATED_SCAN !== 'v1' ||
    process.env.NODE_ENV !== 'test' ||
    process.env.APP_ENV !== 'development'
  )
    throw new Error('ISOLATION_REQUIRED');
  const csv = Buffer.from('sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n');
  const harmlessAntivirusControl = Buffer.from(
    'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
    'ascii',
  );
  for (const [input, reply, profile] of [
    [csv, 'NO_DETECTION', true],
    [harmlessAntivirusControl, 'DETECTION', false],
  ] as const) {
    const actual = await scanM46ExactOriginal(
      SCAN_ENDPOINT,
      {
        sha: createHash('sha256').update(input).digest(),
        size: input.length,
        mime: 'text/csv',
      },
      async () => ({
        content: Readable.from([input.subarray(0, 5), input.subarray(5)]),
        verifyCompletion: () => {},
      }),
      resourceSnapshot,
      AbortSignal.timeout(180000),
    );
    if (actual.reply !== reply || actual.profileMatches !== profile)
      throw new Error('OBSERVATION_FAILED');
    process.stdout.write(
      JSON.stringify({
        version: actual.end.engine,
        signatureVersion: actual.end.dbVersion,
        signatureDate: actual.end.dbDate.toISOString(),
        signatureAgeSeconds: actual.end.age,
        observation: actual.reply,
        profile: actual.profileMatches,
      }) + '\n',
    );
  }
}
main().catch(() => {
  process.stderr.write(
    'M46 real-scanner smoke unavailable or failed. No document was admitted.\n',
  );
  process.exitCode = 1;
});
