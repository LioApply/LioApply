import { styleText, stripVTControlCharacters } from 'node:util';
import { ColorDepth } from '../../interfaces/cli/cli.interface';

type TextStyle = Parameters<typeof styleText>[0];

/** Determines whether ANSI colors should be emitted for the target stream. */
export function shouldUseColor(
  stream: { isTTY?: boolean } = process.stdout,
): boolean {
  if (process.env.NO_COLOR !== undefined || process.env.TERM === 'dumb')
    return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(stream.isTTY);
}

/** Picks truecolor only when the terminal advertises it; 256 colors otherwise. */
export function detectColorDepth(
  stream: { isTTY?: boolean } = process.stdout,
): ColorDepth {
  if (!shouldUseColor(stream)) return 'none';
  return /^(truecolor|24bit)$/i.test(process.env.COLORTERM || '')
    ? 'truecolor'
    : '256';
}

/** Applies a Node `styleText` style, honoring NO_COLOR and non-TTY output. */
export function paint(
  style: TextStyle,
  text: string,
  color = shouldUseColor(),
): string {
  return color ? styleText(style, text, { validateStream: false }) : text;
}

/** Strips escape sequences and control characters from untrusted text (LLM replies, job pages, APIs). */
export function sanitizeTerminalText(text: string): string {
  return (
    stripVTControlCharacters(text)
      .replace(/\r\n?/g, '\n')
      // \p{Cc} = control characters; tab and newline are the only ones kept.
      .replace(/(?![\t\n])\p{Cc}/gu, '')
  );
}
