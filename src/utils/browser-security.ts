import * as cheerio from 'cheerio';
import { BlockingGateInfo } from '../interfaces/apply/apply.interface';
import { collapseSpaces } from './text';

const INTERNAL_HOSTS = new Set([
  'localhost',
  '0.0.0.0',
  'postgres',
  'evolution-api',
  'evolution_api',
  'webhook',
  'api',
]);
const PRIVATE_IP_RE =
  /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|::1$|fc00:|fd00:|fe80:)/i;

/** Anti-SSRF guard: rejects non-HTTP(S) protocols and localhost / private / cloud-metadata addresses. */
export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`URL inválida para AutoApply: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Protocolo não permitido (${parsed.protocol}): use apenas http:// ou https://.`,
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    INTERNAL_HOSTS.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    PRIVATE_IP_RE.test(host)
  ) {
    throw new Error(
      `Navegação bloqueada por política anti-SSRF para host interno/privado: "${host}".`,
    );
  }
  return parsed;
}

const PUBLIC_CONTENT_SELECTORS =
  'main, [role="main"], article, .jobs-search-results-list, .jobs-search__results-list, #mosaic-provider-jobcards';
const NOISE_SELECTORS =
  'script, style, noscript, svg, iframe, nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="dialog"], [aria-modal="true"], [hidden], [aria-hidden="true"]';
const SOFT_MODAL_SELECTORS =
  '[hidden], [aria-hidden="true"], [role="dialog"], [aria-modal="true"], .modal, .artdeco-modal';
const AUTH_URL_RE =
  /\/(login|signin|sign-in|auth|uas\/login|authwall|checkpoint)\b/i;

function hasSubstantialPublicContent($: cheerio.CheerioAPI): boolean {
  const clone = cheerio.load($.html());
  clone(NOISE_SELECTORS).remove();
  clone('.modal, .artdeco-modal').remove();
  const container = clone(PUBLIC_CONTENT_SELECTORS).first();
  const target = container.length > 0 ? container : clone('body');
  const textLen = collapseSpaces(target.text()).length;
  if (textLen >= 400) return true;
  const meaningfulLinks = target
    .find('a[href]')
    .toArray()
    .filter((el) => collapseSpaces(clone(el).text()).length >= 10).length;
  return meaningfulLinks >= 3;
}

