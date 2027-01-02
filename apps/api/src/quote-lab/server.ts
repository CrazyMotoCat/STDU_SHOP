import 'reflect-metadata';
import {
  Body,
  Catch,
  Controller,
  Get,
  HttpException,
  Inject,
  Module,
  Param,
  Post,
  Put,
  Req,
  Res,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import {
  approveTechnical,
  createEmptyState,
  getPublicRevision,
  hasApprovedTechnical,
  QuoteLabError,
  recordFeedback,
  revokeAccess,
} from './domain.js';
import { createLabFixture } from './fixture.js';
import {
  claimNotification,
  completeNotification,
  enqueueIssuedNotifications,
  notificationViews,
} from './notification-outbox.js';
import {
  LabNotificationReceiver,
  LabNotificationReceiverError,
  notificationPayloadDigest,
} from './notification-receiver.js';
import {
  approveSelectedDraft,
  issueSelectedAccess,
  procurementStaffView,
  recordProcurementSelection,
  replaceSelectedRevision,
  saveSelectedDraft,
} from './procurement-commands.js';
import { renderQuotePdf } from './pdf.js';
import { PUBLIC_QUOTE_JS, renderPublicQuoteHtml } from './projection.js';
import { QuoteLabStore } from './store.js';
import type {
  LabActor,
  LabDraftInput,
  LabFeedbackInput,
  LabFixture,
  LabPart,
  LabPresentation,
  LabRole,
} from './types.js';
import { STAFF_CSS, STAFF_HTML, STAFF_JS } from './ui.js';

const RUNTIME = Symbol('QUOTE_LAB_RUNTIME');
const MAX_KEY_LENGTH = 128;
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

function fail(status: number, code: string): never {
  throw new HttpException({ code }, status);
}
function object(
  value: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(400, 'INVALID_INPUT');
  const obj = value as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(obj, key)) ||
    Object.keys(obj).some(
      (key) => !required.includes(key) && !optional.includes(key),
    )
  )
    fail(400, 'INVALID_INPUT');
  return obj;
}
function string(value: unknown, max = 128): string {
  if (typeof value !== 'string' || value.length > max)
    fail(400, 'INVALID_INPUT');
  return value;
}
function id(value: unknown): string {
  const result = string(value);
  if (!ID_PATTERN.test(result)) fail(400, 'INVALID_INPUT');
  return result;
}
function ids(value: unknown, allowEmpty = false): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    (!allowEmpty && !value.length)
  )
    fail(400, 'INVALID_INPUT');
  return value.map(id);
}
function version(value: unknown, min = 1): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < min ||
    (value as number) > 1_000_000
  )
    fail(400, 'INVALID_INPUT');
  return value as number;
}
function draftInput(value: unknown): {
  input: LabDraftInput;
  procurementSelectionId: string;
} {
  const obj = object(value, [
    'sellerId',
    'expiresAt',
    'presentation',
    'detailSectionIds',
    'parts',
    'terms',
    'predecessorRevisionId',
    'procurementSelectionId',
  ]);
  if (
    !['LINE', 'SUMMARY', 'MIXED'].includes(string(obj.presentation)) ||
    !Array.isArray(obj.parts) ||
    obj.parts.length < 1 ||
    obj.parts.length > 32
  )
    fail(400, 'INVALID_INPUT');
  const parts: LabPart[] = obj.parts.map((value) => {
    const part = object(value, ['id', 'sectionIds']);
    return { id: id(part.id), sectionIds: ids(part.sectionIds) };
  });
  return {
    procurementSelectionId: id(obj.procurementSelectionId),
    input: {
      sellerId: id(obj.sellerId),
      expiresAt: string(obj.expiresAt, 64),
      presentation: obj.presentation as LabPresentation,
      detailSectionIds: ids(obj.detailSectionIds, true),
      parts,
      terms: string(obj.terms, 4096),
      predecessorRevisionId:
        obj.predecessorRevisionId === null
          ? null
          : id(obj.predecessorRevisionId),
    },
  };
}
function feedbackInput(value: unknown): LabFeedbackInput {
  const obj = object(value, ['eventId', 'kind'], ['message']);
  if (obj.kind !== 'INTEREST' && obj.kind !== 'REVISION_REQUESTED')
    fail(400, 'INVALID_INPUT');
  return {
    eventId: id(obj.eventId),
    kind: obj.kind,
    ...(obj.message === undefined
      ? {}
      : { message: string(obj.message, 1000) }),
  };
}
function tokenHash(value: string): string {
  if (!TOKEN_PATTERN.test(value)) fail(404, 'ACCESS_INACTIVE');
  return hash(value);
}

