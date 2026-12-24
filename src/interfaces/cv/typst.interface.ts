export interface TypstDownloadInfo {
  url: string;
  archiveType: 'tar.xz' | 'zip';
  binaryName: string;
  archiveEntryDir: string;
}
