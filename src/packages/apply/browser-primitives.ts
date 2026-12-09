import * as cheerio from 'cheerio';
import type { Page } from 'playwright';
import {
  BlockingGateInfo,
  FieldFillAction,
  FormFieldSnapshot,
  PageInspectionSnapshot,
} from '../../interfaces/apply/apply.interface';
import { collapseSpaces } from '../../utils/text';

const INTERNAL_HOSTS = new Set(['localhost', '0.0.0.0', 'postgres', 'evolution-api', 'evolution_api', 'webhook', 'api']);
const PRIVATE_IP_RE = /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|::1$|fc00:|fd00:|fe80:)/i;
const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password']);
const SUBMIT_TEXT_RE = /\b(submit|apply|send application|enviar candidatura|candidatar|finalizar)\b/i;

const esc = (val: string): string => val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** Anti-SSRF guard: rejects non-HTTP(S) protocols and localhost / private / cloud-metadata addresses. */
export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`URL inválida para AutoApply: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido (${parsed.protocol}): use apenas http:// ou https://.`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || INTERNAL_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.internal') || PRIVATE_IP_RE.test(host)) {
    throw new Error(`Navegação bloqueada por política anti-SSRF para host interno/privado: "${host}".`);
  }
  return parsed;
}

/** Detects CAPTCHAs, anti-bot gates, login walls, or 2FA screens without attempting any bypass. */
export function detectBlockingGateFromHtml(html: string, currentUrl: string): BlockingGateInfo | undefined {
  const $ = cheerio.load(html);
  const hasCaptcha =
    $('.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], [data-sitekey]').length > 0 ||
    /\/sorry\/index/i.test(currentUrl) ||
    /\b(verify you are human|complete the security check|confirme que voc[eê] [eé] humano)\b/i.test($.text());
  if (hasCaptcha) {
    return { type: 'captcha', reason: 'CAPTCHA ou verificação anti-bot detectada na página. O fluxo foi interrompido com segurança.' };
  }

  const bodyText = collapseSpaces($('body').text());
  if (/\b(two[- ]factor|2fa|verification code|c[oó]digo de verifica[cç][aã]o|autentica[cç][aã]o em duas etapas)\b/i.test(bodyText) && $('input').length <= 3) {
    return { type: 'two_factor', reason: 'Tela de código 2FA/verificação detectada. Conclua a autenticação manualmente.' };
  }

  const hasPassword = $('input[type="password"]').length > 0 && $('input[type="file"]').length === 0;
  const isAuthForm = /\/(login|signin|sign-in|auth|uas\/login)\b/i.test(currentUrl) && $('form input').length <= 4;
  if (hasPassword || isAuthForm) {
    return { type: 'login_required', reason: 'A vaga exige login na plataforma antes de abrir o formulário de candidatura.' };
  }
  return undefined;
}