type Options = {
  dbPath: string;
  engineerKey: string;
  managerKey: string;
  clock?: () => Date;
  mockNotificationReceiver?: LabNotificationReceiver;
};
class Runtime {
  readonly fixture: LabFixture = createLabFixture();
  readonly store: QuoteLabStore;
  readonly keyHashes: Record<LabRole, string>;
  readonly clock: () => Date;
  pdfJobs = 0;
  readonly mockNotificationReceiver?: LabNotificationReceiver;
  constructor(options: Options) {
    if (
      !KEY_PATTERN.test(options.engineerKey) ||
      !KEY_PATTERN.test(options.managerKey) ||
      options.engineerKey === options.managerKey
    )
      throw new Error('LAB_KEYS_INVALID');
    this.keyHashes = {
      ENGINEER: hash(options.engineerKey),
      MANAGER: hash(options.managerKey),
    };
    this.clock = options.clock ?? (() => new Date());
    if (
      options.mockNotificationReceiver !== undefined &&
      !(options.mockNotificationReceiver instanceof LabNotificationReceiver)
    )
      throw new Error('LAB_RECEIVER_INVALID');
    if (options.mockNotificationReceiver)
      this.mockNotificationReceiver = options.mockNotificationReceiver;
    this.store = new QuoteLabStore(options.dbPath, createEmptyState);
  }
  now(): string {
    return this.clock().toISOString();
  }
  actor(req: Request, role?: LabRole): LabActor {
    const header = req.headers.authorization;
    const match =
      typeof header === 'string' && header.length <= MAX_KEY_LENGTH + 7
        ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(header)
        : null;
    if (!match || !KEY_PATTERN.test(match[1] ?? ''))
      fail(401, 'UNAUTHENTICATED');
    const candidate = Buffer.from(hash(match[1]!), 'hex');
    const engineer = timingSafeEqual(
      candidate,
      Buffer.from(this.keyHashes.ENGINEER, 'hex'),
    );
    const manager = timingSafeEqual(
      candidate,
      Buffer.from(this.keyHashes.MANAGER, 'hex'),
    );
    const actual: LabRole | null = engineer
      ? 'ENGINEER'
      : manager
        ? 'MANAGER'
        : null;
    if (!actual) fail(401, 'UNAUTHENTICATED');
    if (role && role !== actual) fail(403, 'FORBIDDEN');
    return {
      role: actual,
      id: actual === 'ENGINEER' ? 'test-engineer' : 'test-manager',
    };
  }
  publicQuote(token: string) {
    return getPublicRevision(this.store.read(), tokenHash(token), this.now());
  }
}

