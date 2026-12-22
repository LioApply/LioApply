export type HandoffTunnelMode = 'auto' | 'cloudflared' | 'off';

export interface HandoffTunnelHandle {
  publicUrl: string;
  close: () => Promise<void>;
}

export interface CloudflaredDownloadInfo {
  url: string;
  fileName: string;
  isTgz: boolean;
}
