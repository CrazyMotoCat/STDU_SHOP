import type { Prisma } from '../generated/prisma/client.js';

/** PostgreSQL owns absolute deadlines. A JS Date bound through the pg adapter
 * can be cast via a session-local timestamp before a timestamptz comparison. */
export async function activeUploadReservations(
  tx: Prisma.TransactionClient,
  inquiryId: string,
) {
  const [row] = await tx.$queryRaw<{ count: number; bytes: bigint }[]>`
    SELECT count(*)::integer AS count, COALESCE(sum(declared_size_bytes),0)::bigint AS bytes
    FROM inquiry_upload_intent
    WHERE inquiry_id=${inquiryId}::uuid AND
      ((state='ISSUED' AND expires_at > statement_timestamp()) OR
       (state='RECEIVING' AND receiving_deadline_at > statement_timestamp()))`;
  if (!row) throw new Error('UPLOAD_RESERVATION_COUNT_UNAVAILABLE');
  return row;
}

export async function insertIssuedUploadIntent(
  tx: Prisma.TransactionClient,
  input: {
    id: string;
    inquiryId: string;
    filename: string;
    declaredMime: string;
    size: number;
    expectedSha: Uint8Array | null;
  },
): Promise<Date> {
  const [row] = await tx.$queryRaw<{ epochMs: bigint }[]>`
    INSERT INTO inquiry_upload_intent
      (id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expected_sha256,expires_at)
    VALUES (${input.id}::uuid,${input.inquiryId}::uuid,'ISSUED',${input.filename},${input.declaredMime},
      ${BigInt(input.size)}::bigint,${input.expectedSha}::bytea,
      date_trunc('milliseconds',clock_timestamp()) + interval '30 minutes')
    RETURNING (extract(epoch from expires_at)*1000)::bigint AS "epochMs"`;
  if (!row) throw new Error('UPLOAD_DEADLINE_UNAVAILABLE');
  return new Date(Number(row.epochMs));
}
