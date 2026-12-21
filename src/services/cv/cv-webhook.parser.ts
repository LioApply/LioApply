import type {
  CvCommand,
  ParsedEvolutionWebhook,
  WhatsappBotCommand,
} from '../../interfaces/cv/cv-webhook.interface';

/** Parses `/cv <id>`, `cv <id>`, `gerar cv <id>`, `otimizar cv <id>` or `/cv <free text|url>`. */
export function parseCvCommand(messageText: string): CvCommand | null {
  const trimmed = messageText?.trim() || '';
  const idMatch = trimmed.match(
    /^(?:\/cv|cv|gerar\s+cv|otimizar\s+cv)\s+#?(\d+)\s*$/i,
  );
  if (idMatch?.[1]) return { type: 'jobId', jobId: Number(idMatch[1]) };
  const customMatch = trimmed.match(/^\/cv\s+([\s\S]+)$/i);
  return customMatch?.[1]?.trim()
    ? { type: 'custom', input: customMatch[1].trim() }
    : null;
}

/** Parses `/status`, `/help`, `/applied <id>`, `/skip <id>`, and `/apply ...`. */
export function parseWhatsappBotCommand(
  messageText: string,
): WhatsappBotCommand | null {
  const t = messageText?.trim() || '';
  if (/^\/(?:status|resumo)$/i.test(t)) return { type: 'status' };
  if (/^\/(?:help|ajuda)$/i.test(t)) return { type: 'help' };

  const applyConfirm = t.match(
    /^\/apply\s+(?:confirm|confirmar)\s+([a-z0-9-]+)$/i,
  );
  if (applyConfirm?.[1])
    return { type: 'apply_confirm', planId: applyConfirm[1].toLowerCase() };

  const applyCancel = t.match(
    /^\/apply\s+(?:cancel|cancelar)\s+([a-z0-9-]+)$/i,
  );
  if (applyCancel?.[1])
    return { type: 'apply_cancel', planId: applyCancel[1].toLowerCase() };

  const applyId = t.match(/^\/apply\s+#?(\d+)$/i);
  if (applyId?.[1]) return { type: 'apply_dry_run', jobId: Number(applyId[1]) };

  const applyUrl = t.match(/^\/apply\s+(https?:\/\/\S+)$/i);
  if (applyUrl?.[1]) return { type: 'apply_dry_run', url: applyUrl[1].trim() };

  const m = t.match(/^\/(applied|aplicad[ao]|skip|ignorar|pular)\s+#?(\d+)$/i);
  if (!m) return null;
  return { type: /^a/i.test(m[1]) ? 'applied' : 'skip', jobId: Number(m[2]) };
}

function extractPhoneFromJid(jid: string): string | undefined {
  const value = jid.trim();
  if (!value) return undefined;
  if (value.endsWith('@s.whatsapp.net')) {
    return value.split('@')[0]?.replace(/\D/g, '') || undefined;
  }
  if (/^\+?\d+$/.test(value)) {
    return value.replace(/\D/g, '') || undefined;
  }
  return undefined;
}

function normalizeBrPhone(digits: string): string {
  if (digits.length === 13 && digits.startsWith('55') && digits[4] === '9') {
    return digits.slice(0, 4) + digits.slice(5);
  }
  return digits;
}

function samePhoneNumber(a?: string, b?: string): boolean {
  const cleanA = (a || '').replace(/\D/g, '');
  const cleanB = (b || '').replace(/\D/g, '');
  if (!cleanA || !cleanB) return false;
  return cleanA === cleanB || normalizeBrPhone(cleanA) === normalizeBrPhone(cleanB);
}

/** Normalizes the different Evolution API webhook payload shapes into a flat structure. */
export function parseEvolutionWebhook(
  payload: Record<string, unknown>,
): ParsedEvolutionWebhook {
  const data = payload?.data;
  const eventData = (Array.isArray(data) ? data[0] : data || payload) as Record<
    string,
    any
  >;
  const msg = (eventData?.message || payload?.message || {}) as Record<
    string,
    any
  >;
  const rawRemoteJid = String(
    eventData?.key?.remoteJid || payload?.number || '',
  );
  const remoteJidAlt = String(eventData?.key?.remoteJidAlt || '');
  const senderJid = String(payload?.sender || '');
  const event = payload?.event ? String(payload.event) : undefined;
  const messageId = eventData?.key?.id ? String(eventData.key.id) : undefined;
  const isGroup =
    rawRemoteJid.endsWith('@g.us') ||
    rawRemoteJid.endsWith('@broadcast') ||
    rawRemoteJid === 'status@broadcast';

  const senderNumber =
    extractPhoneFromJid(rawRemoteJid) || extractPhoneFromJid(remoteJidAlt);
  const instanceOwner = extractPhoneFromJid(senderJid);
  const configuredOwner =
    (process.env.WHATSAPP_NUMBER || '').replace(/\D/g, '') || undefined;
  const isSelfChat =
    !isGroup &&
    (samePhoneNumber(senderNumber, instanceOwner) ||
      samePhoneNumber(senderNumber, configuredOwner) ||
      Boolean(rawRemoteJid && senderJid && rawRemoteJid === senderJid));

  const docMsg = (msg?.documentMessage ||
    msg?.documentWithCaptionMessage?.message?.documentMessage) as
    | Record<string, any>
    | undefined;
  const caption = docMsg?.caption ? String(docMsg.caption) : undefined;
  const text = String(
    msg?.conversation ||
      msg?.extendedTextMessage?.text ||
      caption ||
      payload?.text ||
      '',
  );

  const document = docMsg
    ? {
        fileName: String(
          docMsg.fileName || docMsg.title || 'documento.pdf',
        ).trim(),
        ...(docMsg.mimetype ? { mimetype: String(docMsg.mimetype) } : {}),
        ...(caption ? { caption } : {}),
        rawMessage: eventData,
      }
    : undefined;

  return {
    ...(event ? { event } : {}),
    ...(messageId ? { messageId } : {}),
    fromMe: eventData?.key?.fromMe === true,
    isGroup,
    isSelfChat,
    text,
    senderNumber,
    instance: payload?.instance ? String(payload.instance) : undefined,
    ...(document ? { document } : {}),
  };
}
