import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ApplicationStatus,
  EmailSyncResultDto,
  EmailSyncUpdateItem,
  EmailUpdateClassification,
  isValidApplicationStatus,
  JobApplicationDto,
  ParsedInboxEmail,
} from '../../interfaces/applications/application.interface';
import { ClassifierProvider } from '../../interfaces/classifier/classifier.interface';
import { StoredJobRecord } from '../../interfaces/job-history/job-history.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import { DEFAULT_JOB_TITLE } from '../../utils/defaults';
import {
  fetchRecentEmailsViaImap,
  resolveImapConfigFromEnv,
} from '../../utils/imap';
import { extractJsonObject } from '../../utils/jev';
import { escapeWhatsappMarkdown, stripAccents } from '../../utils/text';
import { CLASSIFIER_PROVIDERS } from '../classifier/providers';
import { WhatsappService } from '../whatsapp-service/whatsapp-service.service';
import { ApplicationTrackingService } from './application-tracking.service';

const ACTIVE_STATUSES = new Set<ApplicationStatus>([
  'saved',
  'applied',
  'screening',
  'technical_test',
  'interview',
]);
const CHAT_PRIORITY = ['groq', 'gemini', 'openrouter', 'nvidia', 'ollama'];

const RECRUITING_SIGNAL_RE =
  /\b(gupy|greenhouse|lever\.co|ashby|workable|inhire|quickin|solides|recruitee|teamtailor|smartrecruiters|myworkday|breezy|linkedin|glassdoor|indeed|vaga|candidatura|processo seletivo|entrevista|interview|application|applying|applied|recruiting|recruiter|talent|rh|carreira|careers|hiring)\b/i;

const STATUS_RULES: Array<[ApplicationStatus, string, RegExp]> = [
  [
    'offer',
    'Proposta recebida por e-mail',
    /\b(carta[- ]proposta|proposta de trabalho|parab[eé]ns!?\s+voc[eê] foi aprovad|offer letter|pleased to offer you|job offer)\b/i,
  ],
  [
    'rejected',
    'Devolutiva negativa recebida por e-mail',
    /\b(n[aã]o seguiremos|optamos por seguir com outros|seguir com outras pessoas|infelizmente n[aã]o|encerramos o processo|agradecemos seu interesse.{0,50}outros candidatos|unfortunately|not moving forward|decided not to proceed|other candidates)\b/i,
  ],
  [
    'technical_test',
    'Convite para teste técnico por e-mail',
    /\b(teste t[eé]cnico|desafio t[eé]cnico|case t[eé]cnico|coding challenge|take[- ]home|hackerrank|codility|leetcode)\b/i,
  ],
  [
    'interview',
    'Convite para entrevista detectado por e-mail',
    /\b(agendar (?:uma )?entrevista|convite para entrevista|bate[- ]papo com|schedule an? interview|invite you to interview|interview invitation)\b/i,
  ],
  [
    'screening',
    'Avanço de etapa / triagem detectado por e-mail',
    /\b(avan[cç]ou para a pr[oó]xima etapa|pr[oó]xima fase do processo|etapa de triagem|moved to the next stage|next steps in our hiring)\b/i,
  ],
  [
    'applied',
    'Candidatura confirmada por e-mail',
    /\b(recebemos a? sua candidatura|inscri[cç][aã]o confirmada|candidatura enviada|application (?:was )?(?:received|sent)|thank you for applying|thanks for applying)\b/i,
  ],
];

const EMAIL_LLM_SYSTEM_PROMPT = [
  'You are an AI job-application inbox analyzer. Given `tracked_applications`, `recent_scraped_jobs`, and `emails`, decide for each email:',
  '- "update": email updates an existing item in `tracked_applications` (set `applicationId`, `status`, `summary`). Do NOT downgrade status or emit "update" if status is unchanged.',
  '- "create": email confirms a real job application or recruiting stage by the user for a company NOT yet in `tracked_applications` (set `title`, `company`, `status`, `summary`, and `sentJobId` if it matches `recent_scraped_jobs`). Never create for job alerts/digests/newsletters where the user has NOT applied.',
  '- "ignore": newsletters, job alerts, promotions, unrelated mail, or no status change.',
  'Valid `status`: "applied" | "screening" | "technical_test" | "interview" | "offer" | "rejected".',
  'Respond ONLY with JSON: {"decisions":[{"uid":number,"action":"create"|"update"|"ignore","applicationId"?:number,"sentJobId"?:number,"title"?:string,"company"?:string,"status"?:string,"summary"?:string}]}',
].join('\n');

