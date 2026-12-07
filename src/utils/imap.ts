import * as cheerio from 'cheerio';
import * as tls from 'tls';
import { EmailImapConfig, ParsedInboxEmail } from '../interfaces/applications/application.interface';
import { collapseSpaces } from './text';

const IMAP_DOMAIN_PRESETS: Record<string, string> = {
  'gmail.com': 'imap.gmail.com',
  'googlemail.com': 'imap.gmail.com',
  'outlook.com': 'outlook.office365.com',
  'outlook.com.br': 'outlook.office365.com',
  'hotmail.com': 'outlook.office365.com',
  'hotmail.com.br': 'outlook.office365.com',
  'live.com': 'outlook.office365.com',
  'msn.com': 'outlook.office365.com',
  'icloud.com': 'imap.mail.me.com',
  'me.com': 'imap.mail.me.com',
  'mac.com': 'imap.mail.me.com',
  'yahoo.com': 'imap.mail.yahoo.com',
  'yahoo.com.br': 'imap.mail.yahoo.com',
  'ymail.com': 'imap.mail.yahoo.com',
  'zoho.com': 'imap.zoho.com',
  'uol.com.br': 'imap.uol.com.br',
};

const IMAP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function resolveImapConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): EmailImapConfig | null {
  const email = (env.EMAIL_ADDRESS || '').trim();
  const rawPassword = (env.EMAIL_APP_PASSWORD || '').trim();
  if (!email || !rawPassword) return null;

  // Strip spaces from 16-char Google/Microsoft App Passwords ("xxxx xxxx xxxx xxxx")
  const password = /^[a-zA-Z0-9]{4}(?:\s+[a-zA-Z0-9]{4}){3}$/.test(rawPassword)
    ? rawPassword.replace(/\s+/g, '')
    : rawPassword;

  const domain = email.split('@')[1]?.toLowerCase() || '';
  const explicitHost = (env.EMAIL_IMAP_HOST || '').trim();
  const host = explicitHost || IMAP_DOMAIN_PRESETS[domain] || (domain ? `imap.${domain}` : '');
  if (!host) return null;

  const port = Number(env.EMAIL_IMAP_PORT || 993);
  const lookbackDays = Math.max(1, Number(env.EMAIL_LOOKBACK_DAYS || 7));

  return {
    email,
    password,
    host,
    port: Number.isFinite(port) && port > 0 ? port : 993,
    lookbackDays: Number.isFinite(lookbackDays) ? lookbackDays : 7,
  };
}

export function formatImapSinceDate(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = IMAP_MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

export function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(unfolded[i], 'utf-8'));
    }
  }
  return Buffer.from(bytes).toString('utf-8');
}

export function decodeMimeHeader(rawHeader: string): string {
  if (!rawHeader) return '';
  const unfolded = rawHeader.replace(/\r?\n[ \t]+/g, ' ').trim();
  return unfolded
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, _charset, enc: string, text: string) => {
      try {
        if (enc.toUpperCase() === 'B') {
          return Buffer.from(text, 'base64').toString('utf-8');
        }
        return decodeQuotedPrintable(text.replace(/_/g, ' '));
      } catch {
        return text;
      }
    })
    .trim();
}

export function extractPlainTextFromMimeBody(rawBody: string): string {
  if (!rawBody) return '';
  let content = rawBody;

  // If multipart, prefer text/plain part, otherwise first text/html part
  const boundaryMatch = rawBody.match(/--([^\r\n]+)\r?\n/);
  if (boundaryMatch?.[1] && rawBody.includes('Content-Type:')) {
    const parts = rawBody.split(`--${boundaryMatch[1]}`);
    const plainPart = parts.find((p) => /Content-Type:\s*text\/plain/i.test(p));
    const htmlPart = parts.find((p) => /Content-Type:\s*text\/html/i.test(p));
    content = plainPart || htmlPart || content;
  }

  const isBase64 = /Content-Transfer-Encoding:\s*base64/i.test(content);
  const isQp = /Content-Transfer-Encoding:\s*quoted-printable/i.test(content);

  // Strip MIME part headers if present
  if (/^Content-/im.test(content)) {
    const splitIdx = content.search(/\r?\n\r?\n/);
    if (splitIdx !== -1) {
      content = content.slice(splitIdx).trim();
    }
  }

  if (isBase64) {
    try {
      content = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf-8');
    } catch {
      // keep raw on decode error
    }
  } else if (isQp || /=3D|=[0-9A-F]{2}/i.test(content)) {
    content = decodeQuotedPrintable(content);
  }

  if (/<html|<body|<div|<p|<br|<table/i.test(content)) {
    content = cheerio.load(content).text();
  }

  return collapseSpaces(content).slice(0, 1500);
}

