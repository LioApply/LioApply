import { type Browser, type BrowserContext, type Page, chromium } from 'playwright';
import { addExtra } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';

export const CHROMIUM_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-blink-features=AutomationControlled',
];

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BLOCKED_RESOURCE_TYPES = ['image', 'media', 'font'];

const stealthChromium = addExtra(chromium);
stealthChromium.use(StealthPlugin());

export function isStealthEnabled(): boolean {
  return (process.env.PLAYWRIGHT_STEALTH || 'true').trim().toLowerCase() !== 'false';
}

/** Hides the webdriver flag and optionally aborts heavy resources (images/media/fonts) to speed up scraping. */
export async function applyLightweightStealth(
  context: BrowserContext,
  options?: { blockHeavyResources?: boolean },
): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  if (options?.blockHeavyResources !== false) {
    await context.route('**/*', (route) =>
      BLOCKED_RESOURCE_TYPES.includes(route.request().resourceType()) ? route.abort() : route.continue(),
    );
  }
}

/** Launches a headless Chromium with playwright-extra stealth plugin honoring `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. */
export const launchChromium = (options?: { stealth?: boolean }): Promise<Browser> => {
  const useStealth = options?.stealth ?? isStealthEnabled();
  const launcher = useStealth ? stealthChromium : chromium;
  return launcher.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: CHROMIUM_ARGS,
  });
};

/** Runs `fn` inside a fresh stealth Chromium context + page and guarantees `browser.close()`. */
export async function withBrowserPage<T>(
  fn: (page: Page) => Promise<T>,
  options?: { blockHeavyResources?: boolean; viewport?: { width: number; height: number } },
): Promise<T> {
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({
      userAgent: DEFAULT_USER_AGENT,
      viewport: options?.viewport ?? { width: 1366, height: 900 },
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
    });
    await applyLightweightStealth(context, { blockHeavyResources: options?.blockHeavyResources });
    return await fn(await context.newPage());
  } finally {
    await browser.close().catch(() => undefined);
  }
}
