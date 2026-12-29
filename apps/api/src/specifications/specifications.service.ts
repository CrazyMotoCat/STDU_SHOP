import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { StaffPrincipal } from '../identity/request.js';
import { SpecificationPersistenceService } from '../specification-admission/specification-persistence.service.js';
import {
  isolatedM46,
  localM46Database,
} from '../specification-admission/profile.js';
import {
  buildMatchProjection,
  type MatchCommand,
  type MatchContext,
} from './live-match.js';

type DbReply = {
  data?: unknown;
  nextCursor?: string | number | null;
  version?: number;
  error?: string;
  replay?: unknown;
};
const known = (code: string): never => {
  switch (code) {
    case 'NOT_FOUND':
    case 'VERSION_CONFLICT':
    case 'IDEMPOTENCY_KEY_REUSED':
    case 'INVALID_STATE_TRANSITION':
    case 'VALIDATION_ERROR':
      throw new StaffError(code);
    default:
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
  }
};
function unwrap(reply: DbReply | null | undefined): DbReply {
  if (!reply) throw new StaffError('NOT_FOUND');
  if (reply.error) known(reply.error);
  return reply;
}
@Injectable()
export class SpecificationsService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    private readonly persistence: SpecificationPersistenceService,
  ) {}
  private check() {
    if (!isolatedM46()) throw new StaffError('NOT_FOUND');
    try {
      localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  private async safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof StaffError) throw e;
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  private timed<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.safe(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
          await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
          return work(tx);
        },
        { maxWait: 3000, timeout: 9000 },
      ),
    );
  }
  async extract(
    iq: string,
    doc: string,
    a: StaffPrincipal,
    key: string,
    expected: number,
    signal: AbortSignal,
  ) {
    this.check();
    const result = await this.persistence.extract(
      iq,
      doc,
      a,
      key,
      signal,
      expected,
    );
    // Read through current DB scope; the HTTP write receipt has the same
    // retained metadata (including trusted creation time) as the detail route.
    return (await this.read(iq, result.runId, a, 'DETAIL', null, null, 1)).data;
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
    this.check();
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: DbReply | null }[]>`
   SELECT m46.read_extractions(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,
    ${run}::uuid,${kind}::text,${after}::uuid,${ordinal}::int,${take}::int) AS reply`,
    );
    return unwrap(row?.reply);
  }
  async cancel(iq: string, run: string, a: StaffPrincipal, key: string) {
    this.check();
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: DbReply | null }[]>`
   SELECT m46.cancel_extraction(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid) AS reply`,
    );
    return unwrap(row?.reply).data;
  }
  async match(
    iq: string,
    run: string,
    a: StaffPrincipal,
    key: string,
    command: MatchCommand,
  ) {
    this.check();
    const cmd = JSON.stringify(command);
    const reply = await this.safe(() =>
      this.db.$transaction(
        async (tx) => {
          // Bounds apply while authority, run head and selected catalog rows are locked.
          await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
          await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
          const [first] = await tx.$queryRaw<{ ctx: MatchContext & DbReply }[]>`
    SELECT m46.match_context(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid,${cmd}::jsonb) AS ctx`;
          const ctx = first?.ctx;
          if (!ctx || ctx.error || ctx.replay) return ctx;
          let projection: string | null = null,
            decision: string | null = null;
          try {
            const built = buildMatchProjection(run, key, a.id, ctx, command);
            projection = JSON.stringify(built.projection);
            if (Buffer.byteLength(projection, 'utf8') > 16 * 1024 * 1024)
              projection = null;
            decision = built.decision ? JSON.stringify(built.decision) : null;
          } catch {
            // Let the same scoped SQL writer retain a sanitized denied command;
            // never materialize an invalid staged candidate or throw after a partial write.
          }
          const [saved] = await tx.$queryRaw<{ reply: DbReply | null }[]>`
    SELECT m46.append_match_plan(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${key}::uuid,
     ${cmd}::jsonb,${projection}::jsonb,${decision}::jsonb) AS reply`;
          return saved?.reply;
        },
        { maxWait: 3000, timeout: 14000 },
      ),
    );
    const checked = unwrap(reply);
    return checked.data ?? checked.replay;
  }
  async readCatalogCandidates(
    iq: string,
    run: string,
    plan: string,
    ordinal: number,
    after: string | null,
    take: number,
    a: StaffPrincipal,
  ) {
    this.check();
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: DbReply | null }[]>`
    SELECT m46.read_match_candidates(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${plan}::uuid,${ordinal}::int,${after}::uuid,${take}::int) AS reply`,
    );
    return unwrap(row?.reply);
  }
  async readPlan(
    iq: string,
    run: string,
    plan: string | null,
    a: StaffPrincipal,
    kind: 'HEAD' | 'ROWS' | 'GROUPS',
    ordinal: number | null,
    after: string | null,
    take: number,
  ) {
    this.check();
    const [row] = await this.timed(
      (tx) => tx.$queryRaw<{ reply: DbReply | null }[]>`
   SELECT m46.read_match_plan(${a.id}::uuid,${a.sessionId}::uuid,${a.authVersion}::int,${iq}::uuid,${run}::uuid,${plan}::uuid,${kind}::text,
    ${ordinal}::int,${after}::text,${take}::int) AS reply`,
    );
    return unwrap(row?.reply);
  }
}
