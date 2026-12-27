import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import {
  DaemonContainerOptions,
  DaemonStopOptions,
} from '../interfaces/cli/cli.interface';

export const LIOAPPLY_CONTAINER_NAME = 'lioapply-agent';

const DOCKER_EVOLUTION_HOSTS = new Set(['evolution-api', 'evolution_api']);

/** Returns true when running inside a Docker container. */
export function isRunningInDocker(): boolean {
  return fs.existsSync('/.dockerenv');
}

/** Rewrites Docker-internal Evolution hostnames to `localhost` when running on the host. */
export function resolveHostEvolutionUrl(
  rawUrl?: string,
  inDocker = isRunningInDocker(),
): string {
  const value = (rawUrl || '').trim() || 'http://localhost:8080';
  if (inDocker) return value;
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

/** Returns the last lines of logs for a Docker container, or empty string if unavailable. */
export function getContainerTailLogs(
  containerName: string,
  lines = 15,
): string {
  const res = spawnSync(
    'docker',
    ['logs', '--tail', String(lines), containerName],
    { encoding: 'utf8', timeout: 3000 },
  );
  if (res.error) return '';
  return `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
}

/** Checks whether a TCP port is accepting connections. */
export function isTcpPortOpen(
  host: string,
  port: number,
  timeoutMs = 1200,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

/** Checks whether the Evolution API HTTP endpoint is responding. */
export async function isEvolutionReachable(
  baseUrl: string,
  timeoutMs = 2000,
): Promise<boolean> {
  try {
    const res = await fetch(baseUrl, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.status > 0;
  } catch {
    return false;
  }
}

/** Resolves the PostgreSQL host/port from the environment, defaulting to the bundled container. */
export function resolvePostgresTarget(inDocker = isRunningInDocker()): {
  host: string;
  port: number;
} {
  const raw =
    process.env.DATABASE_URL || process.env.DATABASE_CONNECTION_URI || '';
  try {
    const url = new URL(raw);
    const rawHost = url.hostname || '127.0.0.1';
    const host =
      !inDocker && rawHost.toLowerCase() === 'postgres' ? '127.0.0.1' : rawHost;
    return {
      host,
      port: Number(url.port || 5432),
    };
  } catch {
    return { host: '127.0.0.1', port: 5432 };
  }
}

/** Detects a running `lioapply start`. A 503 still counts: it means the daemon is up without PostgreSQL. */
export async function isDaemonRunning(
  port: number,
  timeoutMs = 1500,
): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json()) as { uptimeSeconds?: unknown } | null;
    return typeof body?.uptimeSeconds === 'number';
  } catch {
    return false;
  }
}

/** Runs a command without blocking the event loop, reporting its latest output line. */
function runCaptured(
  command: string,
  args: string[],
  onOutput?: (line: string) => void,
  env?: NodeJS.ProcessEnv,
): Promise<{ status: number | null; output: string; error?: Error }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env ? { env } : {}),
    });
    let output = '';
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      output = (output + text).slice(-4000);
      const last = text
        .trim()
        .split(/[\r\n]+/)
        .at(-1);
      if (last) onOutput?.(last);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', (error) => resolve({ status: null, output, error }));
    child.once('close', (status) => resolve({ status, output }));
  });
}

/** Starts `postgres` and `evolution-api` containers via Docker Compose. */
export async function startInfraContainers(
  composeFile: string,
  envFile: string,
  onOutput?: (line: string) => void,
): Promise<{ ok: boolean; error?: string }> {
  const args = [
    '-f',
    composeFile,
    '--env-file',
    envFile,
    'up',
    '-d',
    'postgres',
    'evolution-api',
  ];
  const env = { ...process.env, LIOAPPLY_ENV_FILE: envFile };
  let res = await runCaptured('docker', ['compose', ...args], onOutput, env);
  if (res.error) res = await runCaptured('docker-compose', args, onOutput, env);

  if (res.error) {
    return {
      ok: false,
      error: `Docker não encontrado ou indisponível (${res.error.message}). Instale o Docker/Docker Compose para subir os containers.`,
    };
  }
  if (res.status !== 0) {
    const tail = res.output
      .trim()
      .split(/[\r\n]+/)
      .slice(-5)
      .join('\n');
    return {
      ok: false,
      error: `docker compose retornou código ${res.status ?? 1}.${tail ? `\n${tail}` : ''}`,
    };
  }
  return { ok: true };
}

/** Builds `docker compose` arguments to start the `lioapply` daemon container. */
export function buildDaemonComposeArgs(
  options: DaemonContainerOptions,
): string[] {
  const extra: string[] = [];
  if (options.build) {
    extra.push('--build');
  } else if (options.hasLocalDockerfile === false) {
    extra.push('--no-build');
  }
  return [
    '-f',
    options.composeFile,
    '--env-file',
    options.envFile,
    'up',
    '-d',
    ...extra,
    'lioapply',
  ];
}

/** Starts the `lioapply-agent` container in the background via Docker Compose. */
export async function startDaemonContainer(
  options: DaemonContainerOptions,
  onOutput?: (line: string) => void,
): Promise<{ ok: boolean; error?: string }> {
  fs.mkdirSync(options.hostHome, { recursive: true });
  const hasLocalDockerfile =
    options.hasLocalDockerfile ??
    fs.existsSync(path.join(path.dirname(options.composeFile), 'Dockerfile'));
  const args = buildDaemonComposeArgs({ ...options, hasLocalDockerfile });
  const env = {
    ...process.env,
    LIOAPPLY_ENV_FILE: options.envFile,
    LIOAPPLY_HOST_HOME: options.hostHome,
  };
  let res = await runCaptured('docker', ['compose', ...args], onOutput, env);
  if (res.error) res = await runCaptured('docker-compose', args, onOutput, env);

  if (res.error) {
    return {
      ok: false,
      error: `Docker não encontrado ou indisponível (${res.error.message}). Instale o Docker/Docker Compose para rodar em container.`,
    };
  }
  if (res.status !== 0) {
    const tail = res.output
      .trim()
      .split(/[\r\n]+/)
      .slice(-8)
      .join('\n');
    return {
      ok: false,
      error: `docker compose retornou código ${res.status ?? 1}.${tail ? `\n${tail}` : ''}`,
    };
  }
  return { ok: true };
}

/** Stops the `lioapply-agent` container (or the whole stack when `all` is true). */
export async function stopDaemonContainer(
  options: DaemonStopOptions,
): Promise<{ ok: boolean; error?: string }> {
  let res: { status: number | null; output: string; error?: Error };
  if (options.composeFile) {
    const envArgs = options.envFile ? ['--env-file', options.envFile] : [];
    const subArgs = options.all ? ['down'] : ['stop', 'lioapply'];
    const args = ['-f', options.composeFile, ...envArgs, ...subArgs];
    const env = options.envFile
      ? { ...process.env, LIOAPPLY_ENV_FILE: options.envFile }
      : process.env;
    res = await runCaptured('docker', ['compose', ...args], undefined, env);
    if (res.error) {
      res = await runCaptured('docker-compose', args, undefined, env);
    }
  } else {
    res = await runCaptured('docker', ['stop', LIOAPPLY_CONTAINER_NAME]);
  }

  if (res.error) {
    return {
      ok: false,
      error: `Docker não encontrado ou indisponível (${res.error.message}).`,
    };
  }
  if (res.status !== 0) {
    const tail = res.output
      .trim()
      .split(/[\r\n]+/)
      .slice(-8)
      .join('\n');
    return {
      ok: false,
      error: `Falha ao parar container (código ${res.status ?? 1}).${tail ? `\n${tail}` : ''}`,
    };
  }
  return { ok: true };
}

/** Streams logs from the `lioapply-agent` container directly to the terminal. */
export function streamDaemonLogs(options: {
  follow: boolean;
  tail: number;
}): Promise<number> {
  const args = ['logs', '--tail', String(options.tail)];
  if (options.follow) args.push('-f');
  args.push(LIOAPPLY_CONTAINER_NAME);

  return new Promise((resolve) => {
    const child = spawn('docker', args, { stdio: 'inherit' });
    child.once('error', (error) => {
      process.stderr.write(
        `❌ Docker não encontrado ou indisponível (${error.message}).\n`,
      );
      resolve(1);
    });
    child.once('close', (code) => resolve(code ?? 0));
  });
}

async function pollUntil(
  check: () => Promise<boolean>,
  maxWaitMs: number,
): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

/** Polls PostgreSQL until its port accepts connections or timeout elapses. */
export function waitForPostgresReady(maxWaitMs = 35000): Promise<boolean> {
  const { host, port } = resolvePostgresTarget();
  return pollUntil(() => isTcpPortOpen(host, port, 1500), maxWaitMs);
}

/** Polls Evolution API until it responds or timeout elapses. */
export function waitForEvolutionReady(
  baseUrl: string,
  maxWaitMs = 75000,
): Promise<boolean> {
  return pollUntil(() => isEvolutionReachable(baseUrl, 1500), maxWaitMs);
}

/** Queries `/instance/connectionState/{instanceName}` on Evolution API. */
export async function getEvolutionConnectionState(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
): Promise<{ exists: boolean; state: string; error?: string }> {
  const url = `${baseUrl.replace(/\/+$/, '')}/instance/connectionState/${encodeURIComponent(instanceName)}`;
  try {
    const res = await fetch(url, {
      headers: { apikey: apiKey },
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (res.status === 404) {
      return { exists: false, state: 'not_found' };
    }
    if (!res.ok) {
      return {
        exists: false,
        state: 'error',
        error: `HTTP ${res.status}: ${text}`,
      };
    }
    const data = JSON.parse(text) as {
      instance?: { state?: string };
      state?: string;
    };
    const state = data.instance?.state || data.state || 'unknown';
    return { exists: true, state };
  } catch (error) {
    return {
      exists: false,
      state: 'unreachable',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Creates (if needed) and requests connection/QR payload for an Evolution API instance. */
export async function connectOrCreateEvolutionInstance(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  exists: boolean,
): Promise<{
  ok: boolean;
  pairingCode?: string;
  qrCode?: string;
  message?: string;
}> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  if (!exists) {
    const createRes = await fetch(`${cleanBase}/instance/create`, {
      method: 'POST',
      headers: { apikey: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instanceName,
        integration: 'WHATSAPP-BAILEYS',
        qrcode: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!createRes.ok) {
      return {
        ok: false,
        message: `Falha ao criar instância (${createRes.status}): ${await createRes.text()}`,
      };
    }
  }

  const connRes = await fetch(
    `${cleanBase}/instance/connect/${encodeURIComponent(instanceName)}`,
    {
      headers: { apikey: apiKey },
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!connRes.ok) {
    return {
      ok: false,
      message: `Falha ao conectar instância (${connRes.status}): ${await connRes.text()}`,
    };
  }

  const body = (await connRes.json()) as {
    pairingCode?: string;
    code?: string;
    qrcode?: { pairingCode?: string; code?: string };
  };
  return {
    ok: true,
    pairingCode: body.pairingCode || body.qrcode?.pairingCode,
    qrCode: body.code || body.qrcode?.code,
  };
}

/** Detects the host gateway IP of a Docker container network (e.g. `172.19.0.1` for `evolution-net`). */
export function resolveDockerGatewayIp(
  containerName = 'evolution_api',
): string | null {
  const res = spawnSync(
    'docker',
    [
      'inspect',
      '-f',
      '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}',
      containerName,
    ],
    { encoding: 'utf8', timeout: 2000 },
  );
  if (res.error || res.status !== 0) return null;
  const candidate = (res.stdout || '')
    .trim()
    .split(/\s+/)
    .find((token) => /^\d+\.\d+\.\d+\.\d+$/.test(token));
  return candidate || null;
}

/** Resolves the Evolution API webhook URL using `WEBHOOK_PUBLIC_URL`, `WEBHOOK_HOST_IP`, detected Docker gateway, or `172.17.0.1`. */
export function resolveEvolutionWebhookUrl(
  port: number,
  env: Record<string, string | undefined> = process.env,
  gatewayIp?: string | null,
): string {
  const explicitPublic = (env.WEBHOOK_PUBLIC_URL || '').trim();
  const hostIp =
    (env.WEBHOOK_HOST_IP || '').trim() ||
    (gatewayIp !== undefined ? gatewayIp : resolveDockerGatewayIp()) ||
    '172.17.0.1';
  const baseUrl = explicitPublic || `http://${hostIp}:${port}/webhook/evolution`;
  const webhookSecret = (
    env.WEBHOOK_SECRET ||
    env.EVOLUTION_WEBHOOK_SECRET ||
    ''
  ).trim();
  if (webhookSecret && !baseUrl.includes('secret=')) {
    return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}secret=${encodeURIComponent(webhookSecret)}`;
  }
  return baseUrl;
}

/** Configures the `MESSAGES_UPSERT` webhook on an Evolution API instance. */
export async function configureEvolutionWebhook(
  baseUrl: string,
  apiKey: string,
  instanceName: string,
  webhookUrl: string,
): Promise<{ ok: boolean; webhookUrl: string; error?: string }> {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/webhook/set/${encodeURIComponent(instanceName)}`;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { apikey: apiKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: webhookUrl,
          byEvents: false,
          base64: false,
          events: ['MESSAGES_UPSERT'],
        },
      }),
    });
    if (response.ok) {
      return { ok: true, webhookUrl };
    }
    return {
      ok: false,
      webhookUrl,
      error: `HTTP ${response.status}: ${await response.text()}`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      webhookUrl,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
