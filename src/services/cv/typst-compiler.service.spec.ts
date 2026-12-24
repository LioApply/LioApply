import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LioApplyHomeService } from '../../config/lioapply-home.service';
import {
  isTypstAutoDownloadDisabled,
  resolveTypstDownloadInfo,
  TypstCompilerService,
} from './typst-compiler.service';

describe('TypstCompilerService', () => {
  const originalEnv = process.env;
  let tmpDir: string;
  let homeService: LioApplyHomeService;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.TYPST_BIN;
    delete process.env.LIOAPPLY_SKIP_TYPST_DOWNLOAD;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-typst-test-'));
    homeService = new LioApplyHomeService(tmpDir);
  });

  afterEach(() => {
    process.env = originalEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('resolveTypstDownloadInfo', () => {
    it('maps supported platforms and architectures to official release URLs', () => {
      expect(resolveTypstDownloadInfo('linux', 'x64')).toEqual({
        url: 'https://github.com/typst/typst/releases/latest/download/typst-x86_64-unknown-linux-musl.tar.xz',
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir: 'typst-x86_64-unknown-linux-musl',
      });
      expect(resolveTypstDownloadInfo('linux', 'arm64')).toEqual({
        url: 'https://github.com/typst/typst/releases/latest/download/typst-aarch64-unknown-linux-musl.tar.xz',
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir: 'typst-aarch64-unknown-linux-musl',
      });
      expect(resolveTypstDownloadInfo('darwin', 'x64')).toEqual({
        url: 'https://github.com/typst/typst/releases/latest/download/typst-x86_64-apple-darwin.tar.xz',
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir: 'typst-x86_64-apple-darwin',
      });
      expect(resolveTypstDownloadInfo('darwin', 'arm64')).toEqual({
        url: 'https://github.com/typst/typst/releases/latest/download/typst-aarch64-apple-darwin.tar.xz',
        archiveType: 'tar.xz',
        binaryName: 'typst',
        archiveEntryDir: 'typst-aarch64-apple-darwin',
      });
      expect(resolveTypstDownloadInfo('win32', 'x64')).toEqual({
        url: 'https://github.com/typst/typst/releases/latest/download/typst-x86_64-pc-windows-msvc.zip',
        archiveType: 'zip',
        binaryName: 'typst.exe',
        archiveEntryDir: 'typst-x86_64-pc-windows-msvc',
      });
      expect(resolveTypstDownloadInfo('freebsd', 'x64')).toBeNull();
    });

    it('evaluates isTypstAutoDownloadDisabled()', () => {
      expect(isTypstAutoDownloadDisabled({})).toBe(false);
      expect(
        isTypstAutoDownloadDisabled({ LIOAPPLY_SKIP_TYPST_DOWNLOAD: '1' }),
      ).toBe(true);
      expect(
        isTypstAutoDownloadDisabled({ LIOAPPLY_SKIP_TYPST_DOWNLOAD: 'true' }),
      ).toBe(true);
      expect(
        isTypstAutoDownloadDisabled({ LIOAPPLY_SKIP_TYPST_DOWNLOAD: '0' }),
      ).toBe(false);
    });
  });

  describe('ensureTypstBinary', () => {
    it('prioritizes TYPST_BIN when it exists on disk without downloading', async () => {
      const customBin = path.join(tmpDir, 'custom-typst');
      fs.writeFileSync(customBin, '');
      process.env.TYPST_BIN = customBin;

      const service = new TypstCompilerService(homeService);
      const downloadSpy = jest.spyOn(service as any, 'downloadTypst');

      await expect(service.ensureTypstBinary()).resolves.toBe(customBin);
      expect(downloadSpy).not.toHaveBeenCalled();
    });

    it('reuses typst from PATH when available without downloading', async () => {
      const yamlUtils = require('../../utils/yaml');
      const findSpy = jest
        .spyOn(yamlUtils, 'findExistingFile')
        .mockReturnValue(undefined);
      const service = new TypstCompilerService(homeService);
      jest.spyOn(service as any, 'hasBinaryInPath').mockReturnValue(true);
      const downloadSpy = jest.spyOn(service as any, 'downloadTypst');

      try {
        await expect(service.ensureTypstBinary()).resolves.toBe('typst');
        expect(downloadSpy).not.toHaveBeenCalled();
      } finally {
        findSpy.mockRestore();
      }
    });

    it('reuses managed binary in ~/.lioapply/bin/ when available without downloading', async () => {
      const yamlUtils = require('../../utils/yaml');
      const findSpy = jest
        .spyOn(yamlUtils, 'findExistingFile')
        .mockReturnValue(undefined);
      const binaryName = process.platform === 'win32' ? 'typst.exe' : 'typst';
      const managedBin = path.join(tmpDir, 'bin', binaryName);
      fs.mkdirSync(path.dirname(managedBin), { recursive: true });
      fs.writeFileSync(managedBin, '');

      const service = new TypstCompilerService(homeService);
      jest.spyOn(service as any, 'hasBinaryInPath').mockReturnValue(false);
      const downloadSpy = jest.spyOn(service as any, 'downloadTypst');

      try {
        await expect(service.ensureTypstBinary()).resolves.toBe(managedBin);
        expect(downloadSpy).not.toHaveBeenCalled();
      } finally {
        findSpy.mockRestore();
      }
    });

    it('downloads on demand when absent and deduplicates concurrent calls', async () => {
      const yamlUtils = require('../../utils/yaml');
      const findSpy = jest
        .spyOn(yamlUtils, 'findExistingFile')
        .mockReturnValue(undefined);
      const service = new TypstCompilerService(homeService);
      jest.spyOn(service as any, 'hasBinaryInPath').mockReturnValue(false);

      const managedBin = path.join(
        service.getManagedBinDir(),
        process.platform === 'win32' ? 'typst.exe' : 'typst',
      );
      const downloadSpy = jest
        .spyOn(service as any, 'downloadTypst')
        .mockImplementation(async () => {
          await new Promise((r) => setTimeout(r, 15));
          return managedBin;
        });

      try {
        const [a, b] = await Promise.all([
          service.ensureTypstBinary(),
          service.ensureTypstBinary(),
        ]);
        expect(a).toBe(managedBin);
        expect(b).toBe(managedBin);
        expect(downloadSpy).toHaveBeenCalledTimes(1);
      } finally {
        findSpy.mockRestore();
      }
    });

    it('throws an actionable error when LIOAPPLY_SKIP_TYPST_DOWNLOAD=1', async () => {
      const yamlUtils = require('../../utils/yaml');
      const findSpy = jest
        .spyOn(yamlUtils, 'findExistingFile')
        .mockReturnValue(undefined);
      process.env.LIOAPPLY_SKIP_TYPST_DOWNLOAD = '1';

      const service = new TypstCompilerService(homeService);
      jest.spyOn(service as any, 'hasBinaryInPath').mockReturnValue(false);

      try {
        await expect(service.ensureTypstBinary()).rejects.toThrow(
          /LIOAPPLY_SKIP_TYPST_DOWNLOAD/,
        );
      } finally {
        findSpy.mockRestore();
      }
    });

    it('throws an actionable error on unsupported platform/arch', async () => {
      const yamlUtils = require('../../utils/yaml');
      const findSpy = jest
        .spyOn(yamlUtils, 'findExistingFile')
        .mockReturnValue(undefined);
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'freebsd' });

      const service = new TypstCompilerService(homeService);
      jest.spyOn(service as any, 'hasBinaryInPath').mockReturnValue(false);

      try {
        await expect(service.ensureTypstBinary()).rejects.toThrow(
          /não possui download automático/,
        );
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform });
        findSpy.mockRestore();
      }
    });
  });
});
