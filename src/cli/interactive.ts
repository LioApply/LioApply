import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import * as QRCode from 'qrcode';
import { LioApplyHomeService } from '../config/lioapply-home.service';
import {
  AgentAiProvider,
  AgentClassifierProvider,
  AgentCvProvider,
} from '../interfaces/agent-config/agent-config.interface';
import {
  ShellCommandName,
  ShellLineReader,
  ShellPrompts,
} from '../interfaces/cli/cli.interface';
import type { LioAgentService } from '../services/agent/lio-agent.service';
import type { StagehandBrowserService } from '../services/browser/stagehand-browser.service';
import type { ClassifierService } from '../services/classifier/classifier.service';
import { BUILTIN_PROVIDER_PRESETS } from '../services/classifier/providers';
import {
  extractInlineFilePaths,
  extractTextFromFile,
  SUPPORTED_IMPORT_EXTENSIONS_LABEL,
} from '../utils/file-import';
import { renderCliBanner } from './banner';
import {
  completeShellCommand,
  formatCommandList,
  parseShellInput,
} from './commands';
import {
  ensureBaselineEnv,
  ensureConfigFromExample,
  readEnvFile,
  resolveBundledFile,
  updateJobsConfigClassifier,
  upsertEnvVars,
} from './env-setup';
import {
  configureEvolutionWebhook,
  connectOrCreateEvolutionInstance,
  getContainerTailLogs,
  getEvolutionConnectionState,
  isDaemonRunning,
  isEvolutionReachable,
  resolveEvolutionWebhookUrl,
  resolveHostEvolutionUrl,
  startInfraContainers,
  waitForEvolutionReady,
  waitForPostgresReady,
} from './infra';
import { readPackageVersion } from './router';
import { collectStatus, renderStatus } from './status';
import { createLineReader } from './ui/line-reader';
import { createPrompts } from './ui/prompts';
import { paint, sanitizeTerminalText, shouldUseColor } from './ui/text';

interface ShellContext {
  cwd: string;
  home: LioApplyHomeService;
  reader: ShellLineReader;
  prompts: ShellPrompts;
  agent?: LioAgentService;
  browser?: StagehandBrowserService;
  classifier?: ClassifierService;
}

const print = (text: string) => process.stdout.write(`${text}\n`);
const errorMessage = (err: unknown) =>
  sanitizeTerminalText(err instanceof Error ? err.message : String(err));
const resolveEvolutionUrl = (env: Record<string, string>) =>
  resolveHostEvolutionUrl(env.EVOLUTION_API_URL || env.evolutionApiUrl);

/** One browser per shell: `/login` and the agent share the same persistent Chromium profile. */
async function getBrowser(ctx: ShellContext): Promise<StagehandBrowserService> {
  if (!ctx.browser) {
    const { BrowserHandoffService } =
      await import('../services/browser/browser-handoff.service.js');
    const { HandoffTunnelService } =
      await import('../services/browser/handoff-tunnel.service.js');
    const { StagehandBrowserService } =
      await import('../services/browser/stagehand-browser.service.js');
    ctx.browser = new StagehandBrowserService(
      ctx.home,
      new BrowserHandoffService(new HandoffTunnelService(ctx.home)),
    );
  }
  return ctx.browser;
}

