import { useEffect, useMemo, useRef, useState, type ImgHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Music,
  Play,
  RotateCw,
  Sparkles,
  X,
  ZoomIn,
} from 'lucide-react';
import { fetchMediaViaExtension, isExtensionMode, requestGeminiSync } from '../extension/bridge';
import { useMessageGeminiChatId } from './GeminiChatContext';

const GOOGLE_AUTH_MEDIA_RE =
  /^https?:\/\/([^/]+\.)?(googleusercontent\.com|usercontent\.google\.com|usercontent\.goog|ggpht\.com|google\.com|gstatic\.com)\//i;

function needsExtensionMediaProxy(src: string): boolean {
  if (!src || src.startsWith('data:')) return false;
  if (!isExtensionMode()) return false;
  return src.startsWith('blob:') || GOOGLE_AUTH_MEDIA_RE.test(src);
}

function cleanImageAlt(alt?: string): string {
  const raw = (alt ?? '').replace(/^[\s,;:–—-]+/, '').trim();
  if (!raw) return 'Bild';
  if (/^ai generated$/i.test(raw)) return 'KI-generiertes Bild';
  return raw;
}

function extensionFromMime(mimeType: string, fallback = 'bin'): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('ogg')) return 'ogg';
  return fallback;
}

const SAFE_IMAGE_DATA_RE = /^data:image\/(png|jpeg|jpg|gif|webp|avif|bmp);base64,/i;
const SAFE_VIDEO_DATA_RE = /^data:video\/[a-z0-9.+-]+;base64,/i;
const SAFE_AUDIO_DATA_RE = /^data:audio\/[a-z0-9.+-]+;base64,/i;

function isSafeMediaUrl(url: string, kind: 'video' | 'audio' | 'image'): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^blob:https?:\/\//i.test(trimmed)) return true;
  if (kind === 'video') return SAFE_VIDEO_DATA_RE.test(trimmed);
  if (kind === 'audio') return SAFE_AUDIO_DATA_RE.test(trimmed);
  return SAFE_IMAGE_DATA_RE.test(trimmed);
}

function isSafeDownloadHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^blob:(https?:|chrome-extension:)\/\//i.test(trimmed)) return true;
  if (
    SAFE_IMAGE_DATA_RE.test(trimmed) ||
    SAFE_VIDEO_DATA_RE.test(trimmed) ||
    SAFE_AUDIO_DATA_RE.test(trimmed) ||
    /^data:text\/plain(?:;charset=[^;,]+)?(?:;base64)?,/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function triggerDownload(href: string, filename: string): void {
  if (!isSafeDownloadHref(href)) return;
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function dataUrlToBlobUrl(dataUrl: string): string | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeMatch = /data:([^;]+);base64/i.exec(header);
    const mime = mimeMatch?.[1] || 'application/octet-stream';
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
}

/**
 * Renders any Markdown image (AI-generated images, uploaded previews, web images, animated GIFs)
 * with automatic authenticated media proxying in Chrome Extension mode, Lightbox Zoom, and Download.
 */
export function GeminiMediaImage(props: ImgHTMLAttributes<HTMLImageElement>) {
  const rawSrc = props.src ?? '';
  const alt = cleanImageAlt(props.alt);
  const messageGeminiChatId = useMessageGeminiChatId();
  const shouldPreProxy = useMemo(() => needsExtensionMediaProxy(rawSrc), [rawSrc]);

  const [resolvedSrc, setResolvedSrc] = useState<string>(shouldPreProxy ? '' : rawSrc);
  const [resolvedMime, setResolvedMime] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(shouldPreProxy);
  const [failed, setFailed] = useState<boolean>(false);
  const [attemptedProxy, setAttemptedProxy] = useState<boolean>(shouldPreProxy);
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const fetchSeqRef = useRef<number>(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const seq = ++fetchSeqRef.current;
    const preProxy = needsExtensionMediaProxy(rawSrc);
    setFailed(false);
    setResolvedMime('');
    setAttemptedProxy(preProxy);

    if (!rawSrc) {
      setResolvedSrc('');
      setIsLoading(false);
      return;
    }

    if (!preProxy) {
      setResolvedSrc(rawSrc);
      setIsLoading(false);
      return;
    }

    setResolvedSrc('');
    setIsLoading(true);
    void fetchMediaViaExtension(rawSrc, { targetGeminiChatId: messageGeminiChatId })
      .then((entry) => {
        if (cancelled || !isMountedRef.current || fetchSeqRef.current !== seq) return;
        if (entry?.dataUrl) {
          setResolvedSrc(entry.dataUrl);
          setResolvedMime(entry.mimeType);
          setIsLoading(false);
        } else {
          // Fall back to direct URL if proxy failed
          setResolvedSrc(rawSrc);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (cancelled || !isMountedRef.current || fetchSeqRef.current !== seq) return;
        setResolvedSrc(rawSrc);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rawSrc, messageGeminiChatId]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

  const isGif =
    resolvedMime.includes('gif') ||
    resolvedSrc.startsWith('data:image/gif') ||
    /\.gif(\?|#|$)/i.test(rawSrc) ||
    /\bgif\b/i.test(alt);

  const handleImgError = () => {
    if (!attemptedProxy && isExtensionMode() && /^https?:\/\//i.test(rawSrc)) {
      const seq = ++fetchSeqRef.current;
      setAttemptedProxy(true);
      setIsLoading(true);
      void fetchMediaViaExtension(rawSrc, { targetGeminiChatId: messageGeminiChatId })
        .then((entry) => {
          if (!isMountedRef.current || fetchSeqRef.current !== seq) return;
          if (entry?.dataUrl) {
            setResolvedSrc(entry.dataUrl);
            setResolvedMime(entry.mimeType);
            setFailed(false);
          } else {
            setFailed(true);
          }
          setIsLoading(false);
        })
        .catch(() => {
          if (!isMountedRef.current || fetchSeqRef.current !== seq) return;
          setFailed(true);
          setIsLoading(false);
        });
      return;
    }
    setFailed(true);
    setIsLoading(false);
  };

  const handleRetryProxy = () => {
    if (!rawSrc) return;
    const seq = ++fetchSeqRef.current;
    setFailed(false);
    setIsLoading(true);
    setAttemptedProxy(true);
    void fetchMediaViaExtension(rawSrc, {
      forceRefresh: true,
      targetGeminiChatId: messageGeminiChatId,
    })
      .then((entry) => {
        if (!isMountedRef.current || fetchSeqRef.current !== seq) return;
        if (entry?.dataUrl) {
          setResolvedSrc(entry.dataUrl);
          setResolvedMime(entry.mimeType);
          setFailed(false);
        } else {
          setResolvedSrc(rawSrc);
          setFailed(true);
          // For stale/revoked blob: URLs or expired signed Google media URLs, ask Gemini content script to re-sync fresh URLs
          if (
            isExtensionMode() &&
            (rawSrc.startsWith('blob:') || GOOGLE_AUTH_MEDIA_RE.test(rawSrc))
          ) {
            requestGeminiSync();
          }
        }
        setIsLoading(false);
      })
      .catch(() => {
        if (!isMountedRef.current || fetchSeqRef.current !== seq) return;
        setResolvedSrc(rawSrc);
        setFailed(true);
        setIsLoading(false);
      });
  };

  const handleDownload = async () => {
    const ext = extensionFromMime(resolvedMime || (isGif ? 'image/gif' : 'image/png'), 'png');
    const filename = `folio-gemini-${isGif ? 'gif' : 'image'}.${ext}`;
    if (resolvedSrc.startsWith('data:')) {
      triggerDownload(resolvedSrc, filename);
      return;
    }
    if (isExtensionMode()) {
      try {
        const entry = await fetchMediaViaExtension(rawSrc, {
          targetGeminiChatId: messageGeminiChatId,
        });
        if (entry?.dataUrl) {
          triggerDownload(entry.dataUrl, filename);
          return;
        }
      } catch {
        // Fall through to direct URL open
      }
    }
    if (/^https?:\/\//i.test(rawSrc)) {
      window.open(rawSrc, '_blank', 'noopener,noreferrer');
    }
  };

  if (isLoading && !resolvedSrc) {
    return (
      <span
        data-testid="gemini-media-image-loading"
        className="my-3 flex items-center gap-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-100/80 dark:bg-slate-800/60 px-4 py-8 text-xs text-slate-500 dark:text-slate-400 animate-pulse"
      >
        <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{isGif ? 'GIF wird geladen…' : `${alt} wird geladen…`}</span>
      </span>
    );
  }

  if (failed || !resolvedSrc) {
    return (
      <span
        data-testid="gemini-media-image-error"
        className="my-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300"
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <ImageIcon className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
          <span className="truncate">{alt}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          {isExtensionMode() && (
            <button
              type="button"
              onClick={handleRetryProxy}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              <span>Neu laden</span>
            </button>
          )}
          {/^https?:\/\//i.test(rawSrc) && (
            <a
              href={rawSrc}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 no-underline"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
              <span>Öffnen</span>
            </a>
          )}
        </span>
      </span>
    );
  }

  return (
    <>
      <span className="group relative my-3 inline-block max-w-full align-top">
        <img
          src={resolvedSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={handleImgError}
          onClick={() => setLightboxOpen(true)}
          data-testid="gemini-media-image"
          className="!my-0 block max-w-full max-h-[520px] w-auto h-auto rounded-xl border border-slate-200/85 dark:border-slate-700/80 shadow-2xs cursor-zoom-in object-contain bg-slate-50 dark:bg-slate-900/50"
        />

        {isGif && (
          <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-slate-950/75 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase backdrop-blur-xs">
            GIF
          </span>
        )}

        <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-slate-950/75 p-1 text-white opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity backdrop-blur-xs shadow-md">
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            title="Vergrößern"
            aria-label="Bild vergrößern"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/20 transition-colors cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void handleDownload()}
            title="Herunterladen"
            aria-label="Bild herunterladen"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/20 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {/^https?:\/\//i.test(rawSrc) && (
            <a
              href={rawSrc}
              target="_blank"
              rel="noopener noreferrer"
              title="In neuem Tab öffnen"
              aria-label="Bild in neuem Tab öffnen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white hover:bg-white/20 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </span>
      </span>

      {lightboxOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={alt}
            onClick={(e) => {
              if (e.target === e.currentTarget) setLightboxOpen(false);
            }}
            className="fixed inset-0 z-[9999] bg-slate-950/85 backdrop-blur-sm p-4 sm:p-8 flex flex-col items-center justify-center gap-4"
          >
            <div className="flex w-full max-w-5xl items-center justify-between gap-2 text-white">
              <span className="text-sm font-medium truncate">{alt}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Herunterladen</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Schließen"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <img
              src={resolvedSrc}
              alt={alt}
              referrerPolicy="no-referrer"
              className="max-h-[82vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
            />
          </div>,
          document.body
        )}
    </>
  );
}

export interface FolioVideoPayload {
  src: string;
  poster?: string;
  title?: string;
  loop?: boolean;
  muted?: boolean;
  isAiGenerated?: boolean;
}

export function parseFolioVideoBlock(raw: string): FolioVideoPayload | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<FolioVideoPayload>;
    const src = typeof parsed.src === 'string' ? parsed.src.trim() : '';
    if (!isSafeMediaUrl(src, 'video')) return null;
    const rawPoster = typeof parsed.poster === 'string' ? parsed.poster.trim() : '';
    const poster = rawPoster && isSafeMediaUrl(rawPoster, 'image') ? rawPoster : undefined;
    return {
      src,
      poster,
      title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
      loop: Boolean(parsed.loop),
      muted: Boolean(parsed.muted),
      isAiGenerated: Boolean(parsed.isAiGenerated),
    };
  } catch {
    return null;
  }
}

/**
 * Renders AI-generated videos (Veo), web videos, and video-based animated GIF loops
 * with automatic authenticated media proxying in Extension mode.
 */
export function GeminiVideoCard({ payload }: { payload: FolioVideoPayload }) {
  const messageGeminiChatId = useMessageGeminiChatId();
  const shouldPreProxy = useMemo(() => needsExtensionMediaProxy(payload.src), [payload.src]);
  const [videoUrl, setVideoUrl] = useState<string>(shouldPreProxy ? '' : payload.src);
  const [mimeType, setMimeType] = useState<string>('video/mp4');
  const [loading, setLoading] = useState<boolean>(shouldPreProxy);
  const [error, setError] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    let createdBlobUrl: string | null = null;
    setError(false);

    if (!shouldPreProxy) {
      setVideoUrl(payload.src);
      setLoading(false);
      return;
    }

    setLoading(true);
    setVideoUrl('');
    void fetchMediaViaExtension(payload.src, { targetGeminiChatId: messageGeminiChatId })
      .then((entry) => {
        if (cancelled) return;
        if (entry?.dataUrl) {
          const blobUrl = dataUrlToBlobUrl(entry.dataUrl);
          createdBlobUrl = blobUrl;
          setVideoUrl(blobUrl || entry.dataUrl);
          setMimeType(entry.mimeType || 'video/mp4');
        } else {
          setVideoUrl(payload.src);
        }
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setVideoUrl(payload.src);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [payload.src, shouldPreProxy, messageGeminiChatId]);

  const badgeLabel = payload.loop && payload.muted
    ? 'GIF'
    : payload.isAiGenerated
      ? 'KI-Video'
      : 'Video';

  const handleDownload = async () => {
    const ext = extensionFromMime(mimeType, 'mp4');
    const filename = `folio-gemini-video.${ext}`;
    if (videoUrl.startsWith('blob:') || videoUrl.startsWith('data:')) {
      triggerDownload(videoUrl, filename);
      return;
    }
    if (isExtensionMode()) {
      try {
        const entry = await fetchMediaViaExtension(payload.src, {
          targetGeminiChatId: messageGeminiChatId,
        });
        if (entry?.dataUrl) {
          triggerDownload(entry.dataUrl, filename);
          return;
        }
      } catch {
        // Fall through to direct URL open
      }
    }
    if (/^https?:\/\//i.test(payload.src)) {
      window.open(payload.src, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      data-testid="gemini-video-card"
      className="my-4 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-[#141923] overflow-hidden shadow-xs"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-200/80 dark:border-slate-800 bg-[#f8fafd] dark:bg-[#181f2c]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-blue-600/10 dark:bg-blue-500/15 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
            {payload.isAiGenerated ? (
              <Sparkles className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Film className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{badgeLabel}</span>
          </span>
          <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
            {payload.title || 'Video'}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleDownload()}
            title="Video herunterladen"
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>Download</span>
          </button>
          {/^https?:\/\//i.test(payload.src) && (
            <a
              href={payload.src}
              target="_blank"
              rel="noopener noreferrer"
              title="In neuem Tab öffnen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-700"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500 dark:text-slate-400 animate-pulse bg-slate-950/5 dark:bg-slate-950/40">
          <Film className="h-4 w-4" aria-hidden="true" />
          <span>Video wird geladen…</span>
        </div>
      ) : error || !videoUrl ? (
        <div className="flex flex-col items-center justify-center gap-2 py-10 px-4 text-xs text-slate-500 dark:text-slate-400">
          <span>Video konnte nicht direkt eingebettet werden.</span>
          {/^https?:\/\//i.test(payload.src) && (
            <a
              href={payload.src}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1.5 text-xs font-medium text-white no-underline hover:bg-blue-700"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Video öffnen</span>
            </a>
          )}
        </div>
      ) : (
        <video
          src={videoUrl}
          poster={payload.poster}
          controls
          playsInline
          loop={payload.loop}
          autoPlay={Boolean(payload.loop && payload.muted)}
          muted={Boolean(payload.muted || payload.loop)}
          onError={() => setError(true)}
          className="block w-full max-h-[480px] bg-black"
        />
      )}
    </div>
  );
}

export interface FolioYouTubePayload {
  videoId: string;
  title?: string;
  channel?: string;
  url: string;
}

export function parseFolioYouTubeBlock(raw: string): FolioYouTubePayload | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<FolioYouTubePayload>;
    const videoId = typeof parsed.videoId === 'string' ? parsed.videoId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;
    return {
      videoId,
      title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
      channel: typeof parsed.channel === 'string' ? parsed.channel.trim() : undefined,
      url:
        typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url)
          ? parsed.url
          : `https://www.youtube.com/watch?v=${videoId}`,
    };
  } catch {
    return null;
  }
}

export function GeminiYouTubeCard({ payload }: { payload: FolioYouTubePayload }) {
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    setPlaying(false);
  }, [payload.videoId]);
  const thumbUrl = `https://i.ytimg.com/vi/${payload.videoId}/hqdefault.jpg`;
  const embedUrl = `https://www.youtube-nocookie.com/embed/${payload.videoId}?autoplay=1&rel=0`;

  return (
    <div
      data-testid="gemini-youtube-card"
      className="my-4 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-[#141923] overflow-hidden shadow-xs"
    >
      <div className="relative aspect-video w-full bg-slate-950">
        {playing ? (
          <iframe
            src={embedUrl}
            title={payload.title || 'YouTube Video'}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setPlaying(true)}
            aria-label={`YouTube-Video abspielen: ${payload.title || payload.videoId}`}
            className="group relative h-full w-full cursor-pointer overflow-hidden border-0 bg-slate-950 p-0 text-left"
          >
            <img
              src={thumbUrl}
              alt={payload.title || 'YouTube Video'}
              className="!my-0 !rounded-none !border-0 h-full w-full object-cover opacity-90 group-hover:opacity-100 group-hover:scale-[1.01] transition-all"
            />
            <span className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/10 transition-colors">
              <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-red-600 text-white shadow-xl group-hover:scale-105 transition-transform">
                <Play className="h-6 w-6 fill-current ml-0.5" aria-hidden="true" />
              </span>
            </span>
          </button>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#f8fafd] dark:bg-[#181f2c]">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
            {payload.title || 'YouTube-Video'}
          </div>
          {payload.channel && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {payload.channel}
            </div>
          )}
        </div>
        <a
          href={payload.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 no-underline shrink-0"
        >
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
          <span>YouTube</span>
        </a>
      </div>
    </div>
  );
}

export interface FolioAudioPayload {
  src: string;
  title?: string;
}

export function parseFolioAudioBlock(raw: string): FolioAudioPayload | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<FolioAudioPayload>;
    const src = typeof parsed.src === 'string' ? parsed.src.trim() : '';
    if (!isSafeMediaUrl(src, 'audio')) return null;
    return {
      src,
      title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
    };
  } catch {
    return null;
  }
}

