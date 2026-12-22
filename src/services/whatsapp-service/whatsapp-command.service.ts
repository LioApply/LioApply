import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  extractTextFromBuffer,
  isSupportedImportFile,
  SUPPORTED_IMPORT_EXTENSIONS_LABEL,
} from '../../utils/file-import';
import { escapeWhatsappMarkdown as esc } from '../../utils/text';
import { LioAgentService } from '../agent/lio-agent.service';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';
import {
  parseEvolutionWebhook,
  parseWhatsappBotCommand,
} from '../cv/cv-webhook.parser';
import { WhatsappService } from './whatsapp-service.service';

const HELP_TEXT = [
  '🤖 *Comandos disponíveis no LioApply*',
  '• `/cv <ID>` — Gera currículo em PDF para a vaga `[#ID]`',
  '• `/cv <link ou descrição>` — Gera currículo por link ou texto',
  '• `/applied <ID>` — Marca a vaga `[#ID]` como aplicada',
  '• `/skip <ID>` — Marca a vaga `[#ID]` como ignorada',
  '• `/apply <ID ou URL>` — Delega ao agente Lio (Stagehand) para inspecionar e preparar a candidatura',
  '• `/apply confirm <planId>` — Confirma e envia candidatura preparada pelo agente',
  '• `/status` — Resumo das candidaturas acompanhadas',
  '• `/help` — Lista os comandos disponíveis',
].join('\n');

const BOT_ECHO_TTL_MS = 60_000;

@Injectable()
export class WhatsappCommandService {
  private readonly logger = new Logger(WhatsappCommandService.name);
  private readonly recentBotMessageIds = new Map<string, number>();
  private readonly recentBotTexts = new Map<string, number>();

  constructor(
    private readonly tracking: ApplicationTrackingService,
    @Optional() private readonly whatsapp?: WhatsappService,
    @Optional() private readonly cvService?: CvOptimizationService,
    @Optional() private readonly agent?: LioAgentService,
  ) {}

  private pruneBotEchoCache(now: number): void {
    for (const [id, ts] of this.recentBotMessageIds.entries()) {
      if (now - ts > BOT_ECHO_TTL_MS) this.recentBotMessageIds.delete(id);
    }
    for (const [text, ts] of this.recentBotTexts.entries()) {
      if (now - ts > BOT_ECHO_TTL_MS) this.recentBotTexts.delete(text);
    }
  }

  private rememberBotOutgoingText(text: string): void {
    const normalized = text.trim();
    if (!normalized) return;
    const now = Date.now();
    this.pruneBotEchoCache(now);
    this.recentBotTexts.set(normalized, now);
  }

  private rememberBotMessageId(result: unknown): void {
    const id = (result as { key?: { id?: unknown } } | undefined)?.key?.id;
    if (typeof id === 'string' && id.trim()) {
      const now = Date.now();
      this.pruneBotEchoCache(now);
      this.recentBotMessageIds.set(id.trim(), now);
    }
  }

  private isBotEcho(messageId?: string, text?: string): boolean {
    const now = Date.now();
    this.pruneBotEchoCache(now);
    if (messageId && this.recentBotMessageIds.has(messageId)) {
      return true;
    }
    const normalized = text?.trim();
    if (normalized && this.recentBotTexts.has(normalized)) {
      return true;
    }
    return false;
  }

