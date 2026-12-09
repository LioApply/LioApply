import type { Logger } from '@nestjs/common';
import type { JobConfigService } from '../../config/job-config.service';
import type { BuiltinProviderName, PlaywrightService } from '../../packages/providers';
import type { ClassifierService } from '../../services/classifier/classifier.service';
import type { JobDigestFormatter } from '../../services/task-service/job-digest.formatter';
import type { JobDeduplicationService } from '../../utils/deduplication';
import type { NormalizedCandidateJob } from '../JobCandidateInput/IjobcandidateInput';
import type { ClassifierProviderConfig } from '../classifier/classifier.interface';
import type { UserProfileCriteria } from '../classifier/system-one.interface';
import type { PipelineExecutionMetrics } from '../health/health.interface';
import type { ILocationOption, IProviderConfig } from '../isearch/isearch.interface';
import type { ApprovedJobDto } from '../job-digest/job-digest.interface';

export interface CvOptimizationInput {
  title: string;
  company?: string;
  description: string;
  outputPath?: string;
}

export interface CvEnginePlugin {
  optimizeForJob(jobInfo: CvOptimizationInput): Promise<{
    pdfBuffer: Buffer;
    fileName: string;
    savedFilePath?: string;
    evaluation: unknown;
    tailoredCv: unknown;
  }>;
}

export interface LioApplyOptions {
  providers?: Array<BuiltinProviderName | string | IProviderConfig>;
  classifier?: Partial<ClassifierProviderConfig>;
  profile?: string | Partial<UserProfileCriteria>;
  cv?: CvEnginePlugin;
  scraperConcurrency?: number;
}

export interface ApprovedCandidateJobDto extends ApprovedJobDto {
  description?: string;
}

export interface SearchAndClassifyOutput {
  rawCount: number;
  uniqueCandidates: NormalizedCandidateJob[];
  approvedJobs: ApprovedCandidateJobDto[];
  digestText: string;
  classifierExhaustedMessage?: string;
  metrics?: PipelineExecutionMetrics;
}

export interface ScrapeJobsParams {
  queries?: string[];
  locations?: ILocationOption[];
  providers?: Array<BuiltinProviderName | string | IProviderConfig>;
  existingJobs?: Array<{ title: string; company?: string }>;
}

export interface PipelineDeps {
  configService: JobConfigService;
  deduplicationService: JobDeduplicationService;
  classifierService: ClassifierService;
  digestFormatter: JobDigestFormatter;
  playwrightService: PlaywrightService;
  defaultProviders: IProviderConfig[];
  profileOverride?: Partial<UserProfileCriteria>;
  scraperConcurrency?: number;
  logger?: Logger;
}
