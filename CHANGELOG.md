# Changelog

All notable changes to **LioApply** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.6] - 2026-12-24

### Added
- **Automatic On-Demand Typst Binary Installation (#59):** Added `resolveTypstDownloadInfo()` and `TypstCompilerService.ensureTypstBinary()` (`src/services/cv/typst-compiler.service.ts`, `src/interfaces/cv/typst.interface.ts`) to automatically download and extract the official Typst binary into `~/.lioapply/bin/` on Linux (`x64`/`arm64`), macOS (`x64`/`arm64`), and Windows (`x64`), respecting `TYPST_BIN`, system `PATH`, concurrency deduplication, and opt-out via `LIOAPPLY_SKIP_TYPST_DOWNLOAD=1`.
- **Automatic Chromium Installation & On-Demand Fallback (#60):** Added `StagehandBrowserService.ensureChromiumExecutable()` and `formatBrowserLaunchError()` (`src/services/browser/stagehand-browser.service.ts`) to detect existing Chromium binaries, install Playwright Chromium on demand when missing (with concurrency deduplication and opt-out via `LIOAPPLY_SKIP_BROWSER_DOWNLOAD` / `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`), pass `executablePath` explicitly to `localBrowser.launch()`, and surface actionable `npx playwright install-deps chromium` guidance when Linux shared libraries are missing.

### Fixed
- **Non-TTY `postinstall` Chromium Download (#60):** Removed the `!process.stdout.isTTY` skip condition in `scripts/postinstall.js` so `npm i -g lioapply`, `pnpm`, and `bun` install Chromium automatically while preserving `CI`, opt-out env flags, `.git` checkout skip, and pre-existing Chromium checks.

## [1.0.5] - 2026-12-21

### Added
- **Unified `/config` CLI Command (`src/cli/interactive.ts`, `commands.ts`, `status.ts`):** Configures **Agent / Chat**, **Job Classifier**, and **CV Optimization** providers independently across all available LLM providers (`groq`, `gemini`, `openrouter`, `nvidia`, `ollama`, plus `jev` for classification and `auto`), keeping `/provider` and `/classifier` as aliases and showing all three rows in the startup status panel.
- **Separate `classifier` and `cv` Config in `~/.lioapply/config.yaml`:** `ClassifierService` and `CvConfigService` now prioritize `classifier.*` and `cv.*` over `ai.*` without leaking `ai.model` to another provider.
- **On-Demand Cloudflare Quick Tunnel for Browser Handoff (`HandoffTunnelService`, `HandoffController`):** Opens temporary `https://*.trycloudflare.com` tunnels against an isolated ephemeral `127.0.0.1:0` server (exposing only `/handoff/:token/*`, never `/board` or `/webhook`), with automatic `cloudflared` download to `~/.lioapply/bin/cloudflared`, pre-installation in `Dockerfile`, automatic cleanup on release/TTL/shutdown, and `HANDOFF_PUBLIC_URL` / `HANDOFF_TUNNEL` overrides.
- **NVIDIA NIM Provider (`nvidia`):** Added free NVIDIA NIM endpoint support across agent, classifier, CV optimization, and MCP.
- **Zero-LLM Fast Browser Extraction (`mode: "fast"`):** Added `extractCleanPageSnapshot()` in `src/utils/browser-security.ts` plus `dismissSoftOverlays()` and `mode: 'fast' | 'llm'` in `StagehandBrowserService`, `LioAgentService`, and MCP `lioapply_browser_extract`, along with optional CSS `selector` scoping for `extract`/`observe`.
- **File Upload & Import for Agent (#56):** Added `src/utils/file-import.ts` (`.pdf`, `.docx`, `.txt`, `.md`, `.yaml`, `.yml`, `.json` with 10 MB limit and truncation), CLI `/import <path>` plus inline `@file` / drag-and-drop detection, agent `read_local_file` tool, automatic `cv.yaml.bak` backup before overwriting, and WhatsApp `documentMessage` download via Evolution API (`getBase64FromMediaMessage`).
- **CLI Lion Mascot (`src/cli/banner.ts`):** The interactive banner renders the LioApply lion in half-block pixel art (truecolor or 256 colors), with single-color Braille under `NO_COLOR` and stacked/text-only layouts for narrow terminals (#55).
- **Interactive Shell UI (`src/cli/ui/`, `commands.ts`, `status.ts`):** `@clack/prompts` menus, masked API key input and spinners, Tab completion and arrow-key history for slash commands, and a startup panel with provider/model, config, CV, PostgreSQL, Evolution API and daemon/cron status plus next steps.
- **WhatsApp QR Code in the Terminal:** `/whatsapp_instance` renders a scannable QR Code instead of printing its raw payload.

### Changed
- **MCP `lioapply_config_update` (`lio-mcp.service.ts`):** Now accepts `ai`, `classifier`, and `cv` in `inputSchema` and reloads `ClassifierService` automatically when `ai` or `classifier` changes.

### Fixed
- **Reduced False-Positive Blocking Gate Detection (`src/utils/browser-security.ts`):** `detectBlockingGateFromHtml()` ignores invisible reCAPTCHA badges, soft modals, and pages with substantial public content.
- **Gemini `thoughtSignature` & DOM Scoping:** Preserved `thought_signature` across Gemini tool calls and scoped `extract`/`observe` to the main container (`selector` optional).
- **WhatsApp Webhook Filtering (`whatsapp-command.service.ts`):** Filters Evolution API webhooks by configured `INSTANCE_NAME` and checks `isBotEcho` before the `fromMe` check.
- **Stale Model Reset on `auto`:** Switching Classifier or CV back to `auto` in `/config` now clears `CLASSIFIER_MODEL` and `CV_MODEL` in `.env` and `process.env`.
- **Shell Exit on `/search` and `/cv <target>`:** Both commands ended the interactive shell through `process.exit`; they now return to the prompt, including when PostgreSQL is offline.
- **`/cv` Editing an Ignored File:** `/cv` now edits `~/.lioapply/cv.yaml` (or `CV_BASE_PATH`), the file the agent reads, instead of `cv.base.yaml` in the current directory.
- **Provider Status and Model Mismatch:** The panel shows the provider the agent uses (`~/.lioapply/config.yaml`), and `/provider` no longer keeps the previous provider's model.
- **Piped Input:** `lioapply interactive` no longer drops piped lines and exits cleanly on EOF.

## [1.0.4] - 2026-12-19

### Added
- **Zero-LLM MCP Tool `lioapply_compile_cv` (21 tools total):** Added `CvOptimizationService.compileFromPatch(...)` and exposed `lioapply_compile_cv` so host agents that already generate a tailored JSON patch can compile the ATS Typst PDF directly in milliseconds without calling an LLM.

### Changed
- **Google XYZ Method CV Prompts (`cv-ats.prompt.ts`):** Updated both full and minimal CV ATS prompts to emphasize measurable candidate impact using the Google XYZ method (preserving real metrics from the base CV without inventing numbers), and introduced a compact same-language minimal patch prompt (including `projects`).
- **Typst Non-Breaking Experience & Project Blocks (`typst-template.service.ts`):** Wrapped experience and project entries in `#block(breakable: false, width: 100%)` to prevent entries from splitting across page breaks.

### Fixed
- **OpenRouter Free Model Reasoning Timeouts (`llm-provider.ts`):** Passed `reasoning: { effort: 'none', exclude: true }` in OpenRouter chat completion requests so free reasoning models return promptly instead of timing out.
- **Safe Normalization of Partial `BaseCvData`:** Normalized optional `BaseCvData` arrays in `CvLlmService`, `CvConfigService`, and `TypstTemplateService`, fixing `Cannot read properties of undefined (reading 'length')` when `cv.yaml` omits optional sections.
- **MCP `lioapply_optimize_cv` WhatsApp Isolation (`lio-mcp.service.ts`):** Passed `sendWhatsapp: false` in `LioMcpService.runOptimizeCv` to prevent `fetch failed` errors when `.env` contains an unreachable `EVOLUTION_API_URL`.

## [1.0.3] - 2026-12-19

### Fixed
- **Unified `~/.lioapply/config.yaml` AI Fallback for CV & Classifier:** `CvConfigService` and `ClassifierService` now fall back to `ai.provider`, `ai.model`, and `ai.fallbackProviders` in `~/.lioapply/config.yaml` when neither env vars nor `jobs.config.yaml` are set. `CvConfigService.getBaseCv()` also checks `~/.lioapply/cv.yaml` with `mtimeMs`-aware cache invalidation, and MCP `lioapply_config_update` re-initializes `ClassifierService` immediately when `ai` changes.
- **Accurate AI Failure Titles (`provider-fallback.ts`):** Differentiated `buildFriendlyProviderExhaustedMessage` headings and hints for timeouts (`LLM_HTTP_TIMEOUT_MS`), auth/Cloudflare blocks (`401`/`403`/`1010`), quota/rate-limits (`429`), and generic errors.
- **README Env Docs:** Documented `OPENROUTER_API_KEY`, `CV_PROVIDER`, `CV_MODEL`, `CV_FALLBACK_PROVIDERS`, `OPENROUTER_MODEL`, and `LLM_HTTP_TIMEOUT_MS`.

## [1.0.2] - 2026-12-19

### Fixed
- **LLM HTTP Timeout & Cloudflare 1010 Mitigation (`src/utils/http.ts`):** Added default `User-Agent` header (`LioApply/1.0`) to `postJson` and increased default `postChatJson` timeout from 30s to 90s (configurable via `LLM_HTTP_TIMEOUT_MS`).
- **Faster MCP `lioapply_optimize_cv`:** Added `skipAudit` option to `CvOptimizationService.optimizeForJobInput` (and wrapped non-skipped audit in `try/catch`). `lioapply_optimize_cv` now skips the second LLM audit call by default (opt-in via `audit: true`) to avoid MCP client timeouts.
- **Non-TTY `postinstall` (`scripts/postinstall.js`):** Skips Chromium auto-download when `!process.stdout.isTTY` and avoids leaking download output to `stdout`, preventing `npx -y lioapply mcp` cold-start hangs.

## [1.0.1] - 2026-12-19

### Fixed
- **Standalone MCP Startup Without PostgreSQL:** Skipped PostgreSQL connection in `JobHistoryRepository.onModuleInit()` when `DATABASE_URL` / `DATABASE_CONNECTION_URI` are absent or `LIOAPPLY_MCP_MODE=1` (set automatically by `lioapply mcp`), allowing `npx -y lioapply mcp` to start with zero database dependencies.

## [1.0.0] - 2026-12-19

### Added
- **Dynamic Agentic Search Cron (`AgentSchedulerService` & `lioapply start`):** Added `@nestjs/schedule`-backed dynamic cron scheduling reading `schedule` from `~/.lioapply/config.yaml` with real-time hot-reload via `LioApplyHomeService.onConfigUpdated`, execution lock preventing Stagehand profile conflicts, daemon-only activation (`LIOAPPLY_DAEMON_MODE=1`), and consolidated single-container `lioapply` service in `docker-compose.yml`.
- **Native Agent-Focused MCP Server (`LioMcpService`, `lioapply mcp`):** Built with `@modelcontextprotocol/sdk` over `stdio` JSON-RPC 2.0 (logs isolated to `stderr`). Exposes 20 tools across Stagehand browser (`lioapply_browser_*` including `resume_handoff`), deduplication & semantic classification (`lioapply_deduplicate_jobs`, `lioapply_classify_jobs`, `lioapply_get_classification_rubric`), unchanged ATS CV tailoring (`lioapply_optimize_cv`), and shared `~/.lioapply/` state/funnel management.
- **Autonomous Lio Agent (`LioAgentService` & `AgentLlmService`):** Conversational tool-calling loop across `groq`, `gemini`, `openrouter`, and `ollama` wired to both interactive CLI (`lioapply`) and WhatsApp (`/webhook/evolution`).
- **Stagehand Browser Engine (`StagehandBrowserService`):** Local `@browserbasehq/stagehand` browser tools (`browser_safe_login`, `browser_navigate`, `browser_extract`, `browser_observe`, `browser_act`, `browser_upload`, `browser_screenshot`, `browser_close`) with persistent `userDataDir` and `SingletonLock` cleanup.
- **Unified `~/.lioapply/` Home (`LioApplyHomeService`):** Centralized `config.yaml` (AI, profile, default sources including `linkedin`, `linkedin-posts`, `glassdoor`, `remotar`, `nerdin`, `google-dork`, browser, schedule) and `cv.yaml` with legacy migration.

### Changed
- **Unified Agent Architecture (removed legacy separate packages):** Removed `packages/`, `src/packages/`, legacy scraper services (`playWrightService`, `Linkedin`), and `AutoApplyService`. Internalized `assertSafeExternalUrl` and `detectBlockingGateFromHtml` into `src/utils/browser-security.ts`, wired all services directly in `AppModule`, refactored `TaskService` (`lioapply search`) to use `LioAgentService` + `JobDeduplicationService` + `ClassifierService`, and delegated `lioapply apply` / WhatsApp `/apply` directly to `LioAgentService`.

## [0.4.2] - 2026-12-16

### Added
- **Interactive CLI Onboarding & Global `lioapply` Binary:** Running `lioapply` in a TTY now launches an interactive onboarding and slash-command shell (`src/cli/interactive.ts`, `env-setup.ts`, `infra.ts`, `banner.ts`) with `/provider`, `/cv`, `/whatsapp_instance`, `/up`, `/search`, `/help`, and `/exit`.
- **npm Publishing Readiness:** Added `scripts/postinstall.js` (Playwright Chromium setup outside git checkouts/CI), `.github/workflows/publish-npm.yml` (tag-triggered npm publish with provenance), `files` whitelist in `package.json`, and `AGPL-3.0-only` `LICENSE` across root and workspace packages.

## [0.4.0] - 2026-12-09

### Added
- **`@lioapply/apply` (#11, #29):** Generic Playwright application engine (form inspection, `cv.base.yaml` mapping, dry-run, explicit confirmation, evidence screenshot) with anti-SSRF and CAPTCHA/login/2FA abort (no bypass). Exposed via `pnpm apply`, WhatsApp `/apply`, and MCP `lioapply_prepare_application` / `lioapply_confirm_application`.
- **`linkedin-posts` provider (#38):** Optional Apify-backed LinkedIn posts provider.
- **Glassdoor hardening (#39):** `playwright-extra` stealth plus `JSON-LD` / `__NEXT_DATA__` fallback parsing.
- **Offline provider contract tests (#34)** including Typst special-character PDF compilation.
- **`google-dork` SerpApi fallback** with sticky backend failover.

### Changed
- Pre-release cleanup: ~700 fewer lines, shared `withBrowserPage` / `collectJsonLdPostings` / `stripAccents` helpers, all interfaces centralized in `src/interfaces/`, removed legacy `src/config/providers.ts`.
- Personal `jobs.config.yaml` is no longer tracked by git.

## [0.3.0] - 2026-12-07

### Added
- **Job Application Tracking & Hybrid Persistence (#16):** Full funnel tracking (`saved`, `applied`, `screening`, `technical_test`, `interview`, `offer`, `rejected`, `skipped`) with event timeline in PostgreSQL (`job_applications` JSONB) and automatic `~/.lioapply/applications.json` fallback for standalone CLI/MCP usage.
- **Embedded Kanban & Table Dashboard (`GET /board`) + REST API (#16):** Lightweight single-page board served in `--listen` mode alongside `/applications` CRUD and `POST /applications/sync-email`.
- **Autonomous Read-Only IMAP Email Sync (#16):** Zero-dependency TLS IMAP connector (`EXAMINE` + `BODY.PEEK`, auto-detected Gmail/Outlook/iCloud/Yahoo/Zoho presets from `EMAIL_ADDRESS` + `EMAIL_APP_PASSWORD`) with incremental `lastUid` cursor, zero-cost pre-filtering, batch LLM classification (`create` / `update` / `ignore`), automatic discovery of external applications, and batch WhatsApp status alerts.
- **MCP Application Tracking Tools (`@lioapply/mcp`, #16):** Added `lioapply_list_applications`, `lioapply_track_application`, and `lioapply_update_application_status`.
- **Interactive WhatsApp Commands (#32):** Added `/applied <ID>`, `/skip <ID>`, `/status`, and `/help` on the Evolution API webhook listener.
- **Configurable `sent_jobs` Retention Policy (#33):** Added `JOB_RETENTION_DAYS` / `search.retentionDays` (default 90 days) pruning old unapplied jobs while preserving active tracked applications.

## [0.2.0] - 2026-12-07

### Added
- **Pluggable HTTP/JSON/RSS & ATS Dork Providers (`@lioapply/providers`):** Added `indeed()`, `remotive()`, `githubVagas()`, `weworkremotely()` / `rssFeed()` (#30), and `googleDork()` (#9) with a native zero-key DuckDuckGo backend (`ddg`), optional official API backends (`brave`, `google-cse`, `searxng`), and dedicated `search.googleDork` custom queries in `jobs.config.yaml`.
- **LLM Provider Fallback Chain (#13):** Automatic multi-provider failover across `ClassifierService` and `CvLlmService` (`fallbackProviders` / `CLASSIFIER_FALLBACK_PROVIDERS`) when primary providers hit rate limits or transient outages.
- **HTTP Authentication & Runtime Validation (#28):** Added `ApiKeyAuthGuard`, `WebhookSecretGuard`, and `HttpValidationPipe` protecting listener endpoints.
- **Healthcheck & Structured Execution Metrics (#31):** Added `GET /health` (`200 OK` / `503 Service Unavailable` with PostgreSQL ping latency and `lastRunMetrics`) and structured JSON run summaries (`scraping` by provider, `deduplication`, `classification`, `persistence`, duration, and errors).

### Fixed
- **Provider Config Precedence & Strict Validation:** Fixed `AppModule` / `LioApplyCoreModule` / `createLioApply` ignoring `SEARCH_PROVIDERS` and `search.providers` in `jobs.config.yaml`, and made `resolveProviders()` fail fast on unknown provider names.
- **Canonical URL Deduplication:** Added canonical URL deduplication alongside title/company normalization and fixed Evolution webhook `apikey` handling.

## [0.1.0] - 2026-11-17

### Added
- **Multi-provider job scraping & pipeline (`@lioapply/core`, `@lioapply/providers`):** LinkedIn, Glassdoor and Remotar scraping with persistent title/company deduplication in PostgreSQL (Drizzle ORM).
- **Semantic job classification:** Configurable provider routing (`groq`, `gemini`, `openrouter`, `ollama`, `jev` / System-One) via `jobs.config.yaml` and `.env`.
- **WhatsApp digest & listener (`Evolution API`):** Anti-ban single-batch job digest notifications and `/webhook/evolution` listener for on-demand `/cv` commands.
- **ATS CV optimization engine (`@lioapply/cv`):** Typst PDF compilation, LLM-tailored resume generation from `cv.base.yaml`, Playwright HTML/JSON-LD extraction for job URLs, and deterministic job-language adaptation (`pt`, `en`, `es`).
- **MCP Server (`@lioapply/mcp`):** JSON-RPC 2.0 server over stdio (`--mcp`).
