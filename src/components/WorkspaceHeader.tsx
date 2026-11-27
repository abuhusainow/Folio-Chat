import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Columns2,
  ExternalLink,
  Highlighter,
  Menu,
  MessageSquareText,
  Network,
  NotebookPen,
  PanelLeftOpen,
  PanelsTopLeft,
  RefreshCw,
} from 'lucide-react';
import type { Conversation, WorkspaceViewMode } from '../types/chat';
import { getActiveBranchBreadcrumb, getBranchStats } from '../utils/treeOps';
import { collectLinkedGeminiChatIds } from '../utils/geminiSync';
import type { BranchHighlightVisibility } from '../utils/branchHighlights';

interface WorkspaceHeaderProps {
  conversation: Conversation;
  viewMode: WorkspaceViewMode;
  isSidebarCollapsed: boolean;
  isFloatingGraphOpen: boolean;
  highlightVisibility: BranchHighlightVisibility;
  onChangeHighlightVisibility: (next: BranchHighlightVisibility) => void;
  unreadNotesCount?: number;
  isExtensionMode?: boolean;
  geminiStatusText?: string | null;
  onChangeViewMode: (mode: WorkspaceViewMode) => void;
  onOpenMobileSidebar: () => void;
  onExpandDesktopSidebar: () => void;
  onToggleFloatingGraph: () => void;
  onSyncWithGemini?: () => void;
  onReturnToGemini?: () => void;
  toggleOverlayShortcutLabel?: string;
}

