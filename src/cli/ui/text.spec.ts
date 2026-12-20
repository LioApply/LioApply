import { sanitizeTerminalText, shouldUseColor } from './text';

describe('CLI text helpers', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.NO_COLOR;
    delete process.env.FORCE_COLOR;
    process.env.TERM = 'xterm-256color';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('respects NO_COLOR, FORCE_COLOR, TERM=dumb and non-TTY output', () => {
    expect(shouldUseColor({ isTTY: true })).toBe(true);
    expect(shouldUseColor({ isTTY: false })).toBe(false);
    process.env.FORCE_COLOR = '1';
    expect(shouldUseColor({ isTTY: false })).toBe(true);
    process.env.NO_COLOR = '1';
    expect(shouldUseColor({ isTTY: true })).toBe(false);
    delete process.env.NO_COLOR;
    process.env.TERM = 'dumb';
    expect(shouldUseColor({ isTTY: true })).toBe(false);
  });

  it('removes escape sequences and control characters but keeps text layout', () => {
    expect(
      sanitizeTerminalText(
        '\x1b[2Jolá\x07\r\n\tação\x1b]8;;http://x\x07link\x1b]8;;\x07\x9b',
      ),
    ).toBe('olá\n\taçãolink');
  });
});
