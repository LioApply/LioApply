import { Injectable, Logger, Optional } from '@nestjs/common';
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  CloudflaredDownloadInfo,
  HandoffTunnelHandle,
} from '../../interfaces/browser/handoff-tunnel.interface';

const TRYCLOUDFLARE_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const DISABLED_MODES = new Set(['off', 'false', '0', 'none', 'disabled']);
const CLOUDFLARED_BASE_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download';

export function resolveCloudflaredDownloadInfo(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): CloudflaredDownloadInfo | null {
  if (platform === 'linux') {
    if (arch === 'x64') {
      return {
        url: `${CLOUDFLARED_BASE_URL}/cloudflared-linux-amd64`,
        fileName: 'cloudflared',
        isTgz: false,
      };
    }
    if (arch === 'arm64') {
      return {
        url: `${CLOUDFLARED_BASE_URL}/cloudflared-linux-arm64`,
        fileName: 'cloudflared',
        isTgz: false,
      };
    }
    if (arch === 'arm') {
      return {
        url: `${CLOUDFLARED_BASE_URL}/cloudflared-linux-arm`,
        fileName: 'cloudflared',
        isTgz: false,
      };
    }
    return null;
  }

  if (platform === 'win32' && arch === 'x64') {
    return {
      url: `${CLOUDFLARED_BASE_URL}/cloudflared-windows-amd64.exe`,
      fileName: 'cloudflared.exe',
      isTgz: false,
    };
  }

  if (platform === 'darwin') {
    if (arch === 'arm64') {
      return {
        url: `${CLOUDFLARED_BASE_URL}/cloudflared-darwin-arm64.tgz`,
        fileName: 'cloudflared',
        isTgz: true,
      };
    }
    if (arch === 'x64') {
      return {
        url: `${CLOUDFLARED_BASE_URL}/cloudflared-darwin-amd64.tgz`,
        fileName: 'cloudflared',
        isTgz: true,
      };
    }
    return null;
  }

  return null;
}

@Injectable()
export class HandoffTunnelService {
  private readonly logger = new Logger(HandoffTunnelService.name);
  private downloadPromise: Promise<string | null> | null = null;

  constructor(@Optional() private readonly homeService?: LioApplyHomeService) {}

  isEnabled(): boolean {
    const mode = (process.env.HANDOFF_TUNNEL || 'auto').trim().toLowerCase();
    return !DISABLED_MODES.has(mode);
  }

