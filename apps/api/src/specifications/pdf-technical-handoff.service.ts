import type { HandoffCommand } from './handoff.dto.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import {
  isolatedPdfTechnical,
  localM46Database,
} from '../specification-admission/profile.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  checkedPdfHandoff,
  type PdfTechnicalHandoff,
} from './pdf-technical-handoff.dto.js';

type Result = { error?: string; data?: unknown };
const checked = (result: Result | null | undefined): PdfTechnicalHandoff => {
  if (!result) throw new StaffError('NOT_FOUND');
  switch (result.error) {
    case undefined:
      return result.data as PdfTechnicalHandoff;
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
export class PdfTechnicalHandoffService {
  constructor(@Inject(DATABASE) private readonly db: PrismaDatabase) {}
  private async transaction(
    work: (tx: Prisma.TransactionClient) => Promise<Result | null | undefined>,
  ) {
    if (!isolatedPdfTechnical()) throw new StaffError('NOT_FOUND');
    let result: Result | null | undefined;
    try {
      localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
      result = await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
          await tx.$executeRaw`SET LOCAL statement_timeout='10000ms'`;
          const row = await work(tx);
          if (row && row.error === undefined)
            row.data = checkedPdfHandoff(row.data);
          return row;
        },
        { maxWait: 3000, timeout: 14000 },
      );
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
    return checked(result);
  }
  async issue(
    iq: string,
    run: string,
    a: StaffPrincipal,
    key: string,
    expected: number,
    body: HandoffCommand,
  ) {
    return this.transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ reply: Result | null }[]>`
       SELECT m46.pdf_issue_handoff(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid,${expected}::int,${JSON.stringify(body)}::jsonb) reply`;
      return row?.reply;
    });
  }
  async read(iq: string, run: string, a: StaffPrincipal) {
    return this.transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ reply: Result | null }[]>`
       SELECT m46.pdf_read_handoff(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid) reply`;
      return row?.reply;
    });
  }
}
