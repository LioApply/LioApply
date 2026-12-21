import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import { AgentTool } from '../../interfaces/agent/agent.interface';
import { AgentLlmService } from './agent-llm.service';

describe('AgentLlmService', () => {
  let tmpDir: string;
  let homeService: LioApplyHomeService;
  let service: AgentLlmService;
  let prevGeminiKey: string | undefined;
  let prevOpenRouterKey: string | undefined;
  let prevGroqKey: string | undefined;

  const sampleTools: AgentTool[] = [
    {
      name: 'browser_extract',
      description: 'Extract data',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({}),
    },
  ];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-agent-llm-'));
    homeService = new LioApplyHomeService(tmpDir);
    service = new AgentLlmService(homeService);
    prevGeminiKey = process.env.GEMINI_API_KEY;
    prevOpenRouterKey = process.env.OPEN_ROUTER_API_KEY;
    prevGroqKey = process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'gem-test-key';
    process.env.OPEN_ROUTER_API_KEY = 'or-test-key';
    process.env.GROQ_API_KEY = 'groq-test-key';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevOpenRouterKey === undefined) delete process.env.OPEN_ROUTER_API_KEY;
    else process.env.OPEN_ROUTER_API_KEY = prevOpenRouterKey;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  });

  it('captures Gemini thoughtSignature, strips thought text, echoes signature back, and merges consecutive tool responses', async () => {
    homeService.updateConfig({
      ai: { provider: 'gemini', model: 'gemini-3-flash-preview' },
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: 'Calling tools...' },
                  {
                    functionCall: {
                      name: 'browser_extract',
                      args: { instruction: 'jobs' },
                    },
                    thoughtSignature: 'sig-abc-123',
                  },
                  {
                    functionCall: {
                      name: 'browser_observe',
                      args: {},
                    },
                  },
                ],
              },
            },
          ],
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [
            { content: { parts: [{ text: 'Done!' }] } },
          ],
        }),
      } as any);

    const turn1 = await service.generateTurn(
      [{ role: 'user', content: 'Find jobs' }],
      sampleTools,
    );

    expect(turn1.content).toBe('Calling tools...');
    expect(turn1.toolCalls).toHaveLength(2);
    expect(turn1.toolCalls[0].thoughtSignature).toBe('sig-abc-123');
    expect(turn1.toolCalls[1].thoughtSignature).toBeUndefined();

    await service.generateTurn(
      [
        { role: 'user', content: 'Find jobs' },
        {
          role: 'assistant',
          content: turn1.content,
          toolCalls: turn1.toolCalls,
        },
        {
          role: 'tool',
          toolCallId: turn1.toolCalls[0].id,
          name: 'browser_extract',
          content: '{"jobs":[]}',
        },
        {
          role: 'tool',
          toolCallId: turn1.toolCalls[1].id,
          name: 'browser_observe',
          content: '{"actions":[]}',
        },
      ],
      sampleTools,
    );

    const secondBody = JSON.parse(fetchSpy.mock.calls[1][1]?.body as string);
    expect(secondBody.contents).toHaveLength(3);
    expect(secondBody.contents[1]).toEqual({
      role: 'model',
      parts: [
        { text: 'Calling tools...' },
        {
          functionCall: {
            name: 'browser_extract',
            args: { instruction: 'jobs' },
          },
          thoughtSignature: 'sig-abc-123',
        },
        {
          functionCall: { name: 'browser_observe', args: {} },
        },
      ],
    });
    expect(secondBody.contents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: 'browser_extract',
            response: { result: '{"jobs":[]}' },
          },
        },
        {
          functionResponse: {
            name: 'browser_observe',
            response: { result: '{"actions":[]}' },
          },
        },
      ],
    });
  });

  it('uses skip_thought_signature_validator and Gemini preset model when falling back from Groq', async () => {
    homeService.updateConfig({
      ai: {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        fallbackProviders: ['gemini'],
      },
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => 'service unavailable',
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Fallback ok' }] } }],
        }),
      } as any);

    const res = await service.generateTurn(
      [
        { role: 'user', content: 'Run tools' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'c1', name: 'browser_extract', arguments: { instruction: 'a' } },
            { id: 'c2', name: 'browser_observe', arguments: {} },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'c1',
          name: 'browser_extract',
          content: 'ok',
        },
      ],
      sampleTools,
    );

    expect(res.content).toBe('Fallback ok');
    const geminiUrl = String(fetchSpy.mock.calls[1][0]);
    expect(geminiUrl).toContain('gemini-2.5-flash-lite');
    expect(geminiUrl).not.toContain('gpt-oss-120b');

    const geminiBody = JSON.parse(fetchSpy.mock.calls[1][1]?.body as string);
    expect(geminiBody.contents[1].parts[0].thoughtSignature).toBe(
      'skip_thought_signature_validator',
    );
    expect(geminiBody.contents[1].parts[1].thoughtSignature).toBeUndefined();
  });

  it('captures and echoes extra_content.google.thought_signature on OpenAI-compatible providers', async () => {
    homeService.updateConfig({
      ai: { provider: 'openrouter', model: 'google/gemini-3-flash-preview' },
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_or_1',
                    type: 'function',
                    function: { name: 'browser_extract', arguments: '{}' },
                    extra_content: {
                      google: { thought_signature: 'or-sig-999' },
                    },
                  },
                ],
              },
            },
          ],
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'All set' } }],
        }),
      } as any);

    const turn1 = await service.generateTurn(
      [{ role: 'user', content: 'Hi' }],
      sampleTools,
    );
    expect(turn1.toolCalls[0].thoughtSignature).toBe('or-sig-999');

    await service.generateTurn(
      [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: '', toolCalls: turn1.toolCalls },
        { role: 'tool', toolCallId: 'call_or_1', name: 'browser_extract', content: '{}' },
      ],
      sampleTools,
    );

    const secondBody = JSON.parse(fetchSpy.mock.calls[1][1]?.body as string);
    expect(secondBody.messages[1].tool_calls[0].extra_content).toEqual({
      google: { thought_signature: 'or-sig-999' },
    });
  });

  it('sanitizes leading non-user turns, merges consecutive model text before functionCall, and drops orphaned functionCall turns', async () => {
    homeService.updateConfig({
      ai: { provider: 'gemini', model: 'gemini-3-flash-preview' },
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Sanitized ok' }] } }],
        }),
      } as any);

    await service.generateTurn(
      [
        { role: 'tool', toolCallId: 'old', name: 'old_tool', content: 'stale' },
        { role: 'assistant', content: 'stale assistant' },
        { role: 'user', content: 'Start' },
        { role: 'assistant', content: 'Checking now' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'fc1',
              name: 'browser_extract',
              arguments: { instruction: 'jobs' },
              thoughtSignature: 'sig-1',
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'fc1',
          name: 'browser_extract',
          content: '{"jobs":[]}',
        },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'orphan', name: 'browser_navigate', arguments: { url: 'x' } },
          ],
        },
        { role: 'user', content: 'Next question' },
      ],
      sampleTools,
    );

    const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Start' }] },
      {
        role: 'model',
        parts: [
          { text: 'Checking now' },
          {
            functionCall: {
              name: 'browser_extract',
              args: { instruction: 'jobs' },
            },
            thoughtSignature: 'sig-1',
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'browser_extract',
              response: { result: '{"jobs":[]}' },
            },
          },
        ],
      },
      { role: 'user', parts: [{ text: 'Next question' }] },
    ]);
  });

  it('calls NVIDIA NIM endpoint with NVIDIA_API_KEY and default Nemotron model', async () => {
    const prevNvidiaKey = process.env.NVIDIA_API_KEY;
    process.env.NVIDIA_API_KEY = 'nvapi-test-key';
    homeService.updateConfig({
      ai: { provider: 'nvidia', model: undefined },
    });

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'NVIDIA ok' } }],
        }),
      } as any);

    try {
      const res = await service.generateTurn(
        [{ role: 'user', content: 'Hello' }],
        sampleTools,
      );
      expect(res.content).toBe('NVIDIA ok');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://integrate.api.nvidia.com/v1/chat/completions',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer nvapi-test-key',
          }),
        }),
      );
      const sentBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(sentBody.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    } finally {
      if (prevNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevNvidiaKey;
    }
  });
});
