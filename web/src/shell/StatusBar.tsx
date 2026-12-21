import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  Shield,
  Terminal,
  X,
} from 'lucide-react';
import type { Environment, TunnelStatus, UpdateCheckResult, UpdateStatus } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface StatusBarProps {
  activeEnv?: Environment;
  activeTunnels: TunnelStatus[];
  dataDir?: string;
  version?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  activeEnv,
  activeTunnels,
  dataDir,
  version,
}) => {
  const { pushToast, settings, updateCheckTrigger } = useWorkspaceStore();
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const isUpdating =
    updateStatus?.state === 'downloading' ||
    updateStatus?.state === 'installing' ||
    updateStatus?.state === 'restarting';

  // Silent background check once on startup (when enabled in settings)
  useEffect(() => {
    if (!settings.autoCheckUpdate) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .checkUpdate()
        .then((res) => {
          if (!cancelled) setUpdateInfo(res);
        })
        .catch(() => {
          // ignore network errors during silent check
        });
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [settings.autoCheckUpdate]);

  // Allow Settings modal to trigger a manual update check
  useEffect(() => {
    if (updateCheckTrigger === 0) return;
    void handleManualCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateCheckTrigger]);

  // Poll update progress while download/install is active
  useEffect(() => {
    if (!updateStatus || (updateStatus.state !== 'downloading' && updateStatus.state !== 'installing')) {
      return;
    }
    const timer = setInterval(() => {
      api
        .updateStatus()
        .then((st) => {
          setUpdateStatus(st);
        })
        .catch(() => {
          // backend may already be restarting
        });
    }, 300);
    return () => clearInterval(timer);
  }, [updateStatus?.state]);

  const handleManualCheck = async () => {
    if (updateInfo?.has_update) {
      setModalOpen(true);
      return;
    }
    setChecking(true);
    try {
      const res = await api.checkUpdate();
      setUpdateInfo(res);
      setModalOpen(true);
    } catch (e) {
      pushToast({ kind: 'error', title: '检查更新失败', detail: (e as Error).message });
    } finally {
      setChecking(false);
    }
  };

  const handleApplyUpdate = async () => {
    setStartingUpdate(true);
    try {
      const st = await api.applyUpdate();
      setUpdateStatus(st);
    } catch (e) {
      const msg = (e as Error).message;
      setUpdateStatus({
        state: 'error',
        downloaded: 0,
        total: 0,
        percent: 0,
        error: msg,
        message: msg,
      });
      pushToast({ kind: 'error', title: '启动自动更新失败', detail: msg });
    } finally {
      setStartingUpdate(false);
    }
  };

  const displayVersion = `v${(version || updateInfo?.current_version || '0.1.0').replace(/^v/, '')}`;

  return (
    <>
      <footer className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 text-[11px] text-[var(--text-muted)] select-none">
        <div className="flex items-center gap-3 min-w-0">
          {activeEnv && (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: activeEnv.color }}
              />
              <span>{activeEnv.name}</span>
            </span>
          )}
          {activeEnv?.read_only_default && (
            <span className="inline-flex items-center gap-1 text-[var(--danger)]">
              <Lock className="h-3 w-3" strokeWidth={2} />
              只读护栏生效中
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Shield className="h-3 w-3" strokeWidth={1.75} />
            活跃 SSH 隧道：
            <span className="tabular-nums text-[var(--text-secondary)]">
              {activeTunnels.length}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span
            title={dataDir ? `Vault 数据目录：${dataDir}` : undefined}
            className="hidden sm:inline-flex items-center gap-1 text-[var(--text-muted)]"
          >
            <Terminal className="h-3 w-3" strokeWidth={1.75} />
            ⌘K 命令面板 · ⌘Enter 执行 · ⌘J AI 助手
          </span>

          {updateInfo?.has_update ? (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors cursor-pointer"
              title="点击查看更新详情并自动更新"
            >
              {isUpdating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <ArrowUpCircle className="h-3 w-3" />
              )}
              {isUpdating && updateStatus?.state === 'downloading'
                ? `正在更新 ${updateStatus.percent}%`
                : isUpdating
                  ? '正在重启...'
                  : `发现新版本 v${updateInfo.latest_version}`}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={handleManualCheck}
              className="inline-flex items-center gap-1 font-mono-code text-[10px] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-60"
              title={
                dataDir
                  ? `点击检查 GitHub Releases 更新\n数据目录：${dataDir}`
                  : '点击检查 GitHub Releases 更新'
              }
            >
              {checking && <RefreshCw className="h-2.5 w-2.5 animate-spin" />}
              <span>{displayVersion}</span>
            </button>
          )}
        </div>
      </footer>

      {/* Update Dialog */}
      {modalOpen && updateInfo && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="devdock-glass devdock-pop w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center gap-2">
                {updateInfo.has_update ? (
                  <ArrowUpCircle className="h-4 w-4 text-[var(--accent)]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                )}
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {updateInfo.has_update ? '发现新版本' : '已是最新版本'}
                </span>
              </div>
              <button
                type="button"
                disabled={updateStatus?.state === 'restarting'}
                onClick={() => setModalOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 font-mono-code">
                <div>
                  <span className="text-[var(--text-muted)]">当前版本：</span>
                  <span className="text-[var(--text-primary)]">v{updateInfo.current_version}</span>
                </div>
                <div>
                  <span className="text-[var(--text-muted)]">最新版本：</span>
                  <span
                    className={
                      updateInfo.has_update ? 'font-semibold text-[var(--accent)]' : 'text-[var(--success)]'
                    }
                  >
                    v{updateInfo.latest_version}
                  </span>
                </div>
              </div>

              {updateInfo.notes && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    更新说明
                  </div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-sans text-xs leading-relaxed text-[var(--text-secondary)]">
                    {updateInfo.notes}
                  </pre>
                </div>
              )}

              {/* Download / install progress */}
              {updateStatus && updateStatus.state !== 'idle' && updateStatus.state !== 'error' && (
                <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      {updateStatus.message || '正在更新...'}
                    </span>
                    {updateStatus.total > 0 && (
                      <span className="font-mono-code text-[var(--text-muted)] tabular-nums">
                        {formatBytes(updateStatus.downloaded)} / {formatBytes(updateStatus.total)}
                      </span>
                    )}
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                      style={{ width: `${Math.min(100, Math.max(4, updateStatus.percent || 0))}%` }}
                    />
                  </div>
                  {updateStatus.state === 'restarting' && (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      客户端即将自动关闭并替换重启，请稍候几秒...
                    </p>
                  )}
                </div>
              )}

              {/* Error banner */}
              {updateStatus?.state === 'error' && (
                <div className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-2.5 text-[11px] text-[var(--danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="space-y-0.5">
                    <div className="font-medium">自动更新失败</div>
                    <div className="text-[var(--text-secondary)]">
                      {updateStatus.error || '请点击下方“手动下载”完成更新。'}
                    </div>
                  </div>
                </div>
              )}

              {!updateInfo.has_update && (
                <p className="text-[var(--text-secondary)]">
                  当前运行的已经是 GitHub Releases 上的最新版本，无需更新。
                </p>
              )}

              {updateInfo.has_update && !updateInfo.can_self_update && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  当前为本地命令行/浏览器运行模式，不支持原地替换 `.app` / `.exe`，请点击下方按钮手动下载安装包。
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
              <button
                type="button"
                disabled={updateStatus?.state === 'restarting'}
                onClick={() => setModalOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                {isUpdating ? '后台继续' : '关闭'}
              </button>
              {updateInfo.release_url && (
                <a
                  href={updateInfo.release_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  查看 Release
                </a>
              )}
              {updateInfo.has_update && updateInfo.can_self_update && !isUpdating && (
                <button
                  type="button"
                  disabled={startingUpdate}
                  onClick={handleApplyUpdate}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60 cursor-pointer"
                >
                  {startingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowUpCircle className="h-3.5 w-3.5" />
                  )}
                  立即更新并重启
                </button>
              )}
              {updateInfo.has_update &&
                updateInfo.download_url &&
                (!updateInfo.can_self_update || updateStatus?.state === 'error') && (
                  <a
                    href={updateInfo.download_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    手动下载{updateInfo.asset_name ? ` (${updateInfo.asset_name})` : ''}
                  </a>
                )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
