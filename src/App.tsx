import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveIntelligencePreset,
  type ActiveViewportMarker,
  type BranchColorScope,
  type ChatAttachment,
  type ContextMode,
  type Conversation,
  type ConversationNotes,
  type DraftBranchState,
  type HighlightAnchor,
  type IntelligencePresetId,
  type QueuedBranchItem,
  type WorkspaceViewMode,
} from './types/chat';
import { createSeedConversations } from './data/seedChats';
import {
  addNode,
  createEmptyConversation,
  deleteSubtree,
  deriveBranchLabel,
  findBranchRootForNode,
  getChildren,
  getDeepestLeaf,
  getLinearBranchLeaf,
  getPathToNode,
  isBranchEntryNode,
  toggleBranchAbandoned,
  updateNode,
} from './utils/treeOps';
import {
  applyMultiNodeBranchColor,
  applySingleNodeBranchColor,
  CLEAR_COLOR_SENTINEL,
  loadColorPrefsAsync,
  loadColorPrefsSync,
  recordUsedColor,
  recordUsedHighlightColor,
  removeSavedColor,
  saveColorPrefs,
  type BranchColorPrefs,
} from './utils/branchColors';
import {
  appendNoteHighlight,
  deleteNoteHighlight,
  markOrphanedHighlights,
  updateNoteHighlight,
} from './utils/notesOps';
import { buildSmartBranchContext, estimateTokens } from './utils/contextBuilder';
import { buildMergedBranchContext, type MergeBranchOptions } from './utils/mergeContext';
import {
  attachGeminiChatIdToNodes,
  collectLinkedGeminiChatIds,
  findBranchGeminiChatId,
  formatBranchPromptForGemini,
  pruneDeletedSubtreeGeminiChats,
  reconcileDuplicateGeminiConversations,
  resolveGeminiBranchTarget,
  syncScrapedGeminiChat,
} from './utils/geminiSync';
import {
  connectGoogleDriveSync,
  deleteGeminiChatsInBackground,
  disconnectCloudSync,
  disconnectGoogleDriveSync,
  editGeminiPromptNative,
  getCloudSyncStatus,
  getExtensionRedirectUrl,
  getGoogleDriveSyncStatus,
  isExtensionMode,
  migrateLocalToCloud,
  notifyFolioReady,
  openGeminiChatInNativeUI,
  pinGeminiChatNative,
  regenerateGeminiResponseNative,
  renameGeminiChatNative,
  requestCloseFolioOverlay,
  requestGeminiSync,
  requestGeminiToolsDiscovery,
  requestGeminiUiState,
  saveCloudSyncConfig,
  selectGeminiModelNative,
  selectGeminiThinkingLevelNative,
  sendGeminiFeedbackNative,
  sendPromptThroughGemini,
  startNewGeminiChatNative,
  stopGeminiGeneration,
  subscribeToDriveSyncUpdates,
  subscribeToGeminiContent,
  toggleGeminiDictationBridge,
  toggleGeminiToolNative,
  toggleGeminiTtsNative,
  triggerCloudSync,
  triggerGeminiResponseActionNative,
  triggerGoogleDriveSync,
} from './extension/bridge';
import {
  getChromeApi,
  hasChromeStorage,
  storageGet,
  storageGetChecked,
  storageSet,
} from './extension/chromeApi';
import { mergeConversations } from './utils/driveSync';
import {
  checkCloudHealth,
  importToCloud,
  normalizeApiBaseUrl,
  syncWithCloud,
} from './utils/cloudSync';
import { offloadConversationAttachments } from './utils/cloudMedia';
import {
  CHROME_STORAGE_KEYS,
  type GeminiResponseAction,
  type GeminiUiState,
  type RegenerateMode,
  type ScrapedGeminiChat,
} from './extension/types';
import {
  DEFAULT_CLOUD_SYNC_STATE,
  DEFAULT_DRIVE_SYNC_STATE,
  type CloudImportResult,
  type CloudSyncConfig,
  type CloudSyncState,
  type ConversationTombstones,
  type DriveSyncState,
} from './types/sync';
import { Sidebar } from './components/Sidebar';
import { CloudSyncPanel } from './components/CloudSyncPanel';
import { DriveSyncPanel } from './components/DriveSyncPanel';
import { ShortcutsMenu } from './components/ShortcutsMenu';
import { WorkspaceHeader } from './components/WorkspaceHeader';
import { ChatPanel } from './components/ChatPanel';
import { FolioColumnsView } from './components/FolioColumnsView';
import { BranchGraph2D } from './components/BranchGraph2D';
import { NodeInspector } from './components/NodeInspector';
import { FloatingGraphWindow } from './components/FloatingGraphWindow';
import { SelectionBranchPopover } from './components/SelectionBranchPopover';
import { BranchQueueTray } from './components/BranchQueueTray';
import { NotesView } from './components/NotesView';
import {
  loadBranchHighlightVisibility,
  saveBranchHighlightVisibility,
  type BranchHighlightVisibility,
  type TextBranchHighlight,
} from './utils/branchHighlights';
import {
  formatShortcut,
  getDefaultShortcuts,
  isWindowsPlatform,
  loadShortcutsFromLocalStorage,
  matchesShortcut,
  normalizeShortcuts,
  saveShortcutsToLocalStorage,
  type ShortcutActionId,
  type ShortcutBinding,
  type ShortcutMap,
} from './utils/shortcuts';

const STORAGE_KEY = 'folio_chat_conversations_v1';
const TOMBSTONES_STORAGE_KEY = 'folio_chat_tombstones_v1';
const THEME_STORAGE_KEY = 'folio_chat_theme_v1';
const GRAPH_BG_COLOR_KEY = 'folio_graph_bg_color_v1';
const SIDEBAR_COLLAPSED_KEY = 'folio_chat_sidebar_collapsed_v1';
const SPLIT_RATIO_KEY = 'folio_chat_split_ratio_v1';
const CLOUD_SYNC_CONFIG_KEY = 'folio_cloud_sync_config_v1';
const CLOUD_SYNC_STATE_KEY = 'folio_cloud_sync_state_v1';
const DEFAULT_CLOUD_SYNC_CONFIG: CloudSyncConfig = { apiBaseUrl: '', enabled: false };

function sanitizeCloudSyncConfig(raw: unknown): CloudSyncConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_CLOUD_SYNC_CONFIG;
  }
  const obj = raw as Partial<CloudSyncConfig>;
  const apiBaseUrl = typeof obj.apiBaseUrl === 'string' ? normalizeApiBaseUrl(obj.apiBaseUrl) : '';
  const apiToken = typeof obj.apiToken === 'string' && obj.apiToken.trim() ? obj.apiToken.trim() : undefined;
  return {
    apiBaseUrl,
    ...(apiToken !== undefined ? { apiToken } : {}),
    enabled: Boolean(obj.enabled),
  };
}

function sanitizeCloudSyncState(
  raw: unknown,
  config: CloudSyncConfig,
  recoverSyncing = false
): CloudSyncState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_CLOUD_SYNC_STATE;
  }
  const obj = raw as Partial<CloudSyncState>;
  const rawStatus =
    obj.status === 'disconnected' ||
    obj.status === 'idle' ||
    obj.status === 'syncing' ||
    obj.status === 'error'
      ? obj.status
      : 'disconnected';
  const status =
    recoverSyncing && rawStatus === 'syncing'
      ? config.enabled
        ? 'idle'
        : 'disconnected'
      : rawStatus;
  const apiBaseUrl =
    typeof obj.apiBaseUrl === 'string' ? normalizeApiBaseUrl(obj.apiBaseUrl) : config.apiBaseUrl;
  const authMethod =
    obj.authMethod === 'access' || obj.authMethod === 'bearer' || obj.authMethod === 'dev'
      ? obj.authMethod
      : undefined;

  return {
    status,
    apiBaseUrl,
    ...(authMethod !== undefined ? { authMethod } : {}),
    ...(typeof obj.userEmail === 'string' && obj.userEmail ? { userEmail: obj.userEmail } : {}),
    ...(typeof obj.lastSyncedAt === 'number' && Number.isFinite(obj.lastSyncedAt)
      ? { lastSyncedAt: obj.lastSyncedAt }
      : {}),
    ...(typeof obj.lastError === 'string' && obj.lastError ? { lastError: obj.lastError } : {}),
    ...(typeof obj.pendingChanges === 'boolean' ? { pendingChanges: obj.pendingChanges } : {}),
    ...(typeof obj.migratedAt === 'number' && Number.isFinite(obj.migratedAt)
      ? { migratedAt: obj.migratedAt }
      : {}),
  };
}

function loadInitialCloudSyncConfig(): CloudSyncConfig {
  try {
    const raw = window.localStorage.getItem(CLOUD_SYNC_CONFIG_KEY);
    if (raw) {
      return sanitizeCloudSyncConfig(JSON.parse(raw) as unknown);
    }
  } catch {
    // Ignore malformed localStorage
  }
  return DEFAULT_CLOUD_SYNC_CONFIG;
}

function loadInitialCloudSyncState(config: CloudSyncConfig): CloudSyncState {
  try {
    const raw = window.localStorage.getItem(CLOUD_SYNC_STATE_KEY);
    if (raw) {
      return sanitizeCloudSyncState(JSON.parse(raw) as unknown, config, true);
    }
  } catch {
    // Ignore malformed localStorage
  }
  return DEFAULT_CLOUD_SYNC_STATE;
}

function sanitizeHexColor(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : null;
}

function sanitizeTombstones(raw: unknown): ConversationTombstones {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned: ConversationTombstones = {};
  for (const [id, ts] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof id === 'string' && id && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      cleaned[id] = ts;
    }
  }
  return cleaned;
}

function loadInitialTombstones(): ConversationTombstones {
  try {
    const raw = window.localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    if (raw) {
      return sanitizeTombstones(JSON.parse(raw) as unknown);
    }
  } catch {
    // Ignore malformed localStorage
  }
  return {};
}

function sanitizeConversations(rawList: unknown): Conversation[] | null {
  if (!Array.isArray(rawList) || rawList.length === 0) return null;
  const cleaned: Conversation[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const conv = item as Partial<Conversation>;
    if (typeof conv.id !== 'string' || !conv.id) continue;
    if (!conv.nodes || typeof conv.nodes !== 'object') continue;

    const validNodes: Conversation['nodes'] = {};
    for (const [nodeId, rawNode] of Object.entries(conv.nodes)) {
      if (!rawNode || typeof rawNode !== 'object') continue;
      if (typeof rawNode.id !== 'string' || (rawNode.role !== 'user' && rawNode.role !== 'model')) {
        continue;
      }
      validNodes[nodeId] = {
        ...rawNode,
        parentId: typeof rawNode.parentId === 'string' ? rawNode.parentId : null,
        content: typeof rawNode.content === 'string' ? rawNode.content : '',
        createdAt: typeof rawNode.createdAt === 'number' ? rawNode.createdAt : Date.now(),
      };
    }

    const rootIds = Array.isArray(conv.rootIds)
      ? conv.rootIds.filter((id): id is string => typeof id === 'string' && Boolean(validNodes[id]))
      : [];

    const activeNodeId =
      typeof conv.activeNodeId === 'string' && validNodes[conv.activeNodeId]
        ? conv.activeNodeId
        : rootIds[0] ?? null;

    const preset = resolveIntelligencePreset(conv.presetId, conv.model);

    const rawNotes = conv.notes;
    const validNotes: ConversationNotes | undefined =
      rawNotes &&
      typeof rawNotes === 'object' &&
      Array.isArray(rawNotes.highlights) &&
      Array.isArray(rawNotes.blocks)
        ? {
            docTitle: typeof rawNotes.docTitle === 'string' ? rawNotes.docTitle : 'Notizen',
            highlights: rawNotes.highlights.filter(
              (h) =>
                Boolean(h) &&
                typeof h === 'object' &&
                typeof h.id === 'string' &&
                typeof h.nodeId === 'string' &&
                typeof h.quote === 'string'
            ),
            blocks: rawNotes.blocks.filter(
              (b) =>
                Boolean(b) &&
                typeof b === 'object' &&
                typeof b.id === 'string' &&
                (b.type === 'thought' || b.type === 'callout')
            ),
          }
        : undefined;

    let validDeletedNodeIds: Record<string, number> | undefined;
    if (conv.deletedNodeIds && typeof conv.deletedNodeIds === 'object') {
      const entries: Record<string, number> = {};
      for (const [id, ts] of Object.entries(conv.deletedNodeIds)) {
        if (typeof id === 'string' && id && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
          entries[id] = ts;
        }
      }
      if (Object.keys(entries).length > 0) {
        validDeletedNodeIds = entries;
      }
    }

    cleaned.push({
      id: conv.id,
      title: typeof conv.title === 'string' && conv.title.trim() ? conv.title : 'Neuer Chat',
      createdAt: typeof conv.createdAt === 'number' ? conv.createdAt : Date.now(),
      updatedAt: typeof conv.updatedAt === 'number' ? conv.updatedAt : Date.now(),
      rootIds,
      nodes: validNodes,
      activeNodeId,
      model: preset.model,
      presetId: preset.id,
      contextMode: conv.contextMode === 'full' ? 'full' : 'compact',
      rootGeminiChatId:
        typeof conv.rootGeminiChatId === 'string' ? conv.rootGeminiChatId : undefined,
      linkedGeminiChatIds: Array.isArray(conv.linkedGeminiChatIds)
        ? conv.linkedGeminiChatIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
        : undefined,
      pinned: Boolean(conv.pinned) || undefined,
      ...(validNotes ? { notes: validNotes } : {}),
      ...(validDeletedNodeIds ? { deletedNodeIds: validDeletedNodeIds } : {}),
    });
  }

  return cleaned.length > 0 ? cleaned : null;
}

function loadInitialConversations(): Conversation[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      const valid = sanitizeConversations(parsed);
      if (valid) return valid;
    }
  } catch {
    // Fall back to deterministic seed conversation
  }
  return createSeedConversations();
}