const companyToken = (s: string): string =>
  stripAccents(s)
    .replace(
      /\b(ltda|s\.?a\.?|inc|corp|llc|tecnologia|tech|group|brasil)\b/g,
      '',
    )
    .replace(/[^a-z0-9]/g, '');

function matchesCompany(
  haystackNorm: string,
  haystackCompact: string,
  company?: string,
): boolean {
  const tok = companyToken(company || '');
  const raw = stripAccents((company || '').trim());
  return (
    (tok.length >= 3 && haystackCompact.includes(tok)) ||
    (raw.length >= 3 && haystackNorm.includes(raw))
  );
}

function inferTitleAndCompanyFromEmail(
  email: ParsedInboxEmail,
): { title: string; company: string } | null {
  const text = `${email.subject} | ${email.bodyExcerpt}`;
  const m1 = text.match(
    /(?:candidatura|inscri[cç][aã]o|application|applied)\s+(?:para|to|for)\s+(?:a vaga (?:de )?)?["“]?([^"|–—\n]{3,60})["”]?\s+(?:na|no|em|at|@|-)\s+([A-ZÀ-Ú0-9][\wÀ-ÿ0-9 .&-]{1,40})/i,
  );
  if (m1?.[1] && m1?.[2]) return { title: m1[1].trim(), company: m1[2].trim() };
  const m2 = text.match(
    /(?:thank(?:s| you) for applying to|recebemos sua candidatura na)\s+([A-ZÀ-Ú0-9][\wÀ-ÿ0-9 .&-]{1,40})(?:\s*[-–—|:]\s*([^|\n]{3,60}))?/i,
  );
  if (m2?.[1])
    return { company: m2[1].trim(), title: m2[2]?.trim() || DEFAULT_JOB_TITLE };

  const sender = email.from
    .match(/^"?([^"<@]{2,40})"?\s*</)?.[1]
    ?.replace(/\b(recruiting|talent|careers|rh|jobs|no-?reply|team)\b/gi, '')
    .trim();
  return sender ? { company: sender, title: DEFAULT_JOB_TITLE } : null;
}

export function isCandidateRecruitingEmail(
  email: ParsedInboxEmail,
  trackedApps: JobApplicationDto[],
): boolean {
  const combined = `${email.from} ${email.subject} ${email.bodyExcerpt}`;
  if (RECRUITING_SIGNAL_RE.test(combined)) return true;
  const norm = stripAccents(combined);
  const compact = norm.replace(/[^a-z0-9]/g, '');
  return trackedApps.some((a) => matchesCompany(norm, compact, a.company));
}

export function classifyRecruitmentEmail(
  email: ParsedInboxEmail,
  trackedApps: JobApplicationDto[],
  recentSentJobs: StoredJobRecord[] = [],
): EmailUpdateClassification {
  if (!isCandidateRecruitingEmail(email, trackedApps))
    return { action: 'ignore' };

  const norm = stripAccents(
    `${email.from} ${email.subject} ${email.bodyExcerpt}`,
  );
  const compact = norm.replace(/[^a-z0-9]/g, '');
  const matchedRule = STATUS_RULES.find(([, , pattern]) =>
    pattern.test(`${email.subject}\n${email.bodyExcerpt}`),
  );
  if (!matchedRule) return { action: 'ignore' };
  const [newStatus, label] = matchedRule;
  const summary = `${label}: "${email.subject}"`;

  const matchedApp = trackedApps.find((a) =>
    matchesCompany(norm, compact, a.company),
  );
  if (matchedApp) {
    if (
      !ACTIVE_STATUSES.has(matchedApp.status) ||
      newStatus === matchedApp.status ||
      (newStatus === 'applied' && matchedApp.status !== 'saved')
    ) {
      return { action: 'ignore' };
    }
    return {
      action: 'update',
      matchedApplicationId: matchedApp.id,
      newStatus,
      summary,
    };
  }

  const matchedSent = recentSentJobs.find((j) =>
    matchesCompany(norm, compact, j.company),
  );
  const inferred = matchedSent
    ? {
        title: matchedSent.title || DEFAULT_JOB_TITLE,
        company: matchedSent.company || '',
      }
    : inferTitleAndCompanyFromEmail(email);

  return inferred?.company
    ? {
        action: 'create',
        sentJobId: matchedSent?.id,
        title: inferred.title,
        company: inferred.company,
        newStatus,
        summary,
      }
    : { action: 'ignore' };
}

