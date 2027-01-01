import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { waitWithAbort } from '../inquiries/response-lifecycle.js';
import { PrivateFileStorage } from '../storage/private-file-storage.js';
import type { SourceExtraction } from '../specifications/specification-match-types.js';
import {
  isolatedPdfExtraction,
  localM46Database,
  PROCESS_POLICY,
} from './profile.js';

import { collectVerifiedSource } from './processing-broker.js';
import {
  PDF_TEXT_PROFILE,
  expectedSealedPdfExtraction,
  type PdfVerifiedSource,
} from './pdf-candidate-verification.js';
type Action =
  'CLAIM' | 'OPEN' | 'DISPATCH' | 'FINISH' | 'CANCEL' | 'FAIL' | 'CHECK';
interface Step {
  ok: boolean;
  budget_ms: number | null;
  storage_key: string | null;
  document_id: string | null;
  inquiry_id: string | null;
  sha: Buffer | null;
  size_bytes: string | null;
  mime: string | null;
  profile: string | null;
}
const denied = () => new Error('SPECIFICATION_PROCESSING_NOT_AUTHORIZED');

/** Dedicated isolated PDF broker, with no public controller or old CSV credential. */
@Injectable()
export class PdfSpecificationProcessingBroker implements OnApplicationShutdown {
  private pool?: Pool;
  private active?: AbortController;
  constructor(private readonly storage: PrivateFileStorage) {}
  private connection() {
    if (!isolatedPdfExtraction()) throw denied();
    const url = localM46Database(
      process.env.M46_PDF_PROCESSOR_DATABASE_URL,
      'stdu_m46_pdf_processor_test',
    );
    if (!this.pool) {
      this.pool = new Pool({
        connectionString: url.href,
        max: 3,
        connectionTimeoutMillis: 1500,
        idleTimeoutMillis: 1000,
        statement_timeout: 2500,
        query_timeout: 3200,
        application_name: 'm46-pdf-processing-broker',
      });
      this.pool.on('error', () => this.active?.abort(denied()));
    }
    return this.pool;
  }
  private async transition<T>(
    gid: string,
    tok: Buffer,
    op: Action,
    request: string,
    run?: (row: Step, client: PoolClient) => Promise<T>,
    commitSignal?: AbortSignal,
  ): Promise<T | undefined> {
    const client = await this.connection().connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const identity = await client.query<{ safe: boolean }>(`SELECT
        current_database()='stdu_m46_isolated' AND session_user=current_user AND current_user='stdu_m46_pdf_processor_test'
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND pg_has_role(current_user,'stdu_m46_pdf_processor','USAGE')
        AND NOT pg_has_role(current_user,'stdu_m46_pdf_processor','SET')
        AND NOT pg_has_role(current_user,'stdu_m46_processor','MEMBER')
        AND NOT pg_has_role(current_user,'stdu_scan_worker','MEMBER')
        AND NOT pg_has_role(current_user,'stdu_m46_pdf_positive_raw','MEMBER')
        AND NOT pg_has_role(current_user,'stdu_m46_pdf_positive_verifier','MEMBER')
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles granted ON granted.oid=m.roleid WHERE m.member=r.oid AND granted.rolname <> 'stdu_m46_pdf_processor')
        AND has_function_privilege(current_user,'m46.pdf_step_extraction(uuid,bytea,text,uuid)','EXECUTE')
        AND has_function_privilege(current_user,'m46.pdf_store_extraction(uuid,bytea,uuid,jsonb)','EXECUTE')
        AND NOT has_function_privilege(current_user,'m46.step_extraction(uuid,bytea,text,uuid)','EXECUTE')
        AND NOT has_function_privilege(current_user,'m46.store_extraction(uuid,bytea,uuid,jsonb)','EXECUTE')
        AND NOT has_function_privilege(current_user,'m46.pdf_positive_read_authorized(uuid,integer,bytea)','EXECUTE')
        AND NOT has_function_privilege(current_user,'m46.pdf_start_extraction(uuid,uuid,integer,uuid,uuid,uuid,integer)','EXECUTE')
        AND NOT has_function_privilege(current_user,'m46.issue(uuid,uuid,integer,uuid,uuid,uuid)','EXECUTE')
        AND NOT has_table_privilege(current_user,'m46.pdf_extraction_binding','SELECT,INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege(current_user,'m46.processing_grant','INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege(current_user,'public.inquiry_source_document','SELECT,UPDATE')
        AS safe FROM pg_roles r WHERE r.rolname=current_user`);
      if (identity.rows[0]?.safe !== true) throw denied();

      await client.query("SET LOCAL lock_timeout='1700ms'");
      await client.query(
        "SET LOCAL idle_in_transaction_session_timeout='4500ms'",
      );
      const perform = async (action: Action) => {
        const start = performance.now();
        const { rows } = await client.query<Step>(
          'SELECT * FROM m46.pdf_step_extraction($1::uuid,$2::bytea,$3::text,$4::uuid)',
          [gid, tok, action, request],
        );
        const row = rows[0];
        if (rows.length !== 1 || !row?.ok) return;
        if (action !== 'CANCEL' && action !== 'FAIL') {
          const left = Math.floor(
            (row.budget_ms ?? 0) - (performance.now() - start),
          );
          if (left < 1) throw denied();
          row.budget_ms = left;
        }
        return row;
      };
      // Future persistence and the final current-authority check are a single
      // transaction. Never mark COMPLETE before the staged writes have finished.
      const first = await perform(op === 'FINISH' ? 'CHECK' : op);
      if (!first) {
        await client.query('COMMIT');
        throw denied();
      }
      const runSignal = AbortSignal.timeout(op === 'FINISH' ? 3500 : 3600);
      let result: T | undefined;
      if (run) {
        try {
          result = await waitWithAbort(run(first, client), runSignal);
        } catch (error) {
          if (runSignal.aborted) {
            discard = true;
          }
          throw error;
        }
      }
      if (op === 'FINISH' && !(await perform('FINISH'))) throw denied();
      commitSignal?.throwIfAborted();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (!discard)
        await client.query('ROLLBACK').catch(() => {
          discard = true;
        });
      throw error;
    } finally {
      client.release(discard);
    }
  }
  async withExtraction(
    grantId: string,
    external: AbortSignal,
    dispatch: (
      bytes: Buffer,
      source: PdfVerifiedSource,
      signal: AbortSignal,
    ) => Promise<SourceExtraction>,
  ): Promise<void> {
    if (this.active) throw new Error('SPECIFICATION_PROCESSOR_BUSY');
    const control = new AbortController();
    const signal = AbortSignal.any([
      external,
      control.signal,
      AbortSignal.timeout(25_000),
    ]);
    signal.throwIfAborted();
    this.active = control;
    const token = randomBytes(32),
      req = randomUUID();
    const transition = <R>(
      op: Action,
      run?: (row: Step, client: PoolClient) => Promise<R>,
    ) =>
      this.transition(
        grantId,
        token,
        op,
        req,
        run,
        op === 'FINISH' ? signal : undefined,
      );
    let claimed = false,
      complete = false,
      checking = false,
      staged: Buffer | undefined,
      source: PdfVerifiedSource | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      await transition('CLAIM');
      claimed = true;
      // OPEN audits and commits before touching the filesystem. CHECK holds the
      // source/permission/lease locks across the bounded private staging pass.
      let descriptor: Step | undefined;
      await transition('OPEN', async (row) => {
        descriptor = row;
      });
      const desc = descriptor as Step | undefined;
      if (
        !desc?.storage_key ||
        !desc.document_id ||
        !desc.inquiry_id ||
        desc.mime !== 'application/pdf' ||
        desc.profile !== PDF_TEXT_PROFILE ||
        !Buffer.isBuffer(desc.sha)
      )
        throw denied();
      const size = Number(desc.size_bytes),
        hash = desc.sha,
        key = desc.storage_key;
      if (!Number.isSafeInteger(size) || ![967, 8351].includes(size))
        throw denied();
      // Verify sealed identity independently before opening the private object.
      expectedSealedPdfExtraction(hash.toString('hex'), size);
      source = {
        profile: PDF_TEXT_PROFILE,
        documentId: desc.document_id,
        inquiryId: desc.inquiry_id,
        mime: desc.mime,
        sha256: hash.toString('hex'),
        size,
        policy: PROCESS_POLICY,
      };
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(2800)]);
      await transition('CHECK', async (row) => {
        const authorizedRead = AbortSignal.any([
          readSignal,
          AbortSignal.timeout(row.budget_ms!),
        ]);
        staged = await collectVerifiedSource(
          (s) =>
            this.storage.openInquiryQuarantineForScan(
              key,
              hash,
              BigInt(size),
              s,
            ),
          hash,
          size,
          authorizedRead,
        );
      });
      if (!staged) throw denied();
      // Persist authorization/audit before dispatch. A fresh guarded read below
      // takes the locks again so a revocation between COMMIT and dispatch wins.
      await transition('DISPATCH');
      let result: Promise<SourceExtraction> | undefined;
      await transition('CHECK', async (row) => {
        signal.throwIfAborted();
        const releaseSignal = AbortSignal.any([
          signal,
          AbortSignal.timeout(row.budget_ms!),
        ]);
        result = waitWithAbort(
          Promise.resolve(dispatch(staged!, source!, releaseSignal)),
          releaseSignal,
        );
        void result.catch(() => undefined);
      });
      if (!result) throw denied();
      timer = setInterval(() => {
        if (checking || signal.aborted) return;
        checking = true;
        void transition('CHECK')
          .catch(() => control.abort(denied()))
          .finally(() => {
            checking = false;
          });
      }, 300);
      timer.unref();
      const value = await waitWithAbort<SourceExtraction>(result, signal);
      clearInterval(timer);
      timer = undefined;
      signal.throwIfAborted();
      await transition('FINISH', async (_row, client) => {
        signal.throwIfAborted();
        const payload = JSON.stringify(value);
        if (!payload || Buffer.byteLength(payload, 'utf8') > 65536)
          throw denied();
        const saved = await client.query<{ ok: boolean }>(
          'SELECT m46.pdf_store_extraction($1::uuid,$2::bytea,$3::uuid,$4::jsonb) AS ok',
          [grantId, token, req, payload],
        );
        if (saved.rows[0]?.ok !== true) throw denied();
        signal.throwIfAborted();
      });
      complete = true;
    } catch {
      // Do not leak credentials, raw pg/storage/worker errors, keys, or byte content.
      throw denied();
    } finally {
      control.abort();
      if (timer) clearInterval(timer);
      staged?.fill(0);
      if (claimed && !complete)
        await transition(external.aborted ? 'CANCEL' : 'FAIL').catch(
          () => undefined,
        );
      token.fill(0);
      this.active = undefined;
    }
  }
  async onApplicationShutdown() {
    this.active?.abort();
    await this.pool?.end();
  }
}
