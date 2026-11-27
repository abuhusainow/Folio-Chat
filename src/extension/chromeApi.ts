// Lightweight typed accessors for Chrome Extension MV3 APIs
// Safe to import in both extension context and standalone web context.

export interface ChromeStorageArea {
  get(keys: string | string[] | null, callback: (items: Record<string, unknown>) => void): void;
  set(items: Record<string, unknown>, callback?: () => void): void;
  remove(keys: string | string[], callback?: () => void): void;
}

export const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const PLACEHOLDER_OAUTH_CLIENT_ID =
  'YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com';

export interface ChromeIdentityApi {
  getAuthToken?: (
    details: { interactive?: boolean; scopes?: string[] },
    callback: (token?: string | { token?: string }) => void
  ) => void;
  removeCachedAuthToken?: (details: { token: string }, callback?: () => void) => void;
  launchWebAuthFlow?: (
    details: { url: string; interactive?: boolean },
    callback: (responseUrl?: string) => void
  ) => void;
  getRedirectURL?: (path?: string) => string;
}

export interface ChromeLike {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
    getURL?: (path: string) => string;
    getManifest?: () => {
      oauth2?: {
        client_id?: string;
        scopes?: string[];
      };
    };
    sendMessage?: (message: unknown, callback?: (response: unknown) => void) => void;
    onMessage?: {
      addListener: (
        listener: (
          message: unknown,
          sender: unknown,
          sendResponse: (response?: unknown) => void
        ) => boolean | void
      ) => void;
    };
  };
  storage?: {
    local?: ChromeStorageArea;
    onChanged?: {
      addListener: (
        listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
      ) => void;
      removeListener?: (
        listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
      ) => void;
    };
  };
  identity?: ChromeIdentityApi;
  action?: {
    onClicked?: {
      addListener: (listener: (tab: { id?: number; url?: string }) => void) => void;
    };
  };
  tabs?: {
    sendMessage?: {
      (tabId: number, message: unknown, callback?: (response?: unknown) => void): void;
      (
        tabId: number,
        message: unknown,
        options: { frameId?: number },
        callback?: (response?: unknown) => void
      ): void;
    };
    create?: (createProperties: { url: string }) => void;
    query?: (
      queryInfo: { url?: string | string[] },
      callback: (tabs: Array<{ id?: number; url?: string }>) => void
    ) => void;
  };
}

export function getChromeApi(): ChromeLike | undefined {
  const g = globalThis as unknown as { chrome?: ChromeLike };
  return g.chrome;
}

export function hasChromeStorage(): boolean {
  try {
    return Boolean(getChromeApi()?.storage?.local);
  } catch {
    return false;
  }
}