export function WorkspaceHeader({
  conversation,
  viewMode,
  isSidebarCollapsed,
  isFloatingGraphOpen,
  highlightVisibility,
  onChangeHighlightVisibility,
  unreadNotesCount = 0,
  isExtensionMode = false,
  geminiStatusText,
  onChangeViewMode,
  onOpenMobileSidebar,
  onExpandDesktopSidebar,
  onToggleFloatingGraph,
  onSyncWithGemini,
  onReturnToGemini,
  toggleOverlayShortcutLabel = 'Alt+F',
}: WorkspaceHeaderProps) {
  const [highlightMenuOpen, setHighlightMenuOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const highlightMenuRef = useRef<HTMLDivElement | null>(null);
  const highlightBtnRef = useRef<HTMLButtonElement | null>(null);
  const syncMenuRef = useRef<HTMLDivElement | null>(null);
  const syncBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (viewMode === 'graph') {
      setHighlightMenuOpen(false);
    }
  }, [viewMode]);

  useEffect(() => {
    if (!highlightMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (highlightMenuRef.current && !highlightMenuRef.current.contains(e.target as Node)) {
        setHighlightMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setHighlightMenuOpen(false);
        highlightBtnRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [highlightMenuOpen]);

  useEffect(() => {
    if (!syncMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (syncMenuRef.current && !syncMenuRef.current.contains(e.target as Node)) {
        setSyncMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSyncMenuOpen(false);
        syncBtnRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [syncMenuOpen]);

  const anyHighlightsActive =
    highlightVisibility.enabled &&
    (highlightVisibility.showBranches ||
      highlightVisibility.showQueued ||
      highlightVisibility.showNotes);

  const breadcrumbs = getActiveBranchBreadcrumb(conversation, conversation.activeNodeId);
  const stats = getBranchStats(conversation);
  const linkedGeminiCount = collectLinkedGeminiChatIds(conversation).length;

  return (
    <header className="relative z-40 h-13 shrink-0 border-b border-slate-200/75 dark:border-slate-800/85 bg-white/95 dark:bg-[#11151E]/95 backdrop-blur-sm px-3 sm:px-4 flex items-center justify-between gap-2">
      {/* Left Zone: Quiet Identity Only */}
      <div className="flex-1 min-w-0 flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          aria-label="Seitenleiste öffnen"
          className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </button>

        {isSidebarCollapsed && (
          <button
            type="button"
            onClick={onExpandDesktopSidebar}
            aria-label="Chats einblenden"
            title="Chats einblenden"
            className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        <div className="min-w-0 flex items-center gap-1.5 text-sm">
          <h1
            title={conversation.title || 'Neuer Chat'}
            className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[140px] sm:max-w-[220px]"
          >
            {conversation.title || 'Neuer Chat'}
          </h1>

          {stats.branchCount > 1 && (
            <span
              title={breadcrumbs.length > 0 ? breadcrumbs.join(' / ') : undefined}
              className="hidden xl:inline text-xs text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap shrink-0"
            >
              · {stats.branchCount} Branches
            </span>
          )}
        </div>
      </div>

      {/* Center Zone: Dead-Center Segmented View Switcher */}
      <div
        role="tablist"
        aria-label="Ansichtsmodus"
        onKeyDown={(e) => {
          if (
            e.key !== 'ArrowLeft' &&
            e.key !== 'ArrowRight' &&
            e.key !== 'Home' &&
            e.key !== 'End'
          ) {
            return;
          }
          const tabs = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
          ).filter((el) => el.offsetParent !== null);
          if (tabs.length === 0) return;
          const currentIndex = tabs.indexOf(document.activeElement as HTMLButtonElement);
          if (currentIndex === -1) return;
          e.preventDefault();
          let nextIndex = currentIndex;
          if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
          else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
          else if (e.key === 'Home') nextIndex = 0;
          else if (e.key === 'End') nextIndex = tabs.length - 1;
          tabs[nextIndex].focus();
          tabs[nextIndex].click();
        }}
        className="inline-flex items-center gap-0.5 rounded-lg bg-slate-100/90 dark:bg-slate-800/75 p-0.5 shrink-0"
      >
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'chat'}
          onClick={() => onChangeViewMode('chat')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            viewMode === 'chat'
              ? 'bg-white dark:bg-[#1A202E] text-slate-900 dark:text-white shadow-xs'
              : viewMode === 'split'
                ? 'bg-white dark:bg-[#1A202E] md:bg-transparent md:dark:bg-transparent text-slate-900 dark:text-white md:text-slate-600 md:dark:text-slate-400 shadow-xs md:shadow-none md:hover:text-slate-900 md:dark:hover:text-slate-200'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Flow</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'columns'}
          onClick={() => onChangeViewMode('columns')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            viewMode === 'columns'
              ? 'bg-white dark:bg-[#1A202E] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <PanelsTopLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Spalten</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'split'}
          onClick={() => onChangeViewMode('split')}
          className={`hidden md:inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            viewMode === 'split'
              ? 'bg-white dark:bg-[#1A202E] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Split</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'graph'}
          onClick={() => onChangeViewMode('graph')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            viewMode === 'graph'
              ? 'bg-white dark:bg-[#1A202E] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Network className="h-3.5 w-3.5" aria-hidden="true" />
          <span>2D-Baum</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'notes'}
          onClick={() => onChangeViewMode('notes')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            viewMode === 'notes'
              ? 'bg-white dark:bg-[#1A202E] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Notes</span>
          {unreadNotesCount > 0 && viewMode !== 'notes' && (
            <span className="text-[10.5px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
              • {unreadNotesCount}
            </span>
          )}
        </button>
      </div>

      {/* Right Zone: Max 4 Quiet Controls (Model selector moved into Composer) */}
      <div className="flex-1 flex items-center justify-end gap-1.5 shrink-0">
        {viewMode !== 'graph' && (
          <div ref={highlightMenuRef} className="relative">
            <button
              ref={highlightBtnRef}
              type="button"
              onClick={() => {
                setSyncMenuOpen(false);
                setHighlightMenuOpen((prev) => !prev);
              }}
              aria-haspopup="menu"
              aria-expanded={highlightMenuOpen}
              aria-label="Text-Markierungen ein- oder ausblenden"
              title={
                anyHighlightsActive
                  ? 'Text-Markierungen: Aktiv (Klicken zum Anpassen oder Ausblenden)'
                  : 'Text-Markierungen: Ausgeblendet (Klicken zum Einblenden)'
              }
              data-testid="highlight-visibility-menu-btn"
              className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
                anyHighlightsActive
                  ? 'bg-blue-50/90 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100/80 dark:hover:bg-blue-900/50'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
            >
              <Highlighter className="h-4 w-4" aria-hidden="true" />
              {anyHighlightsActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-blue-600 dark:bg-blue-400"
                />
              )}
            </button>

            {highlightMenuOpen && (
              <div
                role="menu"
                data-testid="highlight-visibility-menu"
                className="absolute right-0 top-full mt-1.5 z-50 w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1.5 shadow-xl text-xs"
              >
                <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Text-Markierungen
                </div>

                {/* Master Toggle */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={highlightVisibility.enabled}
                  data-testid="highlight-toggle-master"
                  onClick={() => {
                    const nextEnabled = !highlightVisibility.enabled;
                    const allOff =
                      !highlightVisibility.showBranches &&
                      !highlightVisibility.showQueued &&
                      !highlightVisibility.showNotes;
                    onChangeHighlightVisibility({
                      ...highlightVisibility,
                      enabled: nextEnabled,
                      showBranches: nextEnabled && allOff ? true : highlightVisibility.showBranches,
                      showQueued: nextEnabled && allOff ? true : highlightVisibility.showQueued,
                      showNotes: nextEnabled && allOff ? true : highlightVisibility.showNotes,
                    });
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    Markierungen anzeigen
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-4.5 w-8 items-center rounded-full transition-colors shrink-0 ${
                      highlightVisibility.enabled
                        ? 'bg-blue-600'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                        highlightVisibility.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                {/* Sub-toggle: Established Branches */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={highlightVisibility.enabled && highlightVisibility.showBranches}
                  data-testid="highlight-toggle-branches"
                  onClick={() => {
                    const nextShow = highlightVisibility.enabled
                      ? !highlightVisibility.showBranches
                      : true;
                    onChangeHighlightVisibility({
                      ...highlightVisibility,
                      enabled:
                        nextShow || highlightVisibility.showQueued || highlightVisibility.showNotes,
                      showBranches: nextShow,
                    });
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer ${
                    !highlightVisibility.enabled ? 'opacity-55' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className="inline-block h-3.5 w-5 rounded-[3px] bg-blue-500/18 border-b-2 border-blue-600/75 dark:border-blue-400/80 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                        Verzweigte Stellen
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                        Rechts verzweigen &amp; Branches
                      </div>
                    </div>
                  </div>
                  {highlightVisibility.enabled && highlightVisibility.showBranches && (
                    <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                  )}
                </button>

                {/* Sub-toggle: Queued ("Vormerken") */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={highlightVisibility.enabled && highlightVisibility.showQueued}
                  data-testid="highlight-toggle-queued"
                  onClick={() => {
                    const nextShow = highlightVisibility.enabled
                      ? !highlightVisibility.showQueued
                      : true;
                    onChangeHighlightVisibility({
                      ...highlightVisibility,
                      enabled:
                        nextShow || highlightVisibility.showBranches || highlightVisibility.showNotes,
                      showQueued: nextShow,
                    });
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer ${
                    !highlightVisibility.enabled ? 'opacity-55' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className="inline-block h-3.5 w-5 rounded-[3px] bg-violet-500/16 border-b-2 border-dashed border-violet-600/80 dark:border-violet-400/80 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                        Vorgemerkte Stellen
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                        Vormerken / Merkliste
                      </div>
                    </div>
                  </div>
                  {highlightVisibility.enabled && highlightVisibility.showQueued && (
                    <Check className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" aria-hidden="true" />
                  )}
                </button>

                {/* Sub-toggle: Note Highlights */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={highlightVisibility.enabled && highlightVisibility.showNotes}
                  data-testid="highlight-toggle-notes"
                  onClick={() => {
                    const nextShow = highlightVisibility.enabled
                      ? !highlightVisibility.showNotes
                      : true;
                    onChangeHighlightVisibility({
                      ...highlightVisibility,
                      enabled:
                        nextShow ||
                        highlightVisibility.showBranches ||
                        highlightVisibility.showQueued,
                      showNotes: nextShow,
                    });
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer ${
                    !highlightVisibility.enabled ? 'opacity-55' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className="inline-block h-3.5 w-5 rounded-[3px] bg-amber-400/25 border-b-2 border-amber-500/80 dark:border-amber-400/80 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                        Notiz-Markierungen
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                        Farbige Textmarkierungen &amp; Notes
                      </div>
                    </div>
                  </div>
                  {highlightVisibility.enabled && highlightVisibility.showNotes && (
                    <Check className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                  )}
                </button>

                <div className="mt-1 pt-1.5 px-2.5 pb-1 border-t border-slate-100 dark:border-slate-800 text-[10.5px] text-slate-400 dark:text-slate-500">
                  Klick auf eine Markierung öffnet den Branch oder die Notiz.
                </div>
              </div>
            )}
          </div>
        )}

        {(viewMode === 'chat' || viewMode === 'columns') && (
          <button
            type="button"
            onClick={onToggleFloatingGraph}
            aria-pressed={isFloatingGraphOpen}
            aria-label="2D-Baum als separates Fenster öffnen"
            title="2D-Baum als separates Fenster öffnen"
            className={`hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
              isFloatingGraphOpen
                ? 'bg-blue-50/90 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100'
            }`}
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        {isExtensionMode && (
          <>
            {/* Consolidated Gemini Status & Sync Pill */}
            <div ref={syncMenuRef} className="relative">
              <button
                ref={syncBtnRef}
                type="button"
                onClick={() => {
                  setHighlightMenuOpen(false);
                  setSyncMenuOpen((prev) => !prev);
                }}
                aria-haspopup="menu"
                aria-expanded={syncMenuOpen}
                title={
                  geminiStatusText
                    ? geminiStatusText
                    : linkedGeminiCount > 0
                      ? `${linkedGeminiCount} verknüpfte Gemini-${linkedGeminiCount === 1 ? 'Chat' : 'Chats'} · Klicken zum Synchronisieren`
                      : 'Gemini verbunden · Klicken zum Synchronisieren'
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span
                  className={`h-2 w-2 rounded-full bg-emerald-500 shrink-0 ${
                    geminiStatusText ? 'animate-pulse' : ''
                  }`}
                  aria-hidden="true"
                />
                {geminiStatusText ? (
                  <span className="hidden xl:inline max-w-[120px] truncate text-emerald-700 dark:text-emerald-300">
                    {geminiStatusText}
                  </span>
                ) : (
                  <span className="tabular-nums">{linkedGeminiCount}</span>
                )}
                <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              {syncMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-1.5 z-50 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-2 shadow-xl text-xs space-y-1.5"
                >
                  <div className="px-2 py-1 flex items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {geminiStatusText
                        ? geminiStatusText
                        : linkedGeminiCount > 0
                          ? `${linkedGeminiCount} verknüpfte Gemini-${linkedGeminiCount === 1 ? 'Chat' : 'Chats'}`
                          : 'Gemini verbunden'}
                    </span>
                  </div>

                  {onSyncWithGemini && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSyncMenuOpen(false);
                        onSyncWithGemini();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg bg-slate-100/90 dark:bg-slate-800 px-2.5 py-1.5 font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Mit Gemini synchronisieren</span>
                    </button>
                  )}

                  <div className="px-2 pt-1 border-t border-slate-100 dark:border-slate-800 text-[10.5px] leading-snug text-slate-400 dark:text-slate-500">
                    Branches werden automatisch als einzelne Gemini-Chats verknüpft.
                  </div>
                </div>
              )}
            </div>

            {onReturnToGemini && (
              <button
                type="button"
                onClick={onReturnToGemini}
                title={`Zurück zur normalen Gemini-Ansicht (${toggleOverlayShortcutLabel})`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Gemini</span>
              </button>
            )}
          </>
        )}
      </div>
    </header>
  );
}
