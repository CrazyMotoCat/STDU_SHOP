import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { StaffOperation } from '../identity/authorization.js';
import { StaffError } from '../identity/errors.js';
import {
  CsrfGuard,
  PermissionGuard,
  StaffSessionGuard,
} from '../identity/guards.js';
import type { StaffRequest } from '../identity/request.js';
import { specificationUuid } from './specifications.dto.js';
import { specEnvelope, HANDOFF_REQUEST } from './specifications.openapi.js';
import { handoffCommand, handoffVersion } from './handoff.dto.js';
import { PdfTechnicalHandoffService } from './pdf-technical-handoff.service.js';

function actor(req: StaffRequest) {
  if (!req.staff) throw new StaffError('AUTH_REQUIRED');
  return req.staff;
}
function ids(iq: string, run: string): [string, string] {
  return [specificationUuid(iq, 'inquiryId'), specificationUuid(run, 'runId')];
}
function noQuery(q: Record<string, unknown>) {
  if (Object.keys(q).length !== 0)
    throw new StaffError('VALIDATION_ERROR', [
      { field: 'query', code: 'INVALID' },
    ]);
}
@ApiTags('staff-pdf-extractions-isolated')
@Controller(
  'v1/staff/specifications/inquiries/:inquiryId/pdf-extractions/:runId/engineering',
)
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class StaffPdfTechnicalHandoffController {
  constructor(private readonly handoff: PdfTechnicalHandoffService) {}
  @Post('handoff')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.approve',
    csrf: 'STAFF_BOUND',
    audit: 'specification.handoff.issue',
  })
  @ApiOperation({ operationId: 'issuePdfSpecificationTechnicalHandoff' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    schema: {
      type: 'string',
      pattern: '^"([1-9]|[1-9][0-9]|1[01][0-9]|12[0-8])"$',
    },
  })
  @ApiBody({ schema: HANDOFF_REQUEST })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfTechnicalHandoff') })
  async issue(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Query() q: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    noQuery(q);
    const data = await this.handoff.issue(
      ...ids(iq, run),
      actor(req),
      specificationUuid(key, 'Idempotency-Key'),
      handoffVersion(version),
      handoffCommand(body),
    );
    return { data, meta: { requestId: req.requestId } };
  }
  @Get('handoff')
  @StaffOperation({
    permission: 'specifications.approve',
    csrf: 'NONE',
    audit: 'specification.handoff.read',
  })
  @ApiOperation({ operationId: 'getPdfSpecificationTechnicalHandoff' })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfTechnicalHandoff') })
  async read(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    noQuery(q);
    const data = await this.handoff.read(...ids(iq, run), actor(req));
    return { data, meta: { requestId: req.requestId } };
  }
}