export function GeminiAudioCard({ payload }: { payload: FolioAudioPayload }) {
  const messageGeminiChatId = useMessageGeminiChatId();
  const shouldPreProxy = useMemo(() => needsExtensionMediaProxy(payload.src), [payload.src]);
  const [audioUrl, setAudioUrl] = useState<string>(shouldPreProxy ? '' : payload.src);
  const [mimeType, setMimeType] = useState<string>('audio/mpeg');
  const [loading, setLoading] = useState<boolean>(shouldPreProxy);
  const [error, setError] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    let createdBlobUrl: string | null = null;
    setError(false);

    if (!shouldPreProxy) {
      setAudioUrl(payload.src);
      setLoading(false);
      return;
    }

    setLoading(true);
    setAudioUrl('');
    void fetchMediaViaExtension(payload.src, { targetGeminiChatId: messageGeminiChatId })
      .then((entry) => {
        if (cancelled) return;
        if (entry?.dataUrl) {
          const blobUrl = dataUrlToBlobUrl(entry.dataUrl);
          createdBlobUrl = blobUrl;
          setAudioUrl(blobUrl || entry.dataUrl);
          setMimeType(entry.mimeType || 'audio/mpeg');
        } else {
          setAudioUrl(payload.src);
        }
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setAudioUrl(payload.src);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [payload.src, shouldPreProxy, messageGeminiChatId]);

  return (
    <div
      data-testid="gemini-audio-card"
      className="my-3 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-[#f8fafd] dark:bg-[#181f2c] px-4 py-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Music className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
            {payload.title || 'Audio'}
          </span>
        </div>
        {audioUrl && !error && (
          <button
            type="button"
            onClick={() =>
              triggerDownload(audioUrl, `folio-gemini-audio.${extensionFromMime(mimeType, 'mp3')}`)
            }
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>Download</span>
          </button>
        )}
      </div>
      {loading ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 animate-pulse py-1.5">
          Audio wird geladen…
        </div>
      ) : error || !audioUrl ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-1">
          Audio konnte nicht geladen werden.
        </div>
      ) : (
        <audio
          src={audioUrl}
          controls
          onError={() => setError(true)}
          className="w-full h-9"
        />
      )}
    </div>
  );
}

