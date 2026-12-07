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

export const isValidApplicationStatus = (v: unknown): v is ApplicationStatus =>
  typeof v === 'string' && (APPLICATION_STATUSES as readonly string[]).includes(v);

const parseStatus = (v: unknown): ApplicationStatus | undefined => {
  if (v === undefined) return undefined;
  if (!isValidApplicationStatus(v)) {
    throw new BadRequestException(`Status inválido: "${String(v)}". Use: ${APPLICATION_STATUSES.join(', ')}.`);
  }
  return v;
};

const trimFields = <K extends string>(raw: Record<string, unknown>, keys: K[]): Partial<Record<K, string>> => {
  const out: Partial<Record<K, string>> = {};
  for (const k of keys) if (raw[k] !== undefined) out[k] = String(raw[k]).trim();
  return out;
};

export interface ApplicationEventDto {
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
  events: ApplicationEventDto[];
}

export interface ApplicationsSummaryDto {
  total: number;
  byStatus: Record<ApplicationStatus, number>;
  storageBackend: 'postgres' | 'json-file';
}

export interface ApplicationJsonStore {
  nextId: number;
  lastEmailUid?: number;
  applications: JobApplicationDto[];
}

export type CreateApplicationInput = Partial<CreateApplicationDto> & {
  source?: ApplicationEventSource;
  summary?: string;
  emailMessageId?: string;
};

export type UpdateApplicationInput = Partial<UpdateApplicationDto> & {
  source?: ApplicationEventSource;
  emailMessageId?: string;
};

export class CreateApplicationDto {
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
    let sentJobId: number | undefined;
    if (raw.sentJobId !== undefined && raw.sentJobId !== null && raw.sentJobId !== '') {
      sentJobId = Number(raw.sentJobId);
      if (!Number.isInteger(sentJobId) || sentJobId <= 0) {
        throw new BadRequestException('O campo "sentJobId" deve ser um inteiro positivo.');
      }
    }
    const fields = trimFields(raw, ['title', 'company', 'url', 'location', 'description', 'notes']);
    const status = parseStatus(raw.status);
    if (!sentJobId && !fields.title) {
      throw new BadRequestException('Informe "title" (vaga manual) ou "sentJobId" (vaga do histórico).');
    }
    return Object.assign(new CreateApplicationDto(), fields, { sentJobId, status });
  }
}

export class UpdateApplicationDto {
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
    const fields = trimFields(raw, ['title', 'company', 'url', 'location', 'description', 'notes', 'summary']);
    return Object.assign(new UpdateApplicationDto(), fields, { status: parseStatus(raw.status) });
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
  action: 'create' | 'update' | 'ignore';
  matchedApplicationId?: number;
  sentJobId?: number;
  title?: string;
  company?: string;
  newStatus?: ApplicationStatus;
  summary?: string;
}

export interface EmailSyncUpdateItem {
  action: 'created' | 'updated';
  applicationId: number;
  title: string;
  company: string;
  fromStatus: ApplicationStatus | null;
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