async function getAgent(ctx: ShellContext): Promise<LioAgentService> {
  if (!ctx.agent) {
    const [
      { AgentLlmService },
      { LioAgentService },
      { ClassifierService },
      { createProviders },
      { CvConfigService },
      { CvLlmService },
      { CvOptimizationService },
      { JobPageMetadataService },
      { TypstCompilerService },
      { TypstTemplateService },
    ] = await Promise.all([
      import('../services/agent/agent-llm.service.js'),
      import('../services/agent/lio-agent.service.js'),
      import('../services/classifier/classifier.service.js'),
      import('../services/classifier/providers/index.js'),
      import('../services/cv/cv-config.service.js'),
      import('../services/cv/cv-llm.service.js'),
      import('../services/cv/cv-optimization.service.js'),
      import('../services/cv/job-page-metadata.service.js'),
      import('../services/cv/typst-compiler.service.js'),
      import('../services/cv/typst-template.service.js'),
    ]);

    const providers = createProviders();
    const cvConfigService = new CvConfigService(undefined, ctx.home);
    const cvLlmService = new CvLlmService(cvConfigService, providers);
    const classifierService = new ClassifierService(
      undefined,
      providers,
      ctx.home,
    );
    classifierService.initializeProvider();
    ctx.classifier = classifierService;

    const cvService = new CvOptimizationService(
      cvConfigService,
      undefined as unknown as never,
      cvLlmService,
      classifierService,
      new TypstTemplateService(),
      new TypstCompilerService(),
      undefined as unknown as never,
      new JobPageMetadataService(),
    );

    ctx.agent = new LioAgentService(
      ctx.home,
      new AgentLlmService(ctx.home),
      await getBrowser(ctx),
      cvService,
    );
  }
  return ctx.agent;
}

async function ensureInstanceWebhook(
  env: Record<string, string>,
  instanceName: string,
  baseUrl: string,
  apiKey: string,
): Promise<void> {
  const port = Number(env.PORT || process.env.PORT || 3000);
  const webhookUrl = resolveEvolutionWebhookUrl(port, {
    ...process.env,
    ...env,
  });
  const res = await configureEvolutionWebhook(
    baseUrl,
    apiKey,
    instanceName,
    webhookUrl,
  );
  if (res.ok) {
    print(
      `🔗 Webhook configurado automaticamente na Evolution API (${instanceName}) -> ${webhookUrl}`,
    );
  } else {
    print(
      `⚠️ Não foi possível configurar o webhook automaticamente: ${sanitizeTerminalText(res.error ?? 'erro desconhecido')}`,
    );
  }
  if (!(await isDaemonRunning(port))) {
    print(
      '💡 Para o agente responder no WhatsApp, inicie o daemon com: lioapply start',
    );
  }
}

async function handleUpCommand(ctx: ShellContext): Promise<void> {
  const { path: envPath } = ensureBaselineEnv(ctx.cwd);
  const composeFile = resolveBundledFile('docker-compose.yml', ctx.cwd);
  if (!composeFile) {
    print('❌ Arquivo docker-compose.yml não encontrado.');
    return;
  }

  const evolutionUrl = resolveEvolutionUrl(readEnvFile(envPath));
  const result = await ctx.prompts.withSpinner(
    '🐳 Subindo containers PostgreSQL e Evolution API...',
    async (update) => {
      const started = await startInfraContainers(composeFile, envPath, (line) =>
        update(`🐳 ${sanitizeTerminalText(line)}`),
      );
      if (!started.ok) return started;
      update('⏳ Aguardando PostgreSQL e Evolution API responderem...');
      const [postgres, evolution] = await Promise.all([
        waitForPostgresReady(),
        waitForEvolutionReady(evolutionUrl),
      ]);
      return { ok: true, postgres, evolution };
    },
  );

  if (!('postgres' in result)) {
    print(`❌ ${sanitizeTerminalText(result.error ?? 'Falha no Docker.')}`);
    return;
  }
  const pending = [
    ...(result.postgres ? [] : ['PostgreSQL']),
    ...(result.evolution ? [] : ['Evolution API']),
  ];
  print(
    pending.length
      ? `⚠️ Containers iniciados, mas ainda sem resposta: ${pending.join(' e ')}.`
      : '✅ PostgreSQL e Evolution API online!',
  );
  if (!result.evolution) {
    const logs = getContainerTailLogs('evolution_api', 15);
    if (logs) {
      print('--- Últimos logs de evolution_api ---');
      print(sanitizeTerminalText(logs));
      print('-------------------------------------');
    }
    print('💡 Acompanhe com: docker logs -f evolution_api');
    return;
  }

  const env = readEnvFile(envPath);
  const apiKey = env.AUTHENTICATION_API_KEY || env.apiKey || '';
  const instanceName = env.INSTANCE_NAME || '';
  if (apiKey && instanceName) {
    await ensureInstanceWebhook(env, instanceName, evolutionUrl, apiKey);
  }
}

