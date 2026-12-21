import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2, X } from 'lucide-react';
import type { Connection } from '@/types';
import {
  api,
  registerJumpServerMFAHandler,
} from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface PendingMFAPrompt {
  connId: string;
  connName: string;
  resolve: (res: { ok: boolean; connection: Connection }) => void;
  reject: (err: Error) => void;
}

export const JumpServerMFADialog: React.FC<{ onRefreshed?: () => void }> = ({
  onRefreshed,
}) => {
  const { pushToast } = useWorkspaceStore();
  const [prompt, setPrompt] = useState<PendingMFAPrompt | null>(null);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    registerJumpServerMFAHandler((connId, connName) => {
      return new Promise((resolve, reject) => {
        setCode('');
        setErrorMsg('');
        setSubmitting(false);
        setPrompt({ connId, connName, resolve, reject });
      });
    });
    return () => registerJumpServerMFAHandler(null);
  }, []);

  if (!prompt) return null;

  const handleCancel = () => {
    const current = prompt;
    setPrompt(null);
    setCode('');
    setErrorMsg('');
    current.reject(new Error('已取消 JumpServer MFA 验证'));
  };

  const handleSubmit = async () => {
    const trimmed = code.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await api.jumpServerRefreshConnection(prompt.connId, trimmed, true);
      const current = prompt;
      setPrompt(null);
      setCode('');
      pushToast({
        kind: 'success',
        title: `已自动续期「${current.connName}」的 JumpServer 令牌`,
      });
      onRefreshed?.();
      current.resolve(res);
    } catch (e) {
      setErrorMsg((e as Error).message || 'MFA 校验失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="devdock-glass devdock-pop w-full max-w-sm overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              输入 JumpServer MFA 验证码
            </span>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 p-4 text-xs">
          <p className="text-[var(--text-secondary)] leading-relaxed">
            连接 <span className="font-semibold text-[var(--text-primary)]">{prompt.connName}</span> 的 JumpServer 临时凭证需要续期，请输入 6 位动态验证码，验证通过后将自动继续当前操作：
          </p>
          <input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && code.trim()) {
                void handleSubmit();
              } else if (e.key === 'Escape') {
                handleCancel();
              }
            }}
            placeholder="6 位 MFA 验证码"
            className="h-9 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono-code text-sm tracking-widest outline-none focus:border-[var(--accent)]"
          />
          {errorMsg && (
            <div className="rounded-md border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
              {errorMsg}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 px-4 py-2.5">
          <button
            type="button"
            onClick={handleCancel}
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!code.trim() || submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
          >
            {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
            {submitting ? '校验中...' : '确认并自动续期'}
          </button>
        </div>
      </div>
    </div>
  );
};
