import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CliParseOptions,
  ParsedCliCommand,
} from '../interfaces/cli/cli.interface';
import { ensureBaselineEnv, resolveBundledFile } from './env-setup';
import {
  isRunningInDocker,
  LIOAPPLY_CONTAINER_NAME,
  startDaemonContainer,
  stopDaemonContainer,
  streamDaemonLogs,
} from './infra';

const extractFlagTarget = (
  args: string[],
  flagIndex: number,
  excludeFlags: string[] = [],
): string => {
  const flag = args[flagIndex];
  if (flag.includes('=')) return flag.split('=').slice(1).join('=').trim();
  return args
    .slice(flagIndex + 1)
    .filter((arg) => !excludeFlags.includes(arg))
    .join(' ')
    .trim();
};

/** Parses CLI subcommands and legacy `--flag` aliases into a typed command object. */
export function parseCliArgs(
  argv: string[],
  options?: CliParseOptions,
): ParsedCliCommand {
  const args = argv.map((a) => a.trim()).filter(Boolean);
  if (args.length === 0) return { command: options?.defaultCommand ?? 'help' };

  const [first, ...rest] = args;

  if (
    first === '-h' ||
    first === '--help' ||
    first === 'help' ||
    args.includes('--help') ||
    args.includes('-h')
  ) {
    return { command: 'help' };
  }
  if (first === '-v' || first === '--version' || first === 'version') {
    return { command: 'version' };
  }
  if (first === 'mcp' || args.includes('--mcp')) {
    return { command: 'mcp' };
  }
  if (first === 'start' || first === 'daemon') {
    const foreground =
      rest.includes('--foreground') ||
      rest.includes('--local') ||
      rest.includes('-f');
    const build = rest.includes('--build');
    return { command: 'start', foreground, build };
  }
  if (first === 'stop') {
    return { command: 'stop', all: rest.includes('--all') };
  }
  if (first === 'logs') {
    const follow = !rest.includes('--no-follow');
    let tail = 100;
    const tailEq = rest.find((a) => a.startsWith('--tail='));
    if (tailEq) {
      const parsedTail = Number(tailEq.slice('--tail='.length));
      if (Number.isInteger(parsedTail) && parsedTail > 0) tail = parsedTail;
    } else {
      const tailIdx = rest.indexOf('--tail');
      if (tailIdx !== -1 && rest[tailIdx + 1]) {
        const parsedTail = Number(rest[tailIdx + 1]);
        if (Number.isInteger(parsedTail) && parsedTail > 0) tail = parsedTail;
      }
    }
    return { command: 'logs', follow, tail };
  }
  if (first === 'listen' || args.includes('--listen')) {
    return { command: 'listen' };
  }
  if (first === 'search') {
    return { command: 'search' };
  }
  if (first === 'interactive' || first === 'shell') {
    return { command: 'interactive' };
  }

  if (first === 'cv') {
    return { command: 'cv', target: rest.join(' ').trim() };
  }
  const cvFlagIdx = args.findIndex(
    (a) => a === '--cv' || a.startsWith('--cv='),
  );
  if (cvFlagIdx !== -1) {
    return { command: 'cv', target: extractFlagTarget(args, cvFlagIdx) };
  }

  if (first === 'apply') {
    const confirm = rest.includes('--confirm');
    const target = rest
      .filter((a) => a !== '--confirm')
      .join(' ')
      .trim();
    return { command: 'apply', target, confirm };
  }
  const applyFlagIdx = args.findIndex(
    (a) => a === '--apply' || a.startsWith('--apply='),
  );
  if (applyFlagIdx !== -1) {
    const confirm = args.includes('--confirm');
    return {
      command: 'apply',
      target: extractFlagTarget(args, applyFlagIdx, ['--confirm']),
      confirm,
    };
  }

  return { command: 'unknown', unknownArg: first };
}

/** Reads the package version from the nearest `package.json` relative to compiled output or source. */
export function readPackageVersion(): string {
  for (const rel of ['../../package.json', '../../../package.json']) {
    const candidate = path.resolve(__dirname, rel);
    if (!fs.existsSync(candidate)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as {
        name?: string;
        version?: string;
      };
      if (pkg.name === 'lioapply' && pkg.version) return pkg.version;
    } catch {
      // ignore malformed package.json
    }
  }
  return '0.0.0';
}

