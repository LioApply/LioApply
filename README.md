<p align="center">
  <img width="1600" height="400" alt="readme-banner" src="https://github.com/user-attachments/assets/39cac228-a045-4346-ace1-72122fc7ab49" />
</p>

[![LioApply MCP server](https://glama.ai/mcp/servers/LioApply/mcp/badges/score.svg)](https://glama.ai/mcp/servers/LioApply/mcp)


# 🦁 LioApply

**LioApply** é um **agente autônomo de carreira 100% Open-Source** desenvolvido em **NestJS + TypeScript**, acessível via **CLI interativa** e **WhatsApp**, com **navegador próprio (Stagehand)** para busca agêntica de vagas, **Safe Login local**, **otimização de currículos ATS em PDF (via Typst)** e **acompanhamento de candidaturas (`/board`)**.

---

## ✨ Principais Funcionalidades

- **🤖 Agente Configurável (CLI + WhatsApp):** Converse em linguagem natural no terminal (`lioapply`) ou no WhatsApp (`/webhook/evolution`). O próprio agente conduz o onboarding, pergunta seu perfil, estrutura seu currículo e atualiza suas configurações (`~/.lioapply/config.yaml` e `~/.lioapply/cv.yaml`) sob demanda.
- **🌐 Navegador Agêntico (Stagehand) & Safe Login Local:**
  - Busca vagas de forma agêntica em fontes padrão (**LinkedIn**, **LinkedIn Posts**, **Glassdoor**, **Remotar**, **Nerdin**, **Google Dorks**) e em qualquer site/agregador que você adicionar.
  - **Safe Login (`/login`):** Abre o Chromium visível com perfil persistente em `~/.lioapply/browser-profile/` para login manual seguro — suas credenciais nunca saem da sua máquina.
  - Anti-SSRF e detecção segura de CAPTCHA/2FA/login bloqueado (sem tentativa de bypass).
- **🧠 Classificação Semântica Multi-Provider:** Suporte a **Groq**, **Google Gemini**, **OpenRouter**, **Ollama** local e **TypeSafe Jev** com fallback automático entre providers.
- **📄 Otimização de Currículo ATS Sob Demanda (`/cv` + Typst PDF):** Gera PDFs otimizados para ATS em milissegundos a partir do seu currículo base (`~/.lioapply/cv.yaml` / `cv.base.yaml`) e entrega no terminal ou direto no WhatsApp.
- **📊 Funil de Candidaturas (`/board` + IMAP Sync):** Acompanhe vagas salvas, aplicadas e entrevistas via dashboard web (`GET /board`), comandos no WhatsApp (`/applied`, `/skip`, `/status`) e sincronização read-only de e-mail IMAP.
- **🔌 Servidor MCP Nativo (`lioapply mcp`):** Servidor Model Context Protocol oficial em `src/services/mcp/` (`@modelcontextprotocol/sdk` sobre `stdio`), focado em agentes de IA com **20 tools** divididas em **Stagehand Browser** (para agentes sem computador próprio), **deduplicação e classificação semântica** (Jev / Groq / Gemini / OpenRouter / Ollama para economizar tokens), **otimização de currículo ATS (Typst)** e **estado/funil em `~/.lioapply/`**.

---

## 🛠️ Arquitetura & Fluxo de Execução

```mermaid
flowchart TD
    subgraph Channels["Canais de Interação"]
        CLI["CLI Interativa (lioapply)"]
        WA["WhatsApp (Evolution API /webhook/evolution)"]
        CRON["Pipeline One-Shot (lioapply search)"]
    end

    subgraph Agent["Core do Agente (LioAgentService)"]
        LLM["AgentLlmService<br/>(Groq / Gemini / OpenRouter / Ollama)"]
        HOME["LioApplyHomeService<br/>(~/.lioapply/config.yaml & cv.yaml)"]
        BROWSER["StagehandBrowserService<br/>(Stagehand v4 + Safe Login Local)"]
        CV["CvOptimizationService<br/>(LLM ATS + Typst PDF)"]
        TRACK["ApplicationTrackingService<br/>(PostgreSQL / ~/.lioapply/applications.json)"]
    end

    CLI --> LLM
    WA --> LLM
    CRON --> TRACK
    LLM --> HOME
    LLM --> BROWSER
    LLM --> CV
    LLM --> TRACK
```

---

## 📂 Estrutura do Projeto

```text
├── .github/workflows/          # CI/CD (Build, Testes, Deploy SSH e Publish npm)
├── docker-compose.yml          # PostgreSQL, Evolution API e PgAdmin
├── jobs.config.example.yaml    # Template legado de configuração de buscas
├── cv.base.example.yaml        # Template de currículo base em YAML para otimização ATS
├── scripts/postinstall.js      # Setup automático do Chromium (Playwright) em instalações globais
└── src/
    ├── cli/                    # Router, runner e shell interativa (interactive.ts, env-setup.ts, infra.ts, banner.ts)
    ├── config/
    │   ├── lioapply-home.service.ts # Gerenciador unificado de ~/.lioapply/ (config.yaml, cv.yaml, browser-profile/)
    │   └── job-config.service.ts    # Carregador legado YAML/ENV para o pipeline one-shot
    ├── controllers/
    │   └── applications.controller.ts # CRUD de candidaturas e sync IMAP
    ├── database/schema.ts      # Tabelas Drizzle ORM (sent_jobs, job_applications)
    ├── repositories/           # Repositórios PostgreSQL + fallback JSON local
    ├── services/
    │   ├── agent/              # LioAgentService e AgentLlmService (tool calling multi-provider)
    │   ├── browser/            # StagehandBrowserService (Stagehand v4 + Safe Login)
    │   ├── cv/                 # Otimização ATS (Multi-provider LLM + Typst PDF)
    │   ├── classifier/         # ClassifierService + providers (Groq, Gemini, OpenRouter, Ollama, Jev)
    │   ├── applications/       # Tracking de candidaturas, /board e IMAP sync
    │   ├── apply/              # AutoApply supervisionado (dry-run + confirmação)
    │   ├── task-service/       # Orquestrador do pipeline one-shot e Digest
    │   └── whatsapp-service/   # Evolution API + roteamento de comandos e agente
    ├── cli.ts                  # Binário executável (`lioapply`)
    └── main.ts                 # Bootstrap NestJS (`--run-now`, `--listen`)
```

---

## 🚀 Como Rodar (Quick Start)

### Pré-requisitos
- **Node.js 22+**
- **Docker & Docker Compose** *(opcional — necessário apenas para PostgreSQL e Evolution API / WhatsApp)*
- **Chromium (Playwright)** e **Typst CLI** são instalados **automaticamente** (no `postinstall` e/ou sob demanda na primeira execução em `~/.lioapply/bin/`).
  - Para desativar downloads automáticos: `LIOAPPLY_SKIP_BROWSER_DOWNLOAD=1` e `LIOAPPLY_SKIP_TYPST_DOWNLOAD=1`.
  - Para usar binários próprios: `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/caminho/chrome` e `TYPST_BIN=/caminho/typst`.

### Opção A — Instalação Global via npm (Recomendado)

```bash
npm i -g lioapply
lioapply
```

Ao executar `lioapply` sem argumentos, a CLI interativa prepara o ambiente (`~/.lioapply/`), oferece subir os containers opcionais e libera tanto **conversa em linguagem natural com o Lio** quanto os slash commands:
- `/provider` — Seleciona e configura o provedor de IA (`groq`, `gemini`, `openrouter`, `nvidia`, `openai`, `deftrouter`, `ollama`)
- `/login [url]` — Abre o navegador local visível para **Safe Login** (ex.: LinkedIn) salvando cookies apenas na sua máquina
- `/cv` — Cria/edita seu currículo base em `~/.lioapply/cv.yaml` (ou `/cv <id|url|texto>` para gerar PDF ATS)
- `/whatsapp_instance` — Verifica e conecta sua instância do WhatsApp na Evolution API, com QR Code no terminal
- `/up` — Sobe os containers Docker (`postgres` + `evolution-api`)
- `/search` — Executa o pipeline one-shot de busca e classificação de vagas
- **Texto livre** — Converse direto com o agente (ex.: *"Quero vagas de Backend Node.js remoto"*, *"Busque vagas de React"*, *"Desativa o Glassdoor das minhas fontes"*)

Use `Tab` para completar comandos e `↑`/`↓` para navegar no histórico. A CLI respeita `NO_COLOR` e funciona com entrada via pipe.

### Opção B — Clonar o Repositório (Desenvolvimento)

```bash
git clone https://github.com/LioApply/LioApply.git
cd LioApply
pnpm install
pnpm run build
```

#### Estrutura em `~/.lioapply/`
O Lio centraliza sua configuração pessoal em `~/.lioapply/` (ou no caminho definido por `LIOAPPLY_HOME`):
- `config.yaml` — Provider de IA, perfil alvo, fontes ativas (`linkedin`, `linkedin-posts`, `glassdoor`, `remotar`, `nerdin`, `google-dork`), modelo do Stagehand (`browser.model`) e agendamento.
- `cv.yaml` — Currículo base estruturado (migrado automaticamente de `cv.base.yaml` se existir no diretório atual).
- `browser-profile/` — Perfil local persistente do Chromium para o Safe Login.
- `bin/` — Binários gerenciados automaticamente (`typst` e `cloudflared`).
- `applications.json` — Persistência local de candidaturas quando não há PostgreSQL configurado.

#### Escolher um serviço para adaptar o currículo

Se o provedor gratuito estiver no limite, use `/config cv` para mudar só a adaptação do currículo.
Selecione o serviço da sua chave e confirme o modelo. Para voltar, repita o comando e escolha o
provedor anterior.

| Serviço | Chave | Modelo padrão |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `gpt-5.4-mini` |
| `deftrouter` | `DEFTROUTER_API_KEY` | `openai-gpt-5-4-mini` |

A adaptação envia dados do currículo e da vaga ao serviço escolhido e pode gerar cobrança.
Essas duas opções usam endereços fixos e chaves próprias. Não reutilizam `CV_BASE_URL` ou
`CV_API_KEY`. Só entram na classificação ou na adaptação por seleção explícita, inclusive
como alternativa em `fallbackProviders`. Sem uma lista de alternativas, a falha de uma
dessas opções interrompe a operação. Para configurar o agente ou o classificador, use `/config`.

#### Configurar o `.env` (Secrets)
Copie `.env.example` para `.env` e informe as chaves que desejar usar:

```env
# Provedores de IA (pelo menos 1)
GROQ_API_KEY=gsk_...
# GEMINI_API_KEY=AIza...
# OPENROUTER_API_KEY=sk-or-v1-...

# Overrides opcionais de provider/modelo/timeout (também lê ~/.lioapply/config.yaml -> ai.*)
# CV_PROVIDER=openrouter
# CV_MODEL=google/gemini-2.5-flash
# CV_FALLBACK_PROVIDERS=openrouter,gemini
# OPENROUTER_MODEL=google/gemini-2.5-flash
# LLM_HTTP_TIMEOUT_MS=180000

# Opcionais (para modo WhatsApp / PostgreSQL)
DATABASE_CONNECTION_URI=postgresql://postgres:PASSWORD@localhost:5432/postgres?schema=public
EVOLUTION_API_URL=http://localhost:8080
AUTHENTICATION_API_KEY=sua-chave-evolution
INSTANCE_NAME=lioapply
WHATSAPP_NUMBER=5511999999999
```

#### Comandos de Execução
- **Daemon do agente em container Docker (sobrevive ao encerramento do SSH):** `lioapply start` (use `--build` para buildar localmente ou `--foreground` para rodar direto no host)
  - Ver logs: `lioapply logs` (`--no-follow`, `--tail N`)
  - Parar: `lioapply stop` (ou `lioapply stop --all` para encerrar também PostgreSQL e Evolution API)
- **CLI interativa / Agente:** `node dist/cli.js` (ou `lioapply`)
- **Busca agêntica one-shot:** `pnpm run search`
- **Listener WhatsApp + Dashboard `/board`:** `pnpm run listen`
- **Gerar CV ATS:** `pnpm run cv <id|url|descrição>`
- **Servidor MCP Nativo (stdio):** `pnpm run mcp` (ou `lioapply mcp`)

Exemplo para `claude_desktop_config.json` / Cursor:
```json
{
  "mcpServers": {
    "lioapply": {
      "command": "lioapply",
      "args": ["mcp"]
    }
  }
}
```

---

## 🌐 API HTTP do LioApply (`pnpm run listen`)

Ao iniciar o listener (`pnpm run listen`), a aplicação expõe:

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/` | Status básico da aplicação. |
| `GET` | `/health` | Readiness check com latência do PostgreSQL e métricas da última execução. |
| `GET` | `/board` | Dashboard web (Kanban + Tabela) para acompanhar candidaturas. |
| `GET/POST/PATCH/DELETE` | `/applications` | CRUD de candidaturas acompanhadas (`POST /applications/sync-email` para IMAP sync). |
| `POST` | `/instance/create` | Cria instância na Evolution API. |
| `GET` | `/instance/connect/:instanceName` | Obtém status/QR Code da instância no WhatsApp. |
| `POST` | `/message/sendText/:instanceName` | Envia mensagem de texto via Evolution API. |
| `POST` | `/webhook/evolution` | Webhook do WhatsApp: processa comandos (`/cv`, `/applied`, `/skip`, `/apply`, `/status`, `/help`) e roteia mensagens em linguagem natural para o `LioAgentService`. |

---

## 🧪 Testes Automatizados

```bash
pnpm test
```

---

## 📄 Licença

Distribuído sob a licença **AGPL-3.0-only**. Veja [LICENSE](./LICENSE) para mais informações.
