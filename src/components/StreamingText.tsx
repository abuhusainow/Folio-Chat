import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { WorkspaceViewMode } from '../types/chat';
import {
  rehypeBranchHighlights,
  type TextBranchHighlight,
} from '../utils/branchHighlights';
import { normalizeMathDelimiters } from '../utils/mathNormalize';
import { SuggestedPromptProvider } from './GeminiHoverLink';
import { GeminiChatIdContext } from './GeminiChatContext';
import {
  BranchHighlightContext,
  FOLIO_MARKDOWN_COMPONENTS,
  FOLIO_REHYPE_PLUGINS,
  FOLIO_REMARK_PLUGINS,
  folioUrlTransform,
  MarkdownStreamingContext,
  type BranchHighlightContextValue,
} from './MarkdownRenderers';

interface MarkdownGuardProps {
  fallbackText: string;
  children: ReactNode;
}

interface MarkdownGuardState {
  hasError: boolean;
  prevText: string;
}

/**
 * Local guard around ReactMarkdown so an unusual partial streaming Markdown/GFM
 * sequence can never bubble up and unmount the chat workspace.
 */
class MarkdownGuard extends Component<MarkdownGuardProps, MarkdownGuardState> {
  constructor(props: MarkdownGuardProps) {
    super(props);
    this.state = { hasError: false, prevText: props.fallbackText };
  }

  static getDerivedStateFromError(): Partial<MarkdownGuardState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: MarkdownGuardProps,
    state: MarkdownGuardState
  ): MarkdownGuardState | null {
    if (props.fallbackText !== state.prevText) {
      return {
        hasError: false,
        prevText: props.fallbackText,
      };
    }
    return null;
  }

  componentDidCatch(error: Error) {
    console.warn('Markdown rendering fallback triggered:', error.message);
  }

  render() {
    if (this.state.hasError) {
      return <p className="whitespace-pre-wrap break-words">{this.props.fallbackText}</p>;
    }
    return this.props.children;
  }
}

interface StreamingTextProps {
  text: string;
  isStreaming: boolean;
  phase?: 'thinking' | 'streaming';
  className?: string;
  geminiChatId?: string | null;
  onSuggestedPrompt?: (promptText: string) => void;
  branchHighlights?: TextBranchHighlight[];
  viewMode?: WorkspaceViewMode;
  onBranchHighlightClick?: (highlights: TextBranchHighlight[], anchorRect: DOMRect) => void;
}

/**
 * Renders live streaming tokens smoothly at 60fps using a single leak-free
 * requestAnimationFrame loop (never scheduling inside state updaters),
 * then snaps cleanly to full Markdown + KaTeX math upon completion.
 */
export function StreamingText({
  text,
  isStreaming,
  phase = 'streaming',
  className = '',
  geminiChatId = null,
  onSuggestedPrompt,
  branchHighlights,
  viewMode,
  onBranchHighlightClick,
}: StreamingTextProps) {
  const safeText = typeof text === 'string' ? text : '';
  const [displayedLength, setDisplayedLength] = useState(safeText.length);
  const displayedRef = useRef(safeText.length);
  const targetTextRef = useRef(safeText);
  const rafIdRef = useRef<number | null>(null);

  targetTextRef.current = safeText;

  useEffect(() => {
    const cancelPending = () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };

    if (!isStreaming) {
      cancelPending();
      displayedRef.current = safeText.length;
      setDisplayedLength(safeText.length);
      return;
    }

    if (safeText.length < displayedRef.current) {
      cancelPending();
      displayedRef.current = safeText.length;
      setDisplayedLength(safeText.length);
      return;
    }

    if (displayedRef.current >= safeText.length || rafIdRef.current !== null) {
      return;
    }

    const tick = () => {
      rafIdRef.current = null;
      const targetLen = targetTextRef.current.length;
      const prev = displayedRef.current;
      const remaining = targetLen - prev;

      if (remaining <= 0) {
        return;
      }

      const advance = remaining <= 18 ? remaining : Math.max(14, Math.ceil(remaining * 0.48));
      let next = Math.min(targetLen, prev + advance);
      if (next > 0 && next < targetLen) {
        const lastCode = targetTextRef.current.charCodeAt(next - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
          next = Math.min(targetLen, next + 1);
        }
      }
      displayedRef.current = next;
      setDisplayedLength(next);

      if (next < targetLen) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [safeText, isStreaming]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const visibleText = isStreaming ? safeText.slice(0, displayedLength) : safeText;
  const renderedMarkdown = useMemo(() => normalizeMathDelimiters(visibleText), [visibleText]);

  const activeHighlights = !isStreaming && branchHighlights && branchHighlights.length > 0
    ? branchHighlights
    : null;

  const rehypePlugins = useMemo(() => {
    if (!activeHighlights) {
      return FOLIO_REHYPE_PLUGINS as unknown as Parameters<typeof ReactMarkdown>[0]['rehypePlugins'];
    }
    return [
      ...FOLIO_REHYPE_PLUGINS,
      () => rehypeBranchHighlights(activeHighlights),
    ] as unknown as Parameters<typeof ReactMarkdown>[0]['rehypePlugins'];
  }, [activeHighlights]);

  const branchHighlightCtx = useMemo<BranchHighlightContextValue | null>(() => {
    if (!activeHighlights) return null;
    const highlightsById = new Map<string, TextBranchHighlight>();
    for (const h of activeHighlights) {
      highlightsById.set(h.id, h);
    }
    return {
      highlightsById,
      viewMode,
      onHighlightClick: onBranchHighlightClick,
    };
  }, [activeHighlights, viewMode, onBranchHighlightClick]);

  if (isStreaming && !safeText) {
    return (
      <div
        data-testid="live-stream-cursor"
        className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400"
      >
        <span>{phase === 'thinking' ? 'Denkt kurz nach…' : 'Antwortet…'}</span>
        <span
          aria-hidden="true"
          className="inline-block h-3.5 w-0.5 bg-blue-600 dark:bg-blue-400 animate-pulse"
        />
      </div>
    );
  }

  return (
    <div
      data-testid={isStreaming ? 'live-stream-cursor' : undefined}
      className={`chat-markdown ${isStreaming ? 'chat-markdown-streaming' : ''} ${className}`}
    >
      <MarkdownGuard fallbackText={visibleText}>
        <GeminiChatIdContext.Provider value={geminiChatId ?? null}>
          <MarkdownStreamingContext.Provider value={isStreaming}>
            <SuggestedPromptProvider value={onSuggestedPrompt}>
              <BranchHighlightContext.Provider value={branchHighlightCtx}>
                <ReactMarkdown
                  remarkPlugins={FOLIO_REMARK_PLUGINS}
                  rehypePlugins={rehypePlugins}
                  urlTransform={folioUrlTransform}
                  components={FOLIO_MARKDOWN_COMPONENTS}
                >
                  {renderedMarkdown}
                </ReactMarkdown>
              </BranchHighlightContext.Provider>
            </SuggestedPromptProvider>
          </MarkdownStreamingContext.Provider>
        </GeminiChatIdContext.Provider>
      </MarkdownGuard>
    </div>
  );
}
