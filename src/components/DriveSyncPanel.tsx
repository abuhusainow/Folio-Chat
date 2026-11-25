import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Copy,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DriveSyncState } from '../types/sync';

interface DriveSyncPanelProps {
  syncState: DriveSyncState;
  isExtensionMode: boolean;
  redirectUrl?: string;
  onConnect: (customClientId?: string) => Promise<void> | void;
  onDisconnect: () => Promise<void> | void;
  onSyncNow: (interactive?: boolean) => Promise<void> | void;
}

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

function getHelpfulErrorHintDe(errorMessage: string): string {
  const lower = errorMessage.toLowerCase();
  if (
    lower.includes('client_id') ||
    lower.includes('oauth') ||
    lower.includes('manifest') ||
    lower.includes('placeholder') ||
    lower.includes('your_google_oauth')
  ) {
    return 'Tipp: Trage deine eigene Google OAuth Client-ID in public/manifest.json ein (siehe DRIVE_SYNC_SETUP.md) oder gib sie unten unter „Erweitert“ an.';
  }
  if (lower.includes('401') || lower.includes('token') || lower.includes('anmeldung') || lower.includes('auth')) {
    return 'Tipp: Deine Google-Sitzung ist abgelaufen. Klicke auf „Jetzt synchronisieren“ oder verbinde dein Konto erneut.';
  }
  if (lower.includes('access_denied') || lower.includes('test') || lower.includes('403')) {
    return 'Tipp: Prüfe im Google Cloud OAuth Consent Screen, ob deine Google-E-Mail als „Test User“ eingetragen ist.';
  }
  return 'Tipp: Prüfe deine Internetverbindung und die OAuth-Einrichtung in DRIVE_SYNC_SETUP.md.';
}

