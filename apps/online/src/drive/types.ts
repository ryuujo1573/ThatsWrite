export interface GoogleDriveConfig {
  clientId: string;
  apiKey: string;
  /** Numeric Cloud project number, not the project ID. */
  appId: string;
}

export interface DriveFile {
  id: string;
  name: string;
  version: string;
}

export interface DriveDocument extends DriveFile {
  markdown: string;
}

export type DriveErrorCode =
  | "configuration"
  | "unavailable"
  | "unauthorized"
  | "denied"
  | "revocation"
  | "cancelled"
  | "invalid"
  | "conflict"
  | "not-private"
  | "verification"
  | "network";

export class DriveError extends Error {
  constructor(readonly code: DriveErrorCode) {
    super(code);
    this.name = "DriveError";
  }
}

/** Bound to one authorization. Parent IDs must belong to folders created here. */
export interface DriveDestination {
  readonly signal: AbortSignal;
  createFolder(name: string, parent?: string): Promise<DriveFile>;
  createFile(name: string, data: Blob, parent: string): Promise<DriveFile>;
  verify(): Promise<void>;
}

export interface GoogleDrive {
  prepare(): Promise<void>;
  authorize(): Promise<void>;
  open(): Promise<DriveDocument>;
  /** Always creates a new copy. Throws conflict if the source changed. */
  save(file: DriveFile, markdown: string): Promise<DriveDocument>;
  saveAs(name: string, markdown: string): Promise<DriveDocument>;
  disconnect(): Promise<void>;
  /** Forget credentials and cancel operations on page teardown, without revoking remotely. */
  dispose(): void;
  destination(signal?: AbortSignal): DriveDestination;
}

export interface MigrationFile {
  /** Relative POSIX path in the export, including any asset subdirectories. */
  path: string;
  /** Opaque source revision covering the bytes returned by read(). */
  version: string;
  read(signal?: AbortSignal): Promise<Blob>;
  currentVersion(signal?: AbortSignal): Promise<string>;
}

export interface MigrationProgress {
  completed: number;
  total: number;
  path: string;
}

export interface MigrationOptions {
  folderName: string;
  files: readonly MigrationFile[];
  signal?: AbortSignal;
  onProgress?(progress: MigrationProgress): void;
}

export interface MigrationResult {
  folderId: string;
  files: { path: string; id: string }[];
}
