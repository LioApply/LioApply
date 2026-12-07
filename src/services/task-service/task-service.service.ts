import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { JobConfigService, LIOAPPLY_INSTANCE, type LioApplyInstance } from '@lioapply/core';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import { WhatsappService } from '../whatsapp-service/whatsapp-service.service';
import { JobDigestFormatter } from './job-digest.formatter';
import { EmailSyncService } from '../applications/email-sync.service';
import { ApprovedJobDto } from '../../interfaces/job-digest/job-digest.interface';
import { PipelineExecutionMetrics } from '../../interfaces/health/health.interface';

@Injectable()
export class TaskService {
  private readonly logger = new Logger(TaskService.name);
  private lastRunMetrics: PipelineExecutionMetrics | null = null;

  constructor(
    private readonly whatsappService: WhatsappService,
    private readonly historyRepository: JobHistoryRepository,
    private readonly digestFormatter: JobDigestFormatter,
    @Optional() @Inject(LIOAPPLY_INSTANCE) private readonly lio?: LioApplyInstance,
    @Optional() private readonly emailSyncService?: EmailSyncService,
    @Optional() private readonly configService?: JobConfigService,
  ) {}

  getLastRunMetrics(): PipelineExecutionMetrics | null {
    return this.lastRunMetrics;
  }

  async runScrapeJob(): Promise<ApprovedJobDto[]> {
    if (!this.lio) {
      this.logger.warn('Instância LioApply (LIOAPPLY_INSTANCE) não injetada.');
      return [];
    }

    const startedAt = new Date();
    let pipelineMetrics: PipelineExecutionMetrics | undefined;
    let rawCount = 0;
    let uniqueCount = 0;
    let approvedCount = 0;
    let savedCount = 0;
    let whatsappNotified = false;
    const runErrors: string[] = [];

    try {
      if (this.emailSyncService) {
        await this.emailSyncService.syncInbox().catch((err) => {
          this.logger.warn(
            `⚠️ Sync de e-mail ignorado devido a erro: ${err instanceof Error ? err.message : err}`,
          );
        });
      }

      const existingJobs = await this.historyRepository.getRecentJobs(1000);
      const result = await this.lio.searchAndClassify({ existingJobs });
      const { approvedJobs, classifierExhaustedMessage } = result;
      pipelineMetrics = result.metrics;
      rawCount = result.rawCount;
      uniqueCount = result.uniqueCandidates.length;
      approvedCount = approvedJobs.length;

      if (approvedJobs.length === 0) {
        if (classifierExhaustedMessage) {
          const instanceName = process.env.INSTANCE_NAME;
          const recipientNumber = process.env.WHATSAPP_NUMBER;
          if (instanceName && recipientNumber) {
            try {
              await this.whatsappService.sendMessage({
                instanceName,
                number: recipientNumber,
                text: classifierExhaustedMessage,
                delay: 1000,
              });
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              runErrors.push(`[whatsapp-alert] ${errMsg}`);
              this.logger.warn(`Não foi possível enviar alerta de limite de IA no WhatsApp: ${errMsg}`);
            }
          }
        }
        this.logger.log('Nenhuma nova vaga aprovada passou pelos filtros nesta execução.');
        return [];
      }

      const instanceName = process.env.INSTANCE_NAME;
      const recipientNumber = process.env.WHATSAPP_NUMBER;
      if (!instanceName || !recipientNumber) {
        throw new Error('INSTANCE_NAME e WHATSAPP_NUMBER são obrigatórios para enviar o digest no WhatsApp.');
      }

      const savedRecords =
        (await this.historyRepository.save(
          approvedJobs.map((job) => ({
            url: job.url,
            title: job.title || 'Desenvolvedor',
            company: job.company,
            description: job.description || job.previewText,
          })),
        )) || [];
      savedCount = savedRecords.length;

      const urlToId = new Map(savedRecords.filter((r) => r.url && r.id).map((r) => [r.url, r.id!]));
      for (const job of approvedJobs) {
        const dbId = urlToId.get(job.url);
        if (dbId) job.id = dbId;
      }

      const savedIds = savedRecords.map((r) => r.id).filter((id): id is number => typeof id === 'number');
      try {
        await this.whatsappService.sendMessage({
          instanceName,
          number: recipientNumber,
          text: this.digestFormatter.format(approvedJobs),
          delay: 1500,
        });
        whatsappNotified = true;
      } catch (error) {
        if (savedIds.length > 0 && typeof this.historyRepository.deleteByIds === 'function') {
          await this.historyRepository.deleteByIds(savedIds).catch(() => undefined);
        }
        savedCount = 0;
        throw error;
      }
      return approvedJobs;
    } catch (error) {
      runErrors.push(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      const finishedAt = new Date();
      const summary: PipelineExecutionMetrics = {
        startedAt: pipelineMetrics?.startedAt ?? startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        totalDurationMs: finishedAt.getTime() - startedAt.getTime(),
        scraping: pipelineMetrics?.scraping ?? {
          durationMs: 0,
          rawCount,
          byProvider: {},
          failures: [],
        },
        deduplication: pipelineMetrics?.deduplication ?? {
          duplicatesRemoved: Math.max(0, rawCount - uniqueCount),
          uniqueCandidates: uniqueCount,
        },
        classification: pipelineMetrics?.classification ?? {
          provider: 'unknown',
          durationMs: 0,
          evaluatedCount: uniqueCount,
          approvedCount,
          exhausted: false,
        },
        persistence: {
          savedCount,
          whatsappNotified,
        },
        errors: [...(pipelineMetrics?.errors ?? []), ...runErrors],
      };

      this.lastRunMetrics = summary;
      this.logger.log(`📊 [Metrics] Resumo da execução: ${JSON.stringify(summary)}`);

      const retentionDays = this.configService?.getRetentionDays?.() ?? (Number(process.env.JOB_RETENTION_DAYS || 90));
      if (retentionDays > 0 && typeof this.historyRepository.pruneExpiredJobs === 'function') {
        await this.historyRepository.pruneExpiredJobs(retentionDays).catch(() => undefined);
      }
    }
  }
}
