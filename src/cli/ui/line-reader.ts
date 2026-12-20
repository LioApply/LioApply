import * as readline from 'node:readline';
import { ShellLineReader } from '../../interfaces/cli/cli.interface';

export interface LineReaderOptions {
  input?: NodeJS.ReadableStream & { isTTY?: boolean };
  output?: NodeJS.WritableStream & { isTTY?: boolean };
  completer?: readline.Completer;
}

/**
 * TTY: one `readline` per question (so clack prompts and `$EDITOR` can own stdin in between),
 * with in-memory history and Tab completion.
 * Pipe: a single shared `readline`, so buffered lines are never dropped between questions.
 */
export function createLineReader(
  options: LineReaderOptions = {},
): ShellLineReader {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const interactive = Boolean(input.isTTY && output.isTTY);

  if (!interactive) {
    let shared: readline.Interface | undefined;
    let lines: AsyncIterator<string> | undefined;
    return {
      interactive,
      async question(prompt) {
        if (!lines) {
          shared = readline.createInterface({ input, terminal: false });
          lines = shared[Symbol.asyncIterator]();
        }
        output.write(prompt);
        const next = await lines.next();
        output.write('\n');
        return next.done ? null : next.value.trim();
      },
      close: () => shared?.close(),
    };
  }

  let history: string[] = [];
  return {
    interactive,
    question(prompt, { history: useHistory = false } = {}) {
      return new Promise((resolve) => {
        const rl = readline.createInterface({
          input,
          output,
          terminal: true,
          ...(useHistory
            ? {
                history: [...history],
                removeHistoryDuplicates: true,
                completer: options.completer,
              }
            : { historySize: 0 }),
        });
        let settled = false;
        const settle = (value: string | null) => {
          if (settled) return;
          settled = true;
          rl.close();
          resolve(value);
        };
        if (useHistory) {
          rl.on('history', (next: string[]) => {
            history = [...next];
          });
        }
        rl.on('SIGINT', () => {
          const hadText = rl.line.length > 0;
          output.write('\n');
          // Ctrl+C discards a half-typed line first; on an empty prompt it exits.
          settle(hadText ? '' : null);
        });
        rl.on('close', () => {
          if (!settled) output.write('\n');
          settle(null);
        });
        rl.question(prompt, (answer) => settle(answer.trim()));
      });
    },
    close: () => undefined,
  };
}
