export type AgentAiProvider =
  | 'groq'
  | 'gemini'
  | 'openrouter'
  | 'nvidia'
  | 'openai'
  | 'deftrouter'
  | 'ollama';

export type AgentClassifierProvider = AgentAiProvider | 'jev' | 'auto';
export type AgentCvProvider = AgentAiProvider | 'auto';

export interface AgentSourceConfig {
  id: string;
  name: string;
  url?: string;
  type: 'browser' | 'google-dork';
  enabled: boolean;
  requiresLogin?: boolean;
  notes?: string;
}

export interface AgentBrowserConfig {
  engine: 'stagehand';
  headless: boolean;
  model?: string;
  userDataDir?: string;
  timeoutMs: number;
}

export interface AgentProfileConfig {
  name?: string;
  targetRoles: string[];
  seniority: string[];
  stack: string[];
  excludedTerms: string[];
  workModes: string[];
  locations: string[];
  languages: string[];
  salaryExpectation?: string;
  additionalNotes?: string;
}

export interface LioAgentConfig {
  version: number;
  onboarded: boolean;
  ai: {
    provider: AgentAiProvider;
    model?: string;
    fallbackProviders?: AgentAiProvider[];
  };
  classifier?: {
    provider: AgentClassifierProvider;
    model?: string;
    fallbackProviders?: AgentClassifierProvider[];
  };
  cv?: {
    provider: AgentCvProvider;
    model?: string;
    fallbackProviders?: AgentCvProvider[];
  };
  profile: AgentProfileConfig;
  sources: AgentSourceConfig[];
  browser: AgentBrowserConfig;
  schedule: {
    enabled: boolean;
    cron: string;
    notifyWhatsapp: boolean;
  };
}

export interface LioApplyHomePaths {
  homeDir: string;
  envFile: string;
  configFile: string;
  cvFile: string;
  browserProfileDir: string;
  applicationsFile: string;
  resultsDir: string;
}
