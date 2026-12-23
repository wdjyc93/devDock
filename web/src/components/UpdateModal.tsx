import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  Loader2,
  Pause,
  RefreshCw,
  X,
} from 'lucide-react';
import type { UpdateCheckResult, UpdateStatus } from '@/types';

interface UpdateModalProps {
  open: boolean;
  updateInfo: UpdateCheckResult | null;
  updateStatus: UpdateStatus | null;
  checking: boolean;
  startingUpdate: boolean;
  onClose: () => void;
  onRecheck: () => void;
  onApplyUpdate: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatPublishedDate(raw?: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`c-${keyIdx++}`}
          className="mx-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-px font-mono-code text-[11px] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        parts.push(
          <a
            key={`a-${keyIdx++}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

const ReleaseNotesView: React.FC<{ notes: string }> = ({ notes }) => {
  const lines = notes.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let idx = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;

    if (/^#{1,4}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,4}\s+/, '');
      blocks.push(
        <h4
          key={`h-${idx++}`}
          className="pt-1 text-xs font-semibold text-[var(--text-primary)] first:pt-0"
        >
          {renderInlineMarkdown(heading)}
        </h4>
      );
      continue;
    }

    const bulletMatch = /^(\s*)[-*]\s+(.+)$/.exec(rawLine);
    if (bulletMatch) {
      const indentLevel = bulletMatch[1].length >= 2 ? 1 : 0;
      blocks.push(
        <div
          key={`li-${idx++}`}
          className={`flex items-start gap-2 text-xs leading-relaxed text-[var(--text-secondary)] ${
            indentLevel > 0 ? 'pl-4' : ''
          }`}
        >
          <span
            aria-hidden="true"
            className={`mt-[7px] shrink-0 rounded-full ${
              indentLevel > 0
                ? 'h-1 w-1 bg-[var(--text-muted)]'
                : 'h-1.5 w-1.5 bg-[var(--accent)]/80'
            }`}
          />
          <div className="min-w-0 flex-1 break-words">{renderInlineMarkdown(bulletMatch[2])}</div>
        </div>
      );
      continue;
    }

    blocks.push(
      <p key={`p-${idx++}`} className="text-xs leading-relaxed text-[var(--text-secondary)] break-words">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
  }

  return <div className="space-y-1.5">{blocks}</div>;
};

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  updateInfo,
  updateStatus,
  checking,
  startingUpdate,
  onClose,
  onRecheck,
  onApplyUpdate,
}) => {
  const isReady = updateStatus?.state === 'ready';
  const isRestarting = updateStatus?.state === 'restarting';
  const isUpdating =
    updateStatus?.state === 'downloading' ||
    updateStatus?.state === 'installing' ||
    isRestarting;
  const hasUpdate = Boolean(updateInfo?.has_update);
  const isForced = Boolean(hasUpdate && updateInfo?.force_update);
  const canDismiss = !isRestarting && !isForced;

  const [countdown, setCountdown] = useState(5);
  const [countdownPaused, setCountdownPaused] = useState(false);
  const onApplyUpdateRef = useRef(onApplyUpdate);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    onApplyUpdateRef.current = onApplyUpdate;
  }, [onApplyUpdate]);

  useEffect(() => {
    if (!open || !isReady) {
      setCountdown(5);
      setCountdownPaused(false);
      autoTriggeredRef.current = false;
      return;
    }
    setCountdown(5);
    setCountdownPaused(false);
    autoTriggeredRef.current = false;
  }, [open, isReady]);

  useEffect(() => {
    if (!open || !isReady || countdownPaused || startingUpdate) return;
    if (countdown <= 0) {
      if (!autoTriggeredRef.current) {
        autoTriggeredRef.current = true;
        onApplyUpdateRef.current();
      }
      return;
    }
    const timer = setTimeout(() => {
      setCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [open, isReady, countdown, countdownPaused, startingUpdate]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && canDismiss) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, canDismiss, onClose]);

  if (!open || !updateInfo) return null;

  const isError = updateStatus?.state === 'error';
  const publishedDate = formatPublishedDate(updateInfo.published_at);

  return (
    <div
      className={`fixed inset-0 flex items-center justify-center p-4 ${
        isForced ? 'z-[90] bg-black/65 backdrop-blur-[2px]' : 'z-[60] bg-black/50'
      }`}
      onClick={() => {
        if (canDismiss) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="devdock-update-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="devdock-glass devdock-pop w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                isError
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                  : isReady
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : hasUpdate
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--success-soft)] text-[var(--success)]'
              }`}
            >
              {isUpdating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isReady ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : isError ? (
                <AlertCircle className="h-4 w-4" />
              ) : hasUpdate ? (
                <ArrowUpCircle className="h-4 w-4" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="devdock-update-dialog-title"
                className="text-sm font-semibold text-[var(--text-primary)] tracking-[-0.01em]"
              >
                {isUpdating
                  ? '正在更新 DevDock'
                  : isReady
                    ? '新版本已下载就绪'
                    : isForced
                      ? '需要更新后继续使用'
                      : hasUpdate
                        ? '发现新版本'
                        : '已是最新版本'}
              </h2>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {isForced
                  ? `请更新至 v${updateInfo.latest_version}${publishedDate ? ` · 发布于 ${publishedDate}` : ''}`
                  : publishedDate
                    ? `发布于 ${publishedDate}`
                    : 'GitHub Releases 版本检查'}
              </p>
            </div>
          </div>

          {canDismiss && (
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="space-y-4 p-5">
          {/* Version comparison strip */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">当前版本</span>
              <span className="font-mono-code text-xs font-medium text-[var(--text-primary)]">
                v{updateInfo.current_version}
              </span>
            </div>

            {hasUpdate ? (
              <div className="flex items-center gap-2">
                <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span className="text-[11px] text-[var(--text-muted)]">最新版本</span>
                <span className="inline-flex items-center rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono-code text-xs font-semibold text-[var(--accent)]">
                  v{updateInfo.latest_version}
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">最新版本</span>
                <span className="inline-flex items-center rounded-md bg-[var(--success-soft)] px-2 py-0.5 font-mono-code text-xs font-semibold text-[var(--success)]">
                  v{updateInfo.latest_version}
                </span>
              </div>
            )}
          </div>

          {/* Formatted release notes */}
          {updateInfo.notes && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">更新说明</span>
                {updateInfo.asset_name && hasUpdate && (
                  <span className="font-mono-code text-[11px] text-[var(--text-muted)] truncate max-w-[260px]">
                    {updateInfo.asset_name}
                  </span>
                )}
              </div>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                <ReleaseNotesView notes={updateInfo.notes} />
              </div>
            </div>
          )}

          {/* Active download / install progress */}
          {updateStatus && updateStatus.state !== 'idle' && updateStatus.state !== 'error' && (
            <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)] min-w-0 truncate">
                  {isReady ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  )}
                  <span className="truncate">{updateStatus.message || '正在更新...'}</span>
                </span>
                <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                  {updateStatus.total > 0
                    ? `${formatBytes(updateStatus.downloaded)} / ${formatBytes(updateStatus.total)} (${updateStatus.percent}%)`
                    : `${updateStatus.percent}%`}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                <div
                  className={`h-full rounded-full transition-all duration-150 ${
                    isReady ? 'bg-[var(--success)]' : 'bg-[var(--accent)]'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(4, updateStatus.percent || 0))}%` }}
                />
              </div>
              {isReady && (
                <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {countdownPaused
                    ? '已暂缓自动重启，可先保存当前操作；准备好后点击下方「立即重启安装」即可秒级完成更新。'
                    : `安装包已就绪，点击「立即重启安装」或等待 ${countdown}s 后自动重启（可点「暂缓重启」保存当前操作）。`}
                </p>
              )}
              {isRestarting && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  客户端即将自动关闭并完成替换重启，请稍候几秒...
                </p>
              )}
            </div>
          )}

          {/* Error alert */}
          {isError && (
            <div className="flex items-start gap-2.5 rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3 text-xs">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" />
              <div className="min-w-0 space-y-1">
                <div className="font-medium text-[var(--danger)]">自动更新失败</div>
                <div className="text-[11px] leading-relaxed text-[var(--text-secondary)] break-all">
                  {updateStatus?.error || '请尝试重试更新，或点击下方按钮手动下载安装包完成覆盖。'}
                </div>
              </div>
            </div>
          )}

          {/* Non-bundle fallback notice */}
          {hasUpdate && !updateInfo.can_self_update && (
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              当前以命令行或开发模式运行，不支持原地自动替换，请通过下方按钮手动下载安装包。
            </p>
          )}
        </div>

        {/* Footer */}
        {(() => {
          const showRecheck = !hasUpdate && !isUpdating && !isReady;
          const showBgContinue = isUpdating && canDismiss;
          const showPauseCountdown = isReady && !countdownPaused;
          const showManualDownload = Boolean(
            hasUpdate && updateInfo.download_url && (!updateInfo.can_self_update || isError)
          );
          const showApplyUpdate = Boolean(hasUpdate && updateInfo.can_self_update && !isUpdating);
          if (
            !showRecheck &&
            !showBgContinue &&
            !showPauseCountdown &&
            !showManualDownload &&
            !showApplyUpdate
          ) {
            return null;
          }
          return (
            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-5 py-3">
              {showRecheck && (
                <button
                  type="button"
                  disabled={checking}
                  onClick={onRecheck}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                  <span>{checking ? '检查中...' : '重新检查'}</span>
                </button>
              )}

              {showBgContinue && (
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  后台继续
                </button>
              )}

              {showPauseCountdown && (
                <button
                  type="button"
                  onClick={() => setCountdownPaused(true)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>暂缓重启</span>
                </button>
              )}

              {showManualDownload && (
                <a
                  href={updateInfo.download_url}
                  target="_blank"
                  rel="noreferrer"
                  title={updateInfo.asset_name ? `下载 ${updateInfo.asset_name}` : '手动下载安装包'}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3.5 text-xs font-medium transition-colors ${
                    !updateInfo.can_self_update
                      ? 'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>手动下载</span>
                </a>
              )}

              {showApplyUpdate && (
                <button
                  type="button"
                  disabled={startingUpdate}
                  onClick={onApplyUpdate}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60 cursor-pointer transition-colors"
                >
                  {startingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : isError ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowUpCircle className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isError
                      ? '重试更新'
                      : isReady
                        ? countdownPaused
                          ? '立即重启安装'
                          : `立即重启安装 (${countdown}s)`
                        : '立即更新并重启'}
                  </span>
                </button>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
