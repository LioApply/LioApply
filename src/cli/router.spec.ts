import { formatHelpText, parseCliArgs, readPackageVersion } from './router';

describe('CLI Router (parseCliArgs)', () => {
  it('defaults to help when called without args and supports interactive/search defaults', () => {
    expect(parseCliArgs([])).toEqual({ command: 'help' });
    expect(parseCliArgs([], { defaultCommand: 'search' })).toEqual({
      command: 'search',
    });
    expect(parseCliArgs([], { defaultCommand: 'interactive' })).toEqual({
      command: 'interactive',
    });
    expect(parseCliArgs(['interactive'])).toEqual({ command: 'interactive' });
    expect(parseCliArgs(['shell'])).toEqual({ command: 'interactive' });
  });

  it('parses global help and version flags and subcommands', () => {
    expect(parseCliArgs(['-h'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['--help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['apply', '--help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['-v'])).toEqual({ command: 'version' });
    expect(parseCliArgs(['--version'])).toEqual({ command: 'version' });
    expect(parseCliArgs(['version'])).toEqual({ command: 'version' });
  });

  it('parses start, daemon, stop, logs, search, listen, and mcp subcommands and legacy flags', () => {
    expect(parseCliArgs(['start'])).toEqual({
      command: 'start',
      foreground: false,
      build: false,
    });
    expect(parseCliArgs(['daemon'])).toEqual({
      command: 'start',
      foreground: false,
      build: false,
    });
    expect(parseCliArgs(['start', '--foreground'])).toEqual({
      command: 'start',
      foreground: true,
      build: false,
    });
    expect(parseCliArgs(['start', '--local'])).toEqual({
      command: 'start',
      foreground: true,
      build: false,
    });
    expect(parseCliArgs(['start', '--build'])).toEqual({
      command: 'start',
      foreground: false,
      build: true,
    });
    expect(parseCliArgs(['stop'])).toEqual({ command: 'stop', all: false });
    expect(parseCliArgs(['stop', '--all'])).toEqual({
      command: 'stop',
      all: true,
    });
    expect(parseCliArgs(['logs'])).toEqual({
      command: 'logs',
      follow: true,
      tail: 100,
    });
    expect(parseCliArgs(['logs', '--no-follow', '--tail', '50'])).toEqual({
      command: 'logs',
      follow: false,
      tail: 50,
    });
    expect(parseCliArgs(['logs', '--tail=25'])).toEqual({
      command: 'logs',
      follow: true,
      tail: 25,
    });
    expect(parseCliArgs(['search'])).toEqual({ command: 'search' });
    expect(parseCliArgs(['listen'])).toEqual({ command: 'listen' });
    expect(parseCliArgs(['--listen'])).toEqual({ command: 'listen' });
    expect(parseCliArgs(['mcp'])).toEqual({ command: 'mcp' });
    expect(parseCliArgs(['--mcp'])).toEqual({ command: 'mcp' });
  });

  it('parses cv subcommand and legacy --cv / --cv= flags', () => {
    expect(parseCliArgs(['cv', '42'])).toEqual({ command: 'cv', target: '42' });
    expect(parseCliArgs(['cv', 'Vaga', 'React', 'Pleno'])).toEqual({
      command: 'cv',
      target: 'Vaga React Pleno',
    });
    expect(parseCliArgs(['--cv', '#15'])).toEqual({
      command: 'cv',
      target: '#15',
    });
    expect(parseCliArgs(['--cv=https://jobs.lever.co/acme/1'])).toEqual({
      command: 'cv',
      target: 'https://jobs.lever.co/acme/1',
    });
  });

  it('parses apply subcommand and legacy --apply / --apply= flags with optional --confirm', () => {
    expect(parseCliArgs(['apply', '42'])).toEqual({
      command: 'apply',
      target: '42',
      confirm: false,
    });
    expect(parseCliArgs(['apply', '42', '--confirm'])).toEqual({
      command: 'apply',
      target: '42',
      confirm: true,
    });
    expect(
      parseCliArgs(['--apply', 'https://jobs.ashbyhq.com/acme/1', '--confirm']),
    ).toEqual({
      command: 'apply',
      target: 'https://jobs.ashbyhq.com/acme/1',
      confirm: true,
    });
    expect(parseCliArgs(['--apply=42', '--confirm'])).toEqual({
      command: 'apply',
      target: '42',
      confirm: true,
    });
  });

  it('returns unknown for unrecognized subcommands', () => {
    expect(parseCliArgs(['foobar'])).toEqual({
      command: 'unknown',
      unknownArg: 'foobar',
    });
  });

  it('reads package version and renders help text with all subcommands', () => {
    const version = readPackageVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    const help = formatHelpText(version);
    expect(help).toContain(`LioApply v${version}`);
    for (const cmd of [
      'start',
      'stop',
      'logs',
      'search',
      'cv',
      'apply',
      'listen',
      'mcp',
    ]) {
      expect(help).toContain(cmd);
    }
  });
});
