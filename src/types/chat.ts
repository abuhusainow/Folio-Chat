export type MessageRole = 'user' | 'model';

export type BranchStatus = 'active' | 'abandoned';

export type BranchColorScope = 'subtree' | 'branch';

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export type ThinkingLevelId = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

export type IntelligencePresetId =
  | 'flash-lite-instant'
  | 'flash-lite-smart'
  | 'flash-fast'
  | 'flash-balanced'
  | 'flash-deep'
  | 'flash-max';

export type ContextMode = 'compact' | 'full';

export type WorkspaceViewMode = 'chat' | 'columns' | 'split' | 'graph' | 'notes';

export type TreeOrientation = 'vertical' | 'horizontal';

export type TreeLayoutStyle = 'spine' | 'symmetric' | 'column';

export type TreePositionMarkerStyle = 'badges' | 'radar';

export interface ActiveViewportMarker {
  /** Node ID currently visible in the chat/column viewport */
  nodeId: string;
  /** Column root ID (in Spalten) or 'main' (in Flow/Split) */
  windowId: string;
  /** 1-based zero-padded column badge (e.g. "01", "02") in Spalten */
  windowNumber?: string;
  /** Window/branch display label */
  windowLabel?: string;
  /** True for the currently focused window/view */
  isFocused: boolean;
  /** Accent hex color for this viewport marker */
  color: string;
}

export interface DraftBranchState {
  parentId: string;
  sourceQuote?: string;
  suggestedLabel?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** Base64 data URL (used for inline preview and transferring to Gemini) */
  dataUrl: string;
}

export interface QueuedBranchItem {
  id: string;
  conversationId: string;
  parentNodeId: string;
  sourceQuote?: string;
  prompt: string;
  includeSummary: boolean;
  createdAt: number;
}

export interface ChatNode {
  id: string;
  parentId: string | null;
  role: MessageRole;
  content: string;
  createdAt: number;
  branchLabel?: string;
  sourceQuote?: string;
  isBranchStart?: boolean;
  status?: BranchStatus;
  model?: GeminiModelId;
  presetId?: IntelligencePresetId;
  /** Native Gemini model label captured in Extension mode (e.g. "Pro", "Thinking", "Fast") */
  geminiModelLabel?: string;
  error?: string;
  /** Native Gemini chat ID (/app/<id>) backing this branch segment */
  geminiChatId?: string;
  /** Full URL to the native Gemini chat backing this branch segment */
  geminiChatUrl?: string;
  /** Optional custom pastel color hex for this branch (set on the branch root node) */
  branchColor?: string;
  /** Whether `branchColor` applies to this branch + all sub-branches ('subtree') or only this branch ('branch') */
  branchColorScope?: BranchColorScope;
  /** Cached estimated token count for this tile */
  tokenCount?: number;
  /** Visual convergence endpoint node IDs (1 per source branch/independent tile) */
  mergeParentIds?: string[];
  /** Exact full provenance list of all selected tile IDs that fed into this merged branch */
  mergeSourceNodeIds?: string[];
  /** Optional files/images attached to this user message */
  attachments?: ChatAttachment[];
  /** Persisted Gemini feedback ('good' | 'bad') for model responses */
  feedback?: 'good' | 'bad';
}

export interface HighlightAnchor {
  exact: string;
  prefix?: string;
  suffix?: string;
  occurrenceIndex?: number;
}