export function storageGetChecked<T = unknown>(
  key: string
): Promise<{ ok: boolean; value?: T }> {
  return new Promise((resolve) => {
    try {
      const area = getChromeApi()?.storage?.local;
      if (!area) {
        resolve({ ok: false });
        return;
      }
      area.get(key, (items) => {
        try {
          if (getChromeApi()?.runtime?.lastError) {
            resolve({ ok: false });
            return;
          }
        } catch {
          resolve({ ok: false });
          return;
        }
        resolve({ ok: true, value: items ? (items[key] as T | undefined) : undefined });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

export function storageGet<T = unknown>(key: string): Promise<T | undefined> {
  return storageGetChecked<T>(key).then((res) => (res.ok ? res.value : undefined));
}

export function storageSet(key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => {
    try {
      const area = getChromeApi()?.storage?.local;
      if (!area) {
        resolve();
        return;
      }
      area.set({ [key]: value }, () => {
        try {
          void getChromeApi()?.runtime?.lastError;
        } catch {
          // Extension context invalidated
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export function storageRemove(key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const area = getChromeApi()?.storage?.local;
      if (!area) {
        resolve();
        return;
      }
      area.remove(key, () => {
        try {
          void getChromeApi()?.runtime?.lastError;
        } catch {
          // Extension context invalidated
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export function isPlaceholderOAuthClientId(clientId?: string | null): boolean {
  const trimmed = (clientId ?? '').trim();
  return (
    !trimmed ||
    trimmed === PLACEHOLDER_OAUTH_CLIENT_ID ||
    trimmed.startsWith('YOUR_') ||
    trimmed.includes('YOUR_GOOGLE_OAUTH_CLIENT_ID')
  );
}

export function getManifestOAuthClientId(): string | undefined {
  try {
    const manifest = getChromeApi()?.runtime?.getManifest?.();
    const id = manifest?.oauth2?.client_id?.trim();
    return id || undefined;
  } catch {
    return undefined;
  }
}

export function getDriveRedirectUrl(): string | undefined {
  try {
    const identity = getChromeApi()?.identity;
    if (!identity?.getRedirectURL) return undefined;
    return identity.getRedirectURL('oauth2');
  } catch {
    return undefined;
  }
}

export function getDriveAuthToken(interactive: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const chromeApi = getChromeApi();
      const identity = chromeApi?.identity;
      if (!identity?.getAuthToken) {
        reject(
          new Error('chrome.identity.getAuthToken ist in diesem Browser nicht verfügbar.')
        );
        return;
      }
      identity.getAuthToken(
        { interactive, scopes: [DRIVE_APPDATA_SCOPE] },
        (rawToken) => {
          let lastErr: string | undefined;
          try {
            const errObj = chromeApi?.runtime?.lastError;
            if (errObj) {
              lastErr = errObj.message || 'Unbekannter Chrome-Fehler';
            }
          } catch {
            lastErr = 'Extension context invalidated';
          }
          if (lastErr) {
            reject(new Error(lastErr));
            return;
          }
          const token =
            typeof rawToken === 'string'
              ? rawToken
              : rawToken && typeof rawToken === 'object'
                ? rawToken.token
                : undefined;
          if (!token) {
            reject(new Error('Kein Google OAuth-Token erhalten.'));
            return;
          }
          resolve(token);
        }
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function removeDriveAuthToken(token: string): Promise<void> {
  if (!token) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    try {
      const identity = getChromeApi()?.identity;
      if (!identity?.removeCachedAuthToken) {
        resolve();
        return;
      }
      identity.removeCachedAuthToken({ token }, () => {
        try {
          void getChromeApi()?.runtime?.lastError;
        } catch {
          // Extension context invalidated
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export function launchDriveWebAuthFlow(
  clientId: string,
  interactive = true,
  loginHint?: string
): Promise<{ token: string; expiresInSec?: number }> {
  return new Promise((resolve, reject) => {
    try {
      const chromeApi = getChromeApi();
      const identity = chromeApi?.identity;
      if (!identity?.launchWebAuthFlow || !identity?.getRedirectURL) {
        reject(
          new Error('chrome.identity.launchWebAuthFlow ist in diesem Browser nicht verfügbar.')
        );
        return;
      }
      const trimmedClientId = clientId.trim();
      if (isPlaceholderOAuthClientId(trimmedClientId)) {
        reject(
          new Error(
            'Keine gültige Google OAuth Client-ID konfiguriert. Siehe DRIVE_SYNC_SETUP.md.'
          )
        );
        return;
      }

      const redirectUri = identity.getRedirectURL('oauth2');
      const params = new URLSearchParams({
        client_id: trimmedClientId,
        redirect_uri: redirectUri,
        response_type: 'token',
        scope: DRIVE_APPDATA_SCOPE,
        include_granted_scopes: 'true',
      });
      const trimmedLoginHint = loginHint?.trim();
      if (trimmedLoginHint) {
        params.set('login_hint', trimmedLoginHint);
      }
      if (!interactive) {
        params.set('prompt', 'none');
      }
      const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;

      identity.launchWebAuthFlow({ url: authUrl, interactive }, (responseUrl) => {
        let lastErr: string | undefined;
        try {
          const errObj = chromeApi?.runtime?.lastError;
          if (errObj) {
            lastErr = errObj.message || 'Unbekannter Chrome-Fehler';
          }
        } catch {
          lastErr = 'Extension context invalidated';
        }
        if (lastErr) {
          reject(new Error(lastErr));
          return;
        }
        if (!responseUrl) {
          reject(new Error('Google-Anmeldung wurde abgebrochen.'));
          return;
        }
        try {
          const parsed = new URL(responseUrl);
          const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
          const queryParams = parsed.searchParams;
          const oauthError = hashParams.get('error') || queryParams.get('error');
          if (oauthError) {
            const desc =
              hashParams.get('error_description') || queryParams.get('error_description');
            reject(new Error(desc ? `${oauthError}: ${desc}` : `OAuth-Fehler: ${oauthError}`));
            return;
          }
          const accessToken = hashParams.get('access_token');
          if (!accessToken) {
            reject(new Error('Kein Access-Token in der OAuth-Antwort gefunden.'));
            return;
          }
          const expiresRaw = hashParams.get('expires_in');
          const expiresInSec = expiresRaw ? Number(expiresRaw) : undefined;
          resolve({
            token: accessToken,
            expiresInSec:
              typeof expiresInSec === 'number' && Number.isFinite(expiresInSec)
                ? expiresInSec
                : undefined,
          });
        } catch (parseErr) {
          reject(
            parseErr instanceof Error
              ? parseErr
              : new Error('OAuth-Antwort konnte nicht geparst werden.')
          );
        }
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function getDriveAuthTokenInteractiveFallback(
  clientId: string,
  interactive = true
): Promise<string> {
  const { token } = await launchDriveWebAuthFlow(clientId, interactive);
  return token;
}
