export type WorkplaceType = 'remote' | 'onsite' | 'hybrid';

export interface ILocationOption {
  provider?: string;
  label: string;
  workplaceTypes: WorkplaceType[];
  locationQuery?: string;
  providerParams?: Record<string, string>;
}

export interface IProviderSelectors {
  container: string;
  jobTitle: string;
  companyName: string;
  jobLink: string;
  waitSelector: string;
  baseUrl: string;
}

export interface IProviderConfig {
  name: string;
  buildSearchUrl: (query: string, location?: ILocationOption) => string;
  supportsLocation?: (location: ILocationOption) => boolean;
  isLinkedinPosts?: boolean;
  selectors: IProviderSelectors;
  /** Optional direct HTTP/RSS/JSON fetcher that bypasses Playwright when present. */
  fetchJobs?: (query: string, location?: ILocationOption) => Promise<import('../ScrapedPost/iscrapedpost.interface').ScrapedPost[]>;
  /** Optional provider-specific queries (e.g. raw Google Dorks) executed once each instead of global search.queries × locations. */
  customQueries?: string[];
}

export interface Isearch {
  provider: IProviderConfig;
  searchQueries: string[];
  location?: ILocationOption[];
  sortBy?: 'relevance' | 'date';
}

export interface ScrapeTask {
  provider: IProviderConfig;
  query: string;
  locOption: ILocationOption;
}

export interface GithubIssueItem {
  html_url?: string;
  title?: string;
  body?: string | null;
  labels?: Array<{ name?: string }>;
}

export interface RemotiveJobItem {
  id?: number;
  url?: string;
  title?: string;
  company_name?: string;
  category?: string;
  tags?: string[];
  candidate_required_location?: string;
  description?: string;
}

export interface RssFeedProviderOptions {
  name?: string;
  buildFeedUrl: (query: string, location?: ILocationOption) => string;
  supportsLocation?: (location: ILocationOption) => boolean;
  defaultCompany?: string;
}
