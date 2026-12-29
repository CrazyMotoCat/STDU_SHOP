import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import type { Prisma } from '../generated/prisma/client.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import { PdfSpecificationProcessingBroker } from '../specification-admission/pdf-processing-broker.js';
import { extractPersistablePdfCandidates } from '../specification-admission/pdf-specification-parser.js';
import {
  isolatedPdfExtraction,
  localM46Database,
} from '../specification-admission/profile.js';

type Reply = {
  data?: unknown;
  nextCursor?: string | number | null;
  error?: string;
  runId?: string;
  created?: boolean;
  grantId?: string | null;
};
function unwrap(r: Reply | undefined | null): Reply {
  if (!r) throw new StaffError('NOT_FOUND');
  switch (r.error) {
    case undefined:
      return r;
    case 'NOT_FOUND':
    case 'VERSION_CONFLICT':
    case 'IDEMPOTENCY_KEY_REUSED':
    case 'INVALID_STATE_TRANSITION':
    case 'VALIDATION_ERROR':
      throw new StaffError(r.error);
    default:
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
  }
}
function completed(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const row = value as { state?: unknown; result?: unknown; profile?: unknown };
  return (
    row.profile === 'PDF-TEXT-1' &&
    (row.state === 'COMPLETE' || row.state === 'NEEDS_MANUAL_REVIEW') &&
    !!row.result
  );
}
@Injectable()
export class PdfExtractionsService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    private readonly broker: PdfSpecificationProcessingBroker,
  ) {}
  private check() {
    if (!isolatedPdfExtraction()) throw new StaffError('NOT_FOUND');
    try {
      localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  private async timed<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    this.check();
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
          await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
          return run(tx);
        },
        { maxWait: 3000, timeout: 9000 },
      );
    } catch (e) {
      if (e instanceof StaffError) throw e;
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  async extract(
    iq: string,
    doc: string,
    a: StaffPrincipal,
    key: string,
    expected: number,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: Reply | null }[]>`
      SELECT m46.pdf_start_extraction(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${doc}::uuid,${key}::uuid,${expected}::int) AS reply`,
    );
    const start = unwrap(row?.reply);
    if (typeof start.runId !== 'string' || typeof start.created !== 'boolean')
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    const run = start.runId;
    if (start.created) {
      if (typeof start.grantId !== 'string')
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      try {
        await this.broker.withExtraction(
          start.grantId,
          signal,
          async (bytes, source, abort) => {
            if (
              source.documentId !== doc ||
              source.inquiryId !== iq ||
              source.profile !== 'PDF-TEXT-1'
            )
              throw new Error('SPECIFICATION_PROCESSING_NOT_AUTHORIZED');
            return extractPersistablePdfCandidates(run, bytes, source, abort);
          },
        );
      } catch {
        // If a claim never occurred, revoke the abandoned issued grant. If the
        // broker already cancelled/failed or scope was lost, no state revives.
        await this.cancel(iq, run, a, randomUUID()).catch(() => undefined);
        throw new StaffError('DEPENDENCY_UNAVAILABLE');
      }
    } else if (start.grantId !== null)
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    // Never return staged data. Only current scoped immutable committed history.
    const data = (await this.read(iq, run, a, 'DETAIL', null, null, 1)).data;
    if (!completed(data)) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return data;
  }
  async read(
    iq: string,
    run: string | null,
    a: StaffPrincipal,
    kind: 'LIST' | 'DETAIL' | 'ROWS',
    after: string | null,
    ordinal: number | null,
    take: number,
  ) {
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: Reply | null }[]>`
       SELECT m46.pdf_read_extractions(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${kind}::text,${after}::uuid,${ordinal}::int,${take}::int) AS reply`,
    );
    return unwrap(row?.reply);
  }
  async cancel(iq: string, run: string, a: StaffPrincipal, key: string) {
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: Reply | null }[]>`
       SELECT m46.pdf_cancel_extraction(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid) AS reply`,
    );
    return unwrap(row?.reply).data;
  }
}
