import { Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  BraveWebResultItem,
  GoogleCseResultItem,
  GoogleDorkBackend,
  GoogleDorkFreshness,
  GoogleDorkOptions,
  GoogleDorkSearchResult,
  ResolvedGoogleDorkBackend,
  SearxngResultItem,
  SerpApiOrganicResultItem,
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

const DEFAULT_SEARXNG_URL = 'http://searxng:8080';
const DEFAULT_DDG_HTML_URL = 'https://html.duckduckgo.com/html/';
const DEFAULT_SITES_PER_BATCH = 3;
const DEFAULT_MAX_RESULTS = 10;
const DEFAULT_DELAY_MS = 2000;
const DEFAULT_TIMEOUT_MS = 15000;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gh_src',
  'ref',
  'source',
  'src',
  'fbclid',
  'gclid',
]);

const VALID_BACKENDS = new Set<ResolvedGoogleDorkBackend>([
  'ddg',
  'serpapi',
  'searxng',
  'brave',
  'google-cse',
]);

function isBackendConfigured(backend: ResolvedGoogleDorkBackend, options: GoogleDorkOptions = {}): boolean {
  if (backend === 'ddg') return true;
  if (backend === 'serpapi') return Boolean((options.serpApiKey ?? process.env.SERPAPI_API_KEY)?.trim());
  if (backend === 'brave') return Boolean((options.braveApiKey ?? process.env.BRAVE_SEARCH_API_KEY)?.trim());
  if (backend === 'google-cse') {
    return Boolean(
      (options.googleCseApiKey ?? process.env.GOOGLE_CSE_API_KEY)?.trim() &&
        (options.googleCseCx ?? process.env.GOOGLE_CSE_CX)?.trim(),
    );
  }
  if (backend === 'searxng') return Boolean((options.searxngUrl ?? process.env.SEARXNG_URL)?.trim());
  return false;
}

export function resolveGoogleDorkBackend(options: GoogleDorkOptions = {}): ResolvedGoogleDorkBackend {
  const configured = (
    options.backend ||
    (process.env.GOOGLE_DORK_BACKEND as GoogleDorkBackend | undefined) ||
    'auto'
  )
    .trim()
    .toLowerCase() as GoogleDorkBackend;

  if (configured !== 'auto' && VALID_BACKENDS.has(configured)) {
    return configured;
  }

  if (isBackendConfigured('brave', options)) return 'brave';
  if (isBackendConfigured('google-cse', options)) return 'google-cse';
  if (isBackendConfigured('searxng', options)) return 'searxng';

  // In 'auto' mode, keep zero-cost 'ddg' as primary and let 'serpapi' act as automatic fallback when configured.
  return 'ddg';
}

export function resolveGoogleDorkBackendChain(options: GoogleDorkOptions = {}): ResolvedGoogleDorkBackend[] {
  const primary = resolveGoogleDorkBackend(options);
  const explicitFallbacks = options.fallbackBackends?.length
    ? options.fallbackBackends
    : process.env.GOOGLE_DORK_FALLBACK_BACKENDS
      ? (csv(process.env.GOOGLE_DORK_FALLBACK_BACKENDS).map((b) => b.toLowerCase()) as ResolvedGoogleDorkBackend[])
      : undefined;

  const candidates: ResolvedGoogleDorkBackend[] = explicitFallbacks?.length
    ? explicitFallbacks
    : ['serpapi', 'brave', 'google-cse', 'searxng'];

  const seen = new Set<ResolvedGoogleDorkBackend>([primary]);
  const chain: ResolvedGoogleDorkBackend[] = [primary];

  for (const b of candidates) {
    if (!VALID_BACKENDS.has(b) || seen.has(b)) continue;
    if (!isBackendConfigured(b, options)) continue;
    seen.add(b);
    chain.push(b);
  }
  return chain;
}

export function redactSearchUrl(rawUrl: string): string {
  return rawUrl.replace(/([?&](?:api_key|key)=)[^&]+/gi, '$1***');
}

