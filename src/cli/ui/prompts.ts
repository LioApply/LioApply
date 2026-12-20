import {
  ShellLineReader,
  ShellPrompts,
} from '../../interfaces/cli/cli.interface';

// @clack/prompts is ESM-only, so it is loaded lazily from this CommonJS build.
const loadClack = () => import('@clack/prompts');

/** Builds shell prompts: clack widgets on a TTY, plain line-based questions otherwise. */
export function createPrompts(reader: ShellLineReader): ShellPrompts {
  const write = (text: string) => process.stdout.write(text);
  const askPlain = async (message: string) =>
    (await reader.question(`${message}: `)) ?? '';

  return {
    async select(title, items) {
      if (!reader.interactive) {
        write(`${title}\n`);
        items.forEach((item, i) => write(`  ${i + 1}. ${item.label}\n`));
        const raw = await askPlain('Escolha o número (ou Enter para cancelar)');
        return items[Number.parseInt(raw, 10) - 1]?.value ?? null;
      }
      const clack = await loadClack();
      // Select by index: clack's Option type requires labels only for primitive values.
      const picked = await clack.select<number>({
        message: title,
        options: items.map((item, value) => ({
          value,
          label: item.label,
          ...(item.hint ? { hint: item.hint } : {}),
        })),
      });
      return clack.isCancel(picked) ? null : items[picked].value;
    },

    async confirm(message, defaultYes = true) {
      if (!reader.interactive) {
        const raw = await reader.question(
          `${message} ${defaultYes ? '[S/n]' : '[s/N]'} `,
        );
        // EOF is never consent.
        if (raw === null) return false;
        if (!raw) return defaultYes;
        return ['s', 'sim', 'y', 'yes'].includes(raw.toLowerCase());
      }
      const clack = await loadClack();
      const answer = await clack.confirm({
        message,
        initialValue: defaultYes,
        active: 'Sim',
        inactive: 'Não',
      });
      return clack.isCancel(answer) ? false : answer;
    },

    async text(message) {
      if (!reader.interactive) return askPlain(message);
      const clack = await loadClack();
      const answer = await clack.text({ message });
      return clack.isCancel(answer) ? '' : (answer ?? '').trim();
    },

    async password(message) {
      if (!reader.interactive) return askPlain(message);
      const clack = await loadClack();
      const answer = await clack.password({ message });
      return clack.isCancel(answer) ? '' : (answer ?? '').trim();
    },

    async withSpinner(label, task) {
      if (!reader.interactive) {
        write(`${label}\n`);
        return task(() => undefined);
      }
      const clack = await loadClack();
      const spinner = clack.spinner();
      spinner.start(label);
      try {
        return await task((message) => spinner.message(message));
      } finally {
        spinner.clear();
      }
    },
  };
}
