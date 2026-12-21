import React, { useEffect } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import { useWorkspaceStore } from '@/stores/workspace';

export const ConfirmDialog: React.FC = () => {
  const { confirmState, resolveConfirm } = useWorkspaceStore();

  useEffect(() => {
    if (!confirmState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        resolveConfirm(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        resolveConfirm(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmState, resolveConfirm]);

  if (!confirmState) return null;

  const isDanger = confirmState.danger !== false;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="devdock-glass devdock-pop w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            {isDanger ? (
              <Trash2 className="h-4 w-4 text-[var(--danger)]" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-[var(--warning)]" />
            )}
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              {confirmState.title}
            </span>
          </div>
          <button
            type="button"
            onClick={() => resolveConfirm(false)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {(confirmState.description || confirmState.detail) && (
          <div className="space-y-2.5 p-4">
            {confirmState.description && (
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {confirmState.description}
              </p>
            )}
            {confirmState.detail && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-code text-xs text-[var(--text-primary)] break-all">
                {confirmState.detail}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
          <button
            type="button"
            onClick={() => resolveConfirm(false)}
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {confirmState.cancelText || '取消'}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => resolveConfirm(true)}
            className={`h-8 rounded-md px-3.5 text-xs font-medium text-white transition-colors ${
              isDanger
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {confirmState.confirmText || '确认'}
          </button>
        </div>
      </div>
    </div>
  );
};
