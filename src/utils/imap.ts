import * as cheerio from 'cheerio';
import * as tls from 'tls';
import { EmailImapConfig, ParsedInboxEmail } from '../interfaces/applications/application.interface';
import { collapseSpaces } from './text';

const IMAP_HOSTS: Record<string, string> = {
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function resolveImapConfigFromEnv(env: Record<string, string | undefined> = process.env): EmailImapConfig | null {
  const email = (env.EMAIL_ADDRESS || '').trim();
  const rawPass = (env.EMAIL_APP_PASSWORD || '').trim();
  if (!email || !rawPass) return null;

  // Strip spaces from 16-char App Passwords ("xxxx xxxx xxxx xxxx")
  const password = /^[a-zA-Z0-9]{4}(?:\s+[a-zA-Z0-9]{4}){3}$/.test(rawPass) ? rawPass.replace(/\s+/g, '') : rawPass;
  const domain = email.split('@')[1]?.toLowerCase() || '';
  const host = (env.EMAIL_IMAP_HOST || '').trim() || IMAP_HOSTS[domain] || (domain ? `imap.${domain}` : '');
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

export const formatImapSinceDate = (d: Date): string =>
  `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;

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

export function decodeMimeHeader(raw: string): string {
  return (raw || '')
    .replace(/\r?\n[ \t]+/g, ' ')
    .replace(/=\?[^?]+\?([bBqQ])\?([^?]*)\?=/g, (_, enc: string, text: string) => {
      try {
        return enc.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64').toString('utf-8')
          : decodeQuotedPrintable(text.replace(/_/g, ' '));
      } catch {
        return text;
      }
    })
    .trim();
}

export function extractPlainTextFromMimeBody(rawBody: string): string {
  if (!rawBody) return '';
  let content = rawBody;

  const boundary = rawBody.match(/--([^\r\n]+)\r?\n/)?.[1];
  if (boundary && rawBody.includes('Content-Type:')) {
    const parts = rawBody.split(`--${boundary}`);
    content =
      parts.find((p) => /Content-Type:\s*text\/plain/i.test(p)) ||
      parts.find((p) => /Content-Type:\s*text\/html/i.test(p)) ||
      content;
  }

  const isB64 = /Content-Transfer-Encoding:\s*base64/i.test(content);
  const isQp = /Content-Transfer-Encoding:\s*quoted-printable/i.test(content);
  const splitIdx = /^Content-/im.test(content) ? content.search(/\r?\n\r?\n/) : -1;
  if (splitIdx !== -1) content = content.slice(splitIdx).trim();

  if (isB64) {
    try {
      content = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf-8');
    } catch {}
  } else if (isQp || /=3D|=[0-9A-F]{2}/i.test(content)) {
    content = decodeQuotedPrintable(content);
  }

  if (/<(?:html|body|div|p|br|table)\b/i.test(content)) content = cheerio.load(content).text();
  return collapseSpaces(content).slice(0, 1500);
}

const sliceLiteral = (src: string, len: number): string =>
  Buffer.from(src, 'utf-8').subarray(0, len).toString('utf-8');

export function parseImapFetchResponse(rawDump: string): ParsedInboxEmail[] {
  return rawDump
    .split(/(?=^\* \d+ FETCH \()/m)
    .filter((b) => /^\* \d+ FETCH \(/.test(b))
    .flatMap((block) => {
      const uid = Number(block.match(/\bUID\s+(\d+)/i)?.[1]);
      if (!uid) return [];

      const hdrMatch = block.match(/BODY\[HEADER\.FIELDS[^\]]*\]\s*\{(\d+)\}\r?\n([\s\S]*)/i);
      const hdrText = hdrMatch ? sliceLiteral(hdrMatch[2], Number(hdrMatch[1])) : '';
      const rest = hdrMatch ? hdrMatch[2] : block;
      const txtMatch = rest.match(/BODY\[TEXT\](?:<\d+>)?\s*\{(\d+)\}\r?\n([\s\S]*)/i);
      const bodyRaw = txtMatch ? sliceLiteral(txtMatch[2], Number(txtMatch[1])) : '';

      const hdr = (name: string) =>
        decodeMimeHeader(hdrText.match(new RegExp(`^${name}:\\s*(.+(?:\\r?\\n[ \\t]+.+)*)`, 'im'))?.[1] || '');
      const from = hdr('From');
      const subject = hdr('Subject');
      if (!from && !subject) return [];

      return [
        {
          uid,
          messageId: hdr('Message-ID') || `imap-uid-${uid}-${subject.slice(0, 40)}`,
          from,
          subject,
          date: hdr('Date') || undefined,
          bodyExcerpt: extractPlainTextFromMimeBody(bodyRaw),
        },
      ];
    });
}

const quoteImap = (v: string): string => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export async function fetchRecentEmailsViaImap(
  config: EmailImapConfig,
  maxEmails = 35,
  afterUid = 0,
): Promise<ParsedInboxEmail[]> {
  const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
    const s = tls.connect({ host: config.host, port: config.port, servername: config.host, timeout: 15000 }, () => resolve(s));
    s.once('error', reject);
    s.once('timeout', () => {
      s.destroy();
      reject(new Error(`Timeout ao conectar em ${config.host}:${config.port}`));
    });
  });

  let buf = '';
  let notify: ((b: string) => void) | null = null;
  socket.setEncoding('utf-8');
  socket.on('data', (c: string) => {
    buf += c;
    notify?.(buf);
  });

  const wait = (pred: (b: string) => boolean, ms = 20000) =>
    new Promise<string>((resolve, reject) => {
      if (pred(buf)) return resolve(buf);
      const t = setTimeout(() => ((notify = null), reject(new Error('Timeout aguardando resposta IMAP.'))), ms);
      notify = (b) => pred(b) && (clearTimeout(t), (notify = null), resolve(b));
    });

  const cmd = async (tag: string, line: string) => {
    buf = '';
    socket.write(`${tag} ${line}\r\n`);
    const re = new RegExp(`^${tag} (OK|NO|BAD) (.*)$`, 'm');
    const out = await wait((b) => re.test(b));
    const m = out.match(re);
    if (m?.[1] !== 'OK') throw new Error(`Comando IMAP ${tag} recusado: ${m?.[2] || 'erro'}`);
    return out;
  };

  try {
    await wait((b) => /^\* OK/m.test(b));
    await cmd('A1', `LOGIN ${quoteImap(config.email)} ${quoteImap(config.password)}`);
    await cmd('A2', 'EXAMINE "INBOX"'); // read-only: never marks unread messages as Seen

    const since = formatImapSinceDate(new Date(Date.now() - config.lookbackDays * 86400_000));
    const searchCmd = afterUid > 0 ? `UID SEARCH UID ${afterUid + 1}:*` : `UID SEARCH SINCE ${since}`;
    const searchOut = await cmd('A3', searchCmd);
    const uids = (searchOut.match(/^\* SEARCH(?:\s+([\d\s]+))?$/m)?.[1] || '')
      .trim()
      .split(/\s+/)
      .filter((x) => /^\d+$/.test(x) && Number(x) > afterUid)
      .slice(-maxEmails);

    if (!uids.length) {
      await cmd('A4', 'LOGOUT').catch(() => undefined);
      return [];
    }

    const fetchOut = await cmd(
      'A4',
      `UID FETCH ${uids.join(',')} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.4096>)`,
    );
    await cmd('A5', 'LOGOUT').catch(() => undefined);
    return parseImapFetchResponse(fetchOut);
  } finally {
    socket.destroy();
  }
}
