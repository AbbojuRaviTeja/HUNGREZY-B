import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorResult,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import { AppCache } from '../cache/app-cache.service.js';
import { Public } from '../common/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MlClient } from '../recommendations/ml.client.js';

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaIndicator: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    private readonly cache: AppCache,
    private readonly ml: MlClient,
  ) {}

  /** Liveness: the process is up. No dependencies checked. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /**
   * Readiness: the app can serve traffic. Only the database is required (503
   * when it is down). The cache and the ML service are reported but never
   * fail readiness: without the cache requests run at database speed, and
   * without the ML service recommendations fall back to popularity. Their
   * state is "up" with degraded: true, so a dashboard can still alert on it.
   */
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () =>
        this.prismaIndicator.pingCheck('database', this.prisma, {
          timeout: 1500,
        }),
      () => this.cacheCheck(),
      () => this.mlCheck(),
    ]);
  }

  private async cacheCheck(): Promise<HealthIndicatorResult> {
    const ok = await this.cache.ping();
    const status = this.cache.status();
    return {
      cache: {
        status: 'up',
        backend: status.backend,
        degraded: !ok,
        ...(ok ? {} : { lastError: status.lastError }),
      },
    };
  }

  private async mlCheck(): Promise<HealthIndicatorResult> {
    const circuit = this.ml.circuit();
    const ready = await this.ml.health();
    const detail = ready.detail as { model_version?: unknown } | undefined;
    return {
      ml: {
        status: 'up',
        degraded: !ready.up || circuit.state === 'open',
        circuit: circuit.state,
        ...(typeof detail?.model_version === 'string' && {
          modelVersion: detail.model_version,
        }),
      },
    };
  }
}
