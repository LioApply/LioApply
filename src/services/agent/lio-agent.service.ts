import { Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  AgentMessage,
  AgentRunResult,
  AgentTool,
} from '../../interfaces/agent/agent.interface';
import {
  CreateApplicationDto,
  UpdateApplicationDto,
} from '../../interfaces/applications/application.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { extractTextFromFile } from '../../utils/file-import';
import { ApplicationTrackingService } from '../applications/application-tracking.service';
import { StagehandBrowserService } from '../browser/stagehand-browser.service';
import { CvOptimizationService } from '../cv/cv-optimization.service';
import { AgentLlmService } from './agent-llm.service';

const MAX_AGENT_STEPS = 12;
const MAX_HISTORY_MESSAGES = 30;
const MAX_TOOL_RESULT_CHARS = 8000;

function truncateToolResult(content: string): string {
  if (content.length <= MAX_TOOL_RESULT_CHARS) return content;
  return `${content.slice(0, MAX_TOOL_RESULT_CHARS)}\n... [truncado para economizar tokens; use browser_extract com selector CSS mais específico se precisar de outra seção]`;
}

interface AgentSessionState {
  messages: AgentMessage[];
  pending?: {
    toolCallId: string;
    toolName: string;
    arguments: Record<string, any>;
  };
  pendingHandoff?: {
    handoffId: string;
    sessionId: string;
    toolCallId: string;
    toolName: string;
  };
}

@Injectable()
export class LioAgentService {
  private readonly logger = new Logger(LioAgentService.name);
  private readonly tools = new Map<string, AgentTool>();
  private readonly sessions = new Map<string, AgentSessionState>();
  private readonly fallbackTracking: ApplicationTrackingService;

  constructor(
    private readonly homeService: LioApplyHomeService,
    private readonly llm: AgentLlmService,
    private readonly browser: StagehandBrowserService,
    @Optional() private readonly cvService?: CvOptimizationService,
    @Optional() private readonly trackingService?: ApplicationTrackingService,
  ) {
    this.fallbackTracking = new ApplicationTrackingService(
      new ApplicationRepository(this.homeService.getPaths().applicationsFile),
    );
    this.registerDefaultTools();
  }

  registerTool(tool: AgentTool): void {
    this.tools.set(tool.name, tool);
  }

  listTools(): AgentTool[] {
    return Array.from(this.tools.values());
  }

  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  async chat(sessionId: string, userMessage: string): Promise<AgentRunResult> {
    const session = this.getOrCreateSession(sessionId);

    if (session.pendingHandoff) {
      const h = session.pendingHandoff;
      session.pendingHandoff = undefined;
      const normalized = userMessage.trim().toLowerCase();
      const ready = [
        'pronto',
        'continuar',
        'continue',
        'ok',
        'feito',
        'done',
        'voltei',
        's',
        'sim',
      ].includes(normalized);
      if (ready) {
        const resumed = await this.browser.resumeAfterHandoff(
          h.handoffId,
          h.sessionId,
        );
        session.messages.push({
          role: 'tool',
          toolCallId: h.toolCallId,
          name: h.toolName,
          content: JSON.stringify({
            handoffCompleted: true,
            ...resumed,
          }),
        });
        return this.runLoop(session);
      }
      session.messages.push({
        role: 'tool',
        toolCallId: h.toolCallId,
        name: h.toolName,
        content: JSON.stringify({
          handoffCancelled: true,
          reason: 'Usuário enviou outra mensagem antes de concluir o handoff.',
        }),
      });
    }

    if (session.pending) {
      const normalized = userMessage.trim().toLowerCase();
      const confirmed = ['s', 'sim', 'y', 'yes', 'confirmar', 'confirmo'].includes(
        normalized,
      );
      const cancelled = ['n', 'nao', 'não', 'no', 'cancelar', 'cancela'].includes(
        normalized,
      );
      const pending = session.pending;
      session.pending = undefined;
      if (confirmed || cancelled) {
        const output = confirmed
          ? await this.executeToolSafely(pending.toolName, pending.arguments)
          : JSON.stringify({ cancelled: true, reason: 'Cancelado pelo usuário.' });
        session.messages.push({
          role: 'tool',
          toolCallId: pending.toolCallId,
          name: pending.toolName,
          content: truncateToolResult(output),
        });
        return this.runLoop(session);
      }
      session.messages.push({
        role: 'tool',
        toolCallId: pending.toolCallId,
        name: pending.toolName,
        content: JSON.stringify({
          cancelled: true,
          reason: 'Usuário enviou outra mensagem.',
        }),
      });
    }

    session.messages.push({ role: 'user', content: userMessage });
    return this.runLoop(session);
  }

