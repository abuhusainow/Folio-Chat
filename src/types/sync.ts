import type { Conversation } from './chat';

export type DriveSyncStatus = 'disconnected' | 'idle' | 'syncing' | 'error';

export interface DriveSyncState {
  status: DriveSyncStatus;
  connectedEmail?: string;
  connectedDisplayName?: string;
  lastSyncedAt?: number;
  lastError?: string;
  pendingChanges?: boolean;
  customClientId?: string;
}

export const DEFAULT_DRIVE_SYNC_STATE: DriveSyncState = {
  status: 'disconnected',
};

export type ConversationTombstones = Record<string, number>;

export interface SyncIndexConversationEntry {
  updatedAt: number;
  driveFileId: string;
}

export interface SyncIndex {
  version: 1;
  updatedAt: number;
  conversations: Record<string, SyncIndexConversationEntry>;
  /** Maps conversation ID -> deletedAt timestamp (ms since epoch) */
  tombstones: ConversationTombstones;
}

export interface DriveSyncResult {
  conversations: Conversation[];
  tombstones: ConversationTombstones;
  uploaded: number;
  downloaded: number;
  deleted: number;
  syncedAt: number;
}

export interface DriveUserProfile {
  emailAddress: string;
  displayName?: string;
}

export interface SyncWithGoogleDriveOptions {
  accessToken: string;
  localConversations: Conversation[];
  localTombstones?: ConversationTombstones;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface DriveSyncConnectPayload {
  customClientId?: string;
}

export interface DriveSyncSummary {
  uploaded: number;
  downloaded: number;
  deleted: number;
  syncedAt: number;
}

export interface DriveSyncStatusResponse {
  state: DriveSyncState;
  result?: DriveSyncSummary;
}
