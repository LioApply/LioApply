import { DynamicModule, Module } from '@nestjs/common';
import { ApplyEngineOptions, ApplyTargetInput } from '../../interfaces/apply/apply.interface';
import { AutoApplyService } from '../../services/apply/apply.service';
import { CvConfigService } from '../../services/cv/cv-config.service';

export * from '../../interfaces/apply/apply.interface';
export {
  applyActionsToPage,
  assertSafeExternalUrl,
  detectBlockingGateFromHtml,
  extractFormSnapshotFromHtml,
  inspectApplicationForm,
  submitApplicationPage,
} from './browser-primitives';
export { mapCvToFormFields } from './form-mapper';
export { AutoApplyService } from '../../services/apply/apply.service';

@Module({})
export class LioApplyApplyModule {
  static register(): DynamicModule {
    return {
      module: LioApplyApplyModule,
      providers: [CvConfigService, AutoApplyService],
      exports: [AutoApplyService],
    };
  }
}

import { parseYamlObject } from '../../utils/yaml';
import * as fs from 'fs';

/** Standalone SDK factory for `@lioapply/apply` (reusable directly and by the v1.0 Agent Browser Tool). */
export function createApplyEngine(options?: ApplyEngineOptions) {
  const defaultCvConfig = new CvConfigService();
  const cvConfig: Pick<CvConfigService, 'getBaseCv'> = options?.baseCv
    ? {
        getBaseCv: () =>
          typeof options.baseCv === 'string'
            ? parseYamlObject(fs.readFileSync(options.baseCv, 'utf8'))!
            : options.baseCv!,
      }
    : defaultCvConfig;
  const service = new AutoApplyService(cvConfig as CvConfigService);

  return {
    service,
    dryRun: (target: ApplyTargetInput) => service.prepareDryRun(target),
    confirm: (planId: string, customAnswers?: Record<string, string>) =>
      service.confirmAndSubmit(planId, customAnswers),
    cancel: (planId: string) => service.cancelPlan(planId),
    getPendingPlan: (planId: string) => service.getPendingPlan(planId),
  };
}
