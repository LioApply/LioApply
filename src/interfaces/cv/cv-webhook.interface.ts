export type CvCommand =
  | { type: 'jobId'; jobId: number }
  | { type: 'custom'; input: string };

export type WhatsappBotCommand =
  | { type: 'status' }
  | { type: 'help' }
  | { type: 'applied'; jobId: number }
  | { type: 'skip'; jobId: number }
  | { type: 'apply_dry_run'; jobId?: number; url?: string }
  | { type: 'apply_confirm'; planId: string }
  | { type: 'apply_cancel'; planId: string };

export interface ParsedEvolutionDocument {
  fileName: string;
  mimetype?: string;
  caption?: string;
  /** Original Evolution message envelope required by `/chat/getBase64FromMediaMessage`. */
  rawMessage: Record<string, unknown>;
}

export interface ParsedEvolutionWebhook {
  event?: string;
  messageId?: string;
  fromMe: boolean;
  isGroup?: boolean;
  isSelfChat?: boolean;
  text: string;
  /** Digits-only phone number extracted from `key.remoteJid` / `key.remoteJidAlt`. */
  senderNumber?: string;
  instance?: string;
  document?: ParsedEvolutionDocument;
}