export interface ChatNoteHighlight {
  id: string;
  nodeId: string;
  quote: string;
  anchor?: HighlightAnchor;
  color: string;
  emoji: string;
  title?: string;
  note: string;
  sourceBranchLabel?: string;
  orphaned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type NoteDocumentBlock =
  | { id: string; type: 'thought'; content: string }
  | { id: string; type: 'callout'; highlightId: string };

export interface ConversationNotes {
  docTitle: string;
  highlights: ChatNoteHighlight[];
  blocks: NoteDocumentBlock[];
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  rootIds: string[];
  nodes: Record<string, ChatNode>;
  activeNodeId: string | null;
  model: GeminiModelId;
  presetId?: IntelligencePresetId;
  contextMode?: ContextMode;
  /** Native Gemini chat ID of the root/main thread */
  rootGeminiChatId?: string;
  /** All native Gemini chat IDs (root + branches) tracked in this Folio tree */
  linkedGeminiChatIds?: string[];
  /** Whether this conversation is pinned at the top of the sidebar */
  pinned?: boolean;
  /** Optional highlights and structured notes document for this conversation */
  notes?: ConversationNotes;
  /** Tombstones for deleted branch/node IDs (`nodeId -> deletedAtMs`) so Drive Sync never resurrects deleted branches */
  deletedNodeIds?: Record<string, number>;
}

export interface IntelligencePreset {
  id: IntelligencePresetId;
  model: GeminiModelId;
  thinkingLevel: ThinkingLevelId;
  label: string;
  shortLabel: string;
  description: string;
}

export const INTELLIGENCE_PRESETS: IntelligencePreset[] = [
  {
    id: 'flash-lite-instant',
    model: 'gemini-3.1-flash-lite',
    thinkingLevel: 'MINIMAL',
    label: 'Sofort · Flash Lite',
    shortLabel: 'Sofort (Flash Lite)',
    description: 'Standard für sofortige Chat-Antworten (< 1s Start, geringster Tokenverbrauch)',
  },
  {
    id: 'flash-lite-smart',
    model: 'gemini-3.1-flash-lite',
    thinkingLevel: 'LOW',
    label: 'Schnell · Flash Lite+',
    shortLabel: 'Schnell (Flash Lite+)',
    description: 'Sehr schneller Start (~1,5s) mit leichtem Mitdenken',
  },
  {
    id: 'flash-fast',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'LOW',
    label: 'Standard · Flash 4',
    shortLabel: 'Standard (Flash 4)',
    description: 'Gemini 4 Flash mit leichtem Reasoning für strukturierte Antworten',
  },
  {
    id: 'flash-balanced',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'MEDIUM',
    label: 'Ausgewogen · Flash 4',
    shortLabel: 'Ausgewogen (Flash 4)',
    description: 'Gute Balance aus Denktiefe, Antwortgeschwindigkeit und Tokenverbrauch',
  },
  {
    id: 'flash-deep',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'HIGH',
    label: 'Tief · Flash 4',
    shortLabel: 'Tief (Flash 4)',
    description: 'Gründliches Reasoning für komplexe Architektur- und Analysefragen',
  },
  {
    id: 'flash-max',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'XHIGH',
    label: 'Maximal · Flash 4',
    shortLabel: 'Maximal (Flash 4)',
    description: 'Maximale Denktiefe für anspruchsvolle mehrstufige Probleme',
  },
];

export const DEFAULT_PRESET_ID: IntelligencePresetId = 'flash-lite-instant';

/**
 * Resolves a preset ID (with graceful fallback for older stored conversations
 * that only saved `model: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite'`).
 */
export function resolveIntelligencePreset(
  presetId?: string,
  legacyModel?: GeminiModelId
): IntelligencePreset {
  if (presetId) {
    const found = INTELLIGENCE_PRESETS.find((p) => p.id === presetId);
    if (found) return found;
  }
  if (legacyModel === 'gemini-3.1-flash-lite') {
    return INTELLIGENCE_PRESETS[0];
  }
  if (legacyModel === 'gemini-4-hydrogen') {
    return INTELLIGENCE_PRESETS.find((p) => p.id === 'flash-fast') ?? INTELLIGENCE_PRESETS[0];
  }
  return INTELLIGENCE_PRESETS.find((p) => p.id === DEFAULT_PRESET_ID) ?? INTELLIGENCE_PRESETS[0];
}

/**
 * Resolves the display badge label for an assistant node:
 * - In Extension mode, prefers the live native Gemini model label (`geminiModelLabel`, e.g. "Pro" / "Thinking").
 * - In Standalone mode, falls back to the resolved Intelligence Preset label.
 */
export function getNodeModelBadgeLabel(node: Pick<ChatNode, 'geminiModelLabel' | 'presetId' | 'model'>): string | null {
  const nativeLabel = node.geminiModelLabel?.trim();
  if (nativeLabel) {
    return nativeLabel;
  }
  if (node.presetId || node.model) {
    return resolveIntelligencePreset(node.presetId, node.model).label;
  }
  return null;
}
