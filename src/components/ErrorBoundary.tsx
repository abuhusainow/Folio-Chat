import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Prevents any unexpected render exception from turning the workspace into
 * an unresponsive blank white screen, offering instant state-preserving recovery.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unbekannter Darstellungsfehler',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Folio Chat Render-Fehler abgefangen:', error, info.componentStack);
  }

  private handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleHardReset = async () => {
    try {
      window.localStorage.removeItem('folio_chat_conversations_v1');
    } catch {
      // Ignore storage restrictions
    }
    try {
      const chromeGlobal = (
        globalThis as unknown as {
          chrome?: {
            storage?: {
              local?: {
                remove?: (keys: string | string[], cb?: () => void) => Promise<void> | void;
              };
            };
          };
        }
      ).chrome;
      const localStore = chromeGlobal?.storage?.local;
      if (localStore && typeof localStore.remove === 'function') {
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(fallbackTimer);
            resolve();
          };
          const fallbackTimer = window.setTimeout(done, 1000);
          try {
            const maybePromise = localStore.remove!('folio_chat_conversations_v1', done);
            if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
              (maybePromise as Promise<void>).then(done, done);
            }
          } catch {
            done();
          }
        });
      }
    } catch {
      // Ignore extension storage restrictions
    }
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback) {
      return this.props.fallback;
    }

    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#FAFAFB] dark:bg-[#0D1017] p-6 text-slate-900 dark:text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131823] p-6 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-base font-semibold">
                Darstellung kurz unterbrochen
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Ein unerwarteter Fehler wurde abgefangen, damit deine Chats erhalten bleiben.
              </p>
              {this.state.errorMessage && (
                <p className="mt-2 rounded-md bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleHardReset}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Neu laden &amp; zurücksetzen
            </button>
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ansicht wiederherstellen</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
