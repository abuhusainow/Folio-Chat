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
    };
  };
  action?: {
    onClicked?: {
      addListener: (listener: (tab: { id?: number; url?: string }) => void) => void;
    };
  };
  tabs?: {
    sendMessage?: (tabId: number, message: unknown, callback?: (response?: unknown) => void) => void;
    create?: (createProperties: { url: string }) => void;
  };
}

export function getChromeApi(): ChromeLike | undefined {
  const g = globalThis as unknown as { chrome?: ChromeLike };
  return g.chrome;
}

export function hasChromeStorage(): boolean {
  return Boolean(getChromeApi()?.storage?.local);
}

export function storageGet<T = unknown>(key: string): Promise<T | undefined> {
  const area = getChromeApi()?.storage?.local;
  if (!area) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      area.get(key, (items) => {
        resolve(items ? (items[key] as T | undefined) : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

export function storageSet(key: string, value: unknown): Promise<void> {
  const area = getChromeApi()?.storage?.local;
  if (!area) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      area.set({ [key]: value }, () => resolve());
    } catch {
      resolve();
    }
  });
}

export function storageRemove(key: string): Promise<void> {
  const area = getChromeApi()?.storage?.local;
  if (!area) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      area.remove(key, () => resolve());
    } catch {
      resolve();
    }
  });
}
