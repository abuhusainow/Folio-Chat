// Lightweight typed accessors for Chrome Extension MV3 APIs
// Safe to import in both extension context and standalone web context.

export interface ChromeStorageArea {
  get(keys: string | string[] | null, callback: (items: Record<string, unknown>) => void): void;
  set(items: Record<string, unknown>, callback?: () => void): void;
  remove(keys: string | string[], callback?: () => void): void;
}

export interface ChromeLike {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
    getURL?: (path: string) => string;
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
