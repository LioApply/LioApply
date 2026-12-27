export type CliCommandName =
  | 'interactive'
  | 'search'
  | 'cv'
  | 'apply'
  | 'start'
  | 'stop'
  | 'logs'
  | 'listen'
  | 'mcp'
  | 'help'
  | 'version'
  | 'unknown';

export interface CliParseOptions {
  defaultCommand?: 'help' | 'search' | 'interactive';
}

export type ParsedCliCommand =
  | {
      command:
        | 'interactive'
        | 'search'
        | 'listen'
        | 'mcp'
        | 'help'
        | 'version';
    }
  | { command: 'start'; foreground: boolean; build: boolean }
  | { command: 'stop'; all: boolean }
  | { command: 'logs'; follow: boolean; tail: number }
  | { command: 'cv'; target: string }
  | { command: 'apply'; target: string; confirm: boolean }
  | { command: 'unknown'; unknownArg: string };

export interface DaemonContainerOptions {
  composeFile: string;
  envFile: string;
  hostHome: string;
  build?: boolean;
  hasLocalDockerfile?: boolean;
}

export interface DaemonStopOptions {
  composeFile?: string | null;
  envFile?: string;
  all?: boolean;
}

export type ColorDepth = 'truecolor' | '256' | 'none';

export interface CliBannerOptions {
  color?: boolean;
  depth?: ColorDepth;
  columns?: number;
  subtitle?: string;
}

export type ShellCommandName =
  | '/config'
  | '/cv'
  | '/import'
  | '/whatsapp_instance'
  | '/login'
  | '/up'
  | '/search'
  | '/help'
  | '/exit';

export interface ShellCommandDefinition {
  name: ShellCommandName;
  aliases?: string[];
  /** One entry per accepted usage, e.g. `/cv` and `/cv <id|url|texto>`. */
  usages: Array<{ usage: string; description: string }>;
}

export interface ShellLineReader {
  /** True when both ends are a TTY, so raw-mode prompts are allowed. */
  readonly interactive: boolean;
  /** Resolves to the trimmed line, or `null` on EOF / Ctrl+C / Ctrl+D. */
  question(
    prompt: string,
    options?: { history?: boolean },
  ): Promise<string | null>;
  close(): void;
}

export interface ShellPrompts {
  select<T>(
    title: string,
    items: Array<{ label: string; value: T; hint?: string }>,
  ): Promise<T | null>;
  confirm(message: string, defaultYes?: boolean): Promise<boolean>;
  text(message: string): Promise<string>;
  password(message: string): Promise<string>;
  withSpinner<T>(
    label: string,
    task: (update: (message: string) => void) => Promise<T>,
  ): Promise<T>;
}

export interface CliStatusSnapshot {
  provider: string;
  model: string;
  missingKey?: string;
  classifier?: { provider: string; model: string; missingKey?: string };
  cvProvider?: { provider: string; model: string; missingKey?: string };
  config: { path: string; state: 'ok' | 'invalid'; onboarded: boolean };
  cv: { path: string; exists: boolean };
  postgresUp: boolean;
  evolutionUp: boolean;
  daemon: { running: boolean; cronEnabled: boolean; cron: string };
}