/** Pure HTML form inspector producing a compact, LLM-ready `PageInspectionSnapshot`. */
export function extractFormSnapshotFromHtml(html: string, requestedUrl: string, finalUrl = requestedUrl): PageInspectionSnapshot {
  assertSafeExternalUrl(finalUrl);
  const $ = cheerio.load(html);
  const title = collapseSpaces($('title').first().text() || $('h1').first().text() || 'Formulário de Vaga');
  const blockingGate = detectBlockingGateFromHtml(html, finalUrl);
  if (blockingGate) return { url: requestedUrl, finalUrl, title, fields: [], blockingGate };

  const fields: FormFieldSnapshot[] = [];
  const usedSelectors = new Set<string>();

  $('input, textarea, select').each((idx, el) => {
    const tag = el.tagName.toLowerCase() as 'input' | 'textarea' | 'select';
    const $el = $(el);
    const type = (tag === 'input' ? ($el.attr('type') || 'text').toLowerCase() : tag).trim();
    if (SKIP_TYPES.has(type) || $el.attr('disabled') !== undefined || $el.attr('aria-hidden') === 'true') return;

    const [id, name, ariaLabel, placeholder] = ['id', 'name', 'aria-label', 'placeholder'].map((a) => $el.attr(a)?.trim());
    const selector = id
      ? /^[a-zA-Z][\w:-]*$/.test(id) && !usedSelectors.has(`#${esc(id)}`)
        ? `#${id}`
        : `[id="${esc(id)}"]`
      : name
        ? `${tag}[name="${esc(name)}"]`
        : ariaLabel
          ? `${tag}[aria-label="${esc(ariaLabel)}"]`
          : placeholder
            ? `${tag}[placeholder="${esc(placeholder)}"]`
            : '';
    if (!selector || usedSelectors.has(selector)) return;
    usedSelectors.add(selector);

    const rawLabel =
      (id ? collapseSpaces($(`label[for="${esc(id)}"]`).first().text()) : '') ||
      collapseSpaces($el.closest('label').clone().children('input,textarea,select').remove().end().text()) ||
      ariaLabel ||
      collapseSpaces($el.closest('.field, .form-group, .application-question, div').find('label').first().text()) ||
      placeholder ||
      name ||
      id ||
      `field_${idx}`;

    const required = $el.attr('required') !== undefined || $el.attr('aria-required') === 'true' || /\*\s*$/.test(rawLabel);
    const options =
      tag === 'select'
        ? $el.find('option').map((_, opt) => collapseSpaces($(opt).text())).get().filter(Boolean).slice(0, 25)
        : undefined;

    fields.push({
      ref: `f${fields.length + 1}`,
      selector,
      tag,
      type,
      label: rawLabel.replace(/\s*\*\s*$/, '').trim() || rawLabel,
      ...(name ? { name } : {}),
      required,
      ...(options?.length ? { options } : {}),
    });
  });

  let submitButtonSelector: string | undefined;
  let submitButtonLabel: string | undefined;
  $('button[type="submit"], input[type="submit"], button').each((_, btn) => {
    if (submitButtonSelector) return;
    const $btn = $(btn);
    const text = collapseSpaces($btn.text() || $btn.attr('value') || '');
    const isSubmitAttr = ($btn.attr('type') || '').toLowerCase() === 'submit';
    if (!isSubmitAttr && !SUBMIT_TEXT_RE.test(text)) return;
    const id = $btn.attr('id')?.trim();
    submitButtonSelector = id
      ? `[id="${esc(id)}"]`
      : isSubmitAttr
        ? `${btn.tagName.toLowerCase()}[type="submit"]`
        : `button:has-text("${esc(text.slice(0, 40))}")`;
    submitButtonLabel = text || 'Submit';
  });

  return { url: requestedUrl, finalUrl, title, fields, submitButtonSelector, submitButtonLabel };
}

/** Navigates/reveals an ATS application form on a live Playwright Page and returns its snapshot. */
export async function inspectApplicationForm(page: Page, requestedUrl: string): Promise<PageInspectionSnapshot> {
  assertSafeExternalUrl(requestedUrl);
  await page.goto(requestedUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
  assertSafeExternalUrl(page.url());

  const snapshot = extractFormSnapshotFromHtml(await page.content(), requestedUrl, page.url());
  if (snapshot.blockingGate || snapshot.fields.length >= 2) return snapshot;

  const trigger = page.locator('a:has-text("Apply"), button:has-text("Apply"), a:has-text("Candidatar"), button:has-text("Candidatar")').first();
  if ((await trigger.count().catch(() => 0)) > 0) {
    await trigger.click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => undefined);
    assertSafeExternalUrl(page.url());
    return extractFormSnapshotFromHtml(await page.content(), requestedUrl, page.url());
  }
  return snapshot;
}

/** Fills form actions and attaches CV PDF on a live Playwright Page without clicking submit. */
export async function applyActionsToPage(page: Page, actions: FieldFillAction[], cvPdfPath?: string): Promise<void> {
  for (const action of actions) {
    const loc = page.locator(action.selector).first();
    if (action.kind === 'file') {
      const file = cvPdfPath || action.value;
      if (file) await loc.setInputFiles(file, { timeout: 10000 });
    } else if (action.kind === 'select') {
      await loc.selectOption({ label: action.value }, { timeout: 5000 }).catch(() => loc.selectOption(action.value, { timeout: 5000 }));
    } else if (action.kind === 'checkbox') {
      if (action.value === 'true') await loc.check({ timeout: 5000 });
    } else {
      await loc.fill(action.value, { timeout: 5000 });
    }
  }
}

/** Submits a filled form and captures an evidence PNG screenshot buffer. */
export async function submitApplicationPage(page: Page, submitButtonSelector: string): Promise<Buffer> {
  await page.locator(submitButtonSelector).first().click({ timeout: 10000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 12000 }).catch(() => undefined);
  return Buffer.from(await page.screenshot({ fullPage: false }));
}