async function handleProviderCommand(ctx: ShellContext): Promise<void> {
  const envPath = path.join(ctx.cwd, '.env');
  const currentEnv = readEnvFile(envPath);
  const active = ctx.home.readConfig().ai.provider;

  const chatPresets = BUILTIN_PROVIDER_PRESETS.filter(
    (preset) => preset.supportsChat !== false,
  );
  const chosen = await ctx.prompts.select(
    `Selecione o provedor de IA para chat/agente (atual: ${active})`,
    chatPresets.map((preset) => ({
      label: `${preset.id.padEnd(11)} ${preset.label}`,
      hint: `modelo padrão: ${preset.model}`,
      value: preset,
    })),
  );
  if (!chosen) {
    print('Operação cancelada.');
    return;
  }

  const updates: Record<string, string> = {};
  const primaryKeyEnv = chosen.keyEnvs?.[0];

  if (chosen.requiresKey && primaryKeyEnv) {
    const existing = currentEnv[primaryKeyEnv] || process.env[primaryKeyEnv];
    const hint = existing
      ? ` (Enter para manter atual ****${existing.slice(-4)})`
      : '';
    const key = await ctx.prompts.password(`Informe ${primaryKeyEnv}${hint}`);
    if (key) {
      updates[primaryKeyEnv] = key;
    } else if (!existing) {
      print(
        `⚠️ Nenhuma chave informada para ${primaryKeyEnv}. Você pode preencher depois no .env.`,
      );
    }
  } else if (chosen.id === 'ollama') {
    const url = await ctx.prompts.text(
      `URL do Ollama (Enter para ${chosen.baseUrl})`,
    );
    if (url) updates.OLLAMA_BASE_URL = url;
  }

  const modelInput = await ctx.prompts.text(
    `Modelo (Enter para usar "${chosen.model}")`,
  );
  // Always store the resolved model: keeping the previous one would send it to the wrong provider.
  const model = modelInput || chosen.model;

  const savedTo: string[] = [];
  if (Object.keys(updates).length > 0) {
    upsertEnvVars(envPath, updates);
    savedTo.push(envPath);
  }
  ctx.home.updateConfig({
    ai: {
      ...ctx.home.readConfig().ai,
      provider: chosen.id as AgentAiProvider,
      model,
    },
  });
  savedTo.push(ctx.home.getPaths().configFile);
  ctx.classifier?.initializeProvider();
  print(`✅ Provedor de IA "${chosen.id}" salvo em:`);
  savedTo.forEach((file) => print(`   ${file}`));
  print(
    '💡 Para configurar todos os provedores (Agente, Classificador e Currículo), use /config.',
  );
}