function sendPdf(res: Response, content: Buffer, number: number): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="quote-v${number}.pdf"`,
  );
  res.send(content);
}

@Controller()
class QuoteLabController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}

  @Get()
  home(@Res() res: Response) {
    res.type('html').send(STAFF_HTML);
  }
  @Get('quote-lab-staff.js')
  staffJs(@Res() res: Response) {
    res.type('application/javascript').send(STAFF_JS);
  }
  @Get('quote-lab-public.js')
  publicJs(@Res() res: Response) {
    res.type('application/javascript').send(PUBLIC_QUOTE_JS);
  }
  @Get('quote-lab.css')
  css(@Res() res: Response) {
    res.type('text/css').send(STAFF_CSS);
  }

  @Get('api/staff/basis')
  basis(@Req() req: Request, @Res() res: Response) {
    this.runtime.actor(req);
    res.json({
      approved: hasApprovedTechnical(
        this.runtime.store.read(),
        this.runtime.fixture,
      ),
    });
  }
  @Post('api/staff/basis/approve')
  approveBasis(
    @Req() req: Request,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'ENGINEER');
    object(body, []);
    this.runtime.store.change((state) =>
      approveTechnical(state, this.runtime.fixture, actor, this.runtime.now()),
    );
    res.status(200).json({ approved: true });
  }
  @Get('api/staff/state')
  staffState(@Req() req: Request, @Res() res: Response) {
    const actor = this.runtime.actor(req, 'MANAGER');
    const state = this.runtime.store.read();
    res.json({
      ...procurementStaffView(
        state,
        this.runtime.fixture,
        actor,
        this.runtime.now(),
      ),
      basisApproved: hasApprovedTechnical(state, this.runtime.fixture),
      state: {
        ...state,
        accesses: state.accesses.map(
          ({ id, revisionId, partIds, issuedAt, revokedAt }) => ({
            id,
            revisionId,
            partIds,
            issuedAt,
            revokedAt,
          }),
        ),
      },
    });
  }
  @Post('api/staff/procurement/select')
  selectProcurement(
    @Req() req: Request,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER');
    const data = object(body, [
      'sellerId',
      'expectedVersion',
      'offerRevisionId',
      'reason',
    ]);
    const result = this.runtime.store.change((state) =>
      recordProcurementSelection(
        state,
        this.runtime.fixture,
        id(data.sellerId),
        version(data.expectedVersion, 0),
        {
          offerRevisionId: id(data.offerRevisionId),
          reason: string(data.reason, 256),
        },
        actor,
        this.runtime.now(),
      ),
    );
    res.status(201).json(result);
  }
  @Post('api/staff/drafts')
  create(@Req() req: Request, @Body() body: unknown, @Res() res: Response) {
    const actor = this.runtime.actor(req, 'MANAGER'),
      { input, procurementSelectionId } = draftInput(body);
    const result = this.runtime.store.change((state) =>
      saveSelectedDraft(
        state,
        this.runtime.fixture,
        input,
        procurementSelectionId,
        actor,
        this.runtime.now(),
      ),
    );
    res.status(201).json(result);
  }
  @Put('api/staff/drafts/:id')
  update(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER');
    const obj = object(body, ['expectedVersion', 'input']);
    const { input, procurementSelectionId } = draftInput(obj.input);
    const result = this.runtime.store.change((state) =>
      saveSelectedDraft(
        state,
        this.runtime.fixture,
        input,
        procurementSelectionId,
        actor,
        this.runtime.now(),
        { id: id(rawId), expectedVersion: version(obj.expectedVersion) },
      ),
    );
    res.json(result);
  }
  @Post('api/staff/drafts/:id/approve')
  approve(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER'),
      obj = object(body, ['expectedVersion']);
    const result = this.runtime.store.change((state) =>
      approveSelectedDraft(
        state,
        this.runtime.fixture,
        id(rawId),
        version(obj.expectedVersion),
        actor,
        this.runtime.now(),
      ),
    );
    res.status(201).json(result);
  }
  @Post('api/staff/revisions/:id/issue')
  async issue(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER'),
      revisionId = id(rawId);
    const partIds = ids(object(body, ['partIds']).partIds, true);
    const token = randomBytes(32).toString('base64url'),
      tokenHash = hash(token);
    const preflight = this.runtime.store.read();
    issueSelectedAccess(
      preflight,
      revisionId,
      tokenHash,
      partIds,
      actor,
      this.runtime.now(),
    );
    const revision = preflight.revisions.find((item) => item.id === revisionId);
    if (!revision) fail(404, 'NOT_FOUND');
    let pdf = this.runtime.store.getPdf(revisionId);
    if (!pdf) {
      if (this.runtime.pdfJobs >= 2) fail(409, 'PDF_BUSY');
      this.runtime.pdfJobs++;
      try {
        pdf = await renderQuotePdf(revision.publicQuote);
      } finally {
        this.runtime.pdfJobs--;
      }
    }
    const content = pdf;
    const access = this.runtime.store.change((state) => {
      const result = issueSelectedAccess(
        state,
        revisionId,
        tokenHash,
        partIds,
        actor,
        this.runtime.now(),
      );
      this.runtime.store.putPdfOnce(revisionId, content);
      enqueueIssuedNotifications(state, result, actor);
      return result;
    });
    res
      .status(201)
      .json({ accessId: access.id, token, path: '/quote/' + token });
  }
  @Get('api/staff/notifications')
  notifications(@Req() req: Request, @Res() res: Response) {
    const actor = this.runtime.actor(req, 'MANAGER');
    res.json({
      events: notificationViews(
        this.runtime.store.read(),
        actor,
        this.runtime.now(),
      ),
    });
  }
  @Post('api/staff/notifications/:id/attempt')
  attemptNotification(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER'),
      eventId = id(rawId);
    object(body, []);
    const receiver = this.runtime.mockNotificationReceiver;
    if (!receiver) fail(503, 'NOTIFICATION_RECEIVER_DISABLED');
    const claim = this.runtime.store.change((state) =>
      claimNotification(state, eventId, actor, this.runtime.now()),
    );
    if (claim.kind === 'DELIVERED') {
      res.status(200).json(claim.view);
      return;
    }
    if (claim.kind === 'EXHAUSTED') fail(409, 'CONFLICT');
    // No receiver call is ever part of an issuance transaction. First persist
    // the lease, then commit independently to the explicitly injected local mock.
    let result: Parameters<typeof completeNotification>[5];
    try {
      const ack = receiver.receive(claim.event);
      result =
        ack.eventId === eventId &&
        ack.payloadDigest === notificationPayloadDigest(claim.event)
          ? { outcome: 'ACCEPTED', ack }
          : { outcome: 'ACK_UNKNOWN' };
    } catch (error) {
      result =
        error instanceof LabNotificationReceiverError &&
        error.code === 'UNAVAILABLE'
          ? { outcome: 'UNAVAILABLE' }
          : { outcome: 'ACK_UNKNOWN' };
    }
    const delivered = this.runtime.store.change((state) =>
      completeNotification(
        state,
        eventId,
        claim.attemptNumber,
        actor,
        this.runtime.now(),
        result,
      ),
    );
    if (result.outcome === 'UNAVAILABLE') fail(503, 'NOTIFICATION_UNAVAILABLE');
    if (result.outcome === 'ACK_UNKNOWN') fail(503, 'NOTIFICATION_ACK_UNKNOWN');
    res.status(200).json(delivered);
  }
  @Post('api/staff/revisions/:id/replace')
  replace(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER'),
      obj = object(body, ['previousRevisionId']);
    const result = this.runtime.store.change((state) =>
      replaceSelectedRevision(
        state,
        id(rawId),
        id(obj.previousRevisionId),
        actor,
        this.runtime.now(),
      ),
    );
    res.status(200).json(result);
  }
  @Post('api/staff/revisions/:id/revoke')
  revoke(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const actor = this.runtime.actor(req, 'MANAGER');
    object(body, []);
    const count = this.runtime.store.change((state) =>
      revokeAccess(state, id(rawId), actor, this.runtime.now()),
    );
    res.status(200).json({ revoked: count });
  }
  @Get('api/staff/revisions/:id/pdf')
  staffPdf(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Res() res: Response,
  ) {
    this.runtime.actor(req, 'MANAGER');
    const revision = this.runtime.store
      .read()
      .revisions.find((item) => item.id === id(rawId));
    if (!revision) fail(404, 'NOT_FOUND');
    const pdf = this.runtime.store.getPdf(revision.id);
    if (!pdf) fail(404, 'NOT_FOUND');
    sendPdf(res, pdf, revision.number);
  }
  @Get('api/public/quotes/:token')
  publicJson(@Param('token') token: string, @Res() res: Response) {
    res.json(this.runtime.publicQuote(token));
  }
  @Get('quote/:token')
  publicPage(@Param('token') token: string, @Res() res: Response) {
    res
      .type('html')
      .send(renderPublicQuoteHtml(this.runtime.publicQuote(token)));
  }
  @Get('quote/:token/pdf')
  publicPdf(@Param('token') token: string, @Res() res: Response) {
    const quote = this.runtime.publicQuote(token),
      pdf = this.runtime.store.getPdf(quote.revisionId);
    if (!pdf) fail(404, 'ACCESS_INACTIVE');
    sendPdf(res, pdf, quote.revisionNo);
  }
  @Post('api/public/quotes/:token/feedback')
  feedback(
    @Param('token') token: string,
    @Body() body: unknown,
    @Res() res: Response,
  ) {
    const input = feedbackInput(body),
      digest = tokenHash(token);
    const receipt = this.runtime.store.change((state) =>
      recordFeedback(state, digest, input, this.runtime.now()),
    );
    res.status(200).json(receipt);
  }
}

@Catch()
class LabExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof QuoteLabError) {
      const codes: Record<string, number> = {
        INVALID_INPUT: 400,
        FORBIDDEN: 403,
        NOT_FOUND: 404,
        CONFLICT: 409,
        ACCESS_INACTIVE: 404,
      };
      res
        .status(codes[error.code] ?? 500)
        .json({ code: codes[error.code] ? error.code : 'INTERNAL_ERROR' });
      return;
    }
    if (error instanceof HttpException) {
      const response = error.getResponse();
      const code =
        typeof response === 'object' &&
        response &&
        'code' in response &&
        typeof response.code === 'string'
          ? response.code
          : 'REQUEST_FAILED';
      res.status(error.getStatus()).json({ code });
      return;
    }
    res.status(500).json({ code: 'INTERNAL_ERROR' });
  }
}

@Module({})
class QuoteLabModule {}

/** Explicit test-only application. It is not imported by the production AppModule. */
export async function createQuoteLabApp(options: Options) {
  const runtime = new Runtime(options);
  try {
    const app = await NestFactory.create(
      {
        module: QuoteLabModule,
        controllers: [QuoteLabController],
        providers: [{ provide: RUNTIME, useValue: runtime }],
      },
      { bodyParser: false, logger: false, abortOnError: false },
    );
    app.getHttpAdapter().getInstance().disable('x-powered-by');
    let rateBucket = Math.floor(Date.now() / 60_000);
    let rateCount = 0;
    app.use((req: Request, res: Response, next: NextFunction) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
          "connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
      const port = req.socket.localPort;
      const host = req.headers.host?.toLowerCase();
      const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      if (port === 80) {
        allowedHosts.add('127.0.0.1');
        allowedHosts.add('localhost');
      }
      if (!host || !allowedHosts.has(host)) {
        res.status(403).json({ code: 'HOST_DENIED' });
        return;
      }
      // Bounded loopback rate limit, including invalid token guesses.
      const bucket = Math.floor(Date.now() / 60_000);
      if (rateBucket !== bucket) {
        rateBucket = bucket;
        rateCount = 0;
      }
      if (++rateCount > 300) {
        res.status(429).json({ code: 'RATE_LIMITED' });
        return;
      }
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const origin = req.headers.origin;
        if (
          (origin && origin !== 'http://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site'
        ) {
          res.status(403).json({ code: 'ORIGIN_DENIED' });
          return;
        }
        if (!req.is('application/json')) {
          res.status(415).json({ code: 'JSON_REQUIRED' });
          return;
        }
      }
      next();
    });
    app.use(express.json({ limit: '32kb', strict: true }));
    app.use(
      (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (error) res.status(400).json({ code: 'INVALID_JSON' });
        else _next();
      },
    );
    app.useGlobalFilters(new LabExceptionFilter());
    await app.init();
    return {
      app,
      async close() {
        try {
          await app.close();
        } finally {
          runtime.store.close();
        }
      },
    };
  } catch (error) {
    runtime.store.close();
    throw error;
  }
}
