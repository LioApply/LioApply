---
description: Project specs for context maintenance
---

# Project Documentation & Specifications — LioApply

> **Project Goal:** Open-source **autonomous career agent** built with **NestJS + TypeScript**, powered by **Stagehand** for agentic browsing & safe local login, **System-One / multi-LLM semantic classification** (`groq`, `gemini`, `openrouter`, `ollama`, `jev`), **on-demand ATS CV tailoring via Typst PDF**, **application tracking (`/board` + IMAP sync)**, and a **native MCP server (`lioapply mcp`)** focused on AI agents and assistants.

---

## 1. Architecture & Design Patterns

The project is built on **NestJS** with a unified modular architecture (no separate `@lioapply/*` workspace packages).

### Directory Structure:
```text
src/
  ├── database/
  │     └── schema.ts              # Drizzle ORM table definitions, constraints and indexes
  ├── interfaces/                # Shared types/DTOs (never declare interfaces inside services/utils)
  │     ├── agent/                 # AgentMessage, AgentRunResult, AgentTool
  │     ├── agent-config/          # LioAgentConfig, AgentSourceConfig, LioApplyHomePaths
  │     ├── applications/          # JobApplicationDto, ApplicationEventDto, EmailSyncResultDto
  │     ├── apply/                 # BlockingGateInfo (shared security type)
  │     ├── browser/               # HandoffTunnelHandle, HandoffTunnelMode, CloudflaredDownloadInfo
  │     ├── cli/                   # CliCommandName, CliParseOptions, ParsedCliCommand
  │     ├── classifier/            # Classifier provider contracts + System-One types
  │     ├── cv/                    # BaseCvData, CvOptimizationResult, JobPostingInfo, webhook commands
  │     ├── health/                # HealthCheckResponseDto, PipelineExecutionMetrics
  │     ├── isearch/               # Location/GoogleDork config types
  │     ├── job-config/            # Legacy YAML configuration shapes
  │     ├── job-digest/            # ApprovedJobDto (WhatsApp digest input)
  │     ├── job-history/           # StoredJobRecord, JobToPersist (PostgreSQL history)
  │     ├── JobCandidateInput/     # JobCandidateInput, NormalizedCandidateJob, JobIdentity
  │     └── mcp/                   # McpToolDefinition, McpDeduplicateJobs*, McpClassifyJobs*, McpOptimizeCv*
  ├── config/
  │     ├── lioapply-home.service.ts # Unified ~/.lioapply/ config.yaml, cv.yaml & browser-profile manager
  │     └── job-config.service.ts    # Optional legacy jobs.config.yaml loader (non-fatal if absent)
  ├── controllers/
  │     ├── applications.controller.ts # CRUD for tracked applications and IMAP sync
  │     └── handoff.controller.ts      # /handoff/:token viewer/action/release routes
  ├── repositories/
  │     ├── application.repository.ts  # PostgreSQL + ~/.lioapply/applications.json fallback
  │     └── job-history.repository.ts  # Drizzle ORM PostgreSQL history repository
  ├── services/
  │     ├── agent/                 # LioAgentService & AgentLlmService (autonomous tool-calling loop)
  │     ├── browser/               # StagehandBrowserService, BrowserHandoffService & HandoffTunnelService (Stagehand v4 + Safe Login + Quick Tunnel)
  │     ├── mcp/                   # LioMcpService (native @modelcontextprotocol/sdk stdio server)
  │     ├── scheduler/             # AgentSchedulerService (dynamic @nestjs/schedule cron for agentic search)
  │     ├── cv/                    # On-demand ATS CV optimization (LLM + Jev audit + Typst PDF)
  │     ├── classifier/            # ClassifierService + providers/ (Groq, Gemini, OpenRouter, Ollama, Jev)
  │     ├── applications/          # ApplicationTrackingService, EmailSyncService, /board UI
  │     ├── whatsapp-service/      # Evolution API + command/agent webhook routing
  │     └── task-service/          # TaskService (agentic discovery + dedupe + classify + WhatsApp digest)
  ├── cli/                       # Subcommand router, NestJS runtime executor, interactive shell
  │     ├── commands.ts           # Slash command registry (dispatch, /help and Tab completion)
  │     ├── status.ts             # Startup status panel
  │     └── ui/                   # Line reader, clack prompts (sole @clack/prompts importer), text sanitizing
  ├── cli.ts                     # Executable bin entrypoint (`lioapply` -> dist/cli.js)
  ├── main.ts                    # One-shot bootstrap (`node dist/main`)
  └── utils/                     # Pure framework-agnostic helpers
        ├── browser.ts             # Chromium launch/args, default user-agent
        ├── browser-security.ts    # assertSafeExternalUrl (anti-SSRF) & detectBlockingGateFromHtml
        ├── collections.ts         # csv, arr, nonEmptyArr, pickNonEmptyRecord
        ├── cv.ts                  # buildSafePdfFileName, preserveTranslatedDate
        ├── deduplication.ts       # Title, company & canonical URL deduplication
        ├── defaults.ts            # Neutral fallbacks
        ├── env.ts                 # firstEnv
        ├── evolution.ts           # Evolution API URL / key resolution
        ├── file-import.ts         # Safe file text extraction (PDF/DOCX/TXT/MD/YAML/JSON) & terminal path helpers
        ├── http.ts                # sleep, postJson, postChatJson
        ├── http-security.ts       # ApiKeyAuthGuard, WebhookSecretGuard, HttpValidationPipe
        ├── imap.ts                # Read-only TLS IMAP connector
        ├── jev.ts                 # TypeSafe Jev / System-One Noul rubric & evaluation primitives
        ├── language.ts            # detectJobLanguage (pt/en/es)
        ├── provider-fallback.ts   # AllProvidersExhaustedError & friendly user alert builder
        ├── text.ts                # collapseSpaces, nonEmpty, cleanList, escapeWhatsappMarkdown
        ├── typst.ts               # escapeTypst, escapeTypstStringLiteral
        └── yaml.ts                # findExistingFile, parseYamlObject, loadYamlFromFile
```

