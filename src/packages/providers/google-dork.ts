import { Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  GoogleDorkBackend,
  GoogleDorkFreshness,
  GoogleDorkOptions,
  GoogleDorkSearchResult,
  ResolvedGoogleDorkBackend,
} from '../../interfaces/isearch/google-dork.interface';
import { ILocationOption, IProviderConfig } from '../../interfaces/isearch/isearch.interface';
import { ScrapedPost } from '../../interfaces/ScrapedPost/iscrapedpost.interface';
import { csv } from '../../utils/collections';
import { COMPANY_NOT_INFORMED } from '../../utils/defaults';
import { sleep } from '../../utils/http';
import { mergeProviderOverrides } from '../../utils/provider';
import { collapseSpaces } from '../../utils/text';

const logger = new Logger('GoogleDorkProvider');

export const DEFAULT_ATS_SITES = [
  'boards.greenhouse.io',
  'jobs.lever.co',
  'jobs.ashbyhq.com',
  'apply.workable.com',
  'gupy.io',
  'vagas.com.br',
];

const VALID_BACKENDS = new Set<ResolvedGoogleDorkBackend>(['ddg', 'serpapi', 'searxng', 'brave', 'google-cse']);
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'gh_src', 'ref', 'source', 'src', 'fbclid', 'gclid',
]);

const FRESHNESS_PARAMS: Record<ResolvedGoogleDorkBackend, [string, Partial<Record<GoogleDorkFreshness, string>>]> = {
  serpapi: ['tbs', { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m' }],
  brave: ['freshness', { day: 'pd', week: 'pw', month: 'pm' }],
  'google-cse': ['dateRestrict', { day: 'd1', week: 'w1', month: 'm1' }],
  searxng: ['time_range', { day: 'day', week: 'week', month: 'month' }],
  ddg: ['df', { day: 'd', week: 'w', month: 'm' }],
};

function isBackendConfigured(b: ResolvedGoogleDorkBackend, o: GoogleDorkOptions = {}): boolean {
  if (b === 'ddg') return true;
  if (b === 'serpapi') return Boolean((o.serpApiKey ?? process.env.SERPAPI_API_KEY)?.trim());
  if (b === 'brave') return Boolean((o.braveApiKey ?? process.env.BRAVE_SEARCH_API_KEY)?.trim());
  if (b === 'google-cse') {
    return Boolean((o.googleCseApiKey ?? process.env.GOOGLE_CSE_API_KEY)?.trim() && (o.googleCseCx ?? process.env.GOOGLE_CSE_CX)?.trim());
  }
  return Boolean((o.searxngUrl ?? process.env.SEARXNG_URL)?.trim());
}

export function resolveGoogleDorkBackend(options: GoogleDorkOptions = {}): ResolvedGoogleDorkBackend {
  const cfg = (options.backend || (process.env.GOOGLE_DORK_BACKEND as GoogleDorkBackend) || 'auto').trim().toLowerCase() as GoogleDorkBackend;
  if (cfg !== 'auto' && VALID_BACKENDS.has(cfg)) return cfg;
  for (const b of ['brave', 'google-cse', 'searxng'] as const) if (isBackendConfigured(b, options)) return b;
  return 'ddg';
}

export function resolveGoogleDorkBackendChain(options: GoogleDorkOptions = {}): ResolvedGoogleDorkBackend[] {
  const primary = resolveGoogleDorkBackend(options);
  const explicit = options.fallbackBackends?.length
    ? options.fallbackBackends
    : process.env.GOOGLE_DORK_FALLBACK_BACKENDS
      ? (csv(process.env.GOOGLE_DORK_FALLBACK_BACKENDS).map((b) => b.toLowerCase()) as ResolvedGoogleDorkBackend[])
      : undefined;
  const candidates = explicit?.length ? explicit : (['serpapi', 'brave', 'google-cse', 'searxng'] as const);
  const chain: ResolvedGoogleDorkBackend[] = [primary];
  for (const b of candidates) {
    if (VALID_BACKENDS.has(b) && !chain.includes(b) && isBackendConfigured(b, options)) chain.push(b);
  }
  return chain;
}

export const redactSearchUrl = (rawUrl: string): string => rawUrl.replace(/([?&](?:api_key|key)=)[^&]+/gi, '$1***');

export function resolveGoogleDorkFreshness(options: GoogleDorkOptions = {}): GoogleDorkFreshness {
  const raw = (options.freshness || process.env.GOOGLE_DORK_FRESHNESS || 'day').trim().toLowerCase();
  return raw === 'day' || raw === 'week' || raw === 'month' || raw === 'any' ? raw : 'day';
}

export function resolveAtsSites(options: GoogleDorkOptions = {}): string[] {
  if (options.atsSites?.length) return options.atsSites.map((s) => s.trim()).filter(Boolean);
  const envSites = process.env.GOOGLE_DORK_SITES ? csv(process.env.GOOGLE_DORK_SITES) : [];
  return envSites.length ? envSites : DEFAULT_ATS_SITES;
}

export function buildDorkQueries(rawQuery: string, location?: ILocationOption, options: GoogleDorkOptions = {}): string[] {
  const query = collapseSpaces(rawQuery);
  if (!query) return [];
  if (/\bsite:/i.test(query)) return [query];

  const types = location?.workplaceTypes || [];
  const label = location?.label?.replace(/\s*\([^)]*\)/g, '').trim();
  const locClause = !location
    ? ''
    : (types.length === 1 && types[0] === 'remote') || !label || /^(remoto|remote)$/i.test(label)
      ? '("remoto" OR "remote")'
      : `"${label}"`;

  const baseTerms = locClause ? `"${query}" ${locClause}` : `"${query}"`;
  const sites = resolveAtsSites(options);
  const batchSize = Math.max(1, options.sitesPerBatch ?? 3);
  const queries: string[] = [];

  for (let i = 0; i < sites.length; i += batchSize) {
    const batch = sites.slice(i, i + batchSize);
    const siteExpr = batch.length === 1 ? `site:${batch[0]}` : `(${batch.map((s) => `site:${s}`).join(' OR ')})`;
    queries.push(`${siteExpr} ${baseTerms}`);
  }
  return queries;
}

export function canonicalizeDorkUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    for (const k of [...parsed.searchParams.keys()]) if (TRACKING_PARAMS.has(k.toLowerCase())) parsed.searchParams.delete(k);
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return rawUrl.trim();
  }
}

