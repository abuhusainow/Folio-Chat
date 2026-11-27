import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { WorkspaceViewMode } from '../types/chat';
import {
  darkenHex,
  DEFAULT_HIGHLIGHT_COLOR,
  getNoteHighlightCssVars,
  hexToRgba,
} from '../utils/branchColors';
import {
  getPrimaryHighlight,
  type TextBranchHighlight,
} from '../utils/branchHighlights';
import { GeminiHoverLink } from './GeminiHoverLink';
import {
  GeminiAudioCard,
  GeminiCodeBlock,
  GeminiMediaImage,
  GeminiVideoCard,
  GeminiYouTubeCard,
  parseFolioAudioBlock,
  parseFolioVideoBlock,
  parseFolioYouTubeBlock,
} from './GeminiMedia';
import {
  extractTitleFromHtml,
  InteractiveAppCard,
  isCompleteHtmlDocument,
  isInteractiveHtmlDocument,
  parseFolioAppBlock,
  parseFolioAppFrameBlock,
  parseFolioAppLoadingBlock,
  wrapStandaloneSvgAsHtml,
} from './InteractiveAppCard';

export const MarkdownStreamingContext = createContext<boolean>(false);

export interface BranchHighlightContextValue {
  highlightsById: Map<string, TextBranchHighlight>;
  viewMode?: WorkspaceViewMode;
  onHighlightClick?: (highlights: TextBranchHighlight[], anchorRect: DOMRect) => void;
}

export const BranchHighlightContext = createContext<BranchHighlightContextValue | null>(null);

function GeminiThoughtsBlock({ thoughts }: { thoughts: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      data-testid="gemini-thoughts-block"
      className="my-2.5 rounded-xl border border-slate-200/85 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/50 overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <span>Gedankenprozess</span>
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div className="border-t border-slate-200/75 dark:border-slate-800 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400 whitespace-pre-wrap">
          {thoughts}
        </div>
      )}
    </div>
  );
}

export const FOLIO_REMARK_PLUGINS = [remarkGfm, remarkMath];
export const FOLIO_REHYPE_PLUGINS = [[rehypeKatex, { strict: false, throwOnError: false }]] as const;

/**
 * Custom URL sanitizer for `react-markdown` v10+:
 * `defaultUrlTransform` strips ALL `data:` and `blob:` URLs to `""`, which broke
 * persisted AI-generated images (`data:image/png;base64,...`, `data:image/webp;...`)
 * and live Gemini `blob:https://gemini.google.com/...` image previews!
 * This explicitly allows safe image `data:image/*` (excluding SVG script vectors),
 * `blob:https://` / `blob:http://`, and `#folio-prompt:` links while delegating
 * everything else to `defaultUrlTransform` (blocking `javascript:`, `data:text/html`, etc.).
 */
export function folioUrlTransform(url: string, key?: string): string {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#folio-prompt:')) {
    return trimmed;
  }
  if (key === 'src') {
    if (/^data:image\/(png|jpeg|jpg|gif|webp|avif|bmp);base64,/i.test(trimmed)) {
      return trimmed;
    }
    if (/^blob:https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
  }
  return defaultUrlTransform(trimmed);
}

function extractRawCodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractRawCodeText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractRawCodeText(node.props.children);
  }
  return '';
}

function isPromptChipOnlyParagraph(children: ReactNode): boolean {
  const items = Children.toArray(children);
  let chipCount = 0;
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.trim().length > 0) return false;
      continue;
    }
    if (isValidElement<{ href?: unknown }>(item)) {
      const href = item.props?.href;
      if (typeof href === 'string' && href.startsWith('#folio-prompt:')) {
        chipCount += 1;
        continue;
      }
    }
    return false;
  }
  return chipCount > 0;
}

function FolioMarkdownParagraph({
  children,
  ...rest
}: HTMLAttributes<HTMLParagraphElement> & { children?: ReactNode }) {
  if (isPromptChipOnlyParagraph(children)) {
    return (
      <div
        data-testid="gemini-prompt-chip-row"
        className="mt-2.5 mb-0.5 flex flex-wrap justify-end gap-2"
      >
        {children}
      </div>
    );
  }
  return <p {...rest}>{children}</p>;
}

