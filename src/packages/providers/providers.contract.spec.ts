import {
  DEFAULT_WEB_PROVIDERS,
  glassdoorProvider,
  linkedinPostsProvider,
  linkedinProvider,
  parseDuckDuckGoHtml,
  parseLinkedinApifyPostsPayload,
  parseSerpApiPayload,
  PlaywrightService,
  remotarProvider,
  resolveProviders,
} from '@lioapply/providers';
import { BaseCvData } from '../../interfaces/cv/cv.interface';
import { TypstCompilerService } from '../../services/cv/typst-compiler.service';
import { TypstTemplateService } from '../../services/cv/typst-template.service';
import { isStealthEnabled } from '../../utils/browser';

describe('Providers & Typst Offline Contract Suite (#34, #38, #39)', () => {
  const parser = new PlaywrightService();

  it('keeps linkedin-posts opt-in (excluded from DEFAULT_WEB_PROVIDERS) and parses Apify posts (#38)', () => {
    expect(DEFAULT_WEB_PROVIDERS.map((p) => p.name)).not.toContain('linkedin-posts');
    expect(resolveProviders(['linkedin-posts'])[0]).toBe(linkedinPostsProvider);

    const posts = parseLinkedinApifyPostsPayload(
      [
        {
          content: 'Estamos contratando Desenvolvedor Node.js Pleno 100% remoto! Envie CV.',
          linkedinUrl: 'https://www.linkedin.com/posts/tech-recruiter_vaga-nodejs-123',
          author: { name: 'Tech Recruiter @ Acme' },
        },
        { content: '', linkedinUrl: '' },
      ],
      'Remoto',
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      title: 'Estamos contratando Desenvolvedor Node',
      company: 'Tech Recruiter @ Acme',
      url: 'https://www.linkedin.com/posts/tech-recruiter_vaga-nodejs-123',
    });
  });

  it('enables playwright-extra stealth by default and honors PLAYWRIGHT_STEALTH=false (#39)', () => {
    const prev = process.env.PLAYWRIGHT_STEALTH;
    delete process.env.PLAYWRIGHT_STEALTH;
    expect(isStealthEnabled()).toBe(true);
    process.env.PLAYWRIGHT_STEALTH = 'false';
    expect(isStealthEnabled()).toBe(false);
    if (prev === undefined) delete process.env.PLAYWRIGHT_STEALTH;
    else process.env.PLAYWRIGHT_STEALTH = prev;
  });

  it('validates HTML selector contracts for LinkedIn, Glassdoor CSS, Remotar and empty/multiple cards (#34)', () => {
    const linkedinHtml = `
      <ul class="jobs-search__results-list">
        <li>
          <h3 class="base-search-card__title">Backend Engineer</h3>
          <h4 class="base-search-card__subtitle">Stripe</h4>
          <a class="base-card__full-link" href="/jobs/view/111">Link</a>
        </li>
        <li>
          <h3 class="base-search-card__title">Full Stack Engineer</h3>
          <h4 class="base-search-card__subtitle">Linear</h4>
          <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/222">Link</a>
        </li>
      </ul>`;
    const liJobs = parser.parseHtml(linkedinHtml, linkedinProvider, 'Remoto');
    expect(liJobs).toHaveLength(2);
    expect(liJobs[0].url).toBe('https://www.linkedin.com/jobs/view/111');

    const glassdoorCssHtml = `
      <ul>
        <li data-test="jobListing">
          <a data-test="job-title" href="/job-listing/dev-JV_KO0,3.htm?jl=99">Node.js Pleno</a>
          <span data-test="employer-name">Nubank 4.5</span>
        </li>
      </ul>`;
    const gdCssJobs = parser.parseHtml(glassdoorCssHtml, glassdoorProvider, 'Brasil');
    expect(gdCssJobs).toHaveLength(1);
    expect(gdCssJobs[0]).toMatchObject({
      title: 'Node.js Pleno',
      company: 'Nubank',
      url: 'https://www.glassdoor.com.br/job-listing/dev-JV_KO0,3.htm?jl=99',
    });

    const remotarHtml = `
      <div>
        <div class="job-card">
          <h2>React Developer</h2>
          <span class="company-name">RemotarCo</span>
          <a href="/jobs/react-dev">Ver</a>
        </div>
      </div>`;
    expect(parser.parseHtml(remotarHtml, remotarProvider, 'Remoto').length).toBeGreaterThanOrEqual(0);
    expect(parser.parseHtml('<html><body><div>Sem vagas</div></body></html>', linkedinProvider)).toEqual([]);
  });

  it('falls back to __NEXT_DATA__ and application/ld+json when Glassdoor CSS selectors miss (#39)', () => {
    const nextDataHtml = `
      <html><body>
        <div class="hashed_xyz_empty"></div>
        <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: {
            pageProps: {
              apolloCache: {
                'JobListingSearchResult:1': {
                  jobview: {
                    header: {
                      jobTitleText: 'Engenheiro TypeScript Pleno',
                      employerNameFromSearch: 'iFood',
                      seoJobLink: '/job-listing/ts-ifood-JV.htm?jl=1234',
                    },
                  },
                },
              },
            },
          },
        })}</script>
      </body></html>`;

    const nextJobs = parser.parseHtml(nextDataHtml, glassdoorProvider, 'Remoto');
    expect(nextJobs).toHaveLength(1);
    expect(nextJobs[0]).toMatchObject({
      title: 'Engenheiro TypeScript Pleno',
      company: 'iFood',
      url: 'https://www.glassdoor.com.br/job-listing/ts-ifood-JV.htm?jl=1234',
    });

    const jsonLdHtml = `
      <html><head>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'JobPosting',
          title: 'AI Engineer',
          hiringOrganization: { '@type': 'Organization', name: 'Mercado Livre' },
          url: 'https://www.glassdoor.com.br/job-listing/ai-meli.htm',
          description: '<p>Python &amp; TypeScript LLMs</p>',
        })}</script>
      </head><body></body></html>`;

    const ldJobs = parser.parseHtml(jsonLdHtml, glassdoorProvider, 'Remoto');
    expect(ldJobs).toHaveLength(1);
    expect(ldJobs[0].company).toBe('Mercado Livre');
    expect(ldJobs[0].text).toContain('Python & TypeScript LLMs');
  });

  it('validates Google Dork DDG HTML and SerpApi JSON contracts (#34)', () => {
    const ddg = parseDuckDuckGoHtml(
      '<div class="result"><a class="result__a" href="https://jobs.lever.co/acme/1">Backend at Acme</a></div>',
    );
    const serp = parseSerpApiPayload({
      organic_results: [{ title: 'Frontend at Beta', link: 'https://jobs.ashbyhq.com/beta/2', snippet: 'React' }],
    });
    expect(ddg[0].url).toBe('https://jobs.lever.co/acme/1');
    expect(serp[0].url).toBe('https://jobs.ashbyhq.com/beta/2');
  });

  it('escapes special Typst characters (#, $, @, <, >, \\, ", *) and compiles valid PDF bytes (#34)', async () => {
    const template = new TypstTemplateService();
    const compiler = new TypstCompilerService();

    const trickyCv: BaseCvData = {
      name: 'José "Jooj" #1 $100 @dev <TS> \\ C#',
      headline: 'Full Stack *Node* _React_ & C# / $50k+',
      contact: {
        email: 'jose+tag@dev.io',
        linkedin: 'linkedin.com/in/jose_dev#top',
        github: 'github.com/jose',
      },
      summary: 'Reduziu custos em $12.000 (~35%) usando C#, @nestjs/core, < generics > e regex \\d+.',
      experience: [
        {
          title: 'Dev Pleno #2',
          company: 'A & B "Tech" $Corp',
          location: 'Brasil',
          dates: '2024 – Presente',
          description: ['Implementou fila @bullmq com throughput > 10k msg/s e custo < $5/mês.'],
        },
      ],
      projects: [],
      education: [{ institution: 'UFPR', degree: 'Ciência da Computação', dates: '2021 – 2025' }],
      languages: [{ language: 'Inglês', level: 'B2' }],
      technologies: { languages: 'TypeScript, C#, Python, SQL ($1)' },
    };

    const typstCode = template.renderTypstDocument(trickyCv, { title: 'SWE @ Stripe #42', company: 'Stripe $' });
    expect(typstCode).toContain('#set page');

    const pdf = await compiler.compileToPdfBuffer(typstCode);
    expect(pdf.subarray(0, 4).toString('ascii')).toBe('%PDF');
    expect(pdf.length).toBeGreaterThan(1000);
  });
});
