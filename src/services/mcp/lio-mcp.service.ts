import { Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { readPackageVersion } from '../../cli/router';
import { JobConfigService } from '../../config/job-config.service';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  CreateApplicationDto,
  UpdateApplicationDto,
} from '../../interfaces/applications/application.interface';
import { UserProfileCriteria } from '../../interfaces/classifier/system-one.interface';
import {
  McpCandidateJobInput,
  McpClassifyJobsInput,
  McpClassifyJobsOutput,
  McpCompileCvInput,
  McpDeduplicateJobsInput,
  McpDeduplicateJobsOutput,
  McpOptimizeCvInput,
  McpOptimizeCvOutput,
  McpToolDefinition,
} from '../../interfaces/mcp/mcp.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { JobDeduplicationService } from '../../utils/deduplication';
import { buildUserCriteriaState, JOB_FIT_QUESTIONS } from '../../utils/jev';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { StagehandBrowserService } from '../browser/stagehand-browser.service';
import { ClassifierService } from '../classifier/classifier.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';

const JOB_LIST_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Job title.' },
    company: { type: 'string', description: 'Company name (optional).' },
    url: { type: 'string', description: 'Canonical or raw posting URL.' },
    location: { type: 'string', description: 'Location or remote mode.' },
    description: {
      type: 'string',
      description: 'Job description or preview text.',
    },
    text: { type: 'string', description: 'Alias for description.' },
  },
  required: ['title'],
};

