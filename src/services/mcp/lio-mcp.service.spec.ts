import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  McpClassifyJobsOutput,
  McpDeduplicateJobsOutput,
  McpOptimizeCvOutput,
} from '../../interfaces/mcp/mcp.interface';
import { JobDeduplicationService } from '../../utils/deduplication';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { StagehandBrowserService } from '../browser/stagehand-browser.service';
import { ClassifierService } from '../classifier/classifier.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';
import { LioMcpService } from './lio-mcp.service';

describe('LioMcpService', () => {
  let tmpDir: string;
  let mockHome: {
    getPaths: jest.Mock;
    ensureInitialized: jest.Mock;
    readConfig: jest.Mock;
    updateConfig: jest.Mock;
    readCvYaml: jest.Mock;
    updateCvYaml: jest.Mock;
  };
  let mockBrowser: Record<string, jest.Mock>;
  let mockClassifier: {
    getActiveProviderName: jest.Mock;
    initializeProvider: jest.Mock;
    evaluateJobsBatch: jest.Mock;
  };
  let mockCvService: {
    optimizeForJobInput: jest.Mock;
    compileFromPatch: jest.Mock;
  };
  let mockTracking: {
    listApplications: jest.Mock;
    trackApplication: jest.Mock;
    updateApplication: jest.Mock;
  };
  let service: LioMcpService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-mcp-test-'));
    const resultsDir = path.join(tmpDir, 'results');
    fs.mkdirSync(resultsDir, { recursive: true });

    mockHome = {
      getPaths: jest.fn().mockReturnValue({
        homeDir: tmpDir,
        envFile: path.join(tmpDir, '.env'),
        configFile: path.join(tmpDir, 'config.yaml'),
        cvFile: path.join(tmpDir, 'cv.yaml'),
        browserProfileDir: path.join(tmpDir, 'browser-profile'),
        applicationsFile: path.join(tmpDir, 'applications.json'),
        resultsDir,
      }),
      ensureInitialized: jest.fn().mockReturnValue({
        homeDir: tmpDir,
        resultsDir,
      }),
      readConfig: jest.fn().mockReturnValue({
        version: 1,
        onboarded: true,
        profile: {
          targetRoles: ['Desenvolvedor Backend'],
          stack: ['TypeScript', 'Node.js'],
          seniority: ['junior', 'pleno'],
          excludedTerms: ['senior'],
          workModes: ['remote'],
          locations: ['Brasil'],
          languages: ['pt-BR'],
        },
        sources: [],
        browser: { engine: 'stagehand', headless: true, timeoutMs: 30000 },
        schedule: { enabled: false, cron: '0 * * * *', notifyWhatsapp: false },
        ai: { provider: 'groq' },
      }),
      updateConfig: jest
        .fn()
        .mockImplementation((patch: Record<string, unknown>) => ({ ...patch })),
      readCvYaml: jest.fn().mockReturnValue({ name: 'Dev' }),
      updateCvYaml: jest.fn().mockReturnValue(path.join(tmpDir, 'cv.yaml')),
    };

    mockBrowser = {
      safeLogin: jest.fn().mockResolvedValue({
        sessionId: 's1',
        url: 'https://linkedin.com/login',
        message: 'ok',
      }),
      navigate: jest.fn().mockResolvedValue({
        sessionId: 's1',
        url: 'https://jobs.example/1',
        title: 'Vaga',
        blockedGate: null,
      }),
      resumeAfterHandoff: jest.fn().mockResolvedValue({
        sessionId: 's1',
        url: 'https://jobs.example/1',
        title: 'Vaga',
        blockedGate: null,
      }),
      extract: jest
        .fn()
        .mockResolvedValue({ sessionId: 's1', data: { title: 'Dev' } }),
      observe: jest.fn().mockResolvedValue({ sessionId: 's1', actions: [] }),
      act: jest
        .fn()
        .mockResolvedValue({ sessionId: 's1', result: { ok: true } }),
      uploadFile: jest
        .fn()
        .mockResolvedValue({ sessionId: 's1', uploaded: 'cv.pdf' }),
      screenshot: jest.fn().mockResolvedValue({
        sessionId: 's1',
        path: path.join(resultsDir, 'shot.png'),
      }),
      closeSession: jest.fn().mockResolvedValue({ closed: true }),
      onModuleDestroy: jest.fn().mockResolvedValue(undefined),
    };

    mockClassifier = {
      getActiveProviderName: jest.fn().mockReturnValue('jev'),
      initializeProvider: jest.fn(),
      evaluateJobsBatch: jest
        .fn()
        .mockResolvedValue([
          { shouldApply: true, score: 92, reason: 'Excelente aderência' },
        ]),
    };

    mockCvService = {
      optimizeForJobInput: jest.fn().mockResolvedValue({
        fileName: 'Curriculo_Acme.pdf',
        pdfBuffer: Buffer.from('%PDF-1.4 fake'),
        evaluation: {
          isCredible: true,
          credibilityProbability: 0.96,
          atsScore: 91,
          summaryReason: 'Alto alinhamento ATS',
        },
      }),
      compileFromPatch: jest.fn().mockResolvedValue({
        fileName: 'Curriculo_Compiled.pdf',
        pdfBuffer: Buffer.from('%PDF-1.4 compiled'),
        evaluation: {
          isCredible: true,
          credibilityProbability: 1,
          atsScore: 90,
          summaryReason: 'Zero LLM',
        },
      }),
    };

    mockTracking = {
      listApplications: jest.fn().mockResolvedValue({
        summary: { total: 1, byStatus: { applied: 1 } },
        applications: [
          {
            id: 10,
            title: 'Backend Engineer',
            company: 'AlreadyAppliedCorp',
            url: 'https://acme.com/already',
            status: 'applied',
          },
        ],
      }),
      trackApplication: jest
        .fn()
        .mockResolvedValue({ id: 11, title: 'Dev', status: 'saved' }),
      updateApplication: jest
        .fn()
        .mockResolvedValue({ id: 11, status: 'interview' }),
    };

    service = new LioMcpService(
      mockHome as unknown as LioApplyHomeService,
      mockBrowser as unknown as StagehandBrowserService,
      new JobDeduplicationService(),
      mockClassifier as unknown as ClassifierService,
      mockCvService as unknown as CvOptimizationService,
      mockTracking as unknown as ApplicationTrackingService,
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('registers all 21 agent-focused MCP tools across browser, filter, CV, and state groups', () => {
    const names = service.listToolDefinitions().map((t) => t.name);
    expect(names).toHaveLength(21);
    expect(names).toContain('lioapply_browser_navigate');
    expect(names).toContain('lioapply_browser_resume_handoff');
    expect(names).toContain('lioapply_deduplicate_jobs');
    expect(names).toContain('lioapply_classify_jobs');
    expect(names).toContain('lioapply_get_classification_rubric');
    expect(names).toContain('lioapply_compile_cv');
    expect(names).toContain('lioapply_optimize_cv');
    expect(names).toContain('lioapply_config_read');
    expect(names).toContain('lioapply_list_applications');
  });

  it('deduplicates intra-batch and already-tracked jobs by title/company and canonical URL', async () => {
    const res = (await service.callTool('lioapply_deduplicate_jobs', {
      jobs: [
        {
          title: 'Backend Engineer',
          company: 'AlreadyAppliedCorp',
          url: 'https://acme.com/already?utm_source=x',
        },
        {
          title: 'Dev Node.js',
          company: 'StartupX',
          url: 'https://startupx.io/jobs/1?ref=123',
        },
        {
          title: 'Dev Node.js',
          company: 'StartupX',
          url: 'https://startupx.io/jobs/1?ref=456',
        },
      ],
    })) as McpDeduplicateJobsOutput;

    expect(res.totalInput).toBe(3);
    expect(res.uniqueCount).toBe(1);
    expect(res.duplicatesRemoved).toBe(2);
    expect(res.uniqueJobs[0].title).toBe('Dev Node.js');
  });

  it('deduplicates and classifies candidate jobs with the active profile', async () => {
    const res = (await service.callTool('lioapply_classify_jobs', {
      jobs: [
        {
          title: 'Dev Node.js',
          company: 'StartupX',
          url: 'https://startupx.io/1',
          description: 'Node/TS',
        },
        {
          title: 'Dev Node.js',
          company: 'StartupX',
          url: 'https://startupx.io/1?src=dup',
          description: 'Node/TS',
        },
      ],
    })) as McpClassifyJobsOutput;

    expect(mockClassifier.evaluateJobsBatch).toHaveBeenCalledTimes(1);
    expect(mockClassifier.evaluateJobsBatch).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Dev Node.js' }),
      ]),
      expect.objectContaining({
        targetRoles: ['Desenvolvedor Backend'],
        targetTechnologies: ['TypeScript', 'Node.js'],
      }),
      undefined,
    );
    expect(res.provider).toBe('jev');
    expect(res.totalInput).toBe(2);
    expect(res.uniqueEvaluated).toBe(1);
    expect(res.duplicatesRemoved).toBe(1);
    expect(res.approvedCount).toBe(1);
    expect(res.approvedJobs[0].score).toBe(92);
  });

  it('returns the System-One classification rubric and mapped criteria state', async () => {
    const res = (await service.callTool('lioapply_get_classification_rubric', {
      profile: { targetRoles: ['Fullstack'] },
    })) as {
      rubric: Record<string, unknown>;
      userCriteriaState: { desired_roles: string[] };
    };

    expect(res.rubric).toHaveProperty('matches_profile');
    expect(res.rubric).toHaveProperty('is_actual_job_offer');
    expect(res.userCriteriaState.desired_roles).toEqual(['Fullstack']);
  });

  it('delegates Stagehand browser tools including handoff resumption', async () => {
    await service.callTool('lioapply_browser_safe_login', {
      url: 'https://linkedin.com/login',
    });
    await service.callTool('lioapply_browser_navigate', {
      url: 'https://jobs.example/1',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_resume_handoff', {
      handoffId: 'h1',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_extract', {
      instruction: 'extraia vagas',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_observe', {
      instruction: 'botões',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_act', {
      instruction: 'clique em aplicar',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_upload', {
      filePath: '/tmp/cv.pdf',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_screenshot', {
      fileName: 'shot.png',
      sessionId: 's1',
    });
    await service.callTool('lioapply_browser_close', { sessionId: 's1' });

    expect(mockBrowser.safeLogin).toHaveBeenCalledTimes(1);
    expect(mockBrowser.navigate).toHaveBeenCalledWith(
      'https://jobs.example/1',
      's1',
    );
    expect(mockBrowser.resumeAfterHandoff).toHaveBeenCalledWith('h1', 's1');
    expect(mockBrowser.extract).toHaveBeenCalledWith('extraia vagas', 's1');
    expect(mockBrowser.observe).toHaveBeenCalledWith('botões', 's1');
    expect(mockBrowser.act).toHaveBeenCalledWith('clique em aplicar', 's1');
    expect(mockBrowser.uploadFile).toHaveBeenCalledWith(
      '/tmp/cv.pdf',
      undefined,
      's1',
    );
    expect(mockBrowser.screenshot).toHaveBeenCalledWith('shot.png', 's1');
    expect(mockBrowser.closeSession).toHaveBeenCalledWith('s1');
  });

  it('forwards optional selector for lioapply_browser_extract and lioapply_browser_observe', async () => {
    await service.callTool('lioapply_browser_extract', {
      instruction: 'extraia vagas',
      sessionId: 's1',
      selector: '.jobs-search-results-list',
    });
    await service.callTool('lioapply_browser_observe', {
      instruction: 'botões',
      sessionId: 's1',
      selector: 'main',
    });

    expect(mockBrowser.extract).toHaveBeenCalledWith(
      'extraia vagas',
      's1',
      '.jobs-search-results-list',
    );
    expect(mockBrowser.observe).toHaveBeenCalledWith('botões', 's1', 'main');
  });

  it('optimizes CV and saves the generated PDF inside resultsDir', async () => {
    const res = (await service.callTool('lioapply_optimize_cv', {
      title: 'Dev Node.js',
      company: 'Acme',
      description: 'TypeScript + NestJS',
    })) as McpOptimizeCvOutput;

    expect(mockCvService.optimizeForJobInput).toHaveBeenCalledWith(
      {
        title: 'Dev Node.js',
        company: 'Acme',
        description: 'TypeScript + NestJS',
      },
      { skipAudit: true, sendWhatsapp: false },
    );
    expect(res.fileName).toBe('Curriculo_Acme.pdf');
    expect(fs.existsSync(res.filePath)).toBe(true);
    expect(res.evaluation.atsScore).toBe(91);
  });

  it('compiles a tailored PDF directly via lioapply_compile_cv without external LLM calls', async () => {
    const res = (await service.callTool('lioapply_compile_cv', {
      title: 'Backend Node.js',
      company: 'Acme',
      language: 'pt',
      patch: { summary: 'Resumo direto do host' },
    })) as McpOptimizeCvOutput;

    expect(mockCvService.compileFromPatch).toHaveBeenCalledWith(
      { summary: 'Resumo direto do host' },
      { title: 'Backend Node.js', company: 'Acme', language: 'pt' },
    );
    expect(res.fileName).toBe('Curriculo_Compiled.pdf');
    expect(fs.existsSync(res.filePath)).toBe(true);
  });

  it('delegates config, cv, and application tracking tools cleanly', async () => {
    await service.callTool('lioapply_config_read', {});
    await service.callTool('lioapply_config_update', { onboarded: true });
    await service.callTool('lioapply_cv_read', {});
    await service.callTool('lioapply_cv_update', { cv: { name: 'Ana' } });
    await service.callTool('lioapply_list_applications', { status: 'applied' });
    await service.callTool('lioapply_track_application', {
      title: 'Dev',
      company: 'X',
      url: 'https://x.io',
    });
    await service.callTool('lioapply_update_application_status', {
      id: 11,
      status: 'interview',
    });

    expect(mockHome.readConfig).toHaveBeenCalled();
    expect(mockHome.updateConfig).toHaveBeenCalledWith({ onboarded: true });
    expect(mockHome.readCvYaml).toHaveBeenCalled();
    expect(mockHome.updateCvYaml).toHaveBeenCalledWith({ name: 'Ana' });
    expect(mockTracking.listApplications).toHaveBeenCalledWith({
      status: 'applied',
      includeEvents: false,
    });
    expect(mockTracking.trackApplication).toHaveBeenCalled();
    expect(mockTracking.updateApplication).toHaveBeenCalled();
  });

  it('reloads classifier provider when lioapply_config_update changes classifier', async () => {
    mockClassifier.initializeProvider.mockClear();
    await service.callTool('lioapply_config_update', {
      classifier: { provider: 'gemini', model: 'gemini-2.5-flash-lite' },
    });
    expect(mockHome.updateConfig).toHaveBeenCalledWith({
      classifier: { provider: 'gemini', model: 'gemini-2.5-flash-lite' },
    });
    expect(mockClassifier.initializeProvider).toHaveBeenCalledTimes(1);
  });
});