  protected spawnProcess(binPath: string, args: string[]) {
    return nodeSpawn(binPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  }

  protected hasBinaryInPath(binName: string): boolean {
    try {
      const res = nodeSpawnSync(binName, ['--version'], {
        stdio: 'ignore',
        timeout: 3000,
      });
      return res.status === 0;
    } catch {
      return false;
    }
  }

  private getManagedBinDir(): string {
    const baseDir =
      this.homeService?.getHomeDir() ||
      process.env.LIOAPPLY_HOME ||
      path.join(os.homedir(), '.lioapply');
    return path.join(path.resolve(baseDir), 'bin');
  }

  async resolveBinaryPath(): Promise<string | null> {
    const envPath = (process.env.CLOUDFLARED_PATH || '').trim();
    if (envPath && fs.existsSync(envPath)) {
      return envPath;
    }

    if (this.hasBinaryInPath('cloudflared')) {
      return 'cloudflared';
    }

    const info = resolveCloudflaredDownloadInfo();
    if (!info) {
      this.logger.warn(
        `cloudflared não possui download automático para ${process.platform}/${process.arch}; usando fallback local.`,
      );
      return null;
    }

    const binDir = this.getManagedBinDir();
    const targetPath = path.join(binDir, info.fileName);
    if (fs.existsSync(targetPath)) {
      return targetPath;
    }

    if (!this.downloadPromise) {
      this.downloadPromise = this.downloadCloudflared(
        info,
        binDir,
        targetPath,
      ).finally(() => {
        this.downloadPromise = null;
      });
    }

    return this.downloadPromise;
  }

  private async downloadCloudflared(
    info: CloudflaredDownloadInfo,
    binDir: string,
    targetPath: string,
  ): Promise<string | null> {
    const tmpPath = `${targetPath}.tmp-${process.pid}`;
    try {
      this.logger.log(
        `⬇️ Baixando cloudflared sob demanda para ${targetPath}...`,
      );
      fs.mkdirSync(binDir, { recursive: true });

      const res = await fetch(info.url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ao baixar ${info.url}`);
      }

      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(tmpPath, buf);

      if (info.isTgz) {
        const tarRes = nodeSpawnSync('tar', ['-xzf', tmpPath, '-C', binDir], {
          stdio: 'ignore',
        });
        fs.rmSync(tmpPath, { force: true });
        if (tarRes.status !== 0 || !fs.existsSync(targetPath)) {
          throw new Error('Falha ao extrair cloudflared do arquivo .tgz');
        }
      } else {
        fs.renameSync(tmpPath, targetPath);
      }

      if (process.platform !== 'win32') {
        fs.chmodSync(targetPath, 0o755);
      }

      this.logger.log(`✅ cloudflared instalado em ${targetPath}`);
      return targetPath;
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup error
      }
      this.logger.warn(
        `Falha ao baixar cloudflared (${err instanceof Error ? err.message : String(err)}); usando fallback local.`,
      );
      return null;
    }
  }

  async openTunnel(
    targetUrl: string,
    timeoutMs = 15000,
  ): Promise<HandoffTunnelHandle | null> {
    if (!this.isEnabled()) {
      return null;
    }

    const binPath = await this.resolveBinaryPath();
    if (!binPath) {
      return null;
    }

    return new Promise<HandoffTunnelHandle | null>((resolve) => {
      let settled = false;
      let closed = false;
      let outputTail = '';
      let child: ReturnType<HandoffTunnelService['spawnProcess']>;

      const finish = (result: HandoffTunnelHandle | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        resolve(result);
      };

      const terminateChild = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          return;
        }
        await new Promise<void>((done) => {
          const forceTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            done();
          }, 2000);
          forceTimer.unref();

          child.once('exit', () => {
            clearTimeout(forceTimer);
            done();
          });

          try {
            child.kill('SIGTERM');
          } catch {
            clearTimeout(forceTimer);
            done();
          }
        });
      };

      const startupTimer = setTimeout(() => {
        this.logger.warn(
          `Timeout (${timeoutMs}ms) ao abrir Cloudflare Quick Tunnel para ${targetUrl}. Última saída: ${outputTail.trim().slice(-240) || 'sem saída'}`,
        );
        void terminateChild();
        finish(null);
      }, timeoutMs);
      startupTimer.unref();

      try {
        child = this.spawnProcess(binPath, [
          'tunnel',
          '--no-autoupdate',
          '--url',
          targetUrl,
        ]);
      } catch (err) {
        this.logger.warn(
          `Erro ao iniciar cloudflared: ${err instanceof Error ? err.message : String(err)}`,
        );
        finish(null);
        return;
      }

      const onData = (chunk: Buffer | string) => {
        const text = chunk.toString();
        outputTail = (outputTail + text).slice(-1000);
        if (settled) return;
        const match =
          TRYCLOUDFLARE_URL_RE.exec(text) ||
          TRYCLOUDFLARE_URL_RE.exec(outputTail);
        if (match) {
          const publicUrl = match[0].replace(/\/+$/, '');
          this.logger.log(`🌐 Cloudflare Quick Tunnel ativo: ${publicUrl}`);
          finish({
            publicUrl,
            close: terminateChild,
          });
        }
      };

      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);

      child.once('error', (err) => {
        this.logger.warn(
          `Erro no processo cloudflared: ${err instanceof Error ? err.message : String(err)}`,
        );
        void terminateChild();
        finish(null);
      });

      child.once('exit', (code, signal) => {
        if (!settled) {
          this.logger.warn(
            `cloudflared encerrou antes de abrir o túnel (code=${code}, signal=${signal}). Saída: ${outputTail.trim().slice(-240) || 'sem saída'}`,
          );
          closed = true;
          finish(null);
        }
      });
    });
  }
}