const PROFILE_OVERRIDE_SCHEMA = {
  type: 'object',
  description:
    'Optional profile override. Defaults to ~/.lioapply/config.yaml profile.',
  properties: {
    targetRoles: { type: 'array', items: { type: 'string' } },
    targetTechnologies: { type: 'array', items: { type: 'string' } },
    acceptableLevels: { type: 'array', items: { type: 'string' } },
    excludedLevels: { type: 'array', items: { type: 'string' } },
    locations: { type: 'array', items: { type: 'string' } },
  },
};

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  // 1. Stagehand Browser Tools (for agents without their own computer/browser)
  {
    name: 'lioapply_browser_safe_login',
    description:
      'Opens a visible local Chromium browser with persistent profile (~/.lioapply/browser-profile) for manual safe login. Credentials never leave the user machine.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Login page URL (defaults to https://www.linkedin.com/login).',
        },
      },
    },
  },
  {
    name: 'lioapply_browser_navigate',
    description:
      'Navigates to a URL using Stagehand with anti-SSRF protection and CAPTCHA/2FA/login detection (creates a human handoff if blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target URL to open.' },
        sessionId: {
          type: 'string',
          description: 'Optional existing Stagehand session ID.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'lioapply_browser_resume_handoff',
    description:
      'Resumes a Stagehand session after the user completes manual login, CAPTCHA, or 2FA in a human handoff.',
    inputSchema: {
      type: 'object',
      properties: {
        handoffId: {
          type: 'string',
          description: 'Handoff ID returned by lioapply_browser_navigate.',
        },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
      required: ['handoffId'],
    },
  },
  {
    name: 'lioapply_browser_extract',
    description:
      'Extracts clean text and links via zero-token DOM snapshot by default (mode="fast") or structured data via Stagehand LLM (mode="llm").',
    inputSchema: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'What structured data to extract.',
        },
        selector: {
          type: 'string',
          description:
            'Optional CSS selector to scope extraction to a specific container (e.g., "main", ".jobs-search-results-list", "#job-details") to save tokens.',
        },
        mode: {
          type: 'string',
          enum: ['fast', 'llm'],
          description:
            'Extraction mode: "fast" (default, zero-token clean DOM snapshot) or "llm" (Stagehand LLM extraction).',
        },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
      required: ['instruction'],
    },
  },
  {
    name: 'lioapply_browser_observe',
    description:
      'Lists interactive elements and available actions on the current page via Stagehand.',
    inputSchema: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'Optional observation focus instruction.',
        },
        selector: {
          type: 'string',
          description:
            'Optional CSS selector to scope observation to a specific container.',
        },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
    },
  },
  {
    name: 'lioapply_browser_act',
    description:
      'Performs a natural-language browser action (click, fill, submit) using Stagehand.',
    inputSchema: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'Action instruction in natural language.',
        },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
      required: ['instruction'],
    },
  },
  {
    name: 'lioapply_browser_upload',
    description:
      'Uploads a local file (e.g. tailored CV PDF) to a file input on the current page.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local file.' },
        selector: {
          type: 'string',
          description:
            'Optional CSS selector (defaults to input[type="file"]).',
        },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'lioapply_browser_screenshot',
    description:
      'Captures a screenshot of the current page into ~/.lioapply/results/ for review or evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Optional output filename.' },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
    },
  },
  {
    name: 'lioapply_browser_close',
    description: 'Closes the Stagehand browser session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
    },
  },

  // 2. Deduplication & Semantic Classification (token-saving filter for any agent)
  {
    name: 'lioapply_deduplicate_jobs',
    description:
      'Normalizes and deduplicates a batch of candidate jobs by title, company, and canonical URL (both intra-batch and optionally against tracked applications).',
    inputSchema: {
      type: 'object',
      properties: {
        jobs: {
          type: 'array',
          description: 'Candidate jobs to deduplicate.',
          items: JOB_LIST_ITEM_SCHEMA,
        },
        againstTracked: {
          type: 'boolean',
          description:
            'Also exclude jobs already tracked in applications store (default: true).',
        },
      },
      required: ['jobs'],
    },
  },
  {
    name: 'lioapply_classify_jobs',
    description:
      'Deduplicates (optional, default true) and scores candidate jobs against the user profile using Jev / Groq / Gemini / OpenRouter / NVIDIA NIM / Ollama to save main-agent tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        jobs: {
          type: 'array',
          description: 'Candidate jobs to evaluate.',
          items: JOB_LIST_ITEM_SCHEMA,
        },
        deduplicate: {
          type: 'boolean',
          description:
            'Run deduplication before classification (default: true).',
        },
        againstTracked: {
          type: 'boolean',
          description:
            'Exclude already tracked jobs during deduplication (default: true).',
        },
        profile: PROFILE_OVERRIDE_SCHEMA,
        batchSize: {
          type: 'number',
          description: 'Optional classifier batch size (default: 10).',
        },
      },
      required: ['jobs'],
    },
  },
  {
    name: 'lioapply_get_classification_rubric',
    description:
      'Returns the System-One Noul rubric and active user criteria state for host-side evaluation.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: PROFILE_OVERRIDE_SCHEMA,
      },
    },
  },

  // 3. ATS CV Optimization & Zero-LLM Compilation
  {
    name: 'lioapply_compile_cv',
    description:
      'Compiles a tailored ATS PDF resume directly via Typst (~10ms, zero external LLM calls) from a JSON patch generated by the host agent. Preferred over lioapply_optimize_cv when the host agent can tailor the resume itself using lioapply_cv_read. Tip: rewrite experience/project bullets using the Google XYZ method ("Accomplished [X] as measured by [Y] by doing [Z]"), preserving real metrics and never inventing numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Target job title.' },
        company: {
          type: 'string',
          description: 'Target company name (optional).',
        },
        language: {
          type: 'string',
          description: 'Output language code: pt, en, or es (optional).',
        },
        patch: {
          type: 'object',
          description:
            'Tailored CV patch (headline, summary, experience, projects, education, languages, certifications, technologies, techLabels, sectionTitles). Omitted sections are preserved from the base CV.',
        },
        outputPath: {
          type: 'string',
          description: 'Optional output path relative to ~/.lioapply/results/.',
        },
      },
      required: ['title', 'patch'],
    },
  },
  {
    name: 'lioapply_optimize_cv',
    description:
      'Generates a tailored ATS-friendly PDF resume using an internal LLM + Typst compilation. Tip: host agents with their own fast LLM can call lioapply_cv_read + lioapply_compile_cv for instant zero-LLM PDF compilation.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Target job title.' },
        company: {
          type: 'string',
          description: 'Target company name (optional).',
        },
        description: {
          type: 'string',
          description: 'Full job description or requirements.',
        },
        outputPath: {
          type: 'string',
          description:
            'Optional output path relative to ~/.lioapply/results/ (or current working directory).',
        },
        audit: {
          type: 'boolean',
          description:
            'Run a second LLM audit call after tailoring (default: false for faster MCP execution).',
        },
      },
      required: ['title', 'description'],
    },
  },

  // 4. Shared State & Funnel (~/.lioapply/)
  {
    name: 'lioapply_config_read',
    description:
      'Reads the current LioApply configuration (~/.lioapply/config.yaml).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lioapply_config_update',
    description:
      'Updates ~/.lioapply/config.yaml (onboarded, ai, classifier, cv, profile, sources, browser, schedule) and reloads the active classifier when ai/classifier changes.',
    inputSchema: {
      type: 'object',
      properties: {
        onboarded: { type: 'boolean' },
        ai: { type: 'object' },
        classifier: { type: 'object' },
        cv: { type: 'object' },
        profile: { type: 'object' },
        sources: { type: 'array', items: { type: 'object' } },
        browser: { type: 'object' },
        schedule: { type: 'object' },
      },
    },
  },
  {
    name: 'lioapply_cv_read',
    description: 'Reads the base resume YAML (~/.lioapply/cv.yaml).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lioapply_cv_update',
    description:
      'Saves or updates the structured base resume in ~/.lioapply/cv.yaml.',
    inputSchema: {
      type: 'object',
      properties: { cv: { type: 'object' } },
      required: ['cv'],
    },
  },
  {
    name: 'lioapply_list_applications',
    description: 'Lists tracked job applications and funnel status counts.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        includeEvents: { type: 'boolean' },
      },
    },
  },
  {
    name: 'lioapply_track_application',
    description: 'Creates or updates (upserts) a tracked job application.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        company: { type: 'string' },
        url: { type: 'string' },
        status: { type: 'string' },
        notes: { type: 'string' },
        summary: { type: 'string' },
      },
    },
  },
  {
    name: 'lioapply_update_application_status',
    description:
      'Updates status, notes, or timeline summary of a tracked application.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        status: { type: 'string' },
        notes: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['id'],
    },
  },
];

