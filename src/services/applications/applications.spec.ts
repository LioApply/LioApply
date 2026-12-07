import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ApplicationsController } from '../../controllers/applications.controller';
import {
  CreateApplicationDto,
  UpdateApplicationDto,
} from '../../interfaces/applications/application.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import {
  decodeMimeHeader,
  extractPlainTextFromMimeBody,
  parseImapFetchResponse,
  resolveImapConfigFromEnv,
} from '../../utils/imap';
import { WhatsappService } from '../whatsapp-service/whatsapp-service.service';
import { ApplicationTrackingService } from './application-tracking.service';
import { classifyRecruitmentEmail, EmailSyncService } from './email-sync.service';

describe('Job Application Tracking, Board & IMAP Email Sync (#16)', () => {
  const originalEnv = { ...process.env };
  let tmpDir: string;
  let storageFile: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-apps-'));
    storageFile = path.join(tmpDir, 'applications.json');
    delete process.env.EMAIL_ADDRESS;
    delete process.env.EMAIL_APP_PASSWORD;
    delete process.env.EMAIL_IMAP_HOST;
    process.env.INSTANCE_NAME = 'test-instance';
    process.env.WHATSAPP_NUMBER = '5511999999999';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  describe('ApplicationTrackingService + JSON fallback repository', () => {
    it('supports full CRUD, sentJobId promotion, URL upsert, funnel summary and timeline events', async () => {
      const repo = new ApplicationRepository(storageFile);
      const mockHistory = {
        getJobById: jest.fn().mockResolvedValue({
          id: 42,
          title: 'Backend Engineer Pleno',
          company: 'Stripe',
          url: 'https://boards.greenhouse.io/stripe/jobs/42',
          description: 'Node.js & TypeScript',
        }),
      } as unknown as JobHistoryRepository;

      const service = new ApplicationTrackingService(repo, mockHistory);

      // 1. Promote from sentJobId
      const promoted = await service.trackApplication({
        sentJobId: 42,
        notes: 'CV otimizado enviado',
      });
      expect(promoted).toMatchObject({
        id: 1,
        sentJobId: 42,
        title: 'Backend Engineer Pleno',
        company: 'Stripe',
        status: 'applied',
        notes: 'CV otimizado enviado',
      });
      expect(promoted.events).toHaveLength(1);

      // 2. Upserting same URL updates instead of duplicating
      const upserted = await service.trackApplication({
        title: 'Backend Engineer Pleno',
        url: 'https://boards.greenhouse.io/stripe/jobs/42',
        status: 'interview',
      });
      expect(upserted.id).toBe(1);
      expect(upserted.status).toBe('interview');
      expect(upserted.events).toHaveLength(2);

      // 3. Create manual application
      const manual = await service.trackApplication({
        title: 'AI Engineer',
        company: 'Acme AI',
        status: 'saved',
      });
      expect(manual.id).toBe(2);
      expect(manual.appliedAt).toBeNull();

      // 4. List + summary
      const listed = await service.listApplications({ includeEvents: true });
      expect(listed.summary.total).toBe(2);
      expect(listed.summary.byStatus.interview).toBe(1);
      expect(listed.summary.byStatus.saved).toBe(1);
      expect(listed.summary.storageBackend).toBe('json-file');

      // 5. Delete + 404 verification
      await service.deleteApplication(2);
      await expect(service.getApplication(2)).rejects.toThrow(NotFoundException);
    });

    it('validates CreateApplicationDto and UpdateApplicationDto at runtime', () => {
      expect(() => CreateApplicationDto.validate({})).toThrow(BadRequestException);
      expect(() => CreateApplicationDto.validate({ title: 'Dev', status: 'invalid' })).toThrow(
        BadRequestException,
      );
      const valid = CreateApplicationDto.validate({ title: '  Full Stack  ', status: 'applied' });
      expect(valid.title).toBe('Full Stack');

      expect(() => UpdateApplicationDto.validate({ status: 'bogus' })).toThrow(BadRequestException);
      expect(UpdateApplicationDto.validate({ status: 'offer', notes: 'OK' }).status).toBe('offer');
    });
  });

  describe('ApplicationsController & /board UI', () => {
    it('serves Kanban + Table HTML at GET /board and delegates CRUD operations', async () => {
      const repo = new ApplicationRepository(storageFile);
      const tracking = new ApplicationTrackingService(repo);
      const emailSync = new EmailSyncService(repo, tracking);
      const controller = new ApplicationsController(tracking, emailSync);

      const html = controller.getBoardHtml();
      expect(html).toContain('LioApply — Vagas Aplicadas');
      expect(html).toContain('kanbanView');
      expect(html).toContain('tableView');

      const created = await controller.createApplication(
        CreateApplicationDto.validate({ title: 'Frontend React', company: 'Nubank', status: 'applied' }),
      );
      expect(created.id).toBe(1);

      const patched = await controller.updateApplication(
        '1',
        UpdateApplicationDto.validate({ status: 'technical_test' }),
      );
      expect(patched.status).toBe('technical_test');
    });
  });

  describe('IMAP auto-presets, MIME parser & EmailSyncService', () => {
    it('auto-detects Gmail/Outlook IMAP hosts and strips spaces from 16-char App Passwords', () => {
      const gmail = resolveImapConfigFromEnv({
        EMAIL_ADDRESS: 'candidato@gmail.com',
        EMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop',
      });
      expect(gmail).toEqual({
        email: 'candidato@gmail.com',
        password: 'abcdefghijklmnop',
        host: 'imap.gmail.com',
        port: 993,
        lookbackDays: 7,
      });

      const outlook = resolveImapConfigFromEnv({
        EMAIL_ADDRESS: 'dev@hotmail.com',
        EMAIL_APP_PASSWORD: 'my-custom-app-pass',
      });
      expect(outlook?.host).toBe('outlook.office365.com');
      expect(outlook?.password).toBe('my-custom-app-pass');
    });

    it('decodes RFC 2047 headers, quoted-printable HTML, and IMAP UID FETCH responses', () => {
      const encodedSubject = '=?UTF-8?B?UHJvY2Vzc28gU2VsZXRpdm8g4oCTIEVudHJldmlzdGE=?=';
      expect(decodeMimeHeader(encodedSubject)).toBe('Processo Seletivo – Entrevista');

      const mimeHtml = `Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>Ol=C3=A1! Queremos <b>agendar uma entrevista</b> com voc=C3=AA.</p>`;
      expect(extractPlainTextFromMimeBody(mimeHtml)).toBe('Olá! Queremos agendar uma entrevista com você.');

      const headerBlock =
        'From: Talent <talent@acme.com>\r\nSubject: Convite para entrevista - Acme\r\nMessage-ID: <msg-101@acme.com>\r\n\r\n';
      const bodyBlock = 'Olá! Gostaríamos de agendar uma entrevista técnica.';
      const rawFetch = [
        `* 1 FETCH (UID 501 BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {${Buffer.byteLength(headerBlock)}}`,
        `${headerBlock} BODY[TEXT] {${Buffer.byteLength(bodyBlock)}}`,
        `${bodyBlock})`,
        'A4 OK Fetch completed',
      ].join('\r\n');

      const parsed = parseImapFetchResponse(rawFetch);
      expect(parsed).toEqual([
        {
          uid: 501,
          messageId: '<msg-101@acme.com>',
          from: 'Talent <talent@acme.com>',
          subject: 'Convite para entrevista - Acme',
          date: undefined,
          bodyExcerpt: 'Olá! Gostaríamos de agendar uma entrevista técnica.',
        },
      ]);
    });

    it('classifies recruiting emails, updates application status idempotently, and notifies WhatsApp', async () => {
      process.env.EMAIL_ADDRESS = 'user@gmail.com';
      process.env.EMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';

      const repo = new ApplicationRepository(storageFile);
      const tracking = new ApplicationTrackingService(repo);
      const sendMessage = jest.fn().mockResolvedValue({});
      const emailSync = new EmailSyncService(
        repo,
        tracking,
        { sendMessage } as unknown as WhatsappService,
      );

      const acmeApp = await tracking.trackApplication({
        title: 'Full Stack Engineer',
        company: 'Acme',
        status: 'applied',
      });
      const betaApp = await tracking.trackApplication({
        title: 'Node.js Developer',
        company: 'BetaCorp',
        status: 'interview',
      });

      const mockEmails = [
        {
          uid: 10,
          messageId: '<invite-1@greenhouse.io>',
          from: 'Acme Recruiting <no-reply@greenhouse.io>',
          subject: 'Convite para entrevista — Acme',
          bodyExcerpt: 'Olá! Queremos agendar uma entrevista com o time de engenharia da Acme.',
        },
        {
          uid: 11,
          messageId: '<reject-2@lever.co>',
          from: 'BetaCorp Talent <no-reply@hire.lever.co>',
          subject: 'Update on your BetaCorp application',
          bodyExcerpt: 'Thank you for interviewing with BetaCorp. Unfortunately, we decided not to proceed.',
        },
        {
          uid: 12,
          messageId: '<newsletter@shop.com>',
          from: 'Promo <promo@shop.com>',
          subject: '50% OFF today',
          bodyExcerpt: 'Buy now!',
        },
      ];

      expect(classifyRecruitmentEmail(mockEmails[0], [acmeApp]).newStatus).toBe('interview');

      // First sync applies 2 updates and sends 1 batch WhatsApp message
      const firstRun = await emailSync.syncInbox(async () => mockEmails);
      expect(firstRun.scannedEmails).toBe(3);
      expect(firstRun.updatesApplied).toHaveLength(2);
      expect(sendMessage).toHaveBeenCalledTimes(1);

      const updatedAcme = await tracking.getApplication(acmeApp.id);
      const updatedBeta = await tracking.getApplication(betaApp.id);
      expect(updatedAcme.status).toBe('interview');
      expect(updatedBeta.status).toBe('rejected');

      // Second sync with same emails skips already processed Message-IDs
      const secondRun = await emailSync.syncInbox(async () => mockEmails);
      expect(secondRun.skippedAlreadyProcessed).toBe(2);
      expect(secondRun.updatesApplied).toHaveLength(0);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });
});