async function handleClassifierCommand(ctx: ShellContext): Promise<void> {
  const envPath = path.join(ctx.cwd, '.env');
  const currentEnv = readEnvFile(envPath);
  const cfg = ctx.home.readConfig();
  const active =
    cfg.classifier?.provider ||
    currentEnv.CLASSIFIER_PROVIDER ||
    process.env.CLASSIFIER_PROVIDER ||
    `auto (segue ${cfg.ai.provider})`;

  const options: Array<{
    label: string;
    hint: string;
    value: (typeof BUILTIN_PROVIDER_PRESETS)[number] | 'auto';
  }> = [
    ...BUILTIN_PROVIDER_PRESETS.map((preset) => {
      const keyEnvs = preset.keyEnvs || [];
      const hasKey =
        !preset.requiresKey ||
        keyEnvs.some((k) => Boolean(currentEnv[k] || process.env[k]));
      const keyStatus = hasKey ? '✓ chave configurada' : `requer ${keyEnvs[0]}`;
      return {
        label: `${preset.id.padEnd(11)} ${preset.label}`,
        hint: `modelo: ${preset.model} · ${keyStatus}`,
        value: preset,
      };
    }),
    {
      label: 'auto        Detecção automática',
      hint: 'usa o primeiro provedor com chave configurada',
      value: 'auto',
    },
  ];
  const chosen = await ctx.prompts.select(
    `Selecione o classificador de vagas (atual: ${active})`,
    options,
  );
  if (!chosen) {
    print('Operação cancelada.');
    return;
  }

  if (chosen === 'auto') {
    upsertEnvVars(envPath, {
      CLASSIFIER_PROVIDER: 'auto',
      CLASSIFIER_MODEL: '',
    });
    delete process.env.CLASSIFIER_MODEL;
    ctx.home.updateConfig({ classifier: { provider: 'auto' } });
    const jobsConfigPath = updateJobsConfigClassifier('auto', '', ctx.cwd);
    print('✅ Classificador configurado para detecção automática ("auto") em:');
    [envPath, ctx.home.getPaths().configFile, jobsConfigPath].forEach((file) =>
      print(`   ${file}`),
    );
    return;
  }

  const updates: Record<string, string> = { CLASSIFIER_PROVIDER: chosen.id };
  const primaryKeyEnv = chosen.keyEnvs?.[0];

  if (primaryKeyEnv) {
    const existing = currentEnv[primaryKeyEnv] || process.env[primaryKeyEnv];
    const hint = existing
      ? ` (Enter para manter atual ****${existing.slice(-4)})`
      : chosen.id === 'jev'
        ? ' (opcional se usar endpoint local)'
        : '';
    const key = await ctx.prompts.password(`Informe ${primaryKeyEnv}${hint}`);
    if (key) {
      updates[primaryKeyEnv] = key;
    } else if (!existing && chosen.requiresKey) {
      print(
        `⚠️ Nenhuma chave informada para ${primaryKeyEnv}. Você pode preencher depois no .env.`,
      );
    }
  } else if (chosen.id === 'ollama') {
    const url = await ctx.prompts.text(
      `URL do Ollama (Enter para ${chosen.baseUrl})`,
    );
    if (url) updates.OLLAMA_BASE_URL = url;
  }

  const modelInput = await ctx.prompts.text(
    `Modelo classificador (Enter para "${chosen.model}")`,
  );
  const model = modelInput || chosen.model;
  updates.CLASSIFIER_MODEL = model;

  upsertEnvVars(envPath, updates);
  const jobsConfigPath = updateJobsConfigClassifier(chosen.id, model, ctx.cwd);
  ctx.home.updateConfig({
    classifier: {
      provider: chosen.id as AgentClassifierProvider,
      model,
    },
  });
  ctx.classifier?.initializeProvider();

  print(`✅ Classificador "${chosen.id}" (${model}) salvo em:`);
  [envPath, ctx.home.getPaths().configFile, jobsConfigPath].forEach((file) =>
    print(`   ${file}`),
  );
  print(`ℹ️ O provedor de chat/agente continua sendo "${cfg.ai.provider}".`);
}