@Injectable()
export class LioMcpService {
  private readonly logger = new Logger(LioMcpService.name);
  private readonly fallbackTracking: ApplicationTrackingService;

  constructor(
    private readonly homeService: LioApplyHomeService,
    private readonly browser: StagehandBrowserService,
    private readonly deduplicationService: JobDeduplicationService,
    private readonly classifierService: ClassifierService,
    @Optional() private readonly cvService?: CvOptimizationService,
    @Optional() private readonly trackingService?: ApplicationTrackingService,
    @Optional() private readonly configService?: JobConfigService,
  ) {
    this.fallbackTracking = new ApplicationTrackingService(
      new ApplicationRepository(this.homeService.getPaths().applicationsFile),
    );
  }

  listToolDefinitions(): McpToolDefinition[] {
    return MCP_TOOL_DEFINITIONS;
  }

  private getTracking(): ApplicationTrackingService {
    return this.trackingService || this.fallbackTracking;
  }

  private resolveUserProfile(
    override?: Partial<UserProfileCriteria>,
  ): UserProfileCriteria {
    const homeProfile = this.homeService.readConfig()?.profile;
    const legacyProfile = this.configService?.getUserProfile?.();

    const base: UserProfileCriteria =
      homeProfile &&
      (homeProfile.targetRoles?.length || homeProfile.stack?.length)
        ? {
            targetRoles: homeProfile.targetRoles || [],
            targetTechnologies: homeProfile.stack || [],
            acceptableLevels: homeProfile.seniority || [],
            excludedLevels: homeProfile.excludedTerms || [],
            locations: [
              ...(homeProfile.locations || []),
              ...(homeProfile.workModes || []),
            ],
          }
        : legacyProfile || {
            targetRoles: [],
            targetTechnologies: [],
            acceptableLevels: [],
            excludedLevels: [],
            locations: [],
          };

    if (!override) return base;
    return {
      targetRoles: override.targetRoles ?? base.targetRoles,
      targetTechnologies:
        override.targetTechnologies ?? base.targetTechnologies,
      acceptableLevels: override.acceptableLevels ?? base.acceptableLevels,
      excludedLevels: override.excludedLevels ?? base.excludedLevels,
      locations: override.locations ?? base.locations,
    };
  }

