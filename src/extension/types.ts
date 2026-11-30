import type { Conversation } from '../types/chat';
import type {
  CloudImportResult,
  CloudSyncConfig,
  CloudSyncState,
  CloudSyncSummary,
  ConversationTombstones,
  DriveSyncState,
  DriveSyncSummary,
} from '../types/sync';
import type { PortalClipRect, PortalViewportRect } from '../utils/portalGeometry';

export type {
  CloudImportResult,
  CloudSyncConfig,
  CloudSyncState,
  CloudSyncSummary,
  ConversationTombstones,
  DriveSyncState,
  DriveSyncSummary,
  PortalClipRect,
  PortalViewportRect,
};

export interface ScrapedGeminiMessage {
  role: 'user' | 'model';
  content: string;
}

export interface ScrapedGeminiChat {
  chatId: string | null;
  chatUrl: string;
  title: string;
  messages: ScrapedGeminiMessage[];
  scrapedAt: number;
}

export interface GeminiPromptAttachment {
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface SendPromptToGeminiPayload {
  requestId: string;
  /** Existing Gemini chat ID to continue, or null if starting a brand-new Gemini chat */
  targetGeminiChatId: string | null;
  /** True when starting a new branch (forces clicking "New Chat" in Gemini) */
  isNewBranch: boolean;
  /** Full prompt text to send to Gemini (may include branch context summary) */
  promptText: string;
  /** When true, prefer clicking Gemini's native <follow-up> suggestion button if visible */
  preferNativeFollowUpChip?: boolean;
  /** Optional files/images to attach into Gemini's composer before sending */
  attachments?: GeminiPromptAttachment[];
  /** Conversation ID in Folio Chat */
  convId: string;
  /** User node ID in Folio Chat */
  userNodeId: string;
  /** Placeholder model node ID in Folio Chat */
  assistantNodeId: string;
}

export type RegenerateMode =
  | 'refresh'
  | 'longer'
  | 'shorter'
  | 'simpler'
  | 'casual'
  | 'professional';

export type GeminiResponseAction = 'double_check' | 'export_docs' | 'draft_gmail';

export interface GeminiModelOption {
  id: string;
  label: string;
  description?: string;
  active: boolean;
  locked?: boolean;
}

export interface GeminiThinkingLevelOption {
  id: string;
  label: string;
  description?: string;
  active: boolean;
}

export interface GeminiToolOption {
  id: string;
  label: string;
  active: boolean;
}

export interface GeminiUiState {
  activeModelLabel: string;
  models: GeminiModelOption[];
  thinkingLevels?: GeminiThinkingLevelOption[];
  activeThinkingLevelLabel?: string;
  tools: GeminiToolOption[];
  hasToolsDrawer?: boolean;
}

export interface RegenerateGeminiResponsePayload {
  requestId: string;
  /** Existing Gemini chat ID containing the response to regenerate */
  targetGeminiChatId: string | null;
  /** 0-based index of the target model-response turn inside this Gemini chat */
  modelTurnIndex: number;
  /** 0-based index of the paired user-query turn inside this Gemini chat */
  userTurnIndex: number;
  /** Which native Gemini `<regenerate-button>` menu option to execute (default: 'refresh') */
  mode?: RegenerateMode;
  /** Fallback prompt text only if the turn does not exist in Gemini yet */
  fallbackPromptText: string;
  convId: string;
  userNodeId: string;
  assistantNodeId: string;
}

export interface EditGeminiPromptPayload {
  requestId: string;
  /** Existing Gemini chat ID containing the user prompt to edit in-place */
  targetGeminiChatId: string | null;
  /** 0-based index of the target user-query turn inside this Gemini chat */
  userTurnIndex: number;
  /** 0-based index of the paired model-response turn inside this Gemini chat */
  modelTurnIndex: number;
  /** Updated prompt text to write into Gemini's native edit box */
  newPromptText: string;
  /** Fallback prompt text (with optional branch summary) if chat is not yet in Gemini */
  fallbackPromptText: string;
  convId: string;
  userNodeId: string;
  assistantNodeId: string;
}

export type PendingGeminiAction =
  | {
      kind?: 'send';
      payload: SendPromptToGeminiPayload;
      createdAt: number;
    }
  | {
      kind: 'regenerate';
      payload: RegenerateGeminiResponsePayload;
      createdAt: number;
    }
  | {
      kind: 'edit';
      payload: EditGeminiPromptPayload;
      createdAt: number;
    };

/** Messages sent FROM the Folio Chat iframe TO the Gemini content script */
export type FolioToContentMessage =
  | { source: 'folio-ui'; type: 'FOLIO_READY' }
  | { source: 'folio-ui'; type: 'FOLIO_CLOSE_OVERLAY' }
  | { source: 'folio-ui'; type: 'FOLIO_REQUEST_SYNC' }
  | { source: 'folio-ui'; type: 'FOLIO_SEND_PROMPT'; payload: SendPromptToGeminiPayload }
  | { source: 'folio-ui'; type: 'FOLIO_REGENERATE_RESPONSE'; payload: RegenerateGeminiResponsePayload }
  | { source: 'folio-ui'; type: 'FOLIO_EDIT_PROMPT'; payload: EditGeminiPromptPayload }
  | { source: 'folio-ui'; type: 'FOLIO_STOP_GENERATION'; requestId?: string }
  | { source: 'folio-ui'; type: 'FOLIO_OPEN_GEMINI_CHAT'; chatId: string; closeOverlay?: boolean }
  | { source: 'folio-ui'; type: 'FOLIO_NEW_GEMINI_CHAT' }
  | { source: 'folio-ui'; type: 'FOLIO_DELETE_GEMINI_CHATS'; chatIds: string[] }
  | { source: 'folio-ui'; type: 'FOLIO_RENAME_GEMINI_CHAT'; chatId: string; newTitle: string }
  | { source: 'folio-ui'; type: 'FOLIO_PIN_GEMINI_CHAT'; chatId: string }
  | { source: 'folio-ui'; type: 'FOLIO_TOGGLE_DICTATION'; active: boolean }
  | { source: 'folio-ui'; type: 'FOLIO_REQUEST_UI_STATE' }
  | { source: 'folio-ui'; type: 'FOLIO_REQUEST_TOOLS' }
  | { source: 'folio-ui'; type: 'FOLIO_SELECT_MODEL'; modelLabel: string }
  | { source: 'folio-ui'; type: 'FOLIO_SELECT_THINKING_LEVEL'; thinkingLevelLabel: string }
  | { source: 'folio-ui'; type: 'FOLIO_TOGGLE_TOOL'; toolLabel: string }
  | {
      source: 'folio-ui';
      type: 'FOLIO_TOGGLE_TTS';
      targetGeminiChatId: string | null;
      modelTurnIndex: number;
      nodeId: string;
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_RESPONSE_ACTION';
      targetGeminiChatId: string | null;
      modelTurnIndex: number;
      action: GeminiResponseAction;
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_HYDRATE_CANVAS';
      targetGeminiChatId?: string | null;
      title?: string;
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_FETCH_MEDIA';
      requestId: string;
      url: string;
      targetGeminiChatId?: string | null;
      forceRefresh?: boolean;
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_FEEDBACK_RESPONSE';
      targetGeminiChatId: string | null;
      modelTurnIndex: number;
      feedback: 'good' | 'bad';
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_PORTAL_SYNC';
      portalId: string;
      frameUrl: string;
      title: string;
      rect: PortalViewportRect | null;
      clipRect?: PortalClipRect | null;
      fullscreen?: boolean;
      reloadKey?: number;
    }
  | {
      source: 'folio-ui';
      type: 'FOLIO_PORTAL_REMOVE';
      portalId: string;
    }
  | {
      source: 'folio-ui';
      type: 'DRIVE_SYNC_CONNECT';
      requestId?: string;
      customClientId?: string;
    }
  | {
      source: 'folio-ui';
      type: 'DRIVE_SYNC_DISCONNECT';
      requestId?: string;
    }
  | {
      source: 'folio-ui';
      type: 'DRIVE_SYNC_NOW';
      requestId?: string;
      interactive?: boolean;
    }
  | {
      source: 'folio-ui';
      type: 'DRIVE_SYNC_GET_STATUS';
      requestId?: string;
    };

/** Messages sent FROM the Gemini content script TO the Folio Chat iframe */
export type ContentToFolioMessage =
  | { source: 'folio-content'; type: 'GEMINI_CONTEXT_SYNC'; chat: ScrapedGeminiChat }
  | { source: 'folio-content'; type: 'GEMINI_UI_STATE'; state: GeminiUiState }
  | {
      source: 'folio-content';
      type: 'GEMINI_TTS_STATE';
      nodeId: string;
      playing: boolean;
      error?: string;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_ACTION_STATUS';
      message: string;
      ok: boolean;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_MEDIA_RESULT';
      requestId: string;
      url: string;
      dataUrl?: string;
      mimeType?: string;
      error?: string;
      status?: number;
      resyncTriggered?: boolean;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_STREAM_STOPPED';
      requestId?: string;
      geminiChatId: string | null;
      geminiChatUrl: string;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_DICTATION_STATE';
      active: boolean;
      error?: string;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_DICTATION_TEXT';
      text: string;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_DELETE_STATUS';
      deletedCount: number;
      totalCount: number;
      done: boolean;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_RESUME_STREAM';
      requestId: string;
      convId: string;
      userNodeId: string;
      assistantNodeId: string;
    }
  | { source: 'folio-content'; type: 'GEMINI_STREAM_STATUS'; requestId: string; status: 'navigating' | 'creating_branch' | 'sending' | 'thinking' | 'streaming' }
  | { source: 'folio-content'; type: 'GEMINI_STREAM_CHUNK'; requestId: string; text: string; geminiChatId?: string | null }
  | {
      source: 'folio-content';
      type: 'GEMINI_STREAM_DONE';
      requestId: string;
      finalText: string;
      geminiChatId: string | null;
      geminiChatUrl: string;
    }
  | {
      source: 'folio-content';
      type: 'GEMINI_STREAM_ERROR';
      requestId: string;
      error: string;
      partialText?: string;
      geminiChatId?: string | null;
    }
  | {
      source: 'folio-content';
      type: 'DRIVE_SYNC_STATE_UPDATED';
      requestId?: string;
      state: DriveSyncState;
      result?: DriveSyncSummary;
      conversations?: Conversation[];
      tombstones?: ConversationTombstones;
    };

/** Internal MV3 runtime messages between content.ts / extension pages and background.ts */
export type BackgroundDriveSyncRequest =
  | { type: 'DRIVE_SYNC_CONNECT'; customClientId?: string }
  | { type: 'DRIVE_SYNC_DISCONNECT' }
  | { type: 'DRIVE_SYNC_NOW'; interactive?: boolean }
  | { type: 'DRIVE_SYNC_GET_STATUS' };

export interface BackgroundDriveSyncResponse {
  ok: boolean;
  state: DriveSyncState;
  result?: DriveSyncSummary;
  conversations?: Conversation[];
  tombstones?: ConversationTombstones;
  error?: string;
}

export interface BackgroundDriveSyncBroadcast {
  type: 'DRIVE_SYNC_STATE_UPDATED';
  state: DriveSyncState;
  result?: DriveSyncSummary;
  conversations?: Conversation[];
  tombstones?: ConversationTombstones;
}

export type BackgroundCloudSyncRequest =
  | { type: 'CLOUD_SYNC_GET_STATUS' }
  | { type: 'CLOUD_SYNC_SAVE_CONFIG'; config: CloudSyncConfig }
  | { type: 'CLOUD_SYNC_DISCONNECT' }
  | { type: 'CLOUD_SYNC_NOW' }
  | { type: 'CLOUD_SYNC_MIGRATE' };

export interface BackgroundCloudSyncResponse {
  ok: boolean;
  config: CloudSyncConfig;
  state: CloudSyncState;
  summary?: CloudSyncSummary;
  result?: CloudImportResult | null;
  error?: string;
}

export interface BackgroundFetchMediaRequest {
  type: 'FOLIO_FETCH_MEDIA';
  url: string;
}

export type BackgroundFetchMediaResponse =
  | { ok: true; dataUrl: string; mimeType: string; status: number }
  | { ok: false; error: string; status?: number };

export interface BackgroundRequestScfCaptureMessage {
  type: 'FOLIO_REQUEST_SCF_CAPTURE';
}

export interface BackgroundScfHtmlCapturedMessage {
  type: 'FOLIO_SCF_HTML_CAPTURED';
  scfOrigin: string;
  frameUrl?: string;
  html: string;
  title?: string;
  source?: string;
}

export interface BackgroundToggleOverlayMessage {
  type: 'FOLIO_TOGGLE_OVERLAY';
}

export const CHROME_STORAGE_KEYS = {
  CONVERSATIONS: 'folio_chat_conversations_v1',
  CONVERSATION_TOMBSTONES: 'folio_chat_tombstones_v1',
  DRIVE_SYNC_STATE: 'folio_drive_sync_state_v1',
  DRIVE_WEB_AUTH_TOKEN: 'folio_drive_web_auth_token_v1',
  CLOUD_SYNC_CONFIG: 'folio_cloud_sync_config_v1',
  CLOUD_SYNC_STATE: 'folio_cloud_sync_state_v1',
  THEME: 'folio_chat_theme_v1',
  SIDEBAR_COLLAPSED: 'folio_chat_sidebar_collapsed_v1',
  PENDING_ACTION: 'folio_pending_gemini_action_v1',
  COLOR_PREFS: 'folio_branch_color_prefs_v1',
  SHORTCUTS: 'folio_chat_shortcuts_v1',
} as const;
