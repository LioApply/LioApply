import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  assertSafeExternalUrl,
  detectBlockingGateFromHtml,
} from '../../utils/browser-security';
import { DEFAULT_USER_AGENT } from '../../utils/browser';
import { firstEnv } from '../../utils/env';
import { BUILTIN_PROVIDER_PRESETS } from '../classifier/providers';
import { BrowserHandoffService } from './browser-handoff.service';

interface ManagedSession {
  id: string;
  stagehand: any;
  headless: boolean;
  lastUsedAt: number;
  tempProfileDir?: string;
}

const SINGLETON_LOCK_FILES = [
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie',
] as const;

const PROFILE_IN_USE_RE =
  /exit code 21|code 21|profile.*in use|ProcessSingleton/i;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/**
 * Checks Chrome's `SingletonLock` symlink (`<host>-<pid>`).
 * Removes stale locks left by crashed processes; reports live ownership otherwise.
 */
export function cleanStaleProfileLocks(profileDir: string): {
  inUseByLiveProcess: boolean;
} {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let target: string | null = null;
  try {
    if (fs.lstatSync(lockPath).isSymbolicLink()) {
      target = fs.readlinkSync(lockPath);
    }
  } catch {
    // No lock symlink present
  }

  if (target) {
    const pidMatch = target.match(/-(\d+)$/);
    const pid = pidMatch ? Number(pidMatch[1]) : 0;
    if (pid > 0 && isProcessAlive(pid)) {
      return { inUseByLiveProcess: true };
    }
  }

  for (const lockFile of SINGLETON_LOCK_FILES) {
    fs.rmSync(path.join(profileDir, lockFile), { force: true });
  }
  return { inUseByLiveProcess: false };
}