export function formatHelpText(version: string): string {
  return [
    `LioApply v${version} — Autonomous AI Career Agent, ATS CV Tailoring & MCP CLI`,
    '',
    'Uso:',
    '  lioapply                      Inicia o modo interativo de onboarding e comandos (/provider, /cv, /whatsapp_instance)',
    '  lioapply <comando> [opções]',
    '',
    'Comandos:',
    '  start [--foreground] [--build]  Inicia o daemon do agente em container Docker (ou local com --foreground)',
    '  stop [--all]                  Para o container do agente (use --all para parar também Postgres e Evolution)',
    '  logs [--no-follow] [--tail N] Exibe os logs do container do agente',
    '  search                        Executa uma busca agêntica one-shot com Stagehand',
    '  cv <id|url|descrição>         Gera currículo ATS personalizado em PDF via Typst',
    '  apply <id|url> [--confirm]    Delega candidatura ao agente Lio (Stagehand)',
    '  listen                        Inicia o servidor HTTP (/health, /board, /webhook/evolution) e cron do agente',
    '  mcp                           Inicia o servidor Model Context Protocol (JSON-RPC 2.0 stdio)',
    '',
    'Opções globais:',
    '  -h, --help                    Exibe esta ajuda',
    '  -v, --version                 Exibe a versão instalada',
  ].join('\n');
}

/** Shared lightweight entrypoint: resolves help/version/errors synchronously and lazy-loads NestJS only for runtime commands. */
export async function runCliEntry(
  argv: string[],
  defaultCommand: 'help' | 'search' | 'interactive',
): Promise<void> {
  const parsed = parseCliArgs(argv, { defaultCommand });

  if (parsed.command === 'help') {
    process.stdout.write(`${formatHelpText(readPackageVersion())}\n`);
    return;
  }
  if (parsed.command === 'version') {
    process.stdout.write(`${readPackageVersion()}\n`);
    return;
  }
  if (parsed.command === 'unknown') {
    process.stderr.write(
      `Comando desconhecido: "${parsed.unknownArg}". Execute "lioapply --help" para ver os comandos.\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (parsed.command === 'interactive') {
    const { runInteractiveCli } = await import('./interactive.js');
    await runInteractiveCli();
    return;
  }

  if (
    parsed.command === 'start' &&
    !parsed.foreground &&
    !isRunningInDocker()
  ) {
    const cwd = process.cwd();
    const { path: envFile } = ensureBaselineEnv(cwd);
    const composeFile = resolveBundledFile('docker-compose.yml', cwd);
    if (!composeFile) {
      process.stderr.write(
        '❌ Arquivo docker-compose.yml não encontrado. Use "lioapply start --foreground" para rodar localmente.\n',
      );
      process.exitCode = 1;
      return;
    }
    const hostHome = path.resolve(
      process.env.LIOAPPLY_HOME || path.join(os.homedir(), '.lioapply'),
    );
    process.stdout.write(
      '🐳 Subindo LioApply em container Docker em background...\n',
    );
    const res = await startDaemonContainer({
      composeFile,
      envFile,
      hostHome,
      build: parsed.build,
    });
    if (!res.ok) {
      process.stderr.write(
        `❌ ${res.error}\n💡 Para rodar sem Docker, use: lioapply start --foreground\n`,
      );
      process.exitCode = 1;
      return;
    }
    const port = process.env.PORT || '3000';
    process.stdout.write(
      [
        `✅ Container "${LIOAPPLY_CONTAINER_NAME}" ativo em background (continua rodando após encerrar o SSH).`,
        `   Board: http://localhost:${port}/board`,
        '   Logs:  lioapply logs',
        '   Parar: lioapply stop',
        '   Local: lioapply start --foreground',
        '',
      ].join('\n'),
    );
    return;
  }

  if (parsed.command === 'stop') {
    const cwd = process.cwd();
    const composeFile = resolveBundledFile('docker-compose.yml', cwd);
    const envPath = path.join(cwd, '.env');
    const res = await stopDaemonContainer({
      composeFile,
      envFile: fs.existsSync(envPath) ? envPath : undefined,
      all: parsed.all,
    });
    if (!res.ok) {
      process.stderr.write(`❌ ${res.error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(
      parsed.all
        ? '🛑 Stack LioApply (agente, PostgreSQL e Evolution API) encerrada.\n'
        : `🛑 Container "${LIOAPPLY_CONTAINER_NAME}" parado.\n`,
    );
    return;
  }

  if (parsed.command === 'logs') {
    const code = await streamDaemonLogs({
      follow: parsed.follow,
      tail: parsed.tail,
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  const { executeCliCommand } = await import('./runner.js');
  await executeCliCommand(parsed);
}
