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
import {
  classifyRecruitmentEmail,
  EmailSyncService,
} from './email-sync.service';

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
      await expect(service.getApplication(2)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('validates CreateApplicationDto and UpdateApplicationDto at runtime', () => {
      expect(() => CreateApplicationDto.validate({})).toThrow(
        BadRequestException,
      );
      expect(() =>
        CreateApplicationDto.validate({ title: 'Dev', status: 'invalid' }),
      ).toThrow(BadRequestException);
      const valid = CreateApplicationDto.validate({
        title: '  Full Stack  ',
        status: 'applied',
      });
      expect(valid.title).toBe('Full Stack');

      expect(() => UpdateApplicationDto.validate({ status: 'bogus' })).toThrow(
        BadRequestException,
      );
      expect(
        UpdateApplicationDto.validate({ status: 'offer', notes: 'OK' }).status,
      ).toBe('offer');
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
        CreateApplicationDto.validate({
          title: 'Frontend React',
          company: 'Nubank',
          status: 'applied',
        }),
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
      const encodedSubject =
        '=?UTF-8?B?UHJvY2Vzc28gU2VsZXRpdm8g4oCTIEVudHJldmlzdGE=?=';
      expect(decodeMimeHeader(encodedSubject)).toBe(
        'Processo Seletivo – Entrevista',
      );

      const mimeHtml = `Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>Ol=C3=A1! Queremos <b>agendar uma entrevista</b> com voc=C3=AA.</p>`;
      expect(extractPlainTextFromMimeBody(mimeHtml)).toBe(
        'Olá! Queremos agendar uma entrevista com você.',
      );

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
      const emailSync = new EmailSyncService(repo, tracking, {
        sendMessage,
      } as unknown as WhatsappService);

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
          bodyExcerpt:
            'Olá! Queremos agendar uma entrevista com o time de engenharia da Acme.',
        },
        {
          uid: 11,
          messageId: '<reject-2@lever.co>',
          from: 'BetaCorp Talent <no-reply@hire.lever.co>',
          subject: 'Update on your BetaCorp application',
          bodyExcerpt:
            'Thank you for interviewing with BetaCorp. Unfortunately, we decided not to proceed.',
        },
        {
          uid: 12,
          messageId: '<newsletter@shop.com>',
          from: 'Promo <promo@shop.com>',
          subject: '50% OFF today',
          bodyExcerpt: 'Buy now!',
        },
      ];

      expect(classifyRecruitmentEmail(mockEmails[0], [acmeApp]).newStatus).toBe(
        'interview',
      );

      // First sync applies 2 updates, advances UID cursor to 12, and sends 1 batch WhatsApp message
      const fetchCalls: number[] = [];
      const firstRun = await emailSync.syncInbox(
        async (_cfg, _max, afterUid = 0) => {
          fetchCalls.push(afterUid);
          return mockEmails.filter((e) => e.uid > afterUid);
        },
      );
      expect(firstRun.scannedEmails).toBe(3);
      expect(firstRun.updatesApplied).toHaveLength(2);
      expect(sendMessage).toHaveBeenCalledTimes(1);

      const updatedAcme = await tracking.getApplication(acmeApp.id);
      const updatedBeta = await tracking.getApplication(betaApp.id);
      expect(updatedAcme.status).toBe('interview');
      expect(updatedBeta.status).toBe('rejected');

      // Second sync passes afterUid=12 cursor so 0 old emails are re-fetched
      const secondRun = await emailSync.syncInbox(
        async (_cfg, _max, afterUid = 0) => {
          fetchCalls.push(afterUid);
          return mockEmails.filter((e) => e.uid > afterUid);
        },
      );
      expect(fetchCalls).toEqual([0, 12]);
      expect(secondRun.scannedEmails).toBe(0);
      expect(secondRun.updatesApplied).toHaveLength(0);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it('auto-discovers untracked applications and uses batch LLM classification for natural recruiter emails', async () => {
      process.env.EMAIL_ADDRESS = 'user@gmail.com';
      process.env.EMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';

      const repo = new ApplicationRepository(storageFile);
      const tracking = new ApplicationTrackingService(repo);
      const sendMessage = jest.fn().mockResolvedValue({});
      const mockHistory = {
        getRecentJobs: jest.fn().mockResolvedValue([
          {
            id: 77,
            title: 'AI Engineer Pleno',
            company: 'Vercel',
            url: 'https://vercel.com/jobs/77',
          },
        ]),
        getJobById: jest.fn().mockResolvedValue({
          id: 77,
          title: 'AI Engineer Pleno',
          company: 'Vercel',
          url: 'https://vercel.com/jobs/77',
        }),
      } as unknown as JobHistoryRepository;
      const trackingWithHistory = new ApplicationTrackingService(
        repo,
        mockHistory,
      );

      const chatCompletion = jest.fn().mockResolvedValue(
        JSON.stringify({
          decisions: [
            {
              uid: 201,
              action: 'create',
              sentJobId: 77,
              title: 'AI Engineer Pleno',
              company: 'Vercel',
              status: 'applied',
              summary: 'Confirmação de candidatura na Vercel',
            },
            {
              uid: 202,
              action: 'create',
              title: 'Full Stack Developer',
              company: 'Linear',
              status: 'interview',
              summary: 'Recrutadora convidou para bate-papo quinta às 15h',
            },
          ],
        }),
      );

      const optInChat = jest.fn();
      const mockLlmProvider = {
        id: 'groq',
        supportsChat: true,
        isConfigured: () => true,
        resolveChatConfig: () => ({
          providerLabel: 'Groq',
          model: 'test',
          apiKey: 'k',
          baseUrl: 'u',
        }),
        chatCompletion,
      };

      const emailSync = new EmailSyncService(
        repo,
        trackingWithHistory,
        { sendMessage } as unknown as WhatsappService,
        mockHistory,
        [
          {
            ...mockLlmProvider,
            explicitOnly: true,
            chatCompletion: optInChat,
          } as any,
          mockLlmProvider as any,
        ],
      );

      const inbox = [
        {
          uid: 201,
          messageId: '<vercel-apply@ashbyhq.com>',
          from: 'Vercel Careers <no-reply@ashbyhq.com>',
          subject: 'Thanks for applying to Vercel!',
          bodyExcerpt: 'We received your application for AI Engineer Pleno.',
        },
        {
          uid: 202,
          messageId: '<linear-chat@linear.app>',
          from: 'Sarah (Linear Talent) <sarah@linear.app>',
          subject: 'Your profile & Linear',
          bodyExcerpt:
            'Oi! Curtimos muito seu perfil na vaga Full Stack, tem 30 min quinta às 15h?',
        },
        {
          uid: 203,
          messageId: '<bank@nubank.com.br>',
          from: 'Conta <no-reply@nubank.com.br>',
          subject: 'Sua fatura fechou',
          bodyExcerpt: 'Valor total R$ 100,00',
        },
      ];

      // Notice: job_applications starts completely EMPTY — agent discovers both automatically!
      const res = await emailSync.syncInbox(async () => inbox);
      expect(optInChat).not.toHaveBeenCalled();
      expect(chatCompletion).toHaveBeenCalledTimes(1);
      // Bank invoice (uid 203) was dropped by zero-cost pre-filter before hitting LLM
      expect(chatCompletion.mock.calls[0][0][1].content).not.toContain(
        'fatura fechou',
      );
      expect(res.updatesApplied).toHaveLength(2);

      const { applications } = await tracking.listApplications();
      expect(applications).toHaveLength(2);
      expect(applications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            company: 'Vercel',
            sentJobId: 77,
            status: 'applied',
          }),
          expect.objectContaining({ company: 'Linear', status: 'interview' }),
        ]),
      );
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringContaining('auto-registrada'),
        }),
      );
    });
  });
});
