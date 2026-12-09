import { Injectable, Logger, Optional } from '@nestjs/common';
import { escapeWhatsappMarkdown as esc } from '../../utils/text';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { AutoApplyService } from '../apply/apply.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';
import { parseEvolutionWebhook, parseWhatsappBotCommand } from '../cv/cv-webhook.parser';
import { WhatsappService } from './whatsapp-service.service';

const HELP_TEXT = [
  '🤖 *Comandos disponíveis no LioApply*',
  '• `/cv <ID>` — Gera currículo em PDF para a vaga `[#ID]`',
  '• `/cv <link ou descrição>` — Gera currículo por link ou texto',
  '• `/applied <ID>` — Marca a vaga `[#ID]` como aplicada',
  '• `/skip <ID>` — Marca a vaga `[#ID]` como ignorada',
  '• `/apply <ID ou URL>` — Prepara candidatura em modo dry-run (sem enviar)',
  '• `/apply confirm <planId>` — Confirma e envia candidatura preparada',
  '• `/status` — Resumo das candidaturas acompanhadas',
  '• `/help` — Lista os comandos disponíveis',
].join('\n');

@Injectable()
export class WhatsappCommandService {
  private readonly logger = new Logger(WhatsappCommandService.name);

  constructor(
    private readonly tracking: ApplicationTrackingService,
    @Optional() private readonly whatsapp?: WhatsappService,
    @Optional() private readonly cvService?: CvOptimizationService,
    @Optional() private readonly autoApply?: AutoApplyService,
  ) {}

  async handleWebhook(payload: Record<string, unknown>) {
    const webhook = parseEvolutionWebhook(payload);
    if (webhook.fromMe) return { status: 'ignored', reason: 'fromMe' };

    const cmd = parseWhatsappBotCommand(webhook.text);
    if (!cmd) {
      return this.cvService
        ? this.cvService.handleEvolutionWebhook(payload)
        : { status: 'ignored', reason: 'CvOptimizationService unavailable' };
    }

    const number = webhook.senderNumber || process.env.WHATSAPP_NUMBER;
    const instanceName = webhook.instance || process.env.INSTANCE_NAME || 'job-bot';
    const reply = (text: string) =>
      number && instanceName && this.whatsapp
        ? this.whatsapp.sendMessage({ instanceName, number, text, delay: 400 }).catch(() => undefined)
        : Promise.resolve();

    try {
      if (cmd.type === 'help') {
        await reply(HELP_TEXT);
        return { status: 'completed', command: 'help' };
      }

      if (cmd.type === 'apply_dry_run' || cmd.type === 'apply_confirm' || cmd.type === 'apply_cancel') {
        if (!this.autoApply) throw new Error('AutoApplyService indisponível.');
        if (cmd.type === 'apply_cancel') {
          const cancelled = this.autoApply.cancelPlan(cmd.planId);
          await reply(cancelled ? `🗑️ Plano \`${cmd.planId}\` cancelado.` : `ℹ️ Plano \`${cmd.planId}\` não encontrado.`);
          return { status: 'completed', command: 'apply_cancel', cancelled };
        }
        if (cmd.type === 'apply_dry_run') {
          await reply('⏳ *Preparando AutoApply (dry-run)...*\nOtimizando currículo e inspecionando formulário.');
          const res = await this.autoApply.prepareDryRun({ sentJobId: cmd.jobId, url: cmd.url });
          await reply(res.message);
          return { status: res.status, command: 'apply_dry_run', planId: res.plan.planId };
        }
        await reply(`🚀 *Submetendo candidatura aprovada (${cmd.planId})...*`);
        const res = await this.autoApply.confirmAndSubmit(cmd.planId);
        await reply(res.message);
        return { status: res.status, command: 'apply_confirm', applicationId: res.applicationId };
      }

      if (cmd.type === 'status') {
        const { summary, applications } = await this.tracking.listApplications();
        const b = summary.byStatus;
        const recent = applications
          .filter((a) => a.status !== 'skipped')
          .slice(0, 5)
          .map((a) => `• *${esc(a.title)}* (${esc(a.company || '—')}) — \`${a.status}\``);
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
      const app = await this.tracking.trackApplication({ sentJobId: cmd.jobId, status, source: 'whatsapp' });
      await reply(`${status === 'applied' ? '✅' : '⏭️'} Vaga *[#${cmd.jobId}]* → \`${status}\`: *${esc(app.title)}*`);
      return { status: 'completed', command: cmd.type, applicationId: app.id, jobStatus: app.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`⚠️ Falha em /${cmd.type}: ${message}`);
      await reply(`❌ *Erro em /${cmd.type}:* ${message}`);
      return { status: 'error', command: cmd.type, message };
    }
  }
}
