import type { BaseCvData } from '../cv/cv.interface';

export type BlockingGateType = 'captcha' | 'login_required' | 'two_factor' | 'ssrf_blocked';

export interface BlockingGateInfo {
  type: BlockingGateType;
  reason: string;
}

export interface FormFieldSnapshot {
  ref: string;
  selector: string;
  tag: 'input' | 'textarea' | 'select';
  type: string;
  label: string;
  name?: string;
  required: boolean;
  options?: string[];
}

export interface PageInspectionSnapshot {
  url: string;
  finalUrl: string;
  title: string;
  fields: FormFieldSnapshot[];
  submitButtonSelector?: string;
  submitButtonLabel?: string;
  blockingGate?: BlockingGateInfo;
}

export interface FieldFillAction {
  selector: string;
  label: string;
  value: string;
  kind: 'text' | 'select' | 'checkbox' | 'file';
}

export interface ApplyDryRunPlan {
  planId: string;
  jobUrl: string;
  finalUrl: string;
  jobTitle: string;
  company?: string;
  sentJobId?: number;
  applicationId?: number;
  proposedActions: FieldFillAction[];
  missingRequiredFields: string[];
  submitButtonSelector?: string;
  submitButtonLabel?: string;
  cvPdfPath?: string;
  cvFileName?: string;
  blockingGate?: BlockingGateInfo;
  createdAt: string;
  expiresAt: string;
}

export interface ApplyExecutionResult {
  status: 'dry_run' | 'submitted' | 'blocked' | 'expired';
  plan: ApplyDryRunPlan;
  submittedAt?: string;
  applicationId?: number;
  screenshotBuffer?: Buffer;
  message: string;
}

export interface ApplyTargetInput {
  sentJobId?: number;
  url?: string;
  customAnswers?: Record<string, string>;
}

export interface ApplyEngineOptions {
  baseCv?: string | BaseCvData;
  planTtlMs?: number;
  navigationTimeoutMs?: number;
}
