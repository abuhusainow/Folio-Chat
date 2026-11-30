import type { Conversation } from '../src/types/chat';
import { authenticateRequest, handleCorsPreflight, withCors } from './auth';
import { ALLOWED_MODELS, DEFAULT_MODEL, handleChatRequest } from './chat';
import {
  deleteConversation,
  getConversation,
  getUserPrefs,
  importConversations,
  listConversations,
  putUserPrefs,
  searchNodes,
  syncConversations,
  upsertConversation,
  type ImportRequestPayload,
  type SyncRequestPayload,
} from './db';
import type { Env, ExecutionContext } from './env';
import { handleMediaGet, handleMediaUpload } from './r2';

class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function parseJsonBody<T>(request: Request): Promise<T> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new BadRequestError('Invalid JSON body');
  }
  if (!isPlainObject(parsed)) {
    throw new BadRequestError('Request body must be a JSON object');
  }
  return parsed as T;
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new BadRequestError('Malformed URL path segment');
  }
}

function logApiRequest(
  method: string,
  path: string,
  status: number,
  startedAt: number,
  userId: string | null
): void {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      method,
      path,
      status,
      durationMs: Date.now() - startedAt,
      userId,
    })
  );
}

async function routeApiRequest(
  request: Request,
  env: Env,
  url: URL
): Promise<{ response: Response; userId: string | null }> {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return { response: handleCorsPreflight(request, env), userId: null };
  }

  if (method === 'GET' && pathname === '/api/health') {
    return {
      response: jsonResponse({
        ok: true,
        models: Array.from(ALLOWED_MODELS),
        defaultModel: DEFAULT_MODEL,
        defaultThinkingLevel: 'MINIMAL',
        storage: 'd1+r2',
      }),
      userId: null,
    };
  }

  const auth = authenticateRequest(request, env);
  if (!auth) {
    return {
      response: jsonResponse({ error: 'Unauthorized' }, 401),
      userId: null,
    };
  }

  const userId = auth.userId;

  if (method === 'GET' && pathname === '/api/me') {
    return {
      response: jsonResponse({
        userId: auth.userId,
        email: auth.email,
        mode: auth.mode,
        authenticated: true,
        authMethod: auth.mode === 'token' ? 'bearer' : auth.mode,
      }),
      userId,
    };
  }

  if (method === 'POST' && pathname === '/api/chat') {
    return {
      response: await handleChatRequest(request, env),
      userId,
    };
  }

  if (method === 'POST' && pathname === '/api/sync') {
    const body = await parseJsonBody<SyncRequestPayload>(request);
    if (!Array.isArray(body.conversations)) {
      throw new BadRequestError('conversations must be an array');
    }
    const result = await syncConversations(env.DB, userId, body);
    return { response: jsonResponse(result), userId };
  }

  if (method === 'POST' && pathname === '/api/import') {
    const body = await parseJsonBody<ImportRequestPayload>(request);
    if (!Array.isArray(body.conversations)) {
      throw new BadRequestError('conversations must be an array');
    }
    const result = await importConversations(env.DB, userId, body);
    return { response: jsonResponse(result), userId };
  }

  if (method === 'GET' && pathname === '/api/conversations') {
    const sinceRaw = url.searchParams.get('since');
    let since: number | undefined;
    if (sinceRaw !== null && sinceRaw !== '') {
      const parsed = Number(sinceRaw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new BadRequestError('Invalid since query parameter');
      }
      since = parsed;
    }
    const result = await listConversations(
      env.DB,
      userId,
      since !== undefined ? { since } : undefined
    );
    return { response: jsonResponse(result), userId };
  }

  const convMatch = /^\/api\/conversations\/([^/]+)$/.exec(pathname);
  if (convMatch) {
    const conversationId = decodePathSegment(convMatch[1]);

    if (method === 'GET') {
      const conversation = await getConversation(env.DB, userId, conversationId);
      if (!conversation) {
        return { response: jsonResponse({ error: 'Conversation not found' }, 404), userId };
      }
      return { response: jsonResponse(conversation), userId };
    }

    if (method === 'PUT') {
      const body = await parseJsonBody<Partial<Conversation>>(request);
      if (typeof body.id === 'string' && body.id !== conversationId) {
        throw new BadRequestError('Conversation ID in body does not match URL');
      }
      const conversation = {
        ...body,
        id: conversationId,
      } as Conversation;
      const saved = await upsertConversation(env.DB, userId, conversation);
      return { response: jsonResponse(saved), userId };
    }

    if (method === 'DELETE') {
      const deletedAtRaw = url.searchParams.get('deletedAt');
      const deletedAt =
        deletedAtRaw !== null && deletedAtRaw !== '' && Number.isFinite(Number(deletedAtRaw))
          ? Number(deletedAtRaw)
          : undefined;
      const result = await deleteConversation(env.DB, userId, conversationId, deletedAt);
      return { response: jsonResponse(result), userId };
    }
  }

  if (method === 'GET' && pathname === '/api/search') {
    const q = url.searchParams.get('q') ?? '';
    const limitRaw = url.searchParams.get('limit');
    let limit: number | undefined;
    if (limitRaw !== null && limitRaw !== '') {
      const parsed = Number(limitRaw);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = parsed;
      }
    }
    const hits = await searchNodes(env.DB, userId, q, limit);
    return { response: jsonResponse({ hits }), userId };
  }

  if (pathname === '/api/prefs') {
    if (method === 'GET') {
      const record = await getUserPrefs(env.DB, userId);
      return { response: jsonResponse(record), userId };
    }
    if (method === 'PUT') {
      const body = await parseJsonBody<Record<string, unknown>>(request);
      const prefs = isPlainObject(body.prefs) ? body.prefs : body;
      const saved = await putUserPrefs(env.DB, userId, prefs);
      return { response: jsonResponse(saved), userId };
    }
  }

  if (method === 'POST' && pathname === '/api/media') {
    return {
      response: await handleMediaUpload(request, env, userId),
      userId,
    };
  }

  const mediaMatch = /^\/api\/media\/([^/]+)$/.exec(pathname);
  if (mediaMatch && method === 'GET') {
    const mediaId = decodePathSegment(mediaMatch[1]);
    return {
      response: await handleMediaGet(request, env, userId, mediaId),
      userId,
    };
  }

  return {
    response: jsonResponse({ error: 'API endpoint not found' }, 404),
    userId,
  };
}

