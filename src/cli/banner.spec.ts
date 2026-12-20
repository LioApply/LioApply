import { stripVTControlCharacters } from 'node:util';
import { renderCliBanner, renderMascotArt } from './banner';

describe('CLI Banner & Mascot Art', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.NO_COLOR;
    delete process.env.FORCE_COLOR;
    delete process.env.COLORTERM;
    process.env.TERM = 'xterm-256color';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('renders the lion as 28x14 half-blocks with blue, white and navy in truecolor', () => {
    const lines = renderMascotArt({ depth: 'truecolor' });
    const art = lines.join('\n');
    expect(lines).toHaveLength(14);
    for (const rgb of ['36;80;230', '255;255;255', '10;31;92']) {
      expect(art).toContain(`2;${rgb}m`);
    }
    for (const line of lines) {
      const plain = stripVTControlCharacters(line);
      expect(plain).toHaveLength(28);
      expect(plain).toMatch(/^[ ▀▄█]+$/);
      expect([...plain].reverse().join('')).toBe(plain);
    }
  });

  it('uses the 256-color palette when truecolor is not advertised', () => {
    const art = renderMascotArt({ color: true }).join('\n');
    expect(art).toContain('\x1b[38;5;27m');
    expect(art).not.toContain('38;2;');

    process.env.COLORTERM = 'truecolor';
    process.env.FORCE_COLOR = '1';
    expect(renderMascotArt().join('\n')).toContain('38;2;36;80;230');
  });

  it('falls back to plain Braille under NO_COLOR', () => {
    process.env.NO_COLOR = '1';
    const art = renderMascotArt().join('\n');
    expect(art).not.toContain('\x1b[');
    expect(art).toMatch(/[\u2801-\u28ff]/);
    expect(renderCliBanner('1.2.3')).not.toContain('\x1b[');
  });

  it.each([
    [120, 14, true],
    [60, 20, true],
    [24, 5, false],
  ])(
    'fits a %i-column terminal without overflowing',
    (columns, height, hasArt) => {
      const banner = stripVTControlCharacters(
        renderCliBanner('1.2.3', { depth: 'truecolor', columns }),
      );
      const lines = banner.trim().split('\n');
      expect(lines).toHaveLength(height);
      expect(/[▀▄█]/.test(banner)).toBe(hasArt);
      expect(banner).toContain('LioApply v1.2.3');
      expect(banner).toContain('Seu próximo emprego começa numa conversa.');
      if (columns > 41) {
        expect(
          Math.max(...banner.split('\n').map((l) => l.length)),
        ).toBeLessThanOrEqual(columns);
      }
    },
  );
});
