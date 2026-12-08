import { PlaywrightService, resolveProviders } from '@lioapply/providers';
import {
  buildBackendRequest,
  buildDorkQueries,
  canonicalizeDorkUrl,
  decodeDuckDuckGoUrl,
  extractJobMetadataFromDorkResult,
  googleDork,
  googleDorkProvider,
  parseBraveSearchPayload,
  parseDuckDuckGoHtml,
  parseGoogleCsePayload,
  parseSearxngPayload,
  parseSerpApiPayload,
  redactSearchUrl,
  resolveGoogleDorkBackend,
  resolveGoogleDorkBackendChain,
} from '@lioapply/providers/google-dork';

describe('@lioapply/providers/google-dork', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    delete process.env.GOOGLE_DORK_BACKEND;
    delete process.env.GOOGLE_DORK_FALLBACK_BACKENDS;
    delete process.env.SERPAPI_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.GOOGLE_CSE_API_KEY;
    delete process.env.GOOGLE_CSE_CX;
    delete process.env.SEARXNG_URL;
    delete process.env.SEARXNG_ENGINES;
    delete process.env.GOOGLE_DORK_FRESHNESS;
    delete process.env.GOOGLE_DORK_SITES;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('registers google-dork in PROVIDER_REGISTRY via resolveProviders', () => {
    const resolved = resolveProviders(['google-dork']);
    expect(resolved).toEqual([googleDorkProvider]);
  });

  describe('resolveGoogleDorkBackend', () => {
    it('defaults to native zero-key ddg when no API keys or SEARXNG_URL are configured', () => {
      expect(resolveGoogleDorkBackend()).toBe('ddg');
    });

    it('auto-selects searxng when SEARXNG_URL is present', () => {
      process.env.SEARXNG_URL = 'http://searxng:8080';
      expect(resolveGoogleDorkBackend()).toBe('searxng');
    });

    it('auto-selects brave when BRAVE_SEARCH_API_KEY is present', () => {
      process.env.BRAVE_SEARCH_API_KEY = 'brave-secret';
      expect(resolveGoogleDorkBackend()).toBe('brave');
    });

    it('auto-selects google-cse when GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX are present', () => {
      process.env.GOOGLE_CSE_API_KEY = 'cse-key';
      process.env.GOOGLE_CSE_CX = 'cse-cx';
      expect(resolveGoogleDorkBackend()).toBe('google-cse');
    });

    it('respects explicit backend option over env keys', () => {
      process.env.BRAVE_SEARCH_API_KEY = 'brave-secret';
      expect(resolveGoogleDorkBackend({ backend: 'ddg' })).toBe('ddg');
    });

    it('keeps ddg primary in auto mode and appends serpapi to fallback chain when serpApiKey is set', () => {
      expect(resolveGoogleDorkBackendChain({ serpApiKey: 'serp-secret-123' })).toEqual(['ddg', 'serpapi']);
      expect(resolveGoogleDorkBackend({ backend: 'serpapi', serpApiKey: 'serp-secret-123' })).toBe('serpapi');
    });
  });

  describe('buildDorkQueries', () => {
    it('batches ATS sites with OR to minimize requests and appends remote clause', () => {
      const queries = buildDorkQueries(
        'NestJS',
        { label: 'Remoto (Brasil)', workplaceTypes: ['remote'] },
        {
          atsSites: ['boards.greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com', 'gupy.io'],
          sitesPerBatch: 3,
        },
      );

      expect(queries).toEqual([
        '(site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com) "NestJS" ("remoto" OR "remote")',
        'site:gupy.io "NestJS" ("remoto" OR "remote")',
      ]);
    });

    it('preserves raw custom dork queries that already contain site:', () => {
      const raw = 'site:boards.greenhouse.io "Backend" "TypeScript"';
      expect(buildDorkQueries(raw)).toEqual([raw]);
    });
  });

  describe('buildBackendRequest', () => {
    it('builds native DuckDuckGo HTML request with df freshness filter', () => {
      const req = buildBackendRequest('ddg', 'site:boards.greenhouse.io "NestJS"', {
        freshness: 'day',
      });
      expect(req.url).toContain('https://html.duckduckgo.com/html/?');
      expect(req.url).toContain('df=d');
    });

    it('builds SearXNG JSON request with time_range and engines', () => {
      const req = buildBackendRequest('searxng', 'site:gupy.io "Node.js"', {
        searxngUrl: 'http://searxng:8080/',
        searxngEngines: ['duckduckgo', 'bing'],
        freshness: 'week',
      });
      expect(req.url).toContain('http://searxng:8080/search?');
      expect(req.url).toContain('format=json');
      expect(req.url).toContain('time_range=week');
      expect(req.url).toContain('engines=duckduckgo%2Cbing');
    });

    it('builds Brave Search API request with X-Subscription-Token and freshness', () => {
      const req = buildBackendRequest('brave', 'site:jobs.lever.co "React"', {
        braveApiKey: 'test-brave-key',
        freshness: 'day',
      });
      expect(req.url).toContain('https://api.search.brave.com/res/v1/web/search?');
      expect(req.url).toContain('freshness=pd');
      expect(req.headers['X-Subscription-Token']).toBe('test-brave-key');
    });

    it('builds Google CSE request with key, cx and dateRestrict', () => {
      const req = buildBackendRequest('google-cse', 'site:boards.greenhouse.io "NestJS"', {
        googleCseApiKey: 'g-key',
        googleCseCx: 'g-cx',
        freshness: 'day',
      });
      expect(req.url).toContain('https://www.googleapis.com/customsearch/v1?');
      expect(req.url).toContain('key=g-key');
      expect(req.url).toContain('cx=g-cx');
      expect(req.url).toContain('dateRestrict=d1');
    });

    it('builds SerpApi request with tbs=qdr:d and redacts api_key in buildSearchUrl', () => {
      const req = buildBackendRequest('serpapi', 'site:jobs.ashbyhq.com "AI Engineer"', {
        serpApiKey: 'super-secret-serp-key',
        freshness: 'day',
      });
      expect(req.url).toContain('https://serpapi.com/search.json?');
      expect(req.url).toContain('engine=google');
      expect(req.url).toContain('tbs=qdr%3Ad');
      expect(req.url).toContain('api_key=super-secret-serp-key');

      const provider = googleDork({ backend: 'serpapi', serpApiKey: 'super-secret-serp-key' });
      const loggedUrl = provider.buildSearchUrl('site:jobs.ashbyhq.com "AI Engineer"');
      expect(loggedUrl).toContain('api_key=***');
      expect(loggedUrl).not.toContain('super-secret-serp-key');
      expect(redactSearchUrl('https://www.googleapis.com/customsearch/v1?key=abc123&cx=99')).toContain('key=***');
    });
  });

  describe('parsers & metadata extraction', () => {
    it('parses DuckDuckGo HTML results and unwraps uddg redirect URLs', () => {
      const encoded = encodeURIComponent('https://boards.greenhouse.io/acme/jobs/42?utm_source=ddg');
      const html = `
        <div class="result">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=${encoded}&rut=abc">Job Application for Backend Engineer at Acme</a>
          <a class="result__snippet">Remote TypeScript & NestJS position</a>
        </div>
      `;

      expect(decodeDuckDuckGoUrl(`//duckduckgo.com/l/?uddg=${encoded}`)).toBe(
        'https://boards.greenhouse.io/acme/jobs/42?utm_source=ddg',
      );
      expect(parseDuckDuckGoHtml(html)).toEqual([
        {
          title: 'Job Application for Backend Engineer at Acme',
          url: 'https://boards.greenhouse.io/acme/jobs/42?utm_source=ddg',
          snippet: 'Remote TypeScript & NestJS position',
        },
      ]);
    });

    it('parses SearXNG, Brave and Google CSE payloads', () => {
      expect(
        parseSearxngPayload({
          results: [{ title: 'Backend Dev at Acme', url: 'https://jobs.lever.co/acme/1', content: 'Node.js role' }],
        }),
      ).toEqual([{ title: 'Backend Dev at Acme', url: 'https://jobs.lever.co/acme/1', snippet: 'Node.js role' }]);

      expect(
        parseBraveSearchPayload({
          web: {
            results: [{ title: 'Full Stack - Beta', url: 'https://boards.greenhouse.io/beta/jobs/2', description: 'TS' }],
          },
        }),
      ).toEqual([{ title: 'Full Stack - Beta', url: 'https://boards.greenhouse.io/beta/jobs/2', snippet: 'TS' }]);

      expect(
        parseGoogleCsePayload({
          items: [{ title: 'Engenheiro Pleno', link: 'https://nubank.gupy.io/jobs/3', snippet: 'Remoto' }],
        }),
      ).toEqual([{ title: 'Engenheiro Pleno', url: 'https://nubank.gupy.io/jobs/3', snippet: 'Remoto' }]);

      expect(
        parseSerpApiPayload({
          organic_results: [
            { title: 'AI Engineer at Vercel', link: 'https://jobs.ashbyhq.com/vercel/10', snippet: 'TypeScript' },
          ],
        }),
      ).toEqual([{ title: 'AI Engineer at Vercel', url: 'https://jobs.ashbyhq.com/vercel/10', snippet: 'TypeScript' }]);

      expect(() => parseSerpApiPayload({ error: 'Your account has run out of searches.' })).toThrow(
        /SerpApi error: Your account has run out of searches/,
      );
    });

    it('extracts company from ATS title patterns or URL slug and strips tracking params', () => {
      expect(
        extractJobMetadataFromDorkResult({
          title: 'Job Application for Backend Engineer at Stripe',
          url: 'https://boards.greenhouse.io/stripe/jobs/123',
        }),
      ).toEqual({ title: 'Backend Engineer', company: 'Stripe' });

      expect(
        extractJobMetadataFromDorkResult({
          title: 'Desenvolvedor Node.js - Gupy',
          url: 'https://mercado-livre.gupy.io/jobs/999',
        }),
      ).toEqual({ title: 'Desenvolvedor Node.js', company: 'Mercado Livre' });

      expect(canonicalizeDorkUrl('https://boards.greenhouse.io/acme/jobs/1?utm_source=google&gh_src=abc#apply')).toBe(
        'https://boards.greenhouse.io/acme/jobs/1',
      );
    });
  });

  describe('fetchJobs execution', () => {
    it('deduplicates canonical URLs across batches and stops gracefully on HTTP 429', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                title: 'Backend Engineer at Acme',
                url: 'https://boards.greenhouse.io/acme/jobs/1?utm_source=x',
                content: 'NestJS + Postgres',
              },
              {
                title: 'Backend Engineer at Acme',
                url: 'https://boards.greenhouse.io/acme/jobs/1?gh_src=y',
                content: 'Duplicate with tracking param',
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          json: async () => ({}),
        });

      global.fetch = fetchMock as unknown as typeof fetch;

      const provider = googleDork({
        backend: 'searxng',
        atsSites: ['boards.greenhouse.io', 'jobs.lever.co', 'gupy.io'],
        sitesPerBatch: 1,
        delayMs: 0,
      });

      const jobs = await provider.fetchJobs!('NestJS', { label: 'Remoto', workplaceTypes: ['remote'] });

      // Stopped on batch 2 (429) without calling batch 3
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toEqual(
        expect.objectContaining({
          title: 'Backend Engineer',
          company: 'Acme',
          url: 'https://boards.greenhouse.io/acme/jobs/1',
          location: 'Remoto',
        }),
      );
    });

    it('parses native ddg HTML and stops cleanly when anti-bot challenge is returned', async () => {
      const encoded = encodeURIComponent('https://jobs.lever.co/acme/999');
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => `
            <div class="result">
              <a class="result__a" href="//duckduckgo.com/l/?uddg=${encoded}">Node.js Developer - Acme</a>
              <span class="result__snippet">Remoto Brasil</span>
            </div>
          `,
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => '<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too</div>',
        });

      global.fetch = fetchMock as unknown as typeof fetch;

      const provider = googleDork({
        backend: 'ddg',
        atsSites: ['jobs.lever.co', 'boards.greenhouse.io', 'gupy.io'],
        sitesPerBatch: 1,
        delayMs: 0,
      });

      const jobs = await provider.fetchJobs!('Node.js');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toEqual(
        expect.objectContaining({
          title: 'Node.js Developer',
          company: 'Acme',
          url: 'https://jobs.lever.co/acme/999',
        }),
      );
    });

    it('runs dedicated customQueries once each in PlaywrightService without multiplying by locations', async () => {
      const fetchJobs = jest.fn().mockResolvedValue([
        {
          title: 'AI Engineer',
          company: 'Ashby Co',
          url: 'https://jobs.ashbyhq.com/ashbyco/1',
          link: 'https://jobs.ashbyhq.com/ashbyco/1',
          text: 'Vaga: AI Engineer | Empresa: Ashby Co',
        },
      ]);

      const customDork = googleDork(
        { backend: 'ddg' },
        {
          customQueries: [
            '(site:jobs.ashbyhq.com OR site:jobs.lever.co) "AI Engineer" "Brazil"',
            '(site:inhire.com.br OR site:jobs.quickin.io) "Full Stack" "Remoto"',
          ],
          fetchJobs,
        },
      );

      const service = new PlaywrightService();
      const posts = await service.scrapeProviders(
        [customDork],
        ['global query ignored by customQueries'],
        [
          { label: 'Remoto', workplaceTypes: ['remote'] },
          { label: 'Curitiba', workplaceTypes: ['onsite'] },
        ],
      );

      expect(fetchJobs).toHaveBeenCalledTimes(2);
      expect(fetchJobs).toHaveBeenNthCalledWith(
        1,
        '(site:jobs.ashbyhq.com OR site:jobs.lever.co) "AI Engineer" "Brazil"',
        expect.objectContaining({ label: 'google-dork' }),
      );
      expect(posts).toHaveLength(2);
    });

    it('fails over from challenged ddg to serpapi on the same query and stays sticky on remaining batches', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => '<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too</div>',
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            organic_results: [
              { title: 'Backend Engineer at Stripe', link: 'https://boards.greenhouse.io/stripe/jobs/11', snippet: 'TS' },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            organic_results: [
              { title: 'Full Stack at Linear', link: 'https://jobs.ashbyhq.com/linear/22', snippet: 'React' },
            ],
          }),
        });

      global.fetch = fetchMock as unknown as typeof fetch;

      const provider = googleDork({
        backend: 'ddg',
        fallbackBackends: ['serpapi'],
        serpApiKey: 'serp-test-key',
        atsSites: ['boards.greenhouse.io', 'jobs.ashbyhq.com'],
        sitesPerBatch: 1,
        delayMs: 0,
      });

      const jobs = await provider.fetchJobs!('TypeScript');

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(String(fetchMock.mock.calls[0][0])).toContain('html.duckduckgo.com');
      expect(String(fetchMock.mock.calls[1][0])).toContain('serpapi.com/search.json');
      expect(String(fetchMock.mock.calls[2][0])).toContain('serpapi.com/search.json');
      expect(jobs.map((j) => j.company)).toEqual(['Stripe', 'Linear']);
    });
  });
});
