import { Test, TestingModule } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ApplicationRepository } from '../../repositories/application.repository';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import { LioAgentService } from '../agent/lio-agent.service';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';
import { WhatsappCommandService } from './whatsapp-command.service';
import { WhatsappService } from './whatsapp-service.service';

describe('WhatsappService & WhatsappCommandService (#32)', () => {
  let service: WhatsappService;
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-wacmd-'));
    const module: TestingModule = await Test.createTestingModule({
      providers: [WhatsappService],
    }).compile();

    service = module.get<WhatsappService>(WhatsappService);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('handles /help, /applied <id>, /skip <id>, /status and delegates /cv to CvOptimizationService', async () => {
    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const historyRepo = {
      getJobById: jest.fn().mockImplementation(async (id: number) => ({
        id,
        title: `Job #${id}`,
        company: 'Acme',
        url: `https://acme.com/jobs/${id}`,
      })),
    } as unknown as JobHistoryRepository;
    const tracking = new ApplicationTrackingService(repo, historyRepo);
    const sendMessage = jest.fn().mockResolvedValue({});
    const handleCv = jest
      .fn()
      .mockResolvedValue({ status: 'completed', fileName: 'cv.pdf' });

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage } as unknown as WhatsappService,
      { handleEvolutionWebhook: handleCv } as unknown as CvOptimizationService,
    );

    const makePayload = (text: string) => ({
      instance: 'bot',
      data: {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
        message: { conversation: text },
      },
    });

    const helpRes = await cmdService.handleWebhook(makePayload('/help'));
    expect(helpRes).toEqual({ status: 'completed', command: 'help' });
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('/applied <ID>'),
      }),
    );

    const appliedRes = await cmdService.handleWebhook(
      makePayload('/applied #42'),
    );
    expect(appliedRes).toMatchObject({
      status: 'completed',
      command: 'applied',
      jobStatus: 'applied',
    });

    const skipRes = await cmdService.handleWebhook(makePayload('/skip 7'));
    expect(skipRes).toMatchObject({
      status: 'completed',
      command: 'skip',
      jobStatus: 'skipped',
    });

    const statusRes = await cmdService.handleWebhook(makePayload('/status'));
    expect(statusRes).toMatchObject({ status: 'completed', command: 'status' });
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('Aplicadas: 1'),
      }),
    );

    await cmdService.handleWebhook(makePayload('/cv 42'));
    expect(handleCv).toHaveBeenCalledTimes(1);
  });

  it('imports supported WhatsApp document attachments and forwards extracted text to LioAgentService', async () => {
    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const sendMessage = jest.fn().mockResolvedValue({});
    const getBase64FromMediaMessage = jest.fn().mockResolvedValue({
      base64: Buffer.from('name: João Dev\nsummary: Fullstack Node/React').toString('base64'),
      mimetype: 'text/plain',
    });
    const chat = jest.fn().mockResolvedValue({
      reply: 'Li seu currículo João Dev!',
      steps: 1,
    });

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage, getBase64FromMediaMessage } as unknown as WhatsappService,
      undefined,
      { chat } as unknown as LioAgentService,
    );

    const payload = {
      instance: 'bot',
      data: {
        key: { remoteJid: '5511888888888@s.whatsapp.net', fromMe: false },
        message: {
          documentMessage: {
            fileName: 'curriculo.txt',
            mimetype: 'text/plain',
            caption: 'Atualiza meu cv',
          },
        },
      },
    };

    const res = await cmdService.handleWebhook(payload);
    expect(res).toMatchObject({
      status: 'completed',
      command: 'document_import',
      fileName: 'curriculo.txt',
    });
    expect(getBase64FromMediaMessage).toHaveBeenCalledWith('bot', payload.data);
    expect(chat).toHaveBeenCalledWith(
      'wa:5511888888888',
      expect.stringContaining('João Dev'),
    );
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Li seu currículo João Dev!' }),
    );
  });
});
