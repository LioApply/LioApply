import { DynamicModule, Global, Logger, Module } from '@nestjs/common';
import { JobConfigService } from '../../config/job-config.service';
import { IProviderConfig } from '../../interfaces/isearch/isearch.interface';
import { ClassifierService } from '../../services/classifier/classifier.service';
import {
  CLASSIFIER_PROVIDERS,
  createProviders,
} from '../../services/classifier/providers';
import { JobDigestFormatter } from '../../services/task-service/job-digest.formatter';
import { JobDeduplicationService } from '../../utils/deduplication';
import { PlaywrightService, resolveProviders } from '../providers';
import { LioApplyCoreService } from './core.service';
import { createLioApply } from './create-lio-apply';
import {
  LIOAPPLY_INSTANCE,
  LIOAPPLY_PROVIDERS,
  LioApplyOptions,
} from './types';

@Global()
@Module({})
export class LioApplyCoreModule {
  private static readonly logger = new Logger(LioApplyCoreModule.name);

  static register(options?: LioApplyOptions): DynamicModule {
    return {
      module: LioApplyCoreModule,
      providers: [
        JobConfigService,
        JobDeduplicationService,
        {
          provide: CLASSIFIER_PROVIDERS,
          useFactory: (jobConfigService: JobConfigService) => {
            try {
              if (!jobConfigService.getConfig()) {
                jobConfigService.loadConfig(typeof options?.profile === 'string' ? options.profile : undefined);
              }
              return createProviders(jobConfigService.getConfig()?.providers);
            } catch {
              return createProviders();
            }
          },
          inject: [JobConfigService],
        },
        {
          provide: ClassifierService,
          useFactory: (jobConfigService: JobConfigService, providers: ReturnType<typeof createProviders>) => {
            const service = new ClassifierService(jobConfigService, providers);
            service.initializeProvider(options?.classifier as any);
            return service;
          },
          inject: [JobConfigService, CLASSIFIER_PROVIDERS],
        },
        JobDigestFormatter,
        PlaywrightService,
        LioApplyCoreService,
        {
          provide: LIOAPPLY_PROVIDERS,
          useFactory: (jobConfigService: JobConfigService): IProviderConfig[] => {
            if (!options?.providers?.length && !jobConfigService.getConfig()) {
              try {
                jobConfigService.loadConfig(typeof options?.profile === 'string' ? options.profile : undefined);
              } catch {
                // Allows module bootstrap without jobs.config.yaml on disk
              }
            }

            // Precedence: explicit code options > SEARCH_PROVIDERS env > search.providers YAML > default
            const resolved = options?.providers?.length
              ? resolveProviders(options.providers)
              : jobConfigService.getProviders();

            LioApplyCoreModule.logger.log(
              `🔌 Providers ativos: ${resolved.map((p) => p.name).join(', ')}`,
            );
            return resolved;
          },
          inject: [JobConfigService],
        },
        {
          provide: LIOAPPLY_INSTANCE,
          useFactory: (providers: IProviderConfig[]) => createLioApply({ ...options, providers }),
          inject: [LIOAPPLY_PROVIDERS],
        },
      ],
      exports: [
        JobConfigService,
        JobDeduplicationService,
        CLASSIFIER_PROVIDERS,
        ClassifierService,
        JobDigestFormatter,
        PlaywrightService,
        LioApplyCoreService,
        LIOAPPLY_PROVIDERS,
        LIOAPPLY_INSTANCE,
      ],
    };
  }
}