### Core Architectural Principles:
1. **Unified Agent-First Architecture:**
   - All job discovery and application flows are executed by `LioAgentService` (or external MCP clients) using **Stagehand** (`StagehandBrowserService`). Legacy scraping packages (`packages/` and `src/packages/`) and `AutoApplyService` were removed.
2. **Dual-Mode Native MCP Server (`LioMcpService`):**
   - Uses `@modelcontextprotocol/sdk` over `stdio` JSON-RPC 2.0 (`lioapply mcp`).
   - All NestJS/console logs are redirected to `stderr` in MCP mode so `stdout` carries strictly JSON-RPC frames.
   - Serves both **agents with their own computer/browser** (deduplication, Jev/LLM classification to save tokens, ATS CV tailoring, shared `~/.lioapply/` state) and **agents without a browser** (Stagehand browser tools with local Safe Login & human handoff).
3. **Direct Dependency Injection:**
   - All services are wired directly in `src/app.module.ts`.
4. **Anti-Spam / Batch Digest Rule:**
   - Scheduled/one-shot runs (`TaskService`) consolidate approved jobs into a single WhatsApp digest message. If no new qualified jobs pass filtering, no digest is sent.

---

## 2. Business Rules

1. **Persistent Deduplication by Title, Company & Canonical URL:**
   - Deduplication compares normalized job title, company name, and canonical URL (stripped of query/tracking parameters) both within a batch and against persisted history/tracked applications.
2. **Anti-Spam / Batch Notification (Digest):**
   - Never send individual WhatsApp job alerts; consolidate approved jobs into one digest per run.
