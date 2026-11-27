import { useEffect, useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import { normalizeMathDelimiters } from '../utils/mathNormalize';
import {
  Ban,
  Check,
  ExternalLink,
  GitBranchPlus,
  MessageSquare,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatNode } from '../types/chat';
import {
  FOLIO_MARKDOWN_COMPONENTS,
  FOLIO_REHYPE_PLUGINS,
  FOLIO_REMARK_PLUGINS,
  folioUrlTransform,
} from './MarkdownRenderers';

interface NodeInspectorProps {
  node: ChatNode;
  depth: number;
  childCount: number;
  canDelete: boolean;
  isRootBranch?: boolean;
  isStreaming: boolean;
  onClose: () => void;
  onOpenInChat: (nodeId: string) => void;
  onOpenGeminiChat?: (chatId: string) => void;
  onBranchAndSend: (parentId: string, prompt: string, branchLabel?: string) => void;
  onRenameBranch: (nodeId: string, label: string) => void;
  onToggleAbandoned: (nodeId: string) => void;
  onDeleteSubtree: (nodeId: string) => void;
}

export function NodeInspector({
  node,
  depth,
  childCount,
  canDelete,
  isRootBranch = false,
  isStreaming,
  onClose,
  onOpenInChat,
  onOpenGeminiChat,
  onBranchAndSend,
  onRenameBranch,
  onToggleAbandoned,
  onDeleteSubtree,
}: NodeInspectorProps) {
  const [replyText, setReplyText] = useState('');
  const [newBranchLabel, setNewBranchLabel] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [labelDraft, setLabelDraft] = useState(node.branchLabel ?? '');

  useEffect(() => {
    setLabelDraft(node.branchLabel ?? '');
    setIsRenaming(false);
    setReplyText('');
    setNewBranchLabel('');
  }, [node.id]);

  useEffect(() => {
    if (!isRenaming) {
      setLabelDraft(node.branchLabel ?? '');
    }
  }, [node.branchLabel, isRenaming]);

  const isAbandoned = node.status === 'abandoned';

  const handleRenameSubmit = (e: FormEvent) => {
    e.preventDefault();
    onRenameBranch(node.id, labelDraft.trim());
    setIsRenaming(false);
  };

  const handleQuickBranchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || isStreaming) return;
    onBranchAndSend(node.id, trimmed, newBranchLabel.trim() || undefined);
    setReplyText('');
    setNewBranchLabel('');
  };

  return (
    <aside
      aria-label="Knoten-Details"
      className="w-full sm:w-[370px] shrink-0 h-full border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11151E] flex flex-col"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span className="font-medium text-slate-800 dark:text-slate-200">
              {node.role === 'user' ? 'Du' : 'Gemini'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Ebene {depth + 1}</span>
            <span aria-hidden="true">·</span>
            <span>
              {childCount} {childCount === 1 ? 'Kind' : 'Kinder'}
            </span>
            {isAbandoned && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 dark:text-amber-400 font-medium">
                  Abgebrochen
                </span>
              </>
            )}
          </div>

          {isRenaming ? (
            <form onSubmit={handleRenameSubmit} className="mt-1.5 flex items-center gap-1.5">
              <input
                type="text"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setLabelDraft(node.branchLabel ?? '');
                    setIsRenaming(false);
                  }
                }}
                placeholder="Branch-Name..."
                aria-label="Branch-Name bearbeiten"
                autoFocus
                className="flex-1 min-w-0 rounded-md border border-blue-500 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="Branch-Name speichern"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-700"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLabelDraft(node.branchLabel ?? '');
                  setIsRenaming(false);
                }}
                aria-label="Umbenennen abbrechen"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </form>
          ) : (
            <div className="mt-0.5 flex items-center gap-1.5">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {node.branchLabel || (node.role === 'user' ? 'Nutzer-Nachricht' : 'Gemini-Antwort')}
              </h2>
              <button
                type="button"
                onClick={() => setIsRenaming(true)}
                aria-label="Branch umbenennen"
                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Knoten-Details schließen"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Full Message Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="chat-markdown text-sm text-slate-800 dark:text-slate-200">
          <ReactMarkdown
            remarkPlugins={FOLIO_REMARK_PLUGINS}
            rehypePlugins={FOLIO_REHYPE_PLUGINS as unknown as Parameters<typeof ReactMarkdown>[0]['rehypePlugins']}
            urlTransform={folioUrlTransform}
            components={FOLIO_MARKDOWN_COMPONENTS}
          >
            {normalizeMathDelimiters(node.content || '*(Leere Nachricht)*')}
          </ReactMarkdown>
        </div>
      </div>

      {/* Node Actions */}
      <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => onOpenInChat(node.id)}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
        >
          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Im Chat öffnen</span>
        </button>

        {node.geminiChatId && onOpenGeminiChat && (
          <button
            type="button"
            onClick={() => onOpenGeminiChat(node.geminiChatId!)}
            title={`Gemini-Chat ${node.geminiChatId} direkt öffnen`}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/60 dark:bg-emerald-950/30 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/60 transition-colors whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>In Gemini</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onToggleAbandoned(node.id)}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
        >
          {isAbandoned ? (
            <>
              <RotateCcw className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>Fortsetzen</span>
            </>
          ) : (
            <>
              <Ban className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span>Branch abbrechen</span>
            </>
          )}
        </button>

        {canDelete && (
          <button
            type="button"
            onClick={() => onDeleteSubtree(node.id)}
            aria-label={
              isRootBranch
                ? 'Gesamten Hauptchat inklusive aller Sub-Branches löschen'
                : 'Diesen Branch löschen'
            }
            title={
              isRootBranch
                ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                : 'Diesen Branch (und zugehörigen Gemini-Chat) löschen'
            }
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 transition-colors whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isRootBranch ? 'Hauptchat löschen' : 'Branch löschen'}</span>
          </button>
        )}
      </div>

      {/* Quick Branch Reply Composer */}
      {node.role === 'model' && (
        <form
          onSubmit={handleQuickBranchSubmit}
          className="p-3.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#0D1017]/80 space-y-2 shrink-0"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <GitBranchPlus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>Neuen Branch ab hier starten</span>
          </div>

          <input
            type="text"
            value={newBranchLabel}
            onChange={(e) => setNewBranchLabel(e.target.value)}
            placeholder="Optionaler Branch-Name (z. B. Risiko-Analyse)"
            aria-label="Optionaler Branch-Name"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
          />

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleQuickBranchSubmit(e);
                }
              }}
              placeholder="Neue Richtung oder Rückfrage eingeben..."
              aria-label="Nachricht für neuen Branch"
              className="flex-1 resize-none rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!replyText.trim() || isStreaming}
              aria-label="Branch-Nachricht senden"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}
