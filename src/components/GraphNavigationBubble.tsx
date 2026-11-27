import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  GitBranch,
  ListTree,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Conversation } from '../types/chat';
import {
  buildBranchOutline,
  searchConversationNodes,
  type SearchScope,
} from '../utils/branchOutline';
import { darkenHex } from '../utils/branchColors';
import { formatTokenCount } from '../utils/mergeContext';
import { findBranchRootForNode } from '../utils/treeOps';

interface GraphNavigationBubbleProps {
  conversation: Conversation;
  activeNodeId: string | null;
  showUserTiles: boolean;
  onToggleShowUserTiles: (show: boolean) => void;
  onJumpToNode: (nodeId: string, searchQuery?: string) => void;
  onDeleteBranch?: (rootNodeId: string) => void;
}

export function GraphNavigationBubble({
  conversation,
  activeNodeId,
  showUserTiles,
  onToggleShowUserTiles,
  onJumpToNode,
  onDeleteBranch,
}: GraphNavigationBubbleProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [isLabelRevealed, setIsLabelRevealed] = useState(false);
  const revealTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setQuery('');
  }, [conversation.id]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
      }
    };
  }, []);

  const handleRevealEnter = () => {
    if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current);
    revealTimerRef.current = window.setTimeout(() => {
      setIsLabelRevealed(true);
    }, 7000);
  };

  const handleRevealLeave = () => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    setIsLabelRevealed(false);
  };

  const outline = useMemo(() => buildBranchOutline(conversation), [conversation]);
  const activeBranchRootId = useMemo(
    () => findBranchRootForNode(conversation, activeNodeId ?? conversation.activeNodeId),
    [conversation, activeNodeId]
  );

  const searchResults = useMemo(() => {
    if (!query.trim()) return [];
    return searchConversationNodes(conversation, query, searchScope, activeNodeId);
  }, [conversation, query, searchScope, activeNodeId]);

  const isSearching = query.trim().length > 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          handleRevealLeave();
          setIsOpen((prev) => !prev);
        }}
        onMouseEnter={handleRevealEnter}
        onMouseLeave={handleRevealLeave}
        aria-expanded={isOpen}
        data-testid="graph-nav-bubble-toggle"
        aria-label={isOpen ? 'Branch-Navigation schließen' : 'Branch-Navigation und Suche öffnen'}
        className={`inline-flex h-[30px] items-center justify-center rounded-full border px-2 text-xs font-medium shadow-sm backdrop-blur-sm transition-all cursor-pointer whitespace-nowrap ${
          isOpen
            ? 'border-blue-500 bg-blue-600 text-white'
            : 'border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-[#141821]/95 text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:text-blue-700 dark:hover:border-blue-500 dark:hover:text-blue-300'
        }`}
      >
        <ListTree
          className={`h-3.5 w-3.5 shrink-0 ${isOpen ? 'text-white' : 'text-blue-600 dark:text-blue-400'}`}
          aria-hidden="true"
        />
        <span
          className={`inline-flex items-center gap-1.5 overflow-hidden transition-all duration-300 ease-out ${
            isLabelRevealed ? 'max-w-[140px] opacity-100 ml-1.5' : 'max-w-0 opacity-0 ml-0'
          }`}
        >
          <span>Navigation</span>
          {outline.length > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                isOpen
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              {outline.length}
            </span>
          )}
        </span>
      </button>

      {isOpen && (
        <aside
          data-testid="graph-nav-bubble-panel"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          aria-label="Branch-Navigation und Suche"
          className="absolute top-full left-0 mt-1.5 z-40 w-[285px] max-w-[calc(100vw-32px)] max-h-[min(380px,calc(100vh-200px))] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700/90 bg-white/98 dark:bg-[#141821]/98 shadow-xl backdrop-blur-md overflow-hidden"
        >
      {/* Header */}
      <div className="px-3 py-2 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-xs font-display font-semibold text-slate-900 dark:text-slate-100">
          <ListTree className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <span>Zweig-Navigation</span>
        </div>
        <button
          type="button"
          onClick={() => setIsOpen(false)}
          aria-label="Navigation zuklappen"
          title="Zuklappen"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Top Search Bar + Scope Toggle */}
      <div className="p-2.5 border-b border-slate-100 dark:border-slate-800/80 space-y-2 shrink-0">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Titel & Konversation durchsuchen..."
            aria-label="Titel und Konversation durchsuchen"
            data-testid="graph-nav-search-input"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 pl-8 pr-7 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white dark:focus:bg-slate-900 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Suche leeren"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Search Scope Toggle: All Branches vs Current Branch */}
        <div
          role="radiogroup"
          aria-label="Suchbereich"
          className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 p-0.5 text-[11px]"
        >
          <button
            type="button"
            role="radio"
            aria-checked={searchScope === 'all'}
            onClick={() => setSearchScope('all')}
            className={`rounded-md px-2 py-1 font-medium transition-colors ${
              searchScope === 'all'
                ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Alle Branches
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={searchScope === 'current'}
            onClick={() => setSearchScope('current')}
            className={`rounded-md px-2 py-1 font-medium transition-colors ${
              searchScope === 'current'
                ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Aktueller Branch
          </button>
        </div>

        {/* Display Option: Show/Hide "Du" Tiles in 2D Tree */}
        <label className="flex items-center justify-between gap-2 rounded-lg bg-slate-50/90 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer select-none">
          <span className="font-medium">„Du“-Kacheln anzeigen</span>
          <input
            type="checkbox"
            checked={showUserTiles}
            onChange={(e) => onToggleShowUserTiles(e.target.checked)}
            data-testid="toggle-user-tiles-checkbox"
            className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500 cursor-pointer"
          />
        </label>
      </div>

      {/* Body: Search Results OR Indented Branch Entry Outline */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {isSearching ? (
          searchResults.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-slate-400">
              Keine Treffer für „{query.trim()}“.
            </div>
          ) : (
            searchResults.map((hit) => (
              <button
                key={`${hit.nodeId}_${hit.matchedIn}`}
                type="button"
                onClick={() => onJumpToNode(hit.nodeId, query.trim())}
                className="w-full text-left rounded-lg border border-transparent hover:border-slate-200 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/70 px-2.5 py-2 transition-colors space-y-1 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-1.5 text-[11px]">
                  <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                    {hit.branchTitle}
                  </span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide shrink-0 ${
                      hit.matchQuality === 'exact'
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {hit.matchQuality === 'exact' ? 'Exakt' : 'Ähnlich'}
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400 line-clamp-2">
                  {hit.matchedIn === 'title' ? 'Titel-Treffer' : hit.snippet}
                </p>
              </button>
            ))
          )
        ) : outline.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-slate-400">
            Noch keine Zweige vorhanden.
          </div>
        ) : (
          outline.map((entry) => {
            const isActive = entry.rootNodeId === activeBranchRootId;
            return (
              <div
                key={entry.rootNodeId}
                className={`group relative flex items-center rounded-lg transition-colors ${
                  isActive
                    ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-200 font-medium'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onJumpToNode(entry.leafNodeId)}
                  style={{
                    paddingLeft: `${8 + Math.min(entry.depth, 6) * 14}px`,
                  }}
                  className={`flex-1 min-w-0 text-left py-1.5 flex items-center gap-1.5 text-xs cursor-pointer ${
                    onDeleteBranch ? 'pr-7' : 'pr-2.5'
                  }`}
                >
                  {entry.depth > 0 ? (
                    <ChevronRight
                      className="h-3 w-3 text-slate-400 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <GitBranch
                      className="h-3 w-3 text-blue-600 dark:text-blue-400 shrink-0"
                      aria-hidden="true"
                    />
                  )}

                  {entry.color && (
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0 border"
                      style={{
                        backgroundColor: entry.color,
                        borderColor: darkenHex(entry.color, 0.65),
                      }}
                      aria-hidden="true"
                    />
                  )}

                  <span className="truncate flex-1">{entry.title}</span>

                  <span
                    title={`${entry.messageCount} Nachrichten · ~${entry.totalTokens} Tokens`}
                    className="font-mono text-[10px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0"
                  >
                    {formatTokenCount(entry.totalTokens)}t
                  </span>
                </button>

                {onDeleteBranch && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteBranch(entry.rootNodeId);
                    }}
                    aria-label={
                      entry.depth === 0
                        ? `Hauptchat „${entry.title}“ und alle Sub-Branches löschen`
                        : `Branch „${entry.title}“ löschen`
                    }
                    title={
                      entry.depth === 0
                        ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                        : 'Diesen Branch (und zugehörigen Gemini-Chat) löschen'
                    }
                    className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-5.5 w-5.5 items-center justify-center rounded-md text-slate-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/60 dark:hover:text-red-400 transition-all cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
        </aside>
      )}
    </div>
  );
}
