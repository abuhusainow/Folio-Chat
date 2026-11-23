import { getChromeApi } from './chromeApi';

const chromeApi = getChromeApi();
const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit (covers AI images, GIFs, Veo clips)

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function guessMimeFromUrl(url: string, contentType: string | null): string {
  const cleaned = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (cleaned && cleaned !== 'application/octet-stream') return cleaned;
  const lower = url.toLowerCase();
  if (/\.gif(\?|#|$)/.test(lower)) return 'image/gif';
  if (/\.webp(\?|#|$)/.test(lower)) return 'image/webp';
  if (/\.png(\?|#|$)/.test(lower)) return 'image/png';
  if (/\.jpe?g(\?|#|$)/.test(lower)) return 'image/jpeg';
  if (/\.mp4(\?|#|$)/.test(lower)) return 'video/mp4';
  if (/\.webm(\?|#|$)/.test(lower)) return 'video/webm';
  if (/\.mp3(\?|#|$)/.test(lower)) return 'audio/mpeg';
  if (/\.wav(\?|#|$)/.test(lower)) return 'audio/wav';
  return 'application/octet-stream';
}

function sniffMimeFromBytes(buffer: ArrayBuffer): string | null {
  const b = new Uint8Array(buffer.slice(0, 16));
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return 'image/png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'image/jpeg';
  }
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return 'image/gif';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

async function fetchMediaAsDataUrl(
  url: string
): Promise<{ ok: true; dataUrl: string; mimeType: string } | { ok: false; error: string }> {
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Ungültige Medien-URL' };
  }

  let response: Response | null = null;
  // Try with Google session cookies first (required for authenticated lh3.googleusercontent.com/gg/* AI images/GIFs/videos)
  for (const credentials of ['include', 'omit'] as const) {
    try {
      const res = await fetch(url, { credentials, redirect: 'follow' });
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      // Reject HTTP 200 Google Sign-In / interstitial HTML pages masquerading as media!
      if (res.ok && !ct.includes('text/html') && !ct.includes('application/xhtml')) {
        response = res;
        break;
      }
    } catch {
      // Try next credentials mode
    }
  }

  if (!response) {
    return { ok: false, error: 'Medium konnte nicht geladen werden.' };
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (contentLength > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'Medium überschreitet das 25-MB-Limit.' };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    return { ok: false, error: 'Leere Medienantwort.' };
  }
  if (buffer.byteLength > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'Medium überschreitet das 25-MB-Limit.' };
  }

  const sniffed = sniffMimeFromBytes(buffer);
  const mimeType = sniffed ?? guessMimeFromUrl(url, response.headers.get('content-type'));
  const base64 = arrayBufferToBase64(buffer);
  return {
    ok: true,
    dataUrl: `data:${mimeType};base64,${base64}`,
    mimeType,
  };
}

chromeApi?.action?.onClicked?.addListener((tab) => {
  const url = tab.url ?? '';
  if (tab.id !== undefined && url.startsWith('https://gemini.google.com')) {
    chromeApi.tabs?.sendMessage?.(tab.id, { type: 'FOLIO_TOGGLE_OVERLAY' });
  } else {
    chromeApi.tabs?.create?.({ url: 'https://gemini.google.com/app' });
  }
});

chromeApi?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
  const msg = rawMsg as { type?: string; url?: string } | null;
  if (msg?.type === 'FOLIO_FETCH_MEDIA' && typeof msg.url === 'string') {
    void fetchMediaAsDataUrl(msg.url)
      .then((result) => sendResponse(result))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Medienabruf fehlgeschlagen',
        })
      );
    return true; // Keep message channel open for async response
  }
  return undefined;
});