3. **Semantic Fit & Heuristic Scoring (System-One / Jev):**
   - Jobs are evaluated against target roles, tech stack, acceptable/excluded seniority, and allowed locations.
4. **No CAPTCHA / 2FA / Login Bypass:**
   - Always abort safely and trigger a human handoff (`BrowserHandoffService`) or local Safe Login (`browser_safe_login`).

---

## 3. Native MCP Tool Catalog (`lioapply mcp` — 21 Tools)

| Group | Tool | Purpose |
| :--- | :--- | :--- |
| **Stagehand Browser** *(for agents without a computer)* | `lioapply_browser_safe_login` | Visible local Chromium with persistent profile for manual login |
| | `lioapply_browser_navigate` | Navigate with anti-SSRF & blocking-gate detection (+ handoff) |
| | `lioapply_browser_resume_handoff` | Resume session after user completes manual login/CAPTCHA/2FA |
| | `lioapply_browser_extract` | Extract structured data from current page via Stagehand |
| | `lioapply_browser_observe` | List interactive elements/actions via Stagehand |
| | `lioapply_browser_act` | Execute natural-language browser action via Stagehand |
| | `lioapply_browser_upload` | Upload local file (e.g. tailored CV PDF) to `input[type="file"]` |
| | `lioapply_browser_screenshot` | Capture screenshot to `~/.lioapply/results/` |
| | `lioapply_browser_close` | Close Stagehand session |
| **Deduplication & Classification** *(token-saving filter)* | `lioapply_deduplicate_jobs` | Deduplicate job batch by title, company, and canonical URL |
| | `lioapply_classify_jobs` | Optionally deduplicate and evaluate batch via Jev / Groq / Gemini / OpenRouter / Ollama |
| | `lioapply_get_classification_rubric` | Return System-One Noul rubric and active user criteria |
| **CV Optimization** | `lioapply_optimize_cv` | Tailor ATS resume via LLM (+ optional Jev audit) + Typst PDF |
| | `lioapply_compile_cv` | Compile ATS Typst PDF directly from a host-agent JSON patch (zero LLM calls) |
| **State & Funnel (`~/.lioapply/`)** | `lioapply_config_read` / `lioapply_config_update` | Read/update `~/.lioapply/config.yaml` |
| | `lioapply_cv_read` / `lioapply_cv_update` | Read/update `~/.lioapply/cv.yaml` |
| | `lioapply_list_applications`, `lioapply_track_application`, `lioapply_update_application_status` | Query and manage tracked job applications |

---

## 4. Workflows & Commands

- **Interactive Agent CLI:** `lioapply`
- **Unified Agent Daemon (Dockerized by default: HTTP + WhatsApp + Cron):** `lioapply start` (runs `lioapply-agent` container in background via `docker compose` mounting `~/.lioapply` and using `ghcr.io/lioapply/lioapply:latest`; use `--build` to rebuild locally, `--foreground`/`--local` to run directly on host, `lioapply stop [--all]` to stop, `lioapply logs [--no-follow] [--tail N]` to inspect logs)
- **One-Shot Agentic Search + Digest:** `lioapply search` (`TaskService.runAgenticSearch()`)
- **Agentic Apply (delegated to `LioAgentService`):** `lioapply apply <ID|url> [--confirm]`
- **On-Demand CV Optimization:** `lioapply cv <ID|url|description>`
- **Native MCP Server (stdio):** `lioapply mcp`
- **HTTP / WhatsApp Listener:** `lioapply listen`
  - `GET /`, `GET /health`, `GET /board`, `GET/POST /handoff/:token/*`
  - `GET/POST/PATCH/DELETE /applications`, `POST /applications/sync-email`
  - `POST /instance/create`, `GET /instance/connect/:instanceName`, `POST /message/sendText/:instanceName`
  - `POST /webhook/evolution` (`/cv`, `/applied`, `/skip`, `/apply`, `/status`, `/help`, and natural-language chat routed to `LioAgentService`)
