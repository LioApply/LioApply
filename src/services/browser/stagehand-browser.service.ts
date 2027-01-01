import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  assertSafeExternalUrl,
  detectBlockingGateFromHtml,
  extractCleanPageSnapshot,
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

const execFileAsync = promisify(execFile);

const PROFILE_IN_USE_RE =
  /exit code 21|code 21|profile.*in use|ProcessSingleton/i;

export const MISSING_LINUX_DEPS_RE =
  /error while loading shared libraries|lib(?:nspr4|nss3|atk|gbm|asound|xkbcommon|drm|cups|dbus)|Host system is missing dependencies/i;

export function isChromiumAutoInstallDisabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const skipLio = (env.LIOAPPLY_SKIP_BROWSER_DOWNLOAD || '')
    .trim()
    .toLowerCase();
  const skipPw = (env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD || '')
    .trim()
    .toLowerCase();
  return (
    skipLio === '1' ||
    skipLio === 'true' ||
    skipPw === '1' ||
    skipPw === 'true'
  );
}

export function formatBrowserLaunchError(
  err: unknown,
  platform: NodeJS.Platform = process.platform,
): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (platform === 'linux' && MISSING_LINUX_DEPS_RE.test(message)) {
    return new Error(
      `Dependências de sistema do Chromium ausentes no Linux. Execute \`npx playwright install-deps chromium\` e tente novamente. Detalhe: ${message}`,
    );
  }
  return err instanceof Error ? err : new Error(message);
}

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
const MAX_FALLBACK_TEXT_CHARS = 8000;
const MIN_SCOPED_TEXT_CHARS = 80;

const MAIN_CONTENT_SELECTORS = [
  'main',
  '[role="main"]',
  '.jobs-search-results-list',
  '.jobs-search__results-list',
  '.scaffold-layout__list',
  '.jobs-details__main-content',
  '.job-view-layout',
  '#mosaic-provider-jobcards',
  '[data-testid="job-list"]',
  '[data-testid="job-search-results"]',
  '.job-listings',
  '.jobs-list',
  '#job-details',
  'article',
] as const;

const NOISE_IGNORE_SELECTORS = [
  'header',
  'footer',
  'nav',
  'aside',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '.msg-overlay-list-bubble',
] as const;

function isEmptyExtraction(data: unknown): boolean {
  if (data === null || data === undefined) return true;
  if (typeof data === 'string') return data.trim().length === 0;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return true;
    if (keys.length === 1 && keys[0] === 'extraction') {
      const value = record.extraction;
      return typeof value !== 'string' || value.trim().length === 0;
    }
  }
  return false;
}

@Injectable()
export class StagehandBrowserService implements OnModuleDestroy {
  private readonly logger = new Logger(StagehandBrowserService.name);
  private readonly sessions = new Map<string, ManagedSession>();
  private chromiumInstallPromise: Promise<string | undefined> | null = null;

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

    if (provider === 'openai') {
      const preset = BUILTIN_PROVIDER_PRESETS.find((p) => p.id === provider);
      const apiKey = firstEnv(preset?.keyEnvs);
      if (!preset || !apiKey) return undefined;
      return { modelName: `openai/${cfg.ai.model || preset.model}`, apiKey };
    }
    if (provider === 'deftrouter') {
      return this.createOpenAiClientLlm(provider, cfg.ai.model);
    }

    // OpenRouter, NVIDIA NIM, Ollama, or fallback when primary provider key is absent
    const openAiProvider =
      provider === 'openrouter' ||
      provider === 'nvidia' ||
      provider === 'ollama'
        ? provider
        : firstEnv(['OPEN_ROUTER_API_KEY', 'OPENROUTER_API_KEY'])
          ? 'openrouter'
          : firstEnv(['NVIDIA_API_KEY'])
            ? 'nvidia'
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
    if (
      openAiProvider === 'openrouter' ||
      openAiProvider === 'nvidia' ||
      openAiProvider === 'ollama'
    ) {
      return this.createOpenAiClientLlm(
        openAiProvider,
        openAiProvider === provider ? cfg.ai.model : undefined,
      );
    }

