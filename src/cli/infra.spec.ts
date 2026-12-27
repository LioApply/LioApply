import { getEvolutionBaseUrl } from '../utils/evolution';
import {
  buildDaemonComposeArgs,
  configureEvolutionWebhook,
  resolveEvolutionWebhookUrl,
  resolveHostEvolutionUrl,
  resolvePostgresTarget,
} from './infra';

describe('CLI infra host resolution', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_CONNECTION_URI;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('resolveHostEvolutionUrl', () => {
    it('rewrites Docker-internal evolution hostnames to localhost outside Docker', () => {
      expect(resolveHostEvolutionUrl('http://evolution-api:8080', false)).toBe(
        'http://localhost:8080',
      );
      expect(
        resolveHostEvolutionUrl('http://evolution_api:8080/manager/', false),
      ).toBe('http://localhost:8080/manager/');
    });

    it('preserves Docker-internal hostnames when running inside Docker', () => {
      expect(resolveHostEvolutionUrl('http://evolution-api:8080', true)).toBe(
        'http://evolution-api:8080',
      );
    });

    it('preserves external URLs and IP addresses', () => {
      expect(resolveHostEvolutionUrl('https://evo.meudominio.com', false)).toBe(
        'https://evo.meudominio.com',
      );
      expect(resolveHostEvolutionUrl('http://127.0.0.1:8080', false)).toBe(
        'http://127.0.0.1:8080',
      );
    });

    it('defaults empty values to http://localhost:8080', () => {
      expect(resolveHostEvolutionUrl('', false)).toBe('http://localhost:8080');
      expect(resolveHostEvolutionUrl(undefined, false)).toBe(
        'http://localhost:8080',
      );
    });
  });

  describe('resolvePostgresTarget', () => {
    it('rewrites postgres hostname to 127.0.0.1 outside Docker', () => {
      process.env.DATABASE_URL =
        'postgresql://postgres:PASSWORD@postgres:5432/postgres';
      expect(resolvePostgresTarget(false)).toEqual({
        host: '127.0.0.1',
        port: 5432,
      });
    });

    it('preserves postgres hostname inside Docker', () => {
      process.env.DATABASE_URL =
        'postgresql://postgres:PASSWORD@postgres:5432/postgres';
      expect(resolvePostgresTarget(true)).toEqual({
        host: 'postgres',
        port: 5432,
      });
    });
  });

  describe('resolveEvolutionWebhookUrl', () => {
    it('uses WEBHOOK_PUBLIC_URL and appends WEBHOOK_SECRET when missing', () => {
      expect(
        resolveEvolutionWebhookUrl(3000, {
          WEBHOOK_PUBLIC_URL: 'https://bot.example.com/webhook/evolution',
          WEBHOOK_SECRET: 's3cr3t',
        }),
      ).toBe('https://bot.example.com/webhook/evolution?secret=s3cr3t');
    });

    it('prefers WEBHOOK_HOST_IP over detected gateway IP', () => {
      expect(
        resolveEvolutionWebhookUrl(
          3005,
          { WEBHOOK_HOST_IP: '10.0.0.5' },
          '172.19.0.1',
        ),
      ).toBe('http://10.0.0.5:3005/webhook/evolution');
    });

    it('uses detected Docker gateway IP when WEBHOOK_HOST_IP is unset', () => {
      expect(resolveEvolutionWebhookUrl(3000, {}, '172.19.0.1')).toBe(
        'http://172.19.0.1:3000/webhook/evolution',
      );
    });

    it('falls back to 172.17.0.1 when no gateway IP is detected', () => {
      expect(resolveEvolutionWebhookUrl(3000, {}, null)).toBe(
        'http://172.17.0.1:3000/webhook/evolution',
      );
    });
  });

  describe('configureEvolutionWebhook', () => {
    it('posts MESSAGES_UPSERT webhook payload to Evolution API', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        text: async () => '{}',
      } as any);

      try {
        const res = await configureEvolutionWebhook(
          'http://localhost:8080/',
          'evo-key',
          'my instance',
          'http://172.19.0.1:3000/webhook/evolution',
        );
        expect(res).toEqual({
          ok: true,
          webhookUrl: 'http://172.19.0.1:3000/webhook/evolution',
        });
        expect(fetchSpy).toHaveBeenCalledWith(
          'http://localhost:8080/webhook/set/my%20instance',
          expect.objectContaining({
            method: 'POST',
            headers: {
              apikey: 'evo-key',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              webhook: {
                enabled: true,
                url: 'http://172.19.0.1:3000/webhook/evolution',
                byEvents: false,
                base64: false,
                events: ['MESSAGES_UPSERT'],
              },
            }),
          }),
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('getEvolutionBaseUrl', () => {
    it('prefers EVOLUTION_API_URL over legacy evolutionApiUrl and rewrites Docker hostname on host', () => {
      process.env.EVOLUTION_API_URL = 'http://evolution-api:8080';
      process.env.evolutionApiUrl = 'https://evolution-api:8080';
      expect(getEvolutionBaseUrl()).toBe('http://localhost:8080');
    });
  });

  describe('buildDaemonComposeArgs', () => {
    it('uses default compose args when local Dockerfile is present', () => {
      expect(
        buildDaemonComposeArgs({
          composeFile: '/app/docker-compose.yml',
          envFile: '/app/.env',
          hostHome: '/home/user/.lioapply',
          hasLocalDockerfile: true,
        }),
      ).toEqual([
        '-f',
        '/app/docker-compose.yml',
        '--env-file',
        '/app/.env',
        'up',
        '-d',
        'lioapply',
      ]);
    });

    it('adds --build when build option is requested', () => {
      expect(
        buildDaemonComposeArgs({
          composeFile: '/app/docker-compose.yml',
          envFile: '/app/.env',
          hostHome: '/home/user/.lioapply',
          build: true,
          hasLocalDockerfile: true,
        }),
      ).toEqual([
        '-f',
        '/app/docker-compose.yml',
        '--env-file',
        '/app/.env',
        'up',
        '-d',
        '--build',
        'lioapply',
      ]);
    });

    it('adds --no-build when running without a local Dockerfile (global npm install)', () => {
      expect(
        buildDaemonComposeArgs({
          composeFile: '/usr/lib/node_modules/lioapply/docker-compose.yml',
          envFile: '/home/user/.env',
          hostHome: '/home/user/.lioapply',
          hasLocalDockerfile: false,
        }),
      ).toEqual([
        '-f',
        '/usr/lib/node_modules/lioapply/docker-compose.yml',
        '--env-file',
        '/home/user/.env',
        'up',
        '-d',
        '--no-build',
        'lioapply',
      ]);
    });
  });
});