export function resolveGoogleDorkFreshness(options: GoogleDorkOptions = {}): GoogleDorkFreshness {
  const raw = (options.freshness || process.env.GOOGLE_DORK_FRESHNESS || 'day').trim().toLowerCase();
  if (raw === 'day' || raw === 'week' || raw === 'month' || raw === 'any') return raw;
  return 'day';
}

export function resolveAtsSites(options: GoogleDorkOptions = {}): string[] {
  if (options.atsSites?.length) {
    return options.atsSites.map((s) => s.trim()).filter(Boolean);
  }
  const envSites = process.env.GOOGLE_DORK_SITES ? csv(process.env.GOOGLE_DORK_SITES) : [];
  return envSites.length ? envSites : DEFAULT_ATS_SITES;
}

export function buildDorkQueries(
  rawQuery: string,
  location?: ILocationOption,
  options: GoogleDorkOptions = {},
): string[] {
  const query = collapseSpaces(rawQuery);
  if (!query) return [];

  // Preserve custom user dorks that already include explicit `site:` operators.
  if (/\bsite:/i.test(query)) {
    return [query];
  }

  const locationClause = buildLocationClause(location);
  const baseTerms = locationClause ? `"${query}" ${locationClause}` : `"${query}"`;

  const sites = resolveAtsSites(options);
  const batchSize = Math.max(1, options.sitesPerBatch ?? DEFAULT_SITES_PER_BATCH);
  const queries: string[] = [];

  for (let i = 0; i < sites.length; i += batchSize) {
    const batch = sites.slice(i, i + batchSize);
    const siteExpr = batch.length === 1 ? `site:${batch[0]}` : `(${batch.map((s) => `site:${s}`).join(' OR ')})`;
    queries.push(`${siteExpr} ${baseTerms}`);
  }

  return queries;
}

function buildLocationClause(location?: ILocationOption): string {
  if (!location) return '';
  const types = location.workplaceTypes || [];
  if (types.length === 1 && types[0] === 'remote') {
    return '("remoto" OR "remote")';
  }
  const label = location.label?.replace(/\s*\([^)]*\)/g, '').trim();
  if (!label || /^(remoto|remote)$/i.test(label)) {
    return '("remoto" OR "remote")';
  }
  return `"${label}"`;
}

