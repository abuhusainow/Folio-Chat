import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  GitBranch,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { Conversation } from '../types/chat';
import { getBranchStats } from '../utils/treeOps';

interface SidebarProps {
  conversations: Conversation[];
  activeConversationId: string;
  isOpenMobile: boolean;
  isCollapsedDesktop: boolean;
  isDark: boolean;
  onCloseMobile: () => void;
  onToggleCollapseDesktop: () => void;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onRenameConversation?: (id: string, newTitle: string) => void;
  onTogglePinConversation?: (id: string) => void;
  onToggleTheme: () => void;
  cloudSyncSlot?: ReactNode;
  footerSlot?: ReactNode;
}

export function Sidebar({
  conversations,
  activeConversationId,
  isOpenMobile,
  isCollapsedDesktop,
  isDark,
  onCloseMobile,
  onToggleCollapseDesktop,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onRenameConversation,
  onTogglePinConversation,
  onToggleTheme,
  cloudSyncSlot,
  footerSlot,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches);
    setIsDesktopViewport(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    if (renamingId && !conversations.some((c) => c.id === renamingId)) {
      setRenamingId(null);
    }
  }, [renamingId, conversations]);

  useEffect(() => {
    if (isDesktopViewport || !isOpenMobile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !renamingId) {
        e.preventDefault();
        e.stopPropagation();
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktopViewport, isOpenMobile, renamingId, onCloseMobile]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...conversations].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt - a.updatedAt;
    });
    if (!q) return sorted;
    return sorted.filter((c) => {
      if (c.title.toLowerCase().includes(q)) return true;
      return Object.values(c.nodes).some(
        (n) =>
          n.content.toLowerCase().includes(q) ||
          (n.branchLabel && n.branchLabel.toLowerCase().includes(q))
      );
    });
  }, [conversations, searchQuery]);

  const content = (
    <div className="flex h-full flex-col bg-white dark:bg-[#11151E] border-r border-slate-200 dark:border-slate-800/90">
      {/* Brand header */}
      <div className="flex items-center justify-between gap-2 px-4 h-14 border-b border-slate-200/80 dark:border-slate-800/80 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white shrink-0">
            <GitBranch className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="font-display text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
            Folio Chat
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleCollapseDesktop}
          aria-label="Chats einklappen"
          title="Chats einklappen"
          className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors shrink-0"
        >
          <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Seitenleiste schließen"
          className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Primary action + Search */}
      <div className="p-3.5 space-y-2.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            onCloseMobile();
          }}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 active:bg-blue-800 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Neuer Chat</span>
        </button>

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Chats durchsuchen..."
            aria-label="Chats durchsuchen"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:bg-white dark:focus:bg-slate-900 focus:outline-none transition-colors"
          />
        </div>
      </div>

      {/* Conversation List */}
      <nav aria-label="Unterhaltungen" className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-1">
        {filteredConversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Keine passenden Chats gefunden.
          </div>
        ) : (
          filteredConversations.map((conv) => {
            const isSelected = conv.id === activeConversationId;
            const stats = getBranchStats(conv);
            const isRenaming = renamingId === conv.id;

            return (
              <div
                key={conv.id}
                className={`group relative flex items-center rounded-lg transition-colors ${
                  isSelected
                    ? 'bg-blue-50/80 dark:bg-blue-950/40 text-slate-950 dark:text-white'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/50'
                }`}
              >
                {isRenaming && onRenameConversation ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const trimmed = renameDraft.trim();
                      if (trimmed) onRenameConversation(conv.id, trimmed);
                      setRenamingId(null);
                    }}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setRenamingId(null);
                      }
                    }}
                    className="flex flex-1 items-center gap-1 px-2.5 py-2"
                  >
                    <input
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setRenamingId(null);
                        }
                      }}
                      autoFocus
                      aria-label="Chat-Titel umbenennen"
                      className="flex-1 min-w-0 rounded-md border border-blue-500 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                    <button
                      type="submit"
                      aria-label="Speichern"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-700 shrink-0 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingId(null)}
                      aria-label="Umbenennen abbrechen"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        onCloseMobile();
                      }}
                      aria-current={isSelected ? 'page' : undefined}
                      className="flex-1 min-w-0 text-left px-3 py-2.5 pr-20 focus-visible:outline-2 focus-visible:outline-blue-600 rounded-lg"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {conv.pinned ? (
                          <Pin
                            className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400"
                            aria-hidden="true"
                          />
                        ) : (
                          <MessageSquare
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isSelected
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate text-[13px] font-medium leading-snug">
                          {conv.title || 'Neuer Chat'}
                        </span>
                      </div>
                      <div className="mt-1 pl-5.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>{stats.totalNodes} Nachr.</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {stats.branchCount} {stats.branchCount === 1 ? 'Branch' : 'Branches'}
                        </span>
                      </div>
                    </button>

                    <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-100 lg:opacity-0 lg:pointer-events-none lg:group-hover:opacity-100 lg:group-hover:pointer-events-auto lg:focus-within:opacity-100 lg:focus-within:pointer-events-auto transition-opacity">
                      {onTogglePinConversation && (
                        <button
                          type="button"
                          onClick={() => onTogglePinConversation(conv.id)}
                          aria-label={conv.pinned ? `Chat "${conv.title}" lösen` : `Chat "${conv.title}" anpinnen`}
                          title={conv.pinned ? 'Lösen (auch in Gemini)' : 'Anpinnen (auch in Gemini)'}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                            conv.pinned
                              ? 'text-blue-600 dark:text-blue-400 hover:bg-blue-100/70 dark:hover:bg-blue-950/60'
                              : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                          }`}
                        >
                          <Pin className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                      {onRenameConversation && (
                        <button
                          type="button"
                          onClick={() => {
                            setRenameDraft(conv.title || '');
                            setRenamingId(conv.id);
                          }}
                          aria-label={`Chat "${conv.title}" umbenennen`}
                          title="Umbenennen (auch in Gemini)"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                      {(conversations.length > 1 || stats.totalNodes > 0) && (
                        <button
                          type="button"
                          onClick={() => onDeleteConversation(conv.id)}
                          aria-label={`Chat "${conv.title}" löschen`}
                          title="Chat und alle verknüpften Gemini-Chats löschen"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/60 dark:hover:text-red-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </nav>

      {/* Footer: Optional slots + Theme toggle */}
      <div className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 shrink-0 space-y-1">
        {cloudSyncSlot}
        {footerSlot}
        <button
          type="button"
          onClick={onToggleTheme}
          className="w-full inline-flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors whitespace-nowrap"
        >
          <span className="inline-flex items-center gap-2">
            {isDark ? (
              <Sun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            )}
            <span>{isDark ? 'Helles Design' : 'Dunkles Design'}</span>
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar (collapsible) — mounted only on lg+ viewports */}
      {isDesktopViewport && !isCollapsedDesktop && (
        <aside className="hidden lg:block w-[264px] shrink-0 h-full">{content}</aside>
      )}

      {/* Mobile slide-over drawer — mounted only on < lg viewports so footerSlot/inputs never duplicate */}
      {!isDesktopViewport && isOpenMobile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Unterhaltungen"
          className="fixed inset-0 z-50 lg:hidden flex"
        >
          <button
            type="button"
            aria-label="Seitenleiste schließen"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 w-[280px] max-w-[85vw] h-full shadow-xl">
            {content}
          </aside>
        </div>
      )}
    </>
  );
}
