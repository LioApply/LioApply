# Changelog

All notable changes to **LioApply** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
