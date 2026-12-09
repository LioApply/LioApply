import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Page } from 'playwright';
import { ApplyDryRunPlan, ApplyExecutionResult, ApplyTargetInput } from '../../interfaces/apply/apply.interface';
import {
  applyActionsToPage,
  assertSafeExternalUrl,
  inspectApplicationForm,
  submitApplicationPage,
} from '../../packages/apply/browser-primitives';
import { mapCvToFormFields } from '../../packages/apply/form-mapper';
import { JobHistoryRepository } from '../../repositories/job-history.repository';
import { withBrowserPage } from '../../utils/browser';
import { DEFAULT_JOB_TITLE } from '../../utils/defaults';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { CvConfigService } from '../cv/cv-config.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';

const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000;
const defaultRunWithPage = <T>(fn: (page: Page) => Promise<T>): Promise<T> =>
  withBrowserPage(fn, { blockHeavyResources: false, viewport: { width: 1280, height: 800 } });

@Injectable()
export class AutoApplyService {
  private readonly logger = new Logger(AutoApplyService.name);
  private readonly pendingPlans = new Map<string, ApplyDryRunPlan>();
  private planSeq = 1;

  constructor(
    private readonly cvConfigService: CvConfigService,
    @Optional() private readonly cvOptimizationService?: CvOptimizationService,
    @Optional() private readonly historyRepository?: JobHistoryRepository,
    @Optional() private readonly trackingService?: ApplicationTrackingService,
  ) {}

  getPendingPlan(planId: string): ApplyDryRunPlan | undefined {
    const plan = this.pendingPlans.get(planId.trim().toLowerCase());
    if (plan && Date.now() > new Date(plan.expiresAt).getTime()) {
      this.pendingPlans.delete(plan.planId);
      return undefined;
    }
    return plan;
  }

  cancelPlan(planId: string): boolean {
    return this.pendingPlans.delete(planId.trim().toLowerCase());
  }

  async prepareDryRun(
    target: ApplyTargetInput,
    runWithPage: <T>(fn: (page: Page) => Promise<T>) => Promise<T> = defaultRunWithPage,
  ): Promise<ApplyExecutionResult> {
    this.pruneExpiredPlans();
    const resolved = await this.resolveTargetJob(target);
    assertSafeExternalUrl(resolved.url);

    const { cvPdfPath, cvFileName } = await this.prepareTailoredCv(resolved.url, resolved.sentJobId);
    const snapshot = await runWithPage((page) => inspectApplicationForm(page, resolved.url));
    const { proposedActions, missingRequiredFields } = mapCvToFormFields(
      snapshot.fields,
      this.cvConfigService.getBaseCv(),
      { cvFileName, customAnswers: target.customAnswers },
    );

    const now = Date.now();
    const planId = `ap-${this.planSeq++}`;
    const jobTitle = resolved.title || snapshot.title || DEFAULT_JOB_TITLE;
    const tracked = await this.trackingService?.trackApplication({
      sentJobId: resolved.sentJobId,
      title: jobTitle,
      company: resolved.company || '',
      url: resolved.url,
      status: 'saved',
      source: 'auto_apply',
      summary: snapshot.blockingGate
        ? `AutoApply bloqueado (${snapshot.blockingGate.type}): ${snapshot.blockingGate.reason}`
        : `Dry-run preparado (${planId}): ${proposedActions.length} campo(s) mapeado(s).`,
    });

    const plan: ApplyDryRunPlan = {
      planId,
      jobUrl: resolved.url,
      finalUrl: snapshot.finalUrl,
      jobTitle,
      company: resolved.company,
      sentJobId: resolved.sentJobId,
      applicationId: tracked?.id,
      proposedActions,
      missingRequiredFields,
      submitButtonSelector: snapshot.submitButtonSelector,
      submitButtonLabel: snapshot.submitButtonLabel,
      cvPdfPath,
      cvFileName,
      blockingGate: snapshot.blockingGate,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + DEFAULT_PLAN_TTL_MS).toISOString(),
    };

    if (snapshot.blockingGate) {
      return {
        status: 'blocked',
        plan,
        applicationId: tracked?.id,
        message: `⛔ ${snapshot.blockingGate.reason}\n🔗 Acesse manualmente: ${resolved.url}`,
      };
    }