async function handleCvProviderCommand(ctx: ShellContext): Promise<void> {
  const envPath = path.join(ctx.cwd, '.env');
  const currentEnv = readEnvFile(envPath);
  const cfg = ctx.home.readConfig();
  const active =
    cfg.cv?.provider ||
    currentEnv.CV_PROVIDER ||
    process.env.CV_PROVIDER ||
    `auto (segue ${cfg.ai.provider})`;

  const chatPresets = BUILTIN_PROVIDER_PRESETS.filter(
    (preset) => preset.supportsChat !== false,
  );
  const options: Array<{
    label: string;
    hint: string;
    value: (typeof chatPresets)[number] | 'auto';
  }> = [
    ...chatPresets.map((preset) => {
      const keyEnvs = preset.keyEnvs || [];
      const hasKey =
        !preset.requiresKey ||
        keyEnvs.some((k) => Boolean(currentEnv[k] || process.env[k]));
      const defaultModel = preset.chatModel || preset.model;
      const keyStatus = hasKey ? '✓ chave configurada' : `requer ${keyEnvs[0]}`;
      return {
        label: `${preset.id.padEnd(11)} ${preset.label}`,
        hint: `modelo: ${defaultModel} · ${keyStatus}`,
        value: preset,
      };
    }),
    {
      label: 'auto        Detecção automática',
      hint: 'usa o primeiro provedor LLM com chave configurada',
      value: 'auto',
    },
  ];
  const chosen = await ctx.prompts.select(
    `Selecione o provedor de otimização de currículo (atual: ${active})`,
    options,
  );
  if (!chosen) {
    print('Operação cancelada.');
    return;
  }

  if (chosen === 'auto') {
    upsertEnvVars(envPath, { CV_PROVIDER: 'auto', CV_MODEL: '' });
    delete process.env.CV_MODEL;
    ctx.home.updateConfig({ cv: { provider: 'auto' } });
    print(
      '✅ Otimizador de currículo configurado para detecção automática ("auto") em:',
    );
    [envPath, ctx.home.getPaths().configFile].forEach((file) =>
      print(`   ${file}`),
    );
    return;
  }

  const updates: Record<string, string> = { CV_PROVIDER: chosen.id };
  const primaryKeyEnv = chosen.keyEnvs?.[0];

  if (chosen.requiresKey && primaryKeyEnv) {
    const existing = currentEnv[primaryKeyEnv] || process.env[primaryKeyEnv];
    const hint = existing
      ? ` (Enter para manter atual ****${existing.slice(-4)})`
      : '';
    const key = await ctx.prompts.password(`Informe ${primaryKeyEnv}${hint}`);
    if (key) {
      updates[primaryKeyEnv] = key;
    } else if (!existing) {
      print(
        `⚠️ Nenhuma chave informada para ${primaryKeyEnv}. Você pode preencher depois no .env.`,
      );
    }
  } else if (chosen.id === 'ollama') {
    const url = await ctx.prompts.text(
      `URL do Ollama (Enter para ${chosen.baseUrl})`,
    );
    if (url) updates.OLLAMA_BASE_URL = url;
  }

  const defaultModel = chosen.chatModel || chosen.model;
  const modelInput = await ctx.prompts.text(
    `Modelo para currículo (Enter para "${defaultModel}")`,
  );
  const model = modelInput || defaultModel;
  updates.CV_MODEL = model;

  upsertEnvVars(envPath, updates);
  ctx.home.updateConfig({
    cv: {
      provider: chosen.id as AgentCvProvider,
      model,
    },
  });

  print(`✅ Otimizador de currículo "${chosen.id}" (${model}) salvo em:`);
  [envPath, ctx.home.getPaths().configFile].forEach((file) =>
    print(`   ${file}`),
  );
  print(`ℹ️ O provedor de chat/agente continua sendo "${cfg.ai.provider}".`);
}

async function handleConfigCommand(
  ctx: ShellContext,
  arg: string,
): Promise<void> {
  const section = arg.trim().toLowerCase();
  if (/^(agent|agente|chat|ai|provider)$/.test(section)) {
    return handleProviderCommand(ctx);
  }
  if (/^(classifier|classificador)$/.test(section)) {
    return handleClassifierCommand(ctx);
  }
  if (/^(cv|curriculo|currículo)$/.test(section)) {
    return handleCvProviderCommand(ctx);
  }

  const cfg = ctx.home.readConfig();
  const clsActive =
    cfg.classifier?.provider ||
    process.env.CLASSIFIER_PROVIDER ||
    `auto (segue ${cfg.ai.provider})`;
  const cvActive =
    cfg.cv?.provider ||
    process.env.CV_PROVIDER ||
    `auto (segue ${cfg.ai.provider})`;

  const chosen = await ctx.prompts.select('O que deseja configurar?', [
    {
      label: 'Agente / Chat',
      hint: `atual: ${cfg.ai.provider} / ${cfg.ai.model || 'padrão'}`,
      value: 'agent' as const,
    },
    {
      label: 'Classificador de Vagas',
      hint: `atual: ${clsActive}`,
      value: 'classifier' as const,
    },
    {
      label: 'Otimização de Currículo (CV)',
      hint: `atual: ${cvActive}`,
      value: 'cv' as const,
    },
  ]);
  if (!chosen) {
    print('Operação cancelada.');
    return;
  }
  if (chosen === 'agent') return handleProviderCommand(ctx);
  if (chosen === 'classifier') return handleClassifierCommand(ctx);
  return handleCvProviderCommand(ctx);
}

