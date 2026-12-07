import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Pool } from 'pg';
import { jobApplications, JobApplicationRow } from '../database/schema';
import {
  APPLICATION_STATUSES,
  ApplicationEventDto,
  ApplicationJsonStore,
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
    events JSONB NOT NULL DEFAULT '[]'::jsonb,
    applied_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  );
  ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS events JSONB NOT NULL DEFAULT '[]'::jsonb;
  CREATE INDEX IF NOT EXISTS idx_job_applications_status ON job_applications (status);
  CREATE INDEX IF NOT EXISTS idx_job_applications_url ON job_applications (url);
  CREATE INDEX IF NOT EXISTS idx_job_applications_sent_job_id ON job_applications (sent_job_id);
  CREATE INDEX IF NOT EXISTS idx_job_applications_updated_at ON job_applications (updated_at);
  CREATE TABLE IF NOT EXISTS lioapply_kv (key TEXT PRIMARY KEY, val TEXT NOT NULL);
`;

@Injectable()
export class ApplicationRepository implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApplicationRepository.name);
  private pool?: Pool;
  private db?: NodePgDatabase<{ jobApplications: typeof jobApplications }>;
  private initialized = false;

  constructor(@Optional() private readonly customStorageFile?: string) {}

  getStorageBackend(): 'postgres' | 'json-file' {
    return this.db ? 'postgres' : 'json-file';
  }

  private getJsonPath(): string {
    return (
      this.customStorageFile ||
      process.env.LIOAPPLY_APPLICATIONS_FILE ||
      path.join(os.homedir(), '.lioapply', 'applications.json')
    );
  }

  async onModuleInit(): Promise<void> {
    if (this.initialized) return;
    const conn = (process.env.DATABASE_URL || process.env.DATABASE_CONNECTION_URI || '').trim();
    if (!conn || this.customStorageFile) {
      this.initialized = true;
      return;
    }

    this.pool = new Pool({ connectionString: conn, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
    this.pool.on('error', (err) => this.logger.error('Erro no pool PostgreSQL (ApplicationRepository):', err));
    this.db = drizzle(this.pool, { schema: { jobApplications } });

    try {
      await this.pool.query(APPLICATIONS_DDL);
      this.initialized = true;
    } catch (err) {
      this.logger.warn(`⚠️ PostgreSQL indisponível (${err instanceof Error ? err.message : err}); usando JSON local.`);
      await this.pool.end().catch(() => undefined);
      this.pool = undefined;
      this.db = undefined;
      this.initialized = true;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  private async ready(): Promise<void> {
    if (!this.initialized) await this.onModuleInit();
  }

  async list(options?: { status?: ApplicationStatus; includeEvents?: boolean }): Promise<JobApplicationDto[]> {
    await this.ready();
    const items = this.db
      ? (
          await (options?.status
            ? this.db.select().from(jobApplications).where(eq(jobApplications.status, options.status)).orderBy(desc(jobApplications.updated_at))
            : this.db.select().from(jobApplications).orderBy(desc(jobApplications.updated_at)))
        ).map((r) => this.mapRow(r))
      : this.readJson()
          .applications.filter((a) => !options?.status || a.status === options.status)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return options?.includeEvents ? items : items.map(({ events: _, ...rest }) => ({ ...rest, events: [] }));
  }

  async getById(id: number): Promise<JobApplicationDto | null> {
    await this.ready();
    if (!this.db) return this.readJson().applications.find((a) => a.id === id) || null;
    const [row] = await this.db.select().from(jobApplications).where(eq(jobApplications.id, id)).limit(1);
    return row ? this.mapRow(row) : null;
  }

  async findExisting(criteria: { sentJobId?: number; url?: string }): Promise<JobApplicationDto | null> {
    const cleanUrl = criteria.url?.trim();
    const all = await this.list({ includeEvents: true });
    return (
      all.find(
        (a) => (criteria.sentJobId && a.sentJobId === criteria.sentJobId) || (cleanUrl && a.url === cleanUrl),
      ) || null
    );
  }

  async create(input: CreateApplicationInput & { title: string }): Promise<JobApplicationDto> {
    await this.ready();
    const now = new Date();
    const nowIso = now.toISOString();
    const status: ApplicationStatus = input.status || 'applied';
    const appliedAt = status === 'saved' || status === 'skipped' ? null : now;
    const events: ApplicationEventDto[] = [
      {
        fromStatus: null,
        toStatus: status,
        source: input.source || 'manual',
        summary: input.summary || `Vaga registrada com status "${status}".`,
        emailMessageId: input.emailMessageId ?? null,
        createdAt: nowIso,
      },
    ];

    if (!this.db) {
      const store = this.readJson();
      const created: JobApplicationDto = {
        id: store.nextId++,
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
        events,
      };
      store.applications.push(created);
      this.writeJson(store);
      return created;
    }

    const [row] = await this.db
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
        events,
        applied_at: appliedAt,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return this.mapRow(row);
  }

  async update(id: number, patch: UpdateApplicationInput): Promise<JobApplicationDto | null> {
    const existing = await this.getById(id);
    if (!existing) return null;

    const now = new Date();
    const nowIso = now.toISOString();
    const nextStatus = patch.status ?? existing.status;
    const statusChanged = nextStatus !== existing.status;
    const stampApplied = !existing.appliedAt && nextStatus !== 'saved' && nextStatus !== 'skipped';

    const events = [...(existing.events || [])];
    if (statusChanged || patch.summary || patch.emailMessageId) {
      events.unshift({
        fromStatus: existing.status,
        toStatus: nextStatus,
        source: patch.source || 'manual',
        summary:
          patch.summary ||
          (statusChanged ? `Status alterado de "${existing.status}" para "${nextStatus}".` : 'Informações atualizadas.'),
        emailMessageId: patch.emailMessageId ?? null,
        createdAt: nowIso,
      });
    }

    const merged: JobApplicationDto = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.company !== undefined ? { company: patch.company } : {}),
      ...(patch.url !== undefined ? { url: patch.url } : {}),
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      status: nextStatus,
      appliedAt: stampApplied ? nowIso : existing.appliedAt ?? null,
      updatedAt: nowIso,
      events,
    };

    if (!this.db) {
      const store = this.readJson();
      const idx = store.applications.findIndex((a) => a.id === id);
      if (idx === -1) return null;
      store.applications[idx] = merged;
      this.writeJson(store);
      return merged;
    }

    const [row] = await this.db
      .update(jobApplications)
      .set({
        title: merged.title,
        company: merged.company,
        url: merged.url,
        location: merged.location,
        description: merged.description,
        notes: merged.notes,
        status: merged.status,
        events: merged.events,
        ...(stampApplied ? { applied_at: now } : {}),
        updated_at: now,
      })
      .where(eq(jobApplications.id, id))
      .returning();
    return row ? this.mapRow(row) : null;
  }

  async delete(id: number): Promise<boolean> {
    await this.ready();
    if (!this.db) {
      const store = this.readJson();
      const filtered = store.applications.filter((a) => a.id !== id);
      if (filtered.length === store.applications.length) return false;
      this.writeJson({ ...store, applications: filtered });
      return true;
    }
    const deleted = await this.db.delete(jobApplications).where(eq(jobApplications.id, id)).returning({ id: jobApplications.id });
    return deleted.length > 0;
  }

  async hasProcessedEmailMessageId(messageId: string): Promise<boolean> {
    if (!messageId.trim()) return false;
    const all = await this.list({ includeEvents: true });
    return all.some((app) => app.events.some((ev) => ev.emailMessageId === messageId));
  }

  async getSummary(): Promise<ApplicationsSummaryDto> {
    const all = await this.list();
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<ApplicationStatus, number>;
    for (const app of all) byStatus[app.status] = (byStatus[app.status] ?? 0) + 1;
    return { total: all.length, byStatus, storageBackend: this.getStorageBackend() };
  }

  async getEmailCursor(account: string): Promise<number> {
    await this.ready();
    if (!this.db || !this.pool) return this.readJson().lastEmailUid || 0;
    const res = await this.pool.query<{ val: string }>('SELECT val FROM lioapply_kv WHERE key = $1', [`imap_uid:${account}`]);
    return Number(res.rows[0]?.val || 0) || 0;
  }

  async setEmailCursor(account: string, uid: number): Promise<void> {
    if (!Number.isInteger(uid) || uid <= 0) return;
    await this.ready();
    if (!this.db || !this.pool) {
      const store = this.readJson();
      this.writeJson({ ...store, lastEmailUid: Math.max(store.lastEmailUid || 0, uid) });
      return;
    }
    await this.pool.query(
      `INSERT INTO lioapply_kv (key, val) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET val = EXCLUDED.val WHERE EXCLUDED.val::bigint > lioapply_kv.val::bigint`,
      [`imap_uid:${account}`, String(uid)],
    );
  }

  private readJson(): ApplicationJsonStore {
    try {
      const file = this.getJsonPath();
      if (!fs.existsSync(file)) return { nextId: 1, applications: [] };
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<ApplicationJsonStore>;
      return {
        nextId: parsed.nextId || 1,
        lastEmailUid: parsed.lastEmailUid || 0,
        applications: Array.isArray(parsed.applications) ? parsed.applications : [],
      };
    } catch {
      return { nextId: 1, applications: [] };
    }
  }

  private writeJson(store: ApplicationJsonStore): void {
    const file = this.getJsonPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf-8');
  }

  private mapRow(row: JobApplicationRow): JobApplicationDto {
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
      events: Array.isArray(row.events) ? row.events : [],
    };
  }
}