  async handleWebhook(payload: Record<string, unknown>) {
    const webhook = parseEvolutionWebhook(payload);
    if (
      webhook.event &&
      webhook.event.toLowerCase().replace(/_/g, '.') !== 'messages.upsert'
    ) {
      return { status: 'ignored', reason: 'event' };
    }
    if (webhook.isGroup) return { status: 'ignored', reason: 'group' };
    const configuredInstance = (process.env.INSTANCE_NAME || '').trim();
    if (
      configuredInstance &&
      webhook.instance &&
      webhook.instance !== configuredInstance
    ) {
      this.logger.debug(
        `Ignorando webhook da instância "${webhook.instance}" (configurada: "${configuredInstance}").`,
      );
      return { status: 'ignored', reason: 'instance' };
    }
    if (this.isBotEcho(webhook.messageId, webhook.text)) {
      this.logger.debug(
        `Ignorando eco de mensagem enviada pelo próprio bot (${webhook.messageId || 'sem-id'}).`,
      );
      return { status: 'ignored', reason: 'botEcho' };
    }
    if (webhook.fromMe && !webhook.isSelfChat) {
      return { status: 'ignored', reason: 'fromMe' };
    }

    const number = webhook.senderNumber || process.env.WHATSAPP_NUMBER;
    const instanceName =
      webhook.instance || process.env.INSTANCE_NAME || 'job-bot';
    const preview = webhook.text.trim().slice(0, 80);
    if (preview || webhook.document) {
      this.logger.log(
        `📩 Webhook WhatsApp (${instanceName}) de ${number || 'desconhecido'}${webhook.isSelfChat ? ' [self-chat]' : ''}: ${preview || `[doc: ${webhook.document?.fileName}]`}`,
      );
    }

    const reply = (text: string) => {
      if (!number || !instanceName || !this.whatsapp) {
        return Promise.resolve();
      }
      this.rememberBotOutgoingText(text);
      return this.whatsapp
        .sendMessage({ instanceName, number, text, delay: 400 })
        .then((res) => {
          this.rememberBotMessageId(res);
          return res;
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `⚠️ Falha ao enviar resposta WhatsApp (${instanceName} -> ${number}): ${msg}`,
          );
          return undefined;
        });
    };

