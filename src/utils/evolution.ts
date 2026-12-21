import * as fs from 'fs';

const DOCKER_EVOLUTION_HOSTS = new Set(['evolution-api', 'evolution_api']);

/** Rewrites Docker-internal Evolution hostnames to `localhost` when running on the host. */
export function rewriteDockerEvolutionUrl(
  rawUrl: string,
  inDocker = fs.existsSync('/.dockerenv'),
): string {
  const value = rawUrl.trim();
  if (!value || inDocker) return value;
  try {
    const url = new URL(value);
    if (!DOCKER_EVOLUTION_HOSTS.has(url.hostname.toLowerCase())) {
      return value;
    }
    url.hostname = 'localhost';
    const next = url.toString();
    return value.endsWith('/') ? next : next.replace(/\/$/, '');
  } catch {
    return value;
  }
}

/** Evolution API base URL (`EVOLUTION_API_URL` or legacy `evolutionApiUrl`), rewritten to `localhost` outside Docker. */
export const getEvolutionBaseUrl = (fallback = ''): string => {
  const raw =
    process.env.EVOLUTION_API_URL || process.env.evolutionApiUrl || fallback;
  return raw ? rewriteDockerEvolutionUrl(raw) : '';
};

/** Evolution API key (`AUTHENTICATION_API_KEY` or legacy `apiKey`). */
export const getEvolutionApiKey = (): string =>
  process.env.AUTHENTICATION_API_KEY || process.env.apiKey || '';
