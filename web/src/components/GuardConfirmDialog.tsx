import React from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';
import type { GuardDecision } from '@/types';

interface GuardConfirmDialogProps {
  open: boolean;
  decision?: GuardDecision;
  commandPreview: string;
  onCancel: () => void;
  onConfirm: () => void;
  loading?: boolean;
}

export const GuardConfirmDialog: React.FC<GuardConfirmDialogProps> = ({
  open,
  decision,
  commandPreview,
  onCancel,
  onConfirm,
  loading,
}) => {
  if (!open || !decision) return null;
  const isDanger = decision.risk === 'dangerous';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            {isDanger ? (
              <ShieldAlert className="h-4 w-4 text-[var(--danger)]" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-[var(--warning)]" />
            )}
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              {isDanger ? '高危操作安全拦截确认' : '生产环境变更二次确认'}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div
            className={`rounded-lg border p-3 text-xs ${
              isDanger
                ? 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]'
                : 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-[var(--warning)]'
            }`}
          >
            {decision.reason}
          </div>
          <div>
            <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
              即将执行的语句 / 命令
            </div>
            <pre className="max-h-40 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono-code text-xs text-[var(--text-primary)] whitespace-pre-wrap break-all">
              {commandPreview}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`h-8 rounded-md px-3 text-xs font-medium text-white transition-colors ${
              isDanger
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--warning)] hover:opacity-90'
            }`}
          >
            {loading ? '执行中...' : '确认知晓风险并执行'}
          </button>
        </div>
      </div>
    </div>
  );
};