@Injectable()
export class EmailSyncService {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly repo: ApplicationRepository,
    private readonly tracking: ApplicationTrackingService,
    @Optional() private readonly whatsapp?: WhatsappService,
    @Optional() private readonly historyRepo?: JobHistoryRepository,
    @Optional()
    @Inject(CLASSIFIER_PROVIDERS)
    private readonly llmProviders?: ClassifierProvider[],
  ) {}

  async syncInbox(
    fetchFn = fetchRecentEmailsViaImap,
  ): Promise<EmailSyncResultDto> {
    const cfg = resolveImapConfigFromEnv();
    if (!cfg)
      return {
        enabled: false,
        scannedEmails: 0,
        skippedAlreadyProcessed: 0,
        updatesApplied: [],
        errors: [],
      };

    const [allApps, lastUid, recentSent] = await Promise.all([
      this.repo.list(),
      this.repo.getEmailCursor(cfg.email),
      this.historyRepo?.getRecentJobs?.(80).catch(() => []) ??
        Promise.resolve([]),
    ]);

    const updatesApplied: EmailSyncUpdateItem[] = [];
    const errors: string[] = [];
    let scannedEmails = 0;
    let skippedAlreadyProcessed = 0;

    try {
      const emails = await fetchFn(cfg, 35, lastUid);
      scannedEmails = emails.length;
      const maxUid = emails.reduce((m, e) => Math.max(m, e.uid || 0), lastUid);

      const unseen: ParsedInboxEmail[] = [];
      for (const email of emails) {
        if (await this.repo.hasProcessedEmailMessageId(email.messageId))
          skippedAlreadyProcessed++;
        else if (isCandidateRecruitingEmail(email, allApps)) unseen.push(email);
      }

      const decisions = unseen.length
        ? (await this.classifyBatchWithLlm(unseen, allApps, recentSent)) ||
          new Map(
            unseen.map((e) => [
              e.uid,
              classifyRecruitmentEmail(e, allApps, recentSent),
            ]),
          )
        : new Map<number, EmailUpdateClassification>();

      for (const email of unseen) {
        const cls = decisions.get(email.uid);
        if (!cls || cls.action === 'ignore' || !cls.newStatus) continue;
        const summary = cls.summary || email.subject;

        if (cls.action === 'update' && cls.matchedApplicationId) {
          const app = allApps.find((a) => a.id === cls.matchedApplicationId);
          if (!app || app.status === cls.newStatus) continue;
          const fromStatus = app.status;
          await this.tracking.updateApplication(app.id, {
            status: cls.newStatus,
            source: 'email',
            summary,
            emailMessageId: email.messageId,
          });
          app.status = cls.newStatus;
          updatesApplied.push({
            action: 'updated',
            applicationId: app.id,
            title: app.title,
            company: app.company,
            fromStatus,
            toStatus: cls.newStatus,
            summary,
            emailSubject: email.subject,
          });
        } else if (cls.action === 'create' && (cls.title || cls.sentJobId)) {
          const created = await this.tracking.trackApplication({
            sentJobId: cls.sentJobId,
            title: cls.title || DEFAULT_JOB_TITLE,
            company: cls.company || '',
            status: cls.newStatus,
            source: 'email',
            summary:
              cls.summary ||
              `Detectada automaticamente via e-mail: "${email.subject}"`,
            emailMessageId: email.messageId,
          });
          allApps.push(created);
          updatesApplied.push({
            action: 'created',
            applicationId: created.id,
            title: created.title,
            company: created.company,
            fromStatus: null,
            toStatus: created.status,
            summary,
            emailSubject: email.subject,
          });
        }
      }

      if (maxUid > lastUid) await this.repo.setEmailCursor(cfg.email, maxUid);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      this.logger.warn(`⚠️ Falha ao sincronizar IMAP: ${msg}`);
    }

    await this.notifyWhatsapp(updatesApplied);
    return {
      enabled: true,
      scannedEmails,
      skippedAlreadyProcessed,
      updatesApplied,
      errors,
    };
  }

  private async classifyBatchWithLlm(
    emails: ParsedInboxEmail[],
    apps: JobApplicationDto[],
    recentSent: StoredJobRecord[],
  ): Promise<Map<number, EmailUpdateClassification> | null> {
    const providers = (this.llmProviders || [])
      .filter(
        (p) =>
          p.supportsChat !== false &&
          !p.explicitOnly &&
          p.isConfigured() &&
          p.resolveChatConfig &&
          p.chatCompletion,
      )
      .sort(
        (a, b) =>
          (CHAT_PRIORITY.indexOf(a.id) + 1 || 99) -
          (CHAT_PRIORITY.indexOf(b.id) + 1 || 99),
      );
    if (!providers.length) return null;

    const userPayload = JSON.stringify({
      tracked_applications: apps.map((a) => ({
        id: a.id,
        title: a.title,
        company: a.company,
        status: a.status,
      })),
      recent_scraped_jobs: recentSent
        .slice(0, 50)
        .map((j) => ({ id: j.id, title: j.title, company: j.company })),
      emails: emails.map((e) => ({
        uid: e.uid,
        from: e.from,
        subject: e.subject,
        body: e.bodyExcerpt.slice(0, 700),
      })),
    });

    for (const prov of providers) {
      try {
        const raw = await prov.chatCompletion!(
          [
            { role: 'system', content: EMAIL_LLM_SYSTEM_PROMPT },
            { role: 'user', content: userPayload },
          ],
          prov.resolveChatConfig!({}),
        );
        const parsed = extractJsonObject<{
          decisions?: Array<Record<string, unknown>>;
        }>(raw, 'JSON inválido no EmailSync LLM');
        if (!Array.isArray(parsed.decisions)) continue;

        const out = new Map<number, EmailUpdateClassification>();
        for (const d of parsed.decisions) {
          const uid = Number(d.uid);
          if (!uid) continue;
          out.set(uid, {
            action:
              d.action === 'create' || d.action === 'update'
                ? d.action
                : 'ignore',
            matchedApplicationId: d.applicationId
              ? Number(d.applicationId)
              : undefined,
            sentJobId: d.sentJobId ? Number(d.sentJobId) : undefined,
            title: d.title ? String(d.title).trim() : undefined,
            company: d.company ? String(d.company).trim() : undefined,
            newStatus: isValidApplicationStatus(d.status)
              ? d.status
              : undefined,
            summary: d.summary ? String(d.summary).trim() : undefined,
          });
        }
        return out;
      } catch (err) {
        this.logger.warn(
          `⚠️ Fallback no EmailSync LLM (${prov.id}): ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return null;
  }

  private async notifyWhatsapp(updates: EmailSyncUpdateItem[]): Promise<void> {
    const instanceName = process.env.INSTANCE_NAME;
    const number = process.env.WHATSAPP_NUMBER;
    if (!updates.length || !this.whatsapp || !instanceName || !number) return;

    const text = [
      `📬 *Atualizações de Processos Seletivos (${updates.length})*`,
      '',
      ...updates.map((u) => {
        const transition = u.fromStatus
          ? `\`${u.fromStatus}\` → \`${u.toStatus}\``
          : `✨ auto-registrada como \`${u.toStatus}\``;
        return `• *${escapeWhatsappMarkdown(u.title)}* (${escapeWhatsappMarkdown(u.company || 'Empresa')})\n  Status: ${transition}\n  Assunto: _${escapeWhatsappMarkdown(u.emailSubject)}_`;
      }),
    ].join('\n');

    await this.whatsapp
      .sendMessage({ instanceName, number, text, delay: 1200 })
      .catch((err) => {
        this.logger.warn(
          `Não foi possível notificar atualizações de e-mail no WhatsApp: ${err instanceof Error ? err.message : err}`,
        );
      });
  }
}