export function DriveSyncPanel({
  syncState,
  isExtensionMode,
  redirectUrl,
  onConnect,
  onDisconnect,
  onSyncNow,
}: DriveSyncPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customClientId, setCustomClientId] = useState(syncState.customClientId ?? '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (syncState.customClientId && !customClientId) {
      setCustomClientId(syncState.customClientId);
    }
  }, [syncState.customClientId, customClientId]);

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

  const isConnected = syncState.status !== 'disconnected';
  const isSyncing = syncState.status === 'syncing' || isSubmitting;
  const hasError = syncState.status === 'error' || Boolean(syncState.lastError);

  const compactStatusLabel = useMemo(() => {
    if (!isExtensionMode) return 'Nur als Extension';
    if (isSyncing) return 'Synchronisiert…';
    if (syncState.status === 'error') return 'Sync-Fehler';
    if (syncState.status === 'idle') {
      if (syncState.lastSyncedAt) {
        return `Synchronisiert · ${formatRelativeTimeDe(syncState.lastSyncedAt, nowMs)}`;
      }
      return 'Verbunden';
    }
    return 'Nicht verbunden';
  }, [isExtensionMode, isSyncing, syncState.status, syncState.lastSyncedAt, nowMs]);

  const statusDotClass = useMemo(() => {
    if (!isExtensionMode || syncState.status === 'disconnected') {
      return 'bg-slate-300 dark:bg-slate-600';
    }
    if (isSyncing) return 'bg-blue-500 animate-pulse';
    if (syncState.status === 'error') return 'bg-red-500';
    return 'bg-emerald-500';
  }, [isExtensionMode, isSyncing, syncState.status]);

  const handleConnect = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onConnect(customClientId.trim() || undefined);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDisconnect = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onDisconnect();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncNow = async () => {
    if (isSubmitting || syncState.status === 'syncing') return;
    setIsSubmitting(true);
    try {
      // Interactive fallback when recovering from an error state
      await onSyncNow(syncState.status === 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyRedirectUrl = async () => {
    if (!redirectUrl) return;
    try {
      await navigator.clipboard.writeText(redirectUrl);
      setCopiedRedirect(true);
      window.setTimeout(() => setCopiedRedirect(false), 2000);
    } catch {
      // Clipboard API may be blocked in some contexts
    }
  };

  const exactLastSynced = formatExactTimeDe(syncState.lastSyncedAt);

  return (
    <>
      {/* Compact sidebar status button */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Google Drive Sync öffnen"
        title={exactLastSynced ? `Zuletzt synchronisiert: ${exactLastSynced}` : 'Google Drive Sync'}
        className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          {isSyncing ? (
            <RefreshCw
              className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400 animate-spin"
              aria-hidden="true"
            />
          ) : syncState.status === 'error' ? (
            <AlertCircle
              className="h-3.5 w-3.5 shrink-0 text-red-500 dark:text-red-400"
              aria-hidden="true"
            />
          ) : isConnected && isExtensionMode ? (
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
              Google Drive Sync
            </span>
            <span
              className={`truncate text-[10.5px] font-normal ${
                syncState.status === 'error'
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
          aria-labelledby="drive-sync-dialog-title"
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
                  <h2
                    id="drive-sync-dialog-title"
                    className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100"
                  >
                    Google Drive Sync
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Privater App-Ordner · Kostenlos über dein Google-Konto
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
            <div className="px-5 py-4 space-y-4">
              {!isExtensionMode ? (
                <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
                  <div className="flex items-center gap-2 font-medium">
                    <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>Nur im Chrome-Extension-Modus verfügbar</span>
                  </div>
                  <p className="text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
                    Google Drive Sync nutzt die sichere Chrome-Identity-API der Browser-Erweiterung.
                    Öffne Folio Chat über die installierte Chrome-Extension auf gemini.google.com, um
                    deine Chats, Branches und Notes geräteübergreifend zu synchronisieren.
                  </p>
                </div>
              ) : isConnected ? (
                <>
                  {/* Connected account card */}
                  <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2
                          className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {syncState.connectedEmail || 'Google-Konto verbunden'}
                          </div>
                          {syncState.connectedDisplayName && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {syncState.connectedDisplayName}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100/80 dark:bg-emerald-950/60 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                        Aktiv
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/70 dark:border-slate-800/80">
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

                  {/* Error alert if present */}
                  {hasError && syncState.lastError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/35 p-3 text-xs text-red-800 dark:text-red-200 space-y-1">
                      <div className="flex items-start gap-2 font-medium">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <span className="break-words">{syncState.lastError}</span>
                      </div>
                      <p className="pl-6 text-[11px] text-red-700/90 dark:text-red-300/80 leading-relaxed">
                        {getHelpfulErrorHintDe(syncState.lastError)}
                      </p>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleSyncNow()}
                      disabled={isSyncing}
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
                      disabled={isSubmitting}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 hover:border-red-200 dark:hover:bg-red-950/40 dark:hover:text-red-400 dark:hover:border-red-900/60 disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Trennen</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Disconnected explanation */}
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    Synchronisiert deine Chats, Branches und Notes kostenlos über dein Google-Konto im
                    versteckten Google Drive App-Ordner.
                  </p>

                  <div className="flex items-start gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 px-3 py-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <ShieldCheck
                      className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>
                      Folio Chat erhält ausschließlich Zugriff auf seinen eigenen versteckten
                      App-Ordner (<code className="text-[10.5px]">drive.appdata</code>) — niemals
                      auf deine übrigen Drive-Dateien.
                    </span>
                  </div>

                  {/* Error alert if previous connect failed */}
                  {hasError && syncState.lastError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/35 p-3 text-xs text-red-800 dark:text-red-200 space-y-1">
                      <div className="flex items-start gap-2 font-medium">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <span className="break-words">{syncState.lastError}</span>
                      </div>
                      <p className="pl-6 text-[11px] text-red-700/90 dark:text-red-300/80 leading-relaxed">
                        {getHelpfulErrorHintDe(syncState.lastError)}
                      </p>
                    </div>
                  )}

                  {/* Optional expandable Advanced OAuth Client ID */}
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors cursor-pointer text-left"
                    >
                      <span>
                        Erweitert: Eigene OAuth Client-ID (für Brave/Arc/Edge oder ohne Manifest-Edit)
                      </span>
                      {showAdvanced ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                    </button>

                    {showAdvanced && (
                      <div className="px-3 pb-3 pt-1 space-y-2.5 border-t border-slate-200/70 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/30">
                        <div>
                          <label
                            htmlFor="drive-sync-custom-client-id"
                            className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                          >
                            Google OAuth Web-Client-ID (optional)
                          </label>
                          <input
                            id="drive-sync-custom-client-id"
                            type="text"
                            value={customClientId}
                            onChange={(e) => setCustomClientId(e.target.value)}
                            placeholder="1234567890-abc....apps.googleusercontent.com"
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                          />
                        </div>

                        {redirectUrl && (
                          <div className="space-y-1">
                            <span className="block text-[10.5px] text-slate-500 dark:text-slate-400">
                              Autorisierte Weiterleitungs-URI für Web-Client:
                            </span>
                            <div className="flex items-center gap-1.5">
                              <code className="flex-1 truncate rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2 py-1 text-[10.5px] text-slate-700 dark:text-slate-300">
                                {redirectUrl}
                              </code>
                              <button
                                type="button"
                                onClick={() => void handleCopyRedirectUrl()}
                                title="URI kopieren"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer shrink-0"
                              >
                                {copiedRedirect ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Connect button */}
                  <button
                    type="button"
                    onClick={() => void handleConnect()}
                    disabled={isSyncing}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {isSyncing ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{isSyncing ? 'Verbindet…' : 'Mit Google verbinden'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
