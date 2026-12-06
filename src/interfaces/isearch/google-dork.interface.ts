export type GoogleDorkBackend = 'auto' | 'ddg' | 'searxng' | 'brave' | 'google-cse';

export type ResolvedGoogleDorkBackend = Exclude<GoogleDorkBackend, 'auto'>;

export type GoogleDorkFreshness = 'day' | 'week' | 'month' | 'any';

export interface GoogleDorkOptions {
  /** Search backend to use. Defaults to 'auto' (brave/google-cse/searxng if configured, else native zero-key 'ddg'). */
  backend?: GoogleDorkBackend;
  /** Optional base URL for an external SearXNG instance (activates 'searxng' in auto mode when set). */
  searxngUrl?: string;
  /** Optional comma-separated or list of SearXNG engines (e.g. ['duckduckgo', 'bing', 'brave']). */
  searxngEngines?: string[];
  /** Optional Brave Search API key (free tier). */
  braveApiKey?: string;
  /** Optional Google Custom Search JSON API key (free tier: 100 req/day). */
  googleCseApiKey?: string;
  /** Optional Google Programmable Search Engine ID (cx). */
  googleCseCx?: string;
  /** Target ATS domains used when wrapping plain queries into batched `site:` dorks. */
  atsSites?: string[];
  /** Number of ATS domains grouped per OR query to reduce request count (default: 3). */
  sitesPerBatch?: number;
  /** Time window filter for fresh postings (default: 'day'). */
  freshness?: GoogleDorkFreshness;
  /** Max results requested per query batch (default: 10). */
  maxResultsPerQuery?: number;
  /** Delay in milliseconds between query batches (default: 1200). */
  delayMs?: number;
  /** HTTP timeout in milliseconds per request (default: 15000). */
  timeoutMs?: number;
}

export interface GoogleDorkConfig extends GoogleDorkOptions {
  /** Dedicated dork queries executed exclusively by the google-dork provider. */
  queries?: string[];
}

export interface GoogleDorkSearchResult {
  title: string;
  url: string;
  snippet?: string;
}

export interface SearxngResultItem {
  title?: string;
  url?: string;
  content?: string;
}

export interface BraveWebResultItem {
  title?: string;
  url?: string;
  description?: string;
}

export interface GoogleCseResultItem {
  title?: string;
  link?: string;
  snippet?: string;
}