  private normalizeInputJobs(jobs: McpCandidateJobInput[]) {
    return (Array.isArray(jobs) ? jobs : []).map((job) => ({
      title: String(job?.title || '').trim(),
      company: job?.company ? String(job.company).trim() : '',
      url: job?.url ? String(job.url).trim() : '',
      location: job?.location ? String(job.location).trim() : undefined,
      text: String(job?.description || job?.text || job?.title || '').trim(),
    }));
  }

  private async runDeduplicate(
    input: McpDeduplicateJobsInput,
  ): Promise<McpDeduplicateJobsOutput> {
    const normalized = this.normalizeInputJobs(input.jobs);
    const existing: Array<{ title: string; company?: string; url?: string }> =
      [];

    if (input.againstTracked !== false) {
      const tracked = await this.getTracking().listApplications();
      for (const app of tracked.applications || []) {
        existing.push({
          title: app.title,
          company: app.company,
          url: app.url,
        });
      }
    }

    const existingKeys = this.deduplicationService.createKeySet(existing);
    const uniqueJobs = this.deduplicationService.deduplicate(
      normalized,
      existingKeys,
    );
    return {
      totalInput: normalized.length,
      uniqueCount: uniqueJobs.length,
      duplicatesRemoved: Math.max(0, normalized.length - uniqueJobs.length),
      uniqueJobs: uniqueJobs.map((j) => ({
        title: j.title,
        ...(j.company ? { company: j.company } : {}),
        url: j.url,
        ...(j.location ? { location: j.location } : {}),
        text: j.text,
      })),
    };
  }

  private async runClassify(
    input: McpClassifyJobsInput,
  ): Promise<McpClassifyJobsOutput> {
    const shouldDedupe = input.deduplicate !== false;
    const rawNormalized = this.normalizeInputJobs(input.jobs);

    let candidates = rawNormalized;
    let duplicatesRemoved = 0;

    if (shouldDedupe) {
      const deduped = await this.runDeduplicate({
        jobs: input.jobs,
        againstTracked: input.againstTracked,
      });
      candidates = deduped.uniqueJobs.map((j) => ({
        title: j.title,
        company: j.company || '',
        url: j.url,
        location: j.location,
        text: j.text,
      }));
      duplicatesRemoved = deduped.duplicatesRemoved;
    }

    const profile = this.resolveUserProfile(input.profile);
    const evaluations =
      candidates.length > 0
        ? await this.classifierService.evaluateJobsBatch(
            candidates,
            profile,
            input.batchSize,
          )
        : [];

    const results = candidates.map((job, idx) => ({
      title: job.title,
      ...(job.company ? { company: job.company } : {}),
      url: job.url,
      evaluation: evaluations[idx],
    }));

    const approvedJobs = candidates
      .map((job, idx) => ({ job, ev: evaluations[idx] }))
      .filter(({ ev }) => Boolean(ev?.shouldApply))
      .map(({ job, ev }) => ({
        title: job.title,
        ...(job.company ? { company: job.company } : {}),
        url: job.url,
        ...(job.location ? { location: job.location } : {}),
        score: ev.score,
        reason: ev.reason,
      }));

    return {
      provider: this.classifierService.getActiveProviderName(),
      totalInput: rawNormalized.length,
      uniqueEvaluated: candidates.length,
      duplicatesRemoved,
      approvedCount: approvedJobs.length,
      approvedJobs,
      results,
    };
  }

