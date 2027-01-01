import {
  Controller,
  Get,
  Inject,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { StaffRequest } from '../identity/request.js';
import { operationalLog } from '../operational-log.js';
import { READINESS_PROBE, type ReadinessProbe } from './dependencies.js';

@Controller('health')
export class HealthController {
  private previous: boolean | undefined;

  constructor(
    @Inject(READINESS_PROBE) private readonly probe: ReadinessProbe,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' as const };
  }

  @Get('ready')
  async ready(@Req() request?: Pick<StaffRequest, 'requestId'>) {
    const checks = await this.probe.check();
    const up = checks.postgres === 'up' && checks.redis === 'up';
    if (up !== this.previous) {
      this.previous = up;
      operationalLog(
        up ? 'READINESS_UP' : 'READINESS_DOWN',
        request?.requestId,
      );
    }
    if (!up) {
      throw new ServiceUnavailableException({ status: 'not_ready', checks });
    }
    return { status: 'ready' as const, checks };
  }
}
