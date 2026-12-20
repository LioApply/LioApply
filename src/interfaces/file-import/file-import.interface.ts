export type SupportedImportExtension =
  | '.pdf'
  | '.docx'
  | '.txt'
  | '.md'
  | '.yaml'
  | '.yml'
  | '.json';

export interface ExtractedFileContent {
  fileName: string;
  ext: SupportedImportExtension;
  text: string;
  bytes: number;
  truncated: boolean;
  sourcePath?: string;
}
