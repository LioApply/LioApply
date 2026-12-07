import * as path from 'path';
import * as readline from 'readline';
import { LioApplyOptions, NormalizedCandidateJob, createLioApply } from '../core';
import { typstCvEngine } from '../cv';
import {
  APPLICATION_STATUSES,
  ApplicationStatus,
  isValidApplicationStatus,
} from '../../interfaces/applications/application.interface';
import { ApplicationRepository } from '../../repositories/application.repository';
import { ApplicationTrackingService } from '../../services/applications/application-tracking.service';
import { DEFAULT_JOB_TITLE } from '../../utils/defaults';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const CANDIDATES_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      description: 'List of candidate jobs returned by lioapply_search_jobs.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          company: { type: 'string' },
          text: { type: 'string' },
          location: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['title', 'text', 'url'],
      },
    },
  },
  required: ['candidates'],
};

export const LIOAPPLY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'lioapply_search_jobs',
    description:
      'Scrapes job listings from selected providers (linkedin, glassdoor, remotar) and deduplicates them by normalized title and company.',
    inputSchema: {
      type: 'object',
      properties: {
        queries: { type: 'array', items: { type: 'string' }, description: 'Optional search queries override (defaults to jobs.config.yaml).' },
        providers: { type: 'array', items: { type: 'string', enum: ['linkedin', 'glassdoor', 'remotar'] }, description: 'Optional list of providers to run.' },
      },
    },
  },
  {
    name: 'lioapply_get_classification_rubric',
    description:
      'Returns the System-One { state, questions, thresholds } Noul rubric and user profile criteria for host classification without external API calls.',
    inputSchema: CANDIDATES_INPUT_SCHEMA,
  },
  {
    name: 'lioapply_classify_jobs',
    description:
      'Evaluates candidate jobs in batch using the configured System-One Multi-Provider classifier (openrouter, groq, gemini, ollama, or jev).',
    inputSchema: CANDIDATES_INPUT_SCHEMA,
  },
  {
    name: 'lioapply_optimize_cv',
    description:
      'Generates a tailored, ATS-optimized PDF resume from cv.base.yaml for a specific job using OpenRouter and Typst.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Target job title.' },
        company: { type: 'string', description: 'Target company name (optional).' },
        description: { type: 'string', description: 'Full job description or requirements.' },
        outputPath: { type: 'string', description: 'Optional output file path for the generated PDF (defaults to ./result/<fileName>).' },
      },
      required: ['title', 'description'],
    },
  },
  {
    name: 'lioapply_list_applications',
    description:
      'Lists tracked job applications and funnel summary counts (saved, applied, screening, technical_test, interview, offer, rejected, skipped).',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [...APPLICATION_STATUSES],
          description: 'Optional status filter.',
        },
        includeEvents: {
          type: 'boolean',
          description: 'Include timeline event history for each application.',
        },
      },
    },
  },
  {
    name: 'lioapply_track_application',
    description:
      'Adds or upserts a job application to track in LioApply (manual job or promoted from sentJobId).',
    inputSchema: {
      type: 'object',
      properties: {
        sentJobId: { type: 'number', description: 'Optional ID from sent_jobs history.' },
        title: { type: 'string', description: 'Job title.' },
        company: { type: 'string', description: 'Company name.' },
        url: { type: 'string', description: 'Job posting URL.' },
        location: { type: 'string', description: 'Location or remote modality.' },
        status: {
          type: 'string',
          enum: [...APPLICATION_STATUSES],
          description: 'Initial application status (defaults to applied).',
        },
        notes: { type: 'string', description: 'Optional personal notes.' },
      },
    },
  },
  {
    name: 'lioapply_update_application_status',
    description: 'Updates the status, notes, or timeline summary of an existing tracked job application.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Tracked application ID.' },
        status: { type: 'string', enum: [...APPLICATION_STATUSES], description: 'New funnel status.' },
        notes: { type: 'string', description: 'Updated notes.' },
        summary: { type: 'string', description: 'Timeline note describing this update.' },
      },
      required: ['id'],
    },
  },
];

const textResult = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
});

/** `@lioapply/mcp`: Official MCP Server over `@lioapply/core`, `@lioapply/providers`, and `@lioapply/cv`. */
export function createLioApplyMcpServer(options?: LioApplyOptions & { applicationsFile?: string }) {
  const lio = createLioApply({
    ...options,
    cv: options?.cv || typstCvEngine({ outputDir: path.resolve(process.cwd(), 'result') }),
  });
  const trackingService = new ApplicationTrackingService(
    new ApplicationRepository(options?.applicationsFile),
  );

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

        case 'lioapply_list_applications': {
          const status =
            args.status !== undefined && isValidApplicationStatus(args.status)
              ? (args.status as ApplicationStatus)
              : undefined;
          return textResult(
            await trackingService.listApplications({
              status,
              includeEvents: Boolean(args.includeEvents),
            }),
          );
        }

        case 'lioapply_track_application': {
          const status =
            args.status !== undefined && isValidApplicationStatus(args.status)
              ? (args.status as ApplicationStatus)
              : undefined;
          const created = await trackingService.trackApplication({
            sentJobId: args.sentJobId ? Number(args.sentJobId) : undefined,
            title: args.title ? String(args.title) : undefined,
            company: args.company ? String(args.company) : undefined,
            url: args.url ? String(args.url) : undefined,
            location: args.location ? String(args.location) : undefined,
            status,
            notes: args.notes !== undefined ? String(args.notes) : undefined,
            source: 'mcp',
          });
          return textResult(created);
        }

        case 'lioapply_update_application_status': {
          const id = Number(args.id);
          if (!Number.isInteger(id) || id <= 0) {
            throw new Error('O parâmetro "id" deve ser um inteiro positivo.');
          }
          const status =
            args.status !== undefined && isValidApplicationStatus(args.status)
              ? (args.status as ApplicationStatus)
              : undefined;
          const updated = await trackingService.updateApplication(id, {
            status,
            notes: args.notes !== undefined ? String(args.notes) : undefined,
            summary: args.summary !== undefined ? String(args.summary) : undefined,
            source: 'mcp',
          });
          return textResult(updated);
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
      const fail = (code: number, message: string): JsonRpcResponse => ({
        jsonrpc: '2.0',
        id: request.id!,
        error: { code, message },
      });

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
      console.log = (...args: unknown[]) => {
        process.stderr.write(`${args.map(String).join(' ')}\n`);
      };
      console.info = console.log;
      console.warn = console.log;

      const rl = readline.createInterface({ input: process.stdin, terminal: false });
      let queue = Promise.resolve();

      rl.on('line', (line) => {
        queue = queue.then(async () => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let parsed: JsonRpcRequest;
          try {
            parsed = JSON.parse(trimmed) as JsonRpcRequest;
          } catch (err: any) {
            writeRpc(
              JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err?.message || err}` } }) + '\n',
            );
            return;
          }
          const res = await this.handleJsonRpcRequest(parsed);
          if (res) writeRpc(JSON.stringify(res) + '\n');
        });
      });

      return new Promise<void>((resolve) => {
        rl.on('close', () => {
          void queue.finally(resolve);
        });
        process.stdin.on('error', () => {
          rl.close();
        });
      });
    },
  };
}
