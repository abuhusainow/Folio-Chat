import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  LogOut,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import type { CloudImportResult, CloudSyncConfig, CloudSyncState } from '../types/sync';

export interface CloudSyncPanelProps {
  isExtensionMode: boolean;
  syncState: CloudSyncState;
  config: CloudSyncConfig;
  localConversationCount: number;
  onSaveConfig: (config: CloudSyncConfig) => Promise<void> | void;
  onDisconnect: () => Promise<void> | void;
  onSyncNow: () => Promise<void> | void;
  onMigrateLocal: () => Promise<CloudImportResult | null>;
}

type ActiveCloudAction = 'save' | 'disconnect' | 'sync' | 'migrate' | null;

function formatRelativeTimeDe(timestamp: number | undefined, nowMs: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return 'Noch nicht synchronisiert';
  const diffSec = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (diffSec < 45) return 'Gerade eben';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `vor ${diffMin} Min.`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `vor ${diffHours} Std.`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Gestern';
  return `vor ${diffDays} Tagen`;
}

function formatExactTimeDe(timestamp: number | undefined): string | undefined {
  if (!timestamp || !Number.isFinite(timestamp)) return undefined;
  try {
    return new Intl.DateTimeFormat('de-DE', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(timestamp));
  } catch {
    return undefined;
  }
}

function normalizeWorkerUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

function getAuthMethodLabelDe(authMethod: CloudSyncState['authMethod']): string | null {
  switch (authMethod) {
    case 'access':
      return 'Cloudflare Access';
    case 'bearer':
      return 'Bearer Token';
    case 'dev':
      return 'Dev-Modus';
    default:
      return null;
  }
}

function getHelpfulCloudErrorHintDe(errorMessage: string): string {
  const lower = errorMessage.toLowerCase();
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('token') ||
    lower.includes('access')
  ) {
    return 'Tipp: Authentifizierung fehlgeschlagen (401/403). Prüfe deinen Bearer Token (FOLIO_API_TOKEN) oder deine aktive Cloudflare-Access-Sitzung.';
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many')) {
    return 'Tipp: Der Cloudflare Worker meldet zu viele Anfragen (429). Warte einen kurzen Moment und versuche es erneut.';
  }
  if (
    lower.includes('500') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('internal server')
  ) {
    return 'Tipp: Der Cloudflare Worker hat einen Serverfehler (5xx) gemeldet. Prüfe Worker-Logs sowie die D1- und R2-Bindings.';
  }
  if (
    lower.includes('cors') ||
    lower.includes('failed to fetch') ||
    lower.includes('load failed') ||
    lower.includes('network') ||
    lower.includes('offline')
  ) {
    return 'Tipp: Netzwerk- oder CORS-Fehler bei der Verbindung zum Worker. Prüfe Worker-URL, Internetverbindung und die ALLOWED_ORIGINS-Konfiguration.';
  }
  return 'Tipp: Prüfe Worker-URL, Zugangsdaten und Internetverbindung.';
}

/**
 * Compact sidebar trigger and configuration/migration modal for Cloudflare D1 + R2 sync.
 */
