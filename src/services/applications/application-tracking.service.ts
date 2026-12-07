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
    private readonly repo: ApplicationRepository,
    @Optional() private readonly historyRepo?: JobHistoryRepository,
  ) {}

  async listApplications(opts?: {
    status?: string;
    includeEvents?: boolean;
  }): Promise<{ summary: ApplicationsSummaryDto; applications: JobApplicationDto[] }> {
    if (opts?.status && !isValidApplicationStatus(opts.status)) {
      throw new BadRequestException(`Status de filtro inválido: "${opts.status}".`);
    }
    const [applications, summary] = await Promise.all([
      this.repo.list({ status: opts?.status as ApplicationStatus | undefined, includeEvents: opts?.includeEvents }),
      this.repo.getSummary(),
    ]);
    return { summary, applications };
  }

  async getApplication(id: number): Promise<JobApplicationDto> {
    const found = await this.repo.getById(id);
    if (!found) throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    return found;
  }

  async trackApplication(input: CreateApplicationInput): Promise<JobApplicationDto> {
    let title = input.title?.trim() || '';
    let company = input.company?.trim() || '';
    let url = input.url?.trim() || '';
    let description = input.description?.trim();

    if (input.sentJobId) {
      if (!this.historyRepo && !title) {
        throw new BadRequestException('Histórico sent_jobs indisponível; informe "title".');
      }
      const sent = await this.historyRepo?.getJobById(input.sentJobId);
      if (!sent && !title) throw new NotFoundException(`Vaga #${input.sentJobId} não encontrada em sent_jobs.`);
      if (sent) {
        title ||= sent.title;
        company ||= sent.company || '';
        url ||= sent.url;
        description ??= sent.description;
      }
    }
    if (!title) throw new BadRequestException('Informe "title" ou um "sentJobId" válido.');

    const existing = await this.repo.findExisting({ sentJobId: input.sentJobId, url: url || undefined });
    if (existing) {
      return (await this.repo.update(existing.id, {
        status: input.status ?? existing.status,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(company && !existing.company ? { company } : {}),
        source: input.source || 'manual',
        summary: input.summary,
        emailMessageId: input.emailMessageId,
      }))!;
    }

    return this.repo.create({ ...input, title, company, url, description });
  }

  async updateApplication(id: number, patch: UpdateApplicationInput): Promise<JobApplicationDto> {
    const updated = await this.repo.update(id, patch);
    if (!updated) throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    return updated;
  }

  async deleteApplication(id: number): Promise<{ deleted: true; id: number }> {
    if (!(await this.repo.delete(id))) throw new NotFoundException(`Candidatura #${id} não encontrada.`);
    return { deleted: true, id };
  }
}
