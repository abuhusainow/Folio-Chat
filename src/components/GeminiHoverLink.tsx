import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CornerDownRight, ExternalLink, Globe } from 'lucide-react';

const SuggestedPromptContext = createContext<((promptText: string) => void) | undefined>(undefined);

export const SuggestedPromptProvider = SuggestedPromptContext.Provider;

const PROMPT_CHIP_PREFIX = '#folio-prompt:';

interface ParsedLinkMeta {
  isPill: boolean;
  hostname: string;
  siteName: string;
  cardTitle: string;
  snippet: string;
  cleanPath: string;
}

const DOMAIN_LIKE_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

function extractPlainText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(extractPlainText).join('');
  }
  if (children && typeof children === 'object' && 'props' in children) {
    const props = (children as { props?: { children?: ReactNode } }).props;
    return extractPlainText(props?.children);
  }
  return '';
}

function parseLinkMeta(href: string, rawTitle: string | undefined, labelText: string): ParsedLinkMeta {
  let hostname = '';
  let cleanPath = href;
  try {
    const url = new URL(href);
    hostname = url.hostname.replace(/^www\./i, '');
    let decodedPath = url.pathname;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      // Keep raw pathname if percent-encoding is malformed
    }
    decodedPath = decodedPath.replace(/\/+$/, '');
    cleanPath = decodedPath && decodedPath !== '/' ? `${hostname}${decodedPath}` : hostname;
  } catch {
    hostname = href;
  }

  let isPill = false;
  let metaTitle = '';
  let metaSnippet = '';

  if (rawTitle) {
    let working = rawTitle;
    if (working.startsWith('__pill__')) {
      isPill = true;
      working = working.slice('__pill__'.length);
      if (working.startsWith('|||')) working = working.slice(3);
    }
    const parts = working.split('|||');
    metaTitle = (parts[0] ?? '').trim();
    metaSnippet = (parts[1] ?? '').trim();
  }

  const trimmedLabel = labelText.trim();
  if (!isPill && DOMAIN_LIKE_RE.test(trimmedLabel)) {
    isPill = true;
  }

  // Derive a nice human-readable site name
  const siteName =
    isPill && trimmedLabel && !trimmedLabel.startsWith('http')
      ? trimmedLabel
      : hostname || trimmedLabel || 'Webquelle';

  // Derive a clean card title
  let cardTitle = metaTitle;
  if (!cardTitle) {
    if (!isPill && trimmedLabel && !trimmedLabel.startsWith('http')) {
      cardTitle = trimmedLabel;
    } else if (cleanPath && cleanPath !== hostname) {
      const lastSeg = cleanPath.split('/').pop() ?? '';
      const humanized = lastSeg
        .replace(/[-_]+/g, ' ')
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .trim();
      cardTitle = humanized.length >= 4
        ? humanized.charAt(0).toUpperCase() + humanized.slice(1)
        : siteName;
    } else {
      cardTitle = siteName;
    }
  }

  const snippet = metaSnippet || cleanPath;

  return {
    isPill,
    hostname,
    siteName,
    cardTitle,
    snippet,
    cleanPath,
  };
}

function GeminiPromptSuggestionChip({
  href,
  children,
}: {
  href: string;
  children?: ReactNode;
}) {
  const onSuggestedPrompt = useContext(SuggestedPromptContext);
  const labelText = useMemo(() => extractPlainText(children), [children]);

  let promptText = labelText.trim();
  try {
    const decoded = decodeURIComponent(href.slice(PROMPT_CHIP_PREFIX.length)).trim();
    if (decoded) promptText = decoded;
  } catch {
    // Fall back to visible label
  }

  return (
    <span className="inline-flex my-0.5" data-folio-prompt-chip="true">
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (promptText && onSuggestedPrompt) {
            onSuggestedPrompt(promptText);
          }
        }}
        disabled={!onSuggestedPrompt}
        data-testid="gemini-prompt-suggestion-chip"
        title={`Vorgeschlagenen Prompt direkt absenden: „${promptText}“`}
        className="inline-flex items-center gap-2 rounded-full border border-slate-200/80 dark:border-slate-700/80 bg-[#e9eef6]/90 dark:bg-slate-800/90 px-4 py-1.5 text-[13.5px] font-medium text-slate-800 dark:text-slate-100 hover:bg-[#dce6f5] hover:border-blue-300 hover:text-blue-800 dark:hover:bg-blue-950/70 dark:hover:border-blue-600/80 dark:hover:text-blue-200 disabled:opacity-60 transition-colors cursor-pointer"
      >
        <CornerDownRight className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300 shrink-0" aria-hidden="true" />
        <span>{labelText || promptText}</span>
      </button>
    </span>
  );
}

const LEGACY_PROMPT_PILL_RE =
  /^(yes|ja|no|nein|sure|klar|gerne|ok|okay|continue|weiter|more|mehr|show me|zeig es mir|explain more|mehr erklären|beispiel|example)$/i;

export function GeminiHoverLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const href = props.href ?? '';
  if (href.startsWith(PROMPT_CHIP_PREFIX)) {
    return <GeminiPromptSuggestionChip href={href} children={props.children} />;
  }

  // Gracefully upgrade legacy cached prompt chips that were previously saved as google.com/search pills (e.g. "Yes")
  if (
    /^https?:\/\/www\.google\.com\/search\?q=/i.test(href) &&
    (props.title ?? '').startsWith('__pill__')
  ) {
    const labelText = extractPlainText(props.children).trim();
    if (labelText && LEGACY_PROMPT_PILL_RE.test(labelText)) {
      return (
        <GeminiPromptSuggestionChip
          href={`${PROMPT_CHIP_PREFIX}${encodeURIComponent(labelText)}`}
          children={props.children}
        />
      );
    }
  }

  return <GeminiExternalHoverLink {...props} />;
}