export function inferCompanyFromUrl(rawUrl: string): string | undefined {
  try {
    const { hostname, pathname } = new URL(rawUrl);
    const host = hostname.toLowerCase();
    const slug = host.endsWith('.gupy.io')
      ? host.slice(0, -'.gupy.io'.length)
      : host.includes('greenhouse.io') || host === 'jobs.lever.co' || host === 'jobs.ashbyhq.com' || host === 'apply.workable.com'
        ? pathname.split('/').filter(Boolean)[0]
        : '';
    if (!slug || slug === 'portal' || slug === 'www') return undefined;
    return decodeURIComponent(slug).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  } catch {
    return undefined;
  }
}

export function extractJobMetadataFromDorkResult(result: GoogleDorkSearchResult): { title: string; company: string } {
  const rawTitle = collapseSpaces(result.title)
    .replace(/^Job Application for\s+/i, '')
    .replace(/^Vaga(?:\s+de)?\s*[:|-]\s*/i, '')
    .trim();

  const atMatch = rawTitle.match(/^(.+?)\s+(?:at|na|no|@)\s+([^|–—-]+?)(?:\s*[|–—-].*)?$/i);
  if (atMatch?.[1] && atMatch?.[2]) return { title: atMatch[1].trim(), company: atMatch[2].trim() };

  const sepMatch = rawTitle.match(/^(.+?)\s+[|–—-]\s+([^|–—-]+)$/);
  if (sepMatch?.[1] && sepMatch?.[2]) {
    const right = sepMatch[2].trim();
    const isBoard = /^(greenhouse|lever|ashby|workable|gupy|vagas\.com\.br|careers|jobs|vagas)$/i.test(right);
    return { title: sepMatch[1].trim(), company: isBoard ? inferCompanyFromUrl(result.url) || COMPANY_NOT_INFORMED : right };
  }
  return { title: rawTitle || result.title.trim(), company: inferCompanyFromUrl(result.url) || COMPANY_NOT_INFORMED };
}

export function decodeDuckDuckGoUrl(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed, 'https://duckduckgo.com');
    return parsed.searchParams.get('uddg') || parsed.toString();
  } catch {
    return trimmed;
  }
}

export const isDuckDuckGoChallengeHtml = (html: string): boolean =>
  /anomaly-modal|Unfortunately,\s*bots use DuckDuckGo too|challenge-form/i.test(html);

