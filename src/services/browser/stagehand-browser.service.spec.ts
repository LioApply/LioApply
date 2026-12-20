import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  cleanStaleProfileLocks,
  StagehandBrowserService,
} from './stagehand-browser.service';

describe('StagehandBrowserService', () => {
  let tmpDir: string;
  let homeService: LioApplyHomeService;
  let service: StagehandBrowserService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-browser-test-'));
    homeService = new LioApplyHomeService(tmpDir);
    service = new StagehandBrowserService(homeService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks SSRF internal URLs before launching Stagehand', async () => {
    await expect(service.navigate('http://127.0.0.1:8080')).rejects.toThrow();
    await expect(service.safeLogin('http://localhost:3000')).rejects.toThrow();
  });

  it('reuses session across navigate/extract/act/close with mocked Stagehand', async () => {
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      goto: jest.fn().mockResolvedValue(undefined),
      evaluate: jest.fn().mockResolvedValue('<html><title>Jobs</title></html>'),
      title: jest.fn().mockResolvedValue('Jobs'),
    };
    const mockStagehand = {
      browser: { context: { pages: jest.fn().mockResolvedValue([mockPage]) } },
      extract: jest.fn().mockResolvedValue({ data: [{ title: 'Dev' }] }),
      act: jest.fn().mockResolvedValue({ success: true }),
      observe: jest.fn().mockResolvedValue([{ description: 'Apply button' }]),
      close: jest.fn().mockResolvedValue(undefined),
    };

    const createSpy = jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue(mockStagehand);

    const nav = await service.navigate('https://example.com/jobs');
    expect(nav.title).toBe('Jobs');
    expect(nav.blockedGate).toBeNull();

    // Omitting sessionId must reuse the active session instead of spawning a second Chrome on the same userDataDir
    const nav2 = await service.navigate('https://example.com/jobs/2');
    expect(nav2.sessionId).toBe(nav.sessionId);
    expect(createSpy).toHaveBeenCalledTimes(1);

    const ext = await service.extract('Extract jobs', nav.sessionId);
    expect(ext.data).toEqual([{ title: 'Dev' }]);

    const obs = await service.observe('Find buttons', nav.sessionId);
    expect(obs.actions).toEqual([{ description: 'Apply button' }]);

    const act = await service.act('Click Apply', nav.sessionId);
    expect(act.result).toEqual({ success: true });

    expect(await service.closeSession(nav.sessionId)).toEqual({ closed: true });
    expect(mockStagehand.close).toHaveBeenCalledTimes(1);
  });

  it('builds a ClientLLM adapter for OpenRouter and parses json_schema structuredContent', async () => {
    const prevKey = process.env.OPEN_ROUTER_API_KEY;
    process.env.OPEN_ROUTER_API_KEY = 'sk-or-test';
    homeService.updateConfig({ ai: { provider: 'openrouter' } });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '```json\n{"jobs":["React Dev"]}\n```' } }],
      }),
    } as any);

    try {
      const model = service.resolveStagehandModel() as any;
      expect(typeof model?.generate).toBe('function');

      const out = await model.generate({
        responseFormat: {
          type: 'json_schema',
          name: 'jobs',
          schema: { type: 'object' },
        },
        messages: [{ role: 'user', content: { type: 'text', text: 'Extract' } }],
      });
      expect(out.outputFormat).toBe('json_schema');
      expect(out.structuredContent).toEqual({ jobs: ['React Dev'] });
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.OPEN_ROUTER_API_KEY;
      else process.env.OPEN_ROUTER_API_KEY = prevKey;
    }
  });

  it('reuses the active session even when a different unknown sessionId is passed', async () => {
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      goto: jest.fn().mockResolvedValue(undefined),
      evaluate: jest.fn().mockResolvedValue('<html><title>Jobs</title></html>'),
      title: jest.fn().mockResolvedValue('Jobs'),
    };
    const mockStagehand = {
      browser: { context: { pages: jest.fn().mockResolvedValue([mockPage]) } },
      close: jest.fn().mockResolvedValue(undefined),
    };
    const createSpy = jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const nav1 = await service.navigate('https://example.com/jobs', 'sess-1');
    const nav2 = await service.navigate('https://example.com/jobs/2', 'sess-2');
    expect(nav2.sessionId).toBe(nav1.sessionId);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('cleans stale SingletonLock pointing to a dead PID and detects live PID locks', () => {
    const profileDir = path.join(tmpDir, 'profile');
    fs.mkdirSync(profileDir, { recursive: true });
    const lockPath = path.join(profileDir, 'SingletonLock');
    const cookiePath = path.join(profileDir, 'SingletonCookie');

    // Live PID (current process)
    fs.symlinkSync(`host-${process.pid}`, lockPath);
    expect(cleanStaleProfileLocks(profileDir)).toEqual({
      inUseByLiveProcess: true,
    });
    expect(fs.lstatSync(lockPath).isSymbolicLink()).toBe(true);

    // Dead PID
    fs.rmSync(lockPath, { force: true });
    fs.symlinkSync('host-999999', lockPath);
    fs.writeFileSync(cookiePath, 'cookie');
    expect(cleanStaleProfileLocks(profileDir)).toEqual({
      inUseByLiveProcess: false,
    });
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(cookiePath)).toBe(false);
  });
});
