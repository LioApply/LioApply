import {
  ShellCommandDefinition,
  ShellCommandName,
} from '../interfaces/cli/cli.interface';

/** Single source for dispatch, `/help` and Tab completion. */
export const SHELL_COMMANDS: ShellCommandDefinition[] = [
  {
    name: '/config',
    aliases: ['/provider', '/classifier'],
    usages: [
      {
        usage: '/config',
        description:
          'Configurar provedores de IA (Agente, Classificador e Currículo)',
      },
    ],
  },
  {
    name: '/cv',
    usages: [
      {
        usage: '/cv',
        description: 'Editar seu currículo base (~/.lioapply/cv.yaml)',
      },
      {
        usage: '/cv <id|url|texto>',
        description: 'Gerar currículo ATS em PDF para uma vaga',
      },
    ],
  },
  {
    name: '/import',
    usages: [
      {
        usage: '/import <caminho>',
        description:
          'Importar arquivo (PDF/DOCX/TXT/YAML) para o agente Lio (ex.: currículo)',
      },
    ],
  },
  {
    name: '/whatsapp_instance',
    usages: [
      {
        usage: '/whatsapp_instance',
        description: 'Verificar/conectar a instância do WhatsApp (QR Code)',
      },
    ],
  },
  {
    name: '/login',
    usages: [
      {
        usage: '/login [url]',
        description: 'Abrir navegador local para Safe Login (ex.: LinkedIn)',
      },
    ],
  },
  {
    name: '/up',
    usages: [
      {
        usage: '/up',
        description: 'Subir containers Docker (PostgreSQL + Evolution API)',
      },
    ],
  },
  {
    name: '/search',
    usages: [
      {
        usage: '/search',
        description: 'Executar busca e classificação de vagas agora',
      },
    ],
  },
  {
    name: '/help',
    aliases: ['help'],
    usages: [{ usage: '/help', description: 'Mostrar esta lista de comandos' }],
  },
  {
    name: '/exit',
    aliases: ['/quit', 'exit', 'quit'],
    usages: [{ usage: '/exit', description: 'Sair' }],
  },
];

/** Splits raw input into a known command and its argument; `name` is null when it is not a command. */
export function parseShellInput(raw: string): {
  name: ShellCommandName | null;
  token: string;
  arg: string;
} {
  const [token = '', ...rest] = raw.trim().split(/\s+/);
  const key = token.toLowerCase();
  const match = SHELL_COMMANDS.find(
    (c) => c.name === key || c.aliases?.includes(key),
  );
  return { name: match?.name ?? null, token, arg: rest.join(' ') };
}

/** `readline` completer: completes slash commands only while the first word is being typed. */
export function completeShellCommand(line: string): [string[], string] {
  if (!line.startsWith('/') || /\s/.test(line)) return [[], line];
  const prefix = line.toLowerCase();
  return [
    SHELL_COMMANDS.map((c) => c.name).filter((n) => n.startsWith(prefix)),
    line,
  ];
}

export function formatCommandList(): string {
  const usages = SHELL_COMMANDS.flatMap((c) => c.usages);
  const width = Math.max(...usages.map((u) => u.usage.length)) + 2;
  return [
    '',
    'Comandos disponíveis:',
    ...usages.map((u) => `  ${u.usage.padEnd(width)}${u.description}`),
    '  (ou digite qualquer mensagem em linguagem natural para conversar com o Lio)',
    '',
  ].join('\n');
}