export function parseDuckDuckGoHtml(html: string): GoogleDorkSearchResult[] {
  const $ = cheerio.load(html);
  const results: GoogleDorkSearchResult[] = [];
  $('.result').each((_, el) => {
    const linkEl = $(el).find('a.result__a').first();
    const title = collapseSpaces(linkEl.text());
    const url = decodeDuckDuckGoUrl(linkEl.attr('href') || '');
    if (!title || !/^https?:\/\//i.test(url)) return;
    const snippet = collapseSpaces($(el).find('.result__snippet').first().text());
    results.push({ title, url, snippet: snippet || undefined });
  });
  return results;
}

function mapJsonResults(items: unknown, urlField: string, snippetField: string): GoogleDorkSearchResult[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: Record<string, unknown>) => {
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    const url = typeof item?.[urlField] === 'string' ? (item[urlField] as string).trim() : '';
    if (!title || !url) return [];
    const rawSnippet = typeof item?.[snippetField] === 'string' ? collapseSpaces(item[snippetField] as string) : '';
    return [{ title, url, snippet: rawSnippet || undefined }];
  });
}

export const parseSearxngPayload = (p: unknown): GoogleDorkSearchResult[] =>
  mapJsonResults((p as { results?: unknown })?.results, 'url', 'content');

export const parseBraveSearchPayload = (p: unknown): GoogleDorkSearchResult[] =>
  mapJsonResults((p as { web?: { results?: unknown } })?.web?.results, 'url', 'description');

export const parseGoogleCsePayload = (p: unknown): GoogleDorkSearchResult[] =>
  mapJsonResults((p as { items?: unknown })?.items, 'link', 'snippet');

export function parseSerpApiPayload(payload: unknown): GoogleDorkSearchResult[] {
  const errMsg = (payload as { error?: unknown })?.error;
  if (errMsg) throw new Error(`SerpApi error: ${String(errMsg)}`);
  return mapJsonResults((payload as { organic_results?: unknown })?.organic_results, 'link', 'snippet');
}

export function buildBackendRequest(
  backend: ResolvedGoogleDorkBackend,
  dorkQuery: string,
  options: GoogleDorkOptions = {},
): { url: string; headers: Record<string, string> } {
  const freshness = resolveGoogleDorkFreshness(options);
  const maxResults = Math.min(20, Math.max(1, options.maxResultsPerQuery ?? 10));
  const [freshKey, freshMap] = FRESHNESS_PARAMS[backend];
  const applyFreshness = (p: URLSearchParams) => {
    if (freshMap[freshness]) p.set(freshKey, freshMap[freshness]!);
    return p;
  };
  const jsonHeaders: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'LioApply-JobBot/0.4' };

  if (backend === 'serpapi') {
    const apiKey = (options.serpApiKey ?? process.env.SERPAPI_API_KEY ?? '').trim();
    if (!apiKey) throw new Error('SERPAPI_API_KEY (ou serpApiKey) não configurada para backend "serpapi".');
    const p = applyFreshness(new URLSearchParams({ engine: 'google', q: dorkQuery, num: String(maxResults), api_key: apiKey }));
    return { url: `https://serpapi.com/search.json?${p}`, headers: jsonHeaders };
  }
  if (backend === 'brave') {
    const apiKey = (options.braveApiKey ?? process.env.BRAVE_SEARCH_API_KEY ?? '').trim();
    if (!apiKey) throw new Error('BRAVE_SEARCH_API_KEY não configurada para backend "brave".');
    const p = applyFreshness(new URLSearchParams({ q: dorkQuery, count: String(maxResults) }));
    return { url: `https://api.search.brave.com/res/v1/web/search?${p}`, headers: { ...jsonHeaders, 'X-Subscription-Token': apiKey } };
  }
  if (backend === 'google-cse') {
    const key = (options.googleCseApiKey ?? process.env.GOOGLE_CSE_API_KEY ?? '').trim();
    const cx = (options.googleCseCx ?? process.env.GOOGLE_CSE_CX ?? '').trim();
    if (!key || !cx) throw new Error('GOOGLE_CSE_API_KEY e GOOGLE_CSE_CX são obrigatórias para backend "google-cse".');
    const p = applyFreshness(new URLSearchParams({ key, cx, q: dorkQuery, num: String(Math.min(10, maxResults)) }));
    return { url: `https://www.googleapis.com/customsearch/v1?${p}`, headers: jsonHeaders };
  }
  if (backend === 'searxng') {
    const base = (options.searxngUrl ?? process.env.SEARXNG_URL ?? 'http://searxng:8080').trim().replace(/\/+$/, '');
    const p = applyFreshness(new URLSearchParams({ q: dorkQuery, format: 'json', categories: 'general' }));
    const engines = options.searxngEngines?.length ? options.searxngEngines : process.env.SEARXNG_ENGINES ? csv(process.env.SEARXNG_ENGINES) : [];
    if (engines.length) p.set('engines', engines.join(','));
    return { url: `${base}/search?${p}`, headers: jsonHeaders };
  }

  const p = applyFreshness(new URLSearchParams({ q: dorkQuery }));
  return {
    url: `https://html.duckduckgo.com/html/?${p}`,
    headers: {
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
  };
}

