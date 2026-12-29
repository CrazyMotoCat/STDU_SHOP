import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import { isolatedM46, localM46Database } from './profile.js';

/** Commands receive the server-authenticated staff principal, never actor data from a DTO.
 * Receipt IDs cannot open files, be exchanged for a download, or be used as staff authorization. */
@Injectable()
export class SpecificationAdmissionService {
  constructor(@Inject(DATABASE) private readonly db: PrismaDatabase) {}
  private checkEnvironment() {
    if (!isolatedM46()) throw new StaffError('NOT_FOUND');
    localM46Database(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
  }
  async issue(
    inquiryId: string,
    documentId: string,
    actor: StaffPrincipal,
    requestId: string,
  ): Promise<string> {
    this.checkEnvironment();
    const [row] = await this.db.$queryRaw<{ id: string | null }[]>`
      SELECT m46.issue(${actor.id}::uuid,${actor.sessionId}::uuid,${actor.authVersion}::integer,
        ${inquiryId}::uuid,${documentId}::uuid,${requestId}::uuid) AS id`;
    if (!row?.id) throw new StaffError('NOT_FOUND');
    return row.id;
  }
  async revoke(
    inquiryId: string,
    grantId: string,
    actor: StaffPrincipal,
    requestId: string,
  ): Promise<void> {
    this.checkEnvironment();
    const [row] = await this.db.$queryRaw<{ ok: boolean }[]>`
      SELECT m46.revoke(${actor.id}::uuid,${actor.sessionId}::uuid,${actor.authVersion}::integer,
        ${inquiryId}::uuid,${grantId}::uuid,${requestId}::uuid) AS ok`;
    if (row?.ok !== true) throw new StaffError('NOT_FOUND');
  }
}