export function canonicalizeDorkUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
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
    const segments = pathname.split('/').filter(Boolean);

    // <company>.gupy.io/jobs/...
    if (host.endsWith('.gupy.io')) {
      const sub = host.slice(0, -'.gupy.io'.length);
      if (sub && sub !== 'portal' && sub !== 'www') return formatCompanySlug(sub);
    }

    // boards.greenhouse.io/<company>/jobs/... | jobs.lever.co/<company>/... | jobs.ashbyhq.com/<company>/... | apply.workable.com/<company>/...
    if (
      (host.includes('greenhouse.io') ||
        host === 'jobs.lever.co' ||
        host === 'jobs.ashbyhq.com' ||
        host === 'apply.workable.com') &&
      segments[0]
    ) {
      return formatCompanySlug(segments[0]);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function formatCompanySlug(slug: string): string {
  return decodeURIComponent(slug)
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function extractJobMetadataFromDorkResult(result: GoogleDorkSearchResult): {
  title: string;
  company: string;
} {
  const rawTitle = collapseSpaces(result.title)
    .replace(/^Job Application for\s+/i, '')
    .replace(/^Vaga(?:\s+de)?\s*[:|-]\s*/i, '')
    .trim();

  // Pattern: "Backend Engineer at Acme" / "Dev Node na Acme"
  const atMatch = rawTitle.match(/^(.+?)\s+(?:at|na|no|@)\s+([^|–—-]+?)(?:\s*[|–—-].*)?$/i);
  if (atMatch?.[1] && atMatch?.[2]) {
    return { title: atMatch[1].trim(), company: atMatch[2].trim() };
  }

  // Pattern: "Backend Engineer - Acme" / "Backend Engineer | Acme"
  const sepMatch = rawTitle.match(/^(.+?)\s+[|–—-]\s+([^|–—-]+)$/);
  if (sepMatch?.[1] && sepMatch?.[2]) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    const genericBoard = /^(greenhouse|lever|ashby|workable|gupy|vagas\.com\.br|careers|jobs|vagas)$/i;
    if (!genericBoard.test(right)) {
      return { title: left, company: right };
    }
    return { title: left, company: inferCompanyFromUrl(result.url) || COMPANY_NOT_INFORMED };
  }

  return {
    title: rawTitle || result.title.trim(),
    company: inferCompanyFromUrl(result.url) || COMPANY_NOT_INFORMED,
  };
}

export function decodeDuckDuckGoUrl(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (!trimmed) return '';
  try {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    const parsed = new URL(normalized, 'https://duckduckgo.com');
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) return uddg;
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function isDuckDuckGoChallengeHtml(html: string): boolean {
  return (
    /anomaly-modal/i.test(html) ||
    /Unfortunately,\s*bots use DuckDuckGo too/i.test(html) ||
    /challenge-form/i.test(html)
  );
}

export function parseDuckDuckGoHtml(html: string): GoogleDorkSearchResult[] {
  const $ = cheerio.load(html);
  const results: GoogleDorkSearchResult[] = [];

  $('.result').each((_, el) => {
    const linkEl = $(el).find('a.result__a').first();
    const title = collapseSpaces(linkEl.text());
    const href = linkEl.attr('href') || '';
    const url = decodeDuckDuckGoUrl(href);
    if (!title || !url || !/^https?:\/\//i.test(url)) return;

    const snippet = collapseSpaces($(el).find('.result__snippet').first().text());
    results.push({ title, url, snippet: snippet || undefined });
  });

  return results;
}

export function parseSearxngPayload(payload: unknown): GoogleDorkSearchResult[] {
  const items = Array.isArray((payload as { results?: unknown })?.results)
    ? ((payload as { results: SearxngResultItem[] }).results)
    : [];

  return items.flatMap((item) => {
    const title = item.title?.trim();
    const url = item.url?.trim();
    if (!title || !url) return [];
    return [{ title, url, snippet: item.content ? collapseSpaces(item.content) : undefined }];
  });
}

export function parseBraveSearchPayload(payload: unknown): GoogleDorkSearchResult[] {
  const items = Array.isArray((payload as { web?: { results?: unknown } })?.web?.results)
    ? ((payload as { web: { results: BraveWebResultItem[] } }).web.results)
    : [];

  return items.flatMap((item) => {
    const title = item.title?.trim();
    const url = item.url?.trim();
    if (!title || !url) return [];
    return [{ title, url, snippet: item.description ? collapseSpaces(item.description) : undefined }];
  });
}

export function parseGoogleCsePayload(payload: unknown): GoogleDorkSearchResult[] {
  const items = Array.isArray((payload as { items?: unknown })?.items)
    ? ((payload as { items: GoogleCseResultItem[] }).items)
    : [];

  return items.flatMap((item) => {
    const title = item.title?.trim();
    const url = item.link?.trim();
    if (!title || !url) return [];
    return [{ title, url, snippet: item.snippet ? collapseSpaces(item.snippet) : undefined }];
  });
}

export function parseSerpApiPayload(payload: unknown): GoogleDorkSearchResult[] {
  const errMsg = (payload as { error?: unknown })?.error;
  if (errMsg) {
    throw new Error(`SerpApi error: ${String(errMsg)}`);
  }

  const items = Array.isArray((payload as { organic_results?: unknown })?.organic_results)
    ? ((payload as { organic_results: SerpApiOrganicResultItem[] }).organic_results)
    : [];

  return items.flatMap((item) => {
    const title = item.title?.trim();
    const url = item.link?.trim();
    if (!title || !url) return [];
    return [{ title, url, snippet: item.snippet ? collapseSpaces(item.snippet) : undefined }];
  });
}

export function buildBackendRequest(
  backend: ResolvedGoogleDorkBackend,
  dorkQuery: string,
  options: GoogleDorkOptions = {},
): { url: string; headers: Record<string, string> } {
  const freshness = resolveGoogleDorkFreshness(options);
  const maxResults = Math.min(20, Math.max(1, options.maxResultsPerQuery ?? DEFAULT_MAX_RESULTS));

  if (backend === 'serpapi') {
    const apiKey = (options.serpApiKey ?? process.env.SERPAPI_API_KEY ?? '').trim();
    if (!apiKey) throw new Error('SERPAPI_API_KEY (ou serpApiKey) não configurada para backend "serpapi".');

    const params = new URLSearchParams({
      engine: 'google',
      q: dorkQuery,
      num: String(maxResults),
      api_key: apiKey,
    });
    const tbsMap: Record<GoogleDorkFreshness, string | undefined> = {
      day: 'qdr:d',
      week: 'qdr:w',
      month: 'qdr:m',
      any: undefined,
    };
    if (tbsMap[freshness]) params.set('tbs', tbsMap[freshness]!);

    return {
      url: `https://serpapi.com/search.json?${params.toString()}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LioApply-JobBot/0.3',
      },
    };
  }

  if (backend === 'brave') {
    const apiKey = (options.braveApiKey ?? process.env.BRAVE_SEARCH_API_KEY ?? '').trim();
    if (!apiKey) throw new Error('BRAVE_SEARCH_API_KEY não configurada para backend "brave".');

    const params = new URLSearchParams({ q: dorkQuery, count: String(maxResults) });
    const freshnessMap: Record<GoogleDorkFreshness, string | undefined> = {
      day: 'pd',
      week: 'pw',
      month: 'pm',
      any: undefined,
    };
    if (freshnessMap[freshness]) params.set('freshness', freshnessMap[freshness]!);

    return {
      url: `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
        'User-Agent': 'LioApply-JobBot/0.2',
      },
    };
  }

  if (backend === 'google-cse') {
    const apiKey = (options.googleCseApiKey ?? process.env.GOOGLE_CSE_API_KEY ?? '').trim();
    const cx = (options.googleCseCx ?? process.env.GOOGLE_CSE_CX ?? '').trim();
    if (!apiKey || !cx) {
      throw new Error('GOOGLE_CSE_API_KEY e GOOGLE_CSE_CX são obrigatórias para backend "google-cse".');
    }

    const params = new URLSearchParams({
      key: apiKey,
      cx,
      q: dorkQuery,
      num: String(Math.min(10, maxResults)),
    });
    const dateRestrictMap: Record<GoogleDorkFreshness, string | undefined> = {
      day: 'd1',
      week: 'w1',
      month: 'm1',
      any: undefined,
    };
    if (dateRestrictMap[freshness]) params.set('dateRestrict', dateRestrictMap[freshness]!);

    return {
      url: `https://www.googleapis.com/customsearch/v1?${params.toString()}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LioApply-JobBot/0.2',
      },
    };
  }

  if (backend === 'searxng') {
    const baseUrl = (options.searxngUrl ?? process.env.SEARXNG_URL ?? DEFAULT_SEARXNG_URL)
      .trim()
      .replace(/\/+$/, '');
    const params = new URLSearchParams({
      q: dorkQuery,
      format: 'json',
      categories: 'general',
    });
    const timeRangeMap: Record<GoogleDorkFreshness, string | undefined> = {
      day: 'day',
      week: 'week',
      month: 'month',
      any: undefined,
    };
    if (timeRangeMap[freshness]) params.set('time_range', timeRangeMap[freshness]!);

    const engines =
      options.searxngEngines?.length
        ? options.searxngEngines
        : process.env.SEARXNG_ENGINES
          ? csv(process.env.SEARXNG_ENGINES)
          : [];
    if (engines.length) params.set('engines', engines.join(','));

    return {
      url: `${baseUrl}/search?${params.toString()}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LioApply-JobBot/0.2',
      },
    };
  }

  // Default: native zero-key DuckDuckGo HTML endpoint (no extra container, no API key)
  const params = new URLSearchParams({ q: dorkQuery });
  const dfMap: Record<GoogleDorkFreshness, string | undefined> = {
    day: 'd',
    week: 'w',
    month: 'm',
    any: undefined,
  };
  if (dfMap[freshness]) params.set('df', dfMap[freshness]!);

  return {
    url: `${DEFAULT_DDG_HTML_URL}?${params.toString()}`,
    headers: {
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
  };
}

function parseByBackend(backend: ResolvedGoogleDorkBackend, payload: unknown): GoogleDorkSearchResult[] {
  if (backend === 'serpapi') return parseSerpApiPayload(payload);
  if (backend === 'brave') return parseBraveSearchPayload(payload);
  if (backend === 'google-cse') return parseGoogleCsePayload(payload);
  return parseSearxngPayload(payload);
}

export function normalizeDorkResultsToPosts(
  results: GoogleDorkSearchResult[],
  locationLabel?: string,
): ScrapedPost[] {
  const seenUrls = new Set<string>();
  const posts: ScrapedPost[] = [];

  for (const result of results) {
    const url = canonicalizeDorkUrl(result.url);
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const { title, company } = extractJobMetadataFromDorkResult({ ...result, url });
    const snippet = result.snippet ? collapseSpaces(result.snippet).slice(0, 1200) : '';

    posts.push({
      title,
      company,
      location: locationLabel,
      url,
      link: url,
      text: snippet
        ? `Vaga: ${title} | Empresa: ${company}\n${snippet}`
        : `Vaga: ${title} | Empresa: ${company}`,
    });
  }

  return posts;
}

export function createGoogleDorkProvider(
  options: GoogleDorkOptions = {},
  overrides?: Partial<IProviderConfig>,
): IProviderConfig {
  const baseProvider: IProviderConfig = {
    name: 'google-dork',
    buildSearchUrl: (query: string, location?: ILocationOption) => {
      const backend = resolveGoogleDorkBackend(options);
      const [firstQuery] = buildDorkQueries(query, location, options);
      if (!firstQuery) return '';
      return redactSearchUrl(buildBackendRequest(backend, firstQuery, options).url);
    },
    selectors: {
      container: '',
      jobTitle: '',
      companyName: '',
      jobLink: '',
      waitSelector: 'body',
      baseUrl: 'https://google.com',
    },
    fetchJobs: async (query: string, location?: ILocationOption): Promise<ScrapedPost[]> => {
      const chain = resolveGoogleDorkBackendChain(options);
      const dorkQueries = buildDorkQueries(query, location, options);
      const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const maxResults = options.maxResultsPerQuery ?? DEFAULT_MAX_RESULTS;
      const allResults: GoogleDorkSearchResult[] = [];
      let activeIdx = 0;

      for (let i = 0; i < dorkQueries.length; i++) {
        if (i > 0 && delayMs > 0) await sleep(delayMs);

        let succeeded = false;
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
                succeeded = true;
              }
            } else {
              allResults.push(...parseByBackend(backend, await res.json()).slice(0, maxResults));
              succeeded = true;
            }
          } catch (err) {
            failReason = err instanceof Error ? err.message : String(err);
          }

          if (succeeded) break;

          const nextBackend = chain[activeIdx + 1];
          if (nextBackend) {
            logger.warn(
              `⚠️ Backend "${backend}" falhou (${failReason}) na dork "${dorkQueries[i]}". Acionando fallback "${nextBackend}"...`,
            );
            activeIdx++;
            continue;
          }

          logger.warn(`Backend "${backend}" falhou (${failReason}) para dork "${dorkQueries[i]}" sem fallbacks restantes.`);
          if (hardBlock) {
            // Stop remaining query batches when the final backend is rate-limited/challenged
            return normalizeDorkResultsToPosts(allResults, location?.label);
          }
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
