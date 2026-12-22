import {
  completeShellCommand,
  formatCommandList,
  parseShellInput,
  SHELL_COMMANDS,
} from './commands';

describe('shell commands', () => {
  it('resolves names, aliases and arguments', () => {
    expect(parseShellInput('/CV  https://x.com/1  extra')).toEqual({
      name: '/cv',
      token: '/CV',
      arg: 'https://x.com/1 extra',
    });
    expect(parseShellInput('quit').name).toBe('/exit');
    expect(parseShellInput('/nope').name).toBeNull();
    expect(parseShellInput('busque vagas').name).toBeNull();
  });

  it('completes only the command word', () => {
    expect(completeShellCommand('/')[0]).toHaveLength(SHELL_COMMANDS.length);
    expect(completeShellCommand('/co')).toEqual([['/config'], '/co']);
    expect(parseShellInput('/config').name).toBe('/config');
    expect(parseShellInput('/provider').name).toBe('/config');
    expect(parseShellInput('/classifier').name).toBe('/config');
    expect(completeShellCommand('/cv 4')[0]).toEqual([]);
    expect(completeShellCommand('ola')[0]).toEqual([]);
  });

  it('lists every registered command in /help', () => {
    const help = formatCommandList();
    for (const { name } of SHELL_COMMANDS) expect(help).toContain(name);
  });
});
