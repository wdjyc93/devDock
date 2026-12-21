import React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useWorkspaceStore } from '@/stores/workspace';

export const ToastHost: React.FC = () => {
  const { toasts, dismissToast } = useWorkspaceStore();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-9 right-4 z-[90] flex flex-col gap-2 w-80 pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="devdock-pop pointer-events-auto flex items-start gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-3 shadow-2xl ring-1 ring-black/5"
        >
          {t.kind === 'success' && (
            <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0 mt-0.5" />
          )}
          {t.kind === 'error' && (
            <AlertCircle className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5" />
          )}
          {t.kind === 'warning' && (
            <AlertCircle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" />
          )}
          {t.kind === 'info' && (
            <Info className="h-4 w-4 text-[var(--accent)] shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">{t.title}</div>
            {t.detail && (
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] break-words">
                {t.detail}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