function getInitialViewMode(): WorkspaceViewMode {
  return 'chat';
}

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>(loadInitialConversations);
  const [activeConversationId, setActiveConversationId] = useState<string>(
    () => conversations[0]?.id ?? ''
  );
  const [viewMode, setViewMode] = useState<WorkspaceViewMode>(getInitialViewMode);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [isFloatingGraphOpen, setIsFloatingGraphOpen] = useState(false);
  const [branchParentId, setBranchParentId] = useState<string | null>(null);
  const [branchQuote, setBranchQuote] = useState<string | undefined>(undefined);
  const [inlineQuote, setInlineQuote] = useState<{ nodeId: string; text: string } | null>(null);
  const [draftBranch, setDraftBranch] = useState<DraftBranchState | null>(null);
  const [queuedBranches, setQueuedBranches] = useState<QueuedBranchItem[]>([]);
  const queuedBranchesRef = useRef<QueuedBranchItem[]>(queuedBranches);
  queuedBranchesRef.current = queuedBranches;
  const [newestQueuedBranchId, setNewestQueuedBranchId] = useState<string | null>(null);
  const newestQueuedTimerRef = useRef<number | null>(null);
  const [focusedQueuedBranchRequest, setFocusedQueuedBranchRequest] = useState<{
    itemId: string;
    triggeredAt: number;
  } | null>(null);
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [searchHighlight, setSearchHighlight] = useState<{
    nodeId: string;
    query: string;
    triggeredAt: number;
  } | null>(null);
  const [columnJumpTarget, setColumnJumpTarget] = useState<{
    nodeId: string;
    highlightId?: string;
    triggeredAt: number;
    forceNewWindow?: boolean;
  } | null>(null);
  const [columnCloseTarget, setColumnCloseTarget] = useState<{
    nodeId: string;
    triggeredAt: number;
  } | null>(null);
  const [unreadNotesCount, setUnreadNotesCount] = useState(0);
  const [focusNoteHighlightId, setFocusNoteHighlightId] = useState<string | null>(null);
  const lastChatViewModeRef = useRef<'chat' | 'columns' | 'split'>('split');
  const [chatVisibleNodeId, setChatVisibleNodeId] = useState<string | null>(null);
  const [columnViewportMarkers, setColumnViewportMarkers] = useState<ActiveViewportMarker[]>([]);
  const [colorPrefs, setColorPrefs] = useState<BranchColorPrefs>(loadColorPrefsSync);
  const [highlightVisibility, setHighlightVisibility] = useState<BranchHighlightVisibility>(
    loadBranchHighlightVisibility
  );
  const handleChangeHighlightVisibility = useCallback((next: BranchHighlightVisibility) => {
    setHighlightVisibility(next);
    saveBranchHighlightVisibility(next);
  }, []);

  const isWindows = useMemo(() => isWindowsPlatform(), []);
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() =>
    loadShortcutsFromLocalStorage(isWindows)
  );
  const handleChangeShortcut = useCallback(
    (actionId: ShortcutActionId, binding: ShortcutBinding) => {
      setShortcuts((prev) => {
        const next: ShortcutMap = { ...prev, [actionId]: binding };
        saveShortcutsToLocalStorage(next);
        if (hasChromeStorage()) {
          void storageSet(CHROME_STORAGE_KEYS.SHORTCUTS, next);
        }
        return next;
      });
    },
    []
  );
  const handleResetShortcuts = useCallback(() => {
    const defaults = getDefaultShortcuts(isWindows);
    setShortcuts(defaults);
    saveShortcutsToLocalStorage(defaults);
    if (hasChromeStorage()) {
      void storageSet(CHROME_STORAGE_KEYS.SHORTCUTS, defaults);
    }
  }, [isWindows]);

  useEffect(() => {
    if (viewMode === 'chat' || viewMode === 'columns' || viewMode === 'split') {
      lastChatViewModeRef.current = viewMode;
    }
    if (viewMode === 'notes') {
      setUnreadNotesCount(0);
    }
  }, [viewMode]);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(SPLIT_RATIO_KEY));
      if (Number.isFinite(saved) && saved >= 24 && saved <= 76) return saved;
    } catch {
      // Ignore storage errors
    }
    return 50;
  });
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLElement | null>(null);
  const splitResizeCleanupRef = useRef<(() => void) | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const showTransientStatus = useCallback((message: string | null, durationMs: number) => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setGeminiStatusText(message);
    if (message) {
      statusTimerRef.current = window.setTimeout(() => {
        statusTimerRef.current = null;
        setGeminiStatusText((prev) => (prev === message ? null : prev));
      }, durationMs);
    }
  }, []);

  useEffect(() => {
    if (viewMode !== 'split') {
      splitResizeCleanupRef.current?.();
    }
  }, [viewMode]);

  // Dedicated fast streaming state so incoming tokens render live at 60fps
  // without re-running localStorage serialization or 2D tree layout per token
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingNodeId, setStreamingNodeId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingPhase, setStreamingPhase] = useState<'thinking' | 'streaming'>('thinking');

  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  const [graphBgColor, setGraphBgColor] = useState<string | null>(() => {
    try {
      return sanitizeHexColor(window.localStorage.getItem(GRAPH_BG_COLOR_KEY));
    } catch {
      return null;
    }
  });

  const handleChangeGraphBgColor = useCallback((color: string | null) => {
    const normalized = sanitizeHexColor(color);
    setGraphBgColor(normalized);
    try {
      if (normalized) {
        window.localStorage.setItem(GRAPH_BG_COLOR_KEY, normalized);
      } else {
        window.localStorage.removeItem(GRAPH_BG_COLOR_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const extensionMode = useMemo(() => isExtensionMode(), []);
  const [geminiStatusText, setGeminiStatusText] = useState<string | null>(null);
  const [geminiUiState, setGeminiUiState] = useState<GeminiUiState | null>(null);
  const activeExtensionModelLabelRef = useRef<string | undefined>(undefined);
  const rawExtModelLabel = geminiUiState?.activeModelLabel?.trim();
  activeExtensionModelLabelRef.current =
    rawExtModelLabel && rawExtModelLabel.toLowerCase() !== 'gemini'
      ? rawExtModelLabel
      : undefined;
  const [speakingNodeId, setSpeakingNodeId] = useState<string | null>(null);
  const [isDictating, setIsDictating] = useState(false);
  const [dictationUpdate, setDictationUpdate] = useState<{ text: string; seq: number } | null>(null);
  const dictationSeqRef = useRef(0);
  const webSpeechRecRef = useRef<{ stop: () => void } | null>(null);
  const [hasLoadedExtStorage, setHasLoadedExtStorage] = useState<boolean>(
    () => !extensionMode || !hasChromeStorage()
  );
  const hasLoadedExtStorageRef = useRef<boolean>(hasLoadedExtStorage);
  hasLoadedExtStorageRef.current = hasLoadedExtStorage;
  const [hasCompletedInitialDrivePull, setHasCompletedInitialDrivePull] = useState<boolean>(
    () => !extensionMode
  );
  const hasCompletedInitialDrivePullRef = useRef<boolean>(hasCompletedInitialDrivePull);
  hasCompletedInitialDrivePullRef.current = hasCompletedInitialDrivePull;
  const pendingSyncChatRef = useRef<ScrapedGeminiChat | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamTargetRef = useRef<{
    convId: string;
    userNodeId?: string;
    nodeId: string;
    requestId?: string;
  } | null>(null);
  const lastStoppedTargetRef = useRef<{
    convId: string;
    userNodeId?: string;
    nodeId: string;
    requestId?: string;
  } | null>(null);
  const accumulatedRef = useRef<string>('');
  const conversationsRef = useRef<Conversation[]>(conversations);
  conversationsRef.current = conversations;
  const isStreamingRef = useRef<boolean>(isStreaming);
  isStreamingRef.current = isStreaming;

  const [conversationTombstones, setConversationTombstones] = useState<ConversationTombstones>(
    loadInitialTombstones
  );
  const tombstonesRef = useRef<ConversationTombstones>(conversationTombstones);
  tombstonesRef.current = conversationTombstones;

  const [driveSyncState, setDriveSyncState] = useState<DriveSyncState>(DEFAULT_DRIVE_SYNC_STATE);
  const driveSyncStateRef = useRef<DriveSyncState>(driveSyncState);
  driveSyncStateRef.current = driveSyncState;

  const [cloudSyncConfig, setCloudSyncConfig] = useState<CloudSyncConfig>(() =>
    extensionMode ? DEFAULT_CLOUD_SYNC_CONFIG : loadInitialCloudSyncConfig()
  );
  const cloudSyncConfigRef = useRef<CloudSyncConfig>(cloudSyncConfig);
  cloudSyncConfigRef.current = cloudSyncConfig;

  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>(() =>
    extensionMode ? DEFAULT_CLOUD_SYNC_STATE : loadInitialCloudSyncState(cloudSyncConfig)
  );
  const cloudSyncStateRef = useRef<CloudSyncState>(cloudSyncState);
  cloudSyncStateRef.current = cloudSyncState;

  const skipNextConvStorageWriteRef = useRef<boolean>(false);
  const skipNextTombstoneStorageWriteRef = useRef<boolean>(false);
  const lastVisibilitySyncRef = useRef<number>(0);

  const cloudSyncInFlightRef = useRef<Promise<void> | null>(null);
  const cloudAutoSyncTimerRef = useRef<number | null>(null);
  const lastCloudVisibilitySyncRef = useRef<number>(0);
  const skipNextCloudAutoSyncRef = useRef<boolean>(false);
  const hasMountedWebCloudDebounceRef = useRef<boolean>(false);

  // Centralized confirmation modal & 10s Undo buffer for ALL destructive deletions
  const [pendingDeleteConfirm, setPendingDeleteConfirm] = useState<{
    kind: 'conversation' | 'subtree';
    conversationId: string;
    nodeId?: string;
    title: string;
    nodeCount: number;
    geminiChatCount: number;
    isRootDelete: boolean;
  } | null>(null);
  const [confirmAlsoDeleteInGemini, setConfirmAlsoDeleteInGemini] = useState<boolean>(false);
  const [undoDeleteState, setUndoDeleteState] = useState<{
    label: string;
    nodeCount: number;
    previousConversations: Conversation[];
    previousActiveConversationId: string;
    previousTombstones: ConversationTombstones;
    scheduledGeminiChatIds: string[];
  } | null>(null);
  const undoDeleteTimerRef = useRef<number | null>(null);
  const undoDeleteStateRef = useRef(undoDeleteState);
  undoDeleteStateRef.current = undoDeleteState;

  useEffect(() => {
    return () => {
      if (undoDeleteTimerRef.current !== null) {
        window.clearTimeout(undoDeleteTimerRef.current);
      }
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
      if (newestQueuedTimerRef.current !== null) {
        window.clearTimeout(newestQueuedTimerRef.current);
      }
      if (cloudAutoSyncTimerRef.current !== null) {
        window.clearTimeout(cloudAutoSyncTimerRef.current);
      }
      splitResizeCleanupRef.current?.();
      webSpeechRecRef.current?.stop();
      webSpeechRecRef.current = null;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    if (!pendingDeleteConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPendingDeleteConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pendingDeleteConfirm]);

  const extensionRedirectUrl = useMemo(
    () => (extensionMode ? getExtensionRedirectUrl() : undefined),
    [extensionMode]
  );

  // Hydrate conversations, tombstones & Drive sync state from chrome.storage.local when running as Chrome Extension
  useEffect(() => {
    if (!extensionMode || !hasChromeStorage()) return;
    let cancelled = false;
    void Promise.all([
      storageGetChecked<unknown>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGetChecked<unknown>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
      storageGet<unknown>(CHROME_STORAGE_KEYS.DRIVE_SYNC_STATE),
    ]).then(([convRead, tombRead, storedDriveState]) => {
      if (cancelled) return;
      // CRITICAL DATA-LOSS GUARD: if chrome.storage.local failed to read (e.g. invalidated context),
      // NEVER mark extension storage as loaded — otherwise subsequent writes would overwrite
      // chrome.storage.local with a stale/quota-truncated localStorage or seed snapshot!
      if (!convRead.ok) {
        return;
      }
      const storedConvs = convRead.value;
      const storedTombstones = tombRead.ok ? tombRead.value : undefined;
      const valid = sanitizeConversations(storedConvs);
      let baseConvs = valid ?? conversationsRef.current;
      let nextActiveId: string | null = null;
      let modifiedByHydration = false;

      const preReconcileUpdatedAtById = new Map(baseConvs.map((c) => [c.id, c.updatedAt]));
      const reconciled = reconcileDuplicateGeminiConversations(baseConvs);
      if (reconciled.changed) {
        baseConvs = reconciled.conversations;
        modifiedByHydration = true;
      }

      // Apply any early GEMINI_CONTEXT_SYNC only if initial Drive pull has already completed
      if (pendingSyncChatRef.current && hasCompletedInitialDrivePullRef.current) {
        const synced = syncScrapedGeminiChat(baseConvs, pendingSyncChatRef.current);
        pendingSyncChatRef.current = null;
        if (synced.status === 'matched' || synced.status === 'imported') {
          baseConvs = synced.conversations;
          nextActiveId = synced.activeConversationId;
          modifiedByHydration = true;
        }
      }

      if (valid || nextActiveId || modifiedByHydration) {
        if (valid && !modifiedByHydration) {
          skipNextConvStorageWriteRef.current = true;
        }
        conversationsRef.current = baseConvs;
        setConversations(baseConvs);
        setActiveConversationId((prev) => {
          if (nextActiveId && baseConvs.some((c) => c.id === nextActiveId)) return nextActiveId;
          return baseConvs.some((c) => c.id === prev) ? prev : baseConvs[0].id;
        });
      }

      const remoteTombstones = sanitizeTombstones(storedTombstones);
      const mergedTombstones: ConversationTombstones = { ...tombstonesRef.current };
      let tombstonesChanged = false;
      for (const [id, ts] of Object.entries(remoteTombstones)) {
        if (!mergedTombstones[id] || ts > mergedTombstones[id]) {
          mergedTombstones[id] = ts;
          tombstonesChanged = true;
        }
      }
      let addedLocalDuplicateTombstones = false;
      if (reconciled.removedConversationIds.length > 0) {
        const deletedAt = Date.now();
        for (const dupId of reconciled.removedConversationIds) {
          const removedUpdatedAt = preReconcileUpdatedAtById.get(dupId) ?? 0;
          const nextTs = Math.max(mergedTombstones[dupId] ?? 0, deletedAt, removedUpdatedAt + 1);
          if (nextTs > (mergedTombstones[dupId] ?? 0)) {
            mergedTombstones[dupId] = nextTs;
            tombstonesChanged = true;
            addedLocalDuplicateTombstones = true;
          }
        }
      }
      if (tombstonesChanged) {
        skipNextTombstoneStorageWriteRef.current =
          !addedLocalDuplicateTombstones &&
          JSON.stringify(mergedTombstones) === JSON.stringify(remoteTombstones);
        tombstonesRef.current = mergedTombstones;
        setConversationTombstones(mergedTombstones);
      }

      if (storedDriveState && typeof storedDriveState === 'object') {
        setDriveSyncState(storedDriveState as DriveSyncState);
      }

      hasLoadedExtStorageRef.current = true;
      setHasLoadedExtStorage(true);
    });
    void loadColorPrefsAsync().then((loadedPrefs) => {
      if (!cancelled) setColorPrefs(loadedPrefs);
    });
    void storageGet<unknown>(CHROME_STORAGE_KEYS.SHORTCUTS).then((storedShortcuts) => {
      if (!cancelled && storedShortcuts && typeof storedShortcuts === 'object') {
        const normalized = normalizeShortcuts(storedShortcuts, isWindows);
        setShortcuts(normalized);
        saveShortcutsToLocalStorage(normalized);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [extensionMode, isWindows]);

  // Allow toggling Folio Chat overlay from inside the iframe via configured shortcut
  useEffect(() => {
    if (!extensionMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      if (matchesShortcut(e, shortcuts.toggleOverlay)) {
        e.preventDefault();
        requestCloseFolioOverlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [extensionMode, shortcuts.toggleOverlay]);

  // Sync theme class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage quota errors
    }
  }, [isDark]);

  // Persist split ratio
  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_RATIO_KEY, String(Math.round(splitRatio * 10) / 10));
    } catch {
      // Ignore storage errors
    }
  }, [splitRatio]);

  // Persist sidebar collapsed state
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(isSidebarCollapsed));
    } catch {
      // Ignore storage quota errors
    }
  }, [isSidebarCollapsed]);

  // Persist conversations in localStorage & chrome.storage.local when not actively streaming
  useEffect(() => {
    if (isStreaming || !hasLoadedExtStorage) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
    } catch {
      // Ignore storage quota errors
    }
    if (skipNextConvStorageWriteRef.current) {
      skipNextConvStorageWriteRef.current = false;
      return;
    }
    if (extensionMode && hasChromeStorage()) {
      void storageSet(CHROME_STORAGE_KEYS.CONVERSATIONS, conversations);
    }
  }, [conversations, isStreaming, extensionMode, hasLoadedExtStorage]);

  // Persist deleted conversation tombstones for cross-device Google Drive Sync
  useEffect(() => {
    if (!hasLoadedExtStorage) return;
    try {
      window.localStorage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify(conversationTombstones));
    } catch {
      // Ignore storage quota errors
    }
    if (skipNextTombstoneStorageWriteRef.current) {
      skipNextTombstoneStorageWriteRef.current = false;
      return;
    }
    if (extensionMode && hasChromeStorage()) {
      void storageSet(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES, conversationTombstones);
    }
  }, [conversationTombstones, extensionMode, hasLoadedExtStorage]);

  // Subscribe to Google Drive Sync status & remote updates + pull on tab visibility
  useEffect(() => {
    if (!extensionMode) return;
    let cancelled = false;

    const applyRemoteDriveUpdate = (
      remoteConvs?: unknown,
      remoteTombstones?: unknown,
      options?: { mergeWithLocal?: boolean }
    ) => {
      if (!hasLoadedExtStorageRef.current) return;
      let effectiveTombstones = tombstonesRef.current;
      if (remoteTombstones !== undefined) {
        const cleanedTombstones = sanitizeTombstones(remoteTombstones);
        if (options?.mergeWithLocal) {
          const mergedTombs: ConversationTombstones = { ...tombstonesRef.current };
          for (const [id, ts] of Object.entries(cleanedTombstones)) {
            if (!mergedTombs[id] || ts > mergedTombs[id]) {
              mergedTombs[id] = ts;
            }
          }
          effectiveTombstones = mergedTombs;
        } else {
          effectiveTombstones = cleanedTombstones;
        }
        if (JSON.stringify(effectiveTombstones) !== JSON.stringify(tombstonesRef.current)) {
          skipNextTombstoneStorageWriteRef.current = true;
          tombstonesRef.current = effectiveTombstones;
          setConversationTombstones(effectiveTombstones);
        }
      }

      if (remoteConvs !== undefined) {
        // Never clobber an active stream; when streaming ends, local persistence triggers a lossless merge
        if (isStreamingRef.current || activeStreamTargetRef.current) {
          return;
        }
        const sanitized = sanitizeConversations(remoteConvs);
        let nextConvs =
          sanitized ??
          (Array.isArray(remoteConvs) && remoteConvs.length === 0
            ? [createEmptyConversation()]
            : null);
        if (!nextConvs) return;

        // Multi-tab / cross-iframe safety: losslessly merge incoming storage snapshots with
        // in-memory state (respecting tombstones) so a stale background Gemini tab can NEVER
        // silently wipe out newer tiles created in the active tab!
        if (options?.mergeWithLocal) {
          const localById = new Map(conversationsRef.current.map((c) => [c.id, c]));
          const remoteById = new Map(nextConvs.map((c) => [c.id, c]));
          const allIds = new Set([...remoteById.keys(), ...localById.keys()]);
          const mergedList: Conversation[] = [];
          for (const id of allIds) {
            const localConv = localById.get(id);
            const remoteConv = remoteById.get(id);
            const candidate =
              localConv && remoteConv
                ? mergeConversations(localConv, remoteConv)
                : (remoteConv ?? localConv)!;
            const deletedAt = effectiveTombstones[id];
            if (deletedAt !== undefined && candidate.updatedAt <= deletedAt) {
              continue;
            }
            mergedList.push(candidate);
          }
          mergedList.sort((a, b) => b.updatedAt - a.updatedAt);
          nextConvs = mergedList.length > 0 ? mergedList : [createEmptyConversation()];
        }

        // Reconcile any duplicate conversations sharing the same geminiChatId (e.g. a
        // standalone sub-branch import colliding with the real multi-branch tree)
        const preReconcileUpdatedAtById = new Map(nextConvs.map((c) => [c.id, c.updatedAt]));
        const reconciled = reconcileDuplicateGeminiConversations(nextConvs);
        if (reconciled.changed) {
          nextConvs =
            reconciled.conversations.length > 0
              ? reconciled.conversations
              : [createEmptyConversation()];
          if (reconciled.removedConversationIds.length > 0) {
            const deletedAt = Date.now();
            const nextTombs: ConversationTombstones = { ...effectiveTombstones };
            for (const dupId of reconciled.removedConversationIds) {
              const removedUpdatedAt = preReconcileUpdatedAtById.get(dupId) ?? 0;
              const nextTs = Math.max(nextTombs[dupId] ?? 0, deletedAt, removedUpdatedAt + 1);
              if (nextTs > (nextTombs[dupId] ?? 0)) {
                nextTombs[dupId] = nextTs;
              }
            }
            effectiveTombstones = nextTombs;
            skipNextTombstoneStorageWriteRef.current = false;
            tombstonesRef.current = effectiveTombstones;
            setConversationTombstones(effectiveTombstones);
          }
        }

        if (JSON.stringify(nextConvs) === JSON.stringify(conversationsRef.current)) {
          return;
        }
        skipNextConvStorageWriteRef.current = !reconciled.changed;
        conversationsRef.current = nextConvs;
        setConversations(nextConvs);
        setActiveConversationId((prev) =>
          nextConvs.some((c) => c.id === prev) ? prev : nextConvs[0].id
        );
      }
    };

    let startupDriveTimeoutId: number | null = null;
    const markInitialDrivePullDone = () => {
      if (startupDriveTimeoutId !== null) {
        window.clearTimeout(startupDriveTimeoutId);
        startupDriveTimeoutId = null;
      }
      if (!cancelled && !hasCompletedInitialDrivePullRef.current) {
        hasCompletedInitialDrivePullRef.current = true;
        setHasCompletedInitialDrivePull(true);
      }
    };
    // Safe fallback timeout so offline or slow networks never block FOLIO_READY / UI
    startupDriveTimeoutId = window.setTimeout(markInitialDrivePullDone, 6000);

    void getGoogleDriveSyncStatus()
      .then((resp) => {
        if (cancelled) return;
        const state = resp?.state;
        if (state) {
          setDriveSyncState(state);
        }
        const shouldStartupPull =
          Boolean(state) &&
          (state.status === 'syncing' ||
            (state.status === 'idle' && Boolean(state.connectedEmail)));
        if (shouldStartupPull) {
          return triggerGoogleDriveSync({ interactive: false })
            .then((syncResp) => {
              if (!cancelled && syncResp?.state) {
                setDriveSyncState(syncResp.state);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {})
      .finally(markInitialDrivePullDone);

    const unsubscribe = subscribeToDriveSyncUpdates((update) => {
      if (cancelled) return;
      if (update.state) {
        setDriveSyncState(update.state);
      }
      applyRemoteDriveUpdate(update.conversations, update.tombstones, { mergeWithLocal: true });
    });

    // Mirror chrome.storage.onChanged in ALL extension frames (including Gemini overlay iframes)
    // so multiple open Gemini tabs stay losslessly synchronized instead of overwriting each other.
    const chromeApi = getChromeApi();
    const storageChangeListener = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string
    ) => {
      if (cancelled || areaName !== 'local') return;
      const convChange = changes[CHROME_STORAGE_KEYS.CONVERSATIONS];
      const tombChange = changes[CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES];
      if (convChange || tombChange) {
        applyRemoteDriveUpdate(convChange?.newValue, tombChange?.newValue, {
          mergeWithLocal: true,
        });
      }
    };
    try {
      chromeApi?.storage?.onChanged?.addListener(storageChangeListener);
    } catch {
      // Ignore invalidated extension context
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const status = driveSyncStateRef.current.status;
      if (status === 'disconnected' || status === 'syncing') return;
      const now = Date.now();
      if (now - lastVisibilitySyncRef.current < 15_000) return;
      lastVisibilitySyncRef.current = now;
      void triggerGoogleDriveSync({ interactive: false });
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      if (startupDriveTimeoutId !== null) {
        window.clearTimeout(startupDriveTimeoutId);
        startupDriveTimeoutId = null;
      }
      unsubscribe();
      try {
        chromeApi?.storage?.onChanged?.removeListener?.(storageChangeListener);
      } catch {
        // Ignore invalidated extension context
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [extensionMode]);

  const handleConnectDriveSync = useCallback(async (customClientId?: string) => {
    const resp = await connectGoogleDriveSync(customClientId);
    if (resp?.state) {
      setDriveSyncState(resp.state);
    }
  }, []);

  const handleDisconnectDriveSync = useCallback(async () => {
    const resp = await disconnectGoogleDriveSync();
    if (resp?.state) {
      setDriveSyncState(resp.state);
    }
  }, []);

  const handleTriggerDriveSync = useCallback(async (interactive = false) => {
    const resp = await triggerGoogleDriveSync({ interactive });
    if (resp?.state) {
      setDriveSyncState(resp.state);
    }
  }, []);

  const persistWebCloudConfig = useCallback(
    (nextConfig: CloudSyncConfig) => {
      cloudSyncConfigRef.current = nextConfig;
      setCloudSyncConfig(nextConfig);
      if (!extensionMode) {
        try {
          window.localStorage.setItem(CLOUD_SYNC_CONFIG_KEY, JSON.stringify(nextConfig));
        } catch {
          // Ignore storage quota errors
        }
      }
    },
    [extensionMode]
  );

  const persistWebCloudState = useCallback(
    (nextState: CloudSyncState) => {
      cloudSyncStateRef.current = nextState;
      setCloudSyncState(nextState);
      if (!extensionMode) {
        try {
          window.localStorage.setItem(CLOUD_SYNC_STATE_KEY, JSON.stringify(nextState));
        } catch {
          // Ignore storage quota errors
        }
      }
    },
    [extensionMode]
  );

  const offloadConversationsMedia = useCallback(
    async (config: CloudSyncConfig, list: Conversation[]): Promise<Conversation[]> => {
      return Promise.all(
        list.map(async (conversation) => {
          try {
            return await offloadConversationAttachments({ config, conversation });
          } catch {
            // Fall back to original conversation if a single attachment offload fails
            return conversation;
          }
        })
      );
    },
    []
  );

  const applyCloudSyncResult = useCallback(
    (remoteConvs: Conversation[], remoteTombstones: ConversationTombstones) => {
      if (isStreamingRef.current || activeStreamTargetRef.current) {
        return;
      }

      const cleanedTombstones = sanitizeTombstones(remoteTombstones);
      let effectiveTombstones: ConversationTombstones = { ...tombstonesRef.current };
      for (const [id, ts] of Object.entries(cleanedTombstones)) {
        if (!effectiveTombstones[id] || ts > effectiveTombstones[id]) {
          effectiveTombstones[id] = ts;
        }
      }

      const sanitizedRemote = sanitizeConversations(remoteConvs) ?? [];
      const localById = new Map(conversationsRef.current.map((c) => [c.id, c]));
      const remoteById = new Map(sanitizedRemote.map((c) => [c.id, c]));
      const allIds = new Set([...remoteById.keys(), ...localById.keys()]);
      const mergedList: Conversation[] = [];

      for (const id of allIds) {
        const localConv = localById.get(id);
        const remoteConv = remoteById.get(id);
        const candidate =
          localConv && remoteConv
            ? mergeConversations(localConv, remoteConv)
            : (remoteConv ?? localConv)!;
        const deletedAt = effectiveTombstones[id];
        if (deletedAt !== undefined && candidate.updatedAt <= deletedAt) {
          continue;
        }
        mergedList.push(candidate);
      }

      mergedList.sort((a, b) => b.updatedAt - a.updatedAt);
      let nextConvs: Conversation[] =
        mergedList.length > 0 ? mergedList : [createEmptyConversation()];

      const preReconcileUpdatedAtById = new Map(nextConvs.map((c) => [c.id, c.updatedAt]));
      const reconciled = reconcileDuplicateGeminiConversations(nextConvs);
      if (reconciled.changed) {
        nextConvs =
          reconciled.conversations.length > 0
            ? reconciled.conversations
            : [createEmptyConversation()];
        if (reconciled.removedConversationIds.length > 0) {
          const deletedAt = Date.now();
          const nextTombs: ConversationTombstones = { ...effectiveTombstones };
          for (const dupId of reconciled.removedConversationIds) {
            const removedUpdatedAt = preReconcileUpdatedAtById.get(dupId) ?? 0;
            const nextTs = Math.max(nextTombs[dupId] ?? 0, deletedAt, removedUpdatedAt + 1);
            if (nextTs > (nextTombs[dupId] ?? 0)) {
              nextTombs[dupId] = nextTs;
            }
          }
          effectiveTombstones = nextTombs;
        }
      }

      const tombsChanged =
        JSON.stringify(effectiveTombstones) !== JSON.stringify(tombstonesRef.current);
      const convsChanged =
        JSON.stringify(nextConvs) !== JSON.stringify(conversationsRef.current);

      if (tombsChanged || convsChanged) {
        skipNextCloudAutoSyncRef.current = true;
      }
      if (tombsChanged) {
        tombstonesRef.current = effectiveTombstones;
        setConversationTombstones(effectiveTombstones);
      }
      if (convsChanged) {
        conversationsRef.current = nextConvs;
        setConversations(nextConvs);
        setActiveConversationId((prev) =>
          nextConvs.some((c) => c.id === prev) ? prev : nextConvs[0].id
        );
      }
    },
    []
  );

  const runWebCloudSync = useCallback(
    async (configOverride?: CloudSyncConfig): Promise<void> => {
      if (extensionMode) return;
      if (cloudSyncInFlightRef.current) {
        return cloudSyncInFlightRef.current;
      }

      const config = configOverride ?? cloudSyncConfigRef.current;
      if (!config.enabled) return;

      const task = (async () => {
        persistWebCloudState({
          ...cloudSyncStateRef.current,
          status: 'syncing',
          apiBaseUrl: config.apiBaseUrl,
          lastError: undefined,
        });

        try {
          const preparedConversations = await offloadConversationsMedia(
            config,
            conversationsRef.current
          );
          const result = await syncWithCloud({
            config,
            localConversations: preparedConversations,
            localTombstones: tombstonesRef.current,
          });

          if (!cloudSyncConfigRef.current.enabled) {
            return;
          }

          applyCloudSyncResult(result.conversations, result.tombstones);
          persistWebCloudState({
            ...cloudSyncStateRef.current,
            status: 'idle',
            apiBaseUrl: config.apiBaseUrl,
            lastSyncedAt: result.syncedAt,
            lastError: undefined,
            pendingChanges: false,
          });
        } catch (err) {
          if (!cloudSyncConfigRef.current.enabled) {
            return;
          }
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Cloud-Synchronisierung fehlgeschlagen.';
          persistWebCloudState({
            ...cloudSyncStateRef.current,
            status: 'error',
            apiBaseUrl: config.apiBaseUrl,
            lastError: message,
          });
        }
      })().finally(() => {
        cloudSyncInFlightRef.current = null;
      });

      cloudSyncInFlightRef.current = task;
      return task;
    },
    [extensionMode, offloadConversationsMedia, applyCloudSyncResult, persistWebCloudState]
  );

  // Extension mode: load Cloudflare Sync status, mirror storage updates, and pull on mount/visibility
  useEffect(() => {
    if (!extensionMode) return;
    let cancelled = false;

    void getCloudSyncStatus()
      .then((resp) => {
        if (cancelled || !resp) return;
        if (resp.config) {
          cloudSyncConfigRef.current = resp.config;
          setCloudSyncConfig(resp.config);
        }
        if (resp.state) {
          cloudSyncStateRef.current = resp.state;
          setCloudSyncState(resp.state);
        }
        if (resp.config?.enabled && resp.state?.status !== 'disconnected') {
          return triggerCloudSync()
            .then((syncResp) => {
              if (cancelled || !syncResp) return;
              if (syncResp.config) {
                cloudSyncConfigRef.current = syncResp.config;
                setCloudSyncConfig(syncResp.config);
              }
              if (syncResp.state) {
                cloudSyncStateRef.current = syncResp.state;
                setCloudSyncState(syncResp.state);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});

    const chromeApi = getChromeApi();
    const cloudStorageListener = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string
    ) => {
      if (cancelled || areaName !== 'local') return;
      const configChange = changes[CHROME_STORAGE_KEYS.CLOUD_SYNC_CONFIG];
      if (configChange) {
        const nextConfig =
          configChange.newValue !== undefined
            ? sanitizeCloudSyncConfig(configChange.newValue)
            : DEFAULT_CLOUD_SYNC_CONFIG;
        cloudSyncConfigRef.current = nextConfig;
        setCloudSyncConfig(nextConfig);
      }
      const stateChange = changes[CHROME_STORAGE_KEYS.CLOUD_SYNC_STATE];
      if (stateChange) {
        const nextState =
          stateChange.newValue !== undefined
            ? sanitizeCloudSyncState(stateChange.newValue, cloudSyncConfigRef.current, false)
            : DEFAULT_CLOUD_SYNC_STATE;
        cloudSyncStateRef.current = nextState;
        setCloudSyncState(nextState);
      }
    };
    try {
      chromeApi?.storage?.onChanged?.addListener(cloudStorageListener);
    } catch {
      // Ignore invalidated extension context
    }

    const handleCloudVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (
        !cloudSyncConfigRef.current.enabled ||
        cloudSyncStateRef.current.status === 'disconnected' ||
        cloudSyncStateRef.current.status === 'syncing'
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastCloudVisibilitySyncRef.current < 15_000) return;
      lastCloudVisibilitySyncRef.current = now;
      void triggerCloudSync()
        .then((syncResp) => {
          if (cancelled || !syncResp) return;
          if (syncResp.config) {
            cloudSyncConfigRef.current = syncResp.config;
            setCloudSyncConfig(syncResp.config);
          }
          if (syncResp.state) {
            cloudSyncStateRef.current = syncResp.state;
            setCloudSyncState(syncResp.state);
          }
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', handleCloudVisibilityChange);

    return () => {
      cancelled = true;
      try {
        chromeApi?.storage?.onChanged?.removeListener?.(cloudStorageListener);
      } catch {
        // Ignore invalidated extension context
      }
      document.removeEventListener('visibilitychange', handleCloudVisibilityChange);
    };
  }, [extensionMode]);

  // Standalone web mode: 2.5s debounced auto-sync when local conversations or tombstones change
  useEffect(() => {
    if (!hasMountedWebCloudDebounceRef.current) {
      hasMountedWebCloudDebounceRef.current = true;
      return;
    }

    if (skipNextCloudAutoSyncRef.current) {
      skipNextCloudAutoSyncRef.current = false;
      return;
    }

    if (
      extensionMode ||
      isStreaming ||
      !cloudSyncConfigRef.current.enabled ||
      cloudSyncStateRef.current.status === 'disconnected'
    ) {
      return;
    }

    if (cloudAutoSyncTimerRef.current !== null) {
      window.clearTimeout(cloudAutoSyncTimerRef.current);
    }

    cloudAutoSyncTimerRef.current = window.setTimeout(() => {
      cloudAutoSyncTimerRef.current = null;
      void runWebCloudSync();
    }, 2500);

    return () => {
      if (cloudAutoSyncTimerRef.current !== null) {
        window.clearTimeout(cloudAutoSyncTimerRef.current);
        cloudAutoSyncTimerRef.current = null;
      }
    };
  }, [conversations, conversationTombstones, isStreaming, extensionMode, runWebCloudSync]);

  // Standalone web mode: initial mount pull & 15s-cooldown tab-visibility sync pull
  useEffect(() => {
    if (extensionMode) return;

    if (cloudSyncConfigRef.current.enabled && cloudSyncStateRef.current.status !== 'disconnected') {
      void runWebCloudSync();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (
        !cloudSyncConfigRef.current.enabled ||
        cloudSyncStateRef.current.status === 'disconnected' ||
        cloudSyncStateRef.current.status === 'syncing'
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastCloudVisibilitySyncRef.current < 15_000) return;
      lastCloudVisibilitySyncRef.current = now;
      void runWebCloudSync();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [extensionMode, runWebCloudSync]);

  const handleSaveCloudConfig = useCallback(
    async (nextConfig: CloudSyncConfig) => {
      if (extensionMode) {
        const resp = await saveCloudSyncConfig(nextConfig);
        if (resp?.config) {
          cloudSyncConfigRef.current = resp.config;
          setCloudSyncConfig(resp.config);
        }
        if (resp?.state) {
          cloudSyncStateRef.current = resp.state;
          setCloudSyncState(resp.state);
        }
        return;
      }

      const apiBaseUrl = normalizeApiBaseUrl(nextConfig.apiBaseUrl);
      const apiToken = nextConfig.apiToken?.trim() || undefined;
      const normalizedConfig: CloudSyncConfig = {
        apiBaseUrl,
        ...(apiToken ? { apiToken } : {}),
        enabled: true,
      };

      let health;
      try {
        health = await checkCloudHealth(normalizedConfig);
      } catch (err) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Verbindung zum Cloud-Worker fehlgeschlagen.';
        persistWebCloudState({
          ...cloudSyncStateRef.current,
          status: 'error',
          apiBaseUrl,
          lastError: message,
        });
        throw err instanceof Error ? err : new Error(message);
      }

      if (!health.ok || !health.authenticated) {
        const message = !health.ok
          ? 'Cloud-Worker ist nicht erreichbar oder nicht bereit.'
          : 'Authentifizierung beim Cloud-Worker fehlgeschlagen.';
        persistWebCloudState({
          ...cloudSyncStateRef.current,
          status: 'error',
          apiBaseUrl,
          lastError: message,
        });
        throw new Error(message);
      }

      persistWebCloudConfig(normalizedConfig);
      persistWebCloudState({
        ...cloudSyncStateRef.current,
        status: 'idle',
        apiBaseUrl,
        authMethod: health.authMethod,
        userEmail: health.userEmail,
        lastError: undefined,
      });

      await runWebCloudSync(normalizedConfig);
    },
    [extensionMode, persistWebCloudConfig, persistWebCloudState, runWebCloudSync]
  );

  const handleDisconnectCloudSync = useCallback(async () => {
    if (extensionMode) {
      const resp = await disconnectCloudSync();
      if (resp?.config) {
        cloudSyncConfigRef.current = resp.config;
        setCloudSyncConfig(resp.config);
      }
      if (resp?.state) {
        cloudSyncStateRef.current = resp.state;
        setCloudSyncState(resp.state);
      }
      return;
    }

    if (cloudAutoSyncTimerRef.current !== null) {
      window.clearTimeout(cloudAutoSyncTimerRef.current);
      cloudAutoSyncTimerRef.current = null;
    }
    const apiBaseUrl = cloudSyncConfigRef.current.apiBaseUrl;
    persistWebCloudConfig({
      apiBaseUrl,
      enabled: false,
    });
    persistWebCloudState({
      status: 'disconnected',
      apiBaseUrl,
    });
  }, [extensionMode, persistWebCloudConfig, persistWebCloudState]);

  const handleCloudSyncNow = useCallback(async () => {
    if (extensionMode) {
      const resp = await triggerCloudSync();
      if (resp?.config) {
        cloudSyncConfigRef.current = resp.config;
        setCloudSyncConfig(resp.config);
      }
      if (resp?.state) {
        cloudSyncStateRef.current = resp.state;
        setCloudSyncState(resp.state);
      }
      return;
    }

    await runWebCloudSync();
  }, [extensionMode, runWebCloudSync]);

  const handleMigrateLocalToCloud = useCallback(async (): Promise<CloudImportResult | null> => {
    if (extensionMode) {
      const resp = await migrateLocalToCloud();
      if (resp?.config) {
        cloudSyncConfigRef.current = resp.config;
        setCloudSyncConfig(resp.config);
      }
      if (resp?.state) {
        cloudSyncStateRef.current = resp.state;
        setCloudSyncState(resp.state);
      }
      return resp?.result ?? null;
    }

    const config = cloudSyncConfigRef.current;
    if (!config.enabled) return null;

    persistWebCloudState({
      ...cloudSyncStateRef.current,
      status: 'syncing',
      apiBaseUrl: config.apiBaseUrl,
      lastError: undefined,
    });

    try {
      const preparedConversations = await offloadConversationsMedia(
        config,
        conversationsRef.current
      );
      const result = await importToCloud({
        config,
        conversations: preparedConversations,
        tombstones: tombstonesRef.current,
      });

      if (!cloudSyncConfigRef.current.enabled) {
        return null;
      }

      persistWebCloudState({
        ...cloudSyncStateRef.current,
        status: 'idle',
        apiBaseUrl: config.apiBaseUrl,
        migratedAt: result.syncedAt,
        lastSyncedAt: result.syncedAt,
        lastError: undefined,
        pendingChanges: false,
      });
      return result;
    } catch (err) {
      if (cloudSyncConfigRef.current.enabled) {
        const message =
          err instanceof Error && err.message ? err.message : 'Migration fehlgeschlagen.';
        persistWebCloudState({
          ...cloudSyncStateRef.current,
          status: 'error',
          apiBaseUrl: config.apiBaseUrl,
          lastError: message,
        });
      }
      return null;
    }
  }, [extensionMode, offloadConversationsMedia, persistWebCloudState]);

  const activeConversation = useMemo(() => {
    return (
      conversations.find((c) => c.id === activeConversationId) ??
      conversations[0] ??
      createEmptyConversation()
    );
  }, [conversations, activeConversationId]);

  const activeContextMode: ContextMode = activeConversation.contextMode ?? 'compact';

  const updateConversationById = useCallback(
    (convId: string, updater: (conv: Conversation) => Conversation) => {
      setConversations((prev) => prev.map((c) => (c.id === convId ? updater(c) : c)));
    },
    []
  );

  // Subscribe to Gemini content script bridge in extension mode
  useEffect(() => {
    if (!extensionMode) return;

    const unsubscribe = subscribeToGeminiContent((msg) => {
      switch (msg.type) {
        case 'GEMINI_RESUME_STREAM': {
          activeStreamTargetRef.current = {
            convId: msg.convId,
            userNodeId: msg.userNodeId,
            nodeId: msg.assistantNodeId,
            requestId: msg.requestId,
          };
          accumulatedRef.current = '';
          isStreamingRef.current = true;
          setActiveConversationId(msg.convId);
          setIsStreaming(true);
          setStreamingNodeId(msg.assistantNodeId);
          setStreamingText('');
          setStreamingPhase('thinking');
          setGeminiStatusText('Neuer Gemini-Branch…');
          break;
        }

        case 'GEMINI_DELETE_STATUS': {
          if (msg.done) {
            const statusMsg =
              msg.deletedCount === msg.totalCount && msg.deletedCount > 0
                ? `${msg.deletedCount} Gemini-${msg.deletedCount === 1 ? 'Chat' : 'Chats'} gelöscht`
                : msg.deletedCount > 0
                  ? `${msg.deletedCount}/${msg.totalCount} Gemini-Chats gelöscht`
                  : msg.totalCount > 0
                    ? 'Gemini-Chat nicht in Sidebar gefunden'
                    : null;
            showTransientStatus(statusMsg, 3200);
          } else {
            setGeminiStatusText(
              `Lösche Gemini-Chats (${msg.deletedCount}/${msg.totalCount})…`
            );
          }
          break;
        }

        case 'GEMINI_CONTEXT_SYNC': {
          if (activeStreamTargetRef.current) return;
          if (!hasLoadedExtStorageRef.current || !hasCompletedInitialDrivePullRef.current) {
            pendingSyncChatRef.current = msg.chat;
            return;
          }
          const synced = syncScrapedGeminiChat(conversationsRef.current, msg.chat);
          if (synced.status === 'matched' || synced.status === 'imported') {
            conversationsRef.current = synced.conversations;
            setConversations(synced.conversations);
            if (synced.activeConversationId) {
              setActiveConversationId(synced.activeConversationId);
            }
            showTransientStatus(
              synced.status === 'imported' ? 'Gemini-Chat importiert' : 'Mit Gemini synchronisiert',
              2600
            );
          }
          break;
        }

        case 'GEMINI_STREAM_STOPPED': {
          const stoppedTarget = lastStoppedTargetRef.current;
          if (
            stoppedTarget &&
            msg.geminiChatId &&
            (!msg.requestId || stoppedTarget.requestId === msg.requestId)
          ) {
            const nodeIds = [stoppedTarget.userNodeId, stoppedTarget.nodeId].filter(
              (id): id is string => Boolean(id)
            );
            const chatId = msg.geminiChatId;
            const chatUrl = msg.geminiChatUrl;
            updateConversationById(stoppedTarget.convId, (c) =>
              attachGeminiChatIdToNodes(c, nodeIds, chatId, chatUrl)
            );
            lastStoppedTargetRef.current = null;
          }
          break;
        }

        case 'GEMINI_STREAM_STATUS': {
          const target = activeStreamTargetRef.current;
          if (!target || target.requestId !== msg.requestId) return;
          if (msg.status === 'creating_branch') {
            setGeminiStatusText('Neuer Gemini-Branch…');
            setStreamingPhase('thinking');
          } else if (msg.status === 'navigating') {
            setGeminiStatusText('Wechsle Gemini-Chat…');
            setStreamingPhase('thinking');
          } else if (msg.status === 'sending') {
            setGeminiStatusText('Sende an Gemini…');
            setStreamingPhase('thinking');
          } else if (msg.status === 'thinking') {
            setGeminiStatusText('Gemini denkt nach…');
            setStreamingPhase('thinking');
          } else if (msg.status === 'streaming') {
            setGeminiStatusText('Empfange von Gemini…');
            setStreamingPhase('streaming');
          }
          break;
        }

        case 'GEMINI_STREAM_CHUNK': {
          const target = activeStreamTargetRef.current;
          if (!target || target.requestId !== msg.requestId) return;
          accumulatedRef.current = msg.text;
          setStreamingText(msg.text);
          setStreamingPhase('streaming');

          if (msg.geminiChatId) {
            const nodeIds = [target.userNodeId, target.nodeId].filter(
              (id): id is string => Boolean(id)
            );
            const chatId = msg.geminiChatId;
            updateConversationById(target.convId, (c) => {
              if (collectLinkedGeminiChatIds(c).includes(chatId) && c.nodes[target.nodeId]?.geminiChatId === chatId) {
                return c;
              }
              return attachGeminiChatIdToNodes(c, nodeIds, chatId);
            });
          }
          break;
        }

        case 'GEMINI_STREAM_DONE': {
          const target = activeStreamTargetRef.current;
          if (!target || target.requestId !== msg.requestId) return;
          const finalContent = msg.finalText || accumulatedRef.current;
          const nodeIds = [target.userNodeId, target.nodeId].filter(
            (id): id is string => Boolean(id)
          );

          updateConversationById(target.convId, (c) => {
            let next = updateNode(c, target.nodeId, {
              content: finalContent || '*(Keine Antwort von Gemini erhalten)*',
              tokenCount: estimateTokens(finalContent),
              error: finalContent.trim() ? undefined : 'Es wurde keine Antwort von Gemini empfangen.',
            });
            if (msg.geminiChatId) {
              next = attachGeminiChatIdToNodes(next, nodeIds, msg.geminiChatId, msg.geminiChatUrl);
            }
            return next;
          });

          activeStreamTargetRef.current = null;
          accumulatedRef.current = '';
          isStreamingRef.current = false;
          setStreamingText('');
          setIsStreaming(false);
          setStreamingNodeId(null);
          setGeminiStatusText(null);
          break;
        }

        case 'GEMINI_STREAM_ERROR': {
          const target = activeStreamTargetRef.current;
          if (!target || target.requestId !== msg.requestId) return;
          const nodeIds = [target.userNodeId, target.nodeId].filter(
            (id): id is string => Boolean(id)
          );
          updateConversationById(target.convId, (c) => {
            let next = updateNode(c, target.nodeId, {
              content: msg.partialText ?? accumulatedRef.current,
              error: msg.error,
            });
            if (msg.geminiChatId) {
              next = attachGeminiChatIdToNodes(next, nodeIds, msg.geminiChatId);
            }
            return next;
          });
          activeStreamTargetRef.current = null;
          accumulatedRef.current = '';
          isStreamingRef.current = false;
          setStreamingText('');
          setIsStreaming(false);
          setStreamingNodeId(null);
          setGeminiStatusText(null);
          break;
        }

        case 'GEMINI_DICTATION_STATE': {
          setIsDictating(msg.active);
          if (msg.error) {
            showTransientStatus(msg.error, 4000);
          }
          break;
        }

        case 'GEMINI_DICTATION_TEXT': {
          dictationSeqRef.current += 1;
          setDictationUpdate({ text: msg.text, seq: dictationSeqRef.current });
          break;
        }

        case 'GEMINI_UI_STATE': {
          setGeminiUiState(msg.state);
          break;
        }

        case 'GEMINI_TTS_STATE': {
          if (!msg.playing && msg.error && typeof window !== 'undefined' && 'speechSynthesis' in window) {
            // Seamless Web Speech fallback if Gemini's native TTS button isn't present on this turn
            const node = conversationsRef.current
              .flatMap((c) => Object.values(c.nodes))
              .find((n) => n.id === msg.nodeId);
            const plain = (node?.content ?? '')
              .replace(/```[\s\S]*?```/g, '')
              .replace(/[#*_`>\[\]()]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (plain) {
              window.speechSynthesis.cancel();
              const utter = new SpeechSynthesisUtterance(plain.slice(0, 4000));
              utter.lang = 'de-DE';
              utter.onend = () => setSpeakingNodeId((prev) => (prev === msg.nodeId ? null : prev));
              utter.onerror = () => setSpeakingNodeId((prev) => (prev === msg.nodeId ? null : prev));
              setSpeakingNodeId(msg.nodeId);
              window.speechSynthesis.speak(utter);
              break;
            }
          }
          setSpeakingNodeId(msg.playing ? msg.nodeId : null);
          if (msg.error) {
            showTransientStatus(msg.error, 3500);
          }
          break;
        }

        case 'GEMINI_ACTION_STATUS': {
          showTransientStatus(msg.message, 3400);
          break;
        }
      }
    });

    return unsubscribe;
  }, [extensionMode, showTransientStatus, updateConversationById]);

  // Signal FOLIO_READY only AFTER chrome.storage.local has hydrated AND any startup Drive pull
  // has settled (with a 6s fallback timeout) so initial GEMINI_CONTEXT_SYNC matches against
  // synced multi-branch trees instead of importing sub-branches as duplicate top-level chats.
  useEffect(() => {
    if (!extensionMode || !hasLoadedExtStorage || !hasCompletedInitialDrivePull) return;
    if (pendingSyncChatRef.current && !activeStreamTargetRef.current) {
      const synced = syncScrapedGeminiChat(conversationsRef.current, pendingSyncChatRef.current);
      pendingSyncChatRef.current = null;
      if (synced.status === 'matched' || synced.status === 'imported') {
        conversationsRef.current = synced.conversations;
        setConversations(synced.conversations);
        if (synced.activeConversationId) {
          setActiveConversationId(synced.activeConversationId);
        }
        showTransientStatus(
          synced.status === 'imported' ? 'Gemini-Chat importiert' : 'Mit Gemini synchronisiert',
          2600
        );
      }
    }
    notifyFolioReady();
  }, [extensionMode, hasLoadedExtStorage, hasCompletedInitialDrivePull, showTransientStatus]);

  const handleToggleDictation = useCallback(() => {
    if (extensionMode) {
      const nextActive = !isDictating;
      setIsDictating(nextActive);
      toggleGeminiDictationBridge(nextActive);
      return;
    }

    // Standalone web fallback using Web Speech API when outside Chrome extension
    if (isDictating) {
      webSpeechRecRef.current?.stop();
      webSpeechRecRef.current = null;
      setIsDictating(false);
      return;
    }

    const SpeechRec = (
      window as unknown as {
        SpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          continuous: boolean;
          onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
          stop: () => void;
        };
        webkitSpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          continuous: boolean;
          onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
          stop: () => void;
        };
      }
    ).SpeechRecognition ??
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => {
            lang: string;
            interimResults: boolean;
            continuous: boolean;
            onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
            onerror: (() => void) | null;
            onend: (() => void) | null;
            start: () => void;
            stop: () => void;
          };
        }
      ).webkitSpeechRecognition;

    if (!SpeechRec) {
      showTransientStatus('Spracherkennung wird in diesem Browser nicht unterstützt.', 3500);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'de-DE';
    rec.interimResults = true;
    rec.continuous = true;
    rec.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0]?.transcript ?? '';
      }
      if (transcript.trim()) {
        dictationSeqRef.current += 1;
        setDictationUpdate({ text: transcript.trim(), seq: dictationSeqRef.current });
      }
    };
    rec.onerror = () => {
      setIsDictating(false);
      webSpeechRecRef.current = null;
    };
    rec.onend = () => {
      setIsDictating(false);
      webSpeechRecRef.current = null;
    };
    webSpeechRecRef.current = rec;
    setIsDictating(true);
    try {
      rec.start();
    } catch {
      webSpeechRecRef.current = null;
      setIsDictating(false);
    }
  }, [extensionMode, isDictating, showTransientStatus]);

  const stopStreaming = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const target = activeStreamTargetRef.current;
    if (extensionMode && target?.requestId) {
      stopGeminiGeneration(target.requestId);
    }
    if (target) {
      lastStoppedTargetRef.current = target;
      const partial = accumulatedRef.current;
      updateConversationById(target.convId, (c) =>
        updateNode(c, target.nodeId, {
          content: partial || '*(Generierung vom Nutzer gestoppt)*',
        })
      );
      activeStreamTargetRef.current = null;
    }
    accumulatedRef.current = '';
    isStreamingRef.current = false;
    setStreamingText('');
    setIsStreaming(false);
    setStreamingNodeId(null);
    setGeminiStatusText(null);
  }, [extensionMode, updateConversationById]);

  const streamGeminiReply = useCallback(
    async (
      convId: string,
      history: Array<{ role: 'user' | 'model'; text: string }>,
      branchContextSummary: string | undefined,
      userMessage: string,
      assistantNodeId: string,
      presetId: IntelligencePresetId,
      attachments?: ChatAttachment[]
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeStreamTargetRef.current = { convId, nodeId: assistantNodeId };
      accumulatedRef.current = '';
      isStreamingRef.current = true;

      const preset = resolveIntelligencePreset(presetId);

      setIsStreaming(true);
      setStreamingNodeId(assistantNodeId);
      setStreamingText('');
      setStreamingPhase(preset.thinkingLevel === 'MINIMAL' ? 'streaming' : 'thinking');

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            history,
            branchContextSummary,
            message: userMessage,
            attachments: attachments?.map((a) => ({
              name: a.name,
              mimeType: a.mimeType,
              dataUrl: a.dataUrl,
            })),
            model: preset.model,
            thinkingLevel: preset.thinkingLevel,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let errMsg = `Fehler beim Abrufen der Antwort (HTTP ${response.status}).`;
          try {
            const errBody = (await response.json()) as { error?: string };
            if (errBody.error) errMsg = errBody.error;
          } catch {
            // Keep fallback message
          }
          updateConversationById(convId, (c) =>
            updateNode(c, assistantNodeId, { error: errMsg })
          );
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          updateConversationById(convId, (c) =>
            updateNode(c, assistantNodeId, {
              error: 'Streaming-Verbindung konnte nicht geöffnet werden.',
            })
          );
          return;
        }

        const decoder = new TextDecoder();
        let buffer = '';
        let receivedError = false;
        let usedFallback = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() ?? '';

          for (const rawEvent of events) {
            const line = rawEvent.split(/\r?\n/).find((l) => l.startsWith('data:'));
            if (!line) continue;

            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;

            try {
              const payload = JSON.parse(payloadStr) as {
                status?: string;
                text?: string;
                error?: string;
                done?: boolean;
                fallback?: boolean;
              };

              if (payload.fallback) {
                usedFallback = true;
                setStreamingPhase('streaming');
              } else if (payload.status === 'streaming') {
                setStreamingPhase('streaming');
              }

              if (payload.error) {
                receivedError = true;
                updateConversationById(convId, (c) =>
                  updateNode(c, assistantNodeId, {
                    content: accumulatedRef.current,
                    error: payload.error,
                  })
                );
                return;
              }

              if (payload.text) {
                if (!accumulatedRef.current) {
                  setStreamingPhase('streaming');
                }
                accumulatedRef.current += payload.text;
                setStreamingText(accumulatedRef.current);
              }
            } catch {
              // Ignore malformed partial SSE frames
            }
          }
        }

        if (!receivedError) {
          const finalContent = accumulatedRef.current;
          if (!finalContent.trim()) {
            updateConversationById(convId, (c) =>
              updateNode(c, assistantNodeId, {
                content: '',
                error:
                  'Es wurde keine Antwort empfangen. Bitte versuche es erneut oder wechsle auf „Sofort (Flash Lite)“.',
              })
            );
          } else {
            updateConversationById(convId, (c) =>
              updateNode(c, assistantNodeId, {
                content: finalContent,
                tokenCount: estimateTokens(finalContent),
                error: undefined,
                ...(usedFallback
                  ? { model: 'gemini-3.1-flash-lite', presetId: 'flash-lite-smart' }
                  : {}),
              })
            );
          }
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          if (activeStreamTargetRef.current?.nodeId === assistantNodeId) {
            const partial = accumulatedRef.current;
            updateConversationById(convId, (c) =>
              updateNode(c, assistantNodeId, {
                content: partial || '*(Generierung vom Nutzer gestoppt)*',
              })
            );
          }
        } else if (abortControllerRef.current === controller) {
          updateConversationById(convId, (c) =>
            updateNode(c, assistantNodeId, {
              content: accumulatedRef.current,
              error:
                'Verbindung zum Server fehlgeschlagen. Bitte prüfe deine Netzwerkverbindung und versuche es erneut.',
            })
          );
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          activeStreamTargetRef.current = null;
          accumulatedRef.current = '';
          isStreamingRef.current = false;
          setStreamingText('');
          setIsStreaming(false);
          setStreamingNodeId(null);
        }
      }
    },
    [updateConversationById]
  );

  const handleSendMessage = useCallback(
    (
      content: string,
      options?: {
        parentId?: string | null;
        branchLabel?: string;
        sourceQuote?: string;
        inlineQuote?: string;
        isBranchStart?: boolean;
        includeSummary?: boolean;
        preferNativeFollowUpChip?: boolean;
        attachments?: ChatAttachment[];
      }
    ) => {
      const trimmed = content.trim();
      const attachments = options?.attachments ?? [];
      if (
        (!trimmed && attachments.length === 0) ||
        isStreaming ||
        isStreamingRef.current ||
        activeStreamTargetRef.current
      ) {
        return;
      }

      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return;

      const effectiveParentId =
        options && 'parentId' in options
          ? (options.parentId ?? null)
          : currentConv.activeNodeId;

      const preset = resolveIntelligencePreset(currentConv.presetId, currentConv.model);
      const ctxMode: ContextMode = currentConv.contextMode ?? 'compact';
      const isExplicitBranch = Boolean(options?.isBranchStart || options?.sourceQuote);
      const includeSummary = options?.includeSummary !== false;
      const cleanedInlineQuote = !isExplicitBranch ? options?.inlineQuote?.trim() : undefined;
      const displayContent =
        trimmed ||
        (attachments.length === 1
          ? `Anhang: ${attachments[0].name}`
          : `${attachments.length} Anhänge`);
      const effectiveUserText = cleanedInlineQuote
        ? `> „${cleanedInlineQuote}“\n\n${displayContent}`
        : displayContent;

      // Determine whether this turn continues an existing native Gemini chat or starts a brand-new branch chat
      const branchTarget = resolveGeminiBranchTarget(
        currentConv,
        effectiveParentId,
        isExplicitBranch
      );

      // Build token-efficient smart branch context BEFORE adding the new turn
      const smartContext = buildSmartBranchContext(currentConv, effectiveParentId, {
        mode: ctxMode,
        isStartingNewBranch: isExplicitBranch || branchTarget.isNewBranch,
        sourceQuote: options?.sourceQuote,
        nextUserMessage: effectiveUserText,
      });

      // 1. Add user node under effectiveParentId
      const userStep = addNode(currentConv, {
        parentId: effectiveParentId,
        role: 'user',
        content: effectiveUserText,
        tokenCount: estimateTokens(effectiveUserText),
        branchLabel: options?.branchLabel,
        sourceQuote: options?.sourceQuote,
        isBranchStart: options?.isBranchStart,
        attachments: attachments.length > 0 ? attachments : undefined,
      });

      // 2. Add placeholder assistant node as child of user node
      const modelStep = addNode(userStep.conversation, {
        parentId: userStep.node.id,
        role: 'model',
        content: '',
        ...(extensionMode
          ? { geminiModelLabel: activeExtensionModelLabelRef.current }
          : { model: preset.model, presetId: preset.id }),
        createdAt: userStep.node.createdAt + 1,
      });

      // Pre-link existing Gemini chat ID if continuing an existing branch
      const nextConv =
        !branchTarget.isNewBranch && branchTarget.targetGeminiChatId
          ? attachGeminiChatIdToNodes(
              modelStep.conversation,
              [userStep.node.id, modelStep.node.id],
              branchTarget.targetGeminiChatId
            )
          : modelStep.conversation;

      const nextConversations = conversationsRef.current.map((c) =>
        c.id === currentConv.id ? nextConv : c
      );
      conversationsRef.current = nextConversations;
      setConversations(nextConversations);
      setBranchParentId(null);
      setBranchQuote(undefined);
      setInlineQuote(null);
      setDraftBranch(null);
      if (viewMode === 'graph') {
        setInspectedNodeId(modelStep.node.id);
      }

      if (extensionMode) {
        // Persist immediately BEFORE sending so a hard navigation to /app never loses the new branch nodes
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextConversations));
        } catch {
          // Ignore quota errors
        }

        const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const promptText =
          !trimmed && attachments.length > 0 && !branchTarget.isNewBranch
            ? ''
            : formatBranchPromptForGemini(smartContext, trimmed ? effectiveUserText : '', {
                isNewBranch: branchTarget.isNewBranch,
                sourceQuote: options?.sourceQuote,
                branchLabel: options?.branchLabel,
                includeSummary,
              });

        activeStreamTargetRef.current = {
          convId: currentConv.id,
          userNodeId: userStep.node.id,
          nodeId: modelStep.node.id,
          requestId,
        };
        accumulatedRef.current = '';
        isStreamingRef.current = true;
        setIsStreaming(true);
        setStreamingNodeId(modelStep.node.id);
        setStreamingText('');
        setStreamingPhase('thinking');

        const dispatchToGemini = () =>
          sendPromptThroughGemini({
            requestId,
            targetGeminiChatId: branchTarget.targetGeminiChatId,
            isNewBranch: branchTarget.isNewBranch,
            promptText,
            preferNativeFollowUpChip: options?.preferNativeFollowUpChip,
            attachments:
              attachments.length > 0
                ? attachments.map((a) => ({
                    name: a.name,
                    mimeType: a.mimeType,
                    dataUrl: a.dataUrl,
                  }))
                : undefined,
            convId: currentConv.id,
            userNodeId: userStep.node.id,
            assistantNodeId: modelStep.node.id,
          });

        if (hasChromeStorage()) {
          void storageSet(CHROME_STORAGE_KEYS.CONVERSATIONS, nextConversations).finally(
            dispatchToGemini
          );
        } else {
          dispatchToGemini();
        }
        return;
      }

      const apiMessage =
        (ctxMode === 'full' || !includeSummary) && options?.sourceQuote
          ? `Bezug auf diese Textstelle:\n> "${options.sourceQuote}"\n\n${effectiveUserText}`
          : effectiveUserText;

      const effectiveHistory =
        branchTarget.isNewBranch && !includeSummary ? [] : smartContext.history;
      const effectiveSummary =
        branchTarget.isNewBranch && !includeSummary
          ? undefined
          : smartContext.branchContextSummary;

      void streamGeminiReply(
        currentConv.id,
        effectiveHistory,
        effectiveSummary,
        apiMessage,
        modelStep.node.id,
        preset.id,
        attachments.length > 0 ? attachments : undefined
      );
    },
    [activeConversation.id, extensionMode, isStreaming, streamGeminiReply, viewMode]
  );

  const handleRetryNode = useCallback(
    (errorModelNodeId: string, mode: RegenerateMode = 'refresh') => {
      if (isStreaming || isStreamingRef.current || activeStreamTargetRef.current) return;
      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return;

      const modelNode = currentConv.nodes[errorModelNodeId];
      if (!modelNode || !modelNode.parentId) return;
      const userNode = currentConv.nodes[modelNode.parentId];
      if (!userNode) return;

      const preset = resolveIntelligencePreset(currentConv.presetId, currentConv.model);
      const ctxMode: ContextMode = currentConv.contextMode ?? 'compact';
      const isBranchRetry = Boolean(userNode.isBranchStart || userNode.sourceQuote || !userNode.geminiChatId);
      const smartContext = buildSmartBranchContext(currentConv, userNode.parentId, {
        mode: ctxMode,
        isStartingNewBranch: isBranchRetry,
        sourceQuote: userNode.sourceQuote,
        nextUserMessage: userNode.content,
      });

      updateConversationById(currentConv.id, (c) =>
        updateNode(c, errorModelNodeId, {
          content: '',
          error: undefined,
          ...(extensionMode
            ? {
                geminiModelLabel: activeExtensionModelLabelRef.current,
                model: undefined,
                presetId: undefined,
              }
            : { model: preset.model, presetId: preset.id }),
        })
      );

      if (extensionMode) {
        const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const targetGeminiChatId =
          modelNode.geminiChatId ??
          userNode.geminiChatId ??
          findBranchGeminiChatId(currentConv, userNode.id);
        const pathToModel = getPathToNode(currentConv, errorModelNodeId);
        const modelTurnsInChat = pathToModel.filter(
          (n) => n.role === 'model' && (!targetGeminiChatId || n.geminiChatId === targetGeminiChatId)
        );
        const userTurnsInChat = pathToModel.filter(
          (n) => n.role === 'user' && (!targetGeminiChatId || n.geminiChatId === targetGeminiChatId)
        );
        const modelTurnIndex = Math.max(
          0,
          modelTurnsInChat.findIndex((n) => n.id === errorModelNodeId)
        );
        const userTurnIndex = Math.max(
          0,
          userTurnsInChat.findIndex((n) => n.id === userNode.id)
        );
        const isNewBranch = !targetGeminiChatId;
        const promptText = formatBranchPromptForGemini(smartContext, userNode.content, {
          isNewBranch,
          sourceQuote: userNode.sourceQuote,
          branchLabel: userNode.branchLabel,
        });

        activeStreamTargetRef.current = {
          convId: currentConv.id,
          userNodeId: userNode.id,
          nodeId: errorModelNodeId,
          requestId,
        };
        accumulatedRef.current = '';
        isStreamingRef.current = true;
        setIsStreaming(true);
        setStreamingNodeId(errorModelNodeId);
        setStreamingText('');
        setStreamingPhase('thinking');

        if (targetGeminiChatId) {
          // Use Gemini's native Redo/Regenerate button ("Wiederholen" / "Länger" / "Kürzer") — NEVER send a duplicate prompt!
          regenerateGeminiResponseNative({
            requestId,
            targetGeminiChatId,
            modelTurnIndex,
            userTurnIndex,
            mode,
            fallbackPromptText: userNode.content,
            convId: currentConv.id,
            userNodeId: userNode.id,
            assistantNodeId: errorModelNodeId,
          });
        } else {
          sendPromptThroughGemini({
            requestId,
            targetGeminiChatId: null,
            isNewBranch: true,
            promptText,
            attachments: userNode.attachments?.length
              ? userNode.attachments.map((a) => ({
                  name: a.name,
                  mimeType: a.mimeType,
                  dataUrl: a.dataUrl,
                }))
              : undefined,
            convId: currentConv.id,
            userNodeId: userNode.id,
            assistantNodeId: errorModelNodeId,
          });
        }
        return;
      }

      void streamGeminiReply(
        currentConv.id,
        smartContext.history,
        smartContext.branchContextSummary,
        userNode.content,
        errorModelNodeId,
        preset.id,
        userNode.attachments?.length ? userNode.attachments : undefined
      );
    },
    [activeConversation.id, extensionMode, isStreaming, streamGeminiReply, updateConversationById]
  );

  /**
   * Edits an existing user prompt IN-PLACE (no new branch or duplicate chat!)
   * and re-generates its Gemini reply in the same chat.
   */
  const handleEditAndResendNode = useCallback(
    (userNodeId: string, newContent: string) => {
      const trimmed = newContent.trim();
      if (!trimmed || isStreaming || isStreamingRef.current || activeStreamTargetRef.current) return;

      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return;

      const userNode = currentConv.nodes[userNodeId];
      if (!userNode || userNode.role !== 'user') return;

      const preset = resolveIntelligencePreset(currentConv.presetId, currentConv.model);
      const ctxMode: ContextMode = currentConv.contextMode ?? 'compact';

      // Reuse existing model child if present, otherwise add one directly under userNode
      const existingModelChild = getChildren(currentConv, userNodeId).find(
        (child) => child.role === 'model'
      );

      let updatedConv = updateNode(currentConv, userNodeId, {
        content: trimmed,
        tokenCount: estimateTokens(trimmed),
      });
      let targetModelNodeId: string;

      if (existingModelChild) {
        targetModelNodeId = existingModelChild.id;
        updatedConv = updateNode(updatedConv, targetModelNodeId, {
          content: '',
          error: undefined,
          ...(extensionMode
            ? {
                geminiModelLabel: activeExtensionModelLabelRef.current,
                model: undefined,
                presetId: undefined,
              }
            : { model: preset.model, presetId: preset.id }),
        });
      } else {
        const modelStep = addNode(updatedConv, {
          parentId: userNodeId,
          role: 'model',
          content: '',
          ...(extensionMode
            ? { geminiModelLabel: activeExtensionModelLabelRef.current }
            : { model: preset.model, presetId: preset.id }),
          createdAt: Date.now(),
        });
        updatedConv = modelStep.conversation;
        targetModelNodeId = modelStep.node.id;
      }

      const nextConversations = conversationsRef.current.map((c) =>
        c.id === currentConv.id ? updatedConv : c
      );
      conversationsRef.current = nextConversations;
      setConversations(nextConversations);

      const smartContext = buildSmartBranchContext(updatedConv, userNode.parentId, {
        mode: ctxMode,
        isStartingNewBranch: Boolean(userNode.isBranchStart || userNode.sourceQuote),
        sourceQuote: userNode.sourceQuote,
        nextUserMessage: trimmed,
      });

      if (extensionMode) {
        const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const targetGeminiChatId =
          userNode.geminiChatId ??
          existingModelChild?.geminiChatId ??
          findBranchGeminiChatId(updatedConv, userNodeId);
        const isNewBranch = !targetGeminiChatId;
        const promptText = formatBranchPromptForGemini(smartContext, trimmed, {
          isNewBranch,
          sourceQuote: userNode.sourceQuote,
          branchLabel: userNode.branchLabel,
        });
        const pathToUser = getPathToNode(updatedConv, userNodeId);
        const userTurnsInChat = pathToUser.filter(
          (n) => n.role === 'user' && (!targetGeminiChatId || n.geminiChatId === targetGeminiChatId)
        );
        const userTurnIndex = Math.max(
          0,
          userTurnsInChat.findIndex((n) => n.id === userNodeId)
        );

        activeStreamTargetRef.current = {
          convId: currentConv.id,
          userNodeId,
          nodeId: targetModelNodeId,
          requestId,
        };
        accumulatedRef.current = '';
        isStreamingRef.current = true;
        setIsStreaming(true);
        setStreamingNodeId(targetModelNodeId);
        setStreamingText('');
        setStreamingPhase('thinking');

        const dispatchToGemini = () => {
          if (targetGeminiChatId) {
            // Edit the existing prompt IN-PLACE via Gemini's native "Bearbeiten" + "Aktualisieren" buttons!
            editGeminiPromptNative({
              requestId,
              targetGeminiChatId,
              userTurnIndex,
              modelTurnIndex: userTurnIndex,
              newPromptText: trimmed,
              fallbackPromptText: promptText,
              convId: currentConv.id,
              userNodeId,
              assistantNodeId: targetModelNodeId,
            });
          } else {
            sendPromptThroughGemini({
              requestId,
              targetGeminiChatId: null,
              isNewBranch: true,
              promptText,
              attachments: userNode.attachments?.length
                ? userNode.attachments.map((a) => ({
                    name: a.name,
                    mimeType: a.mimeType,
                    dataUrl: a.dataUrl,
                  }))
                : undefined,
              convId: currentConv.id,
              userNodeId,
              assistantNodeId: targetModelNodeId,
            });
          }
        };

        if (hasChromeStorage()) {
          void storageSet(CHROME_STORAGE_KEYS.CONVERSATIONS, nextConversations).finally(
            dispatchToGemini
          );
        } else {
          dispatchToGemini();
        }
        return;
      }

      void streamGeminiReply(
        currentConv.id,
        smartContext.history,
        smartContext.branchContextSummary,
        trimmed,
        targetModelNodeId,
        preset.id,
        userNode.attachments?.length ? userNode.attachments : undefined
      );
    },
    [activeConversation.id, extensionMode, isStreaming, streamGeminiReply]
  );

  const resolveModelTurnTarget = useCallback(
    (modelNodeId: string) => {
      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return null;
      const modelNode = currentConv.nodes[modelNodeId];
      if (!modelNode || modelNode.role !== 'model') return null;
      const targetGeminiChatId =
        modelNode.geminiChatId ?? findBranchGeminiChatId(currentConv, modelNodeId);
      const path = getPathToNode(currentConv, modelNodeId);
      const modelTurns = path.filter(
        (n) => n.role === 'model' && (!targetGeminiChatId || n.geminiChatId === targetGeminiChatId)
      );
      const modelTurnIndex = Math.max(
        0,
        modelTurns.findIndex((n) => n.id === modelNodeId)
      );
      return { currentConv, modelNode, targetGeminiChatId, modelTurnIndex };
    },
    [activeConversation.id]
  );

  const handleFeedbackNode = useCallback(
    (modelNodeId: string, feedback: 'good' | 'bad') => {
      const resolved = resolveModelTurnTarget(modelNodeId);
      if (!resolved) return;
      const nextFeedback = resolved.modelNode.feedback === feedback ? undefined : feedback;
      updateConversationById(resolved.currentConv.id, (c) =>
        updateNode(c, modelNodeId, { feedback: nextFeedback })
      );
      if (extensionMode) {
        sendGeminiFeedbackNative(resolved.targetGeminiChatId, resolved.modelTurnIndex, feedback);
      }
    },
    [extensionMode, resolveModelTurnTarget, updateConversationById]
  );

  const handleToggleTtsNode = useCallback(
    (modelNodeId: string) => {
      const resolved = resolveModelTurnTarget(modelNodeId);
      if (!resolved) return;

      if (extensionMode) {
        toggleGeminiTtsNative(
          resolved.targetGeminiChatId,
          resolved.modelTurnIndex,
          modelNodeId
        );
        return;
      }

      // Standalone web fallback via Web Speech Synthesis
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      if (speakingNodeId === modelNodeId) {
        window.speechSynthesis.cancel();
        setSpeakingNodeId(null);
        return;
      }
      window.speechSynthesis.cancel();
      const plain = resolved.modelNode.content
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[#*_`>\[\]()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!plain) return;
      const utter = new SpeechSynthesisUtterance(plain.slice(0, 4000));
      utter.lang = 'de-DE';
      utter.onend = () => setSpeakingNodeId((prev) => (prev === modelNodeId ? null : prev));
      utter.onerror = () => setSpeakingNodeId((prev) => (prev === modelNodeId ? null : prev));
      setSpeakingNodeId(modelNodeId);
      window.speechSynthesis.speak(utter);
    },
    [extensionMode, resolveModelTurnTarget, speakingNodeId]
  );

  const handleResponseActionNode = useCallback(
    (modelNodeId: string, action: GeminiResponseAction) => {
      if (!extensionMode) return;
      const resolved = resolveModelTurnTarget(modelNodeId);
      if (!resolved) return;
      triggerGeminiResponseActionNative(
        resolved.targetGeminiChatId,
        resolved.modelTurnIndex,
        action
      );
    },
    [extensionMode, resolveModelTurnTarget]
  );

  const handleNewConversation = () => {
    stopStreaming();
    const preset = resolveIntelligencePreset(activeConversation.presetId, activeConversation.model);
    const fresh = createEmptyConversation('Neuer Chat', preset.model, preset.id);
    setConversations((prev) => {
      const next = [fresh, ...prev];
      conversationsRef.current = next;
      return next;
    });
    setActiveConversationId(fresh.id);
    setBranchParentId(null);
    setBranchQuote(undefined);
    setInlineQuote(null);
    setSearchHighlight(null);
    setDraftBranch(null);
    setInspectedNodeId(null);
    setColumnJumpTarget(null);
    setColumnCloseTarget(null);
    setChatVisibleNodeId(null);
    setColumnViewportMarkers([]);
    setUnreadNotesCount(0);
    setFocusNoteHighlightId(null);
    if (extensionMode) {
      startNewGeminiChatNative();
    }
  };

  const handleRenameConversation = (id: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    const targetConv = conversationsRef.current.find((c) => c.id === id);
    updateConversationById(id, (c) => ({ ...c, title: trimmed, updatedAt: Date.now() }));
    if (extensionMode && targetConv?.rootGeminiChatId) {
      renameGeminiChatNative(targetConv.rootGeminiChatId, trimmed);
    }
  };

  const handleTogglePinConversation = (id: string) => {
    const targetConv = conversationsRef.current.find((c) => c.id === id);
    if (!targetConv) return;
    updateConversationById(id, (c) => ({ ...c, pinned: !c.pinned, updatedAt: Date.now() }));
    if (extensionMode && targetConv.rootGeminiChatId) {
      pinGeminiChatNative(targetConv.rootGeminiChatId);
    }
  };

  const handleSelectConversation = (id: string) => {
    stopStreaming();
    setActiveConversationId(id);
    setBranchParentId(null);
    setBranchQuote(undefined);
    setInlineQuote(null);
    setSearchHighlight(null);
    setDraftBranch(null);
    setInspectedNodeId(null);
    setColumnJumpTarget(null);
    setColumnCloseTarget(null);
    setChatVisibleNodeId(null);
    setColumnViewportMarkers([]);
    setUnreadNotesCount(0);
    setFocusNoteHighlightId(null);
  };

  const scheduleUndoableDeletion = (params: {
    label: string;
    nodeCount: number;
    previousConversations: Conversation[];
    previousActiveConversationId: string;
    previousTombstones: ConversationTombstones;
    geminiChatIdsToDelete: string[];
  }) => {
    // If a previous undoable deletion had pending Gemini deletions, flush them now before replacing
    if (undoDeleteTimerRef.current !== null) {
      window.clearTimeout(undoDeleteTimerRef.current);
      undoDeleteTimerRef.current = null;
      const prevPending = undoDeleteStateRef.current;
      if (extensionMode && prevPending && prevPending.scheduledGeminiChatIds.length > 0) {
        deleteGeminiChatsInBackground(prevPending.scheduledGeminiChatIds);
      }
    }

    const nextUndo = {
      label: params.label,
      nodeCount: params.nodeCount,
      previousConversations: params.previousConversations,
      previousActiveConversationId: params.previousActiveConversationId,
      previousTombstones: params.previousTombstones,
      scheduledGeminiChatIds: params.geminiChatIdsToDelete,
    };
    setUndoDeleteState(nextUndo);
    undoDeleteTimerRef.current = window.setTimeout(() => {
      undoDeleteTimerRef.current = null;
      const currentUndo = undoDeleteStateRef.current;
      setUndoDeleteState(null);
      if (extensionMode && currentUndo && currentUndo.scheduledGeminiChatIds.length > 0) {
        deleteGeminiChatsInBackground(currentUndo.scheduledGeminiChatIds);
      }
    }, 10_000);
  };

  const handleUndoDelete = () => {
    const snap = undoDeleteStateRef.current;
    if (!snap) return;
    if (undoDeleteTimerRef.current !== null) {
      window.clearTimeout(undoDeleteTimerRef.current);
      undoDeleteTimerRef.current = null;
    }
    setUndoDeleteState(null);
    tombstonesRef.current = snap.previousTombstones;
    setConversationTombstones(snap.previousTombstones);
    conversationsRef.current = snap.previousConversations;
    setConversations(snap.previousConversations);
    setActiveConversationId(snap.previousActiveConversationId);
  };

  const executeDeleteConversation = (id: string, alsoDeleteInGemini: boolean) => {
    const previousConversations = conversationsRef.current;
    const previousActiveId = activeConversationId;
    const previousTombstones = tombstonesRef.current;

    stopStreaming();
    const targetConv = previousConversations.find((c) => c.id === id);
    const nodeCount = targetConv ? Object.keys(targetConv.nodes).length : 0;
    const allLinkedChatIds =
      extensionMode && alsoDeleteInGemini && targetConv
        ? collectLinkedGeminiChatIds(targetConv)
        : [];

    const deletedAt = Date.now();
    setConversationTombstones((prev) => {
      const next = { ...prev, [id]: deletedAt };
      tombstonesRef.current = next;
      return next;
    });

    const remaining = previousConversations.filter((c) => c.id !== id);
    if (remaining.length === 0) {
      const fresh = createEmptyConversation();
      conversationsRef.current = [fresh];
      setConversations([fresh]);
      setActiveConversationId(fresh.id);
    } else {
      conversationsRef.current = remaining;
      setConversations(remaining);
      if (id === activeConversationId) {
        setActiveConversationId(remaining[0].id);
      }
    }
    setQueuedBranches((prev) => prev.filter((q) => q.conversationId !== id));
    setBranchParentId(null);
    setBranchQuote(undefined);
    setInlineQuote(null);
    setSearchHighlight(null);
    setDraftBranch(null);
    setInspectedNodeId(null);
    setUnreadNotesCount(0);
    setFocusNoteHighlightId(null);

    if (targetConv) {
      scheduleUndoableDeletion({
        label: targetConv.title || 'Chat',
        nodeCount,
        previousConversations,
        previousActiveConversationId: previousActiveId,
        previousTombstones,
        geminiChatIdsToDelete: allLinkedChatIds,
      });
    }
  };

  const handleDeleteConversation = (id: string) => {
    const targetConv = conversationsRef.current.find((c) => c.id === id);
    if (!targetConv) return;
    const nodeCount = Object.keys(targetConv.nodes).length;
    const geminiChatCount = extensionMode ? collectLinkedGeminiChatIds(targetConv).length : 0;
    // Empty placeholder chats with 0 nodes can be removed directly without modal friction
    if (nodeCount === 0 && geminiChatCount === 0) {
      executeDeleteConversation(id, false);
      return;
    }
    setConfirmAlsoDeleteInGemini(false);
    setPendingDeleteConfirm({
      kind: 'conversation',
      conversationId: id,
      title: targetConv.title || 'Hauptchat',
      nodeCount,
      geminiChatCount,
      isRootDelete: true,
    });
  };

  const handleSelectBranchNode = (nodeId: string, jumpToLeaf = false) => {
    const targetId = jumpToLeaf
      ? getDeepestLeaf(activeConversation, nodeId)
      : nodeId;
    updateConversationById(activeConversation.id, (c) => ({
      ...c,
      activeNodeId: targetId,
    }));
    setBranchParentId(null);
    setBranchQuote(undefined);
    setDraftBranch(null);
    if (viewMode === 'graph') {
      setInspectedNodeId(nodeId);
    }
  };

  const handleSelectGraphNode = (nodeId: string, searchQuery?: string) => {
    setColumnJumpTarget({ nodeId, triggeredAt: Date.now(), forceNewWindow: false });
    if (searchQuery && searchQuery.trim()) {
      handleSelectBranchNode(nodeId, true);
      setSearchHighlight({
        nodeId,
        query: searchQuery.trim(),
        triggeredAt: Date.now(),
      });
      if (viewMode === 'graph') {
        setViewMode('split');
      }
    } else {
      setSearchHighlight(null);
      // Keep the full linear branch open (never truncate subsequent continuation turns below `nodeId`!),
      // while `columnJumpTarget` scrolls the chat directly to `nodeId`.
      const linearLeafId = getLinearBranchLeaf(activeConversation, nodeId);
      updateConversationById(activeConversation.id, (c) => ({
        ...c,
        activeNodeId: linearLeafId,
      }));
      setChatVisibleNodeId(nodeId);
      setBranchParentId(null);
      setBranchQuote(undefined);
      setDraftBranch(null);
      if (viewMode === 'graph') {
        setInspectedNodeId(nodeId);
      }
    }
  };

  const handleOpenNodeAsWindow = useCallback(
    (nodeId: string) => {
      if (!activeConversation.nodes[nodeId]) return;
      if (viewMode !== 'columns') {
        setViewMode('columns');
      }
      setColumnJumpTarget({ nodeId, triggeredAt: Date.now(), forceNewWindow: true });
    },
    [activeConversation.nodes, viewMode]
  );

  const handleCloseNodeWindow = useCallback(
    (nodeId: string) => {
      if (!activeConversation.nodes[nodeId]) return;
      if (viewMode !== 'columns') return;
      setColumnCloseTarget({ nodeId, triggeredAt: Date.now() });
    },
    [activeConversation.nodes, viewMode]
  );

  const activeViewportMarkers: ActiveViewportMarker[] = useMemo(() => {
    if (viewMode === 'columns') {
      return columnViewportMarkers;
    }
    const targetId =
      viewMode === 'graph'
        ? (inspectedNodeId ?? activeConversation.activeNodeId)
        : (chatVisibleNodeId && activeConversation.nodes[chatVisibleNodeId]
            ? chatVisibleNodeId
            : activeConversation.activeNodeId);
    if (!targetId || !activeConversation.nodes[targetId]) return [];
    return [
      {
        nodeId: targetId,
        windowId: 'main',
        isFocused: true,
        color: '#2563EB',
      },
    ];
  }, [
    activeConversation.activeNodeId,
    activeConversation.nodes,
    chatVisibleNodeId,
    columnViewportMarkers,
    inspectedNodeId,
    viewMode,
  ]);

  const handleStartBranchFrom = (nodeId: string) => {
    updateConversationById(activeConversation.id, (c) => ({
      ...c,
      activeNodeId: nodeId,
    }));
    if (viewMode === 'columns') {
      setDraftBranch({ parentId: nodeId });
      setBranchParentId(null);
      setBranchQuote(undefined);
    } else {
      setBranchParentId(nodeId);
      setBranchQuote(undefined);
    }
    if (viewMode === 'graph') {
      setInspectedNodeId(nodeId);
    }
  };

  const handleOpenSideBranchPane = (draft: DraftBranchState) => {
    updateConversationById(activeConversation.id, (c) => ({
      ...c,
      activeNodeId: draft.parentId,
    }));
    setInlineQuote(null);
    // Stay in Split view when already in Split (never force-switch to Spalten!)
    if (viewMode === 'split') {
      setBranchParentId(draft.parentId);
      setBranchQuote(draft.sourceQuote);
      setDraftBranch(null);
    } else {
      setViewMode('columns');
      setDraftBranch(draft);
      setBranchParentId(null);
      setBranchQuote(undefined);
    }
  };

  const handleBranchFromTextSelection = (
    nodeId: string,
    quotedText: string,
    openSidePane: boolean
  ) => {
    if (openSidePane) {
      // "Rechts verzweigen": starts a brand-new Gemini chat
      updateConversationById(activeConversation.id, (c) => ({
        ...c,
        activeNodeId: nodeId,
      }));
      setInlineQuote(null);
      if (viewMode === 'split') {
        // Stay in Split view — start the branch directly inside Split's chat panel!
        setBranchParentId(nodeId);
        setBranchQuote(quotedText);
        setDraftBranch(null);
      } else {
        setViewMode('columns');
        setDraftBranch({ parentId: nodeId, sourceQuote: quotedText });
        setBranchParentId(null);
        setBranchQuote(undefined);
      }
    } else {
      // "Zitieren": quotes the text right inside the CURRENT running chat (same Gemini chat!)
      setBranchParentId(null);
      setBranchQuote(undefined);
      setDraftBranch(null);
      setInlineQuote({ nodeId, text: quotedText });
    }
  };

  const triggerQueuedHighlight = useCallback((itemId: string) => {
    if (newestQueuedTimerRef.current !== null) {
      window.clearTimeout(newestQueuedTimerRef.current);
    }
    setNewestQueuedBranchId(itemId);
    newestQueuedTimerRef.current = window.setTimeout(() => {
      newestQueuedTimerRef.current = null;
      setNewestQueuedBranchId((curr) => (curr === itemId ? null : curr));
    }, 1500);
  }, []);

  const handleQueueBranchSelection = useCallback(
    (nodeId: string, quotedText: string) => {
      const cleaned = quotedText.trim();
      if (!cleaned) return;
      const convId = activeConversation.id;

      // Avoid accidental duplicate entries of the exact same highlight
      const existing = queuedBranchesRef.current.find(
        (item) =>
          item.conversationId === convId &&
          item.parentNodeId === nodeId &&
          item.sourceQuote === cleaned
      );
      if (existing) {
        triggerQueuedHighlight(existing.id);
        return;
      }

      const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setQueuedBranches((prev) => {
        if (
          prev.some(
            (item) =>
              item.conversationId === convId &&
              item.parentNodeId === nodeId &&
              item.sourceQuote === cleaned
          )
        ) {
          return prev;
        }
        return [
          ...prev,
          {
            id,
            conversationId: convId,
            parentNodeId: nodeId,
            sourceQuote: cleaned,
            prompt: '',
            includeSummary: true,
            createdAt: Date.now(),
          },
        ];
      });
      triggerQueuedHighlight(id);
    },
    [activeConversation.id, triggerQueuedHighlight]
  );

  const handleFocusQueuedBranch = useCallback(
    (itemId: string) => {
      setFocusedQueuedBranchRequest({ itemId, triggeredAt: Date.now() });
      triggerQueuedHighlight(itemId);
    },
    [triggerQueuedHighlight]
  );

  const resolveDefaultQueueParentNodeId = useCallback((): string | null => {
    const nodes = activeConversation.nodes;
    const activeId = activeConversation.activeNodeId;
    if (activeId && nodes[activeId]) {
      if (nodes[activeId].role === 'model') return activeId;
      const modelReply = Object.values(nodes).find(
        (n) => n.parentId === activeId && n.role === 'model'
      );
      if (modelReply) return modelReply.id;
      return activeId;
    }
    const modelNodes = Object.values(nodes)
      .filter((n) => n.role === 'model')
      .sort((a, b) => b.createdAt - a.createdAt);
    if (modelNodes.length > 0) return modelNodes[0].id;
    const allNodes = Object.values(nodes).sort((a, b) => b.createdAt - a.createdAt);
    return allNodes[0]?.id ?? null;
  }, [activeConversation.activeNodeId, activeConversation.nodes]);

  const handleQueueBranchWithoutSelection = useCallback(
    (nodeId?: string) => {
      const targetNodeId = nodeId ?? resolveDefaultQueueParentNodeId();
      if (!targetNodeId || !activeConversation.nodes[targetNodeId]) return;
      const convId = activeConversation.id;

      // Reuse an existing empty unquoted card for the same message instead of stacking blank cards
      const existingEmpty = queuedBranches.find(
        (item) =>
          item.conversationId === convId &&
          item.parentNodeId === targetNodeId &&
          !item.sourceQuote?.trim() &&
          !item.prompt.trim()
      );
      if (existingEmpty) {
        handleFocusQueuedBranch(existingEmpty.id);
        return;
      }

      const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setQueuedBranches((prev) => [
        ...prev,
        {
          id,
          conversationId: convId,
          parentNodeId: targetNodeId,
          sourceQuote: undefined,
          prompt: '',
          includeSummary: true,
          createdAt: Date.now(),
        },
      ]);
      handleFocusQueuedBranch(id);
    },
    [
      activeConversation.id,
      activeConversation.nodes,
      handleFocusQueuedBranch,
      queuedBranches,
      resolveDefaultQueueParentNodeId,
    ]
  );

  const resolveQueuedParentLabel = useCallback(
    (nodeId: string): string | null => {
      const node = activeConversation.nodes[nodeId];
      if (!node) return null;
      const clean = node.content
        .replace(/[#*_`>~[\]()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return null;
      return clean.length > 44 ? `${clean.slice(0, 44).trimEnd()}…` : clean;
    },
    [activeConversation.nodes]
  );

  const handleSendQueuedBranch = (itemId: string) => {
    const item = queuedBranches.find((q) => q.id === itemId);
    if (!item || isStreaming) return;

    const cleanedQuote = item.sourceQuote?.trim() || undefined;
    const trimmedPrompt = item.prompt.trim();
    if (!trimmedPrompt && !cleanedQuote) return;

    setQueuedBranches((prev) => prev.filter((q) => q.id !== itemId));

    const promptText =
      trimmedPrompt || `Erkläre und vertiefe diesen Punkt genauer: „${cleanedQuote}“`;

    handleSendMessage(promptText, {
      parentId: item.parentNodeId,
      sourceQuote: cleanedQuote,
      isBranchStart: true,
      includeSummary: item.includeSummary,
    });
  };

  const activeConvQueuedBranches = useMemo(
    () => queuedBranches.filter((q) => q.conversationId === activeConversation.id),
    [queuedBranches, activeConversation.id]
  );

  const handleOpenBranchFromHighlight = (
    branchNodeId: string,
    targetMode?: 'chat' | 'split' | 'columns'
  ) => {
    if (!activeConversation.nodes[branchNodeId]) return;
    const effectiveMode = targetMode ?? viewMode;
    setSearchHighlight(null);

    if (effectiveMode === 'columns') {
      if (viewMode !== 'columns') {
        setViewMode('columns');
      }
      setColumnJumpTarget({ nodeId: branchNodeId, triggeredAt: Date.now() });
      return;
    }

    if (targetMode && targetMode !== viewMode) {
      setViewMode(targetMode);
    }
    setColumnJumpTarget({ nodeId: branchNodeId, triggeredAt: Date.now() });
    handleSelectBranchNode(branchNodeId, true);
  };

  const handleSetBranchColor = useCallback(
    (
      nodeId: string,
      color: string | undefined,
      scope: BranchColorScope = 'subtree',
      persistAsDefault = false,
      pairedHiddenUserId?: string
    ) => {
      updateConversationById(activeConversation.id, (c) => {
        const nextNodes = applySingleNodeBranchColor(
          c.nodes,
          nodeId,
          color ?? null,
          scope,
          pairedHiddenUserId
        );
        if (nextNodes === c.nodes) return c;
        return {
          ...c,
          nodes: nextNodes,
          updatedAt: Date.now(),
        };
      });

      if (color) {
        setColorPrefs((prev) => {
          const next = recordUsedColor({ ...prev, defaultScope: scope }, color, persistAsDefault);
          saveColorPrefs(next);
          return next;
        });
      }
    },
    [activeConversation.id, updateConversationById]
  );

  const handleSetMultiBranchColor = useCallback(
    (nodeIds: string[], color: string | null, persistAsDefault = false) => {
      if (nodeIds.length === 0) return;
      updateConversationById(activeConversation.id, (c) => {
        const nextNodes = applyMultiNodeBranchColor(c.nodes, nodeIds, color);
        if (nextNodes === c.nodes) return c;
        return {
          ...c,
          nodes: nextNodes,
          updatedAt: Date.now(),
        };
      });

      if (color) {
        setColorPrefs((prev) => {
          const next = recordUsedColor(prev, color, persistAsDefault);
          saveColorPrefs(next);
          return next;
        });
      }
    },
    [activeConversation.id, updateConversationById]
  );

  const handleChangeDefaultColorScope = useCallback(
    (scope: BranchColorScope, nodeId?: string) => {
      setColorPrefs((prev) => {
        const next: BranchColorPrefs = { ...prev, defaultScope: scope };
        saveColorPrefs(next);
        return next;
      });
      if (nodeId) {
        const clickedNode = activeConversation.nodes[nodeId];
        if (clickedNode?.branchColor && clickedNode.branchColor !== CLEAR_COLOR_SENTINEL) {
          updateConversationById(activeConversation.id, (c) =>
            updateNode(c, nodeId, { branchColorScope: scope })
          );
        }
      }
    },
    [activeConversation.id, activeConversation.nodes, updateConversationById]
  );

  const handleDeleteSavedColor = useCallback((color: string) => {
    setColorPrefs((prev) => {
      const next = removeSavedColor(prev, color);
      saveColorPrefs(next);
      return next;
    });
  }, []);

  const handleSelectHighlightColor = useCallback((hex: string) => {
    setColorPrefs((prev) => {
      const next = recordUsedHighlightColor(prev, hex);
      saveColorPrefs(next);
      return next;
    });
  }, []);

  const handleChangeNotes = useCallback(
    (nextNotes: ConversationNotes) => {
      updateConversationById(activeConversation.id, (c) => ({
        ...c,
        notes: nextNotes,
        updatedAt: Date.now(),
      }));
    },
    [activeConversation.id, updateConversationById]
  );

  const handleCreateNoteHighlight = useCallback(
    (nodeId: string, quote: string, color: string, anchor?: HighlightAnchor): string | null => {
      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return null;

      const branchRootId = findBranchRootForNode(currentConv, nodeId);
      const branchRoot = branchRootId ? currentConv.nodes[branchRootId] : undefined;
      const sourceBranchLabel =
        !branchRoot || branchRoot.parentId === null
          ? 'Hauptchat'
          : branchRoot.branchLabel?.trim() ||
            (branchRoot.sourceQuote ? deriveBranchLabel(branchRoot.sourceQuote, 28) : undefined) ||
            deriveBranchLabel(branchRoot.content, 28);

      const now = Date.now();
      const created = appendNoteHighlight(currentConv.notes, {
        nodeId,
        quote,
        color,
        anchor,
        sourceBranchLabel,
        now,
      });

      updateConversationById(currentConv.id, (c) => {
        const next = appendNoteHighlight(c.notes, {
          id: created.highlight.id,
          nodeId,
          quote,
          color,
          anchor,
          sourceBranchLabel,
          now,
        });
        return {
          ...c,
          notes: next.notes,
          updatedAt: now,
        };
      });

      handleSelectHighlightColor(color);
      if (viewMode !== 'notes') {
        setUnreadNotesCount((prev) => prev + 1);
      }
      return created.highlight.id;
    },
    [activeConversation.id, handleSelectHighlightColor, updateConversationById, viewMode]
  );

  const handleUpdateNoteHighlight = useCallback(
    (highlightId: string, patch: { color?: string; note?: string }) => {
      updateConversationById(activeConversation.id, (c) => {
        if (!c.notes) return c;
        const nextNotes = updateNoteHighlight(c.notes, highlightId, patch);
        if (nextNotes === c.notes) return c;
        return {
          ...c,
          notes: nextNotes,
          updatedAt: Date.now(),
        };
      });
      if (patch.color) {
        handleSelectHighlightColor(patch.color);
      }
    },
    [activeConversation.id, handleSelectHighlightColor, updateConversationById]
  );

  const handleDeleteNoteHighlight = useCallback(
    (highlightId: string) => {
      updateConversationById(activeConversation.id, (c) => {
        if (!c.notes) return c;
        const nextNotes = deleteNoteHighlight(c.notes, highlightId);
        if (nextNotes === c.notes) return c;
        return {
          ...c,
          notes: nextNotes,
          updatedAt: Date.now(),
        };
      });
    },
    [activeConversation.id, updateConversationById]
  );

  const handleOpenNoteInNotes = useCallback((highlightId: string) => {
    setFocusNoteHighlightId(highlightId);
    setUnreadNotesCount(0);
    setViewMode('notes');
  }, []);

  const handleOpenFromNotesInFullChat = useCallback(
    (nodeId: string, highlightId?: string) => {
      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv || !currentConv.nodes[nodeId]) return;

      if (!highlightVisibility.enabled || !highlightVisibility.showNotes) {
        handleChangeHighlightVisibility({
          ...highlightVisibility,
          enabled: true,
          showNotes: true,
        });
      }

      const targetViewMode = lastChatViewModeRef.current || 'split';
      setViewMode(targetViewMode);
      const linearLeafId = getLinearBranchLeaf(currentConv, nodeId);
      updateConversationById(currentConv.id, (c) => ({
        ...c,
        activeNodeId: linearLeafId,
      }));
      setChatVisibleNodeId(nodeId);
      setColumnJumpTarget({
        nodeId,
        highlightId,
        triggeredAt: Date.now(),
        forceNewWindow: false,
      });
    },
    [
      activeConversation.id,
      handleChangeHighlightVisibility,
      highlightVisibility,
      updateConversationById,
    ]
  );

  /**
   * Merges a multi-selected collection of tiles/branches into a brand-new Gemini chat branch,
   * visually linking all converging endpoints via `mergeParentIds` and auto-summarizing
   * per branch whenever total tokens exceed 50% of the context window.
   */
  const handleCreateMergedBranch = useCallback(
    (
      selectedNodeIds: string[],
      prompt: string,
      options?: MergeBranchOptions
    ) => {
      const trimmed = prompt.trim();
      if (
        !trimmed ||
        isStreaming ||
        isStreamingRef.current ||
        activeStreamTargetRef.current ||
        selectedNodeIds.length === 0
      ) {
        return;
      }

      const currentConv = conversationsRef.current.find(
        (c) => c.id === activeConversation.id
      );
      if (!currentConv) return;

      const preset = resolveIntelligencePreset(currentConv.presetId, currentConv.model);
      const includeSummary = options?.includeSummary !== false;

      const merged = buildMergedBranchContext(currentConv, selectedNodeIds, trimmed, {
        includeSummary,
        branchLabel: options?.branchLabel,
        entryModes: options?.entryModes,
        showUserTiles: options?.showUserTiles,
      });

      const primaryParentId =
        merged.endpoints[merged.endpoints.length - 1] ?? currentConv.activeNodeId;
      const defaultMergeLabel =
        options?.branchLabel?.trim() ||
        (merged.branchGroups.length > 1
          ? `Merge (${merged.branchGroups.length} Zweige)`
          : undefined);

      const userStep = addNode(currentConv, {
        parentId: primaryParentId,
        role: 'user',
        content: trimmed,
        tokenCount: estimateTokens(trimmed),
        branchLabel: defaultMergeLabel,
        isBranchStart: true,
        mergeParentIds: merged.endpoints,
        mergeSourceNodeIds: Array.from(new Set(selectedNodeIds)),
      });

      const modelStep = addNode(userStep.conversation, {
        parentId: userStep.node.id,
        role: 'model',
        content: '',
        ...(extensionMode
          ? { geminiModelLabel: activeExtensionModelLabelRef.current }
          : { model: preset.model, presetId: preset.id }),
        createdAt: userStep.node.createdAt + 1,
      });

      const nextConversations = conversationsRef.current.map((c) =>
        c.id === currentConv.id ? modelStep.conversation : c
      );
      conversationsRef.current = nextConversations;
      setConversations(nextConversations);
      setBranchParentId(null);
      setBranchQuote(undefined);
      setInlineQuote(null);
      setDraftBranch(null);
      if (viewMode === 'graph') {
        setInspectedNodeId(modelStep.node.id);
      }

      if (extensionMode) {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextConversations));
        } catch {
          // Ignore quota errors
        }

        const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        activeStreamTargetRef.current = {
          convId: currentConv.id,
          userNodeId: userStep.node.id,
          nodeId: modelStep.node.id,
          requestId,
        };
        accumulatedRef.current = '';
        isStreamingRef.current = true;
        setIsStreaming(true);
        setStreamingNodeId(modelStep.node.id);
        setStreamingText('');
        setStreamingPhase('thinking');

        const dispatchToGemini = () =>
          sendPromptThroughGemini({
            requestId,
            targetGeminiChatId: null,
            isNewBranch: true,
            promptText: merged.promptText,
            convId: currentConv.id,
            userNodeId: userStep.node.id,
            assistantNodeId: modelStep.node.id,
          });

        if (hasChromeStorage()) {
          void storageSet(CHROME_STORAGE_KEYS.CONVERSATIONS, nextConversations).finally(
            dispatchToGemini
          );
        } else {
          dispatchToGemini();
        }
        return;
      }

      void streamGeminiReply(
        currentConv.id,
        [],
        includeSummary ? merged.contextBody : undefined,
        trimmed,
        modelStep.node.id,
        preset.id
      );
    },
    [activeConversation.id, extensionMode, isStreaming, streamGeminiReply, viewMode]
  );

  const handleToggleAbandoned = (nodeId: string) => {
    updateConversationById(activeConversation.id, (c) =>
      toggleBranchAbandoned(c, nodeId)
    );
  };

  const handleRenameBranch = (nodeId: string, label: string) => {
    updateConversationById(activeConversation.id, (c) =>
      updateNode(c, nodeId, { branchLabel: label || undefined })
    );
  };

  const executeDeleteSubtree = (
    conversationId: string,
    nodeId: string,
    alsoDeleteInGemini: boolean
  ) => {
    const previousConversations = conversationsRef.current;
    const previousActiveId = activeConversationId;
    const previousTombstones = tombstonesRef.current;

    const currentConv = previousConversations.find((c) => c.id === conversationId);
    if (!currentConv) return;
    if (!isBranchEntryNode(currentConv, nodeId)) return;

    const targetNode = currentConv.nodes[nodeId];
    const beforeCount = Object.keys(currentConv.nodes).length;
    const afterDelete = deleteSubtree(currentConv, nodeId);
    const removedCount = Math.max(0, beforeCount - Object.keys(afterDelete.nodes).length);

    // Deleting the Hauptbranch root deletes the entire conversation
    if (Object.keys(afterDelete.nodes).length === 0) {
      executeDeleteConversation(currentConv.id, alsoDeleteInGemini);
      return;
    }

    if (streamingNodeId && !afterDelete.nodes[streamingNodeId]) {
      stopStreaming();
    }

    const { conversation: prunedConv, deletedChatIds } = pruneDeletedSubtreeGeminiChats(
      currentConv,
      afterDelete
    );

    const finalConv = prunedConv.notes
      ? {
          ...prunedConv,
          notes: markOrphanedHighlights(prunedConv.notes, Object.keys(prunedConv.nodes)),
        }
      : prunedConv;

    const nextConversations = previousConversations.map((c) =>
      c.id === conversationId ? finalConv : c
    );
    conversationsRef.current = nextConversations;
    updateConversationById(conversationId, () => finalConv);

    if (branchParentId && !afterDelete.nodes[branchParentId]) {
      setBranchParentId(null);
      setBranchQuote(undefined);
    }
    if (draftBranch?.parentId && !afterDelete.nodes[draftBranch.parentId]) {
      setDraftBranch(null);
    }
    if (inspectedNodeId && !afterDelete.nodes[inspectedNodeId]) {
      setInspectedNodeId(null);
    }
    if (inlineQuote?.nodeId && !afterDelete.nodes[inlineQuote.nodeId]) {
      setInlineQuote(null);
    }
    if (searchHighlight?.nodeId && !afterDelete.nodes[searchHighlight.nodeId]) {
      setSearchHighlight(null);
    }
    setQueuedBranches((prev) =>
      prev.filter(
        (q) => q.conversationId !== currentConv.id || Boolean(afterDelete.nodes[q.parentNodeId])
      )
    );

    const label =
      targetNode?.branchLabel ||
      (targetNode ? deriveBranchLabel(targetNode.content, 28) : 'Branch');
    scheduleUndoableDeletion({
      label,
      nodeCount: removedCount,
      previousConversations,
      previousActiveConversationId: previousActiveId,
      previousTombstones,
      geminiChatIdsToDelete: extensionMode && alsoDeleteInGemini ? deletedChatIds : [],
    });
  };

  const handleDeleteSubtree = (nodeId: string) => {
    const currentConv = conversationsRef.current.find(
      (c) => c.id === activeConversation.id
    );
    if (!currentConv) return;

    // Only branch entry points ("Einstiegspunkte": Hauptbranch root or branch starts) are deletable
    if (!isBranchEntryNode(currentConv, nodeId)) return;

    const targetNode = currentConv.nodes[nodeId];
    const beforeCount = Object.keys(currentConv.nodes).length;
    const afterDelete = deleteSubtree(currentConv, nodeId);
    const removedCount = Math.max(0, beforeCount - Object.keys(afterDelete.nodes).length);
    const isRootDelete = Object.keys(afterDelete.nodes).length === 0;
    const geminiChatCount = extensionMode
      ? isRootDelete
        ? collectLinkedGeminiChatIds(currentConv).length
        : pruneDeletedSubtreeGeminiChats(currentConv, afterDelete).deletedChatIds.length
      : 0;

    setConfirmAlsoDeleteInGemini(false);
    setPendingDeleteConfirm({
      kind: isRootDelete ? 'conversation' : 'subtree',
      conversationId: currentConv.id,
      nodeId,
      title: isRootDelete
        ? currentConv.title || 'Hauptchat'
        : targetNode?.branchLabel ||
          (targetNode ? deriveBranchLabel(targetNode.content, 32) : 'Branch'),
      nodeCount: removedCount,
      geminiChatCount,
      isRootDelete,
    });
  };

  const handleChangePreset = (presetId: IntelligencePresetId) => {
    const preset = resolveIntelligencePreset(presetId);
    updateConversationById(activeConversation.id, (c) => ({
      ...c,
      model: preset.model,
      presetId: preset.id,
      updatedAt: Date.now(),
    }));
  };

  const handleToggleContextMode = () => {
    const nextMode: ContextMode = activeContextMode === 'compact' ? 'full' : 'compact';
    updateConversationById(activeConversation.id, (c) => ({
      ...c,
      contextMode: nextMode,
      updatedAt: Date.now(),
    }));
  };

  const inspectedNode =
    inspectedNodeId && activeConversation.nodes[inspectedNodeId]
      ? activeConversation.nodes[inspectedNodeId]
      : null;

  const inspectedDepth = inspectedNode
    ? Math.max(0, getPathToNode(activeConversation, inspectedNode.id).length - 1)
    : 0;
  const inspectedChildren = inspectedNode
    ? getChildren(activeConversation, inspectedNode.id).length
    : 0;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#FAFAFB] dark:bg-[#0D1017] text-[#111318] dark:text-[#F1F3F7]">
      {/* Left Navigation Sidebar (collapsible on desktop) */}
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConversation.id}
        isOpenMobile={isMobileSidebarOpen}
        isCollapsedDesktop={isSidebarCollapsed}
        isDark={isDark}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onToggleCollapseDesktop={() => setIsSidebarCollapsed((prev) => !prev)}
        onSelectConversation={handleSelectConversation}
        onNewConversation={handleNewConversation}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
        onTogglePinConversation={handleTogglePinConversation}
        onToggleTheme={() => setIsDark((prev) => !prev)}
        cloudSyncSlot={
          <CloudSyncPanel
            isExtensionMode={extensionMode}
            syncState={cloudSyncState}
            config={cloudSyncConfig}
            localConversationCount={conversations.length}
            onSaveConfig={handleSaveCloudConfig}
            onDisconnect={handleDisconnectCloudSync}
            onSyncNow={handleCloudSyncNow}
            onMigrateLocal={handleMigrateLocalToCloud}
          />
        }
        footerSlot={
          <>
            {extensionMode && (
              <DriveSyncPanel
                syncState={driveSyncState}
                isExtensionMode={extensionMode}
                redirectUrl={extensionRedirectUrl}
                onConnect={handleConnectDriveSync}
                onDisconnect={handleDisconnectDriveSync}
                onSyncNow={handleTriggerDriveSync}
              />
            )}
            <ShortcutsMenu
              shortcuts={shortcuts}
              isWindows={isWindows}
              isDark={isDark}
              graphBgColor={graphBgColor}
              onChangeGraphBgColor={handleChangeGraphBgColor}
              onChangeShortcut={handleChangeShortcut}
              onResetShortcuts={handleResetShortcuts}
            />
          </>
        }
      />

      {/* Main Workspace */}
      <div className="flex flex-1 flex-col min-w-0 h-full overflow-hidden">
        <WorkspaceHeader
          conversation={activeConversation}
          viewMode={viewMode}
          isSidebarCollapsed={isSidebarCollapsed}
          isFloatingGraphOpen={isFloatingGraphOpen}
          highlightVisibility={highlightVisibility}
          onChangeHighlightVisibility={handleChangeHighlightVisibility}
          unreadNotesCount={unreadNotesCount}
          isExtensionMode={extensionMode}
          geminiStatusText={geminiStatusText}
          onChangeViewMode={(mode) => {
            setColumnJumpTarget(null);
            setViewMode(mode);
            if (mode === 'notes') {
              setUnreadNotesCount(0);
            }
            if (mode === 'graph' || mode === 'split') {
              setIsFloatingGraphOpen(false);
            }
            if (mode === 'graph' && activeConversation.activeNodeId) {
              setInspectedNodeId(activeConversation.activeNodeId);
            }
          }}
          onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
          onExpandDesktopSidebar={() => setIsSidebarCollapsed(false)}
          onToggleFloatingGraph={() => setIsFloatingGraphOpen((prev) => !prev)}
          onSyncWithGemini={extensionMode ? requestGeminiSync : undefined}
          onReturnToGemini={extensionMode ? requestCloseFolioOverlay : undefined}
          toggleOverlayShortcutLabel={formatShortcut(shortcuts.toggleOverlay, isWindows)}
        />

        <main
          ref={splitContainerRef}
          className={`flex flex-1 min-h-0 overflow-hidden relative ${
            isResizingSplit ? 'select-none cursor-col-resize' : ''
          }`}
        >
          {/* Mode: Folio Side-by-Side Branch Columns */}
          {viewMode === 'columns' && (
            <FolioColumnsView
              conversation={activeConversation}
              queuedBranches={activeConvQueuedBranches}
              highlightVisibility={highlightVisibility}
              draftBranch={draftBranch}
              inlineQuote={inlineQuote}
              jumpTarget={columnJumpTarget}
              closeTarget={columnCloseTarget}
              onViewportMarkersChange={setColumnViewportMarkers}
              isStreaming={isStreaming}
              streamingNodeId={streamingNodeId}
              streamingText={streamingText}
              streamingPhase={streamingPhase}
              isDictating={isDictating}
              dictationUpdate={dictationUpdate}
              onToggleDictation={handleToggleDictation}
              contextMode={activeContextMode}
              onToggleContextMode={handleToggleContextMode}
              onSendMessage={handleSendMessage}
              onStopStreaming={stopStreaming}
              onRetryNode={handleRetryNode}
              onFeedbackNode={handleFeedbackNode}
              speakingNodeId={speakingNodeId}
              onToggleTtsNode={handleToggleTtsNode}
              onResponseActionNode={extensionMode ? handleResponseActionNode : undefined}
              onOpenGeminiChat={
                extensionMode ? (chatId) => openGeminiChatInNativeUI(chatId, true) : undefined
              }
              geminiTools={extensionMode ? geminiUiState?.tools : undefined}
              hasGeminiToolsDrawer={extensionMode ? Boolean(geminiUiState?.hasToolsDrawer) : false}
              onToggleGeminiTool={extensionMode ? toggleGeminiToolNative : undefined}
              onRequestGeminiTools={extensionMode ? requestGeminiToolsDiscovery : undefined}
              isExtensionMode={extensionMode}
              geminiUiState={extensionMode ? geminiUiState : null}
              onSelectGeminiModel={extensionMode ? selectGeminiModelNative : undefined}
              onSelectGeminiThinkingLevel={
                extensionMode ? selectGeminiThinkingLevelNative : undefined
              }
              onRequestGeminiUiState={extensionMode ? requestGeminiUiState : undefined}
              onChangePreset={handleChangePreset}
              onEditAndResendNode={handleEditAndResendNode}
              onSelectBranchNode={handleSelectBranchNode}
              onOpenBranchFromHighlight={handleOpenBranchFromHighlight}
              onFocusQueuedBranch={handleFocusQueuedBranch}
              colorPrefs={colorPrefs}
              onUpdateNoteHighlight={handleUpdateNoteHighlight}
              onDeleteNoteHighlight={handleDeleteNoteHighlight}
              onOpenNoteInNotes={handleOpenNoteInNotes}
              onQueueBranchNode={handleQueueBranchWithoutSelection}
              onOpenDraftBranch={(draft) => setDraftBranch(draft)}
              onCloseDraftBranch={() => setDraftBranch(null)}
              onClearInlineQuote={() => setInlineQuote(null)}
              onRenameBranch={handleRenameBranch}
              onToggleAbandoned={handleToggleAbandoned}
              onDeleteSubtree={handleDeleteSubtree}
              shortcuts={shortcuts}
              isWindows={isWindows}
            />
          )}

          {/* Mode: Linear Chat Flow or Split */}
          {(viewMode === 'chat' || viewMode === 'split') && (
            <div
              style={
                viewMode === 'split'
                  ? { flexBasis: `${splitRatio}%`, flexGrow: 0, flexShrink: 0 }
                  : undefined
              }
              className={
                viewMode === 'split'
                  ? 'w-full md:w-auto h-full min-w-0 max-w-full'
                  : 'w-full h-full min-w-0'
              }
            >
              <ChatPanel
                conversation={activeConversation}
                viewMode={viewMode}
                queuedBranches={activeConvQueuedBranches}
                highlightVisibility={highlightVisibility}
                branchParentId={branchParentId}
                branchQuote={branchQuote}
                inlineQuote={inlineQuote?.text}
                searchHighlight={searchHighlight}
                jumpTarget={columnJumpTarget}
                isStreaming={isStreaming}
                streamingNodeId={streamingNodeId}
                streamingText={streamingText}
                streamingPhase={streamingPhase}
                isDictating={isDictating}
                dictationUpdate={dictationUpdate}
                onToggleDictation={handleToggleDictation}
                contextMode={activeContextMode}
                onToggleContextMode={handleToggleContextMode}
                onSendMessage={handleSendMessage}
                onStopStreaming={stopStreaming}
                onRetryNode={handleRetryNode}
                onFeedbackNode={handleFeedbackNode}
                speakingNodeId={speakingNodeId}
                onToggleTtsNode={handleToggleTtsNode}
                onResponseActionNode={extensionMode ? handleResponseActionNode : undefined}
                onOpenGeminiChat={
                  extensionMode ? (chatId) => openGeminiChatInNativeUI(chatId, true) : undefined
                }
                geminiTools={extensionMode ? geminiUiState?.tools : undefined}
                hasGeminiToolsDrawer={extensionMode ? Boolean(geminiUiState?.hasToolsDrawer) : false}
                onToggleGeminiTool={extensionMode ? toggleGeminiToolNative : undefined}
                onRequestGeminiTools={extensionMode ? requestGeminiToolsDiscovery : undefined}
                isExtensionMode={extensionMode}
                geminiUiState={extensionMode ? geminiUiState : null}
                onSelectGeminiModel={extensionMode ? selectGeminiModelNative : undefined}
                onSelectGeminiThinkingLevel={
                  extensionMode ? selectGeminiThinkingLevelNative : undefined
                }
                onRequestGeminiUiState={extensionMode ? requestGeminiUiState : undefined}
                onChangePreset={handleChangePreset}
                onEditAndResendNode={handleEditAndResendNode}
                onSelectBranchNode={handleSelectBranchNode}
                onOpenBranchFromHighlight={handleOpenBranchFromHighlight}
                onFocusQueuedBranch={handleFocusQueuedBranch}
                colorPrefs={colorPrefs}
                onUpdateNoteHighlight={handleUpdateNoteHighlight}
                onDeleteNoteHighlight={handleDeleteNoteHighlight}
                onOpenNoteInNotes={handleOpenNoteInNotes}
                onQueueBranchNode={handleQueueBranchWithoutSelection}
                onVisibleNodeChange={setChatVisibleNodeId}
                onStartBranchFrom={handleStartBranchFrom}
                onOpenSideBranchPane={handleOpenSideBranchPane}
                onCancelBranchTarget={() => {
                  setBranchParentId(null);
                  setBranchQuote(undefined);
                }}
                onClearInlineQuote={() => setInlineQuote(null)}
                onClearSearchHighlight={() => setSearchHighlight(null)}
                onToggleAbandoned={handleToggleAbandoned}
                onDeleteSubtree={handleDeleteSubtree}
              />
            </div>
          )}

          {/* Draggable Split Resize Handle */}
          {viewMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Split-Größe anpassen (Doppelklick zum Zurücksetzen)"
              title="Ziehen zum Anpassen · Doppelklick für 50/50"
              data-testid="split-resize-handle"
              onDoubleClick={() => setSplitRatio(50)}
              onPointerDown={(e) => {
                e.preventDefault();
                const container = splitContainerRef.current;
                if (!container) return;
                splitResizeCleanupRef.current?.();
                setIsResizingSplit(true);
                const rect = container.getBoundingClientRect();
                const onMove = (ev: PointerEvent) => {
                  if (rect.width <= 0) return;
                  const pct = ((ev.clientX - rect.left) / rect.width) * 100;
                  setSplitRatio(Math.max(24, Math.min(76, pct)));
                };
                const cleanup = () => {
                  setIsResizingSplit(false);
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', cleanup);
                  window.removeEventListener('pointercancel', cleanup);
                  if (splitResizeCleanupRef.current === cleanup) {
                    splitResizeCleanupRef.current = null;
                  }
                };
                splitResizeCleanupRef.current = cleanup;
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', cleanup);
                window.addEventListener('pointercancel', cleanup);
              }}
              className={`hidden md:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x border-slate-200/80 dark:border-slate-800/90 transition-colors ${
                isResizingSplit
                  ? 'bg-blue-500/30 border-blue-500'
                  : 'bg-slate-100/70 dark:bg-slate-900/70 hover:bg-blue-500/20 hover:border-blue-400'
              }`}
            >
              <span className="h-8 w-0.5 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
            </div>
          )}

          {/* Mode: 2D Branch Graph (Split right pane or Full view) */}
          {(viewMode === 'split' || viewMode === 'graph') && (
            <div
              className={
                viewMode === 'split'
                  ? 'hidden md:flex flex-1 h-full min-w-0'
                  : 'flex w-full h-full min-w-0'
              }
            >
              <BranchGraph2D
                conversation={activeConversation}
                selectedNodeId={
                  viewMode === 'graph' ? inspectedNodeId : activeConversation.activeNodeId
                }
                branchParentId={branchParentId ?? draftBranch?.parentId ?? null}
                viewportMarkers={activeViewportMarkers}
                colorPrefs={colorPrefs}
                graphBgColor={graphBgColor}
                isStreaming={isStreaming}
                onSelectNode={handleSelectGraphNode}
                onOpenNodeAsWindow={handleOpenNodeAsWindow}
                onStartBranchFrom={handleStartBranchFrom}
                onSetBranchColor={handleSetBranchColor}
                onSetMultiBranchColor={handleSetMultiBranchColor}
                onChangeDefaultColorScope={handleChangeDefaultColorScope}
                onDeleteSavedColor={handleDeleteSavedColor}
                onRenameBranch={handleRenameBranch}
                onCreateMergedBranch={handleCreateMergedBranch}
                onDeleteSubtree={handleDeleteSubtree}
              />

              {viewMode === 'graph' && inspectedNode && (
                <NodeInspector
                  node={inspectedNode}
                  depth={inspectedDepth}
                  childCount={inspectedChildren}
                  canDelete={isBranchEntryNode(activeConversation, inspectedNode.id)}
                  isRootBranch={inspectedNode.parentId === null}
                  isStreaming={isStreaming}
                  onClose={() => setInspectedNodeId(null)}
                  onOpenInChat={(nodeId) => {
                    handleSelectBranchNode(nodeId, false);
                    setViewMode('split');
                  }}
                  onOpenGeminiChat={
                    extensionMode
                      ? (chatId) => openGeminiChatInNativeUI(chatId, true)
                      : undefined
                  }
                  onBranchAndSend={(parentId, prompt, branchLabel) =>
                    handleSendMessage(prompt, {
                      parentId,
                      branchLabel,
                      isBranchStart: true,
                    })
                  }
                  onRenameBranch={handleRenameBranch}
                  onToggleAbandoned={handleToggleAbandoned}
                  onDeleteSubtree={handleDeleteSubtree}
                />
              )}
            </div>
          )}
          {/* Mode: Structured Notes & Highlights */}
          {viewMode === 'notes' && (
            <NotesView
              conversation={activeConversation}
              colorPrefs={colorPrefs}
              isDarkMode={isDark}
              onChangeNotes={handleChangeNotes}
              onSelectHighlightColor={handleSelectHighlightColor}
              onOpenInFullChat={handleOpenFromNotesInFullChat}
              focusHighlightId={focusNoteHighlightId}
              onClearFocusHighlight={() => setFocusNoteHighlightId(null)}
              highlightVisibility={highlightVisibility}
              onBranchHighlightClick={(nodeId, highlights: TextBranchHighlight[]) => {
                const branchHl = highlights.find((h) => h.kind === 'branch' && h.branchNodeId);
                if (branchHl?.branchNodeId) {
                  handleOpenBranchFromHighlight(
                    branchHl.branchNodeId,
                    lastChatViewModeRef.current || 'split'
                  );
                  return;
                }
                const queuedHl = highlights.find((h) => h.kind === 'queued' && h.queuedItemId);
                if (queuedHl?.queuedItemId) {
                  handleFocusQueuedBranch(queuedHl.queuedItemId);
                  return;
                }
                const noteHl = highlights.find((h) => h.kind === 'note' && h.noteHighlightId);
                if (noteHl?.noteHighlightId) {
                  handleOpenNoteInNotes(noteHl.noteHighlightId);
                  return;
                }
                handleOpenFromNotesInFullChat(nodeId);
              }}
            />
          )}
        </main>
      </div>

      {/* Floating Text-Selection Branching Toolbar */}
      <SelectionBranchPopover
        onBranchSelection={handleBranchFromTextSelection}
        onQueueBranchSelection={handleQueueBranchSelection}
        onQueueBranchWithoutSelection={() => handleQueueBranchWithoutSelection()}
        colorPrefs={colorPrefs}
        onCreateNoteHighlight={handleCreateNoteHighlight}
        onUpdateNoteHighlight={handleUpdateNoteHighlight}
        onDeleteNoteHighlight={handleDeleteNoteHighlight}
        onOpenNoteInNotes={handleOpenNoteInNotes}
        shortcuts={shortcuts}
        isWindows={isWindows}
      />

      {/* Floating Draggable Branch-Merkliste (Reading Queue) */}
      <BranchQueueTray
        items={activeConvQueuedBranches}
        isStreaming={isStreaming}
        newestItemId={newestQueuedBranchId}
        focusedItemRequest={focusedQueuedBranchRequest}
        canAddWithoutSelection={Boolean(resolveDefaultQueueParentNodeId())}
        onAddWithoutSelection={() => handleQueueBranchWithoutSelection()}
        resolveParentLabel={resolveQueuedParentLabel}
        queueShortcutLabel={formatShortcut(shortcuts.queueBranch, isWindows)}
        onUpdatePrompt={(itemId, prompt) =>
          setQueuedBranches((prev) =>
            prev.map((q) => (q.id === itemId ? { ...q, prompt } : q))
          )
        }
        onToggleItemSummary={(itemId) =>
          setQueuedBranches((prev) =>
            prev.map((q) =>
              q.id === itemId ? { ...q, includeSummary: !q.includeSummary } : q
            )
          )
        }
        onSendItem={handleSendQueuedBranch}
        onRemoveItem={(itemId) =>
          setQueuedBranches((prev) => prev.filter((q) => q.id !== itemId))
        }
        onClearAll={() =>
          setQueuedBranches((prev) =>
            prev.filter((q) => q.conversationId !== activeConversation.id)
          )
        }
        onFocusSourceNode={(nodeId) => handleSelectGraphNode(nodeId)}
      />

      {/* Detached Floating 2D-Baum Window (only in Flow & Spalten where 2D tree isn't already open) */}
      {isFloatingGraphOpen && (viewMode === 'chat' || viewMode === 'columns') && (
        <FloatingGraphWindow
          conversation={activeConversation}
          branchParentId={branchParentId ?? draftBranch?.parentId ?? null}
          viewportMarkers={activeViewportMarkers}
          colorPrefs={colorPrefs}
          graphBgColor={graphBgColor}
          isStreaming={isStreaming}
          onSelectNode={handleSelectGraphNode}
          onOpenNodeAsWindow={handleOpenNodeAsWindow}
          onCloseNodeWindow={viewMode === 'columns' ? handleCloseNodeWindow : undefined}
          onStartBranchFrom={(nodeId) => {
            if (viewMode === 'columns') {
              handleOpenSideBranchPane({ parentId: nodeId });
            } else {
              handleStartBranchFrom(nodeId);
            }
          }}
          onSetBranchColor={handleSetBranchColor}
          onSetMultiBranchColor={handleSetMultiBranchColor}
          onChangeDefaultColorScope={handleChangeDefaultColorScope}
          onDeleteSavedColor={handleDeleteSavedColor}
          onRenameBranch={handleRenameBranch}
          onCreateMergedBranch={handleCreateMergedBranch}
          onDeleteSubtree={handleDeleteSubtree}
          onClose={() => setIsFloatingGraphOpen(false)}
        />
      )}

      {/* Centralized Delete Confirmation Modal (prevents accidental 1-click deletion of Hauptchat / Branches) */}
      {pendingDeleteConfirm && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="folio-delete-confirm-title"
          onClick={() => setPendingDeleteConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#141a26] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2
                id="folio-delete-confirm-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                {pendingDeleteConfirm.isRootDelete
                  ? 'Gesamten Hauptchat löschen?'
                  : 'Branch inkl. Sub-Branches löschen?'}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {pendingDeleteConfirm.isRootDelete ? (
                  <>
                    Du bist dabei, <strong className="font-semibold text-slate-900 dark:text-white">„{pendingDeleteConfirm.title}“</strong> mit{' '}
                    <strong className="font-semibold text-red-600 dark:text-red-400">
                      {pendingDeleteConfirm.nodeCount}{' '}
                      {pendingDeleteConfirm.nodeCount === 1 ? 'Kachel' : 'Kacheln'}
                    </strong>{' '}
                    aus Folio Chat zu entfernen.
                  </>
                ) : (
                  <>
                    Du bist dabei, den Branch <strong className="font-semibold text-slate-900 dark:text-white">„{pendingDeleteConfirm.title}“</strong> inkl.{' '}
                    <strong className="font-semibold text-red-600 dark:text-red-400">
                      {pendingDeleteConfirm.nodeCount}{' '}
                      {pendingDeleteConfirm.nodeCount === 1 ? 'Kachel' : 'Kacheln'}
                    </strong>{' '}
                    zu löschen.
                  </>
                )}
              </p>
            </div>

            {extensionMode && pendingDeleteConfirm.geminiChatCount > 0 && (
              <label className="flex items-start gap-2.5 rounded-xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmAlsoDeleteInGemini}
                  onChange={(e) => setConfirmAlsoDeleteInGemini(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-red-600 focus:ring-red-500"
                />
                <span className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  Auch {pendingDeleteConfirm.geminiChatCount} verknüpfte
                  {pendingDeleteConfirm.geminiChatCount === 1 ? 'n Gemini-Chat' : ' Gemini-Chats'}{' '}
                  dauerhaft in Google Gemini löschen (standardmäßig aus, damit nichts verloren geht).
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingDeleteConfirm(null)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                Abbrechen
              </button>
              <button
                type="button"
                data-testid="confirm-delete-modal-btn"
                onClick={() => {
                  const target = pendingDeleteConfirm;
                  const alsoGemini = confirmAlsoDeleteInGemini;
                  setPendingDeleteConfirm(null);
                  if (target.kind === 'conversation' || target.isRootDelete) {
                    executeDeleteConversation(target.conversationId, alsoGemini);
                  } else if (target.nodeId) {
                    executeDeleteSubtree(target.conversationId, target.nodeId, alsoGemini);
                  }
                }}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 transition-colors shadow-xs cursor-pointer"
              >
                Löschen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10-Second Undo Toast after Deletion */}
      {undoDeleteState && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[9998] flex items-center gap-3 rounded-xl border border-slate-700/80 bg-slate-900/95 text-slate-100 px-4 py-2.5 shadow-2xl text-xs"
          role="status"
        >
          <span>
            „{undoDeleteState.label}“ gelöscht ({undoDeleteState.nodeCount}{' '}
            {undoDeleteState.nodeCount === 1 ? 'Kachel' : 'Kacheln'})
          </span>
          <button
            type="button"
            onClick={handleUndoDelete}
            className="rounded-md bg-blue-600 hover:bg-blue-500 px-2.5 py-1 font-semibold text-white transition-colors cursor-pointer"
          >
            Rückgängig
          </button>
        </div>
      )}
    </div>
  );
}
