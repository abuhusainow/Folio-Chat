export type ConversationTombstones = Record<string, number>;

export type CloudSyncStatus = 'disconnected' | 'idle' | 'syncing' | 'error';

export interface CloudSyncConfig {
  apiBaseUrl: string;
  apiToken?: string;
  enabled: boolean;
}

export interface CloudSyncSummary {
  uploaded: number;
  downloaded: number;
  deleted: number;
  syncedAt: number;
}

export interface CloudSyncState {
  status: CloudSyncStatus;
  apiBaseUrl: string;
  authMethod?: 'access' | 'bearer' | 'dev';
  userEmail?: string;
  lastSyncedAt?: number;
  lastError?: string;
  pendingChanges?: boolean;
  migratedAt?: number;
}

export interface CloudSearchResult {
  conversationId: string;
  conversationTitle: string;
  nodeId: string;
  role: string;
  snippet: string;
  branchLabel?: string;
  updatedAt: number;
}

export interface CloudImportResult {
  imported: number;
  skipped: number;
  tombstonesApplied: number;
  syncedAt: number;
}

export interface CloudMediaUploadResult {
  id: string;
  key: string;
  url: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export const DEFAULT_CLOUD_SYNC_STATE: CloudSyncState = {
  status: 'disconnected',
  apiBaseUrl: '',
};