const LANG_EXT_MAP: Record<string, string> = {
  javascript: 'js',
  js: 'js',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  html: 'html',
  css: 'css',
  json: 'json',
  sql: 'sql',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  cpp: 'cpp',
  'c++': 'cpp',
  c: 'c',
  java: 'java',
  rust: 'rs',
  go: 'go',
  yaml: 'yml',
  yml: 'yml',
  markdown: 'md',
  md: 'md',
};

/**
 * Gemini-style code block card with language header, 1-click Copy, and file Download.
 */
export function GeminiCodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const displayLang = language || 'code';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      // Ignore clipboard denial
    }
  };

  const handleDownload = () => {
    const ext = LANG_EXT_MAP[language.toLowerCase()] ?? 'txt';
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `snippet.${ext}`);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div
      data-testid="gemini-code-block"
      className="my-3.5 rounded-xl border border-slate-200/85 dark:border-slate-700/80 bg-[#141821] overflow-hidden shadow-2xs"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-800/90 bg-[#1b2130] text-slate-300">
        <div className="flex items-center gap-1.5 text-[11.5px] font-mono font-medium">
          <Code2 className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <span>{displayLang}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleDownload}
            title="Als Datei herunterladen"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700/70 hover:text-white transition-colors cursor-pointer"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span className="hidden sm:inline">Download</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            title={copied ? 'Kopiert!' : 'Code kopieren'}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700/70 hover:text-white transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-300">Kopiert</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" aria-hidden="true" />
                <span>Kopieren</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre className="!m-0 !rounded-none !border-0 !bg-transparent !px-4 !py-3.5 overflow-x-auto text-[13px] leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}