async function handleAssetRequest(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.ASSETS) {
    return new Response('Not Found', { status: 404 });
  }

  const assetResponse = await env.ASSETS.fetch(request);
  if (assetResponse.status === 404 && request.method.toUpperCase() === 'GET') {
    const accept = request.headers.get('Accept') ?? '';
    const lastSegment = url.pathname.split('/').pop() ?? '';
    const hasExtension = lastSegment.includes('.');
    if (accept.includes('text/html') || !hasExtension) {
      const indexRequest = new Request(new URL('/index.html', request.url), request);
      return env.ASSETS.fetch(indexRequest);
    }
  }

  return assetResponse;
}

/** Main request handler for the Folio Chat Cloudflare Worker. */
export async function handleRequest(
  request: Request,
  env: Env,
  _ctx?: ExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const startedAt = Date.now();
    let userId: string | null = null;
    let response: Response;

    try {
      const result = await routeApiRequest(request, env, url);
      response = result.response;
      userId = result.userId;
    } catch (err) {
      if (err instanceof BadRequestError) {
        response = jsonResponse({ error: err.message }, 400);
      } else {
        console.error('Unhandled API error:', err);
        response = jsonResponse({ error: 'Internal server error' }, 500);
      }
    }

    const finalResponse = withCors(response, request, env);
    logApiRequest(request.method.toUpperCase(), pathname, finalResponse.status, startedAt, userId);
    return finalResponse;
  }

  return handleAssetRequest(request, env, url);
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
