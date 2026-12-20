import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  extractInlineFilePaths,
  extractTextFromBuffer,
  extractTextFromFile,
  isSupportedImportFile,
  MAX_EXTRACTED_CHARS,
  MAX_IMPORT_FILE_BYTES,
  normalizeUserFilePath,
} from './file-import';

describe('file-import utils', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioapply-import-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalizes quoted, escaped and home-relative terminal paths', () => {
    expect(normalizeUserFilePath('"/tmp/meu curriculo.pdf"', tmpDir)).toBe(
      path.resolve(tmpDir, '/tmp/meu curriculo.pdf'),
    );
    expect(normalizeUserFilePath("'./cv.yaml'", tmpDir)).toBe(
      path.join(tmpDir, 'cv.yaml'),
    );
    expect(normalizeUserFilePath('~/curriculo.pdf', tmpDir)).toBe(
      path.join(os.homedir(), 'curriculo.pdf'),
    );
    if (process.platform !== 'win32') {
      expect(normalizeUserFilePath('/tmp/meu\\ arquivo.txt', tmpDir)).toBe(
        '/tmp/meu arquivo.txt',
      );
    }
  });

  it('validates supported extensions and size limits', async () => {
    expect(isSupportedImportFile('resume.pdf')).toBe(true);
    expect(isSupportedImportFile('resume.DOCX')).toBe(true);
    expect(isSupportedImportFile('cv.yaml')).toBe(true);
    expect(isSupportedImportFile('malware.exe')).toBe(false);

    await expect(
      extractTextFromBuffer(Buffer.from('abc'), 'file.exe'),
    ).rejects.toThrow(/Formato não suportado/);

    await expect(
      extractTextFromBuffer(
        Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1),
        'huge.txt',
      ),
    ).rejects.toThrow(/excede o limite/);
  });

  it('extracts text from txt/yaml/json buffers and truncates oversized text', async () => {
    const res = await extractTextFromBuffer(
      Buffer.from('name: Ana Silva\r\nrole: Backend'),
      'cv.yaml',
    );
    expect(res).toMatchObject({
      fileName: 'cv.yaml',
      ext: '.yaml',
      text: 'name: Ana Silva\nrole: Backend',
      truncated: false,
    });

    const big = await extractTextFromBuffer(
      Buffer.from('a'.repeat(MAX_EXTRACTED_CHARS + 500)),
      'big.txt',
    );
    expect(big.truncated).toBe(true);
    expect(big.text).toHaveLength(MAX_EXTRACTED_CHARS);
  });

  it('extracts text from a local file and detects inline @file or dropped paths', async () => {
    const cvPath = path.join(tmpDir, 'meu cv.txt');
    fs.writeFileSync(cvPath, 'Maria Souza - Node.js Senior', 'utf8');

    const extracted = await extractTextFromFile(`"${cvPath}"`, tmpDir);
    expect(extracted.text).toBe('Maria Souza - Node.js Senior');
    expect(extracted.sourcePath).toBe(cvPath);

    expect(extractInlineFilePaths(`Analisa @"${cvPath}"`, tmpDir)).toEqual([
      cvPath,
    ]);
    expect(extractInlineFilePaths(`"${cvPath}"`, tmpDir)).toEqual([cvPath]);
    expect(extractInlineFilePaths('Olá Lio, tudo bem?', tmpDir)).toEqual([]);
  });
});
