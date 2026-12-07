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

const ACTIVE_STATUSES = new Set<ApplicationStatus>(['saved', 'applied', 'screening', 'technical_test', 'interview']);

const RECRUITING_SIGNAL_RE =
  /\b(gupy|greenhouse|lever\.co|ashby|workable|inhire|quickin|solides|recruitee|teamtailor|smartrecruiters|myworkday|breezy|vaga|candidatura|processo seletivo|entrevista|interview|application|recruiting|talent|rh|carreira|careers)\b/i;

const STATUS_RULES: Array<[ApplicationStatus, string, RegExp]> = [
  ['offer', 'Proposta recebida por e-mail', /\b(carta[- ]proposta|proposta de trabalho|parab[eé]ns!?\s+voce foi aprovad|offer letter|pleased to offer you|job offer)\b/i],
  ['rejected', 'Devolutiva negativa recebida por e-mail', /\b(n[aã]o seguiremos|optamos por seguir com outros|seguir com outras pessoas|infelizmente n[aã]o|encerramos o processo|agradecemos seu interesse.{0,50}outros candidatos|unfortunately|not moving forward|decided not to proceed|other candidates)\b/i],
  ['technical_test', 'Convite para teste técnico por e-mail', /\b(teste t[eé]cnico|desafio t[eé]cnico|case t[eé]cnico|coding challenge|take[- ]home|hackerrank|codility|leetcode)\b/i],
  ['interview', 'Convite para entrevista detectado por e-mail', /\b(agendar (?:uma )?entrevista|convite para entrevista|bate[- ]papo com|schedule an? interview|invite you to interview|interview invitation)\b/i],
  ['screening', 'Avanço de etapa / triagem detectado por e-mail', /\b(avan[cç]ou para a pr[oó]xima etapa|pr[oó]xima fase do processo|etapa de triagem|moved to the next stage|next steps in our hiring)\b/i],
  ['applied', 'Confirmação de candidatura recebida por e-mail', /\b(recebemos a? sua candidatura|inscri[cç][aã]o confirmada|candidatura enviada|application received|thank you for applying)\b/i],
];

const stripAccents = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const companyToken = (s: string): string =>
  stripAccents(s).replace(/\b(ltda|s\.?a\.?|inc|corp|llc|tecnologia|tech|group|brasil)\b/g, '').replace(/[^a-z0-9]/g, '');

export function classifyRecruitmentEmail(
  email: ParsedInboxEmail,
  activeApps: JobApplicationDto[],
): EmailUpdateClassification {
  const combined = `${email.from} ${email.subject} ${email.bodyExcerpt}`;
  if (!RECRUITING_SIGNAL_RE.test(combined)) return { isJobUpdate: false };

  const norm = stripAccents(combined);
  const compact = norm.replace(/[^a-z0-9]/g, '');
  const matched = activeApps.find((app) => {
    const tok = companyToken(app.company || '');
    const raw = (app.company || '').trim().toLowerCase();
    return (tok.length >= 3 && compact.includes(tok)) || (raw.length >= 3 && norm.includes(raw));
  });
  if (!matched) return { isJobUpdate: false };

  const text = `${email.subject}\n${email.bodyExcerpt}`;
  for (const [status, label, pattern] of STATUS_RULES) {
    if (!pattern.test(text)) continue;
    if ((status === 'applied' && matched.status !== 'saved') || status === matched.status) return { isJobUpdate: false };
    return { isJobUpdate: true, matchedApplicationId: matched.id, newStatus: status, summary: `${label}: "${email.subject}"` };
  }
  return { isJobUpdate: false };
}

@Injectable()
export class EmailSyncService {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly repo: ApplicationRepository,
    private readonly tracking: ApplicationTrackingService,
    @Optional() private readonly whatsapp?: WhatsappService,
  ) {}

  async syncInbox(fetchFn = fetchRecentEmailsViaImap): Promise<EmailSyncResultDto> {
    const cfg = resolveImapConfigFromEnv();
    if (!cfg) return { enabled: false, scannedEmails: 0, skippedAlreadyProcessed: 0, updatesApplied: [], errors: [] };

    const activeApps = (await this.repo.list()).filter((a) => ACTIVE_STATUSES.has(a.status));
    if (!activeApps.length) return { enabled: true, scannedEmails: 0, skippedAlreadyProcessed: 0, updatesApplied: [], errors: [] };

    const updatesApplied: EmailSyncUpdateItem[] = [];
    const errors: string[] = [];
    let scannedEmails = 0;
    let skippedAlreadyProcessed = 0;

    try {
      const emails = await fetchFn(cfg);
      scannedEmails = emails.length;

      for (const email of emails) {
        if (await this.repo.hasProcessedEmailMessageId(email.messageId)) {
          skippedAlreadyProcessed++;
          continue;
        }
        const cls = classifyRecruitmentEmail(email, activeApps);
        const app = cls.isJobUpdate && cls.newStatus ? activeApps.find((a) => a.id === cls.matchedApplicationId) : undefined;
        if (!app || !cls.newStatus) continue;

        const fromStatus = app.status;
        await this.tracking.updateApplication(app.id, {
          status: cls.newStatus,
          source: 'email',
          summary: cls.summary,
          emailMessageId: email.messageId,
        });
        app.status = cls.newStatus;
        updatesApplied.push({
          applicationId: app.id,
          title: app.title,
          company: app.company,
          fromStatus,
          toStatus: cls.newStatus,
          summary: cls.summary || email.subject,
          emailSubject: email.subject,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      this.logger.warn(`⚠️ Falha ao sincronizar IMAP: ${msg}`);
    }

    const instanceName = process.env.INSTANCE_NAME;
    const number = process.env.WHATSAPP_NUMBER;
    if (updatesApplied.length && this.whatsapp && instanceName && number) {
      const text = [
        `📬 *Atualizações de Processos Seletivos (${updatesApplied.length})*`,
        '',
        ...updatesApplied.map(
          (u) =>
            `• *${escapeWhatsappMarkdown(u.title)}* (${escapeWhatsappMarkdown(u.company || 'Empresa')})\n  Status: \`${u.fromStatus}\` → \`${u.toStatus}\`\n  Assunto: _${escapeWhatsappMarkdown(u.emailSubject)}_`,
        ),
      ].join('\n');
      await this.whatsapp.sendMessage({ instanceName, number, text, delay: 1200 }).catch((err) => {
        this.logger.warn(`Não foi possível notificar atualizações de e-mail no WhatsApp: ${err instanceof Error ? err.message : err}`);
      });
    }

    return { enabled: true, scannedEmails, skippedAlreadyProcessed, updatesApplied, errors };
  }
}
