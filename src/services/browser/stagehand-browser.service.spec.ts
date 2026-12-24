import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  cleanStaleProfileLocks,
  formatBrowserLaunchError,
  isChromiumAutoInstallDisabled,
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

  it('prefers context.activePage() over pages[0] and passes { page } to extract/observe/act', async () => {
    const firstTab = {
      url: jest.fn().mockResolvedValue('about:blank'),
      title: jest.fn().mockResolvedValue('New Tab'),
      evaluate: jest.fn().mockResolvedValue(''),
    };
    const activeTab = {
      url: jest.fn().mockResolvedValue('https://example.com/active'),
      title: jest.fn().mockResolvedValue('Active Jobs'),
      evaluate: jest.fn().mockResolvedValue('<html><title>Active</title></html>'),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(activeTab),
          pages: jest.fn().mockResolvedValue([firstTab, activeTab]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: { extraction: 'Dev job' } }),
      observe: jest.fn().mockResolvedValue([{ description: 'Next' }]),
      act: jest.fn().mockResolvedValue({ success: true }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const ext = await service.extract('Extract jobs');
    expect(mockStagehand.extract).toHaveBeenCalledWith('Extract jobs', {
      page: activeTab,
    });
    expect(ext.url).toBe('https://example.com/active');
    expect(ext.title).toBe('Active Jobs');
    expect(ext.data).toEqual({ extraction: 'Dev job' });
    expect(ext.fallbackText).toBeUndefined();

    await service.observe('Find buttons', ext.sessionId);
    expect(mockStagehand.observe).toHaveBeenCalledWith('Find buttons', {
      page: activeTab,
    });

    await service.act('Click Next', ext.sessionId);
    expect(mockStagehand.act).toHaveBeenCalledWith('Click Next', {
      page: activeTab,
    });
  });

  it('waits for networkidle during navigate and ignores timeout errors', async () => {
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/spa'),
      goto: jest.fn().mockResolvedValue(undefined),
      waitForLoadState: jest
        .fn()
        .mockRejectedValue(new Error('networkidle timeout')),
      evaluate: jest.fn().mockResolvedValue('<html><title>SPA</title></html>'),
      title: jest.fn().mockResolvedValue('SPA'),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(null),
          pages: jest.fn().mockResolvedValue([mockPage]),
          setActivePage: jest.fn().mockResolvedValue(undefined),
        },
      },
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const nav = await service.navigate('https://example.com/spa');
    expect(mockPage.waitForLoadState).toHaveBeenCalledWith('networkidle', 5000);
    expect(mockStagehand.browser.context.setActivePage).toHaveBeenCalledWith(
      mockPage,
    );
    expect(nav.title).toBe('SPA');
    expect(nav.blockedGate).toBeNull();
  });

  it('returns url, title and fallbackText when Stagehand extract returns empty string', async () => {
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs/list'),
      title: jest.fn().mockResolvedValue('Job Listings'),
      evaluate: jest.fn().mockImplementation((expr: string) => {
        if (expr.includes('innerText')) {
          return Promise.resolve('  Senior TypeScript   Dev   Remote  ');
        }
        return Promise.resolve('<html><body><h1>Jobs</h1></body></html>');
      }),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(mockPage),
          pages: jest.fn().mockResolvedValue([mockPage]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: { extraction: '' } }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const ext = await service.extract('Extract jobs');
    expect(ext.url).toBe('https://example.com/jobs/list');
    expect(ext.title).toBe('Job Listings');
    expect(ext.data).toEqual({ extraction: '' });
    expect(ext.fallbackText).toBe('Senior TypeScript Dev Remote');
    expect(ext.blockedGate).toBeUndefined();
  });

  it('scopes extract and observe to an explicit CSS selector via page.locator', async () => {
    const targetLocator = { selector: '.jobs-search-results-list' };
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      title: jest.fn().mockResolvedValue('Jobs'),
      locator: jest.fn().mockReturnValue(targetLocator),
      evaluate: jest.fn().mockResolvedValue(''),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(mockPage),
          pages: jest.fn().mockResolvedValue([mockPage]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: [{ title: 'Dev' }] }),
      observe: jest.fn().mockResolvedValue([{ description: 'Apply' }]),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const ext = await service.extract(
      'Extract jobs',
      undefined,
      ' .jobs-search-results-list ',
    );
    expect(mockPage.locator).toHaveBeenCalledWith('.jobs-search-results-list');
    expect(mockStagehand.extract).toHaveBeenCalledWith('Extract jobs', {
      page: mockPage,
      locator: targetLocator,
    });
    expect(ext.scopedSelector).toBe('.jobs-search-results-list');

    await service.observe(
      'Find buttons',
      ext.sessionId,
      '.jobs-search-results-list',
    );
    expect(mockStagehand.observe).toHaveBeenCalledWith('Find buttons', {
      page: mockPage,
      locator: targetLocator,
    });
  });

  it('auto-scopes to main container and ignores noise elements when selector is omitted', async () => {
    const locators = new Map<string, { sel: string }>();
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      title: jest.fn().mockResolvedValue('Jobs'),
      locator: jest.fn().mockImplementation((sel: string) => {
        const loc = { sel };
        locators.set(sel, loc);
        return loc;
      }),
      evaluate: jest.fn().mockResolvedValue({
        mainSelector: 'main',
        noiseSelectors: ['header', 'nav', 'footer'],
      }),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(mockPage),
          pages: jest.fn().mockResolvedValue([mockPage]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: { jobs: ['Node Dev'] } }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const ext = await service.extract('Extract jobs');
    expect(mockStagehand.extract).toHaveBeenCalledWith('Extract jobs', {
      page: mockPage,
      locator: locators.get('main'),
      ignoreLocators: [
        locators.get('header'),
        locators.get('nav'),
        locators.get('footer'),
      ],
    });
    expect(ext.scopedSelector).toBe('main');
  });

  it('extracts fallbackText from scoped container and truncates at 8000 chars', async () => {
    const longText = 'A'.repeat(10000);
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      title: jest.fn().mockResolvedValue('Jobs'),
      locator: jest.fn().mockReturnValue({ sel: 'main' }),
      evaluate: jest.fn().mockImplementation((expr: string) => {
        if (expr.includes('mainSelectors')) {
          return Promise.resolve({ mainSelector: 'main', noiseSelectors: [] });
        }
        if (expr.includes('document.querySelector("main")')) {
          return Promise.resolve(longText);
        }
        return Promise.resolve('<html><body></body></html>');
      }),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(mockPage),
          pages: jest.fn().mockResolvedValue([mockPage]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: { extraction: '' } }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const ext = await service.extract('Extract jobs');
    expect(ext.scopedSelector).toBe('main');
    expect(ext.fallbackText).toHaveLength(8000);
  });

  it('builds a ClientLLM adapter for NVIDIA NIM with default Nemotron model', async () => {
    const prevKey = process.env.NVIDIA_API_KEY;
    process.env.NVIDIA_API_KEY = 'nvapi-test';
    homeService.updateConfig({ ai: { provider: 'nvidia', model: undefined } });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok' } }],
      }),
    } as any);

    try {
      const model = service.resolveStagehandModel() as any;
      expect(typeof model?.generate).toBe('function');

      const out = await model.generate({
        messages: [{ role: 'user', content: { type: 'text', text: 'Hi' } }],
      });
      expect(out.content.text).toBe('ok');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://integrate.api.nvidia.com/v1/chat/completions',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer nvapi-test',
          }),
        }),
      );
      const sentBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(sentBody.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevKey;
    }
  });

  it('uses zero-token fast DOM extraction by default when HTML has enough content, and falls back to LLM when mode="llm"', async () => {
    const richHtml = `
      <html><body>
        <nav>Noise Menu</nav>
        <main>
          <h1>Vagas de Backend</h1>
          <p>${'Engenheiro Node.js TypeScript NestJS Remoto CLT ou PJ. '.repeat(6)}</p>
          <a href="/jobs/1">Node.js Backend Engineer</a>
        </main>
        <footer>Copyright</footer>
      </body></html>
    `;
    const mockPage = {
      url: jest.fn().mockResolvedValue('https://example.com/jobs'),
      title: jest.fn().mockResolvedValue('Vagas'),
      evaluate: jest.fn().mockImplementation((expr: string) => {
        if (expr.includes('outerHTML')) return Promise.resolve(richHtml);
        return Promise.resolve(0);
      }),
    };
    const mockStagehand = {
      browser: {
        context: {
          activePage: jest.fn().mockResolvedValue(mockPage),
          pages: jest.fn().mockResolvedValue([mockPage]),
        },
      },
      extract: jest.fn().mockResolvedValue({ data: { jobs: ['Node.js'] } }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    jest
      .spyOn(service as any, 'createStagehandInstance')
      .mockResolvedValue({ stagehand: mockStagehand });

    const fastRes = await service.extract('Extract jobs');
    expect(fastRes.mode).toBe('fast');
    expect(fastRes.scopedSelector).toBe('main');
    expect(mockStagehand.extract).not.toHaveBeenCalled();
    expect((fastRes.data as any).text).toContain('Vagas de Backend');
    expect((fastRes.data as any).links).toEqual([
      { text: 'Node.js Backend Engineer', href: 'https://example.com/jobs/1' },
    ]);

    const llmRes = await service.extract(
      'Extract jobs',
      fastRes.sessionId,
      undefined,
      'llm',
    );
    expect(llmRes.mode).toBe('llm');
    expect(mockStagehand.extract).toHaveBeenCalledTimes(1);
  });

  describe('Chromium auto-install and launch diagnostics', () => {
    const originalEnv = process.env;

    beforeEach(() => {
      process.env = { ...originalEnv };
      delete process.env.LIOAPPLY_SKIP_BROWSER_DOWNLOAD;
      delete process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD;
      delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
      delete process.env.CI;
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it('postinstall shouldSkipBrowserInstall does not skip purely because stdout is non-TTY', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const postinstall = require('../../../scripts/postinstall.js');
      const noGitDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'lioapply-no-git-'),
      );
      const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-git-'));
      fs.mkdirSync(path.join(gitDir, '.git'));

      try {
        expect(
          postinstall.shouldSkipBrowserInstall({}, { repoRoot: noGitDir }),
        ).toBe(false);
        expect(
          postinstall.shouldSkipBrowserInstall(
            { CI: 'true' },
            { repoRoot: noGitDir },
          ),
        ).toBe(true);
        expect(
          postinstall.shouldSkipBrowserInstall(
            { LIOAPPLY_SKIP_BROWSER_DOWNLOAD: '1' },
            { repoRoot: noGitDir },
          ),
        ).toBe(true);
        expect(
          postinstall.shouldSkipBrowserInstall(
            { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: 'true' },
            { repoRoot: noGitDir },
          ),
        ).toBe(true);
        expect(
          postinstall.shouldSkipBrowserInstall(
            { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/usr/bin/chromium' },
            { repoRoot: noGitDir },
          ),
        ).toBe(true);
        expect(
          postinstall.shouldSkipBrowserInstall({}, { repoRoot: gitDir }),
        ).toBe(true);
      } finally {
        fs.rmSync(noGitDir, { recursive: true, force: true });
        fs.rmSync(gitDir, { recursive: true, force: true });
      }
    });

    it('returns existing Chromium executable without invoking installer', async () => {
      jest
        .spyOn(service as any, 'resolveChromiumExecutable')
        .mockReturnValue('/usr/bin/chromium');
      const installSpy = jest.spyOn(
        service as any,
        'installPlaywrightChromium',
      );

      await expect(service.ensureChromiumExecutable()).resolves.toBe(
        '/usr/bin/chromium',
      );
      expect(installSpy).not.toHaveBeenCalled();
    });

    it('installs Chromium on demand and deduplicates concurrent calls', async () => {
      jest
        .spyOn(service as any, 'resolveChromiumExecutable')
        .mockReturnValue(undefined);
      const installSpy = jest
        .spyOn(service as any, 'installPlaywrightChromium')
        .mockImplementation(async () => {
          await new Promise((r) => setTimeout(r, 15));
          return '/cache/ms-playwright/chrome';
        });

      const [a, b] = await Promise.all([
        service.ensureChromiumExecutable(),
        service.ensureChromiumExecutable(),
      ]);
      expect(a).toBe('/cache/ms-playwright/chrome');
      expect(b).toBe('/cache/ms-playwright/chrome');
      expect(installSpy).toHaveBeenCalledTimes(1);
    });

    it('skips on-demand Chromium install when opt-out env is set', async () => {
      process.env.LIOAPPLY_SKIP_BROWSER_DOWNLOAD = '1';
      expect(isChromiumAutoInstallDisabled()).toBe(true);
      jest
        .spyOn(service as any, 'resolveChromiumExecutable')
        .mockReturnValue(undefined);
      const installSpy = jest.spyOn(
        service as any,
        'installPlaywrightChromium',
      );

      await expect(service.ensureChromiumExecutable()).resolves.toBeUndefined();
      expect(installSpy).not.toHaveBeenCalled();
    });

    it('formats missing Linux shared library errors with actionable install-deps hint', () => {
      const linuxErr = formatBrowserLaunchError(
        new Error(
          'error while loading shared libraries: libnspr4.so: cannot open shared object file',
        ),
        'linux',
      );
      expect(linuxErr.message).toContain('npx playwright install-deps chromium');

      const genericErr = new Error('network timeout');
      expect(formatBrowserLaunchError(genericErr, 'linux')).toBe(genericErr);
    });
  });
});
