import type { CvCommand, ParsedEvolutionWebhook, WhatsappBotCommand } from '../../interfaces/cv/cv-webhook.interface';

/** Parses `/cv <id>`, `cv <id>`, `gerar cv <id>`, `otimizar cv <id>` or `/cv <free text|url>`. */
export function parseCvCommand(messageText: string): CvCommand | null {
  const trimmed = messageText?.trim() || '';
  const idMatch = trimmed.match(/^(?:\/cv|cv|gerar\s+cv|otimizar\s+cv)\s+#?(\d+)\s*$/i);
  if (idMatch?.[1]) return { type: 'jobId', jobId: Number(idMatch[1]) };
  const customMatch = trimmed.match(/^\/cv\s+([\s\S]+)$/i);
  return customMatch?.[1]?.trim() ? { type: 'custom', input: customMatch[1].trim() } : null;
}

/** Parses `/status`, `/help`, `/applied <id>` and `/skip <id>`. */
export function parseWhatsappBotCommand(messageText: string): WhatsappBotCommand | null {
  const t = messageText?.trim() || '';
  if (/^\/(?:status|resumo)$/i.test(t)) return { type: 'status' };
  if (/^\/(?:help|ajuda)$/i.test(t)) return { type: 'help' };
  const m = t.match(/^\/(applied|aplicad[ao]|skip|ignorar|pular)\s+#?(\d+)$/i);
  if (!m) return null;
  return { type: /^a/i.test(m[1]) ? 'applied' : 'skip', jobId: Number(m[2]) };
}

/** Normalizes the different Evolution API webhook payload shapes into a flat structure. */
export function parseEvolutionWebhook(payload: Record<string, unknown>): ParsedEvolutionWebhook {
  const data = payload?.data;
  const eventData = (Array.isArray(data) ? data[0] : data || payload) as Record<string, any>;
  const msg = (eventData?.message || payload?.message || {}) as Record<string, any>;
  const remoteJid = String(eventData?.key?.remoteJid || payload?.number || '');

  return {
    fromMe: eventData?.key?.fromMe === true,
    text: String(msg?.conversation || msg?.extendedTextMessage?.text || payload?.text || ''),
    senderNumber: remoteJid.endsWith('@s.whatsapp.net') ? remoteJid.split('@')[0]?.replace(/\D/g, '') || undefined : undefined,
    instance: payload?.instance ? String(payload.instance) : undefined,
  };
}
