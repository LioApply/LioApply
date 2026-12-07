import { BadRequestException } from '@nestjs/common';

export const APPLICATION_STATUSES = [
  'saved',
  'applied',
  'screening',
  'technical_test',
  'interview',
  'offer',
  'rejected',
  'skipped',
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export type ApplicationEventSource = 'manual' | 'email' | 'whatsapp' | 'mcp' | 'auto_apply';

export function isValidApplicationStatus(value: unknown): value is ApplicationStatus {
  return typeof value === 'string' && (APPLICATION_STATUSES as readonly string[]).includes(value);
}

export interface ApplicationEventDto {
  id: number;
  applicationId: number;
  fromStatus?: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  source: ApplicationEventSource;
  summary: string;
  emailMessageId?: string | null;
  createdAt: string;
}

export interface JobApplicationDto {
  id: number;
  sentJobId?: number | null;
  title: string;
  company: string;
  url: string;
  location?: string | null;
  description?: string | null;
  status: ApplicationStatus;
  notes?: string | null;
  appliedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  events?: ApplicationEventDto[];
}

export interface ApplicationsSummaryDto {
  total: number;
  byStatus: Record<ApplicationStatus, number>;
  storageBackend: 'postgres' | 'json-file';
}

export interface CreateApplicationInput {
  sentJobId?: number;
  title?: string;
  company?: string;
  url?: string;
  location?: string;
  description?: string;
  status?: ApplicationStatus;
  notes?: string;
  source?: ApplicationEventSource;
  summary?: string;
}

export interface UpdateApplicationInput {
  status?: ApplicationStatus;
  title?: string;
  company?: string;
  url?: string;
  location?: string;
  description?: string;
  notes?: string;
  source?: ApplicationEventSource;
  summary?: string;
  emailMessageId?: string;
}

export class CreateApplicationDto implements CreateApplicationInput {
  sentJobId?: number;
  title?: string;
  company?: string;
  url?: string;
  location?: string;
  description?: string;
  status?: ApplicationStatus;
  notes?: string;

  static validate(value: unknown): CreateApplicationDto {
    const raw = (value || {}) as Record<string, unknown>;
    const dto = new CreateApplicationDto();

    if (raw.sentJobId !== undefined && raw.sentJobId !== null && raw.sentJobId !== '') {
      const parsedId = Number(raw.sentJobId);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        throw new BadRequestException('O campo "sentJobId" deve ser um inteiro positivo.');
      }
      dto.sentJobId = parsedId;
    }

    if (raw.title !== undefined) dto.title = String(raw.title).trim();
    if (raw.company !== undefined) dto.company = String(raw.company).trim();
    if (raw.url !== undefined) dto.url = String(raw.url).trim();
    if (raw.location !== undefined) dto.location = String(raw.location).trim();
    if (raw.description !== undefined) dto.description = String(raw.description).trim();
    if (raw.notes !== undefined) dto.notes = String(raw.notes).trim();

    if (raw.status !== undefined) {
      if (!isValidApplicationStatus(raw.status)) {
        throw new BadRequestException(
          `Status inválido: "${String(raw.status)}". Use um de: ${APPLICATION_STATUSES.join(', ')}.`,
        );
      }
      dto.status = raw.status;
    }

    if (!dto.sentJobId && !dto.title) {
      throw new BadRequestException('Informe "title" (para vaga manual) ou "sentJobId" (para vaga do histórico).');
    }

    return dto;
  }
}

export class UpdateApplicationDto implements UpdateApplicationInput {
  status?: ApplicationStatus;
  title?: string;
  company?: string;
  url?: string;
  location?: string;
  description?: string;
  notes?: string;
  summary?: string;

  static validate(value: unknown): UpdateApplicationDto {
    const raw = (value || {}) as Record<string, unknown>;
    const dto = new UpdateApplicationDto();

    if (raw.status !== undefined) {
      if (!isValidApplicationStatus(raw.status)) {
        throw new BadRequestException(
          `Status inválido: "${String(raw.status)}". Use um de: ${APPLICATION_STATUSES.join(', ')}.`,
        );
      }
      dto.status = raw.status;
    }

    if (raw.title !== undefined) dto.title = String(raw.title).trim();
    if (raw.company !== undefined) dto.company = String(raw.company).trim();
    if (raw.url !== undefined) dto.url = String(raw.url).trim();
    if (raw.location !== undefined) dto.location = String(raw.location).trim();
    if (raw.description !== undefined) dto.description = String(raw.description).trim();
    if (raw.notes !== undefined) dto.notes = String(raw.notes).trim();
    if (raw.summary !== undefined) dto.summary = String(raw.summary).trim();

    return dto;
  }
}

export interface EmailImapConfig {
  email: string;
  password: string;
  host: string;
  port: number;
  lookbackDays: number;
}

export interface ParsedInboxEmail {
  uid: number;
  messageId: string;
  from: string;
  subject: string;
  date?: string;
  bodyExcerpt: string;
}

export interface EmailUpdateClassification {
  isJobUpdate: boolean;
  matchedApplicationId?: number;
  newStatus?: ApplicationStatus;
  summary?: string;
}

export interface EmailSyncUpdateItem {
  applicationId: number;
  title: string;
  company: string;
  fromStatus: ApplicationStatus;
  toStatus: ApplicationStatus;
  summary: string;
  emailSubject: string;
}

export interface EmailSyncResultDto {
  enabled: boolean;
  scannedEmails: number;
  skippedAlreadyProcessed: number;
  updatesApplied: EmailSyncUpdateItem[];
  errors: string[];
}
