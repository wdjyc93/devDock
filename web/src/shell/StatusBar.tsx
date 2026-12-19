import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Lock,
  RefreshCw,
  Shield,
  Terminal,
  X,
} from 'lucide-react';
import type { Environment, TunnelStatus, UpdateCheckResult } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface StatusBarProps {
  activeEnv?: Environment;
  activeTunnels: TunnelStatus[];
  dataDir?: string;
  version?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  activeEnv,
  activeTunnels,
  dataDir,
  version,
}) => {
  const { pushToast } = useWorkspaceStore();
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  // Silent background check once on startup
  useEffect(() => {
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
  }, []);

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
          {dataDir && (
            <span className="hidden lg:inline truncate max-w-64 font-mono-code text-[10px]">
              Vault: {dataDir}
            </span>
          )}
          <span className="hidden sm:inline-flex items-center gap-1">
            <Terminal className="h-3 w-3" strokeWidth={1.75} />
            ⌘K 命令面板 · ⌘Enter 执行查询
          </span>

          {updateInfo?.has_update ? (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors cursor-pointer"
              title="点击查看更新详情并下载新版本"
            >
              <ArrowUpCircle className="h-3 w-3" />
              发现新版本 v{updateInfo.latest_version}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={handleManualCheck}
              className="inline-flex items-center gap-1 font-mono-code text-[10px] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-60"
              title="点击检查 GitHub Releases 更新"
            >
              {checking && <RefreshCw className="h-2.5 w-2.5 animate-spin" />}
              <span>{displayVersion}</span>
            </button>
          )}
        </div>
      </footer>

      {/* Update Dialog */}
      {modalOpen && updateInfo && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl">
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
                onClick={() => setModalOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-sans text-xs leading-relaxed text-[var(--text-secondary)]">
                    {updateInfo.notes}
                  </pre>
                </div>
              )}

              {!updateInfo.has_update && (
                <p className="text-[var(--text-secondary)]">
                  当前运行的已经是 GitHub Releases 上的最新版本，无需更新。
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                关闭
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
              {updateInfo.has_update && updateInfo.download_url && (
                <a
                  href={updateInfo.download_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  立即下载{updateInfo.asset_name ? ` (${updateInfo.asset_name})` : ''}
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
