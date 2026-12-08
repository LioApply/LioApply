import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as path from 'path';
import { ILocationOption, IProviderConfig } from '../interfaces/isearch/isearch.interface';
import { AppJobConfig } from '../interfaces/job-config/job-config.interface';
import { googleDork, resolveProviders } from '../packages/providers';
import { GoogleDorkConfig } from '../interfaces/isearch/google-dork.interface';
import { ClassifierProviderConfig } from '../interfaces/classifier/classifier.interface';
import { UserProfileCriteria } from '../interfaces/classifier/system-one.interface';
import { arr, csv } from '../utils/collections';
import { loadYamlFromFile } from '../utils/yaml';

@Injectable()
export class JobConfigService implements OnModuleInit {
  private readonly logger = new Logger(JobConfigService.name);
  private config!: AppJobConfig;

  onModuleInit() {
    this.loadConfig();
  }

  loadConfig(configPath?: string): AppJobConfig {
    const candidates = [
      ...(configPath ? [path.isAbsolute(configPath) ? configPath : path.resolve(process.cwd(), configPath)] : []),
      path.resolve(process.cwd(), 'jobs.config.yaml'),
      path.resolve(process.cwd(), 'jobs.config.yml'),
      '/usr/src/app/jobs.config.yaml',
    ];
    const res = loadYamlFromFile<Record<string, string>>(candidates, (p, err) =>
      this.logger.error(`Erro ao ler/parsear arquivo de configuração em ${p}: ${err.message}`),
    );
    if (!res) {
      throw new Error(
        "Configuração ausente: crie o arquivo 'jobs.config.yaml' (ou 'jobs.config.yml') na raiz do projeto a partir de 'jobs.config.example.yaml'.",
      );
    }

    this.logger.log(`📄 Configuração carregada com sucesso do arquivo: ${res.source}`);
    const config = this.normalizeConfig(res.data);
    this.validateConfig(config, res.source);
    return (this.config = config);
  }

  getQueries = (): string[] => this.config?.search?.queries ?? [];
  getLocations = (): ILocationOption[] => this.config?.search?.locations ?? [];
  getConfig = (): AppJobConfig => this.config;

  getProviders(): IProviderConfig[] {
    const env = process.env.SEARCH_PROVIDERS ? csv(process.env.SEARCH_PROVIDERS) : undefined;
    const resolved = resolveProviders(env || this.config?.search?.providers);
    const dorkConfig = this.config?.search?.googleDork;
    if (!dorkConfig) return resolved;

    return resolved.map((provider) =>
      provider.name === 'google-dork'
        ? googleDork(dorkConfig, dorkConfig.queries?.length ? { customQueries: dorkConfig.queries } : undefined)
        : provider,
    );
  }

  getGoogleDorkConfig = (): GoogleDorkConfig | undefined => this.config?.search?.googleDork;

  getRetentionDays(): number {
    const raw = process.env.JOB_RETENTION_DAYS ?? this.config?.search?.retentionDays;
    if (raw === undefined || raw === null || raw === '') return 90;
    const days = Number(raw);
    return Number.isFinite(days) && days >= 0 ? Math.floor(days) : 90;
  }

  getUserProfile(): UserProfileCriteria {
    const p = this.config?.profile;
    return {
      targetRoles: p?.targetRoles || [],
      targetTechnologies: p?.targetTechnologies || [],
      acceptableLevels: p?.acceptableLevels || [],
      excludedLevels: p?.excludedLevels || [],
      locations: p?.locations || [],
    };
  }

  getClassifierConfig(): Partial<ClassifierProviderConfig> {
    const c = this.config?.classifier;
    const envFallbacks = process.env.CLASSIFIER_FALLBACK_PROVIDERS
      ? csv(process.env.CLASSIFIER_FALLBACK_PROVIDERS)
      : undefined;
    const yamlFallbacks = Array.isArray(c?.fallbackProviders)
      ? c.fallbackProviders.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
      : undefined;
    return {
      provider: c?.provider || 'auto',
      model: c?.model,
      baseUrl: c?.baseUrl,
      fallbackProviders: envFallbacks?.length ? envFallbacks : yamlFallbacks,
    };
  }

  private validateConfig(config: AppJobConfig, source: string) {
    if (!config.search?.queries?.length) {
      throw new Error(`Configuração inválida em ${source}: 'search.queries' deve conter pelo menos uma query de busca.`);
    }
    if (!config.search?.locations?.length) {
      throw new Error(`Configuração inválida em ${source}: 'search.locations' deve conter pelo menos uma localização/provedor.`);
    }
  }

  private normalizeConfig(raw: Record<string, string>): AppJobConfig {
    const asObj = <T>(val: unknown): T =>
      (val && typeof val === 'object' && !Array.isArray(val) ? val : {}) as T;
    const search = asObj<Record<string, unknown>>(raw?.search);
    const rawDork = asObj<Record<string, unknown>>(search.googleDork);
    const hasDorkConfig = Object.keys(rawDork).length > 0;
    const normalizedDork: GoogleDorkConfig | undefined = hasDorkConfig
      ? {
          ...(rawDork as GoogleDorkConfig),
          queries: Array.isArray(rawDork.queries)
            ? rawDork.queries.map((q) => String(q).trim()).filter(Boolean)
            : undefined,
          atsSites: Array.isArray(rawDork.atsSites)
            ? rawDork.atsSites.map((s) => String(s).trim()).filter(Boolean)
            : undefined,
          fallbackBackends: Array.isArray(rawDork.fallbackBackends)
            ? (rawDork.fallbackBackends
                .map((b) => String(b).trim().toLowerCase())
                .filter(Boolean) as GoogleDorkConfig['fallbackBackends'])
            : undefined,
        }
      : undefined;

    return {
      search: {
        queries: arr<string>(search.queries).map((q) => String(q).trim()).filter(Boolean),
        locations: arr<ILocationOption>(search.locations),
        providers: Array.isArray(search.providers)
          ? search.providers.map((x: string) => String(x).trim()).filter(Boolean)
          : undefined,
        googleDork: normalizedDork,
        retentionDays:
          search.retentionDays !== undefined ? Number(search.retentionDays) : undefined,
      },
      profile: asObj<AppJobConfig['profile']>(raw?.profile),
      classifier: asObj<AppJobConfig['classifier']>(raw?.classifier),
      cvOptimization: asObj<AppJobConfig['cvOptimization']>(raw?.cvOptimization),
      providers: asObj<AppJobConfig['providers']>(raw?.providers),
    };
  }
}
