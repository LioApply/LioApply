import { LioApplyHomeService } from '../../config/lioapply-home.service';
import { BaseCvData } from '../../interfaces/cv/cv.interface';
import { buildFriendlyProviderExhaustedMessage } from '../../utils/provider-fallback';
import { CvConfigService } from './cv-config.service';
import { CvLlmService } from './cv-llm.service';
import { buildAtsCvOptimizationPrompt } from './prompts/cv-ats.prompt';

describe('CvConfigService & provider-fallback messages', () => {
  const prevProvider = process.env.CV_PROVIDER;
  const prevModel = process.env.CV_MODEL;
  const prevFallbacks = process.env.CV_FALLBACK_PROVIDERS;

  beforeEach(() => {
    delete process.env.CV_PROVIDER;
    delete process.env.CV_MODEL;
    delete process.env.CV_FALLBACK_PROVIDERS;
  });

  afterEach(() => {
    if (prevProvider === undefined) delete process.env.CV_PROVIDER;
    else process.env.CV_PROVIDER = prevProvider;
    if (prevModel === undefined) delete process.env.CV_MODEL;
    else process.env.CV_MODEL = prevModel;
    if (prevFallbacks === undefined) delete process.env.CV_FALLBACK_PROVIDERS;
    else process.env.CV_FALLBACK_PROVIDERS = prevFallbacks;
  });

  it('falls back to ~/.lioapply/config.yaml ai.* when jobs.config.yaml and envs are unset', () => {
    const mockHome = {
      readConfig: jest.fn().mockReturnValue({
        ai: {
          provider: 'openrouter',
          model: 'google/gemini-2.5-flash',
          fallbackProviders: ['gemini'],
        },
      }),
      getPaths: jest.fn().mockReturnValue({ cvFile: '/nonexistent/cv.yaml' }),
    };

    const service = new CvConfigService(
      undefined,
      mockHome as unknown as LioApplyHomeService,
    );
    const cfg = service.getCvOptimizationConfig();

    expect(cfg.provider).toBe('openrouter');
    expect(cfg.model).toBe('google/gemini-2.5-flash');
    expect(cfg.fallbackProviders).toEqual(['gemini']);
  });

  it('lets CV_PROVIDER, CV_MODEL, and CV_FALLBACK_PROVIDERS override ~/.lioapply/config.yaml', () => {
    process.env.CV_PROVIDER = 'gemini';
    process.env.CV_MODEL = 'gemini-2.5-flash-lite';
    process.env.CV_FALLBACK_PROVIDERS = 'openrouter';

    const mockHome = {
      readConfig: jest.fn().mockReturnValue({
        ai: {
          provider: 'openrouter',
          model: 'openrouter/free',
          fallbackProviders: ['groq'],
        },
      }),
      getPaths: jest.fn().mockReturnValue({ cvFile: '/nonexistent/cv.yaml' }),
    };

    const service = new CvConfigService(
      undefined,
      mockHome as unknown as LioApplyHomeService,
    );
    const cfg = service.getCvOptimizationConfig();

    expect(cfg.provider).toBe('gemini');
    expect(cfg.model).toBe('gemini-2.5-flash-lite');
    expect(cfg.fallbackProviders).toEqual(['openrouter']);
  });

  it('prefers ~/.lioapply/config.yaml cv.* over ai.* and does not leak ai.model to another provider', () => {
    const mockHome = {
      readConfig: jest.fn().mockReturnValue({
        ai: {
          provider: 'groq',
          model: 'llama-custom-chat',
          fallbackProviders: ['openrouter'],
        },
        cv: {
          provider: 'gemini',
        },
      }),
      getPaths: jest.fn().mockReturnValue({ cvFile: '/nonexistent/cv.yaml' }),
    };

    const service = new CvConfigService(
      undefined,
      mockHome as unknown as LioApplyHomeService,
    );
    const cfg = service.getCvOptimizationConfig();

    expect(cfg.provider).toBe('gemini');
    expect(cfg.model).toBeUndefined();
    expect(cfg.fallbackProviders).toEqual(['openrouter']);
  });

  it('labels timeout, auth/block, quota, and generic errors accurately', () => {
    expect(
      buildFriendlyProviderExhaustedMessage(
        'cv',
        ['openrouter'],
        'TimeoutError: The operation was aborted due to timeout',
      ),
    ).toContain('Timeout na chamada de IA');

    expect(
      buildFriendlyProviderExhaustedMessage(
        'cv',
        ['groq'],
        'HTTP 403: error code: 1010',
      ),
    ).toContain('Acesso negado ou bloqueado');

    expect(
      buildFriendlyProviderExhaustedMessage(
        'cv',
        ['groq'],
        'HTTP 429: Rate limit exceeded',
      ),
    ).toContain('Limite de IA atingido');

    expect(
      buildFriendlyProviderExhaustedMessage(
        'cv',
        ['openrouter'],
        'HTTP 500: Internal server error',
      ),
    ).toContain('Falha na chamada de IA');
  });

  it('parses tailored CV JSON safely when baseCv omits optional arrays (no undefined.length crash)', () => {
    const llm = new CvLlmService(new CvConfigService());
    const partialBase = {
      name: 'Dev Test',
      summary: 'Resumo original',
      experience: [
        {
          title: 'Dev',
          company: 'Acme',
          location: 'Remoto',
          dates: '2023 - Atual',
          description: ['Backend Node.js'],
        },
      ],
    } as unknown as BaseCvData;

    const llmReply = JSON.stringify({
      summary: 'Resumo adaptado',
      experience: [
        {
          title: 'Backend Developer',
          company: 'Acme',
          description: ['API Node.js e TypeScript'],
        },
      ],
      projects: [{ name: 'Inventado', description: ['Fake'] }],
      education: [{ institution: 'Fake Uni', degree: 'CS' }],
      languages: [{ language: 'English', level: 'Fluent' }],
    });

    const patch = llm.parseTailoredPatchJson(llmReply, partialBase);
    expect(patch.summary).toBe('Resumo adaptado');
    expect(patch.experience).toHaveLength(1);
    expect(patch.projects).toEqual([]);
    expect(patch.education).toEqual([]);
    expect(patch.languages).toEqual([]);
  });

  it('uses compact minimal prompt for same-language CV optimization and full prompt for cross-language', () => {
    const ptBase = {
      name: 'Dev',
      headline: 'Desenvolvedor Backend Node.js',
      summary: 'Experiência com desenvolvimento de APIs REST e PostgreSQL.',
      experience: [
        {
          title: 'Dev',
          company: 'Acme',
          location: 'Remoto',
          dates: '2023 - Atual',
          description: ['APIs em Node.js'],
        },
      ],
      projects: [{ name: 'Projeto X', description: ['Descricao'] }],
      education: [{ institution: 'UFX', degree: 'CS', dates: '2020-2024' }],
      languages: [{ language: 'Português', level: 'Nativo' }],
      technologies: { backend: 'Node.js' },
    } as unknown as BaseCvData;

    const sameLang = buildAtsCvOptimizationPrompt(ptBase, {
      title: 'Desenvolvedor Backend Node.js',
      description: 'Buscamos experiência com APIs REST, Node.js e TypeScript.',
    });
    expect(sameLang[0].content).toContain('Método Google XYZ');
    expect(sameLang[1].content).toContain('Projeto X');
    expect(sameLang[1].content).not.toContain('UFX');
    expect(sameLang[1].content).not.toContain('sectionTitles');

    const crossLang = buildAtsCvOptimizationPrompt(ptBase, {
      title: 'Senior Backend Engineer',
      description:
        'We are looking for a backend engineer experienced with Node.js, TypeScript, and PostgreSQL.',
    });
    expect(crossLang[0].content).toContain('Método Google XYZ');
    expect(crossLang[1].content).toContain('UFX');
    expect(crossLang[1].content).toContain('sectionTitles');
  });
});
