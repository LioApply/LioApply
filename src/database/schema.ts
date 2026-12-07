import { pgTable, serial, integer, text, timestamp, index } from 'drizzle-orm/pg-core';

export const sentJobs = pgTable(
  'sent_jobs',
  {
    id: serial('id').primaryKey(),
    url: text('url').notNull().unique(),
    nome_vaga: text('nome_vaga'),
    company: text('company'),
    description: text('description'),
    sent_at: timestamp('sent_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_sent_jobs_url').on(table.url),
    index('idx_sent_jobs_nome_vaga').on(table.nome_vaga),
    index('idx_sent_jobs_company').on(table.company),
    index('idx_sent_jobs_sent_at').on(table.sent_at),
  ],
);

export const jobApplications = pgTable(
  'job_applications',
  {
    id: serial('id').primaryKey(),
    sent_job_id: integer('sent_job_id'),
    title: text('title').notNull(),
    company: text('company').notNull().default(''),
    url: text('url').notNull().default(''),
    location: text('location'),
    description: text('description'),
    status: text('status').notNull().default('applied'),
    notes: text('notes'),
    applied_at: timestamp('applied_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_job_applications_status').on(table.status),
    index('idx_job_applications_company').on(table.company),
    index('idx_job_applications_url').on(table.url),
    index('idx_job_applications_sent_job_id').on(table.sent_job_id),
    index('idx_job_applications_updated_at').on(table.updated_at),
  ],
);

export const jobApplicationEvents = pgTable(
  'job_application_events',
  {
    id: serial('id').primaryKey(),
    application_id: integer('application_id')
      .notNull()
      .references(() => jobApplications.id, { onDelete: 'cascade' }),
    from_status: text('from_status'),
    to_status: text('to_status').notNull(),
    source: text('source').notNull().default('manual'),
    summary: text('summary').notNull().default(''),
    email_message_id: text('email_message_id'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_job_app_events_app_id').on(table.application_id),
    index('idx_job_app_events_email_msg_id').on(table.email_message_id),
  ],
);

export type SentJob = typeof sentJobs.$inferSelect;
export type NewSentJob = typeof sentJobs.$inferInsert;
export type JobApplicationRow = typeof jobApplications.$inferSelect;
export type JobApplicationEventRow = typeof jobApplicationEvents.$inferSelect;
