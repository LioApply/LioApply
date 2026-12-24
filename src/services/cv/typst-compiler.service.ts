import { Injectable, Logger, Optional } from '@nestjs/common';
import { execFile, spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import { TypstDownloadInfo } from '../../interfaces/cv/typst.interface';
import { findExistingFile } from '../../utils/yaml';

const execFileAsync = promisify(execFile);

const TYPST_RELEASE_BASE_URL =
  'https://github.com/typst/typst/releases/latest/download';

export function resolveTypstDownloadInfo(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): TypstDownloadInfo | null {
  if (platform === 'linux') {
    if (arch === 'x64') {
      const archiveEntryDir = 'typst-x86_64-unknown-linux-musl';
      return {
        url: `${TYPST_RELEASE_BASE_URL}/${archiveEntryDir}.tar.xz`,
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir,
      };
    }
    if (arch === 'arm64') {
      const archiveEntryDir = 'typst-aarch64-unknown-linux-musl';
      return {
        url: `${TYPST_RELEASE_BASE_URL}/${archiveEntryDir}.tar.xz`,
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir,
      };
    }
    return null;
  }

  if (platform === 'darwin') {
    if (arch === 'x64') {
      const archiveEntryDir = 'typst-x86_64-apple-darwin';
      return {
        url: `${TYPST_RELEASE_BASE_URL}/${archiveEntryDir}.tar.xz`,
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir,
      };
    }
    if (arch === 'arm64') {
      const archiveEntryDir = 'typst-aarch64-apple-darwin';
      return {
        url: `${TYPST_RELEASE_BASE_URL}/${archiveEntryDir}.tar.xz`,
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir,
      };
    }
    return null;
  }

  if (platform === 'win32' && arch === 'x64') {
    const archiveEntryDir = 'typst-x86_64-pc-windows-msvc';
    return {
      url: `${TYPST_RELEASE_BASE_URL}/${archiveEntryDir}.zip`,
      archiveType: 'zip',
      binaryName: 'typst.exe',
      archiveEntryDir,
    };
  }

  return null;
}

export function isTypstAutoDownloadDisabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const val = (env.LIOAPPLY_SKIP_TYPST_DOWNLOAD || '').trim().toLowerCase();
  return val === '1' || val === 'true';
}

@Injectable()
export class TypstCompilerService {
  private readonly logger = new Logger(TypstCompilerService.name);
  private downloadPromise: Promise<string> | null = null;

  constructor(@Optional() private readonly homeService?: LioApplyHomeService) {}

  getManagedBinDir(): string {
    const baseDir =
      this.homeService?.getHomeDir() ||
      process.env.LIOAPPLY_HOME ||
      path.join(os.homedir(), '.lioapply');
    return path.join(path.resolve(baseDir), 'bin');
  }

  protected hasBinaryInPath(binName: string): boolean {
    try {
      const res = spawnSync(binName, ['--version'], {
        stdio: 'ignore',
        timeout: 3000,
      });
      return res.status === 0;
    } catch {
      return false;
    }
  }

  resolveTypstBinary(): string {
    const binaryName = process.platform === 'win32' ? 'typst.exe' : 'typst';
    return (
      findExistingFile([
        process.env.TYPST_BIN,
        path.join(os.homedir(), '.local', 'bin', binaryName),
        '/usr/local/bin/typst',
        '/usr/bin/typst',
        path.join(this.getManagedBinDir(), binaryName),
      ]) || 'typst'
    );
  }

  async ensureTypstBinary(): Promise<string> {
    const envBin = (process.env.TYPST_BIN || '').trim();
    if (envBin && fs.existsSync(envBin)) {
      return envBin;
    }

    const binaryName = process.platform === 'win32' ? 'typst.exe' : 'typst';
    const systemBin = findExistingFile([
      path.join(os.homedir(), '.local', 'bin', binaryName),
      '/usr/local/bin/typst',
      '/usr/bin/typst',
    ]);
    if (systemBin) {
      return systemBin;
    }

    if (this.hasBinaryInPath('typst')) {
      return 'typst';
    }

    const binDir = this.getManagedBinDir();
    const targetPath = path.join(binDir, binaryName);
    if (fs.existsSync(targetPath)) {
      return targetPath;
    }

    if (isTypstAutoDownloadDisabled()) {
      throw new Error(
        'Typst não encontrado e download automático desabilitado (LIOAPPLY_SKIP_TYPST_DOWNLOAD). Instale manualmente com `curl -fsSL https://typst.community/typst-install/install.sh | sh` ou defina TYPST_BIN.',
      );
    }

    const info = resolveTypstDownloadInfo();
    if (!info) {
      throw new Error(
        `Typst não possui download automático para ${process.platform}/${process.arch}. Instale manualmente (https://github.com/typst/typst) ou defina TYPST_BIN.`,
      );
    }

    if (!this.downloadPromise) {
      this.downloadPromise = this.downloadTypst(
        info,
        binDir,
        targetPath,
      ).finally(() => {
        this.downloadPromise = null;
      });
    }

    return this.downloadPromise;
  }