  private async runLoop(session: AgentSessionState): Promise<AgentRunResult> {
    const systemPrompt = this.buildSystemPrompt();
    let steps = 0;

    while (steps < MAX_AGENT_STEPS) {
      steps += 1;
      const sliced = session.messages.slice(-MAX_HISTORY_MESSAGES);
      const firstUserIdx = sliced.findIndex((m) => m.role === 'user');
      const trimmedHistory =
        firstUserIdx > 0 ? sliced.slice(firstUserIdx) : sliced;
      const turn = await this.llm.generateTurn(
        [{ role: 'system', content: systemPrompt }, ...trimmedHistory],
        this.listTools(),
      );

      if (!turn.toolCalls.length) {
        const reply = turn.content || 'Pronto.';
        session.messages.push({ role: 'assistant', content: reply });
        return { reply, steps };
      }

      session.messages.push({
        role: 'assistant',
        content: turn.content || '',
        toolCalls: turn.toolCalls,
      });

      for (const tc of turn.toolCalls) {
        const tool = this.tools.get(tc.name);
        if (tool?.requiresConfirmation) {
          session.pending = {
            toolCallId: tc.id,
            toolName: tc.name,
            arguments: tc.arguments,
          };
          const preview = `Confirma executar **${tc.name}** com ${JSON.stringify(tc.arguments)}? (sim/não)`;
          return {
            reply: preview,
            steps,
            pendingConfirmation: {
              toolName: tc.name,
              arguments: tc.arguments,
            },
          };
        }

        const result = await this.executeToolSafely(tc.name, tc.arguments);
        try {
          const parsed = JSON.parse(result) as Record<string, any>;
          if (parsed?.handoffUrl && parsed?.handoffId) {
            session.pendingHandoff = {
              handoffId: String(parsed.handoffId),
              sessionId: String(parsed.sessionId || ''),
              toolCallId: tc.id,
              toolName: tc.name,
            };
            const handoffMsg = [
              `🔐 **Intervenção manual necessária** (${parsed.blockedGate || 'CAPTCHA/Challenge'})`,
              `• Página: ${parsed.url || ''}`,
              `• Assuma o controle do navegador aqui: ${parsed.handoffUrl}`,
              'Resolva a verificação/login, clique em **"Concluí — Devolver controle ao Lio"** e responda **`pronto`** aqui para eu continuar.',
            ].join('\n');
            return { reply: handoffMsg, steps };
          }
        } catch {
          // Non-JSON tool output
        }

        session.messages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content: truncateToolResult(result),
        });
      }
    }

    const fallbackReply =
      'Atingi o limite máximo de passos para esta solicitação. Pode detalhar o próximo passo?';
    session.messages.push({ role: 'assistant', content: fallbackReply });
    return { reply: fallbackReply, steps };
  }

  private async executeToolSafely(
    name: string,
    args: Record<string, any>,
  ): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) return JSON.stringify({ error: `Tool desconhecida: ${name}` });
    try {
      const res = await tool.execute(args || {});
      return JSON.stringify(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Erro na tool ${name}: ${msg}`);
      return JSON.stringify({ error: msg });
    }
  }

  private getOrCreateSession(sessionId: string): AgentSessionState {
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, { messages: [] });
    }
    return this.sessions.get(sessionId)!;
  }

  private buildSystemPrompt(): string {
    const cfg = this.homeService.readConfig();
    const hasCv = Boolean(this.homeService.readCvYaml());
    const activeSources = cfg.sources
      .filter((s) => s.enabled)
      .map((s) => `${s.id} (${s.url || s.type})`)
      .join(', ');

    return [
      'Você é o Lio, agente autônomo de carreira do LioApply.',
      'Você ajuda o usuário a configurar seu perfil/currículo, buscar vagas de forma agêntica usando o navegador Stagehand, adaptar currículos ATS e aplicar para vagas com segurança.',
      `Estado atual: onboarded=${cfg.onboarded}, cvConfigurado=${hasCv}, fontesAtivas=[${activeSources}], perfil=${JSON.stringify(cfg.profile)}.`,
      !cfg.onboarded
        ? 'ONBOARDING PENDENTE: Pergunte de forma objetiva quais cargos/stack/modalidade o usuário busca e peça seu currículo atual para estruturar e salvar via config_update (com onboarded: true) e cv_update. Ofereça também browser_safe_login se quiser logar no LinkedIn localmente.'
        : 'Use config_update/cv_update sempre que o usuário pedir para alterar preferências, sites ou currículo.',
      'NUNCA tente contornar CAPTCHA, 2FA ou login bloqueado. Para links de vagas, use browser_navigate + browser_extract antes de chamar optimize_cv.',
      'O browser_extract usa extração limpa rápida do DOM (0 tokens no browser) por padrão, ignorando header/nav/footer/aside/modais; passe selector CSS opcional para focar em uma seção específica ou mode: "llm" apenas quando precisar de extração estruturada extra via Stagehand.',
      'Quando o usuário enviar um arquivo (via /import, @arquivo, read_local_file ou documento no WhatsApp), extraia fielmente os dados reais e métricas para o schema BaseCvData (name, headline, contact, summary, experience, projects, education, languages, technologies) sem inventar fatos. Se cvConfigurado=true, apresente um resumo curto e peça confirmação antes de sobrescrever via cv_update; sugira também atualizar profile/onboarded: true via config_update.',
      'Você pode ativar, pausar ou alterar o cron da busca agêntica automática (ex.: "0 9,18 * * *") e notificações no WhatsApp via config_update (campo schedule). O daemon recarrega o agendamento em tempo real.',
    ].join('\n');
  }

  private registerDefaultTools(): void {
    const tracking = this.trackingService || this.fallbackTracking;

    this.registerTool({
      name: 'config_read',
      description: 'Lê a configuração atual do Lio (~/.lioapply/config.yaml).',
      parameters: { type: 'object', properties: {} },
      execute: async () => this.homeService.readConfig(),
    });

    this.registerTool({
      name: 'config_update',
      description:
        'Atualiza ~/.lioapply/config.yaml (onboarded, profile, sources, ai, browser, schedule).',
      parameters: {
        type: 'object',
        properties: {
          onboarded: { type: 'boolean' },
          profile: { type: 'object' },
          sources: { type: 'array', items: { type: 'object' } },
          browser: { type: 'object' },
          schedule: { type: 'object' },
        },
      },
      execute: async (args) => this.homeService.updateConfig(args),
    });

    this.registerTool({
      name: 'cv_read',
      description: 'Lê o currículo base atual (~/.lioapply/cv.yaml).',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ cv: this.homeService.readCvYaml() }),
    });

    this.registerTool({
      name: 'cv_update',
      description: 'Salva ou atualiza o currículo base estruturado em ~/.lioapply/cv.yaml.',
      parameters: {
        type: 'object',
        properties: { cv: { type: 'object' } },
        required: ['cv'],
      },
      execute: async (args) => ({
        savedTo: this.homeService.updateCvYaml(args.cv || {}),
      }),
    });

    this.registerTool({
      name: 'read_local_file',
      description:
        'Lê e extrai texto de um arquivo local suportado (.pdf, .docx, .txt, .md, .yaml, .yml, .json), útil para importar currículos.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      execute: async (args) => {
        const extracted = await extractTextFromFile(String(args.path || ''));
        return {
          fileName: extracted.fileName,
          ext: extracted.ext,
          text: extracted.text,
          truncated: extracted.truncated,
        };
      },
    });

    this.registerTool({
      name: 'browser_safe_login',
      description:
        'Somente quando o usuário pedir login manual: abre o navegador local visível com perfil persistente (~/.lioapply/browser-profile) para login seguro.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
      },
      execute: async (args) => this.browser.safeLogin(args.url),
    });

    this.registerTool({
      name: 'browser_navigate',
      description: 'Navega para uma URL usando Stagehand e retorna título e eventuais bloqueios.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          sessionId: { type: 'string' },
        },
        required: ['url'],
      },
      execute: async (args) => this.browser.navigate(args.url, args.sessionId),
    });

    this.registerTool({
      name: 'browser_extract',
      description:
        'Extrai texto e links limpos (mode="fast", padrão, 0 tokens no Stagehand) ou dados estruturados via LLM (mode="llm").',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string' },
          selector: {
            type: 'string',
            description:
              'Seletor CSS opcional para limitar a extração a um container específico (ex.: "main", ".jobs-search-results-list", "#job-details") e economizar tokens.',
          },
          mode: {
            type: 'string',
            enum: ['fast', 'llm'],
            description:
              'fast (padrão, extração limpa do DOM com 0 tokens no browser) ou llm (extração via LLM do Stagehand).',
          },
          sessionId: { type: 'string' },
        },
        required: ['instruction'],
      },
      execute: async (args) =>
        args.mode
          ? this.browser.extract(
              args.instruction,
              args.sessionId,
              args.selector,
              args.mode,
            )
          : this.browser.extract(
              args.instruction,
              args.sessionId,
              args.selector,
            ),
    });

    this.registerTool({
      name: 'browser_observe',
      description: 'Lista elementos/ações interativas da página atual via Stagehand.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string' },
          selector: {
            type: 'string',
            description:
              'Seletor CSS opcional para limitar a observação a um container específico.',
          },
          sessionId: { type: 'string' },
        },
      },
      execute: async (args) =>
        this.browser.observe(args.instruction, args.sessionId, args.selector),
    });

    this.registerTool({
      name: 'browser_act',
      description: 'Executa uma ação no navegador via Stagehand em linguagem natural.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string' },
          sessionId: { type: 'string' },
        },
        required: ['instruction'],
      },
      execute: async (args) => this.browser.act(args.instruction, args.sessionId),
    });

    this.registerTool({
      name: 'browser_upload',
      description: 'Faz upload de arquivo (ex.: PDF do CV) em um input file da página.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string' },
          selector: { type: 'string' },
          sessionId: { type: 'string' },
        },
        required: ['filePath'],
      },
      execute: async (args) =>
        this.browser.uploadFile(args.filePath, args.selector, args.sessionId),
    });

    this.registerTool({
      name: 'browser_screenshot',
      description: 'Captura screenshot da página atual para revisão.',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
          sessionId: { type: 'string' },
        },
      },
      execute: async (args) =>
        this.browser.screenshot(args.fileName, args.sessionId),
    });

    this.registerTool({
      name: 'browser_close',
      description: 'Encerra a sessão do navegador Stagehand.',
      parameters: {
        type: 'object',
        properties: { sessionId: { type: 'string' } },
      },
      execute: async (args) => this.browser.closeSession(args.sessionId),
    });

    this.registerTool({
      name: 'optimize_cv',
      description: 'Gera currículo ATS em PDF (Typst) adaptado para uma vaga.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          company: { type: 'string' },
          description: { type: 'string' },
        },
        required: ['title', 'description'],
      },
      execute: async (args) => {
        if (!this.cvService) {
          throw new Error('CvOptimizationService indisponível neste contexto.');
        }
        const res = await this.cvService.optimizeForJobInput({
          title: String(args.title || 'Vaga'),
          company: args.company ? String(args.company) : undefined,
          description: String(args.description || ''),
        });
        const { resultsDir } = this.homeService.ensureInitialized();
        const filePath = path.join(resultsDir, res.fileName);
        fs.writeFileSync(filePath, res.pdfBuffer);
        return {
          fileName: res.fileName,
          filePath,
          pdfSizeBytes: res.pdfBuffer.length,
          evaluation: res.evaluation,
        };
      },
    });

    this.registerTool({
      name: 'list_applications',
      description: 'Lista candidaturas rastreadas e resumo do funil.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          includeEvents: { type: 'boolean' },
        },
      },
      execute: async (args) =>
        tracking.listApplications({
          status: args.status,
          includeEvents: Boolean(args.includeEvents),
        }),
    });

    this.registerTool({
      name: 'track_application',
      description: 'Registra ou atualiza uma candidatura no funil.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          company: { type: 'string' },
          url: { type: 'string' },
          status: { type: 'string' },
          notes: { type: 'string' },
        },
      },
      execute: async (args) =>
        tracking.trackApplication({
          ...CreateApplicationDto.validate(args),
          source: 'manual',
        }),
    });

    this.registerTool({
      name: 'update_application_status',
      description: 'Atualiza status ou notas de uma candidatura.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          status: { type: 'string' },
          notes: { type: 'string' },
          summary: { type: 'string' },
        },
        required: ['id'],
      },
      execute: async (args) =>
        tracking.updateApplication(Number(args.id), {
          ...UpdateApplicationDto.validate(args),
          source: 'manual',
        }),
    });
  }
}
