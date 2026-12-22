import { Injectable, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'yaml';
import {
  AgentClassifierProvider,
  AgentSourceConfig,
  LioAgentConfig,
  LioApplyHomePaths,
} from '../interfaces/agent-config/agent-config.interface';
import { parseYamlObject } from '../utils/yaml';

export const DEFAULT_AGENT_SOURCES: AgentSourceConfig[] = [
  {
    id: 'linkedin',
    name: 'LinkedIn Jobs',
    url: 'https://www.linkedin.com/jobs/search/',
    type: 'browser',
    enabled: true,
    requiresLogin: false,
    notes: 'Busca de vagas no LinkedIn (melhora com Safe Login local).',
  },
  {
    id: 'linkedin-posts',
    name: 'LinkedIn Posts',
    url: 'https://www.linkedin.com/search/results/content/',
    type: 'browser',
    enabled: true,
    requiresLogin: true,
    notes:
      'Vagas compartilhadas em posts no feed do LinkedIn (requer Safe Login).',
  },
  {
    id: 'glassdoor',
    name: 'Glassdoor',
    url: 'https://www.glassdoor.com.br/Vaga/',
    type: 'browser',
    enabled: true,
    requiresLogin: false,
  },
  {
    id: 'remotar',
    name: 'Remotar',
    url: 'https://remotar.com.br/',
    type: 'browser',
    enabled: true,
    requiresLogin: false,
  },
  {
    id: 'nerdin',
    name: 'Nerdin',
    url: 'https://www.nerdin.com.br/vagas',
    type: 'browser',
    enabled: true,
    requiresLogin: false,
  },
  {
    id: 'google-dork',
    name: 'Google Dorks (ATS)',
    url: 'https://www.google.com/',
    type: 'google-dork',
    enabled: true,
    requiresLogin: false,
    notes: 'Busca direta em Greenhouse, Ashby, Lever, Workable, etc.',
  },
];

@Injectable()
export class LioApplyHomeService {
  private readonly configListeners = new Set<
    (config: LioAgentConfig) => void
  >();

  constructor(@Optional() private readonly customHomeDir?: string) {}

  onConfigUpdated(listener: (config: LioAgentConfig) => void): () => void {
    this.configListeners.add(listener);
    return () => {
      this.configListeners.delete(listener);
    };
  }

  getHomeDir(): string {
    return path.resolve(
      this.customHomeDir ||
        process.env.LIOAPPLY_HOME ||
        path.join(os.homedir(), '.lioapply'),
    );
  }

  getPaths(): LioApplyHomePaths {
    const homeDir = this.getHomeDir();
    return {
      homeDir,
      envFile: path.join(homeDir, '.env'),
      configFile: path.join(homeDir, 'config.yaml'),
      cvFile: path.join(homeDir, 'cv.yaml'),
      browserProfileDir: path.join(homeDir, 'browser-profile'),
      applicationsFile: path.join(homeDir, 'applications.json'),
      resultsDir: path.join(homeDir, 'results'),
    };
  }

  createDefaultConfig(): LioAgentConfig {
    const paths = this.getPaths();
    return {
      version: 1,
      onboarded: false,
      ai: {
        provider: 'groq',
        fallbackProviders: ['gemini', 'openrouter'],
      },
      profile: {
        targetRoles: [],
        seniority: ['junior', 'pleno'],
        stack: [],
        excludedTerms: ['estagio', 'estágio', 'intern'],
        workModes: ['remote', 'hybrid'],
        locations: ['Brasil', 'Remoto'],
        languages: ['pt-BR', 'en'],
      },
      sources: DEFAULT_AGENT_SOURCES.map((s) => ({ ...s })),
      browser: {
        engine: 'stagehand',
        headless: true,
        userDataDir: paths.browserProfileDir,
        timeoutMs: 60000,
      },
      schedule: {
        enabled: false,
        cron: '0 * * * *',
        notifyWhatsapp: true,
      },
    };
  }

  /** Ensures `~/.lioapply/` directories and baseline `config.yaml` / `cv.yaml` exist, migrating legacy local files if present. */
  ensureInitialized(cwd = process.cwd()): LioApplyHomePaths {
    const paths = this.getPaths();
    fs.mkdirSync(paths.homeDir, { recursive: true });
    fs.mkdirSync(paths.browserProfileDir, { recursive: true });
    fs.mkdirSync(paths.resultsDir, { recursive: true });

    if (!fs.existsSync(paths.configFile)) {
      const base = this.createDefaultConfig();
      const legacyJobsConfig = path.join(cwd, 'jobs.config.yaml');
      if (fs.existsSync(legacyJobsConfig)) {
        try {
          const parsed = parseYamlObject(
            fs.readFileSync(legacyJobsConfig, 'utf8'),
          ) as {
            profile?: {
              targetRoles?: unknown[];
              stack?: unknown[];
              excludedTerms?: unknown[];
            };
            classifier?: { provider?: string; model?: string };
          } | null;
          if (parsed?.profile) {
            if (Array.isArray(parsed.profile.targetRoles)) {
              base.profile.targetRoles = parsed.profile.targetRoles.map(String);
            }
            if (Array.isArray(parsed.profile.stack)) {
              base.profile.stack = parsed.profile.stack.map(String);
            }
            if (Array.isArray(parsed.profile.excludedTerms)) {
              base.profile.excludedTerms =
                parsed.profile.excludedTerms.map(String);
            }
          }
          if (parsed?.classifier?.provider) {
            base.classifier = {
              provider: parsed.classifier.provider as AgentClassifierProvider,
              ...(parsed.classifier.model
                ? { model: parsed.classifier.model }
                : {}),
            };
          }
          if (
            parsed?.classifier?.provider &&
            (
              ['groq', 'gemini', 'openrouter', 'nvidia', 'ollama'] as const
            ).includes(
              parsed.classifier.provider as
                | 'groq'
                | 'gemini'
                | 'openrouter'
                | 'nvidia'
                | 'ollama',
            )
          ) {
            base.ai.provider = parsed.classifier.provider as
              | 'groq'
              | 'gemini'
              | 'openrouter'
              | 'nvidia'
              | 'ollama';
            base.ai.model = parsed.classifier.model;
          }
          base.onboarded = base.profile.targetRoles.length > 0;
        } catch {
          // Ignore malformed legacy YAML and keep defaults
        }
      }
      this.writeYamlFile(paths.configFile, base);
    }

    if (!fs.existsSync(paths.cvFile)) {
      const legacyCv = path.join(cwd, 'cv.base.yaml');
      if (fs.existsSync(legacyCv)) {
        fs.copyFileSync(legacyCv, paths.cvFile);
      }
    }

    return paths;
  }

  readConfig(): LioAgentConfig {
    const paths = this.ensureInitialized();
    const defaults = this.createDefaultConfig();
    try {
      const raw = parseYamlObject(fs.readFileSync(paths.configFile, 'utf8'));
      return this.mergeConfig(defaults, raw || {});
    } catch {
      return defaults;
    }
  }

  updateConfig(patch: Partial<LioAgentConfig>): LioAgentConfig {
    const current = this.readConfig();
    const updated = this.mergeConfig(current, patch);
    this.writeYamlFile(this.getPaths().configFile, updated);
    for (const listener of this.configListeners) {
      listener(updated);
    }
    return updated;
  }

  readCvYaml(): Record<string, unknown> | null {
    const paths = this.ensureInitialized();
    if (!fs.existsSync(paths.cvFile)) return null;
    return (
      (parseYamlObject(fs.readFileSync(paths.cvFile, 'utf8')) as Record<
        string,
        unknown
      >) || null
    );
  }

  updateCvYaml(cv: Record<string, unknown>): string {
    const paths = this.ensureInitialized();
    if (fs.existsSync(paths.cvFile) && fs.statSync(paths.cvFile).size > 0) {
      fs.copyFileSync(paths.cvFile, `${paths.cvFile}.bak`);
    }
    this.writeYamlFile(paths.cvFile, cv);
    return paths.cvFile;
  }

  isOnboarded(): boolean {
    const cfg = this.readConfig();
    return Boolean(cfg.onboarded && cfg.profile.targetRoles.length > 0);
  }

  private mergeConfig(
    base: LioAgentConfig,
    patch: Partial<LioAgentConfig> | Record<string, unknown>,
  ): LioAgentConfig {
    const p = patch as Partial<LioAgentConfig>;
    return {
      ...base,
      ...p,
      ai: { ...base.ai, ...(p.ai || {}) },
      ...(base.classifier || p.classifier
        ? {
            classifier: {
              ...(base.classifier || {}),
              ...(p.classifier || {}),
            } as LioAgentConfig['classifier'],
          }
        : {}),
      ...(base.cv || p.cv
        ? {
            cv: {
              ...(base.cv || {}),
              ...(p.cv || {}),
            } as LioAgentConfig['cv'],
          }
        : {}),
      profile: { ...base.profile, ...(p.profile || {}) },
      browser: { ...base.browser, ...(p.browser || {}) },
      schedule: { ...base.schedule, ...(p.schedule || {}) },
      sources: Array.isArray(p.sources) ? p.sources : base.sources,
    };
  }

  private writeYamlFile(filePath: string, data: unknown): void {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, yaml.stringify(data), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }
}
