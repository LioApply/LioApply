import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  ApplicationsSummaryDto,
  ApplicationStatus,
  CreateApplicationInput,
  isValidApplicationStatus,
  JobApplicationDto,
  UpdateApplicationInput,
} from '../../interfaces/applications/application.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { JobHistoryRepository } from '../../repositories/job-history.repository';

@Injectable()
export class ApplicationTrackingService {
  constructor(
    private readonly applicationRepo: ApplicationRepository,
    @Optional() private readonly historyRepository?: JobHistoryRepository,
  ) {}

  async listApplications(options?: {
    status?: string;
    includeEvents?: boolean;
  }): Promise<{ summary: ApplicationsSummaryDto; applications: JobApplicationDto[] }> {
    let statusFilter: ApplicationStatus | undefined;
    if (options?.status) {
      if (!isValidApplicationStatus(options.status)) {
        throw new BadRequestException(`Status de filtro inválido: "${options.status}".`);
      }
      statusFilter = options.status;
    }

    const [applications, summary] = await Promise.all([
      this.applicationRepo.list({ status: statusFilter, includeEvents: options?.includeEvents }),
      this.applicationRepo.getSummary(),
    ]);

    return { summary, applications };
  }

  async getApplication(id: number): Promise<JobApplicationDto> {
    const found = await this.applicationRepo.getById(id);
    if (!found) {
      throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    }
    return found;
  }

  async trackApplication(input: CreateApplicationInput): Promise<JobApplicationDto> {
    let resolvedTitle = input.title?.trim() || '';
    let resolvedCompany = input.company?.trim() || '';
    let resolvedUrl = input.url?.trim() || '';
    let resolvedDesc = input.description?.trim();

    if (input.sentJobId) {
      if (this.historyRepository) {
        const sentJob = await this.historyRepository.getJobById(input.sentJobId);
        if (!sentJob && !resolvedTitle) {
          throw new NotFoundException(`Vaga #${input.sentJobId} não encontrada no histórico sent_jobs.`);
        }
        if (sentJob) {
          resolvedTitle = resolvedTitle || sentJob.title;
          resolvedCompany = resolvedCompany || sentJob.company || '';
          resolvedUrl = resolvedUrl || sentJob.url;
          resolvedDesc = resolvedDesc ?? sentJob.description;
        }
      } else if (!resolvedTitle) {
        throw new BadRequestException(
          'Histórico sent_jobs indisponível neste modo; informe "title" para registrar a vaga.',
        );
      }
    }

    if (!resolvedTitle) {
      throw new BadRequestException('Informe "title" ou um "sentJobId" válido para registrar a candidatura.');
    }

    const existing = await this.applicationRepo.findExisting({
      sentJobId: input.sentJobId,
      url: resolvedUrl || undefined,
    });

    if (existing) {
      const updated = await this.applicationRepo.update(existing.id, {
        status: input.status ?? existing.status,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(resolvedCompany && !existing.company ? { company: resolvedCompany } : {}),
        source: input.source || 'manual',
        summary: input.summary,
      });
      return updated!;
    }

    return this.applicationRepo.create({
      ...input,
      title: resolvedTitle,
      company: resolvedCompany,
      url: resolvedUrl,
      description: resolvedDesc,
    });
  }

  async updateApplication(id: number, patch: UpdateApplicationInput): Promise<JobApplicationDto> {
    const updated = await this.applicationRepo.update(id, patch);
    if (!updated) {
      throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    }
    return updated;
  }

  async deleteApplication(id: number): Promise<{ deleted: true; id: number }> {
    const ok = await this.applicationRepo.delete(id);
    if (!ok) {
      throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    }
    return { deleted: true, id };
  }
}