/** Detects CAPTCHAs, anti-bot gates, login walls, or 2FA screens without attempting any bypass. */
export function detectBlockingGateFromHtml(
  html: string,
  currentUrl: string,
): BlockingGateInfo | undefined {
  const $ = cheerio.load(html);
  const publicContent = hasSubstantialPublicContent($);

  const visibleText = (() => {
    const clone = cheerio.load($.html());
    clone('script, style, noscript, svg').remove();
    return collapseSpaces(clone('body').text());
  })();

  const hasExplicitChallenge =
    /\/sorry(?:\/|$)/i.test(currentUrl) ||
    $('.cf-turnstile, iframe[src*="challenges.cloudflare.com"]').length > 0 ||
    /\b(verify you are human|complete the security check|confirme que voc[eê] [eé] humano|unusual traffic|tr[áa]fego incomum|n[ãa]o sou um rob[ôo]|i'?m not a robot)\b/i.test(
      visibleText,
    );

  const hasVisibleCaptchaWidget =
    $(
      '.g-recaptcha, .h-captcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], [data-sitekey]',
    )
      .toArray()
      .filter((el) => {
        const node = $(el);
        const cls = (node.attr('class') || '').toLowerCase();
        const size = (node.attr('data-size') || '').toLowerCase();
        const src = (node.attr('src') || '').toLowerCase();
        if (cls.includes('grecaptcha-badge')) return false;
        if (size === 'invisible' || src.includes('size=invisible')) return false;
        return node.closest('.grecaptcha-badge, [hidden], [aria-hidden="true"]')
          .length === 0;
      }).length > 0;

  if (hasExplicitChallenge || (hasVisibleCaptchaWidget && !publicContent)) {
    return {
      type: 'captcha',
      reason:
        'CAPTCHA ou verificação anti-bot detectada na página. O fluxo foi interrompido com segurança.',
    };
  }

  if (
    /\b(two[- ]factor|2fa|verification code|c[oó]digo de verifica[cç][aã]o|autentica[cç][aã]o em duas etapas)\b/i.test(
      visibleText,
    ) &&
    $('input').length <= 3
  ) {
    return {
      type: 'two_factor',
      reason:
        'Tela de código 2FA/verificação detectada. Conclua a autenticação manualmente.',
    };
  }

  const isAuthUrl = AUTH_URL_RE.test(currentUrl);
  if (
    isAuthUrl &&
    ($('form input').length <= 6 || $('input[type="password"]').length > 0)
  ) {
    return {
      type: 'login_required',
      reason:
        'A vaga exige login na plataforma antes de abrir o formulário de candidatura.',
    };
  }

  const hasVisiblePasswordOutsideModal =
    $('input[type="password"]')
      .toArray()
      .some((el) => {
        const node = $(el);
        const style = (node.attr('style') || '').toLowerCase();
        if (style.includes('display:none') || style.includes('display: none')) {
          return false;
        }
        return node.closest(SOFT_MODAL_SELECTORS).length === 0;
      }) && $('input[type="file"]').length === 0;

  if (hasVisiblePasswordOutsideModal && !publicContent) {
    return {
      type: 'login_required',
      reason:
        'A vaga exige login na plataforma antes de abrir o formulário de candidatura.',
    };
  }
  return undefined;
}

export interface CleanPageSnapshot {
  text: string;
  links: Array<{ text: string; href: string }>;
  scopedSelector?: string;
}

/**
 * Strips universal page noise (nav, header, footer, scripts, svgs, hidden/modal overlays)
 * and extracts compact text + deduplicated absolute links without calling an LLM.
 */
export function extractCleanPageSnapshot(
  html: string,
  baseUrl: string,
  selector?: string,
  maxChars = 7000,
): CleanPageSnapshot {
  const $ = cheerio.load(html);
  const candidates = [
    ...(selector?.trim() ? [selector.trim()] : []),
    'main',
    '[role="main"]',
    'article',
  ];

  let scopedSelector: string | undefined;
  let root: cheerio.Cheerio<any> = $('body');
  for (const sel of candidates) {
    try {
      const matched = $(sel).first();
      if (matched.length > 0) {
        root = matched;
        scopedSelector = sel;
        break;
      }
    } catch {
      // Ignore invalid selector syntax
    }
  }

  root.find(NOISE_SELECTORS).remove();

  const links: Array<{ text: string; href: string }> = [];
  const seen = new Set<string>();
  root.find('a[href]').each((_, el) => {
    if (links.length >= 25) return false;
    const rawHref = ($(el).attr('href') || '').trim();
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      /^javascript:/i.test(rawHref) ||
      /^mailto:/i.test(rawHref)
    ) {
      return;
    }
    let href = rawHref;
    try {
      href = new URL(rawHref, baseUrl).toString();
    } catch {
      return;
    }
    if (seen.has(href)) return;
    const linkText = collapseSpaces($(el).text()).slice(0, 120);
    if (!linkText) return;
    seen.add(href);
    links.push({ text: linkText, href });
  });

  // Insert newlines after block elements so text stays readable for the agent LLM.
  root
    .find('br, p, div, li, h1, h2, h3, h4, h5, h6, tr, section, article')
    .append('\n');
  const rawLines = root
    .text()
    .split('\n')
    .map((line) => collapseSpaces(line))
    .filter(Boolean);
  const text = rawLines.join('\n').slice(0, maxChars);

  return {
    text,
    links,
    ...(scopedSelector ? { scopedSelector } : {}),
  };
}
