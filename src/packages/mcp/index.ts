import * as path from 'path';
import * as readline from 'readline';
import {
  APPLICATION_STATUSES,
  CreateApplicationDto,
  UpdateApplicationDto,
} from '../../interfaces/applications/application.interface';
import { JsonRpcRequest, JsonRpcResponse, McpToolDefinition } from '../../interfaces/mcp/mcp.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { ApplicationTrackingService } from '../../services/applications/application-tracking.service';
import { DEFAULT_JOB_TITLE } from '../../utils/defaults';
import { createApplyEngine } from '../apply';
import { LioApplyOptions, NormalizedCandidateJob, createLioApply } from '../core';
import { typstCvEngine } from '../cv';

export type { JsonRpcRequest, JsonRpcResponse, McpToolDefinition };

const objSchema = (properties: Record<string, unknown>, required?: string[]): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required?.length ? { required } : {}),
});

const STATUS_PROP = { type: 'string', enum: [...APPLICATION_STATUSES] };
const CANDIDATES_INPUT_SCHEMA = objSchema(
  {
    candidates: {
      type: 'array',
      description: 'List of candidate jobs returned by lioapply_search_jobs.',
      items: objSchema(
        {
          title: { type: 'string' },
          company: { type: 'string' },
          text: { type: 'string' },
          location: { type: 'string' },
          url: { type: 'string' },
        },
        ['title', 'text', 'url'],
      ),
    },
  },
  ['candidates'],
);

export const LIOAPPLY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'lioapply_search_jobs',
    description: 'Scrapes job listings from selected providers (linkedin, glassdoor, remotar) and deduplicates them by normalized title and company.',
    inputSchema: objSchema({
      queries: { type: 'array', items: { type: 'string' }, description: 'Optional search queries override (defaults to jobs.config.yaml).' },
      providers: { type: 'array', items: { type: 'string', enum: ['linkedin', 'glassdoor', 'remotar'] }, description: 'Optional list of providers to run.' },
    }),
  },
  {
    name: 'lioapply_get_classification_rubric',
    description: 'Returns the System-One { state, questions, thresholds } Noul rubric and user profile criteria for host classification without external API calls.',
    inputSchema: CANDIDATES_INPUT_SCHEMA,
  },
  {
    name: 'lioapply_classify_jobs',
    description: 'Evaluates candidate jobs in batch using the configured System-One Multi-Provider classifier (openrouter, groq, gemini, ollama, or jev).',
    inputSchema: CANDIDATES_INPUT_SCHEMA,
  },
  {
    name: 'lioapply_optimize_cv',
    description: 'Generates a tailored, ATS-optimized PDF resume from cv.base.yaml for a specific job using OpenRouter and Typst.',
    inputSchema: objSchema(
      {
        title: { type: 'string', description: 'Target job title.' },
        company: { type: 'string', description: 'Target company name (optional).' },
        description: { type: 'string', description: 'Full job description or requirements.' },
        outputPath: { type: 'string', description: 'Optional output file path for the generated PDF (defaults to ./result/<fileName>).' },
      },
      ['title', 'description'],
    ),
  },
  {
    name: 'lioapply_list_applications',
    description: 'Lists tracked job applications and funnel summary counts.',
    inputSchema: objSchema({ status: STATUS_PROP, includeEvents: { type: 'boolean' } }),
  },
  {
    name: 'lioapply_track_application',
    description: 'Adds or upserts a tracked job application (manual or from sentJobId).',
    inputSchema: objSchema({
      sentJobId: { type: 'number' },
      title: { type: 'string' },
      company: { type: 'string' },
      url: { type: 'string' },
      location: { type: 'string' },
      status: STATUS_PROP,
      notes: { type: 'string' },
    }),
  },
  {
    name: 'lioapply_update_application_status',
    description: 'Updates status, notes, or timeline summary of a tracked job application.',
    inputSchema: objSchema({ id: { type: 'number' }, status: STATUS_PROP, notes: { type: 'string' }, summary: { type: 'string' } }, ['id']),
  },
  {
    name: 'lioapply_prepare_application',
    description: 'Inspects an external job application form in dry-run mode (without submitting), mapping cv.base.yaml fields and returning a planId for explicit user confirmation.',
    inputSchema: objSchema(
      {
        url: { type: 'string', description: 'Target job application URL.' },
        customAnswers: { type: 'object', description: 'Optional key-value overrides for custom form fields.' },
      },
      ['url'],
    ),
  },
  {
    name: 'lioapply_confirm_application',
    description: 'Submits a previously prepared AutoApply dry-run plan after explicit human confirmation.',
    inputSchema: objSchema(
      {
        planId: { type: 'string', description: 'Plan ID returned by lioapply_prepare_application.' },
        customAnswers: { type: 'object', description: 'Optional additional answers for required fields.' },
      },
      ['planId'],
    ),
  },
];

const textResult = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
});

const asStringRecord = (val: unknown): Record<string, string> | undefined =>
  val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, string>) : undefined;