  private savePdfToResultsDir(
    fileName: string,
    pdfBuffer: Buffer,
    outputPath?: string,
  ): string {
    const paths = this.homeService.ensureInitialized();
    const baseDir = path.resolve(paths.resultsDir);
    let targetPath = path.join(baseDir, fileName);

    if (outputPath) {
      const resolved = path.resolve(baseDir, outputPath);
      const rel = path.relative(baseDir, resolved);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(
          `outputPath inválido (fora de ${baseDir}): ${outputPath}`,
        );
      }
      targetPath = resolved;
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, pdfBuffer);
    return targetPath;
  }

  private async runCompileCv(
    input: McpCompileCvInput,
  ): Promise<McpOptimizeCvOutput> {
    if (!this.cvService) {
      throw new Error('CvOptimizationService indisponível neste contexto.');
    }
    const res = await this.cvService.compileFromPatch(input.patch || {}, {
      title: String(input.title || 'Vaga'),
      company: input.company ? String(input.company) : undefined,
      language: input.language,
    });
    const targetPath = this.savePdfToResultsDir(
      res.fileName,
      res.pdfBuffer,
      input.outputPath,
    );
    return {
      fileName: res.fileName,
      filePath: targetPath,
      pdfSizeBytes: res.pdfBuffer.length,
      evaluation: res.evaluation,
    };
  }

  private async runOptimizeCv(
    input: McpOptimizeCvInput,
  ): Promise<McpOptimizeCvOutput> {
    if (!this.cvService) {
      throw new Error('CvOptimizationService indisponível neste contexto.');
    }
    const res = await this.cvService.optimizeForJobInput(
      {
        title: String(input.title || 'Vaga'),
        company: input.company ? String(input.company) : undefined,
        description: String(input.description || ''),
      },
      { skipAudit: !input.audit, sendWhatsapp: false },
    );
    const targetPath = this.savePdfToResultsDir(
      res.fileName,
      res.pdfBuffer,
      input.outputPath,
    );

    return {
      fileName: res.fileName,
      filePath: targetPath,
      pdfSizeBytes: res.pdfBuffer.length,
      evaluation: res.evaluation,
    };
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    const tracking = this.getTracking();
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const optStr = (v: unknown): string | undefined =>
      typeof v === 'string' ? v : undefined;
    const optBool = (v: unknown): boolean | undefined =>
      typeof v === 'boolean' ? v : undefined;
    const optNum = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    const jobList = (v: unknown): McpCandidateJobInput[] =>
      Array.isArray(v) ? (v as McpCandidateJobInput[]) : [];
    const profileOverride = (
      v: unknown,
    ): Partial<UserProfileCriteria> | undefined =>
      v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
    const recordObj = (v: unknown): Record<string, unknown> =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : {};

    switch (name) {
      // Stagehand Browser
      case 'lioapply_browser_safe_login':
        return this.browser.safeLogin(optStr(args.url));
      case 'lioapply_browser_navigate':
        return this.browser.navigate(str(args.url), optStr(args.sessionId));
      case 'lioapply_browser_resume_handoff':
        return this.browser.resumeAfterHandoff(
          str(args.handoffId),
          optStr(args.sessionId),
        );
      case 'lioapply_browser_extract': {
        const selector = optStr(args.selector);
        const mode =
          args.mode === 'fast' || args.mode === 'llm' ? args.mode : undefined;
        if (mode) {
          return this.browser.extract(
            str(args.instruction),
            optStr(args.sessionId),
            selector,
            mode,
          );
        }
        return selector
          ? this.browser.extract(
              str(args.instruction),
              optStr(args.sessionId),
              selector,
            )
          : this.browser.extract(str(args.instruction), optStr(args.sessionId));
      }
      case 'lioapply_browser_observe': {
        const selector = optStr(args.selector);
        return selector
          ? this.browser.observe(
              optStr(args.instruction),
              optStr(args.sessionId),
              selector,
            )
          : this.browser.observe(
              optStr(args.instruction),
              optStr(args.sessionId),
            );
      }
      case 'lioapply_browser_act':
        return this.browser.act(str(args.instruction), optStr(args.sessionId));
      case 'lioapply_browser_upload':
        return this.browser.uploadFile(
          str(args.filePath),
          optStr(args.selector),
          optStr(args.sessionId),
        );
      case 'lioapply_browser_screenshot':
        return this.browser.screenshot(
          optStr(args.fileName),
          optStr(args.sessionId),
        );
      case 'lioapply_browser_close':
        return this.browser.closeSession(optStr(args.sessionId));

      // Deduplication & Classification
      case 'lioapply_deduplicate_jobs':
        return this.runDeduplicate({
          jobs: jobList(args.jobs),
          againstTracked: optBool(args.againstTracked),
        });
      case 'lioapply_classify_jobs':
        return this.runClassify({
          jobs: jobList(args.jobs),
          deduplicate: optBool(args.deduplicate),
          againstTracked: optBool(args.againstTracked),
          profile: profileOverride(args.profile),
          batchSize: optNum(args.batchSize),
        });
      case 'lioapply_get_classification_rubric': {
        const profile = this.resolveUserProfile(profileOverride(args.profile));
        return {
          rubric: JOB_FIT_QUESTIONS,
          profile,
          userCriteriaState: buildUserCriteriaState(profile),
        };
      }

      // CV Optimization & Zero-LLM Compilation
      case 'lioapply_compile_cv': {
        const lang = optStr(args.language);
        const validLang =
          lang === 'pt' || lang === 'en' || lang === 'es' ? lang : undefined;
        return this.runCompileCv({
          title: str(args.title),
          company: optStr(args.company),
          language: validLang,
          patch: recordObj(args.patch),
          outputPath: optStr(args.outputPath),
        });
      }
      case 'lioapply_optimize_cv':
        return this.runOptimizeCv({
          title: str(args.title),
          company: optStr(args.company),
          description: str(args.description),
          outputPath: optStr(args.outputPath),
          audit: optBool(args.audit),
        });

      // Shared State & Funnel
      case 'lioapply_config_read':
        return this.homeService.readConfig();
      case 'lioapply_config_update': {
        const updated = this.homeService.updateConfig(args);
        if (args.ai !== undefined || args.classifier !== undefined) {
          this.classifierService.initializeProvider();
        }
        return updated;
      }
      case 'lioapply_cv_read':
        return { cv: this.homeService.readCvYaml() };
      case 'lioapply_cv_update':
        return { savedTo: this.homeService.updateCvYaml(recordObj(args.cv)) };
      case 'lioapply_list_applications':
        return tracking.listApplications({
          status: optStr(args.status),
          includeEvents: Boolean(args.includeEvents),
        });
      case 'lioapply_track_application':
        return tracking.trackApplication({
          ...CreateApplicationDto.validate(args),
          source: 'manual',
        });
      case 'lioapply_update_application_status':
        return tracking.updateApplication(Number(args.id), {
          ...UpdateApplicationDto.validate(args),
          source: 'manual',
        });

      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }

  async startStdio(): Promise<void> {
    const [{ Server }, { StdioServerTransport }, types] = await Promise.all([
      import('@modelcontextprotocol/sdk/server/index.js'),
      import('@modelcontextprotocol/sdk/server/stdio.js'),
      import('@modelcontextprotocol/sdk/types.js'),
    ]);

    const server = new Server(
      { name: 'lioapply', version: readPackageVersion() },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(types.ListToolsRequestSchema, () => ({
      tools: this.listToolDefinitions(),
    }));

    server.setRequestHandler(types.CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      try {
        const result = await this.callTool(name, args || {});
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Erro ao executar tool MCP "${name}": ${message}`);
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
        };
      }
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);

    const shutdown = async () => {
      await this.browser.onModuleDestroy().catch(() => undefined);
      await server.close().catch(() => undefined);
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
  }
}