    this.pendingPlans.set(planId, plan);
    return { status: 'dry_run', plan, applicationId: tracked?.id, message: this.formatDryRunSummary(plan) };
  }

  async confirmAndSubmit(
    planId: string,
    customAnswers?: Record<string, string>,
    runWithPage: <T>(fn: (page: Page) => Promise<T>) => Promise<T> = defaultRunWithPage,
  ): Promise<ApplyExecutionResult> {
    const key = planId.trim().toLowerCase();
    const rawPlan = this.pendingPlans.get(key);
    if (!rawPlan) throw new NotFoundException(`Plano de candidatura "${planId}" não encontrado ou já utilizado.`);
    if (Date.now() > new Date(rawPlan.expiresAt).getTime()) {
      this.pendingPlans.delete(key);
      return {
        status: 'expired',
        plan: rawPlan,
        message: `⏰ O plano ${planId} expirou. Rode /apply novamente para gerar um novo dry-run.`,
      };
    }

    const baseCv = this.cvConfigService.getBaseCv();
    const result = await runWithPage(async (page) => {
      const live = await inspectApplicationForm(page, rawPlan.jobUrl);
      if (live.blockingGate) return { blocked: live.blockingGate, screenshot: undefined as Buffer | undefined };

      const remapped = customAnswers
        ? mapCvToFormFields(live.fields, baseCv, { cvFileName: rawPlan.cvFileName, customAnswers })
        : { proposedActions: rawPlan.proposedActions, missingRequiredFields: rawPlan.missingRequiredFields };
      if (remapped.missingRequiredFields.length > 0) {
        throw new BadRequestException(`Campos obrigatórios ainda sem resposta: ${remapped.missingRequiredFields.join(', ')}.`);
      }
      const submitSelector = live.submitButtonSelector || rawPlan.submitButtonSelector;
      if (!submitSelector) throw new BadRequestException('Botão de submissão não encontrado no formulário.');

      await applyActionsToPage(page, remapped.proposedActions, rawPlan.cvPdfPath);
      return {
        blocked: undefined,
        screenshot: await submitApplicationPage(page, submitSelector),
        actionsCount: remapped.proposedActions.length,
      };
    });

    this.pendingPlans.delete(key);
    if (result.blocked) {
      return {
        status: 'blocked',
        plan: { ...rawPlan, blockingGate: result.blocked },
        applicationId: rawPlan.applicationId,
        message: `⛔ ${result.blocked.reason}\n🔗 Finalize manualmente: ${rawPlan.jobUrl}`,
      };
    }

    const summary = `Candidatura submetida via AutoApply (${planId}, ${result.actionsCount} campos preenchidos).`;
    const tracked = this.trackingService
      ? rawPlan.applicationId
        ? await this.trackingService.updateApplication(rawPlan.applicationId, { status: 'applied', source: 'auto_apply', summary })
        : await this.trackingService.trackApplication({
            sentJobId: rawPlan.sentJobId,
            title: rawPlan.jobTitle,
            company: rawPlan.company,
            url: rawPlan.jobUrl,
            status: 'applied',
            source: 'auto_apply',
            summary,
          })
      : undefined;

    return {
      status: 'submitted',
      plan: rawPlan,
      submittedAt: new Date().toISOString(),
      applicationId: tracked?.id ?? rawPlan.applicationId,
      screenshotBuffer: result.screenshot,
      message: `✅ Candidatura enviada com sucesso para *${rawPlan.jobTitle}*${rawPlan.company ? ` (${rawPlan.company})` : ''}!`,
    };
  }

  formatDryRunSummary(plan: ApplyDryRunPlan): string {
    const fieldsPreview = plan.proposedActions
      .map((a) => `  • ${a.label}: ${a.kind === 'file' ? `📎 ${a.value}` : a.value.slice(0, 60)}`)
      .join('\n');
    return [
      `🧪 *Dry-Run de Candidatura [${plan.planId}]*`,
      `🎯 *Vaga:* ${plan.jobTitle}${plan.company ? ` (${plan.company})` : ''}`,
      `🔗 *URL:* ${plan.finalUrl}`,
      plan.proposedActions.length ? `\n*Campos prontos (${plan.proposedActions.length}):*\n${fieldsPreview}` : '\n⚠️ Nenhum campo editável detectado na página.',
      plan.missingRequiredFields.length ? `\n⚠️ *Campos obrigatórios faltantes:* ${plan.missingRequiredFields.join(', ')}` : '',
      plan.submitButtonLabel ? `\n🔘 *Botão detectado:* "${plan.submitButtonLabel}"` : '\n⚠️ *Botão de envio não detectado.*',
      `\n✅ Para confirmar o envio real (válido por 15 min), responda:\n\`/apply confirm ${plan.planId}\`\nPara descartar: \`/apply cancel ${plan.planId}\``,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async prepareTailoredCv(url: string, sentJobId?: number): Promise<{ cvPdfPath?: string; cvFileName?: string }> {
    if (!this.cvOptimizationService) return {};
    try {
      const cvRes = sentJobId
        ? await this.cvOptimizationService.optimizeForStoredJobId(sentJobId, { sendWhatsapp: false })
        : await this.cvOptimizationService.optimizeForCustomInput(url, { sendWhatsapp: false });
      const outDir = path.resolve(os.tmpdir(), 'lioapply-apply-cvs');
      fs.mkdirSync(outDir, { recursive: true });
      const cvPdfPath = path.join(outDir, `${Date.now()}-${cvRes.fileName}`);
      await fs.promises.writeFile(cvPdfPath, cvRes.pdfBuffer);
      return { cvPdfPath, cvFileName: cvRes.fileName };
    } catch (err) {
      this.logger.warn(`⚠️ Falha ao otimizar CV dedicado no dry-run (${err instanceof Error ? err.message : err}).`);
      return {};
    }
  }

  private async resolveTargetJob(target: ApplyTargetInput) {
    if (target.sentJobId) {
      const stored = await this.historyRepository?.getJobById(target.sentJobId);
      if (!stored?.url) throw new NotFoundException(`Vaga [#${target.sentJobId}] não encontrada no histórico sent_jobs.`);
      return { url: stored.url, title: stored.title, company: stored.company, sentJobId: stored.id };
    }
    const url = target.url?.trim();
    if (!url) throw new BadRequestException('Informe o ID da vaga ou uma URL válida para o AutoApply.');
    return { url };
  }

  private pruneExpiredPlans(): void {
    const now = Date.now();
    for (const [id, p] of this.pendingPlans.entries()) {
      if (now > new Date(p.expiresAt).getTime()) this.pendingPlans.delete(id);
    }
  }
}
