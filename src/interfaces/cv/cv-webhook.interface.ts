export type CvCommand = { type: 'jobId'; jobId: number } | { type: 'custom'; input: string };

export type WhatsappBotCommand =
  | { type: 'status' }
  | { type: 'help' }
  | { type: 'applied'; jobId: number }
  | { type: 'skip'; jobId: number }
  | { type: 'apply_dry_run'; jobId?: number; url?: string }
  | { type: 'apply_confirm'; planId: string }
  | { type: 'apply_cancel'; planId: string };

export interface ParsedEvolutionWebhook {
  fromMe: boolean;
  text: string;
  /** Digits-only phone number extracted from `key.remoteJid` (undefined when not a user JID). */
  senderNumber?: string;
  instance?: string;
}