function FolioMarkdownPre({
  children,
  ...rest
}: HTMLAttributes<HTMLPreElement> & { children?: ReactNode }) {
  const isStreaming = useContext(MarkdownStreamingContext);
  const childArray = Children.toArray(children);
  const firstChild = childArray.length === 1 ? childArray[0] : null;

  if (isValidElement<{ className?: string; children?: ReactNode }>(firstChild)) {
    const className = firstChild.props.className ?? '';
    const langMatch = className.match(/language-([^\s]+)/i);
    const lang = (langMatch?.[1] ?? '').toLowerCase();
    const rawText = extractRawCodeText(firstChild.props.children).replace(/\n$/, '');

    if (lang === 'folio-video') {
      const video = parseFolioVideoBlock(rawText);
      if (video) {
        return <GeminiVideoCard payload={video} />;
      }
      if (isStreaming) {
        return (
          <div className="my-3 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs text-slate-500 dark:text-slate-400 animate-pulse">
            Video wird geladen…
          </div>
        );
      }
    }

    if (lang === 'folio-youtube') {
      const yt = parseFolioYouTubeBlock(rawText);
      if (yt) {
        return <GeminiYouTubeCard payload={yt} />;
      }
      if (isStreaming) {
        return (
          <div className="my-3 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs text-slate-500 dark:text-slate-400 animate-pulse">
            YouTube-Video wird geladen…
          </div>
        );
      }
    }

    if (lang === 'folio-audio') {
      const audio = parseFolioAudioBlock(rawText);
      if (audio) {
        return <GeminiAudioCard payload={audio} />;
      }
      if (isStreaming) {
        return (
          <div className="my-3 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs text-slate-500 dark:text-slate-400 animate-pulse">
            Audio wird geladen…
          </div>
        );
      }
    }

    if (lang === 'folio-thoughts') {
      const cleaned = rawText.trim();
      if (cleaned) {
        return <GeminiThoughtsBlock thoughts={cleaned} />;
      }
      return null;
    }

    if (lang === 'folio-app-loading') {
      const loading = parseFolioAppLoadingBlock(rawText);
      return (
        <InteractiveAppCard
          title={loading.title}
          subtitle={loading.subtitle}
          canvasTitle={loading.canvasTitle}
          isLoading
        />
      );
    }

    if (lang === 'folio-app-frame') {
      const frame = parseFolioAppFrameBlock(rawText);
      if (frame) {
        return (
          <InteractiveAppCard
            title={frame.title}
            frameUrl={frame.src}
            rawCode={frame.code}
          />
        );
      }
      if (isStreaming) {
        return (
          <InteractiveAppCard
            title="Interaktive Visualisierung wird geladen…"
            subtitle="Vorschau wird vorbereitet…"
            isLoading
          />
        );
      }
    }

    if (lang === 'folio-app') {
      const parsed = parseFolioAppBlock(rawText);
      if (isStreaming && !isCompleteHtmlDocument(parsed.html)) {
        return (
          <InteractiveAppCard
            title={parsed.title || 'Interaktive Web-Anwendung wird generiert…'}
            subtitle="Interaktive Web-Anwendung wird erstellt…"
            rawCode={parsed.html}
            isLoading
          />
        );
      }
      return (
        <InteractiveAppCard
          title={parsed.title}
          htmlCode={parsed.html}
          rawCode={parsed.html}
          frameUrl={parsed.frameUrl}
          codeLanguage="html"
        />
      );
    }

    if ((lang === 'html' || lang === 'htm') && isInteractiveHtmlDocument(rawText)) {
      const title = extractTitleFromHtml(rawText, 'Interaktive Web-Anwendung');
      if (isStreaming && !isCompleteHtmlDocument(rawText)) {
        return (
          <InteractiveAppCard
            title={title}
            subtitle="Interaktive Web-Anwendung wird erstellt…"
            rawCode={rawText}
            isLoading
          />
        );
      }
      return (
        <InteractiveAppCard
          title={title}
          htmlCode={rawText}
          rawCode={rawText}
          codeLanguage="html"
        />
      );
    }

    if (lang === 'svg' && /<svg[\s>]/i.test(rawText) && /<\/svg>/i.test(rawText)) {
      const title = extractTitleFromHtml(rawText, 'Interaktive Grafik');
      return (
        <InteractiveAppCard
          title={title}
          htmlCode={wrapStandaloneSvgAsHtml(rawText, title)}
          rawCode={rawText}
          codeLanguage="svg"
        />
      );
    }

    // Standard AI-written code block -> Gemini-style code card with language header, Copy & Download
    return <GeminiCodeBlock language={lang} code={rawText} />;
  }

  return <pre {...rest}>{children}</pre>;
}

