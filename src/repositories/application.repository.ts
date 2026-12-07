import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { desc, eq, inArray } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Pool } from 'pg';
import { jobApplicationEvents, jobApplications } from '../database/schema';
import {
  APPLICATION_STATUSES,
  ApplicationEventDto,
  ApplicationEventSource,
  ApplicationsSummaryDto,
  ApplicationStatus,
  CreateApplicationInput,
  JobApplicationDto,
  UpdateApplicationInput,
} from '../interfaces/applications/application.interface';

const APPLICATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS job_applications (
    id SERIAL PRIMARY KEY,
    sent_job_id INTEGER,
    title TEXT NOT NULL,
    company TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    location TEXT,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'applied',
    notes TEXT,
    applied_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_job_applications_status ON job_applications (status);
  CREATE INDEX IF NOT EXISTS idx_job_applications_company ON job_applications (company);
  CREATE INDEX IF NOT EXISTS idx_job_applications_url ON job_applications (url);
  CREATE INDEX IF NOT EXISTS idx_job_applications_sent_job_id ON job_applications (sent_job_id);
  CREATE INDEX IF NOT EXISTS idx_job_applications_updated_at ON job_applications (updated_at);

  CREATE TABLE IF NOT EXISTS job_application_events (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES job_applications(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    summary TEXT NOT NULL DEFAULT '',
    email_message_id TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_job_app_events_app_id ON job_application_events (application_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_job_app_events_unique_email_msg
    ON job_application_events (email_message_id)
    WHERE email_message_id IS NOT NULL;
`;

interface JsonStoreShape {
  nextApplicationId: number;
  nextEventId: number;
  applications: JobApplicationDto[];
  events: ApplicationEventDto[];
}

@Injectable()
export class ApplicationRepository implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApplicationRepository.name);
  private pool?: Pool;
  private db?: NodePgDatabase<{
    jobApplications: typeof jobApplications;
    jobApplicationEvents: typeof jobApplicationEvents;
  }>;
  private initialized = false;
  private readonly customStorageFile?: string;

  constructor(@Optional() customStorageFile?: string) {
    this.customStorageFile = customStorageFile;
  }

  private getConnectionString(): string {
    return (process.env.DATABASE_URL || process.env.DATABASE_CONNECTION_URI || '').trim();
  }

  private getJsonFilePath(): string {
    return (
      this.customStorageFile ||
      process.env.LIOAPPLY_APPLICATIONS_FILE ||
      path.join(os.homedir(), '.lioapply', 'applications.json')
    );
  }

  getStorageBackend(): 'postgres' | 'json-file' {
    return this.db ? 'postgres' : 'json-file';
  }

  async onModuleInit(): Promise<void> {
    if (this.initialized) return;
    const conn = this.getConnectionString();
    if (!conn || this.customStorageFile) {
      this.initialized = true;
      this.logger.log(`📁 ApplicationRepository usando armazenamento local JSON: ${this.getJsonFilePath()}`);
      return;
    }

    this.pool = new Pool({
      connectionString: conn,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
    });
    this.pool.on('error', (err) => {
      this.logger.error('Erro inesperado no pool PostgreSQL (ApplicationRepository):', err);
    });
    this.db = drizzle(this.pool, { schema: { jobApplications, jobApplicationEvents } });

    try {
      await this.pool.query(APPLICATIONS_DDL);
      this.initialized = true;
      this.logger.log('✅ Tabelas job_applications e job_application_events verificadas no PostgreSQL.');
    } catch (error) {
      this.logger.warn(
        `⚠️ PostgreSQL indisponível em ApplicationRepository (${error instanceof Error ? error.message : error}). Ativando fallback JSON local.`,
      );
      await this.pool.end().catch(() => undefined);
      this.pool = undefined;
      this.db = undefined;
      this.initialized = true;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.onModuleInit();
    }
  }

  async list(options?: { status?: ApplicationStatus; includeEvents?: boolean }): Promise<JobApplicationDto[]> {
    await this.ensureInitialized();
    if (!this.db) {
      const store = this.readJsonStore();
      const filtered = options?.status
        ? store.applications.filter((a) => a.status === options.status)
        : [...store.applications];
      filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      if (!options?.includeEvents) return filtered;
      return filtered.map((app) => ({
        ...app,
        events: store.events
          .filter((e) => e.applicationId === app.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      }));
    }

    let query = this.db.select().from(jobApplications).$dynamic();
    if (options?.status) {
      query = query.where(eq(jobApplications.status, options.status));
    }
    const rows = await query.orderBy(desc(jobApplications.updated_at));
    if (!options?.includeEvents || rows.length === 0) {
      return rows.map((r) => this.mapRow(r));
    }

    const ids = rows.map((r) => r.id);
    const eventRows = await this.db
      .select()
      .from(jobApplicationEvents)
      .where(inArray(jobApplicationEvents.application_id, ids))
      .orderBy(desc(jobApplicationEvents.created_at));

    const byApp = new Map<number, ApplicationEventDto[]>();
    for (const ev of eventRows) {
      const list = byApp.get(ev.application_id) || [];
      list.push(this.mapEventRow(ev));
      byApp.set(ev.application_id, list);
    }

    return rows.map((r) => ({
      ...this.mapRow(r),
      events: byApp.get(r.id) || [],
    }));
  }

  async getById(id: number): Promise<JobApplicationDto | null> {
    await this.ensureInitialized();
    if (!this.db) {
      const store = this.readJsonStore();
      const found = store.applications.find((a) => a.id === id);
      if (!found) return null;
      return {
        ...found,
        events: store.events
          .filter((e) => e.applicationId === id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      };
    }

    const [row] = await this.db.select().from(jobApplications).where(eq(jobApplications.id, id)).limit(1);
    if (!row) return null;
    const events = await this.db
      .select()
      .from(jobApplicationEvents)
      .where(eq(jobApplicationEvents.application_id, id))
      .orderBy(desc(jobApplicationEvents.created_at));
    return {
      ...this.mapRow(row),
      events: events.map((e) => this.mapEventRow(e)),
    };
  }

  async findExisting(criteria: { sentJobId?: number; url?: string }): Promise<JobApplicationDto | null> {
    await this.ensureInitialized();
    const cleanUrl = criteria.url?.trim();

    if (!this.db) {
      const store = this.readJsonStore();
      const match = store.applications.find(
        (a) =>
          (criteria.sentJobId && a.sentJobId === criteria.sentJobId) ||
          (cleanUrl && a.url && a.url === cleanUrl),
      );
      return match ? this.getById(match.id) : null;
    }

    if (criteria.sentJobId) {
      const [bySent] = await this.db
        .select()
        .from(jobApplications)
        .where(eq(jobApplications.sent_job_id, criteria.sentJobId))
        .limit(1);
      if (bySent) return this.getById(bySent.id);
    }
    if (cleanUrl) {
      const [byUrl] = await this.db
        .select()
        .from(jobApplications)
        .where(eq(jobApplications.url, cleanUrl))
        .limit(1);
      if (byUrl) return this.getById(byUrl.id);
    }
    return null;
  }

  async create(input: CreateApplicationInput & { title: string }): Promise<JobApplicationDto> {
    await this.ensureInitialized();
    const now = new Date();
    const nowIso = now.toISOString();
    const status: ApplicationStatus = input.status || 'applied';
    const source: ApplicationEventSource = input.source || 'manual';
    const appliedAt = status === 'saved' || status === 'skipped' ? null : now;
    const eventSummary = input.summary || `Vaga registrada com status "${status}".`;

    if (!this.db) {
      const store = this.readJsonStore();
      const id = store.nextApplicationId++;
      const eventId = store.nextEventId++;
      const app: JobApplicationDto = {
        id,
        sentJobId: input.sentJobId ?? null,
        title: input.title,
        company: input.company || '',
        url: input.url || '',
        location: input.location ?? null,
        description: input.description ?? null,
        status,
        notes: input.notes ?? null,
        appliedAt: appliedAt ? nowIso : null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const ev: ApplicationEventDto = {
        id: eventId,
        applicationId: id,
        fromStatus: null,
        toStatus: status,
        source,
        summary: eventSummary,
        emailMessageId: null,
        createdAt: nowIso,
      };
      store.applications.push(app);
      store.events.push(ev);
      this.writeJsonStore(store);
      return { ...app, events: [ev] };
    }

    const [inserted] = await this.db
      .insert(jobApplications)
      .values({
        sent_job_id: input.sentJobId ?? null,
        title: input.title,
        company: input.company || '',
        url: input.url || '',
        location: input.location ?? null,
        description: input.description ?? null,
        status,
        notes: input.notes ?? null,
        applied_at: appliedAt,
        created_at: now,
        updated_at: now,
      })
      .returning();

    const [insertedEvent] = await this.db
      .insert(jobApplicationEvents)
      .values({
        application_id: inserted.id,
        from_status: null,
        to_status: status,
        source,
        summary: eventSummary,
        created_at: now,
      })
      .returning();

    return {
      ...this.mapRow(inserted),
      events: [this.mapEventRow(insertedEvent)],
    };
  }

  async update(id: number, patch: UpdateApplicationInput): Promise<JobApplicationDto | null> {
    await this.ensureInitialized();
    const existing = await this.getById(id);
    if (!existing) return null;

    const now = new Date();
    const nowIso = now.toISOString();
    const nextStatus = patch.status ?? existing.status;
    const statusChanged = nextStatus !== existing.status;
    const shouldStampAppliedAt =
      !existing.appliedAt && nextStatus !== 'saved' && nextStatus !== 'skipped';

    if (!this.db) {
      const store = this.readJsonStore();
      const idx = store.applications.findIndex((a) => a.id === id);
      if (idx === -1) return null;

      const updated: JobApplicationDto = {
        ...store.applications[idx],
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.company !== undefined ? { company: patch.company } : {}),
        ...(patch.url !== undefined ? { url: patch.url } : {}),
        ...(patch.location !== undefined ? { location: patch.location } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        status: nextStatus,
        appliedAt: shouldStampAppliedAt ? nowIso : store.applications[idx].appliedAt ?? null,
        updatedAt: nowIso,
      };
      store.applications[idx] = updated;

      if (statusChanged || patch.summary || patch.emailMessageId) {
        store.events.push({
          id: store.nextEventId++,
          applicationId: id,
          fromStatus: existing.status,
          toStatus: nextStatus,
          source: patch.source || 'manual',
          summary:
            patch.summary ||
            (statusChanged
              ? `Status alterado de "${existing.status}" para "${nextStatus}".`
              : 'Informações atualizadas.'),
          emailMessageId: patch.emailMessageId ?? null,
          createdAt: nowIso,
        });
      }
      this.writeJsonStore(store);
      return this.getById(id);
    }

    await this.db
      .update(jobApplications)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.company !== undefined ? { company: patch.company } : {}),
        ...(patch.url !== undefined ? { url: patch.url } : {}),
        ...(patch.location !== undefined ? { location: patch.location } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        status: nextStatus,
        ...(shouldStampAppliedAt ? { applied_at: now } : {}),
        updated_at: now,
      })
      .where(eq(jobApplications.id, id));

    if (statusChanged || patch.summary || patch.emailMessageId) {
      await this.db.insert(jobApplicationEvents).values({
        application_id: id,
        from_status: existing.status,
        to_status: nextStatus,
        source: patch.source || 'manual',
        summary:
          patch.summary ||
          (statusChanged
            ? `Status alterado de "${existing.status}" para "${nextStatus}".`
            : 'Informações atualizadas.'),
        email_message_id: patch.emailMessageId ?? null,
        created_at: now,
      });
    }

    return this.getById(id);
  }

  async delete(id: number): Promise<boolean> {
    await this.ensureInitialized();
    if (!this.db) {
      const store = this.readJsonStore();
      const before = store.applications.length;
      store.applications = store.applications.filter((a) => a.id !== id);
      store.events = store.events.filter((e) => e.applicationId !== id);
      if (store.applications.length === before) return false;
      this.writeJsonStore(store);
      return true;
    }

    const deleted = await this.db
      .delete(jobApplications)
      .where(eq(jobApplications.id, id))
      .returning({ id: jobApplications.id });
    return deleted.length > 0;
  }

  async hasProcessedEmailMessageId(messageId: string): Promise<boolean> {
    if (!messageId.trim()) return false;
    await this.ensureInitialized();
    if (!this.db) {
      const store = this.readJsonStore();
      return store.events.some((e) => e.emailMessageId === messageId);
    }

    const [found] = await this.db
      .select({ id: jobApplicationEvents.id })
      .from(jobApplicationEvents)
      .where(eq(jobApplicationEvents.email_message_id, messageId))
      .limit(1);
    return Boolean(found);
  }

  async getSummary(): Promise<ApplicationsSummaryDto> {
    const all = await this.list();
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<
      ApplicationStatus,
      number
    >;
    for (const app of all) {
      byStatus[app.status] = (byStatus[app.status] ?? 0) + 1;
    }
    return {
      total: all.length,
      byStatus,
      storageBackend: this.getStorageBackend(),
    };
  }

  private readJsonStore(): JsonStoreShape {
    const filePath = this.getJsonFilePath();
    try {
      if (!fs.existsSync(filePath)) {
        return { nextApplicationId: 1, nextEventId: 1, applications: [], events: [] };
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<JsonStoreShape>;
      return {
        nextApplicationId: parsed.nextApplicationId || 1,
        nextEventId: parsed.nextEventId || 1,
        applications: Array.isArray(parsed.applications) ? parsed.applications : [],
        events: Array.isArray(parsed.events) ? parsed.events : [],
      };
    } catch {
      return { nextApplicationId: 1, nextEventId: 1, applications: [], events: [] };
    }
  }

  private writeJsonStore(store: JsonStoreShape): void {
    const filePath = this.getJsonFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2), 'utf-8');
  }

  private mapRow(row: typeof jobApplications.$inferSelect): JobApplicationDto {
    return {
      id: row.id,
      sentJobId: row.sent_job_id ?? null,
      title: row.title,
      company: row.company || '',
      url: row.url || '',
      location: row.location ?? null,
      description: row.description ?? null,
      status: (row.status as ApplicationStatus) || 'applied',
      notes: row.notes ?? null,
      appliedAt: row.applied_at ? row.applied_at.toISOString() : null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private mapEventRow(row: typeof jobApplicationEvents.$inferSelect): ApplicationEventDto {
    return {
      id: row.id,
      applicationId: row.application_id,
      fromStatus: (row.from_status as ApplicationStatus | null) ?? null,
      toStatus: row.to_status as ApplicationStatus,
      source: (row.source as ApplicationEventSource) || 'manual',
      summary: row.summary || '',
      emailMessageId: row.email_message_id ?? null,
      createdAt: row.created_at.toISOString(),
    };
  }
}
