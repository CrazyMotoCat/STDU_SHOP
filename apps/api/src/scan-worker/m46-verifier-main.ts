import { Buffer } from 'node:buffer';
import { verifySyntheticCsv } from './m46-proof.js';
import { connectIsolated, uuid } from './m46-runtime.js';

// The harness provides an original copy of the locally generated fixture via
// stdin and only the immutable source document ID as argv. This process has
// neither access to the private file store nor scan/finalization permissions.
async function main() {
  const documentId = process.argv[2] ?? '';
  if (process.argv.length !== 3 || !uuid.test(documentId))
    throw new Error('INVALID_DOCUMENT');
  const pool = await connectIsolated('verifier');
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    const timeout = setTimeout(
      () => process.stdin.destroy(new Error('INPUT_TIMEOUT')),
      5000,
    );
    try {
      for await (const raw of process.stdin) {
        const chunk = Buffer.from(raw);
        size += chunk.length;
        if (size > 262144) throw new Error('INVALID_PROFILE');
        chunks.push(chunk);
      }
    } finally {
      clearTimeout(timeout);
      process.stdin.destroy();
    }
    const proof = verifySyntheticCsv(Buffer.concat(chunks));
    if (!proof) throw new Error('INVALID_PROFILE');
    const { rows } = await pool.query<{
      job_id: string;
      target_version: number;
    }>('SELECT job_id,target_version FROM m46.fixture_job($1::uuid)', [
      documentId,
    ]);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      !uuid.test(row.job_id) ||
      !Number.isInteger(row.target_version) ||
      row.target_version < 1
    )
      throw new Error('INVALID_JOB');
    const receipt = await pool.query<{ ok: boolean }>(
      'SELECT m46.record_fixture_proof($1::uuid,$2::integer,$3::text,$4::bytea,$5::bigint) AS ok',
      [row.job_id, row.target_version, 'CSV-ASCII-1', proof.sha, proof.size],
    );
    if (receipt.rows[0]?.ok !== true) throw new Error('VERIFIER_DENIED');
    process.stdout.write('FIXTURE_PROFILE_VERIFIED\n');
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  process.stderr.write('M46 independent fixture verification refused.\n');
  process.exitCode = 1;
});
