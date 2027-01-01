import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import {
  isolatedPdfTechnical,
  localM46Database,
} from '../specification-admission/profile.js';
import {
  buildLiveEngineeringLines,
  type EngineeringCommandBody,
  type EngineeringContext,
} from './live-engineering.js';
import type { Prisma } from '../generated/prisma/client.js';
type Result = {
  data?: unknown;
  replay?: unknown;
  error?: string;
  nextCursor?: number | null;
};
const checked = (result: Result | null | undefined): Result => {
  if (!result) throw new StaffError('NOT_FOUND');
  switch (result.error) {
    case undefined:
      return result;
    case 'NOT_FOUND':
    case 'VERSION_CONFLICT':
    case 'IDEMPOTENCY_KEY_REUSED':
    case 'INVALID_STATE_TRANSITION':
    case 'VALIDATION_ERROR':
      throw new StaffError(result.error);
    default:
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
  }
};

@Injectable()
export class PdfTechnicalEngineeringService {
  constructor(@Inject(DATABASE) private readonly db: PrismaDatabase) {}
  private guard() {
    if (!isolatedPdfTechnical()) throw new StaffError('NOT_FOUND');
    try {
      localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  private async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    this.guard();
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
          await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
          return work(tx);
        },
        { maxWait: 3000, timeout: 14000 },
      );
    } catch (e) {
      if (e instanceof StaffError) throw e;
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  async command(
    iq: string,
    run: string,
    a: StaffPrincipal,
    key: string,
    expected: number,
    body: EngineeringCommandBody,
  ) {
    const cmd = JSON.stringify(body);
    const result = await this.transaction(async (tx) => {
      const [first] = await tx.$queryRaw<
        { ctx: (EngineeringContext & Result) | null }[]
      >`
    SELECT m46.pdf_engineering_context(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid,${expected}::int,${cmd}::jsonb) ctx`;
      const ctx = first?.ctx;
      if (!ctx || ctx.error || ctx.replay) return ctx;
      let proposed: string | null = null;
      try {
        const lines = buildLiveEngineeringLines(ctx, body, a.id, key);
        if (lines !== null) {
          const json = JSON.stringify(lines);
          if (Buffer.byteLength(json, 'utf8') <= 16 * 1024 * 1024)
            proposed = json;
        }
      } catch {
        /* independent SQL writer records a sanitized denial */
      }
      const [last] = await tx.$queryRaw<{ reply: Result | null }[]>`
    SELECT m46.pdf_append_technical_command(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid,${expected}::int,${cmd}::jsonb,${proposed}::jsonb) reply`;
      return last?.reply;
    });
    const reply = checked(result);
    return reply.data ?? reply.replay;
  }
  async read(
    iq: string,
    run: string,
    a: StaffPrincipal,
    kind:
      | 'CURRENT'
      | 'REVISIONS'
      | 'DETAIL'
      | 'LINES'
      | 'COMPARE'
      | 'DISCUSSIONS'
      | 'EVENTS'
      | 'TARGET',
    opts: {
      revision?: string;
      other?: string;
      after?: number;
      take?: number;
      target?: string;
      targetRevision?: string;
    } = {},
  ) {
    const [row] = await this.transaction(
      (tx) => tx.$queryRaw<{ reply: Result | null }[]>`
   SELECT m46.pdf_read_engineering(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${kind}::text,${opts.revision ?? null}::uuid,${opts.other ?? null}::uuid,${opts.after ?? 0}::int,${opts.take ?? 1}::int,${opts.target ?? null}::uuid,${opts.targetRevision ?? null}::uuid) reply`,
    );
    return checked(row?.reply);
  }
}
