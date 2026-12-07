export interface DependencyHealthStatus {
  status: 'up' | 'down';
  latencyMs: number;
  error?: string;
}

export interface ScrapeFailureMetric {
  provider: string;
  query: string;
  error: string;
}

export interface ScrapeExecutionStats {
  durationMs: number;
  byProvider: Record<string, number>;
  failures: ScrapeFailureMetric[];
}

export interface PipelineExecutionMetrics {
  startedAt: string;
  finishedAt: string;
  totalDurationMs: number;
  scraping: {
    durationMs: number;
    rawCount: number;
    byProvider: Record<string, number>;
    failures: ScrapeFailureMetric[];
  };
  deduplication: {
    duplicatesRemoved: number;
    uniqueCandidates: number;
  };
  classification: {
    provider: string;
    durationMs: number;
    evaluatedCount: number;
    approvedCount: number;
    exhausted: boolean;
  };
  persistence?: {
    savedCount: number;
    whatsappNotified: boolean;
  };
  errors: string[];
}

export interface HealthCheckResponseDto {
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  dependencies: {
    postgres: DependencyHealthStatus;
  };
  lastRunMetrics?: PipelineExecutionMetrics | null;
}