/** `@lioapply/mcp`: Official MCP Server over `@lioapply/core`, `@lioapply/providers`, `@lioapply/cv`, and `@lioapply/apply`. */
export function createLioApplyMcpServer(options?: LioApplyOptions & { applicationsFile?: string }) {
  const lio = createLioApply({
    ...options,
    cv: options?.cv || typstCvEngine({ outputDir: path.resolve(process.cwd(), 'result') }),
  });
  const trackingService = new ApplicationTrackingService(new ApplicationRepository(options?.applicationsFile));
  const applyEngine = createApplyEngine();

  return {
    lio,
    listTools: (): McpToolDefinition[] => LIOAPPLY_MCP_TOOLS,

    async callTool(name: string, args: Record<string, any> = {}) {
      if (args.candidates !== undefined && !Array.isArray(args.candidates)) {
        throw new Error('O parâmetro "candidates" deve ser um array.');
      }
      const candidates = (args.candidates || []) as NormalizedCandidateJob[];

      switch (name) {
        case 'lioapply_search_jobs':
          return textResult(
            await lio.scrapeJobs({
              queries: Array.isArray(args.queries) ? args.queries : undefined,
              providers: Array.isArray(args.providers) ? args.providers : undefined,
            }),
          );
        case 'lioapply_get_classification_rubric':
          return textResult(lio.buildSystemOneClassificationState(candidates));
        case 'lioapply_classify_jobs':
          return textResult({ approvedJobs: await lio.classifyJobs(candidates) });
        case 'lioapply_optimize_cv': {
          const res = await lio.optimizeCv({
            title: String(args.title || DEFAULT_JOB_TITLE),
            company: args.company ? String(args.company) : undefined,
            description: String(args.description || ''),
            outputPath: args.outputPath ? String(args.outputPath) : undefined,
          });
          return textResult({
            fileName: res.fileName,
            savedFilePath: res.savedFilePath,
            pdfSizeBytes: res.pdfBuffer.length,
            evaluation: res.evaluation,
          });
        }
        case 'lioapply_list_applications':
          return textResult(
            await trackingService.listApplications({
              status: args.status ? String(args.status) : undefined,
              includeEvents: Boolean(args.includeEvents),
            }),
          );
        case 'lioapply_track_application':
          return textResult(await trackingService.trackApplication({ ...CreateApplicationDto.validate(args), source: 'mcp' }));
        case 'lioapply_update_application_status': {
          const id = Number(args.id);
          if (!Number.isInteger(id) || id <= 0) throw new Error('O parâmetro "id" deve ser um inteiro positivo.');
          return textResult(await trackingService.updateApplication(id, { ...UpdateApplicationDto.validate(args), source: 'mcp' }));
        }
        case 'lioapply_prepare_application': {
          const res = await applyEngine.dryRun({ url: String(args.url || ''), customAnswers: asStringRecord(args.customAnswers) });
          return textResult({ status: res.status, message: res.message, plan: res.plan });
        }
        case 'lioapply_confirm_application': {
          const res = await applyEngine.confirm(String(args.planId || ''), asStringRecord(args.customAnswers));
          return textResult({ status: res.status, message: res.message, submittedAt: res.submittedAt, applicationId: res.applicationId });
        }
        default:
          throw new Error(`MCP Tool desconhecida: ${name}`);
      }
    },

    async handleJsonRpcRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
      }
      if (request.id === undefined) return null;

      const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id: request.id!, result });
      const fail = (code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id: request.id!, error: { code, message } });

      try {
        switch (request.method) {
          case 'initialize':
            return ok({
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: '@lioapply/mcp', version: '0.1.0' },
            });
          case 'ping':
            return ok({});
          case 'tools/list':
            return ok({ tools: this.listTools() });
          case 'tools/call':
            return ok(await this.callTool(request.params?.name, request.params?.arguments || {}));
          default:
            return fail(-32601, `Method not found: ${request.method}`);
        }
      } catch (err: any) {
        return fail(-32000, err?.message || String(err));
      }
    },

    startStdio(): Promise<void> {
      const writeRpc = process.stdout.write.bind(process.stdout);
      console.log = console.info = console.warn = (...args: unknown[]) => {
        process.stderr.write(`${args.map(String).join(' ')}\n`);
      };

      const rl = readline.createInterface({ input: process.stdin, terminal: false });
      let queue = Promise.resolve();

      rl.on('line', (line) => {
        queue = queue.then(async () => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const res = await this.handleJsonRpcRequest(JSON.parse(trimmed) as JsonRpcRequest);
            if (res) writeRpc(`${JSON.stringify(res)}\n`);
          } catch (err: any) {
            writeRpc(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err?.message || err}` } })}\n`);
          }
        });
      });

      return new Promise<void>((resolve) => {
        rl.on('close', () => void queue.finally(resolve));
        process.stdin.on('error', () => rl.close());
      });
    },
  };
}
