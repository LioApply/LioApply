import { PassThrough } from 'node:stream';
import { createLineReader } from './line-reader';
import { createPrompts } from './prompts';

function tty(): PassThrough & { isTTY: boolean } {
  return Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
  });
}

describe('createLineReader', () => {
  it('keeps every piped line across questions and returns null on EOF', async () => {
    const input = new PassThrough();
    const reader = createLineReader({ input, output: new PassThrough() });
    input.end('/help\n  /cv 42 \n');

    expect(reader.interactive).toBe(false);
    expect(await reader.question('> ')).toBe('/help');
    expect(await reader.question('> ')).toBe('/cv 42');
    expect(await reader.question('> ')).toBeNull();
    expect(await reader.question('> ')).toBeNull();
  });

  it('recalls history with the up arrow and completes with Tab', async () => {
    const input = tty();
    const reader = createLineReader({
      input,
      output: tty(),
      completer: (line) => [line === '/he' ? ['/help'] : [], line],
    });

    const first = reader.question('> ', { history: true });
    input.write('/search\r');
    expect(await first).toBe('/search');

    const recalled = reader.question('> ', { history: true });
    input.write('\x1b[A\r');
    expect(await recalled).toBe('/search');

    const completed = reader.question('> ', { history: true });
    input.write('/he\t');
    await new Promise((r) => setTimeout(r, 20));
    input.write('\r');
    expect(await completed).toBe('/help');
  });

  it('Ctrl+C discards a typed line, then exits on an empty prompt', async () => {
    const input = tty();
    const reader = createLineReader({ input, output: tty() });

    const typed = reader.question('> ');
    input.write('abc\x03');
    expect(await typed).toBe('');

    const empty = reader.question('> ');
    input.write('\x03');
    expect(await empty).toBeNull();
  });
});

describe('createPrompts without a TTY', () => {
  let write: jest.SpyInstance;

  beforeEach(() => {
    write = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
  });

  afterEach(() => write.mockRestore());

  const promptsFor = (text: string) => {
    const input = new PassThrough();
    input.end(text);
    return createPrompts(
      createLineReader({ input, output: new PassThrough() }),
    );
  };

  it('selects by number and cancels on blank or invalid input', async () => {
    const items = [
      { label: 'A', value: 'a' },
      { label: 'B', value: 'b' },
    ];
    const prompts = promptsFor('2\n\n9\n');
    expect(await prompts.select('t', items)).toBe('b');
    expect(await prompts.select('t', items)).toBeNull();
    expect(await prompts.select('t', items)).toBeNull();
  });

  it('never treats EOF as confirmation', async () => {
    const prompts = promptsFor('\nn\n');
    expect(await prompts.confirm('ok?')).toBe(true);
    expect(await prompts.confirm('ok?')).toBe(false);
    expect(await prompts.confirm('ok?')).toBe(false);
  });
});