async function handleCvCommand(
  ctx: ShellContext,
  target: string,
): Promise<void> {
  if (target) {
    const { runOneShot } = await import('./runner.js');
    await runOneShot({ command: 'cv', target });
    return;
  }

  const { homeDir, cvFile } = ctx.home.ensureInitialized(ctx.cwd);
  let cvPath = process.env.CV_BASE_PATH
    ? path.resolve(ctx.cwd, process.env.CV_BASE_PATH)
    : '';
  if (!cvPath) {
    const { created } = ensureConfigFromExample(
      path.basename(cvFile),
      'cv.base.example.yaml',
      homeDir,
    );
    cvPath = cvFile;
    if (created) print(`📄 Template inicial criado em ${cvPath}.`);
  }

  if (!ctx.reader.interactive) {
    print(`ℹ️ Edite seu currículo base em: ${cvPath}`);
    return;
  }

  const [editor, ...editorArgs] = (
    process.env.VISUAL ||
    process.env.EDITOR ||
    (process.platform === 'win32' ? 'notepad' : 'nano')
  )
    .trim()
    .split(/\s+/);
  print(`✏️ Abrindo ${cvPath} com "${editor}"...`);
  const result = spawnSync(editor, [...editorArgs, cvPath], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  print(
    result.error
      ? `⚠️ Não foi possível abrir "${editor}" (${result.error.message}). Edite manualmente o arquivo: ${cvPath}`
      : '✅ Edição do currículo finalizada.',
  );
}

/** Prints the QR Code, unless it would wrap and become unreadable. */
async function printQrCode(payload: string): Promise<void> {
  const color = shouldUseColor();
  const qr = await QRCode.toString(
    payload,
    color ? { type: 'terminal', small: true } : { type: 'utf8' },
  );
  // qrcode's small terminal output uses a 1-module quiet zone; utf8 uses 4.
  const width = QRCode.create(payload, {}).modules.size + (color ? 2 : 8);
  const columns = process.stdout.columns ?? 80;
  if (columns < width) {
    print(
      `⚠️ O QR Code precisa de ${width} colunas (o terminal tem ${columns}). Amplie a janela e repita /whatsapp_instance.`,
    );
    return;
  }
  print('📱 WhatsApp > Aparelhos conectados > Conectar um aparelho:');
  print(qr);
}

async function handleWhatsappInstanceCommand(ctx: ShellContext): Promise<void> {
  const { path: envPath } = ensureBaselineEnv(ctx.cwd);
  const env = readEnvFile(envPath);
  const baseUrl = resolveEvolutionUrl(env);
  let apiKey = env.AUTHENTICATION_API_KEY || env.apiKey || '';
  let instanceName = env.INSTANCE_NAME || 'lioapply';

  if (!(await isEvolutionReachable(baseUrl))) {
    print(`⚠️ Evolution API não respondeu em ${baseUrl}.`);
    const startNow = await ctx.prompts.confirm(
      'Deseja subir os containers (PostgreSQL + Evolution API) agora?',
    );
    if (!startNow) return;
    await handleUpCommand(ctx);
  }

  if (!apiKey) {
    apiKey = await ctx.prompts.password(
      'Informe a API Key da Evolution API (AUTHENTICATION_API_KEY)',
    );
    if (apiKey) upsertEnvVars(envPath, { AUTHENTICATION_API_KEY: apiKey });
  }

  const customInstance = await ctx.prompts.text(
    `Nome da instância (Enter para "${instanceName}")`,
  );
  if (customInstance) {
    instanceName = customInstance;
    upsertEnvVars(envPath, { INSTANCE_NAME: instanceName });
  }

  const status = await ctx.prompts.withSpinner(
    `🔍 Verificando instância "${instanceName}" em ${baseUrl}...`,
    () => getEvolutionConnectionState(baseUrl, apiKey, instanceName),
  );
  if (status.state === 'open') {
    print(`✅ Instância "${instanceName}" conectada e pronta!`);
    await ensureInstanceWebhook(env, instanceName, baseUrl, apiKey);
    return;
  }
  if (status.error) {
    print(
      `❌ Não foi possível consultar a Evolution API: ${sanitizeTerminalText(status.error)}`,
    );
    return;
  }

  print(
    `ℹ️ Status da instância "${instanceName}": ${sanitizeTerminalText(status.state)}.`,
  );
  const proceed = await ctx.prompts.confirm(
    status.exists
      ? 'Conectar / gerar novo código de pareamento?'
      : 'Criar e conectar a instância agora?',
  );
  if (!proceed) return;

  const conn = await ctx.prompts.withSpinner(
    '🔗 Solicitando conexão à Evolution API...',
    () =>
      connectOrCreateEvolutionInstance(
        baseUrl,
        apiKey,
        instanceName,
        status.exists,
      ),
  );
  if (!conn.ok) {
    print(`❌ ${sanitizeTerminalText(conn.message ?? 'Falha ao conectar.')}`);
    return;
  }
  if (conn.qrCode) await printQrCode(conn.qrCode);
  if (conn.pairingCode) {
    print(
      `🔑 Código de pareamento WhatsApp: ${sanitizeTerminalText(conn.pairingCode)}`,
    );
  }
  print(
    `💡 Você também pode escanear o QR pelo painel da Evolution API em ${baseUrl.replace(/\/+$/, '')}/manager`,
  );
  await ensureInstanceWebhook(env, instanceName, baseUrl, apiKey);
}

async function handleSearchCommand(ctx: ShellContext): Promise<void> {
  // The search opens its own Chromium on the same profile directory, which allows one owner only.
  while (ctx.browser && (await ctx.browser.closeSession()).closed);
  const { runOneShot } = await import('./runner.js');
  await runOneShot({ command: 'search' });
}

async function handleLoginCommand(
  ctx: ShellContext,
  url: string,
): Promise<void> {
  const browser = await getBrowser(ctx);
  const res = await browser.safeLogin(url || undefined);
  print(`🔐 ${sanitizeTerminalText(res.message)}`);
}

async function handleImportCommand(
  ctx: ShellContext,
  rawPath: string,
): Promise<void> {
  const target =
    rawPath ||
    (await ctx.prompts.text(
      `Caminho do arquivo (${SUPPORTED_IMPORT_EXTENSIONS_LABEL})`,
    ));
  if (!target) {
    print('Operação cancelada.');
    return;
  }

  const extracted = await ctx.prompts.withSpinner('📄 Lendo arquivo...', () =>
    extractTextFromFile(target, ctx.cwd),
  );
  const agent = await getAgent(ctx);
  const truncationNote = extracted.truncated
    ? ' (conteúdo truncado no limite de segurança)'
    : '';
  const prompt = [
    `O usuário importou o arquivo "${extracted.fileName}"${truncationNote}.`,
    'Analise o conteúdo abaixo. Se for um currículo, estruture os dados reais no schema BaseCvData (preservando métricas e fatos, sem inventar nada).',
    'Se já existir um cv.yaml configurado, mostre um resumo curto e peça confirmação antes de chamar cv_update; sugira também atualizar o perfil e onboarded: true via config_update.',
    '',
    '--- CONTEÚDO DO ARQUIVO ---',
    extracted.text,
    '--- FIM DO ARQUIVO ---',
  ].join('\n');

  const res = await ctx.prompts.withSpinner(
    `🦁 Lio está analisando "${extracted.fileName}"...`,
    () => agent.chat('cli', prompt),
  );
  print(`\n🤖 Lio: ${sanitizeTerminalText(res.reply)}\n`);
}

async function handleChat(ctx: ShellContext, message: string): Promise<void> {
  const inlinePaths = extractInlineFilePaths(message, ctx.cwd);
  let prompt = message;

  if (inlinePaths.length) {
    const attachments: string[] = [];
    for (const filePath of inlinePaths) {
      const extracted = await ctx.prompts.withSpinner(
        `📄 Lendo ${path.basename(filePath)}...`,
        () => extractTextFromFile(filePath, ctx.cwd),
      );
      const truncationNote = extracted.truncated ? ' (truncado)' : '';
      attachments.push(
        `--- ARQUIVO ANEXADO: ${extracted.fileName}${truncationNote} ---\n${extracted.text}\n--- FIM DE ${extracted.fileName} ---`,
      );
    }
    prompt = `${message}\n\n${attachments.join('\n\n')}`;
  }

  const agent = await getAgent(ctx);
  const res = await ctx.prompts.withSpinner('🦁 Lio está pensando...', () =>
    agent.chat('cli', prompt),
  );
  print(`\n🤖 Lio: ${sanitizeTerminalText(res.reply)}\n`);
}

async function runFirstRunCheck(ctx: ShellContext): Promise<void> {
  const envResult = ensureBaselineEnv(ctx.cwd);
  const jobsConfigResult = ensureConfigFromExample(
    'jobs.config.yaml',
    'jobs.config.example.yaml',
    ctx.cwd,
  );
  const env = readEnvFile(envResult.path);
  for (const [key, val] of Object.entries(env)) {
    if (val && !process.env[key]) process.env[key] = val;
  }
  ctx.home.ensureInitialized(ctx.cwd);

  if (envResult.created || jobsConfigResult.created) {
    print('✨ Arquivos iniciais preparados (.env / jobs.config.yaml).');
  }

  const status = await collectStatus(ctx.home, resolveEvolutionUrl(env));
  print(renderStatus(status));

  // Piped input belongs to the command loop, so never consume it with a startup question.
  if (!ctx.reader.interactive || (status.postgresUp && status.evolutionUp)) {
    return;
  }
  if (
    await ctx.prompts.confirm(
      'Deseja subir os containers Docker (PostgreSQL + Evolution API) agora?',
    )
  ) {
    await handleUpCommand(ctx);
  }
}

const HANDLERS: Record<
  Exclude<ShellCommandName, '/exit'>,
  (ctx: ShellContext, arg: string) => Promise<void> | void
> = {
  '/config': handleConfigCommand,
  '/cv': handleCvCommand,
  '/import': handleImportCommand,
  '/whatsapp_instance': handleWhatsappInstanceCommand,
  '/login': handleLoginCommand,
  '/up': handleUpCommand,
  '/search': handleSearchCommand,
  '/help': () => {
    print(formatCommandList());
  },
};

/** Interactive slash-command onboarding and runtime shell (`lioapply` without args). */
export async function runInteractiveCli(cwd = process.cwd()): Promise<void> {
  const reader = createLineReader({ completer: completeShellCommand });
  const ctx: ShellContext = {
    cwd,
    home: new LioApplyHomeService(),
    reader,
    prompts: createPrompts(reader),
  };

  print(renderCliBanner(readPackageVersion()));

  try {
    await runFirstRunCheck(ctx);
    print(formatCommandList());

    const promptLabel = `${paint('cyan', 'lioapply>')} `;
    while (true) {
      const raw = await reader.question(promptLabel, { history: true });
      if (raw === null) break;
      if (!raw) continue;

      const { name, token, arg } = parseShellInput(raw);
      if (name === '/exit') break;
      try {
        if (name) {
          await HANDLERS[name](ctx, arg);
        } else if (raw.startsWith('/')) {
          print(
            `Comando não reconhecido: "${token}". Digite /help para ver as opções.`,
          );
        } else {
          await handleChat(ctx, raw);
        }
      } catch (err) {
        print(`❌ ${errorMessage(err)}`);
      }
    }
    print('Até mais! 👋');
  } finally {
    reader.close();
    await ctx.browser?.onModuleDestroy();
  }
}