function parseByBackend(backend: ResolvedGoogleDorkBackend, payload: unknown): GoogleDorkSearchResult[] {
  if (backend === 'serpapi') return parseSerpApiPayload(payload);
  if (backend === 'brave') return parseBraveSearchPayload(payload);
  if (backend === 'google-cse') return parseGoogleCsePayload(payload);
  return parseSearxngPayload(payload);
}

export function normalizeDorkResultsToPosts(results: GoogleDorkSearchResult[], locationLabel?: string): ScrapedPost[] {
  const seenUrls = new Set<string>();
  return results.flatMap((result) => {
    const url = canonicalizeDorkUrl(result.url);
    if (!url || seenUrls.has(url)) return [];
    seenUrls.add(url);
    const { title, company } = extractJobMetadataFromDorkResult({ ...result, url });
    const snippet = result.snippet ? collapseSpaces(result.snippet).slice(0, 1200) : '';
    return [{
      title,
      company,
      location: locationLabel,
      url,
      link: url,
      text: snippet ? `Vaga: ${title} | Empresa: ${company}\n${snippet}` : `Vaga: ${title} | Empresa: ${company}`,
    }];
  });
}

export function createGoogleDorkProvider(options: GoogleDorkOptions = {}, overrides?: Partial<IProviderConfig>): IProviderConfig {
  const baseProvider: IProviderConfig = {
    name: 'google-dork',
    buildSearchUrl: (query: string, location?: ILocationOption) => {
      const [firstQuery] = buildDorkQueries(query, location, options);
      return firstQuery ? redactSearchUrl(buildBackendRequest(resolveGoogleDorkBackend(options), firstQuery, options).url) : '';
    },
    selectors: { container: '', jobTitle: '', companyName: '', jobLink: '', waitSelector: 'body', baseUrl: 'https://google.com' },
    fetchJobs: async (query: string, location?: ILocationOption): Promise<ScrapedPost[]> => {
      const chain = resolveGoogleDorkBackendChain(options);
      const dorkQueries = buildDorkQueries(query, location, options);
      const delayMs = options.delayMs ?? 2000;
      const timeoutMs = options.timeoutMs ?? 15000;
      const maxResults = options.maxResultsPerQuery ?? 10;
      const allResults: GoogleDorkSearchResult[] = [];
      let activeIdx = 0;

      for (let i = 0; i < dorkQueries.length; i++) {
        if (i > 0 && delayMs > 0) await sleep(delayMs);

        while (activeIdx < chain.length) {
          const backend = chain[activeIdx];
          let failReason = '';
          let hardBlock = false;
          try {
            const { url, headers } = buildBackendRequest(backend, dorkQueries[i], options);
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
            if (res.status === 429 || (backend === 'ddg' && res.status === 202)) {
              failReason = `HTTP ${res.status} (rate limit/challenge)`;
              hardBlock = true;
            } else if (!res.ok) {
              failReason = `HTTP ${res.status}`;
            } else if (backend === 'ddg') {
              const html = await res.text();
              if (isDuckDuckGoChallengeHtml(html)) {
                failReason = 'challenge anti-bot HTML';
                hardBlock = true;
              } else {
                allResults.push(...parseDuckDuckGoHtml(html).slice(0, maxResults));
                break;
              }
            } else {
              allResults.push(...parseByBackend(backend, await res.json()).slice(0, maxResults));
              break;
            }
          } catch (err) {
            failReason = err instanceof Error ? err.message : String(err);
          }

          const nextBackend = chain[activeIdx + 1];
          if (nextBackend) {
            logger.warn(`⚠️ Backend "${backend}" falhou (${failReason}) na dork "${dorkQueries[i]}". Acionando fallback "${nextBackend}"...`);
            activeIdx++;
            continue;
          }
          logger.warn(`Backend "${backend}" falhou (${failReason}) para dork "${dorkQueries[i]}" sem fallbacks restantes.`);
          if (hardBlock) return normalizeDorkResultsToPosts(allResults, location?.label);
          break;
        }
      }
      return normalizeDorkResultsToPosts(allResults, location?.label);
    },
  };
  return mergeProviderOverrides(baseProvider, overrides);
}

export const googleDorkProvider: IProviderConfig = createGoogleDorkProvider();
export const googleDork = createGoogleDorkProvider;