const SESSION_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class StagehandBrowserService implements OnModuleDestroy {
  private readonly logger = new Logger(StagehandBrowserService.name);
  private readonly sessions = new Map<string, ManagedSession>();

  private readonly handoff: BrowserHandoffService;

  constructor(
    private readonly homeService: LioApplyHomeService,
    @Optional() handoffService?: BrowserHandoffService,
  ) {
    this.handoff = handoffService || new BrowserHandoffService();
  }

  async onModuleDestroy(): Promise<void> {
    await this.handoff.onModuleDestroy();
    await Promise.allSettled(
      Array.from(this.sessions.keys()).map((id) => this.closeSession(id)),
    );
  }

  /** Resolves native Stagehand model config or a universal ClientLLM adapter for OpenRouter/Ollama/fallbacks. */
  resolveStagehandModel():
    | { modelName: string; apiKey?: string }
    | { generate: (req: any) => Promise<any> }
    | undefined {
    const cfg = this.homeService.readConfig();
    if (cfg.browser.model) {
      return {
        modelName: cfg.browser.model,
        apiKey: firstEnv([
          'GEMINI_API_KEY',
          'GOOGLE_GENERATIVE_AI_API_KEY',
          'GROQ_API_KEY',
          'OPENAI_API_KEY',
        ]),
      };
    }

    const provider = cfg.ai.provider;
    if (provider === 'gemini') {
      const apiKey = firstEnv(['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']);
      if (apiKey) {
        return {
          modelName: `google/${cfg.ai.model || 'gemini-2.5-flash'}`,
          apiKey,
        };
      }
    }
    if (provider === 'groq') {
      const apiKey = firstEnv(['GROQ_API_KEY']);
      if (apiKey) {
        return {
          modelName: `groq/${cfg.ai.model || 'openai/gpt-oss-120b'}`,
          apiKey,
        };
      }
    }

    // OpenRouter, Ollama, or fallback when primary provider key is absent
    const openAiProvider =
      provider === 'openrouter' || provider === 'ollama'
        ? provider
        : firstEnv(['OPEN_ROUTER_API_KEY', 'OPENROUTER_API_KEY'])
          ? 'openrouter'
          : firstEnv(['GROQ_API_KEY'])
            ? 'groq'
            : firstEnv(['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'])
              ? 'gemini'
              : undefined;

    if (openAiProvider === 'gemini') {
      return {
        modelName: 'google/gemini-2.5-flash',
        apiKey: firstEnv(['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']),
      };
    }
    if (openAiProvider === 'groq') {
      return {
        modelName: 'groq/openai/gpt-oss-120b',
        apiKey: firstEnv(['GROQ_API_KEY']),
      };
    }
    if (openAiProvider === 'openrouter' || openAiProvider === 'ollama') {
      return this.createOpenAiClientLlm(
        openAiProvider,
        openAiProvider === provider ? cfg.ai.model : undefined,
      );
    }

    return undefined;
  }

  private createOpenAiClientLlm(
    provider: 'openrouter' | 'ollama',
    modelOverride?: string,
  ): { generate: (req: any) => Promise<any> } | undefined {
    const preset = BUILTIN_PROVIDER_PRESETS.find((p) => p.id === provider);
    if (!preset) return undefined;
    const apiKey = firstEnv(preset.keyEnvs || []);
    if (preset.requiresKey && !apiKey) return undefined;

    const baseUrl =
      provider === 'ollama' && process.env.OLLAMA_BASE_URL
        ? process.env.OLLAMA_BASE_URL
        : preset.baseUrl;
    const model = modelOverride || preset.model;

    return {
      generate: async (req: any) => {
        const flatten = (content: any): string => {
          if (typeof content === 'string') return content;
          if (Array.isArray(content)) {
            return content
              .map((c) => (c?.type === 'text' ? c.text : JSON.stringify(c)))
              .join('\n');
          }
          return content?.type === 'text' ? content.text : JSON.stringify(content);
        };

        const wantsJson =
          req.responseFormat?.type === 'json_schema' ||
          req.outputFormat === 'json_schema';
        const schema = req.responseFormat?.schema || req.schema;
        const messages: Array<{ role: string; content: string }> = [];
        if (req.systemPrompt) {
          messages.push({ role: 'system', content: String(req.systemPrompt) });
        }
        if (wantsJson && schema) {
          messages.push({
            role: 'system',
            content: `Return ONLY valid JSON matching this schema:\n${JSON.stringify(schema)}`,
          });
        }
        for (const m of req.messages || []) {
          messages.push({ role: m.role, content: flatten(m.content) });
        }

        const res = await fetch(baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({ model, temperature: 0, messages }),
          signal: AbortSignal.timeout(45000),
        });
        if (!res.ok) {
          throw new Error(`Stagehand ClientLLM (${provider}) HTTP ${res.status}: ${await res.text()}`);
        }
        const data = (await res.json()) as any;
        const text = String(data?.choices?.[0]?.message?.content || '').trim();

        if (wantsJson) {
          const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
          const firstBrace = cleaned.indexOf('{');
          const lastBrace = cleaned.lastIndexOf('}');
          const jsonText =
            firstBrace >= 0 && lastBrace > firstBrace
              ? cleaned.slice(firstBrace, lastBrace + 1)
              : cleaned;
          const parsed = JSON.parse(jsonText);
          return {
            role: 'assistant',
            content: { type: 'text', text: jsonText },
            outputFormat: 'json_schema',
            structuredContent: parsed,
          };
        }
        return {
          role: 'assistant',
          content: { type: 'text', text },
          outputFormat: 'text',
        };
      },
    };
  }

  async safeLogin(
    url = 'https://www.linkedin.com/login',
  ): Promise<{ sessionId: string; url: string; message: string }> {
    assertSafeExternalUrl(url);
    const session = await this.getOrCreateSession(undefined, { headless: false });
    const page = await this.getActivePage(session.stagehand);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const currentUrl = String((await page.url().catch(() => url)) || url);
    return {
      sessionId: session.id,
      url: currentUrl,
      message:
        'Navegador local aberto com perfil persistente. Faça o login manualmente na janela; suas credenciais nunca saem da sua máquina.',
    };
  }

  async navigate(
    url: string,
    sessionId?: string,
  ): Promise<{
    sessionId: string;
    url: string;
    title: string;
    blockedGate: string | null;
    handoffId?: string;
    handoffUrl?: string;
  }> {
    assertSafeExternalUrl(url);
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const currentUrl = String((await page.url().catch(() => url)) || url);
    const html = String(
      (await page
        .evaluate('document.documentElement.outerHTML')
        .catch(() => '')) || '',
    );
    const gate = detectBlockingGateFromHtml(html, currentUrl);
    const blockedGate = gate ? `${gate.type}: ${gate.reason}` : null;
    let handoffId: string | undefined;
    let handoffUrl: string | undefined;

    if (blockedGate) {
      const h = await this.handoff.createHandoff(page, blockedGate);
      handoffId = h.handoffId;
      handoffUrl = h.handoffUrl;
    }

    return {
      sessionId: session.id,
      url: currentUrl,
      title: String((await page.title().catch(() => '')) || ''),
      blockedGate,
      ...(handoffId ? { handoffId, handoffUrl } : {}),
    };
  }

  async resumeAfterHandoff(
    handoffId: string,
    sessionId?: string,
  ): Promise<{
    sessionId: string;
    url: string;
    title: string;
    blockedGate: string | null;
  }> {
    await this.handoff.releaseHandoff(handoffId);
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    const currentUrl = String((await page.url().catch(() => '')) || '');
    const html = String(
      (await page
        .evaluate('document.documentElement.outerHTML')
        .catch(() => '')) || '',
    );
    const gate = detectBlockingGateFromHtml(html, currentUrl);
    return {
      sessionId: session.id,
      url: currentUrl,
      title: String((await page.title().catch(() => '')) || ''),
      blockedGate: gate ? `${gate.type}: ${gate.reason}` : null,
    };
  }

  async extract(
    instruction: string,
    sessionId?: string,
  ): Promise<{ sessionId: string; data: unknown }> {
    const session = await this.getOrCreateSession(sessionId);
    const res = await session.stagehand.extract(instruction);
    return { sessionId: session.id, data: res?.data ?? res };
  }

  async observe(
    instruction?: string,
    sessionId?: string,
  ): Promise<{ sessionId: string; actions: unknown }> {
    const session = await this.getOrCreateSession(sessionId);
    const actions = await session.stagehand.observe(instruction);
    return { sessionId: session.id, actions };
  }

  async act(
    instruction: string,
    sessionId?: string,
  ): Promise<{ sessionId: string; result: unknown }> {
    const session = await this.getOrCreateSession(sessionId);
    const result = await session.stagehand.act(instruction);
    return { sessionId: session.id, result };
  }

  async uploadFile(
    filePath: string,
    selector = 'input[type="file"]',
    sessionId?: string,
  ): Promise<{ sessionId: string; uploaded: string }> {
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    await page.locator(selector).setInputFiles(filePath);
    return { sessionId: session.id, uploaded: path.basename(filePath) };
  }

  async screenshot(
    fileName?: string,
    sessionId?: string,
  ): Promise<{ sessionId: string; path: string }> {
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    const paths = this.homeService.ensureInitialized();
    const outPath = path.join(
      paths.resultsDir,
      fileName || `browser-${Date.now()}.png`,
    );
    const bytes = await page.screenshot();
    fs.writeFileSync(outPath, bytes);
    return { sessionId: session.id, path: outPath };
  }

  async closeSession(sessionId?: string): Promise<{ closed: boolean }> {
    const targetId =
      sessionId || Array.from(this.sessions.keys()).at(-1) || '';
    const session = this.sessions.get(targetId);
    if (!session) return { closed: false };
    this.sessions.delete(targetId);
    await session.stagehand.close().catch((err: unknown) => {
      this.logger.warn(
        `Erro ao fechar Stagehand (${targetId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (session.tempProfileDir) {
      fs.rmSync(session.tempProfileDir, { recursive: true, force: true });
    }
    return { closed: true };
  }

  protected async createStagehandInstance(overrides?: {
    headless?: boolean;
  }): Promise<any> {
    const { Stagehand, localBrowser } = await import('@browserbasehq/stagehand');
    const cfg = this.homeService.readConfig();
    const paths = this.homeService.ensureInitialized();
    const model = this.resolveStagehandModel();
    if (!model) {
      throw new Error(
        'Nenhum LLM configurado para o Stagehand. Execute /provider ou defina GROQ_API_KEY, GEMINI_API_KEY ou OPEN_ROUTER_API_KEY.',
      );
    }
    const headless = overrides?.headless ?? cfg.browser.headless ?? true;
    const userDataDir = cfg.browser.userDataDir || paths.browserProfileDir;

    const launchWithProfile = async (profileDir: string) =>
      Stagehand.create({
        browser: await localBrowser.launch({
          headless,
          userDataDir: profileDir,
          locale: 'pt-BR',
          args: [
            '--disable-blink-features=AutomationControlled',
            `--user-agent=${DEFAULT_USER_AGENT}`,
          ],
        }),
        ...(model ? { model: model as any } : {}),
      });

    const launchTempProfile = async (reason: string) => {
      const tempProfileDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'lioapply-browser-'),
      );
      this.logger.warn(
        `Perfil ${userDataDir} indisponível (${reason}). Usando perfil temporário isolado: ${tempProfileDir}`,
      );
      try {
        const stagehand = await launchWithProfile(tempProfileDir);
        return { stagehand, tempProfileDir };
      } catch (err) {
        fs.rmSync(tempProfileDir, { recursive: true, force: true });
        throw err;
      }
    };

    const { inUseByLiveProcess } = cleanStaleProfileLocks(userDataDir);
    if (inUseByLiveProcess) {
      return launchTempProfile('em uso por outro processo');
    }

    try {
      const stagehand = await launchWithProfile(userDataDir);
      return { stagehand };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (PROFILE_IN_USE_RE.test(msg)) {
        return launchTempProfile('exit code 21 / perfil bloqueado');
      }
      throw err;
    }
  }

  private async getOrCreateSession(
    sessionId?: string,
    overrides?: { headless?: boolean },
  ): Promise<ManagedSession> {
    await this.pruneExpiredSessions();
    const desiredHeadless =
      overrides?.headless ?? this.homeService.readConfig().browser.headless ?? true;

    // A single StagehandBrowserService shares one userDataDir: reuse the active session even if the LLM passes a new sessionId.
    const targetId =
      sessionId && this.sessions.has(sessionId)
        ? sessionId
        : this.sessions.size > 0
          ? Array.from(this.sessions.keys()).at(-1)
          : undefined;
    if (targetId && this.sessions.has(targetId)) {
      const existing = this.sessions.get(targetId)!;
      if (existing.headless === desiredHeadless) {
        existing.lastUsedAt = Date.now();
        return existing;
      }
      await this.closeSession(targetId);
      await new Promise((r) => setTimeout(r, 500));
      const profileDir =
        this.homeService.readConfig().browser.userDataDir ||
        this.homeService.getPaths().browserProfileDir;
      cleanStaleProfileLocks(profileDir);
    }

    const id = sessionId || crypto.randomUUID().slice(0, 8);
    const created = (await this.createStagehandInstance({
      headless: desiredHeadless,
    })) as { stagehand?: any; tempProfileDir?: string };
    const stagehand = created?.stagehand ?? created;
    const tempProfileDir = created?.stagehand
      ? created.tempProfileDir
      : undefined;
    const session: ManagedSession = {
      id,
      stagehand,
      headless: desiredHeadless,
      lastUsedAt: Date.now(),
      ...(tempProfileDir ? { tempProfileDir } : {}),
    };
    this.sessions.set(id, session);
    return session;
  }

  private async getActivePage(stagehand: any): Promise<any> {
    const pages = await stagehand.browser.context.pages();
    if (pages?.length) return pages[0];
    return stagehand.browser.context.newPage();
  }

  private async pruneExpiredSessions(): Promise<void> {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.lastUsedAt > SESSION_TTL_MS) {
        await this.closeSession(id);
      }
    }
  }
}
