import { AgentLlmService } from '../../agent/agent-llm.service';
import { StagehandBrowserService } from '../../browser/stagehand-browser.service';
import type { LioApplyHomeService } from '../../../config/lioapply-home.service';
import type { JobConfigService } from '../../../config/job-config.service';
import { createClassifierService } from '../classifier.service';
import { createProviders } from './index';
import { CvLlmService } from '../../cv/cv-llm.service';
import type { CvConfigService } from '../../cv/cv-config.service';

describe('provedores com seleção explícita', () => {
  function readBody(init?: RequestInit): Record<string, unknown> {
    if (typeof init?.body !== 'string') throw new Error('Corpo JSON ausente');
    return JSON.parse(init.body) as Record<string, unknown>;
  }

  const env = process.env;
  beforeEach(() => {
    process.env = {
      GROQ_API_KEY: 'groq-test',
      OPENAI_API_KEY: 'direct-test',
      DEFTROUTER_API_KEY: 'gateway-test',
    };
  });
  afterEach(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  function cv(provider: string, fallbackProviders?: string[]) {
    return new CvLlmService({
      getCvOptimizationConfig: () => ({ provider, fallbackProviders }),
    } as CvConfigService);
  }

  it('não expõe o currículo a novos serviços só porque há chaves no ambiente', () => {
    expect(cv('deftrouter').resolveProviderChain()).toHaveLength(1);
    const chain = cv('auto').resolveProviderChain();
    expect(chain.map(({ provider }) => provider.id)).toEqual(['groq']);
  });

  it('respeita a ordem escolhida, ignora duplicatas e pula chaves ausentes', () => {
    const order = ['deftrouter', 'openai', 'deftrouter'];
    const providers = () =>
      cv('groq', order)
        .resolveProviderChain()
        .map(({ provider }) => provider.id);
    expect(providers()).toEqual(['groq', 'deftrouter', 'openai']);
    delete process.env.DEFTROUTER_API_KEY;
    expect(providers()).toEqual(['groq', 'openai']);
    expect(() => cv('deftrouter').resolveLlmProvider()).toThrow(
      /DEFTROUTER_API_KEY/,
    );
  });

  it('não mistura uma URL personalizada preexistente com a chave do preset', () => {
    const custom = createProviders({
      openai: { baseUrl: 'https://local.invalid/chat', model: 'local' },
    }).find((p) => p.id === 'openai')!;
    expect(custom.resolveChatConfig().apiKey).not.toBe('direct-test');
  });

  it('só adiciona os novos serviços à classificação por solicitação', () => {
    const classifier = (fallbackProviders?: string[]) =>
      createClassifierService({
        getClassifierConfig: () => ({ provider: 'groq', fallbackProviders }),
      } as unknown as JobConfigService);
    expect(classifier().getFallbackProviderNames()).toEqual([]);
    expect(
      classifier(['deftrouter', 'openai']).getFallbackProviderNames(),
    ).toEqual(['deftrouter (openai-gpt-5-4-mini)', 'openai (gpt-5.4-mini)']);
  });

  it.each(['openai', 'deftrouter'])(
    'usa max_completion_tokens ao classificar com %s',
    async (id) => {
      const provider = createProviders().find((p) => p.id === id)!;
      const request = jest.spyOn(global, 'fetch').mockResolvedValue(
        Response.json({
          choices: [{ message: { content: '{"vaga":0.75}' } }],
        }),
      );
      const client = provider.createClient({ provider: id })!.client;
      const result = await client.systemOne({
        state: {},
        questions: {
          vaga: {
            type: 'noul',
            instructions: 'Remoto?',
            criteria: { true: 'sim', false: 'não' },
          },
        },
      });
      expect(result.answers.vaga.noul).toBe(0.75);
      const body = readBody(request.mock.calls[0][1]);
      expect(body.max_completion_tokens).toBeGreaterThan(0);
      expect(body).not.toHaveProperty('max_tokens');
      expect(body).not.toHaveProperty('temperature');
    },
  );

  it.each([
    ['openai', 'api.openai.com', 'gpt-5.4-mini', 'direct-test'],
    ['deftrouter', 'api.deftrouter.com', 'openai-gpt-5-4-mini', 'gateway-test'],
  ])('usa somente a chave e o endereço de %s', async (id, host, model, key) => {
    process.env.CV_BASE_URL = 'https://previous.invalid';
    process.env.CV_API_KEY = 'previous';
    const config = cv(id).resolveLlmProvider();
    const provider = createProviders().find((p) => p.id === id)!;
    const messages = [
      { role: 'user' as const, content: 'Responda em JSON. Ação · 日本語' },
    ];
    const request = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: '{}' } }] }),
      );
    await expect(provider.chatCompletion(messages, config)).resolves.toBe('{}');
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(`https://${host}/v1/chat/completions`);
    expect(new Headers(init?.headers).get('authorization')).toBe(
      `Bearer ${key}`,
    );
    expect(readBody(init)).toEqual({
      model,
      messages,
      response_format: { type: 'json_object' },
    });
  });

  it.each([
    ['openai', 'api.openai.com', 'direct-test'],
    ['deftrouter', 'api.deftrouter.com', 'gateway-test'],
  ])(
    'envia ferramentas e respeita o modelo selecionado em %s',
    async (provider, host, key) => {
      const home = {
        readConfig: () => ({
          ai: { provider, model: 'selected' },
          browser: {},
        }),
      } as unknown as LioApplyHomeService;
      const request = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          Response.json({
            choices: [
              {
                message: {
                  tool_calls: [
                    { id: 'one', function: { name: 'list', arguments: '{}' } },
                  ],
                },
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ choices: [{ message: { content: 'ok' } }] }),
        );
      const messages = [{ role: 'user' as const, content: 'Listar' }];
      const result = await new AgentLlmService(home).generateTurn(messages, [
        {
          name: 'list',
          description: 'Listar',
          parameters: { type: 'object' },
          execute: jest.fn(),
        },
      ]);
      expect(result.toolCalls).toEqual([
        { id: 'one', name: 'list', arguments: {} },
      ]);
      expect(readBody(request.mock.calls[0][1])).toMatchObject({
        tools: [{ function: { name: 'list' } }],
      });

      const client = new StagehandBrowserService(home).resolveStagehandModel();
      if (provider === 'openai') {
        expect(client).toEqual({ modelName: 'openai/selected', apiKey: key });
        expect(request).toHaveBeenCalledTimes(1);
        return;
      }
      if (!client || !('generate' in client))
        throw new Error('ClientLLM ausente');
      const out: unknown = await client.generate({ messages });
      expect(out).toMatchObject({ content: { text: 'ok' } });
      expect(request).toHaveBeenCalledTimes(2);
      for (const [url, init] of request.mock.calls) {
        expect(url).toBe(`https://${host}/v1/chat/completions`);
        expect(new Headers(init?.headers).get('authorization')).toBe(
          `Bearer ${key}`,
        );
        expect(readBody(init).model).toBe('selected');
      }
    },
  );
});
