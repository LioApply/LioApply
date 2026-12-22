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

  it('routes self-chat and @lid messages to LioAgentService while ignoring bot echoes and other fromMe chats', async () => {
    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const sendMessage = jest
      .fn()
      .mockResolvedValue({ key: { id: 'bot-msg-1' } });
    const chat = jest.fn().mockResolvedValue({
      reply: 'Buscando vagas agora!',
      steps: 1,
    });

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage } as unknown as WhatsappService,
      undefined,
      { chat } as unknown as LioAgentService,
    );

    // Self-chat message (fromMe: true to own number) must activate the agent
    const selfRes = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      sender: '5511999999999@s.whatsapp.net',
      data: {
        key: {
          id: 'user-msg-1',
          remoteJid: '5511999999999@s.whatsapp.net',
          fromMe: true,
        },
        message: { conversation: 'Busca vagas de Node.js' },
      },
    });
    expect(selfRes).toEqual({ status: 'completed', command: 'agent', steps: 1 });
    expect(chat).toHaveBeenCalledWith(
      'wa:5511999999999',
      'Busca vagas de Node.js',
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Buscando vagas agora!' }),
    );

    // Bot reply echoed back by Evolution API must be ignored (no infinite loop)
    const echoById = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      sender: '5511999999999@s.whatsapp.net',
      data: {
        key: {
          id: 'bot-msg-1',
          remoteJid: '5511999999999@s.whatsapp.net',
          fromMe: true,
        },
        message: { conversation: 'texto qualquer' },
      },
    });
    expect(echoById).toEqual({ status: 'ignored', reason: 'botEcho' });

    const echoByText = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      sender: '5511999999999@s.whatsapp.net',
      data: {
        key: {
          id: 'bot-msg-2',
          remoteJid: '5511999999999@s.whatsapp.net',
          fromMe: true,
        },
        message: { conversation: 'Buscando vagas agora!' },
      },
    });
    expect(echoByText).toEqual({ status: 'ignored', reason: 'botEcho' });

    // fromMe message to a DIFFERENT contact must still be ignored
    const otherFromMe = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      sender: '5511999999999@s.whatsapp.net',
      data: {
        key: {
          id: 'other-1',
          remoteJid: '5521888888888@s.whatsapp.net',
          fromMe: true,
        },
        message: { conversation: 'oi amigo' },
      },
    });
    expect(otherFromMe).toEqual({ status: 'ignored', reason: 'fromMe' });

    // @lid JID resolved via key.remoteJidAlt
    const lidRes = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      data: {
        key: {
          id: 'lid-1',
          remoteJid: '1234567890@lid',
          remoteJidAlt: '5511777777777@s.whatsapp.net',
          fromMe: false,
        },
        message: { conversation: 'Oi Lio' },
      },
    });
    expect(lidRes).toEqual({ status: 'completed', command: 'agent', steps: 1 });
    expect(chat).toHaveBeenCalledWith('wa:5511777777777', 'Oi Lio');
  });

  it('catches LioAgentService errors and replies with a friendly error message on WhatsApp', async () => {
    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const sendMessage = jest.fn().mockResolvedValue({});
    const chat = jest.fn().mockRejectedValue(new Error('Provider timeout'));

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage } as unknown as WhatsappService,
      undefined,
      { chat } as unknown as LioAgentService,
    );

    const res = await cmdService.handleWebhook({
      event: 'messages.upsert',
      instance: 'bot',
      data: {
        key: { remoteJid: '5511666666666@s.whatsapp.net', fromMe: false },
        message: { conversation: 'Procura vagas' },
      },
    });

    expect(res).toEqual({
      status: 'error',
      command: 'agent',
      message: 'Provider timeout',
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('Provider timeout'),
      }),
    );
  });

  it('recognizes fromMe messages sent to configured WHATSAPP_NUMBER even with Brazilian 9th-digit mismatch', async () => {
    const prevNumber = process.env.WHATSAPP_NUMBER;
    process.env.WHATSAPP_NUMBER = '5579981298777';

    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const sendMessage = jest
      .fn()
      .mockResolvedValue({ key: { id: 'bot-reply-9' } });
    const chat = jest.fn().mockResolvedValue({
      reply: 'Aqui está o resumo!',
      steps: 1,
    });

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage } as unknown as WhatsappService,
      undefined,
      { chat } as unknown as LioAgentService,
    );

    try {
      const res = await cmdService.handleWebhook({
        event: 'messages.upsert',
        instance: 'teste',
        sender: '557988043018@s.whatsapp.net',
        data: {
          key: {
            id: 'user-9th-1',
            remoteJid: '557981298777@s.whatsapp.net',
            fromMe: true,
          },
          message: { conversation: '/board' },
        },
      });
      expect(res).toEqual({ status: 'completed', command: 'agent', steps: 1 });
      expect(chat).toHaveBeenCalledWith('wa:557981298777', '/board');
    } finally {
      if (prevNumber === undefined) delete process.env.WHATSAPP_NUMBER;
      else process.env.WHATSAPP_NUMBER = prevNumber;
    }
  });

  it('ignores webhooks from other instances and drops cross-instance bot echoes even when fromMe is false', async () => {
    const prevInstance = process.env.INSTANCE_NAME;
    process.env.INSTANCE_NAME = 'teste';

    const repo = new ApplicationRepository(path.join(tmpDir, 'apps.json'));
    const tracking = new ApplicationTrackingService(repo);
    const sendMessage = jest
      .fn()
      .mockResolvedValue({ key: { id: 'bot-msg-99' } });
    const chat = jest.fn().mockResolvedValue({
      reply: 'Resposta única do Lio',
      steps: 1,
    });

    const cmdService = new WhatsappCommandService(
      tracking,
      { sendMessage } as unknown as WhatsappService,
      undefined,
      { chat } as unknown as LioAgentService,
    );

    try {
      const otherInst = await cmdService.handleWebhook({
        event: 'messages.upsert',
        instance: 'Miniboss',
        data: {
          key: {
            id: 'other-inst-1',
            remoteJid: '557988043018@s.whatsapp.net',
            fromMe: false,
          },
          message: { conversation: 'oi' },
        },
      });
      expect(otherInst).toEqual({ status: 'ignored', reason: 'instance' });
      expect(chat).not.toHaveBeenCalled();

      const okRes = await cmdService.handleWebhook({
        event: 'messages.upsert',
        instance: 'teste',
        data: {
          key: {
            id: 'u1',
            remoteJid: '557981298777@s.whatsapp.net',
            fromMe: false,
          },
          message: { conversation: 'oi lio' },
        },
      });
      expect(okRes).toEqual({ status: 'completed', command: 'agent', steps: 1 });

      // Bot reply coming back as fromMe: false from another chat/instance must still be dropped
      const crossEcho = await cmdService.handleWebhook({
        event: 'messages.upsert',
        instance: 'teste',
        data: {
          key: {
            id: 'cross-1',
            remoteJid: '557981298777@s.whatsapp.net',
            fromMe: false,
          },
          message: { conversation: 'Resposta única do Lio' },
        },
      });
      expect(crossEcho).toEqual({ status: 'ignored', reason: 'botEcho' });
      expect(chat).toHaveBeenCalledTimes(1);
    } finally {
      if (prevInstance === undefined) delete process.env.INSTANCE_NAME;
      else process.env.INSTANCE_NAME = prevInstance;
    }
  });
});
