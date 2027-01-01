import { LlmProvider } from './llm-provider';
import {
  type ProviderDefinition,
  type ProviderOverrideEntry,
} from '../../../interfaces/classifier/classifier.interface';
export {
  type ProviderDefinition,
  type ProviderOverrideEntry,
  type ProviderProtocol,
} from '../../../interfaces/classifier/classifier.interface';

export const CLASSIFIER_PROVIDERS = 'CLASSIFIER_PROVIDERS';

export const BUILTIN_PROVIDER_PRESETS: ProviderDefinition[] = [
  {
    id: 'groq',
    protocol: 'openai-compatible',
    label: 'Groq System-One',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'openai/gpt-oss-120b',
    keyEnvs: ['GROQ_API_KEY'],
    requiresKey: true,
  },
  {
    id: 'gemini',
    protocol: 'gemini',
    label: 'Gemini System-One',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    model: 'gemini-2.5-flash-lite',
    keyEnvs: ['GEMINI_API_KEY'],
    requiresKey: true,
  },
  {
    id: 'openrouter',
    protocol: 'openai-compatible',
    label: 'OpenRouter System-One',
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openrouter/free',
    keyEnvs: ['OPEN_ROUTER_API_KEY', 'OPENROUTER_API_KEY'],
    modelEnvs: ['OPENROUTER_MODEL'],
    requiresKey: true,
    headers: {
      'HTTP-Referer': 'https://github.com/LioApply/LioApply',
      'X-Title': 'LioApply System-One Classifier',
    },
  },
  {
    id: 'nvidia',
    protocol: 'openai-compatible',
    label: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    keyEnvs: ['NVIDIA_API_KEY'],
    modelEnvs: ['NVIDIA_MODEL'],
    requiresKey: true,
  },
  {
    id: 'openai',
    protocol: 'openai-compatible',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-5.4-mini',
    keyEnvs: ['OPENAI_API_KEY'],
    requiresKey: true,
    explicitOnly: true,
    useCompletionLimit: true,
  },
  {
    id: 'deftrouter',
    protocol: 'openai-compatible',
    label: 'Deftrouter',
    baseUrl: 'https://api.deftrouter.com/v1/chat/completions',
    model: 'openai-gpt-5-4-mini',
    keyEnvs: ['DEFTROUTER_API_KEY'],
    requiresKey: true,
    explicitOnly: true,
    useCompletionLimit: true,
  },
  {
    id: 'ollama',
    protocol: 'openai-compatible',
    label: 'Local/OpenAI (ollama)',
    baseUrl: 'http://localhost:11434/v1/chat/completions',
    model: 'qwen2.5:3b',
  },
  {
    id: 'jev',
    protocol: 'jev',
    supportsChat: false,
    label: 'SystemOne (jev)',
    baseUrl: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
    keyEnvs: ['TYPESAFE_API_KEY', 'JEV_API_KEY'],
  },
];

export function createProviders(
  overrides?: Record<string, ProviderOverrideEntry>,
): LlmProvider[] {
  const defs = new Map<string, ProviderDefinition>(
    BUILTIN_PROVIDER_PRESETS.map((p) => [p.id, p]),
  );

  for (const [rawId, entry] of Object.entries(overrides || {})) {
    const id = rawId.trim().toLowerCase();
    if (!id || !entry || typeof entry !== 'object') continue;

    const preset = defs.get(id);
    // Configurações personalizadas preexistentes não herdam chaves dos novos serviços.
    const base = preset?.explicitOnly ? undefined : preset;
    const keyEnvs = entry.keyEnvs?.length
      ? entry.keyEnvs
      : entry.apiKeyEnv
        ? [entry.apiKeyEnv]
        : base?.keyEnvs;
    const merged: ProviderDefinition = {
      id,
      protocol: entry.protocol || base?.protocol || 'openai-compatible',
      label: entry.label || base?.label || id,
      baseUrl: entry.baseUrl || base?.baseUrl || '',
      model: entry.model || base?.model || '',
      chatModel: entry.chatModel ?? base?.chatModel,
      keyEnvs,
      urlEnvs: entry.urlEnvs ?? base?.urlEnvs,
      modelEnvs: entry.modelEnvs ?? base?.modelEnvs,
      requiresKey:
        entry.requiresKey ?? base?.requiresKey ?? Boolean(keyEnvs?.length),
      headers: entry.headers ?? base?.headers,
      supportsChat: entry.supportsChat ?? base?.supportsChat,
      useCompletionLimit: entry.useCompletionLimit ?? base?.useCompletionLimit,
    };
    if (merged.baseUrl && merged.model) defs.set(id, merged);
  }

  return Array.from(defs.values()).map((def) => new LlmProvider(def));
}

export { LlmProvider } from './llm-provider';
