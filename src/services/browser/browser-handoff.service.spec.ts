import { BrowserHandoffService, HandoffPageLike } from './browser-handoff.service';

describe('BrowserHandoffService', () => {
  let service: BrowserHandoffService;

  beforeEach(() => {
    service = new BrowserHandoffService();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('serves live frames, forwards click/type actions with valid token, rejects invalid token, and closes on release', async () => {
    const mockPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([137, 80, 78, 71])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://www.google.com/sorry/index'),
    };

    const { handoffId, handoffUrl } = await service.createHandoff(
      mockPage,
      'CAPTCHA detectado',
    );
    expect(handoffUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/handoff\/[a-f0-9]+$/);
    expect(service.isReleased(handoffId)).toBe(false);

    // Invalid token must return 404
    const badRes = await fetch(handoffUrl.replace(/\/handoff\/.*/, '/handoff/invalid'));
    expect(badRes.status).toBe(404);

    // HTML viewer
    const htmlRes = await fetch(handoffUrl);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Devolver controle ao Lio');

    // Action forwarding
    const clickRes = await fetch(`${handoffUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'click', x: 120, y: 240 }),
    });
    expect(clickRes.status).toBe(200);
    expect(mockPage.click).toHaveBeenCalledWith(120, 240);

    // Release closes handoff
    const relRes = await fetch(`${handoffUrl}/release`, { method: 'POST' });
    expect(relRes.status).toBe(200);
    expect(service.isReleased(handoffId)).toBe(true);
  });

  it('re-resolves active page and retries when CDP session is detached (-32001)', async () => {
    const stalePage: HandoffPageLike = {
      screenshot: jest
        .fn()
        .mockRejectedValue(
          new Error('-32001 Session with given id not found.'),
        ),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest
        .fn()
        .mockRejectedValue(
          new Error('-32001 Session with given id not found.'),
        ),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example/old'),
    };
    const freshPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example/new'),
    };

    const resolver = jest
      .fn()
      .mockResolvedValueOnce(stalePage)
      .mockResolvedValueOnce(freshPage)
      .mockResolvedValueOnce(stalePage)
      .mockResolvedValueOnce(freshPage);

    const { handoffUrl } = await service.createHandoff(
      resolver,
      'Login bloqueado',
    );

    const frameRes = await fetch(`${handoffUrl}/frame`);
    expect(frameRes.status).toBe(200);
    expect(Buffer.from(await frameRes.arrayBuffer())).toEqual(
      Buffer.from([1, 2, 3, 4]),
    );
    expect(freshPage.screenshot).toHaveBeenCalledTimes(1);

    const typeRes = await fetch(`${handoffUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'type', text: 'secret' }),
    });
    expect(typeRes.status).toBe(200);
    expect(freshPage.type).toHaveBeenCalledWith('secret');
    expect(resolver).toHaveBeenCalledTimes(4);
  });

  it('serves cached last frame when subsequent screenshot fails transiently', async () => {
    const firstFrame = new Uint8Array([137, 80, 78, 71, 13, 10]);
    const mockPage: HandoffPageLike = {
      screenshot: jest
        .fn()
        .mockResolvedValueOnce(firstFrame)
        .mockRejectedValueOnce(new Error('Target closed')),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example'),
    };

    const { handoffUrl } = await service.createHandoff(mockPage, 'Login');

    const res1 = await fetch(`${handoffUrl}/frame`);
    expect(res1.status).toBe(200);
    expect(Buffer.from(await res1.arrayBuffer())).toEqual(
      Buffer.from(firstFrame),
    );

    const res2 = await fetch(`${handoffUrl}/frame`);
    expect(res2.status).toBe(200);
    expect(Buffer.from(await res2.arrayBuffer())).toEqual(
      Buffer.from(firstFrame),
    );
  });

  it('serves handoff via handleHttpRequestByToken in integrated HTTP mode without spawning an ephemeral port', async () => {
    const prevPublic = process.env.HANDOFF_PUBLIC_URL;
    process.env.HANDOFF_PUBLIC_URL = 'https://tunel.exemplo.com/';
    service.setIntegratedHttpBase(3000);

    const mockPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example'),
    };

    try {
      const { handoffId, handoffUrl } = await service.createHandoff(
        mockPage,
        'Login obrigatório',
      );
      expect(handoffUrl).toMatch(
        /^https:\/\/tunel\.exemplo\.com\/handoff\/[a-f0-9]+$/,
      );
      const token = handoffUrl.split('/handoff/')[1];

      const makeRes = () => {
        const res = {
          statusCode: 0,
          headers: {} as Record<string, string>,
          body: '' as unknown,
          writeHead: jest.fn((code: number, headers?: Record<string, string>) => {
            res.statusCode = code;
            res.headers = headers || {};
          }),
          end: jest.fn((data?: unknown) => {
            res.body = data;
          }),
        };
        return res;
      };

      const htmlRes = makeRes();
      await service.handleHttpRequestByToken(
        token,
        '/',
        { method: 'GET' } as any,
        htmlRes as any,
      );
      expect(htmlRes.statusCode).toBe(200);
      expect(String(htmlRes.body)).toContain('Devolver controle ao Lio');

      const actionRes = makeRes();
      await service.handleHttpRequestByToken(
        token,
        '/action',
        { method: 'POST' } as any,
        actionRes as any,
        { type: 'type', text: 'minha-senha' },
      );
      expect(actionRes.statusCode).toBe(200);
      expect(mockPage.type).toHaveBeenCalledWith('minha-senha');

      const releaseRes = makeRes();
      await service.handleHttpRequestByToken(
        token,
        '/release',
        { method: 'POST' } as any,
        releaseRes as any,
      );
      expect(releaseRes.statusCode).toBe(200);
      expect(service.isReleased(handoffId)).toBe(true);
    } finally {
      if (prevPublic === undefined) delete process.env.HANDOFF_PUBLIC_URL;
      else process.env.HANDOFF_PUBLIC_URL = prevPublic;
    }
  });

  it('opens an on-demand tunnel against an isolated ephemeral port (never integratedPort) and closes it on release', async () => {
    const closeTunnel = jest.fn().mockResolvedValue(undefined);
    const mockTunnelService = {
      isEnabled: jest.fn().mockReturnValue(true),
      openTunnel: jest.fn().mockResolvedValue({
        publicUrl: 'https://abc-123.trycloudflare.com',
        close: closeTunnel,
      }),
    };

    const tunneledService = new BrowserHandoffService(mockTunnelService as any);
    tunneledService.setIntegratedHttpBase(3000);

    const mockPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example'),
    };

    const prevPublic = process.env.HANDOFF_PUBLIC_URL;
    delete process.env.HANDOFF_PUBLIC_URL;
    try {
      const { handoffId, handoffUrl } = await tunneledService.createHandoff(
        mockPage,
        'CAPTCHA',
      );
      expect(handoffUrl).toMatch(
        /^https:\/\/abc-123\.trycloudflare\.com\/handoff\/[a-f0-9]+$/,
      );
      expect(mockTunnelService.openTunnel).toHaveBeenCalledTimes(1);
      const targetUrl = mockTunnelService.openTunnel.mock.calls[0][0] as string;
      expect(targetUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(targetUrl).not.toBe('http://127.0.0.1:3000');

      await tunneledService.releaseHandoff(handoffId);
      expect(closeTunnel).toHaveBeenCalledTimes(1);
    } finally {
      await tunneledService.onModuleDestroy();
      if (prevPublic === undefined) delete process.env.HANDOFF_PUBLIC_URL;
      else process.env.HANDOFF_PUBLIC_URL = prevPublic;
    }
  });

  it('falls back to integrated HTTP URL when tunnel creation returns null', async () => {
    const mockTunnelService = {
      isEnabled: jest.fn().mockReturnValue(true),
      openTunnel: jest.fn().mockResolvedValue(null),
    };

    const tunneledService = new BrowserHandoffService(mockTunnelService as any);
    tunneledService.setIntegratedHttpBase(3000);

    const mockPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example'),
    };

    const prevPublic = process.env.HANDOFF_PUBLIC_URL;
    delete process.env.HANDOFF_PUBLIC_URL;
    try {
      const { handoffId, handoffUrl } = await tunneledService.createHandoff(
        mockPage,
        'Login',
      );
      expect(mockTunnelService.openTunnel).toHaveBeenCalledTimes(1);
      expect(handoffUrl).toMatch(/^http:\/\/[^/]+:3000\/handoff\/[a-f0-9]+$/);
      await tunneledService.releaseHandoff(handoffId);
    } finally {
      await tunneledService.onModuleDestroy();
      if (prevPublic === undefined) delete process.env.HANDOFF_PUBLIC_URL;
      else process.env.HANDOFF_PUBLIC_URL = prevPublic;
    }
  });

  it('prefers HANDOFF_PUBLIC_URL over on-demand tunnel', async () => {
    const mockTunnelService = {
      isEnabled: jest.fn().mockReturnValue(true),
      openTunnel: jest.fn(),
    };

    const tunneledService = new BrowserHandoffService(mockTunnelService as any);
    tunneledService.setIntegratedHttpBase(3000);

    const mockPage: HandoffPageLike = {
      screenshot: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      click: jest.fn().mockResolvedValue(undefined),
      scroll: jest.fn().mockResolvedValue(undefined),
      type: jest.fn().mockResolvedValue(undefined),
      keyPress: jest.fn().mockResolvedValue(undefined),
      url: jest.fn().mockResolvedValue('https://login.example'),
    };

    const prevPublic = process.env.HANDOFF_PUBLIC_URL;
    process.env.HANDOFF_PUBLIC_URL = 'https://meu-dominio.exemplo.com';
    try {
      const { handoffId, handoffUrl } = await tunneledService.createHandoff(
        mockPage,
        'Login',
      );
      expect(handoffUrl).toMatch(
        /^https:\/\/meu-dominio\.exemplo\.com\/handoff\/[a-f0-9]+$/,
      );
      expect(mockTunnelService.openTunnel).not.toHaveBeenCalled();
      await tunneledService.releaseHandoff(handoffId);
    } finally {
      await tunneledService.onModuleDestroy();
      if (prevPublic === undefined) delete process.env.HANDOFF_PUBLIC_URL;
      else process.env.HANDOFF_PUBLIC_URL = prevPublic;
    }
  });
});
