import { INestApplicationContext, Logger, LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as fs from 'fs';
import * as path from 'path';
import { AppModule } from '../app.module';
import { ParsedCliCommand } from '../interfaces/cli/cli.interface';
import { JobHistoryRepository } from '../repositories/job-history.repository';
import { LioAgentService } from '../services/agent/lio-agent.service';
import { CvOptimizationService } from '../services/cv/cv-optimization.service';
import { LioMcpService } from '../services/mcp/lio-mcp.service';
import { TaskService } from '../services/task-service/task-service.service';
import { getEvolutionApiKey, getEvolutionBaseUrl } from '../utils/evolution';
import { HttpValidationPipe } from '../utils/http-security';

/** Writes NestJS logs strictly to stderr so stdout stays clean for JSON-RPC 2.0 MCP traffic. */
function createStderrLogger(): LoggerService {
  const write = (level: string, message: unknown, context?: string) => {
    const prefix = context ? `[${context}] ` : '';
    const text =
      typeof message === 'string'
        ? message
        : message instanceof Error
          ? message.message
          : JSON.stringify(message);
    process.stderr.write(`[${level}] ${prefix}${text}\n`);
  };
  return {
    log: (message: unknown, context?: string) => write('LOG', message, context),
    error: (message: unknown, trace?: string, context?: string) =>
      write('ERROR', trace ? `${String(message)}\n${trace}` : message, context),
    warn: (message: unknown, context?: string) =>
      write('WARN', message, context),
    debug: (message: unknown, context?: string) =>
      write('DEBUG', message, context),
    verbose: (message: unknown, context?: string) =>
      write('VERBOSE', message, context),
  };
}

async function registerEvolutionWebhook(
  port: number,
  logger: Logger,
): Promise<void> {
  const baseUrl = getEvolutionBaseUrl('http://localhost:8080');
  const apiKey = getEvolutionApiKey();
  const instanceName = process.env.INSTANCE_NAME;

  if (!apiKey || !instanceName) {
    logger.warn(
      '⚠️ apiKey ou INSTANCE_NAME ausentes no .env — pulando auto-registro de webhook na Evolution API.',
    );
    return;
  }

  const baseWebhookUrl =
    process.env.WEBHOOK_PUBLIC_URL ||
    `http://${process.env.WEBHOOK_HOST_IP || '172.17.0.1'}:${port}/webhook/evolution`;
  const webhookSecret = (
    process.env.WEBHOOK_SECRET ||
    process.env.EVOLUTION_WEBHOOK_SECRET ||
    ''
  ).trim();
  const webhookUrl =
    webhookSecret && !baseWebhookUrl.includes('secret=')
      ? `${baseWebhookUrl}${baseWebhookUrl.includes('?') ? '&' : '?'}secret=${encodeURIComponent(webhookSecret)}`
      : baseWebhookUrl;

  try {
    const response = await fetch(`${baseUrl}/webhook/set/${instanceName}`, {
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
      logger.log(
        `🔗 Webhook registrado automaticamente na Evolution API (${instanceName}) -> ${webhookUrl}`,
      );
    } else {
      logger.warn(
        `⚠️ Evolution API retornou status ${response.status} ao registrar webhook: ${await response.text()}`,
      );
    }
  } catch (err: unknown) {
    const errMessage = err instanceof Error ? err.message : String(err);
    logger.warn(
      `⚠️ Não foi possível registrar webhook na Evolution API (${errMessage}).`,
    );
  }
}

async function runCvCommand(
  app: INestApplicationContext,
  target: string,
  logger: Logger,
): Promise<void> {
  if (!target)
    throw new Error(
      'Informe o ID da vaga ou link/descrição. Exemplo: lioapply cv 42',
    );

  const cvService = app.get(CvOptimizationService);
  const cleanTarget = target.replace(/^#/, '');
  const isNumeric = /^\d+$/.test(cleanTarget);

  logger.log(
    `📄 Iniciando geração sob demanda de currículo para: "${target}"...`,
  );
  const result = isNumeric
    ? await cvService.optimizeForStoredJobId(Number(cleanTarget))
    : await cvService.optimizeForCustomInput(target);

  const outputDir = path.resolve(process.cwd(), 'result');
  fs.mkdirSync(outputDir, { recursive: true });
  const localFilePath = path.join(outputDir, result.fileName);
  await fs.promises.writeFile(localFilePath, result.pdfBuffer);
  logger.log(
    `✅ Currículo gerado com sucesso: ${localFilePath} | ${result.evaluation.summaryReason}`,
  );
}

async function runApplyCommand(
  app: INestApplicationContext,
  target: string,
  confirm: boolean,
  logger: Logger,
): Promise<void> {
  if (!target)
    throw new Error(
      'Informe o ID da vaga ou URL. Exemplo: lioapply apply 42 (ou --confirm para enviar)',
    );

  const agent = app.get(LioAgentService);
  const cleanId = target.replace(/^#/, '');
  let targetLabel = target;

  if (/^\d+$/.test(cleanId)) {
    const historyRepo = app.get(JobHistoryRepository);
    const stored = await historyRepo.getJobById(Number(cleanId));
    if (!stored) {
      throw new Error(`Vaga [#${cleanId}] não encontrada no histórico.`);
    }
    targetLabel = `${stored.title}${stored.company ? ` (${stored.company})` : ''} — ${stored.url}`;
  }

  const instruction = confirm
    ? `Use o navegador Stagehand para abrir a vaga "${targetLabel}", extrair os requisitos, gerar o currículo ATS otimizado com optimize_cv, preencher e submeter a candidatura (respeitando bloqueios de CAPTCHA/2FA/login).`
    : `Use o navegador Stagehand para abrir a vaga "${targetLabel}", extrair os requisitos, gerar o currículo ATS otimizado com optimize_cv e preparar o preenchimento do formulário. NÃO submeta a candidatura; apresente um resumo para revisão.`;

  const res = await agent.chat('cli-apply', instruction);
  logger.log(`\n${res.reply}`);
}

/**
 * Runs `search`, `cv` or `apply` and returns an exit code instead of ending the process,
 * so the interactive shell can reuse it.
 */
export async function runOneShot(parsed: ParsedCliCommand): Promise<number> {
  const logger = new Logger('Bootstrap');
  let app: INestApplicationContext | undefined;
  try {
    // Without abortOnError: false, Nest kills the process when PostgreSQL is offline.
    app = await NestFactory.createApplicationContext(AppModule, {
      abortOnError: false,
    });
    if (parsed.command === 'cv') {
      await runCvCommand(app, parsed.target, logger);
    } else if (parsed.command === 'apply') {
      await runApplyCommand(app, parsed.target, parsed.confirm, logger);
    } else {
      logger.log('🚀 Executando busca agêntica (Stagehand)...');
      await app.get(TaskService).runAgenticSearch();
    }
    return 0;
  } catch (error) {
    logger.error('❌ Erro fatal no pipeline:', error);
    return 1;
  } finally {
    await app?.close();
  }
}

/** Executes a parsed runtime CLI command (`mcp`, `listen`, `search`, `cv`, `apply`). */
export async function executeCliCommand(
  parsed: ParsedCliCommand,
): Promise<void> {
  const logger = new Logger('Bootstrap');

  if (parsed.command === 'mcp') {
    // Protect stdout strictly for JSON-RPC 2.0 MCP messages and run standalone without PostgreSQL.
    process.env.LIOAPPLY_MCP_MODE = '1';
    console.log = (...args: unknown[]) => console.error(...args);
    const mcpApp = await NestFactory.createApplicationContext(AppModule, {
      logger: createStderrLogger(),
    });
    await mcpApp.get(LioMcpService).startStdio();
    return;
  }

  if (parsed.command === 'start' || parsed.command === 'listen') {
    if (!process.env.LIOAPPLY_DAEMON_MODE) {
      process.env.LIOAPPLY_DAEMON_MODE = '1';
    }
    const httpApp = await NestFactory.create(AppModule);
    httpApp.useGlobalPipes(new HttpValidationPipe());
    httpApp.enableShutdownHooks();
    const port = Number(process.env.PORT || 3000);
    await httpApp.listen(port, '0.0.0.0');
    logger.log(
      `🎧 Daemon do agente LioApply ativo em 0.0.0.0:${port} (webhook WhatsApp, /board e cron agêntico).`,
    );
    await registerEvolutionWebhook(port, logger);
    return;
  }

  process.exit(await runOneShot(parsed));
}
