import { Test, TestingModule } from '@nestjs/testing';
import { TaskService } from './task-service.service';
import { WhatsappService } from '../whatsapp-service/whatsapp-service.service';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import { JobDigestFormatter } from './job-digest.formatter';
import { LIOAPPLY_INSTANCE } from '@lioapply/core';

describe('TaskService', () => {
  let service: TaskService;
  let mockBotService: { sendMessage: jest.Mock };
  let mockHistoryRepository: { getRecentJobs: jest.Mock; save: jest.Mock };
  let mockLioApply: { searchAndClassify: jest.Mock };

  beforeEach(async () => {
    process.env.INSTANCE_NAME = 'test-instance';
    process.env.WHATSAPP_NUMBER = '5511999999999';
    mockBotService = {
      sendMessage: jest.fn(),
    };

    mockHistoryRepository = {
      getRecentJobs: jest.fn().mockResolvedValue([]),
      save: jest
        .fn()
        .mockResolvedValue([{ id: 42, url: 'https://example.com/job/1' }]),
    };

    mockLioApply = {
      searchAndClassify: jest.fn().mockResolvedValue({
        rawCount: 5,
        uniqueCandidates: [],
        approvedJobs: [
          {
            title: 'Desenvolvedor Node.js Pleno',
            company: 'LioApply',
            score: 90,
            reason: 'Aprovada',
            url: 'https://example.com/job/1',
            description: 'Node.js, TypeScript, NestJS',
            previewText: 'Node.js, TypeScript, NestJS',
          },
        ],
        digestText: 'Digest',
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TaskService,
        JobDigestFormatter,
        { provide: WhatsappService, useValue: mockBotService },
        { provide: JobHistoryRepository, useValue: mockHistoryRepository },
        { provide: LIOAPPLY_INSTANCE, useValue: mockLioApply },
      ],
    }).compile();

    service = module.get<TaskService>(TaskService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('delegates scraping and classification to the createLioApply API, saves IDs, and sends WhatsApp digest', async () => {
    const approved = await service.runScrapeJob();

    expect(mockLioApply.searchAndClassify).toHaveBeenCalledTimes(1);
    expect(mockHistoryRepository.save).toHaveBeenCalledTimes(1);
    expect(approved[0].id).toBe(42);
    expect(mockBotService.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('sends a friendly WhatsApp alert when all classifier providers are exhausted', async () => {
    mockLioApply.searchAndClassify.mockResolvedValueOnce({
      rawCount: 4,
      uniqueCandidates: [{ title: 'Dev', company: 'X', text: 'Y', url: 'https://x' }],
      approvedJobs: [],
      digestText: '',
      classifierExhaustedMessage: '⚠️ *Limite de IA atingido no LioApply*',
    });

    const approved = await service.runScrapeJob();

    expect(approved).toEqual([]);
    expect(mockHistoryRepository.save).not.toHaveBeenCalled();
    expect(mockBotService.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('Limite de IA atingido no LioApply'),
      }),
    );
  });

  it('logs structured summary metrics at the end of runScrapeJob and exposes getLastRunMetrics (#31)', async () => {
    const logSpy = jest.spyOn((service as any).logger, 'log');

    mockLioApply.searchAndClassify.mockResolvedValueOnce({
      rawCount: 8,
      uniqueCandidates: [
        { title: 'Node Dev', company: 'Acme', text: 'Node', url: 'https://acme.com/1' },
        { title: 'React Dev', company: 'Beta', text: 'React', url: 'https://beta.com/2' },
      ],
      approvedJobs: [
        {
          title: 'Node Dev',
          company: 'Acme',
          score: 88,
          reason: 'Fit',
          url: 'https://example.com/job/1',
          description: 'Node',
          previewText: 'Node',
        },
      ],
      digestText: 'Digest',
      metrics: {
        startedAt: '2026-12-06T00:00:00.000Z',
        finishedAt: '2026-12-06T00:00:02.000Z',
        totalDurationMs: 2000,
        scraping: {
          durationMs: 1200,
          rawCount: 8,
          byProvider: { remotive: 5, 'google-dork': 3 },
          failures: [{ provider: 'indeed', query: 'Node', error: 'HTTP 403' }],
        },
        deduplication: { duplicatesRemoved: 6, uniqueCandidates: 2 },
        classification: {
          provider: 'groq',
          durationMs: 750,
          evaluatedCount: 2,
          approvedCount: 1,
          exhausted: false,
        },
        errors: ['[scrape:indeed] HTTP 403'],
      },
    });

    await service.runScrapeJob();

    const lastMetrics = service.getLastRunMetrics();
    expect(lastMetrics).toMatchObject({
      scraping: {
        rawCount: 8,
        byProvider: { remotive: 5, 'google-dork': 3 },
        failures: [{ provider: 'indeed', query: 'Node', error: 'HTTP 403' }],
      },
      deduplication: { duplicatesRemoved: 6, uniqueCandidates: 2 },
      classification: { provider: 'groq', evaluatedCount: 2, approvedCount: 1 },
      persistence: { savedCount: 1, whatsappNotified: true },
      errors: ['[scrape:indeed] HTTP 403'],
    });

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('📊 [Metrics] Resumo da execução: {'));
  });

  it('prunes expired sent_jobs while preserving non-skipped tracked applications (#33)', async () => {
    const queryMock = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ reg: 'job_applications' }] })
      .mockResolvedValueOnce({ rowCount: 4 });

    const repo = new JobHistoryRepository();
    (repo as any).pool = { query: queryMock };

    const removed = await repo.pruneExpiredJobs(60);
    expect(removed).toBe(4);
    expect(queryMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("AND a.status <> 'skipped'"),
      [60],
    );
  });
});
