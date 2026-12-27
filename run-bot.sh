#!/usr/bin/env bash
# ==============================================================================
# LioApply - Gerenciador do Daemon do Agente (WhatsApp 24/7 + Cron Agêntico)
# ==============================================================================

set -e

# Determina o diretório onde o script está localizado
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"

# Garante que os caminhos comuns de Node/NVM/PNPM/Typst estejam no PATH do cron
export PATH="/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin:$HOME/.local/share/pnpm:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | tail -n 1)/bin:$PATH"

# Se o node ainda não estiver no PATH, tenta carregar o NVM
if ! command -v node &> /dev/null; then
    [ -s "$HOME/.nvm/nvm.sh" ] && \. "$HOME/.nvm/nvm.sh"
fi

LOG_FILE="$PROJECT_DIR/cron.log"
LISTENER_LOG="$PROJECT_DIR/listener.log"
PID_FILE="$PROJECT_DIR/.lioapply-daemon.pid"
DAEMON_PATTERN="^node .*dist/(main|cli)\.js (--listen|start( --foreground)?)$"

# Função para garantir que o daemon unificado (`dist/cli.js start`) esteja rodando
ensure_daemon() {
    local force_restart="${1:-false}"

    if [ "$force_restart" = "true" ]; then
        if [ -f "$PID_FILE" ]; then
            OLD_PID=$(cat "$PID_FILE" 2>/dev/null || true)
            if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
                kill "$OLD_PID" 2>/dev/null || true
                for _ in 1 2 3 4 5; do
                    kill -0 "$OLD_PID" 2>/dev/null || break
                    sleep 1
                done
                kill -9 "$OLD_PID" 2>/dev/null || true
            fi
            rm -f "$PID_FILE"
        fi
        pkill -f "$DAEMON_PATTERN" 2>/dev/null || true
        for _ in 1 2 3 4 5; do
            pgrep -f "$DAEMON_PATTERN" > /dev/null 2>&1 || break
            sleep 1
        done
        pkill -9 -f "$DAEMON_PATTERN" 2>/dev/null || true
    fi

    if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE" 2>/dev/null)" 2>/dev/null; then
        return 0
    fi

    if ! pgrep -f "$DAEMON_PATTERN" > /dev/null 2>&1; then
        # Descobre o IP do gateway Docker para a Evolution API conseguir chamar o host
        GATEWAY_IP=$(docker inspect evolution_api --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' 2>/dev/null | head -n 1 || true)
        if [ -z "$GATEWAY_IP" ]; then
            GATEWAY_IP="172.17.0.1"
        fi
        export WEBHOOK_HOST_IP="$GATEWAY_IP"

        echo "🤖 [$(date '+%Y-%m-%d %H:%M:%S')] Iniciando daemon LioApply (WhatsApp + /board + cron agêntico, Gateway: $WEBHOOK_HOST_IP)..." >> "$LISTENER_LOG"
        nohup node "$PROJECT_DIR/dist/cli.js" start --foreground >> "$LISTENER_LOG" 2>&1 < /dev/null &
        echo $! > "$PID_FILE"
    fi
}

# Verifica se a build (dist/cli.js) existe; se não existir, compila
if [ ! -f "$PROJECT_DIR/dist/cli.js" ]; then
    echo "⚠️ Arquivo dist/cli.js não encontrado. Compilando projeto..." >> "$LOG_FILE"
    if command -v pnpm &> /dev/null; then
        pnpm run build >> "$LOG_FILE" 2>&1
    elif command -v npm &> /dev/null; then
        npm run build >> "$LOG_FILE" 2>&1
    else
        echo "❌ Nem pnpm nem npm encontrados no PATH." >> "$LOG_FILE"
        exit 1
    fi
fi

# Se chamado com --restart-listener (ex: pelo deploy do GitHub Actions), reinicia o daemon e sai
if [ "${1:-}" = "--restart-listener" ]; then
    ensure_daemon "true"
    echo "✅ Daemon LioApply reiniciado em background."
    exit 0
fi

# Se chamado com --once, executa uma busca agêntica one-shot (sem duplicar o daemon)
if [ "${1:-}" = "--once" ]; then
    echo "==========================================================" >> "$LOG_FILE"
    echo "🕒 [$(date '+%Y-%m-%d %H:%M:%S')] Executando busca agêntica one-shot..." >> "$LOG_FILE"
    node "$PROJECT_DIR/dist/cli.js" search >> "$LOG_FILE" 2>&1
    EXIT_CODE=$?
    echo "✅ Finalizado com código: $EXIT_CODE" >> "$LOG_FILE"
    exit $EXIT_CODE
fi

# Comportamento padrão: garante que o daemon (WhatsApp 24/7 + cron interno) esteja ativo
ensure_daemon "false"
exit 0
