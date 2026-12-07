import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  ApplicationStatus,
  EmailSyncResultDto,
  EmailSyncUpdateItem,
  EmailUpdateClassification,
  JobApplicationDto,
  ParsedInboxEmail,
} from '../../interfaces/applications/application.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { fetchRecentEmailsViaImap, resolveImapConfigFromEnv } from '../../utils/imap';
import { escapeWhatsappMarkdown } from '../../utils/text';
import { WhatsappService } from '../whatsapp-service/whatsapp-service.service';
import { ApplicationTrackingService } from './application-tracking.service';

const ACTIVE_FUNNEL_STATUSES = new Set<ApplicationStatus>([
  'saved',
  'applied',
  'screening',
  'technical_test',
  'interview',
]);

const RECRUITING_SIGNAL_RE =
  /\b(gupy|greenhouse|lever\.co|ashby|workable|inhire|quickin|solides|recruitee|teamtailor|smartrecruiters|myworkday|breezy|vaga|candidatura|processo seletivo|entrevista|interview|application|recruiting|talent|rh|carreira|careers)\b/i;

const STATUS_RULES: Array<{ status: ApplicationStatus; label: string; pattern: RegExp }> = [
  {
    status: 'offer',
    label: 'Proposta recebida por e-mail',
    pattern:
      /\b(carta[- ]proposta|proposta de trabalho|parab[eé]ns!?\s+voce foi aprovad|offer letter|pleased to offer you|job offer)\b/i,
  },
  {
    status: 'rejected',
    label: 'Devolutiva negativa recebida por e-mail',
    pattern:
      /\b(n[aã]o seguiremos|optamos por seguir com outros|seguir com outras pessoas|infelizmente n[aã]o|encerramos o processo|agradecemos seu interesse.{0,50}outros candidatos|unfortunately|not moving forward|decided not to proceed|other candidates)\b/i,
  },
  {
    status: 'technical_test',
    label: 'Convite para teste/desafio técnico por e-mail',
    pattern:
      /\b(teste t[eé]cnico|desafio t[eé]cnico|case t[eé]cnico|coding challenge|take[- ]home|hackerrank|codility|leetcode)\b/i,
  },
  {
    status: 'interview',
    label: 'Convite para entrevista detectado por e-mail',
    pattern:
      /\b(agendar (?:uma )?entrevista|convite para entrevista|bate[- ]papo com|schedule an? interview|invite you to interview|interview invitation)\b/i,
  },
  {
    status: 'screening',
    label: 'Avanço de etapa / triagem detectado por e-mail',
    pattern:
      /\b(avan[cç]ou para a pr[oó]xima etapa|pr[oó]xima fase do processo|etapa de triagem|moved to the next stage|next steps in our hiring)\b/i,
  },
  {
    status: 'applied',
    label: 'Confirmação de candidatura recebida por e-mail',
    pattern:
      /\b(recebemos a? sua candidatura|inscri[cç][aã]o confirmada|candidatura enviada|application received|thank you for applying)\b/i,
  },
];

