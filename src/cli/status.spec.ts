import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { LioApplyHomeService } from '../config/lioapply-home.service';
import { CliStatusSnapshot } from '../interfaces/cli/cli.interface';
import { isDaemonRunning } from './infra';
import { collectStatus, renderStatus } from './status';

const healthy: CliStatusSnapshot = {
  provider: 'groq',
  model: 'm1',
  config: { path: '/h/config.yaml', state: 'ok', onboarded: true },
  cv: { path: '/h/cv.yaml', exists: true },
  postgresUp: true,
  evolutionUp: true,
  daemon: { running: true, cronEnabled: true, cron: '0 9 * * *' },
};

describe('CLI status panel', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('shows no next steps when everything is ready', () => {
    const out = renderStatus(healthy, false);
    expect(out).toContain('groq / m1');
    expect(out).toContain('ativo, cron "0 9 * * *"');
    expect(out).not.toContain('Próximos passos');
    expect(out).not.toContain('\x1b[');
  });

  it('suggests an action for each pending item', () => {
    const out = renderStatus(
      {
        ...healthy,
        missingKey: 'GROQ_API_KEY',
        config: { ...healthy.config, onboarded: false },
        cv: { path: '/h/cv.yaml', exists: false },
        postgresUp: false,
        daemon: { ...healthy.daemon, running: false },
      },
      false,
    );
    expect(out).toContain('falta GROQ_API_KEY');
    expect(out).toContain('não vai disparar');
    for (const hint of ['/config', '/cv', '/up', 'lioapply start']) {
      expect(out).toContain(`› ${hint.startsWith('/') ? hint : `"${hint}"`}`);
    }
  });

  it('reports the provider the agent uses, not CLASSIFIER_PROVIDER', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-status-'));
    try {
      const home = new LioApplyHomeService(dir);
      home.updateConfig({ ai: { provider: 'gemini' } });
      process.env.CLASSIFIER_PROVIDER = 'groq';
      process.env.GEMINI_API_KEY = '';
      process.env.DATABASE_URL = 'postgresql://u:p@127.0.0.1:1/db';
      process.env.PORT = '1';
      const status = await collectStatus(home, 'http://127.0.0.1:1');
      expect(status).toMatchObject({
        provider: 'gemini',
        missingKey: 'GEMINI_API_KEY',
        classifier: { provider: 'groq', missingKey: 'GROQ_API_KEY' },
        cvProvider: { provider: 'gemini', missingKey: 'GEMINI_API_KEY' },
        postgresUp: false,
        evolutionUp: false,
        config: { state: 'ok' },
        daemon: { running: false },
      });
      const rendered = renderStatus(status, false);
      expect(rendered).toContain('Classificador');
      expect(rendered).toContain('groq /');
      expect(rendered).toContain('Otimizador CV');
      expect(rendered).toContain('/config para configurar as chaves de IA');

      fs.writeFileSync(home.getPaths().configFile, 'ai: [unclosed');
      expect(
        (await collectStatus(home, 'http://127.0.0.1:1')).config.state,
      ).toBe('invalid');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('treats a 503 LioApply health response as running, and other servers as not', async () => {
    let body: unknown = { status: 'degraded', uptimeSeconds: 3 };
    const server = http.createServer((_req, res) => {
      res.writeHead(503).end(JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await isDaemonRunning(port)).toBe(true);
      body = { hello: 'other app' };
      expect(await isDaemonRunning(port)).toBe(false);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });

  it('respects CV_BASE_PATH when checking if the base CV exists', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-status-cv-'));
    try {
      const home = new LioApplyHomeService(dir);
      const customCv = path.join(dir, 'custom-cv.yaml');
      fs.writeFileSync(customCv, 'name: Test\n');
      process.env.CV_BASE_PATH = customCv;
      process.env.DATABASE_URL = 'postgresql://u:p@127.0.0.1:1/db';
      process.env.PORT = '1';

      const status = await collectStatus(home, 'http://127.0.0.1:1');
      expect(status.cv).toEqual({ path: customCv, exists: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