function GeminiExternalHoverLink({
  href = '',
  title,
  children,
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const [isOpen, setIsOpen] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    width: number;
    placement: 'bottom' | 'top';
    caretLeft: number;
  } | null>(null);

  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const isHttpHref = /^https?:\/\//i.test(href);
  const isMailtoHref = /^mailto:/i.test(href);
  const isHashHref = href.startsWith('#') && !href.startsWith(PROMPT_CHIP_PREFIX);
  const safeHref = isHttpHref || isMailtoHref || isHashHref ? href : undefined;

  const labelText = useMemo(() => extractPlainText(children), [children]);
  const meta = useMemo(() => parseLinkMeta(href, title, labelText), [href, title, labelText]);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    setFaviconFailed(false);
  }, [href]);

  const computePosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cardWidth = Math.min(310, Math.max(180, window.innerWidth - 24));
    const estimatedCardHeight = 136;

    const centerX = rect.left + rect.width / 2;
    const clampedLeft = Math.max(12, Math.min(window.innerWidth - cardWidth - 12, centerX - cardWidth / 2));
    const caretLeft = Math.max(20, Math.min(cardWidth - 20, centerX - clampedLeft));

    const spaceBelow = window.innerHeight - rect.bottom;
    const placement: 'bottom' | 'top' =
      spaceBelow >= estimatedCardHeight + 16 || rect.top < estimatedCardHeight + 16
        ? 'bottom'
        : 'top';

    const top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;
    setCoords({ left: clampedLeft, top, width: cardWidth, placement, caretLeft });
  }, []);

  const closeImmediate = useCallback(() => {
    clearTimers();
    setIsOpen(false);
  }, [clearTimers]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeImmediate();
    };
    window.addEventListener('scroll', closeImmediate, true);
    window.addEventListener('resize', computePosition);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('scroll', closeImmediate, true);
      window.removeEventListener('resize', computePosition);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, closeImmediate, computePosition]);

  const scheduleOpen = useCallback(() => {
    if (!isHttpHref) return;
    clearTimers();
    openTimerRef.current = window.setTimeout(() => {
      computePosition();
      setIsOpen(true);
    }, 110);
  }, [isHttpHref, clearTimers, computePosition]);

  const scheduleClose = useCallback(() => {
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      setIsOpen(false);
    }, 170);
  }, [clearTimers]);

  const faviconUrl =
    isHttpHref && meta.hostname && !faviconFailed
      ? `https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(meta.hostname)}`
      : null;

  return (
    <>
      <a
        ref={anchorRef}
        href={safeHref}
        target={isHttpHref ? '_blank' : undefined}
        rel={isHttpHref ? 'noopener noreferrer' : undefined}
        onMouseEnter={isHttpHref ? scheduleOpen : undefined}
        onMouseLeave={isHttpHref ? scheduleClose : undefined}
        onFocus={isHttpHref ? scheduleOpen : undefined}
        onBlur={isHttpHref ? scheduleClose : undefined}
        data-gemini-link={meta.isPill ? 'pill' : 'inline'}
        className={
          meta.isPill
            ? 'inline-flex items-center gap-1 rounded-full bg-slate-200/80 dark:bg-slate-800/95 px-2.5 py-0.5 mx-0.5 text-[11.5px] leading-tight font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-300/80 dark:hover:bg-slate-700/95 no-underline transition-colors align-baseline cursor-pointer'
            : 'text-blue-600 dark:text-blue-400 underline decoration-blue-400/55 underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300 hover:decoration-blue-600 font-medium transition-colors cursor-pointer'
        }
      >
        {children}
      </a>

      {isOpen &&
        coords &&
        isHttpHref &&
        safeHref &&
        typeof document !== 'undefined' &&
        createPortal(
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            onMouseEnter={clearTimers}
            onMouseLeave={scheduleClose}
            data-testid="gemini-link-hover-card"
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${coords.width}px`,
              transform: coords.placement === 'top' ? 'translateY(-100%)' : undefined,
            }}
            className="fixed z-[9999] block rounded-2xl border border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-[#171D29] p-3.5 shadow-[0_10px_32px_rgba(15,23,42,0.16)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.5)] no-underline group transition-opacity"
          >
            {/* Caret Pointer */}
            <span
              aria-hidden="true"
              style={{ left: `${coords.caretLeft - 6}px` }}
              className={`absolute h-3 w-3 rotate-45 border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-[#171D29] ${
                coords.placement === 'bottom'
                  ? '-top-1.5 border-t border-l'
                  : '-bottom-1.5 border-b border-r'
              }`}
            />

            {/* Top Row: Favicon + Site Name + ExternalLink */}
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-2 min-w-0">
                {faviconUrl ? (
                  <img
                    src={faviconUrl}
                    alt=""
                    width={16}
                    height={16}
                    onError={() => setFaviconFailed(true)}
                    className="h-4 w-4 rounded-sm shrink-0 object-contain"
                  />
                ) : (
                  <Globe className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                )}
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate">
                  {meta.siteName}
                </span>
              </div>
              <ExternalLink
                className="h-3.5 w-3.5 text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors shrink-0"
                aria-hidden="true"
              />
            </div>

            {/* Bold Page / Source Title */}
            <div className="font-display text-[13.5px] font-semibold leading-snug text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors line-clamp-2">
              {meta.cardTitle}
            </div>

            {/* Excerpt / Clean URL Path */}
            {meta.snippet && (
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400 line-clamp-2 break-words">
                {meta.snippet}
              </p>
            )}
          </a>,
          document.body
        )}
    </>
  );
}