type FolioMarkProps = HTMLAttributes<HTMLElement> & {
  children?: ReactNode;
  'data-folio-branch-mark'?: string;
  'data-branch-highlight-ids'?: string;
  'data-branch-highlight-kind'?: string;
  'data-branch-highlight-count'?: string;
  'data-note-highlight-id'?: string;
  'data-has-note-comment'?: string;
};

function FolioMarkdownMark({
  children,
  className = '',
  style,
  'data-folio-branch-mark': isBranchMark,
  'data-branch-highlight-ids': idsAttr,
  'data-branch-highlight-kind': kindAttr,
  'data-branch-highlight-count': countAttr,
  'data-note-highlight-id': noteHighlightIdAttr,
  'data-has-note-comment': hasNoteCommentAttr,
  ...rest
}: FolioMarkProps) {
  const ctx = useContext(BranchHighlightContext);

  if (!isBranchMark) {
    return (
      <mark className={className} style={style} {...rest}>
        {children}
      </mark>
    );
  }

  const ids = (idsAttr ?? '').split(',').filter(Boolean);
  const matched: TextBranchHighlight[] = [];
  if (ctx) {
    for (const id of ids) {
      const found = ctx.highlightsById.get(id);
      if (found) matched.push(found);
    }
  }

  const primary = getPrimaryHighlight(matched);
  const noteHl = matched.find((h) => h.kind === 'note');
  const effectiveKind = primary?.kind ?? (kindAttr as TextBranchHighlight['kind'] | undefined) ?? 'branch';
  const count = matched.length || Number(countAttr || 1);
  const viewMode = ctx?.viewMode;

  const hasBranchOrQueued = matched.some(
    (h) => h.kind === 'branch' || h.kind === 'queued' || h.kind === 'draft'
  );

  let tooltip = 'Verknüpften Branch öffnen';
  if (matched.length > 1) {
    if (noteHl && hasBranchOrQueued) {
      tooltip = `${matched.length} Markierungen & Branches – Klicken zum Auswählen`;
    } else if (noteHl) {
      tooltip = `${matched.length} Markierungen – Klicken zum Auswählen`;
    } else {
      tooltip = `${matched.length} verknüpfte Branches/Vormerkungen – Klicken zum Auswählen`;
    }
  } else if (primary?.kind === 'note' || (noteHl && !hasBranchOrQueued)) {
    const activeNote = primary?.kind === 'note' ? primary : noteHl;
    const rawComment = activeNote?.noteComment?.trim().replace(/\s+/g, ' ') ?? '';
    if (rawComment) {
      const excerpt =
        rawComment.length > 90 ? `${rawComment.slice(0, 89).trimEnd()}…` : rawComment;
      tooltip = `Notiz: „${excerpt}“ – Klicken zum Bearbeiten / In Notes öffnen`;
    } else {
      tooltip = 'Markierung – Klicken zum Bearbeiten / In Notes öffnen';
    }
  } else if (primary?.kind === 'queued') {
    tooltip = `Vorgemerkt: „${primary.label}“ – Klicken zum Öffnen in der Branch-Merkliste`;
  } else if (primary?.kind === 'draft') {
    tooltip = `Aktiver Branch-Entwurf: „${primary.label}“`;
  } else if (primary?.kind === 'branch') {
    if (viewMode === 'columns') {
      tooltip = primary.isOpen
        ? `Offene Spalte „${primary.label}“ fokussieren`
        : `Branch „${primary.label}“ als Spalte öffnen`;
    } else if (viewMode === 'split') {
      tooltip = `Branch „${primary.label}“ im Split öffnen`;
    } else {
      tooltip = `Zu Branch „${primary.label}“ im Flow Chat springen`;
    }
  }

  const customStyle: CSSProperties & Record<`--${string}`, string | undefined> = { ...style };
  if (primary?.kind === 'branch' && primary.color) {
    customStyle['--branch-mark-bg'] = hexToRgba(primary.color, primary.isOpen ? 0.34 : 0.24);
    customStyle['--branch-mark-bg-hover'] = hexToRgba(primary.color, 0.42);
    customStyle['--branch-mark-border'] = darkenHex(primary.color, 0.35);
  }
  if (noteHl) {
    const noteColor = noteHl.color ?? DEFAULT_HIGHLIGHT_COLOR;
    const lightVars = getNoteHighlightCssVars(noteColor, false);
    const darkVars = getNoteHighlightCssVars(noteColor, true);

    customStyle['--note-hl-bg-light'] = lightVars['--note-hl-bg'];
    customStyle['--note-hl-bg-hover-light'] = lightVars['--note-hl-bg-hover'];
    customStyle['--note-hl-border-light'] = lightVars['--note-hl-border'];
    customStyle['--note-hl-bg-dark'] = darkVars['--note-hl-bg'];
    customStyle['--note-hl-bg-hover-dark'] = darkVars['--note-hl-bg-hover'];
    customStyle['--note-hl-border-dark'] = darkVars['--note-hl-border'];
  }

  const triggerClick = (el: HTMLElement) => {
    if (!ctx?.onHighlightClick || matched.length === 0) return;
    ctx.onHighlightClick(matched, el.getBoundingClientRect());
  };

  const handleClick = (e: ReactMouseEvent<HTMLElement>) => {
    // Allow drag-selecting text inside or across an existing highlight without hijacking click
    const selectedText = window.getSelection()?.toString().trim();
    if (selectedText && selectedText.length > 0) return;
    if (!ctx?.onHighlightClick || matched.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    triggerClick(e.currentTarget);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      triggerClick(e.currentTarget);
    }
  };

  const markClasses = [
    'folio-branch-mark',
    `folio-branch-mark--${effectiveKind}`,
    (noteHl || noteHighlightIdAttr) && effectiveKind !== 'note' ? 'folio-branch-mark--note' : '',
    primary?.isOpen ? 'folio-branch-mark--open' : '',
    primary?.kind === 'branch' && primary.color ? 'folio-branch-mark--custom' : '',
    count > 1 ? 'folio-branch-mark--multi' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const resolvedNoteHighlightId = noteHl
    ? (noteHl.noteHighlightId ?? noteHl.id)
    : noteHighlightIdAttr;
  const resolvedHasNoteComment = noteHl?.noteComment?.trim()
    ? 'true'
    : hasNoteCommentAttr;

  return (
    <mark
      role="button"
      tabIndex={0}
      title={tooltip}
      aria-label={tooltip}
      data-folio-branch-mark="true"
      data-branch-highlight-ids={idsAttr}
      data-branch-highlight-kind={effectiveKind}
      data-branch-highlight-count={String(count)}
      data-note-highlight-id={resolvedNoteHighlightId}
      data-has-note-comment={resolvedHasNoteComment}
      style={customStyle}
      className={markClasses}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {children}
    </mark>
  );
}

export const FOLIO_MARKDOWN_COMPONENTS = {
  a: GeminiHoverLink,
  img: GeminiMediaImage,
  p: FolioMarkdownParagraph,
  pre: FolioMarkdownPre,
  mark: FolioMarkdownMark,
};
