import { CliBannerOptions, ColorDepth } from '../interfaces/cli/cli.interface';
import { detectColorDepth, paint } from './ui/text';

/** Single-color fallback (NO_COLOR): half-blocks cannot tell mane from face without color. */
const MASCOT_BRAILLE = [
  '⠀⠀⠀⠀⠀⠀⢀⢔⢖⢦⢤⢖⢝⢝⢖⢤⢔⢖⢦⡀⠀⠀⠀⠀⠀⠀',
  '⠀⠀⠀⠀⣀⠄⣘⣑⡑⢕⢕⢕⢕⢕⢕⢕⢕⢕⣑⣃⢠⣀⠀⠀⠀⠀',
  '⠀⠀⠀⣞⢕⠕⣿⣿⣿⣤⣶⣶⣶⣶⣶⣶⣥⣿⣿⣿⢂⢕⢵⠀⠀⠀',
  '⠀⣠⢤⢗⢕⢕⠌⣹⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣏⢕⢕⢕⢝⢤⢄⠀',
  '⣞⢕⢕⢕⢕⢕⠅⣿⣿⡿⢿⣿⣿⣿⣿⡿⢿⣿⣿⢐⢕⢕⢕⢕⢕⢵',
  '⠈⢳⢕⢕⢕⢕⠅⣿⡿⠀⢠⣿⣿⣿⣿⡄⠀⢿⣿⢐⢕⢕⢕⢕⡕⠁',
  '⣰⢕⢕⢕⢕⢕⠅⣿⣷⣤⣾⡿⠿⠿⢿⣷⣤⣾⣿⢐⢕⢕⢕⢕⢝⢆',
  '⠳⣕⣕⢕⢕⢕⢕⠸⣿⣿⣿⣆⠀⠀⣰⣿⣿⣿⢇⢕⢕⢕⢕⢕⣕⠝',
  '⠀⠀⣜⢕⢕⢕⢕⢕⢝⢿⣟⠻⠇⠸⠟⣻⡿⢋⢔⢕⢕⢕⢕⢧⠀⠀',
  '⠀⢰⢕⢕⢕⢕⢕⢕⢕⢕⢍⢛⠿⠿⢛⢍⢔⢕⢕⢕⢕⢕⢕⢝⡆⠀',
  '⠀⠀⠑⠓⠋⠉⣗⢕⢕⢕⢕⢕⢕⢕⢕⢕⢕⢕⢕⢵⠉⠑⠓⠋⠀⠀',
  '⠀⠀⠀⠀⠀⠀⢗⣕⣕⠕⠱⣕⢕⢕⢕⠏⠳⣕⣕⡽⠀⠀⠀⠀⠀⠀',
  '⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠱⢕⡵⠏⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
] as const;

/**
 * Left half of the 28x28 mascot (mirrored at render time).
 * B = royal blue mane, W = white face, N = navy eyes/nose/mouth, . = transparent.
 */
const MASCOT_PIXELS_LEFT = [
  '............BB',
  '.......BBB.BBB',
  '......BBBBBBBB',
  '......BBBBBBBB',
  '...BBBBWWBBBBB',
  '...BBBWWWWBWWW',
  '...BBBWWWWWWWW',
  '....BBBWWWWWWW',
  '.BBBBBBBWWWWWW',
  'BBBBBBBBWWWWWW',
  'BBBBBBBBWWNNWW',
  '.BBBBBBBWWNNWW',
  '..BBBBBBWNNWWW',
  '.BBBBBBBWNNWWW',
  'BBBBBBBBWWWWNN',
  'BBBBBBBBWWWWNN',
  'BBBBBBBBBWWWWN',
  '.BBBBBBBBWWWWN',
  '...BBBBBBBWNWN',
  '...BBBBBBBBWNW',
  '..BBBBBBBBBBWW',
  '..BBBBBBBBBBBW',
  '..BBBBBBBBBBBB',
  '......BBBBBBBB',
  '......BBBBBBBB',
  '......BBBB.BBB',
  '.......BB..BBB',
  '............BB',
] as const;

const MASCOT_WIDTH = 28;
const INFO_WIDTH = 41;
const GAP = '   ';
const RESET = '\x1b[0m';

const PALETTE: Record<'truecolor' | '256', Record<string, string>> = {
  truecolor: { B: '2;36;80;230', W: '2;255;255;255', N: '2;10;31;92' },
  '256': { B: '5;27', W: '5;231', N: '5;17' },
};

/** Packs two pixel rows into each text row using `▀▄█`. */
function renderHalfBlocks(depth: 'truecolor' | '256'): string[] {
  const colors = PALETTE[depth];
  const pixels = MASCOT_PIXELS_LEFT.map(
    (row) => row + [...row].reverse().join(''),
  );
  const lines: string[] = [];
  for (let y = 0; y < pixels.length; y += 2) {
    let out = '';
    let active = '';
    for (let x = 0; x < MASCOT_WIDTH; x += 1) {
      const top = pixels[y][x];
      const bottom = pixels[y + 1][x];
      let glyph = ' ';
      let style = '';
      if (top !== '.' || bottom !== '.') {
        if (top === '.') {
          glyph = '▄';
          style = `\x1b[38;${colors[bottom]}m`;
        } else {
          glyph = top === bottom ? '█' : '▀';
          style = `\x1b[38;${colors[top]}m`;
          if (bottom !== '.' && bottom !== top) {
            style += `\x1b[48;${colors[bottom]}m`;
          }
        }
      }
      if (style !== active) {
        out += (active ? RESET : '') + style;
        active = style;
      }
      out += glyph;
    }
    lines.push(out + (active ? RESET : ''));
  }
  return lines;
}

function resolveDepth(options?: CliBannerOptions): ColorDepth {
  if (options?.color === false) return 'none';
  const depth = options?.depth ?? detectColorDepth();
  return options?.color && depth === 'none' ? '256' : depth;
}

/** Renders the LioApply lion: half-block pixels in color, Braille when color is off. */
export function renderMascotArt(options?: CliBannerOptions): string[] {
  const depth = resolveDepth(options);
  return depth === 'none' ? [...MASCOT_BRAILLE] : renderHalfBlocks(depth);
}

/** Renders mascot and product info side by side, stacked, or text-only depending on width. */
export function renderCliBanner(
  version: string,
  options?: CliBannerOptions,
): string {
  const color = resolveDepth(options) !== 'none';
  const columns = options?.columns ?? process.stdout.columns ?? 80;
  const info = [
    paint('bold', `LioApply v${version}`, color),
    paint('cyan', 'Seu próximo emprego começa numa conversa.', color),
    paint('dim', '─'.repeat(Math.min(INFO_WIDTH, columns)), color),
    options?.subtitle ?? 'CLI Interativa & Onboarding',
    paint('dim', 'WHATSAPP · TYPESCRIPT · AGPL-3.0', color),
  ];

  if (columns <= MASCOT_WIDTH || process.env.TERM === 'dumb') {
    return `\n${info.join('\n')}\n`;
  }
  const mascot = renderMascotArt(options);
  if (columns <= MASCOT_WIDTH + GAP.length + INFO_WIDTH) {
    return `\n${[...mascot, '', ...info].join('\n')}\n`;
  }

  const topPad = Math.floor((mascot.length - info.length) / 2);
  const merged = mascot.map((artLine, idx) => {
    const line = info[idx - topPad];
    return line ? `${artLine}${GAP}${line}` : artLine;
  });
  return `\n${merged.join('\n')}\n`;
}