    const cmd = parseWhatsappBotCommand(webhook.text);
    if (!cmd) {
      if (webhook.document) {
        if (!this.agent || !this.whatsapp) {
          return {
            status: 'ignored',
            reason: 'LioAgentService or WhatsappService unavailable',
          };
        }
        const doc = webhook.document;
        if (!isSupportedImportFile(doc.fileName)) {
          await reply(
            `⚠️ Formato não suportado para *${esc(doc.fileName)}*.\nEnvie um arquivo nos formatos: ${SUPPORTED_IMPORT_EXTENSIONS_LABEL}.`,
          );
          return { status: 'ignored', reason: 'Unsupported document type' };
        }
        try {
          await reply(
            `📄 Recebi *${esc(doc.fileName)}*. Lendo o conteúdo e enviando para o Lio...`,
          );
          const media = await this.whatsapp.getBase64FromMediaMessage(
            instanceName,
            doc.rawMessage,
          );
          const cleanBase64 = media.base64.replace(/^data:[^;]+;base64,/, '');
          const buffer = Buffer.from(cleanBase64, 'base64');
          const extracted = await extractTextFromBuffer(buffer, doc.fileName);
          const truncationNote = extracted.truncated ? ' (truncado)' : '';
          const userPrompt = [
            doc.caption ? `Mensagem do usuário: ${doc.caption}` : '',
            `O usuário enviou o arquivo "${extracted.fileName}" pelo WhatsApp${truncationNote}.`,
            'Analise o conteúdo abaixo. Se for um currículo, estruture os dados reais no schema BaseCvData e peça confirmação antes de sobrescrever um cv.yaml existente.',
            '',
            '--- CONTEÚDO DO ARQUIVO ---',
            extracted.text,
            '--- FIM DO ARQUIVO ---',
          ]
            .filter(Boolean)
            .join('\n');
          const res = await this.agent.chat(
            `wa:${number || 'default'}`,
            userPrompt,
          );
          await reply(res.reply);
          return {
            status: 'completed',
            command: 'document_import',
            fileName: extracted.fileName,
            steps: res.steps,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `⚠️ Falha ao importar documento "${doc.fileName}": ${message}`,
          );
          await reply(
            `❌ Não consegui processar *${esc(doc.fileName)}*: ${message}`,
          );
          return { status: 'error', command: 'document_import', message };
        }
      }
      if (webhook.text.trim().toLowerCase().startsWith('/cv')) {
        return this.cvService
          ? this.cvService.handleEvolutionWebhook(payload)
          : { status: 'ignored', reason: 'CvOptimizationService unavailable' };
      }
      if (this.agent && webhook.text.trim()) {
        try {
          const res = await this.agent.chat(
            `wa:${number || 'default'}`,
            webhook.text.trim(),
          );
          await reply(res.reply);
          return { status: 'completed', command: 'agent', steps: res.steps };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`⚠️ Falha no agente via WhatsApp: ${message}`);
          await reply(`❌ *Erro no agente:* ${message}`);
          return { status: 'error', command: 'agent', message };
        }
      }
      return { status: 'ignored', reason: 'No matching command' };
    }

    try {
      if (cmd.type === 'help') {
        await reply(HELP_TEXT);
        return { status: 'completed', command: 'help' };
      }

      if (
        cmd.type === 'apply_dry_run' ||
        cmd.type === 'apply_confirm' ||
        cmd.type === 'apply_cancel'
      ) {
        if (!this.agent) {
          throw new Error(
            'LioAgentService indisponível para executar o processo de candidatura.',
          );
        }
        const sessionId = `wa:${number || 'default'}`;
        if (cmd.type === 'apply_cancel') {
          const res = await this.agent.chat(sessionId, 'cancelar');
          await reply(res.reply);
          return {
            status: 'completed',
            command: 'apply_cancel',
            cancelled: true,
          };
        }
        if (cmd.type === 'apply_dry_run') {
          const targetRef = cmd.jobId ? `vaga #${cmd.jobId}` : cmd.url;
          await reply(
            `⏳ *Acionando agente Lio (Stagehand)...*\nInspecionando ${targetRef} e preparando a candidatura em modo seguro.`,
          );
          const res = await this.agent.chat(
            sessionId,
            `Prepare a candidatura para ${targetRef} usando o navegador Stagehand. Navegue até a vaga, extraia os detalhes, gere o CV otimizado se necessário e apresente o resumo antes de enviar (NÃO submeta sem minha confirmação).`,
          );
          await reply(res.reply);
          return {
            status: 'completed',
            command: 'apply_dry_run',
            steps: res.steps,
          };
        }
        await reply(
          '🚀 *Confirmando envio da candidatura com o agente Lio...*',
        );
        const res = await this.agent.chat(sessionId, 'confirmar');
        await reply(res.reply);
        return {
          status: 'completed',
          command: 'apply_confirm',
          steps: res.steps,
        };
      }

      if (cmd.type === 'status') {
        const { summary, applications } =
          await this.tracking.listApplications();
        const b = summary.byStatus;
        const recent = applications
          .filter((a) => a.status !== 'skipped')
          .slice(0, 5)
          .map(
            (a) =>
              `• *${esc(a.title)}* (${esc(a.company || '—')}) — \`${a.status}\``,
          );
        await reply(
          [
            `📊 *Status das Candidaturas (${summary.total})*`,
            `📨 Aplicadas: ${b.applied} | 🔎 Triagem: ${b.screening} | 💻 Teste: ${b.technical_test}`,
            `🗣️ Entrevista: ${b.interview} | 🎉 Propostas: ${b.offer} | ❌ Negativas: ${b.rejected}`,
            ...(recent.length ? ['', '*Últimas atualizadas:*', ...recent] : []),
          ].join('\n'),
        );
        return { status: 'completed', command: 'status', summary };
      }

      const status = cmd.type === 'applied' ? 'applied' : 'skipped';
      const app = await this.tracking.trackApplication({
        sentJobId: cmd.jobId,
        status,
        source: 'whatsapp',
      });
      await reply(
        `${status === 'applied' ? '✅' : '⏭️'} Vaga *[#${cmd.jobId}]* → \`${status}\`: *${esc(app.title)}*`,
      );
      return {
        status: 'completed',
        command: cmd.type,
        applicationId: app.id,
        jobStatus: app.status,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`⚠️ Falha em /${cmd.type}: ${message}`);
      await reply(`❌ *Erro em /${cmd.type}:* ${message}`);
      return { status: 'error', command: cmd.type, message };
    }
  }
}
