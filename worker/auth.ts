import type { Env } from './env';

export interface AuthContext {
  userId: string;
  email?: string;
  mode: 'access' | 'token' | 'dev';
}

const ALLOWED_METHODS = 'GET, POST, PUT, DELETE, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, Authorization, Cf-Access-Authenticated-User-Email';

const textEncoder = new TextEncoder();

/** Constant-time UTF-8 string equality check to prevent timing attacks. */
function constantTimeEqual(a: string, b: string): boolean {
  const bufA = textEncoder.encode(a);
  const bufB = textEncoder.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

/** Authenticates an incoming Worker request using Access email, Bearer token, or dev mode. */
export function authenticateRequest(request: Request, env: Env): AuthContext | null {
  const accessEmail = request.headers.get('Cf-Access-Authenticated-User-Email')?.trim();
  if (accessEmail) {
    const normalizedEmail = accessEmail.toLowerCase();
    return {
      userId: normalizedEmail,
      email: normalizedEmail,
      mode: 'access',
    };
  }

  const configuredToken = env.FOLIO_API_TOKEN?.trim();
  if (configuredToken) {
    const authHeader = request.headers.get('Authorization')?.trim() ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    const providedToken = match?.[1]?.trim() ?? '';
    if (!providedToken || !constantTimeEqual(providedToken, configuredToken)) {
      return null;
    }
    return {
      userId: 'default',
      mode: 'token',
    };
  }

  return {
    userId: 'default',
    mode: 'dev',
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesOriginPattern(origin: string, pattern: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return origin === pattern;
  const regexStr = `^${pattern.split('*').map(escapeRegex).join('.*')}$`;
  return new RegExp(regexStr, 'i').test(origin);
}

function isOriginAllowed(origin: string, env: Env): boolean {
  if (
    origin.startsWith('chrome-extension://') ||
    /^http:\/\/localhost(?::\d+)?$/i.test(origin) ||
    /^http:\/\/127\.0\.0\.1(?::\d+)?$/i.test(origin)
  ) {
    return true;
  }

  const rawAllowed = env.ALLOWED_ORIGINS?.trim();
  if (!rawAllowed) return false;

  const patterns = rawAllowed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  return patterns.some((pattern) => matchesOriginPattern(origin, pattern));
}

function hasWildcardOrigin(env: Env): boolean {
  const rawAllowed = env.ALLOWED_ORIGINS?.trim();
  if (!rawAllowed) return false;
  return rawAllowed
    .split(',')
    .map((item) => item.trim())
    .includes('*');
}

/** Builds CORS headers for the request origin against built-in and `ALLOWED_ORIGINS` rules. */
export function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin')?.trim();
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Max-Age': '86400',
  };

  if (origin) {
    if (isOriginAllowed(origin, env)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
  } else if (hasWildcardOrigin(env)) {
    headers['Access-Control-Allow-Origin'] = '*';
  }

  return headers;
}

/** Handles `OPTIONS` CORS preflight requests. */
export function handleCorsPreflight(request: Request, env: Env): Response {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(request, env),
  });
}

/** Clones a Response with CORS headers applied. */
export function withCors(response: Response, request: Request, env: Env): Response {
  const corsHeaders = getCorsHeaders(request, env);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) {
    if (key.toLowerCase() === 'vary') {
      const existing = headers.get('Vary');
      if (!existing) {
        headers.set('Vary', value);
      } else if (!existing.split(',').map((v) => v.trim().toLowerCase()).includes(value.toLowerCase())) {
        headers.set('Vary', `${existing}, ${value}`);
      }
    } else {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
