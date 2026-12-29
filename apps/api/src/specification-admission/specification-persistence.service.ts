import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import type { SourceExtraction } from '../specifications/specification-match-types.js';
import { SpecificationAdmissionService } from './admission.service.js';
import { SpecificationProcessingBroker } from './processing-broker.js';
import { isolatedM46, localM46Database } from './profile.js';
import { extractPersistableCandidates } from './specification-parser.js';

export interface ExtractionRunReceipt {
  runId: string;
  documentId: string;
  state:
    | 'COMPLETE'
    | 'NEEDS_MANUAL_REVIEW'
    | 'IN_PROGRESS'
    | 'FAILED'
    | 'CANCELLED'
    | 'REVOKED'
    | 'EXPIRED';
  candidateCount: number;
  result: SourceExtraction | null;
}
interface StartRun {
  runId: string;
  created: boolean;
  grantId: string | null;
}
const complete = (r: ExtractionRunReceipt) =>
  r.state === 'COMPLETE' || r.state === 'NEEDS_MANUAL_REVIEW';

/** No controller in .2; only callable by trusted Nest code with an actual
 * authenticated StaffPrincipal. The DB, never cached permissionCodes or a
 * caller-provided extraction/receipt, decides current scope. */
@Injectable()
export class SpecificationPersistenceService {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    private readonly broker: SpecificationProcessingBroker,
    private readonly grants: SpecificationAdmissionService,
  ) {}
  private checkEnvironment() {
    if (!isolatedM46()) throw new StaffError('NOT_FOUND');
    try {
      localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  private async dbResult<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch {
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  async inspect(
    inquiryId: string,
    runId: string,
    actor: StaffPrincipal,
  ): Promise<ExtractionRunReceipt> {
    this.checkEnvironment();
    const [row] = await this.dbResult(
      () => this.db.$queryRaw<{ receipt: ExtractionRunReceipt | null }[]>`
      SELECT m46.inspect_extraction(${actor.id}::uuid,${actor.sessionId}::uuid,${actor.authVersion}::integer,
      ${inquiryId}::uuid,${runId}::uuid) AS receipt`,
    );
    if (!row?.receipt) throw new StaffError('NOT_FOUND');
    return row.receipt;
  }
  async extract(
    inquiryId: string,
    documentId: string,
    actor: StaffPrincipal,
    requestId: string,
    signal: AbortSignal,
    expectedInquiryVersion?: number,
  ): Promise<ExtractionRunReceipt> {
    this.checkEnvironment();
    if (signal.aborted) throw new StaffError('INVALID_STATE_TRANSITION');
    const [row] = await this.dbResult(() =>
      expectedInquiryVersion === undefined
        ? this.db.$queryRaw<{ start: StartRun | null }[]>`
        SELECT m46.start_extraction(${actor.id}::uuid,${actor.sessionId}::uuid,${actor.authVersion}::integer,
        ${inquiryId}::uuid,${documentId}::uuid,${requestId}::uuid) AS start`
        : this.db.$transaction(
            async (tx) => {
              await tx.$executeRaw`SET LOCAL lock_timeout='1700ms'`;
              await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
              return tx.$queryRaw<
                { start: StartRun | { error: string } | null }[]
              >`
        SELECT m46.start_extraction_command(${actor.id}::uuid,${actor.sessionId}::uuid,${actor.authVersion}::integer,
        ${inquiryId}::uuid,${documentId}::uuid,${requestId}::uuid,${expectedInquiryVersion}::integer) AS start`;
            },
            { maxWait: 3000, timeout: 9000 },
          ),
    );
    const value = row?.start;
    if (value && 'error' in value)
      throw new StaffError(
        value.error === 'VERSION_CONFLICT' ? 'VERSION_CONFLICT' : 'NOT_FOUND',
      );
    const start = value;
    if (!start) throw new StaffError('NOT_FOUND');
    if (!start.created) {
      const current = await this.inspect(inquiryId, start.runId, actor);
      if (!complete(current)) throw new StaffError('INVALID_STATE_TRANSITION');
      return current;
    }
    if (!start.grantId) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    try {
      await this.broker.withExtraction(
        start.grantId,
        signal,
        async (bytes, source, abort) => {
          // Independent source exact ID check before the private parser call.
          if (
            source.documentId !== documentId ||
            source.inquiryId !== inquiryId
          )
            throw new Error('SPECIFICATION_PROCESSING_NOT_AUTHORIZED');
          return extractPersistableCandidates(
            start.runId,
            bytes,
            source,
            abort,
          );
        },
      );
    } catch {
      // If the local broker never acquired the grant, close the abandoned
      // issued attempt where this actor still has authority. If a transaction
      // already committed or the actor lost scope, revoke safely does nothing.
      await this.grants
        .revoke(inquiryId, start.grantId, actor, randomUUID())
        .catch(() => undefined);
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
    // Read through current RBAC after the transaction; no staged in-memory
    // result is sent as if it were the durable consistency/source receipt.
    const committed = await this.inspect(inquiryId, start.runId, actor);
    if (!complete(committed)) throw new StaffError('DEPENDENCY_UNAVAILABLE');
    return committed;
  }
}
