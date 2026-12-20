import { resolveHostEvolutionUrl, resolvePostgresTarget } from './infra';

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
});
