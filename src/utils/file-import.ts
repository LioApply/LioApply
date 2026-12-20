import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  ExtractedFileContent,
  SupportedImportExtension,
} from '../interfaces/file-import/file-import.interface';

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 30_000;

export const SUPPORTED_IMPORT_EXTENSIONS: readonly SupportedImportExtension[] =
  ['.pdf', '.docx', '.txt', '.md', '.yaml', '.yml', '.json'];

export const SUPPORTED_IMPORT_EXTENSIONS_LABEL =
  SUPPORTED_IMPORT_EXTENSIONS.join(', ');

/** Checks whether a file name or path has a supported import extension. */
export function isSupportedImportFile(fileName: string): boolean {
  const ext = path.extname(fileName.trim()).toLowerCase();
  return (SUPPORTED_IMPORT_EXTENSIONS as readonly string[]).includes(ext);
}

/** Normalizes paths typed, quoted, escaped, or dragged-and-dropped into a terminal. */
export function normalizeUserFilePath(
  raw: string,
  cwd = process.cwd(),
): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  if (process.platform !== 'win32') {
    cleaned = cleaned.replace(/\\([ \t'"()])/g, '$1');
  }
  if (cleaned === '~') {
    cleaned = os.homedir();
  } else if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    cleaned = path.join(os.homedir(), cleaned.slice(2));
  }
  return path.resolve(cwd, cleaned);
}

function assertSupportedExtension(fileName: string): SupportedImportExtension {
  const ext = path.extname(fileName.trim()).toLowerCase();
  if (!(SUPPORTED_IMPORT_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new Error(
      `Formato não suportado ("${ext || 'sem extensão'}"). Formatos aceitos: ${SUPPORTED_IMPORT_EXTENSIONS_LABEL}.`,
    );
  }
  return ext as SupportedImportExtension;
}

/** Extracts UTF-8 text from an in-memory buffer for supported document formats. */
export async function extractTextFromBuffer(
  buffer: Buffer,
  fileName: string,
): Promise<ExtractedFileContent> {
  const cleanName = path.basename(fileName.trim()) || 'arquivo';
  const ext = assertSupportedExtension(cleanName);

  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `Arquivo excede o limite de ${(MAX_IMPORT_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB.`,
    );
  }

  let rawText = '';
  if (ext === '.pdf') {
    const pdfParseMod = (await import('pdf-parse')) as unknown as
      | ((buf: Buffer) => Promise<{ text?: string }>)
      | { default?: (buf: Buffer) => Promise<{ text?: string }> };
    const pdfParse =
      typeof pdfParseMod === 'function' ? pdfParseMod : pdfParseMod.default;
    if (typeof pdfParse !== 'function') {
      throw new Error('Parser de PDF (pdf-parse) indisponível.');
    }
    const parsed = await pdfParse(buffer);
    rawText = String(parsed?.text || '');
  } else if (ext === '.docx') {
    const mammoth = await import('mammoth');
    const parsed = await mammoth.extractRawText({ buffer });
    rawText = String(parsed?.value || '');
  } else {
    rawText = buffer.toString('utf8');
  }

  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  const truncated = normalized.length > MAX_EXTRACTED_CHARS;
  const text = truncated
    ? normalized.slice(0, MAX_EXTRACTED_CHARS)
    : normalized;

  return {
    fileName: cleanName,
    ext,
    text,
    bytes: buffer.length,
    truncated,
  };
}

/** Validates and extracts text from a local file path (supporting terminal quotes, escapes and `~/`). */
export async function extractTextFromFile(
  rawPath: string,
  cwd = process.cwd(),
): Promise<ExtractedFileContent> {
  const resolved = normalizeUserFilePath(rawPath, cwd);
  assertSupportedExtension(resolved);

  if (!fs.existsSync(resolved)) {
    throw new Error(`Arquivo não encontrado: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`O caminho não é um arquivo: ${resolved}`);
  }
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `Arquivo excede o limite de ${(MAX_IMPORT_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB.`,
    );
  }

  const buffer = fs.readFileSync(resolved);
  const extracted = await extractTextFromBuffer(buffer, resolved);
  return { ...extracted, sourcePath: resolved };
}

/**
 * Finds inline `@/path/to/file.ext` mentions (or a bare dragged-and-drop path)
 * that point to existing supported files on disk.
 */
export function extractInlineFilePaths(
  message: string,
  cwd = process.cwd(),
): string[] {
  const trimmed = message.trim();
  if (!trimmed) return [];

  const found: string[] = [];
  const seen = new Set<string>();
  const addIfValid = (candidate: string) => {
    try {
      const resolved = normalizeUserFilePath(candidate, cwd);
      if (
        !seen.has(resolved) &&
        isSupportedImportFile(resolved) &&
        fs.existsSync(resolved) &&
        fs.statSync(resolved).isFile()
      ) {
        seen.add(resolved);
        found.push(resolved);
      }
    } catch {
      // Ignore invalid candidates
    }
  };

  // Explicit @path references (quoted or unquoted)
  const atQuotedRe = /@"([^"]+)"|@'([^']+)'/g;
  for (const match of trimmed.matchAll(atQuotedRe)) {
    const candidate = match[1] || match[2];
    if (candidate) addIfValid(candidate);
  }
  const withoutQuoted = trimmed.replace(atQuotedRe, ' ');
  const atBareRe = /(?:^|\s)@((?:~\/|\.\.?\/|\/)?[^\s]+)/g;
  for (const match of withoutQuoted.matchAll(atBareRe)) {
    if (match[1]) addIfValid(match[1]);
  }

  // Entire message is a dropped/pasted file path
  if (!found.length) {
    addIfValid(trimmed);
  }

  return found;
}
