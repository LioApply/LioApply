export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
  thoughtSignature?: string;
}

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  name?: string;
  toolCalls?: AgentToolCall[];
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  requiresConfirmation?: boolean;
  execute: (args: Record<string, any>) => Promise<unknown>;
}

export interface AgentLlmTurnResult {
  content: string;
  toolCalls: AgentToolCall[];
}

export interface AgentRunResult {
  reply: string;
  steps: number;
  pendingConfirmation?: {
    toolName: string;
    arguments: Record<string, any>;
  };
}