export function parseImapFetchResponse(rawDump: string): ParsedInboxEmail[] {
  const results: ParsedInboxEmail[] = [];
  const blocks = rawDump.split(/(?=^\* \d+ FETCH \()/m).filter((b) => /^\* \d+ FETCH \(/.test(b));

  for (const block of blocks) {
    const uidMatch = block.match(/\bUID\s+(\d+)/i);
    if (!uidMatch) continue;
    const uid = Number(uidMatch[1]);

    const headerSectionMatch = block.match(
      /BODY\[HEADER\.FIELDS[^\]]*\]\s*\{(\d+)\}\r?\n([\s\S]*)/i,
    );
    let headerText = '';
    let remainder = block;
    if (headerSectionMatch) {
      const len = Number(headerSectionMatch[1]);
      headerText = Buffer.from(headerSectionMatch[2], 'utf-8').subarray(0, len).toString('utf-8');
      remainder = headerSectionMatch[2];
    }

    const getHeader = (name: string): string => {
      const re = new RegExp(`^${name}:\\s*(.+(?:\\r?\\n[ \\t]+.+)*)`, 'im');
      const m = headerText.match(re);
      return m?.[1] ? decodeMimeHeader(m[1]) : '';
    };

    const textSectionMatch = remainder.match(/BODY\[TEXT\](?:<\d+>)?\s*\{(\d+)\}\r?\n([\s\S]*)/i);
    let bodyRaw = '';
    if (textSectionMatch) {
      const len = Number(textSectionMatch[1]);
      bodyRaw = Buffer.from(textSectionMatch[2], 'utf-8').subarray(0, len).toString('utf-8');
    }

    const from = getHeader('From');
    const subject = getHeader('Subject');
    const date = getHeader('Date');
    const messageId = getHeader('Message-ID') || `imap-uid-${uid}-${subject.slice(0, 40)}`;
    if (!from && !subject) continue;

    results.push({
      uid,
      messageId,
      from,
      subject,
      date: date || undefined,
      bodyExcerpt: extractPlainTextFromMimeBody(bodyRaw),
    });
  }

  return results;
}

function escapeImapString(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export async function fetchRecentEmailsViaImap(
  config: EmailImapConfig,
  maxEmails = 35,
): Promise<ParsedInboxEmail[]> {
  const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
    const s = tls.connect(
      { host: config.host, port: config.port, servername: config.host, timeout: 15000 },
      () => resolve(s),
    );
    s.once('error', reject);
    s.once('timeout', () => {
      s.destroy();
      reject(new Error(`Timeout ao conectar em ${config.host}:${config.port}`));
    });
  });

  let buffer = '';
  let waiter: ((chunk: string) => void) | null = null;

  socket.setEncoding('utf-8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (waiter) waiter(buffer);
  });

  const waitFor = (predicate: (buf: string) => boolean, timeoutMs = 20000): Promise<string> =>
    new Promise((resolve, reject) => {
      if (predicate(buffer)) return resolve(buffer);
      const timer = setTimeout(() => {
        waiter = null;
        reject(new Error('Timeout aguardando resposta IMAP.'));
      }, timeoutMs);
      waiter = (buf) => {
        if (predicate(buf)) {
          clearTimeout(timer);
          waiter = null;
          resolve(buf);
        }
      };
    });

  const sendCommand = async (tag: string, cmd: string): Promise<string> => {
    buffer = '';
    socket.write(`${tag} ${cmd}\r\n`);
    const tagRe = new RegExp(`^${tag} (OK|NO|BAD) (.*)$`, 'm');
    const out = await waitFor((b) => tagRe.test(b));
    const match = out.match(tagRe);
    if (!match || match[1] !== 'OK') {
      throw new Error(`Comando IMAP ${tag} recusado: ${match?.[2] || 'erro desconhecido'}`);
    }
    return out;
  };

  try {
    await waitFor((b) => /^\* OK/m.test(b));
    await sendCommand('A1', `LOGIN ${escapeImapString(config.email)} ${escapeImapString(config.password)}`);
    // EXAMINE opens INBOX in strict read-only mode (never marks unread emails as Seen)
    await sendCommand('A2', 'EXAMINE "INBOX"');

    const since = new Date(Date.now() - config.lookbackDays * 24 * 60 * 60 * 1000);
    const searchOut = await sendCommand('A3', `UID SEARCH SINCE ${formatImapSinceDate(since)}`);
    const searchLine = searchOut.match(/^\* SEARCH(?:\s+([\d\s]+))?$/m);
    const uids = (searchLine?.[1] || '')
      .trim()
      .split(/\s+/)
      .filter((x) => /^\d+$/.test(x))
      .slice(-maxEmails);

    if (uids.length === 0) {
      await sendCommand('A4', 'LOGOUT').catch(() => undefined);
      return [];
    }

    const fetchOut = await sendCommand(
      'A4',
      `UID FETCH ${uids.join(',')} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.4096>)`,
    );
    await sendCommand('A5', 'LOGOUT').catch(() => undefined);
    return parseImapFetchResponse(fetchOut);
  } finally {
    socket.destroy();
  }
}