    return undefined;
  }

  private createOpenAiClientLlm(
    provider: 'openrouter' | 'nvidia' | 'ollama' | 'deftrouter',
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
          body: JSON.stringify({
            model,
            ...(preset.useCompletionLimit ? {} : { temperature: 0 }),
            messages,
          }),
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
    if (typeof page.waitForLoadState === 'function') {
      await page.waitForLoadState('networkidle', 5000).catch(() => undefined);
    }
    await this.dismissSoftOverlays(page);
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
    if (typeof page.waitForLoadState === 'function') {
      await page.waitForLoadState('networkidle', 5000).catch(() => undefined);
    }
    await this.dismissSoftOverlays(page);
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
      const h = await this.handoff.createHandoff(async () => {
        session.lastUsedAt = Date.now();
        return this.getActivePage(session.stagehand);
      }, blockedGate);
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

  private async resolveExtractionScope(
    page: any,
    explicitSelector?: string,
  ): Promise<{
    locator?: any;
    ignoreLocators?: any[];
    scopedSelector?: string;
  }> {
    if (typeof page?.locator !== 'function') {
      return {};
    }

    const trimmed = explicitSelector?.trim();
    if (trimmed) {
      return {
        locator: page.locator(trimmed),
        scopedSelector: trimmed,
      };
    }

    const script = `(() => {
      const mainSelectors = ${JSON.stringify(MAIN_CONTENT_SELECTORS)};
      const noiseSelectors = ${JSON.stringify(NOISE_IGNORE_SELECTORS)};
      const minChars = ${MIN_SCOPED_TEXT_CHARS};
      let mainSelector = null;
      let mainEl = null;
      for (const sel of mainSelectors) {
        const matches = document.querySelectorAll(sel);
        if (matches.length === 1) {
          const el = matches[0];
          const textLen = ((el && el.innerText) || '').trim().length;
          if (textLen >= minChars) {
            mainSelector = sel;
            mainEl = el;
            break;
          }
        }
      }
      const matchedNoise = [];
      for (const sel of noiseSelectors) {
        const matches = document.querySelectorAll(sel);
        if (matches.length === 1) {
          const el = matches[0];
          if (!mainEl || (el !== mainEl && !el.contains(mainEl))) {
            matchedNoise.push(sel);
          }
        }
      }
      return { mainSelector, noiseSelectors: matchedNoise };
    })()`;

    const detected = (await page.evaluate(script).catch(() => null)) as {
      mainSelector?: string | null;
      noiseSelectors?: string[];
    } | null;

    if (!detected) return {};

    const mainSelector =
      typeof detected.mainSelector === 'string' && detected.mainSelector.trim()
        ? detected.mainSelector.trim()
        : undefined;
    const noiseSelectors = Array.isArray(detected.noiseSelectors)
      ? detected.noiseSelectors.filter(
          (s): s is string => typeof s === 'string' && s.trim().length > 0,
        )
      : [];

    return {
      ...(mainSelector
        ? { locator: page.locator(mainSelector), scopedSelector: mainSelector }
        : {}),
      ...(noiseSelectors.length > 0
        ? { ignoreLocators: noiseSelectors.map((s) => page.locator(s)) }
        : {}),
    };
  }

  private async dismissSoftOverlays(page: any): Promise<number> {
    if (typeof page?.evaluate !== 'function') return 0;
    const script = `(() => {
      const containerSel = '[role="dialog"], [aria-modal="true"], [class*="cookie"], [id*="cookie"], [class*="consent"], [class*="modal"]';
      const dismissRe = /^(dismiss|close|fechar|agora n[aã]o|not now|aceitar|accept|accept all|entendi|ok|continuar sem login|skip)$/i;
      let clicked = 0;
      const containers = document.querySelectorAll(containerSel);
      for (const c of containers) {
        if (clicked >= 3) break;
        const buttons = c.querySelectorAll('button, [role="button"], a[role="button"]');
        for (const btn of buttons) {
          if (clicked >= 3) break;
          const label = ((btn.getAttribute('aria-label') || '') + '').trim();
          const text = ((btn.innerText || btn.textContent || '') + '').trim();
          if ((label && dismissRe.test(label)) || (text && dismissRe.test(text))) {
            if (typeof btn.click === 'function' && btn.offsetParent !== null) {
              btn.click();
              clicked += 1;
              break;
            }
          }
        }
      }
      return clicked;
    })()`;
    const result = await page.evaluate(script).catch(() => 0);
    return typeof result === 'number' ? result : 0;
  }

  async extract(
    instruction: string,
    sessionId?: string,
    selector?: string,
    mode: 'fast' | 'llm' = 'fast',
  ): Promise<{
    sessionId: string;
    url: string;
    title: string;
    data: unknown;
    mode?: 'fast' | 'llm';
    scopedSelector?: string;
    fallbackText?: string;
    blockedGate?: string;
  }> {
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    const url = String((await page.url().catch(() => '')) || '');
    const title = String((await page.title().catch(() => '')) || '');

    if (mode !== 'llm') {
      await this.dismissSoftOverlays(page);
      const rawHtml = await page
        .evaluate('document.documentElement?.outerHTML || ""')
        .catch(() => '');
      if (typeof rawHtml === 'string' && rawHtml.trim().length > 0) {
        const snapshot = extractCleanPageSnapshot(
          rawHtml,
          url || 'https://example.com',
          selector?.trim() || undefined,
          7000,
        );
        if (snapshot.text.length >= 120) {
          return {
            sessionId: session.id,
            url,
            title,
            data: { text: snapshot.text, links: snapshot.links },
            mode: 'fast',
            ...(snapshot.scopedSelector
              ? { scopedSelector: snapshot.scopedSelector }
              : {}),
          };
        }
      }
    }

    const scope = await this.resolveExtractionScope(page, selector);
    const extractOptions = {
      page,
      ...(scope.locator ? { locator: scope.locator } : {}),
      ...(scope.ignoreLocators?.length
        ? { ignoreLocators: scope.ignoreLocators }
        : {}),
    };
    const res = await session.stagehand.extract(instruction, extractOptions);
    const data = res?.data ?? res;

    let fallbackText: string | undefined;
    let blockedGate: string | undefined;

    if (isEmptyExtraction(data)) {
      const textExpr = scope.scopedSelector
        ? `(document.querySelector(${JSON.stringify(scope.scopedSelector)})?.innerText || document.body?.innerText || "")`
        : 'document.body?.innerText || ""';
      const rawText = String(
        (await page.evaluate(textExpr).catch(() => '')) || '',
      );
      const normalized = rawText.replace(/\s+/g, ' ').trim();
      if (normalized) {
        fallbackText = normalized.slice(0, MAX_FALLBACK_TEXT_CHARS);
      }

      const html = String(
        (await page
          .evaluate('document.documentElement?.outerHTML || ""')
          .catch(() => '')) || '',
      );
      const gate = detectBlockingGateFromHtml(html, url);
      if (gate) {
        blockedGate = `${gate.type}: ${gate.reason}`;
      }
    }

    return {
      sessionId: session.id,
      url,
      title,
      data,
      mode: 'llm',
      ...(scope.scopedSelector ? { scopedSelector: scope.scopedSelector } : {}),
      ...(fallbackText ? { fallbackText } : {}),
      ...(blockedGate ? { blockedGate } : {}),
    };
  }

  async observe(
    instruction?: string,
    sessionId?: string,
    selector?: string,
  ): Promise<{ sessionId: string; actions: unknown }> {
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    const scope = await this.resolveExtractionScope(page, selector);
    const observeOptions = {
      page,
      ...(scope.locator ? { locator: scope.locator } : {}),
      ...(scope.ignoreLocators?.length
        ? { ignoreLocators: scope.ignoreLocators }
        : {}),
    };
    const actions = await session.stagehand.observe(instruction, observeOptions);
    return { sessionId: session.id, actions };
  }

  async act(
    instruction: string,
    sessionId?: string,
  ): Promise<{ sessionId: string; result: unknown }> {
    const session = await this.getOrCreateSession(sessionId);
    const page = await this.getActivePage(session.stagehand);
    const result = await session.stagehand.act(instruction, { page });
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

  protected resolveChromiumExecutable(): string | undefined {
    const envPath = (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '').trim();
    if (envPath && fs.existsSync(envPath)) {
      return envPath;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { chromium } = require('playwright');
      const exe = chromium?.executablePath?.();
      if (typeof exe === 'string' && exe && fs.existsSync(exe)) {
        return exe;
      }
    } catch {
      // Playwright executable unavailable
    }

    return undefined;
  }

  protected async installPlaywrightChromium(): Promise<string | undefined> {
    try {
      const playwrightCli = require.resolve('playwright/cli');
      this.logger.log(
        '⬇️ Chromium do Playwright não encontrado; instalando automaticamente...',
      );
      await execFileAsync(
        process.execPath,
        [playwrightCli, 'install', 'chromium'],
        { timeout: 5 * 60 * 1000 },
      );
      this.logger.log('✅ Chromium instalado com sucesso.');
      return this.resolveChromiumExecutable();
    } catch (err) {
      this.logger.warn(
        `Falha ao instalar Chromium automaticamente (${err instanceof Error ? err.message : String(err)}). Execute \`npx playwright install chromium\` manualmente se necessário.`,
      );
      return undefined;
    }
  }

  async ensureChromiumExecutable(): Promise<string | undefined> {
    const existing = this.resolveChromiumExecutable();
    if (existing) {
      return existing;
    }

    if (isChromiumAutoInstallDisabled()) {
      return undefined;
    }

    if (!this.chromiumInstallPromise) {
      this.chromiumInstallPromise = this.installPlaywrightChromium().finally(
        () => {
          this.chromiumInstallPromise = null;
        },
      );
    }

    return this.chromiumInstallPromise;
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
        'Nenhum LLM configurado para o Stagehand. Execute /provider ou defina GROQ_API_KEY, GEMINI_API_KEY, OPEN_ROUTER_API_KEY ou NVIDIA_API_KEY.',
      );
    }
    const headless = overrides?.headless ?? cfg.browser.headless ?? true;
    const userDataDir = cfg.browser.userDataDir || paths.browserProfileDir;
    const executablePath = await this.ensureChromiumExecutable();

    const launchWithProfile = async (profileDir: string) =>
      Stagehand.create({
        browser: await localBrowser.launch({
          headless,
          userDataDir: profileDir,
          locale: 'pt-BR',
          ...(executablePath ? { executablePath } : {}),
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
        throw formatBrowserLaunchError(err);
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
      throw formatBrowserLaunchError(err);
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
    const ctx = stagehand.browser?.context;
    if (typeof ctx?.activePage === 'function') {
      const active = await ctx.activePage().catch(() => null);
      if (active) return active;
    }
    const pages = await ctx.pages();
    const page = pages?.length ? pages[pages.length - 1] : await ctx.newPage();
    if (typeof ctx?.setActivePage === 'function') {
      await ctx.setActivePage(page).catch(() => undefined);
    }
    return page;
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