export function CloudSyncPanel({
  isExtensionMode,
  syncState,
  config,
  localConversationCount,
  onSaveConfig,
  onDisconnect,
  onSyncNow,
  onMigrateLocal,
}: CloudSyncPanelProps) {
  const isConnected = syncState.status !== 'disconnected';

  const [isOpen, setIsOpen] = useState(false);
  const [isConfigOpen, setIsConfigOpen] = useState(!isConnected);
  const [apiBaseUrl, setApiBaseUrl] = useState(config.apiBaseUrl ?? syncState.apiBaseUrl ?? '');
  const [apiToken, setApiToken] = useState(config.apiToken ?? '');
  const [showToken, setShowToken] = useState(false);
  const [activeAction, setActiveAction] = useState<ActiveCloudAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [migrationResult, setMigrationResult] = useState<CloudImportResult | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isMountedRef = useRef(true);
  const prevConnectedRef = useRef(isConnected);
  const lastPropUrlRef = useRef(config.apiBaseUrl);
  const lastPropTokenRef = useRef(config.apiToken);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (config.apiBaseUrl !== lastPropUrlRef.current) {
      lastPropUrlRef.current = config.apiBaseUrl;
      setApiBaseUrl(config.apiBaseUrl ?? '');
    }
  }, [config.apiBaseUrl]);

  useEffect(() => {
    if (config.apiToken !== lastPropTokenRef.current) {
      lastPropTokenRef.current = config.apiToken;
      setApiToken(config.apiToken ?? '');
    }
  }, [config.apiToken]);

  // Expand config automatically when disconnected, collapse after connecting
  useEffect(() => {
    if (prevConnectedRef.current !== isConnected) {
      prevConnectedRef.current = isConnected;
      setIsConfigOpen(!isConnected);
      if (!isConnected) {
        setMigrationResult(null);
      }
    }
  }, [isConnected]);

  useEffect(() => {
    setActionError(null);
  }, [syncState.status, syncState.lastError, syncState.lastSyncedAt]);

  // Keep relative timestamps fresh every 30s
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Close modal on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const isSaving = activeAction === 'save';
  const isDisconnecting = activeAction === 'disconnect';
  const isMigrating = activeAction === 'migrate';
  const isSyncing = syncState.status === 'syncing' || activeAction === 'sync';
  const isBusy = activeAction !== null || syncState.status === 'syncing';
  const displayError = actionError || syncState.lastError;
  const hasError = syncState.status === 'error' || Boolean(displayError);

  const activeWorkerUrl = normalizeWorkerUrl(syncState.apiBaseUrl || config.apiBaseUrl || '');
  const authMethodLabel = getAuthMethodLabelDe(syncState.authMethod);
  const exactLastSynced = formatExactTimeDe(syncState.lastSyncedAt);

  const compactStatusLabel = useMemo(() => {
    if (isDisconnecting) return 'Trennt…';
    if (isSaving) return 'Speichert…';
    if (isMigrating) return 'Migriert…';
    if (isSyncing) return 'Synchronisiert…';
    if (syncState.status === 'error' || Boolean(actionError)) return 'Sync-Fehler';
    if (isConnected) {
      if (syncState.lastSyncedAt) {
        return `Synchronisiert · ${formatRelativeTimeDe(syncState.lastSyncedAt, nowMs)}`;
      }
      return 'Verbunden';
    }
    return 'Nicht verbunden';
  }, [
    isDisconnecting,
    isSaving,
    isMigrating,
    isSyncing,
    syncState.status,
    syncState.lastSyncedAt,
    actionError,
    isConnected,
    nowMs,
  ]);

  const statusDotClass = useMemo(() => {
    if (!isConnected && !isSaving) {
      return 'bg-slate-300 dark:bg-slate-600';
    }
    if (isDisconnecting || isSaving || isMigrating || isSyncing) {
      return 'bg-blue-500 animate-pulse';
    }
    if (syncState.status === 'error' || Boolean(actionError)) {
      return 'bg-red-500';
    }
    return 'bg-emerald-500';
  }, [
    isConnected,
    isSaving,
    isDisconnecting,
    isMigrating,
    isSyncing,
    syncState.status,
    actionError,
  ]);

  const handleSaveConfig = async (e?: FormEvent) => {
    e?.preventDefault();
    if (isBusy) return;

    const normalizedUrl = normalizeWorkerUrl(apiBaseUrl);
    if (isExtensionMode && !normalizedUrl) {
      setActionError(
        'Im Extension-Modus ist die vollständige URL deines Cloudflare Workers erforderlich.'
      );
      return;
    }

    setActionError(null);
    setActiveAction('save');
    try {
      await onSaveConfig({
        apiBaseUrl: normalizedUrl,
        apiToken: apiToken.trim() || undefined,
        enabled: true,
      });
    } catch (err) {
      if (isMountedRef.current) {
        setActionError(
          err instanceof Error && err.message ? err.message : 'Konfiguration konnte nicht gespeichert werden.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const handleDisconnect = async () => {
    if (isBusy) return;
    setActionError(null);
    setActiveAction('disconnect');
    try {
      await onDisconnect();
      if (isMountedRef.current) {
        setMigrationResult(null);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setActionError(
          err instanceof Error && err.message ? err.message : 'Trennen fehlgeschlagen.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const handleSyncNow = async () => {
    if (isBusy) return;
    setActionError(null);
    setActiveAction('sync');
    try {
      await onSyncNow();
    } catch (err) {
      if (isMountedRef.current) {
        setActionError(
          err instanceof Error && err.message ? err.message : 'Synchronisierung fehlgeschlagen.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const handleMigrateLocal = async () => {
    if (isBusy || localConversationCount === 0) return;
    setActionError(null);
    setMigrationResult(null);
    setActiveAction('migrate');
    try {
      const result = await onMigrateLocal();
      if (isMountedRef.current && result) {
        setMigrationResult(result);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setActionError(
          err instanceof Error && err.message ? err.message : 'Migration fehlgeschlagen.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const renderConfigForm = () => (
    <form onSubmit={(e) => void handleSaveConfig(e)} className="space-y-3">
      <div>
        <label
          htmlFor="cloud-sync-worker-url"
          className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
        >
          Worker-URL
        </label>
        <input
          id="cloud-sync-worker-url"
          type="text"
          inputMode="url"
          value={apiBaseUrl}
          onChange={(e) => setApiBaseUrl(e.target.value)}
          placeholder={
            isExtensionMode
              ? 'https://folio-chat.<subdomain>.workers.dev'
              : 'Leer lassen für aktuelle Domain (Same-Origin)'
          }
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
        />
        <p className="mt-1 text-[10.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {isExtensionMode
            ? 'Im Chrome-Extension-Modus ist die deployed URL deines Cloudflare Workers erforderlich.'
            : 'Im Web-Modus leer lassen, um die aktuelle Domain (Same-Origin) zu verwenden.'}
        </p>
      </div>

      <div>
        <label
          htmlFor="cloud-sync-api-token"
          className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
        >
          Bearer Token (optional, <code className="text-[10.5px]">FOLIO_API_TOKEN</code>)
        </label>
        <div className="relative">
          <input
            id="cloud-sync-api-token"
            type={showToken ? 'text' : 'password'}
            value={apiToken}
            onChange={(e) => setApiToken(e.target.value)}
            placeholder="Optional bei Cloudflare Access"
            autoComplete="off"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-2.5 pr-8 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setShowToken((prev) => !prev)}
            aria-label={showToken ? 'Token verbergen' : 'Token anzeigen'}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            {showToken ? (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <button
        type="submit"
        disabled={isBusy}
        className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
      >
        {isSaving ? (
          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>
          {isSaving
            ? 'Speichert…'
            : isConnected
              ? 'Konfiguration speichern'
              : 'Verbinden & Speichern'}
        </span>
      </button>
    </form>
  );

  return (
    <>
      {/* Compact sidebar status button */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Cloudflare Sync öffnen"
        title={exactLastSynced ? `Zuletzt synchronisiert: ${exactLastSynced}` : 'Cloudflare Sync'}
        className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          {isBusy ? (
            <RefreshCw
              className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400 animate-spin"
              aria-hidden="true"
            />
          ) : syncState.status === 'error' || Boolean(actionError) ? (
            <AlertCircle
              className="h-3.5 w-3.5 shrink-0 text-red-500 dark:text-red-400"
              aria-hidden="true"
            />
          ) : isConnected ? (
            <Cloud
              className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
          ) : (
            <CloudOff
              className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500"
              aria-hidden="true"
            />
          )}
          <span className="flex flex-col min-w-0 leading-tight">
            <span className="truncate text-[12px] font-medium text-slate-700 dark:text-slate-200">
              Cloudflare Sync
            </span>
            <span
              className={`truncate text-[10.5px] font-normal ${
                syncState.status === 'error' || Boolean(actionError)
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              {compactStatusLabel}
            </span>
          </span>
        </span>
        <span
          className={`h-2 w-2 rounded-full shrink-0 ${statusDotClass}`}
          aria-hidden="true"
        />
      </button>

      {/* Clean modal dialog */}
      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cloud-sync-dialog-title"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setIsOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11151E] shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100">
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 shrink-0">
                  <Cloud className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2
                      id="cloud-sync-dialog-title"
                      className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100"
                    >
                      Cloudflare Sync
                    </h2>
                    <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      Cloudflare D1 + R2
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Geräteübergreifende Synchronisierung für Web &amp; Extension
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Schließen"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Body */}
            <div className="px-5 py-4 space-y-4 max-h-[80vh] overflow-y-auto">
              {isConnected ? (
                <>
                  {/* Connection Status Card */}
                  <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {isBusy ? (
                          <RefreshCw
                            className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400 animate-spin"
                            aria-hidden="true"
                          />
                        ) : hasError ? (
                          <AlertCircle
                            className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                            aria-hidden="true"
                          />
                        ) : (
                          <CheckCircle2
                            className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {syncState.userEmail || 'Cloudflare Worker verbunden'}
                          </div>
                          {authMethodLabel && (
                            <span className="mt-0.5 inline-flex items-center rounded-md bg-slate-200/70 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                              {authMethodLabel}
                            </span>
                          )}
                        </div>
                      </div>

                      {isDisconnecting ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 dark:bg-slate-800 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 dark:text-slate-300 shrink-0">
                          Trennt…
                        </span>
                      ) : isSyncing || isMigrating || isSaving ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-blue-100/80 dark:bg-blue-950/60 px-2 py-0.5 text-[10.5px] font-medium text-blue-700 dark:text-blue-300 shrink-0">
                          {isMigrating ? 'Migriert…' : isSaving ? 'Speichert…' : 'Synchronisiert…'}
                        </span>
                      ) : hasError ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-100/80 dark:bg-red-950/60 px-2 py-0.5 text-[10.5px] font-medium text-red-700 dark:text-red-300 shrink-0">
                          Fehler
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100/80 dark:bg-emerald-950/60 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                          Aktiv
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400">
                      <div className="flex items-center justify-between gap-3">
                        <span className="shrink-0">Worker-URL</span>
                        <span
                          title={activeWorkerUrl || 'Aktuelle Domain (Same-Origin)'}
                          className="font-medium text-slate-700 dark:text-slate-300 truncate"
                        >
                          {activeWorkerUrl || 'Aktuelle Domain (Same-Origin)'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <span>Letzte Synchronisierung</span>
                        <span
                          title={exactLastSynced}
                          className="font-medium text-slate-700 dark:text-slate-300 tabular-nums"
                        >
                          {isSyncing
                            ? 'Synchronisiert…'
                            : formatRelativeTimeDe(syncState.lastSyncedAt, nowMs)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Error alert if present */}
                  {hasError && displayError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/35 p-3 text-xs text-red-800 dark:text-red-200 space-y-1">
                      <div className="flex items-start gap-2 font-medium">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <span className="break-words">{displayError}</span>
                      </div>
                      <p className="pl-6 text-[11px] text-red-700/90 dark:text-red-300/80 leading-relaxed">
                        {getHelpfulCloudErrorHintDe(displayError)}
                      </p>
                    </div>
                  )}

                  {/* Migration feedback banner */}
                  {migrationResult && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/80 dark:bg-emerald-950/35 p-3 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
                      <div className="flex items-center gap-2 font-medium">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>Migration abgeschlossen</span>
                      </div>
                      <p className="pl-6 text-[11px] text-emerald-800/90 dark:text-emerald-200/80">
                        {migrationResult.imported} importiert · {migrationResult.skipped}{' '}
                        übersprungen · {migrationResult.tombstonesApplied} Löschungen übernommen
                      </p>
                    </div>
                  )}

                  {/* Primary Actions */}
                  <div className="space-y-2 pt-0.5">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSyncNow()}
                        disabled={isBusy}
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isSyncing ? 'Synchronisiert…' : 'Jetzt synchronisieren'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDisconnect()}
                        disabled={isBusy}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 hover:border-red-200 dark:hover:bg-red-950/40 dark:hover:text-red-400 dark:hover:border-red-900/60 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        {isDisconnecting ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{isDisconnecting ? 'Trennt…' : 'Trennen'}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleMigrateLocal()}
                      disabled={isBusy || localConversationCount === 0}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      {isMigrating ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {isMigrating
                          ? 'Migriert lokale Chats…'
                          : `Lokale Chats migrieren (${localConversationCount})`}
                      </span>
                    </button>
                  </div>

                  {/* Collapsible Configuration Form */}
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setIsConfigOpen((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors cursor-pointer text-left"
                    >
                      <span>Konfiguration (Worker-URL &amp; Token)</span>
                      {isConfigOpen ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                    </button>

                    {isConfigOpen && (
                      <div className="px-3 pb-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/30">
                        {renderConfigForm()}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {/* Disconnected explanation */}
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    Synchronisiert deine Chats, Branches und Notes mit deinem eigenen Cloudflare
                    Worker (D1-Datenbank + R2-Speicher) im Web und in der Chrome-Extension.
                  </p>

                  {/* Error alert if previous connect/config failed */}
                  {hasError && displayError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/35 p-3 text-xs text-red-800 dark:text-red-200 space-y-1">
                      <div className="flex items-start gap-2 font-medium">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <span className="break-words">{displayError}</span>
                      </div>
                      <p className="pl-6 text-[11px] text-red-700/90 dark:text-red-300/80 leading-relaxed">
                        {getHelpfulCloudErrorHintDe(displayError)}
                      </p>
                    </div>
                  )}

                  {/* Expandable Configuration Form (open by default when disconnected) */}
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setIsConfigOpen((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors cursor-pointer text-left"
                    >
                      <span>Verbindung konfigurieren (Worker-URL &amp; Token)</span>
                      {isConfigOpen ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                    </button>

                    {isConfigOpen && (
                      <div className="px-3 pb-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/30">
                        {renderConfigForm()}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
