import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { HealthCheckResponseDto } from './interfaces/health/health.interface';
import { JobHistoryRepository } from './repositories/job-history.repository';
import { TaskService } from './services/task-service/task-service.service';

@Injectable()
export class AppService {
  constructor(
    @Optional() private readonly historyRepository?: JobHistoryRepository,
    @Optional() private readonly taskService?: TaskService,
  ) {}

  getHello(): string {
    return 'Hello World!';
  }

  async getHealth(): Promise<HealthCheckResponseDto> {
    const pgCheck = this.historyRepository?.ping
      ? await this.historyRepository.ping()
      : { ok: false, latencyMs: 0, error: 'JobHistoryRepository indisponível.' };

    const payload: HealthCheckResponseDto = {
      status: pgCheck.ok ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      dependencies: {
        postgres: {
          status: pgCheck.ok ? 'up' : 'down',
          latencyMs: pgCheck.latencyMs,
          ...(pgCheck.error ? { error: pgCheck.error } : {}),
        },
      },
      lastRunMetrics: this.taskService?.getLastRunMetrics?.() ?? null,
    };

    if (!pgCheck.ok) {
      throw new ServiceUnavailableException(payload);
    }

    return payload;
  }
}
