import { findMediaBySha256, getMediaRecord, insertMediaRecord } from './db';
import type { Env } from './env';

const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const DATA_URL_RE = /^data:([^;,]+)?;base64,(.+)$/is;

interface MediaUploadBody {
  dataUrl?: unknown;
  mimeType?: unknown;
  filename?: unknown;
  sourceUrl?: unknown;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function decodeBase64ToBytes(base64Raw: string): Uint8Array {
  const cleaned = base64Raw.replace(/\s+/g, '');
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedSize = Math.floor((cleaned.length * 3) / 4) - padding;
  if (estimatedSize > MAX_MEDIA_BYTES) {
    throw new RangeError('Media exceeds 20 MB limit');
  }
  const binary = atob(cleaned);
  if (binary.length > MAX_MEDIA_BYTES) {
    throw new RangeError('Media exceeds 20 MB limit');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Handles `POST /api/media`: validates base64 data URL, deduplicates by SHA-256, and stores in R2 + D1. */
export async function handleMediaUpload(
  request: Request,
  env: Env,
  userId: string
): Promise<Response> {
  let body: MediaUploadBody;
  try {
    body = (await request.json()) as MediaUploadBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  if (!body || typeof body.dataUrl !== 'string' || !body.dataUrl.trim()) {
    return jsonResponse({ error: 'Missing required dataUrl field' }, 400);
  }

  const match = DATA_URL_RE.exec(body.dataUrl.trim());
  if (!match) {
    return jsonResponse({ error: 'Invalid base64 dataUrl' }, 400);
  }

  const headerMime = match[1]?.trim();
  const base64Payload = match[2]?.trim() ?? '';
  if (!base64Payload) {
    return jsonResponse({ error: 'Empty base64 payload' }, 400);
  }

  let bytes: Uint8Array;
  try {
    bytes = decodeBase64ToBytes(base64Payload);
  } catch (err) {
    if (err instanceof RangeError) {
      return jsonResponse({ error: 'Media exceeds 20 MB limit' }, 413);
    }
    return jsonResponse({ error: 'Invalid base64 dataUrl' }, 400);
  }

  const mimeType =
    (typeof body.mimeType === 'string' && body.mimeType.trim()) ||
    headerMime ||
    'application/octet-stream';
  const filename =
    typeof body.filename === 'string' && body.filename.trim()
      ? body.filename.trim()
      : undefined;
  const sourceUrl =
    typeof body.sourceUrl === 'string' && body.sourceUrl.trim()
      ? body.sourceUrl.trim()
      : undefined;

  const sha256 = await computeSha256Hex(bytes);
  const existing = await findMediaBySha256(env.DB, userId, sha256);
  if (existing) {
    return jsonResponse(
      {
        id: existing.id,
        key: existing.r2Key,
        url: `/api/media/${existing.id}`,
        mimeType: existing.mimeType,
        size: existing.size,
        sha256: existing.sha256,
      },
      200
    );
  }

  const id = crypto.randomUUID();
  const r2Key = `users/${userId}/${sha256}`;

  await env.MEDIA_BUCKET.put(r2Key, bytes, {
    httpMetadata: { contentType: mimeType },
  });

  await insertMediaRecord(env.DB, {
    id,
    userId,
    r2Key,
    sha256,
    mimeType,
    size: bytes.byteLength,
    filename,
    sourceUrl,
    createdAt: Date.now(),
  });

  return jsonResponse(
    {
      id,
      key: r2Key,
      url: `/api/media/${id}`,
      mimeType,
      size: bytes.byteLength,
      sha256,
    },
    201
  );
}

/** Handles `GET /api/media/:id`: verifies ownership in D1 and streams the object from R2. */
export async function handleMediaGet(
  _request: Request,
  env: Env,
  userId: string,
  mediaId: string
): Promise<Response> {
  const record = await getMediaRecord(env.DB, mediaId);
  if (!record || record.userId !== userId) {
    return jsonResponse({ error: 'Media not found' }, 404);
  }

  const obj = await env.MEDIA_BUCKET.get(record.r2Key);
  if (!obj) {
    return jsonResponse({ error: 'Media object not found' }, 404);
  }

  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || record.mimeType || 'application/octet-stream',
      ETag: obj.httpEtag || record.sha256,
      'Cache-Control': 'private, max-age=31536000, immutable',
    },
  });
}