function normalizeCompanyToken(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(ltda|s\.?a\.?|inc|corp|llc|tecnologia|tech|group|brasil)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function classifyRecruitmentEmail(
  email: ParsedInboxEmail,
  activeApplications: JobApplicationDto[],
): EmailUpdateClassification {
  const combined = `${email.from} ${email.subject} ${email.bodyExcerpt}`;
  if (!RECRUITING_SIGNAL_RE.test(combined)) {
    return { isJobUpdate: false };
  }

  const haystackNorm = combined
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const haystackCompact = haystackNorm.replace(/[^a-z0-9]/g, '');

  const matchedApp = activeApplications.find((app) => {
    const token = normalizeCompanyToken(app.company || '');
    if (token.length >= 3 && haystackCompact.includes(token)) {
      return true;
    }
    const rawCompany = (app.company || '').trim().toLowerCase();
    return rawCompany.length >= 3 && haystackNorm.includes(rawCompany);
  });

  if (!matchedApp) {
    return { isJobUpdate: false };
  }

  const decisionText = `${email.subject}\n${email.bodyExcerpt}`;
  for (const rule of STATUS_RULES) {
    if (rule.pattern.test(decisionText)) {
      // Only promote to 'applied' if the card was still in 'saved'
      if (rule.status === 'applied' && matchedApp.status !== 'saved') {
        return { isJobUpdate: false };
      }
      if (rule.status === matchedApp.status) {
        return { isJobUpdate: false };
      }
      return {
        isJobUpdate: true,
        matchedApplicationId: matchedApp.id,
        newStatus: rule.status,
        summary: `${rule.label}: "${email.subject}"`,
      };
    }
  }

  return { isJobUpdate: false };
}

@Injectable()
export class EmailSyncService {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly applicationRepo: ApplicationRepository,
    private readonly trackingService: ApplicationTrackingService,
    @Optional() private readonly whatsappService?: WhatsappService,
  ) {}

  async syncInbox(
    fetchEmailsFn: typeof fetchRecentEmailsViaImap = fetchRecentEmailsViaImap,
  ): Promise<EmailSyncResultDto> {
    const imapConfig = resolveImapConfigFromEnv();
    if (!imapConfig) {
      return {
        enabled: false,
        scannedEmails: 0,
        skippedAlreadyProcessed: 0,
        updatesApplied: [],
        errors: [],
      };
    }

    const allApps = await this.applicationRepo.list();
    const activeApps = allApps.filter((a) => ACTIVE_FUNNEL_STATUSES.has(a.status));
    if (activeApps.length === 0) {
      return {
        enabled: true,
        scannedEmails: 0,
        skippedAlreadyProcessed: 0,
        updatesApplied: [],
        errors: [],
      };
    }

    const updatesApplied: EmailSyncUpdateItem[] = [];
    const errors: string[] = [];
    let scannedEmails = 0;
    let skippedAlreadyProcessed = 0;

    try {
      const emails = await fetchEmailsFn(imapConfig);
      scannedEmails = emails.length;

      for (const email of emails) {
        if (await this.applicationRepo.hasProcessedEmailMessageId(email.messageId)) {
          skippedAlreadyProcessed++;
          continue;
        }

        const classification = classifyRecruitmentEmail(email, activeApps);
        if (!classification.isJobUpdate || !classification.matchedApplicationId || !classification.newStatus) {
          continue;
        }

        const currentApp = activeApps.find((a) => a.id === classification.matchedApplicationId);
        if (!currentApp) continue;

        const fromStatus = currentApp.status;
        await this.trackingService.updateApplication(currentApp.id, {
          status: classification.newStatus,
          source: 'email',
          summary: classification.summary,
          emailMessageId: email.messageId,
        });
        currentApp.status = classification.newStatus;

        updatesApplied.push({
          applicationId: currentApp.id,
          title: currentApp.title,
          company: currentApp.company,
          fromStatus,
          toStatus: classification.newStatus,
          summary: classification.summary || email.subject,
          emailSubject: email.subject,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      this.logger.warn(`⚠️ Falha ao sincronizar caixa de entrada IMAP: ${msg}`);
    }

    if (updatesApplied.length > 0) {
      await this.notifyUpdatesOnWhatsapp(updatesApplied);
    }

    return {
      enabled: true,
      scannedEmails,
      skippedAlreadyProcessed,
      updatesApplied,
      errors,
    };
  }

  private async notifyUpdatesOnWhatsapp(updates: EmailSyncUpdateItem[]): Promise<void> {
    const instanceName = process.env.INSTANCE_NAME;
    const number = process.env.WHATSAPP_NUMBER;
    if (!this.whatsappService || !instanceName || !number) return;

    const lines = [
      `📬 *Atualizações de Processos Seletivos (${updates.length})*`,
      '',
      ...updates.map(
        (u) =>
          `• *${escapeWhatsappMarkdown(u.title)}* (${escapeWhatsappMarkdown(u.company || 'Empresa')})\n  Status: \`${u.fromStatus}\` → \`${u.toStatus}\`\n  Assunto: _${escapeWhatsappMarkdown(u.emailSubject)}_`,
      ),
    ];

    try {
      await this.whatsappService.sendMessage({
        instanceName,
        number,
        text: lines.join('\n'),
        delay: 1200,
      });
    } catch (err) {
      this.logger.warn(
        `Não foi possível enviar resumo de e-mails no WhatsApp: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}
