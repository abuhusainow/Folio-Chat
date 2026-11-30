import type { ChatAttachment, ChatNode, Conversation } from '../types/chat';
import type { CloudMediaUploadResult, CloudSyncConfig } from '../types/sync';
import { cloudFetch, normalizeApiBaseUrl } from './cloudSync';

export const DEFAULT_MEDIA_OFFLOAD_THRESHOLD_BYTES = 64 * 1024;

export interface UploadMediaToCloudOptions {
  config: CloudSyncConfig;
  dataUrl: string;
  mimeType?: string;
  filename?: string;
  sourceUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface OffloadConversationAttachmentsOptions {
  config: CloudSyncConfig;
  conversation: Conversation;
  thresholdBytes?: number;
  fetchImpl?: typeof fetch;
}

function extractMimeTypeFromDataUrl(dataUrl: string): string | undefined {
  const match = /^data:([^;,]+)[;,]/i.exec(dataUrl);
  const extracted = match?.[1]?.trim();
  return extracted || undefined;
}

function estimateDataUrlByteSize(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) return 0;

  const header = dataUrl.slice(0, commaIndex).toLowerCase();
  const payload = dataUrl.slice(commaIndex + 1);

  if (header.includes(';base64')) {
    const cleaned = payload.replace(/\s+/g, '');
    if (!cleaned) return 0;
    const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
  }

  return new TextEncoder().encode(payload).byteLength;
}

function getAttachmentByteSize(attachment: ChatAttachment): number {
  if (typeof attachment.size === 'number' && Number.isFinite(attachment.size) && attachment.size > 0) {
    return attachment.size;
  }
  return estimateDataUrlByteSize(attachment.dataUrl);
}

/** Resolves a media URL against `config.apiBaseUrl` unless it is already absolute or inline. */
export function resolveCloudMediaUrl(config: CloudSyncConfig, mediaUrl: string): string {
  if (
    mediaUrl.startsWith('http://') ||
    mediaUrl.startsWith('https://') ||
    mediaUrl.startsWith('data:') ||
    mediaUrl.startsWith('blob:')
  ) {
    return mediaUrl;
  }
  const base = normalizeApiBaseUrl(config.apiBaseUrl);
  const normalizedPath = mediaUrl.startsWith('/') ? mediaUrl : `/${mediaUrl}`;
  return `${base}${normalizedPath}`;
}

/** Uploads an inline `data:` media payload to `POST /api/media`. */
export async function uploadMediaToCloud(
  options: UploadMediaToCloudOptions
): Promise<CloudMediaUploadResult> {
  const {
    config,
    dataUrl,
    mimeType,
    filename,
    sourceUrl,
    fetchImpl = fetch,
  } = options;

  const resolvedMimeType = mimeType?.trim() || extractMimeTypeFromDataUrl(dataUrl);

  const payload = {
    dataUrl,
    ...(resolvedMimeType !== undefined ? { mimeType: resolvedMimeType } : {}),
    ...(filename !== undefined ? { filename } : {}),
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  };

  return cloudFetch<CloudMediaUploadResult>(
    config,
    '/api/media',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
}

/**
 * Offloads inline `data:` attachments larger than or equal to `thresholdBytes` (default 64 KB)
 * to cloud media storage, returning a new Conversation without mutating the input.
 */
export async function offloadConversationAttachments(
  options: OffloadConversationAttachmentsOptions
): Promise<Conversation> {
  const {
    config,
    conversation,
    thresholdBytes = DEFAULT_MEDIA_OFFLOAD_THRESHOLD_BYTES,
    fetchImpl = fetch,
  } = options;

  let anyNodeChanged = false;
  const updatedNodes: Record<string, ChatNode> = {};

  for (const [nodeId, node] of Object.entries(conversation.nodes)) {
    const attachments = node.attachments;
    if (!attachments || attachments.length === 0) {
      updatedNodes[nodeId] = node;
      continue;
    }

    let nodeAttachmentsChanged = false;
    const nextAttachments: ChatAttachment[] = [];

    for (const attachment of attachments) {
      const isInlineDataUrl = typeof attachment.dataUrl === 'string' && attachment.dataUrl.startsWith('data:');
      if (!isInlineDataUrl || getAttachmentByteSize(attachment) < thresholdBytes) {
        nextAttachments.push(attachment);
        continue;
      }

      const uploaded = await uploadMediaToCloud({
        config,
        dataUrl: attachment.dataUrl,
        mimeType: attachment.mimeType || undefined,
        filename: attachment.name || undefined,
        fetchImpl,
      });

      const resolvedUrl = resolveCloudMediaUrl(config, uploaded.url);
      nextAttachments.push({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        dataUrl: resolvedUrl,
      });
      nodeAttachmentsChanged = true;
    }

    if (nodeAttachmentsChanged) {
      anyNodeChanged = true;
      updatedNodes[nodeId] = {
        ...node,
        attachments: nextAttachments,
      };
    } else {
      updatedNodes[nodeId] = node;
    }
  }

  if (!anyNodeChanged) {
    return conversation;
  }

  return {
    ...conversation,
    nodes: updatedNodes,
  };
}
