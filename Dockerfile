# =========================================================
# Base com Node.js e Playwright
# =========================================================
FROM mcr.microsoft.com/playwright:v1.60.0-noble AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /usr/src/app

# Instala o pnpm via npm e xz-utils para extrair o binário do Typst
RUN apt-get update && \
    apt-get install -y --no-install-recommends xz-utils && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g pnpm@10 && \
    ARCH=$(uname -m) && \
    curl -fsSL "https://github.com/typst/typst/releases/latest/download/typst-${ARCH}-unknown-linux-musl.tar.xz" | tar -xJ --strip-components=1 -C /usr/local/bin "typst-${ARCH}-unknown-linux-musl/typst" && \
    chmod +x /usr/local/bin/typst && \
    CF_ARCH=$(case "$(uname -m)" in x86_64) echo amd64;; aarch64|arm64) echo arm64;; *) echo amd64;; esac) && \
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${CF_ARCH}" -o /usr/local/bin/cloudflared && \
    chmod +x /usr/local/bin/cloudflared

# =========================================================
# Dependencies
# =========================================================
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

RUN pnpm fetch --frozen-lockfile

# =========================================================
# Build
# =========================================================
FROM base AS build

COPY --from=deps /pnpm /pnpm

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts/postinstall.js ./scripts/postinstall.js

RUN pnpm install --offline --frozen-lockfile

COPY . .

RUN pnpm build

# =========================================================
# Production deps
# =========================================================
FROM base AS prod-deps

COPY --from=deps /pnpm /pnpm

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts/postinstall.js ./scripts/postinstall.js

RUN pnpm install --prod --offline --frozen-lockfile

# =========================================================
# Runner
# =========================================================
FROM base AS runner

ENV NODE_ENV=production

COPY --from=prod-deps /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/dist ./dist
COPY --from=build /usr/src/app/package.json ./package.json
COPY --from=build /usr/src/app/jobs.config*.yaml ./
COPY --from=build /usr/src/app/cv.base*.yaml ./

EXPOSE 3000

CMD ["node", "dist/cli", "start", "--foreground"]