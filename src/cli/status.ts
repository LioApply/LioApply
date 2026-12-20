import * as fs from 'node:fs';
import * as path from 'node:path';
import { LioApplyHomeService } from '../config/lioapply-home.service';
import { CliStatusSnapshot } from '../interfaces/cli/cli.interface';
import { BUILTIN_PROVIDER_PRESETS } from '../services/classifier/providers';
import { firstEnv } from '../utils/env';
import { parseYamlObject } from '../utils/yaml';
import {
  isDaemonRunning,
  isEvolutionReachable,
  isTcpPortOpen,
  resolvePostgresTarget,
} from './infra';
import { paint, shouldUseColor } from './ui/text';

function readConfigState(file: string): 'ok' | 'invalid' {
  try {
    return parseYamlObject(fs.readFileSync(file, 'utf8')) ? 'ok' : 'invalid';
  } catch {
    return 'invalid';
  }
}

/** Gathers everything the startup panel shows; network checks run in parallel. */
export async function collectStatus(
  home: LioApplyHomeService,
  evolutionUrl: string,
): Promise<CliStatusSnapshot> {
  const config = home.readConfig();
  const paths = home.getPaths();
  const preset = BUILTIN_PROVIDER_PRESETS.find(
    (p) => p.id === config.ai.provider,
  );
  const keyEnvs = preset?.keyEnvs ?? [];
  const pg = resolvePostgresTarget();

  const cvPath = process.env.CV_BASE_PATH
    ? path.resolve(process.cwd(), process.env.CV_BASE_PATH)
    : paths.cvFile;

  const [postgresUp, evolutionUp, daemonRunning] = await Promise.all([
    isTcpPortOpen(pg.host, pg.port),
    isEvolutionReachable(evolutionUrl),
    isDaemonRunning(Number(process.env.PORT) || 3000),
  ]);

  return {
    provider: config.ai.provider,
    model: config.ai.model || preset?.model || '—',
    ...(preset?.requiresKey && !firstEnv(keyEnvs)
      ? { missingKey: keyEnvs[0] }
      : {}),
    config: {
      path: paths.configFile,
      state: readConfigState(paths.configFile),
      onboarded: home.isOnboarded(),
    },
    cv: { path: cvPath, exists: fs.existsSync(cvPath) },
    postgresUp,
    evolutionUp,
    daemon: {
      running: daemonRunning,
      cronEnabled: config.schedule.enabled,
      cron: config.schedule.cron,
    },
  };
}

/** Renders the startup panel plus quick actions for whatever is still pending. */
export function renderStatus(
  status: CliStatusSnapshot,
  color = shouldUseColor(),
): string {
  const ok = (text: string) => `${paint('green', '●', color)} ${text}`;
  const warn = (text: string) => `${paint('yellow', '▲', color)} ${text}`;
  const off = (text: string) => `${paint('red', '○', color)} ${text}`;

  const { daemon } = status;
  const cronLabel = daemon.cronEnabled
    ? `cron "${daemon.cron}"`
    : 'cron pausado';
  const daemonLine = daemon.running
    ? ok(`ativo, ${cronLabel}`)
    : daemon.cronEnabled
      ? warn(`parado, ${cronLabel} não vai disparar`)
      : off(`parado, ${cronLabel}`);

  const rows: Array<[string, string]> = [
    [
      'Provedor de IA',
      status.missingKey
        ? warn(
            `${status.provider} / ${status.model} (falta ${status.missingKey})`,
          )
        : ok(`${status.provider} / ${status.model}`),
    ],
    [
      'Configuração',
      status.config.state === 'invalid'
        ? off(`${status.config.path} (YAML inválido, usando padrões)`)
        : status.config.onboarded
          ? ok(status.config.path)
          : warn(`${status.config.path} (perfil pendente)`),
    ],
    ['Currículo', status.cv.exists ? ok(status.cv.path) : warn('pendente')],
    ['PostgreSQL', status.postgresUp ? ok('online') : off('offline')],
    ['Evolution API', status.evolutionUp ? ok('online') : off('offline')],
    ['Daemon', daemonLine],
  ];

  const actions = [
    ...(status.missingKey ? ['/provider para informar a chave de IA'] : []),
    ...(status.cv.exists ? [] : ['/cv para criar seu currículo base']),
    ...(status.postgresUp && status.evolutionUp
      ? []
      : ['/up para subir os containers']),
    ...(status.config.state === 'ok' && !status.config.onboarded
      ? ['conte ao Lio quais vagas você procura']
      : []),
    ...(daemon.cronEnabled && !daemon.running
      ? ['"lioapply start" em outro terminal para ativar o cron']
      : []),
  ];

  return [
    ...rows.map(
      ([label, value]) => `  ${paint('bold', label.padEnd(15), color)}${value}`,
    ),
    ...(actions.length
      ? [
          '',
          `  ${paint('bold', 'Próximos passos', color)}`,
          ...actions.map((a) => `  ${paint('cyan', '›', color)} ${a}`),
        ]
      : []),
    '',
  ].join('\n');
}