  protected async downloadTypst(
    info: TypstDownloadInfo,
    binDir: string,
    targetPath: string,
  ): Promise<string> {
    fs.mkdirSync(binDir, { recursive: true });
    const tmpArchive = `${targetPath}.tmp-${process.pid}.${info.archiveType}`;
    const extractDir = fs.mkdtempSync(path.join(binDir, 'typst-extract-'));

    try {
      this.logger.log(`⬇️ Baixando Typst sob demanda para ${targetPath}...`);
      const res = await fetch(info.url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ao baixar ${info.url}`);
      }

      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(tmpArchive, buf);

      let extractedBinary: string;
      if (info.archiveType === 'tar.xz') {
        const tarRes = spawnSync(
          'tar',
          [
            '-xJf',
            tmpArchive,
            '--strip-components=1',
            '-C',
            extractDir,
            `${info.archiveEntryDir}/${info.binaryName}`,
          ],
          { stdio: 'pipe' },
        );
        extractedBinary = path.join(extractDir, info.binaryName);
        if (tarRes.status !== 0 || !fs.existsSync(extractedBinary)) {
          throw new Error(
            `Falha ao extrair Typst do arquivo .tar.xz: ${tarRes.stderr?.toString().trim() || 'erro desconhecido'}`,
          );
        }
      } else {
        let tarRes = spawnSync('tar', ['-xf', tmpArchive, '-C', extractDir], {
          stdio: 'pipe',
        });
        if (tarRes.status !== 0 && process.platform === 'win32') {
          const escapedSrc = tmpArchive.replace(/'/g, "''");
          const escapedDst = extractDir.replace(/'/g, "''");
          tarRes = spawnSync(
            'powershell',
            [
              '-NoProfile',
              '-Command',
              `Expand-Archive -Path '${escapedSrc}' -DestinationPath '${escapedDst}' -Force`,
            ],
            { stdio: 'pipe' },
          );
        }
        extractedBinary = path.join(
          extractDir,
          info.archiveEntryDir,
          info.binaryName,
        );
        if (tarRes.status !== 0 || !fs.existsSync(extractedBinary)) {
          throw new Error(
            `Falha ao extrair Typst do arquivo .zip: ${tarRes.stderr?.toString().trim() || 'erro desconhecido'}`,
          );
        }
      }

      fs.renameSync(extractedBinary, targetPath);
      if (process.platform !== 'win32') {
        fs.chmodSync(targetPath, 0o755);
      }

      this.logger.log(`✅ Typst instalado em ${targetPath}`);
      return targetPath;
    } finally {
      try {
        fs.rmSync(tmpArchive, { force: true });
      } catch {
        // ignore cleanup error
      }
      try {
        fs.rmSync(extractDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  async compileToPdfBuffer(typstSource: string): Promise<Buffer> {
    const tempId = randomUUID();
    const tmpDir = os.tmpdir();
    const inputTypPath = path.join(tmpDir, `cv-${tempId}.typ`);
    const outputPdfPath = path.join(tmpDir, `cv-${tempId}.pdf`);

    try {
      const typstBinary = await this.ensureTypstBinary();
      await fs.promises.writeFile(inputTypPath, typstSource, 'utf8');
      await execFileAsync(typstBinary, ['compile', inputTypPath, outputPdfPath], {
        timeout: 15000,
      });
      const pdfBuffer = await fs.promises.readFile(outputPdfPath);
      this.logger.log(
        `📄 Currículo compilado com sucesso via Typst (${(pdfBuffer.length / 1024).toFixed(1)} KB).`,
      );
      return pdfBuffer;
    } finally {
      await fs.promises.unlink(inputTypPath).catch(() => undefined);
      await fs.promises.unlink(outputPdfPath).catch(() => undefined);
    }
  }
}
